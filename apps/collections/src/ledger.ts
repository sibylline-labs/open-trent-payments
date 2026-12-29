import * as Effect from "effect/Effect";
import { Result } from "effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, type HeraMigration, type HeraRpcInvokeMeta, HeraStateMachine, type HeraSyncTx, type Minted } from "@sibylline-labs/hera";
import {
  type HeraJobRegistry,
  type HeraJobScheduler,
  HeraOperation,
  HeraOperationFatalError,
  type HeraOperations,
} from "@sibylline-labs/hera/durable-object";
import { verifier } from "@sibylline-labs/hera/v1";
import {
  type AruddReasonCode,
  checkVrpPayment,
  checkVrpTerms,
  formatGbp,
  PAYMENT_STATES,
  type PaymentState,
  paymentOutcome,
  type Pence,
  readPaymentConsentCode,
  readVrpConsentCode,
  type RecoveryRoute,
  recoveryRoutes,
  ukDate,
  VRP_CONSENT_STATES,
  type VrpConsentState,
  type VrpPayment,
  type VrpTerms,
} from "@open-trent-payments/payments-core";
import { BacsReturnEvent, SERVICE_USERS } from "../../bacs-ingest/src/contract.ts";
import {
  type DebtView,

  RecoveryQuery,
  VrpCollection,
  VrpConsentRef,
  VrpConsentRequest,
  type VrpConsentView,
} from "./contract.ts";
import { openBanking, type OpenBankingPort, type PaymentOrder } from "./port.ts";

const SERVICE = "open-trent-payments-collections";

const MIGRATIONS: ReadonlyArray<HeraMigration> = [
  {
    version: 1,
    name: "recoveries",
    // `one_claim` is what stops a debt being paid twice: a second live or settled payment cannot be stored.
    sql: `
      CREATE TABLE debts (
        id TEXT PRIMARY KEY,
        reference TEXT NOT NULL,
        amount_pence INTEGER NOT NULL,
        collected_on TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        returned_on TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX debts_by_reference ON debts (reference);
      CREATE TABLE stopped (reference TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE vrp_consents (
        id TEXT PRIMARY KEY,
        reference TEXT NOT NULL,
        terms TEXT NOT NULL,
        state TEXT NOT NULL,
        status_at INTEGER NOT NULL,
        bank_consent_id TEXT,
        authorisation_url TEXT
      ) WITHOUT ROWID;
      CREATE INDEX vrp_consents_by_reference ON vrp_consents (reference);
      CREATE TABLE payments (
        id TEXT PRIMARY KEY,
        debt_id TEXT NOT NULL REFERENCES debts (id),
        route TEXT NOT NULL,
        state TEXT NOT NULL,
        vrp_consent_id TEXT REFERENCES vrp_consents (id),
        mandate_id TEXT,
        made_on TEXT NOT NULL,
        bank_consent_id TEXT,
        authorisation_url TEXT,
        link_expires_at INTEGER,
        sent_at INTEGER,
        bank_payment_id TEXT,
        checked_at INTEGER NOT NULL DEFAULT 0
      ) WITHOUT ROWID;
      CREATE UNIQUE INDEX one_claim ON payments (debt_id) WHERE state IN ('offered', 'submitting', 'settled');
      CREATE INDEX payments_by_debt ON payments (debt_id);
      CREATE INDEX payments_by_vrp_consent ON payments (vrp_consent_id) WHERE vrp_consent_id IS NOT NULL;
      CREATE INDEX payments_by_mandate ON payments (mandate_id) WHERE mandate_id IS NOT NULL;
      CREATE INDEX unfinished_payments ON payments (checked_at) WHERE state IN ('offered', 'submitting');
    `,
  },
];

const PAYMENTS = HeraStateMachine.define({ table: "payments", pk: "id", column: "state", ...PAYMENT_STATES });
const VRP_CONSENTS = HeraStateMachine.define({ table: "vrp_consents", pk: "id", column: "state", ...VRP_CONSENT_STATES });

const CHECK_INTERVAL_MS = 60_000;
/** Payments asked about in one pass, so that a brand never exceeds a bank's fair use. */
const CHECKS_PER_PASS = 100;
/** A bank recognises a repeated order for 24 hours. After this long, sending it again could pay twice. */
const RESEND_WINDOW_MS = 23 * 60 * 60 * 1000;

export class VrpRefusedError extends HeraError.define("VrpRefusedError", {
  code: "precondition_failed",
  publicMessage: "The consent does not allow this payment",
  fields: { rules: Schema.Array(Schema.String) },
}) {}

interface DebtRow {
  readonly id: string;
  readonly reference: string;
  readonly amountPence: Pence;
  readonly collectedOn: string;
  readonly reasonCode: AruddReasonCode;
  readonly stopped: number;
  /** The payment that holds the claim, if any. */
  readonly paymentId: string | null;
  readonly state: Extract<PaymentState, "offered" | "submitting" | "settled"> | null;
  readonly vrpConsentId: string | null;
  readonly authorisationUrl: string | null;
  readonly linkExpiresAt: number | null;
}

interface PaymentRow {
  readonly id: string;
  readonly route: RecoveryRoute;
  readonly state: PaymentState;
  readonly debtId: string;
  readonly reference: string;
  readonly amountPence: Pence;
  readonly bankConsentId: string | null;
  readonly linkExpiresAt: number | null;
  readonly bankPaymentId: string | null;
  readonly sentAt: number | null;
  readonly vrpConsentState: VrpConsentState | null;
}

interface ConsentRow {
  readonly id: string;
  readonly reference: string;
  readonly terms: string;
  readonly state: VrpConsentState;
  readonly statusAt: number;
  readonly bankConsentId: string | null;
  readonly authorisationUrl: string | null;
}

const SELECT_DEBTS =
  "SELECT d.id, d.reference, d.amount_pence AS amountPence, d.collected_on AS collectedOn, d.reason_code AS reasonCode, " +
  "s.reference IS NOT NULL AS stopped, p.id AS paymentId, p.state, p.vrp_consent_id AS vrpConsentId, " +
  "p.authorisation_url AS authorisationUrl, p.link_expires_at AS linkExpiresAt FROM debts d " +
  "LEFT JOIN stopped s ON s.reference = d.reference " +
  "LEFT JOIN payments p ON p.debt_id = d.id AND p.state IN ('offered', 'submitting', 'settled') ";
const DEBT_BY_ID = SELECT_DEBTS + "WHERE d.id = ?";
const DEBTS_BY_REFERENCE = SELECT_DEBTS + "WHERE d.reference = ? ORDER BY d.collected_on, d.id";

const SELECT_PAYMENTS =
  "SELECT p.id, p.route, p.state, p.debt_id AS debtId, d.reference, d.amount_pence AS amountPence, " +
  "COALESCE(c.bank_consent_id, p.bank_consent_id) AS bankConsentId, p.link_expires_at AS linkExpiresAt, " +
  "p.bank_payment_id AS bankPaymentId, p.sent_at AS sentAt, c.state AS vrpConsentState FROM payments p " +
  "JOIN debts d ON d.id = p.debt_id LEFT JOIN vrp_consents c ON c.id = p.vrp_consent_id ";
const PAYMENT_BY_ID = SELECT_PAYMENTS + "WHERE p.id = ?";
const UNFINISHED_BY_REFERENCE = SELECT_PAYMENTS + "WHERE d.reference = ? AND p.state IN ('offered', 'submitting')";
const UNFINISHED_OLDEST_FIRST = SELECT_PAYMENTS + "WHERE p.state IN ('offered', 'submitting') ORDER BY p.checked_at LIMIT ?";

const SELECT_CONSENTS =
  "SELECT id, reference, terms, state, status_at AS statusAt, bank_consent_id AS bankConsentId, " +
  "authorisation_url AS authorisationUrl FROM vrp_consents ";
const CONSENT_BY_ID = SELECT_CONSENTS + "WHERE id = ?";
const CONSENTS_BY_REFERENCE = SELECT_CONSENTS + "WHERE reference = ? ORDER BY id";

/** Everything under a consent or mandate that a bank has not refused counts, answered or not. */
const SPENT = "SELECT p.made_on AS \"on\", d.amount_pence AS amountPence FROM payments p JOIN debts d ON d.id = p.debt_id ";
const SPENT_BY_CONSENT = SPENT + "WHERE p.vrp_consent_id = ? AND p.state IN ('submitting', 'settled')";
const SPENT_BY_MANDATE = SPENT + "WHERE p.mandate_id = ? AND p.state IN ('submitting', 'settled')";

const sumOf = (payments: ReadonlyArray<VrpPayment>) => payments.reduce((total, { amountPence }) => total + amountPence, 0);

const routesOf = (debt: DebtRow): ReadonlyArray<RecoveryRoute> => (debt.stopped ? [] : recoveryRoutes(debt.reasonCode));

function viewDebt(debt: DebtRow): DebtView {
  const { state, authorisationUrl, linkExpiresAt } = debt;
  return {
    debtId: debt.id,
    collectedOn: debt.collectedOn,
    amountPence: debt.amountPence,
    display: formatGbp(debt.amountPence),
    status: state === "settled" ? "settled" : state === "submitting" ? "in-progress" : "owed",
    routes: state === null || state === "offered" ? routesOf(debt) : [],
    link:
      state === "offered" && authorisationUrl !== null && linkExpiresAt !== null
        ? { authorisationUrl, expiresAt: new Date(linkExpiresAt).toISOString() }
        : null,
  };
}

const viewConsent = ({ id, state, terms, authorisationUrl }: ConsentRow): VrpConsentView => ({
  consentId: id,
  state,
  terms: JSON.parse(terms) as VrpTerms,
  authorisationUrl: state === "awaiting" ? authorisationUrl : null,
});

/** The bank's idempotency key as well as our own id, so it has to fit in 40 characters. */
const paymentKey = (debtId: string, earlier: number) => `${debtId.slice(0, 32)}-${earlier + 1}`;

const nextPaymentKey = (tx: HeraSyncTx, debtId: string) =>
  tx.gen(function* () {
    const [row] = yield* tx.query<{ earlier: number }>("SELECT COUNT(*) AS earlier FROM payments WHERE debt_id = ?", [debtId]);
    return paymentKey(debtId, row?.earlier ?? 0);
  });

/** Claims the debt for a new link, and has the bank asked for it however often that takes. */
const offerLink = (tx: HeraSyncTx, debtId: string, madeOn: string) =>
  tx.gen(function* () {
    const id = yield* nextPaymentKey(tx, debtId);
    yield* PAYMENTS.insert(tx, { id, debt_id: debtId, route: "pay-by-bank", state: "offered", made_on: madeOn });
    yield* tx.enqueueOperation({ id: `link:${id}`, op: "createLink", payload: { paymentId: id } });
    return id;
  });

/** Notes when an order was first sent, before it is sent, so a repeat can tell how old it is. */
const writeReconcileKey = (tx: HeraSyncTx, paymentId: string, now: number) =>
  tx.gen(function* () {
    yield* tx.exec("UPDATE payments SET sent_at = ? WHERE id = ? AND sent_at IS NULL", [now, paymentId]);
    const [payment] = yield* tx.query<PaymentRow>(PAYMENT_BY_ID, [paymentId]);
    return payment;
  });

/** Mints an order for a payment that holds its debt's claim and can still be sent without paying twice. */
const reserveOrder = verifier(
  {
    name: "Collections.reserveOrder",
    from: ["srn:obj:payments/collection#scheduled"],
    to: "srn:obj:payments/collection#reserved",
    anchor: { srn: "srn:res:cloudflare/do/payment-ledger", probe: "infra:payment-ledger-one-claim" },
  },
  Hera.fn("Collections.reserveOrder.check")(function* (payment: PaymentRow, now: number) {
    const { id, state, route, bankConsentId, amountPence, reference, sentAt } = payment;
    if (state !== "submitting" || bankConsentId === null || sentAt === null) {
      return yield* HeraError.conflict("Payment does not hold its debt");
    }
    if (now - sentAt > RESEND_WINDOW_MS) {
      return yield* new HeraOperationFatalError({ reason: "No answer from the bank while it would still recognise a repeat" });
    }
    return { key: id, route, bankConsentId, amountPence, reference } satisfies PaymentOrder;
  }),
);

/** A status the standard does not define tells us nothing, so the caller has to stop. */
const readable = <A>(code: Result.Result<A, unknown>) =>
  Result.match(code, {
    onSuccess: (state) => Effect.succeed(state),
    onFailure: () => Effect.fail(HeraError.badGateway("The bank gave a status outside the standard")),
  });

const PaymentRef = Schema.Struct({ paymentId: Schema.String });

/**
 * One brand's unpaid Direct Debits and every attempt to recover them. A debt is claimed in the same
 * transaction that queues the bank call for it, and stays claimed until the bank says the money did not
 * move. Whatever collects a debt has to take that claim first.
 */
export class PaymentLedger extends Hera.TenantDurableObject.configure({ service: SERVICE, migrations: MIGRATIONS }) {
  static readonly operations = {
    createLink: HeraOperation.define({
      payload: PaymentRef,
      result: Schema.Void,
      run: ({ paymentId }, _ctx, self: PaymentLedger) => self.#createLink(paymentId),
    }),
    submitPayment: HeraOperation.define({
      payload: PaymentRef,
      result: Schema.Void,
      run: ({ paymentId }, _ctx, self: PaymentLedger) => self.#submitPayment(paymentId),
    }),
    deleteVrpConsent: HeraOperation.define({
      payload: Schema.Struct({ bankConsentId: Schema.String }),
      result: Schema.Void,
      run: ({ bankConsentId }, _ctx, self: PaymentLedger) => self.bank.deleteVrpConsent(bankConsentId),
    }),
  };
  declare readonly operations: HeraOperations<typeof PaymentLedger.operations>;

  static readonly jobs: HeraJobRegistry<PaymentLedger> = { checkBanks: (_nowMs, self) => self.#checkBanks() };
  declare readonly jobs: HeraJobScheduler<"checkBanks">;

  protected readonly bank: OpenBankingPort = openBanking;

  /** Takes one Bacs return. Only an unpaid collection makes a debt, and a repeat of it changes nothing. */
  readonly #takeReturn = Hera.fn("PaymentLedger.takeReturn")(function* (this: PaymentLedger, event: BacsReturnEvent) {
    if (SERVICE_USERS[event.sun].orgId !== this.orgId) {
      return yield* HeraError.forbidden("Return event belongs to another service user");
    }
    // Invented returns must never reach a real bank, nor real debts be settled by an invented one.
    if (event.source !== this.bank.source) {
      return yield* HeraError.conflict("Return event and bank connection are not from the same source");
    }
    const { reference, effectiveOn } = event;
    // Reason 2 means the payer has died in every report except DDICA.
    const died = event.reportType !== "DDICA" && event.reasonCode === "2";
    if (event.reportType !== "ARUDD" && !died) return;
    const today = ukDate(this.now());

    yield* this.db.transactWithOutbox(function* (tx) {
      if (died) yield* tx.exec("INSERT INTO stopped (reference) VALUES (?) ON CONFLICT DO NOTHING", [reference]);
      if (event.reportType === "ARUDD" && event.transactionCode === "18") {
        // The same money, asked for again and unpaid again. A second debt here would collect it twice.
        const known = yield* tx.query(
          `UPDATE debts SET reason_code = CASE WHEN returned_on < ? THEN ? ELSE reason_code END, returned_on = MAX(returned_on, ?)
           WHERE reference = ? AND amount_pence = ? RETURNING id`,
          [effectiveOn, event.reasonCode, effectiveOn, reference, event.amountPence],
        );
        if (known.length === 0) return yield* HeraError.conflict("Re-presented collection has no first return yet");
      } else if (event.reportType === "ARUDD") {
        yield* tx.exec(
          `INSERT INTO debts (id, reference, amount_pence, collected_on, reason_code, returned_on) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
          [event.eventId, reference, event.amountPence, event.collectedOn, event.reasonCode, effectiveOn],
        );
      }
      for (const debt of yield* tx.query<DebtRow>(DEBTS_BY_REFERENCE, [reference])) {
        const linkable = routesOf(debt).includes("pay-by-bank");
        if (debt.paymentId === null && linkable) yield* offerLink(tx, debt.id, today);
        if (debt.paymentId !== null && debt.state === "offered" && !linkable) {
          yield* PAYMENTS.transition(tx, debt.paymentId, { from: ["offered"], to: "withdrawn" });
        }
      }
    });
  });

  /** Asks the bank for the link of an offered payment. The bank answers a repeat with the same consent. */
  readonly #createLink = Hera.fn("PaymentLedger.createLink")(function* (this: PaymentLedger, paymentId: string) {
    const [payment] = yield* this.db.query<PaymentRow>(PAYMENT_BY_ID, [paymentId]);
    if (payment?.state !== "offered" || payment.bankConsentId !== null) return;
    const { reference, amountPence } = payment;
    const link = yield* this.bank.createPaymentConsent({ key: paymentId, amountPence, reference });
    yield* this.db.exec(
      "UPDATE payments SET bank_consent_id = ?, authorisation_url = ?, link_expires_at = ? WHERE id = ? AND state = 'offered'",
      [link.bankConsentId, link.authorisationUrl, link.expiresAt, paymentId],
    );
    yield* this.jobs.ensure("checkBanks", this.now() + CHECK_INTERVAL_MS);
  });

  /** Sends one claimed payment to the bank. Every attempt carries the same key, so the bank pays once. */
  readonly #submitPayment = Hera.fn("PaymentLedger.submitPayment")(function* (this: PaymentLedger, paymentId: string) {
    const now = this.now();
    const [before] = yield* this.db.query<PaymentRow>(PAYMENT_BY_ID, [paymentId]);
    if (before?.state !== "submitting" || before.bankPaymentId !== null) return;
    if (before.route === "vrp" && before.sentAt === null && before.vrpConsentState !== "authorised") {
      // The payer withdrew the consent before the order was ever sent.
      return yield* this.#recordAnswer(before, null, "rejected");
    }
    const payment = yield* this.db.transactSync((tx) => writeReconcileKey(tx, paymentId, now));
    if (payment === undefined) return;
    const order: Minted<PaymentOrder, "reserved"> = yield* reserveOrder(payment, now);
    const { bankPaymentId, status } = yield* this.bank.executePaymentRail(order);
    yield* this.#recordAnswer(payment, bankPaymentId, paymentOutcome(status));
  });

  readonly #recordAnswer = Hera.fn("PaymentLedger.recordAnswer")(function* (
    this: PaymentLedger,
    { id, debtId, route }: PaymentRow,
    bankPaymentId: string | null,
    outcome: ReturnType<typeof paymentOutcome>,
  ) {
    const now = this.now();
    if (outcome === "pending") {
      yield* this.db.exec("UPDATE payments SET bank_payment_id = ? WHERE id = ? AND state = 'submitting'", [bankPaymentId, id]);
      return yield* this.jobs.ensure("checkBanks", now + CHECK_INTERVAL_MS);
    }
    yield* this.db.transactWithOutbox(function* (tx) {
      const moved = yield* PAYMENTS.transition(tx, id, { from: ["submitting"], to: outcome, set: { bank_payment_id: bankPaymentId } });
      // A payer whose consent did not work has not been asked yet. One whose own payment failed knows.
      if (!moved.matched || outcome !== "rejected" || route !== "vrp") return;
      const [debt] = yield* tx.query<DebtRow>(DEBT_BY_ID, [debtId]);
      if (debt !== undefined && routesOf(debt).includes("pay-by-bank")) yield* offerLink(tx, debtId, ukDate(now));
    });
  });

  /** Asks the bank where one unfinished payment stands, and records what it says. */
  readonly #checkPayment = Hera.fn("PaymentLedger.checkPayment")(function* (this: PaymentLedger, payment: PaymentRow) {
    const { id, state, bankConsentId, bankPaymentId, linkExpiresAt } = payment;
    if (state === "submitting") {
      // With no payment id yet, `submitPayment` is still trying.
      if (bankPaymentId === null) return;
      const { status } = yield* this.bank.readPayment(bankPaymentId);
      return yield* this.#recordAnswer(payment, bankPaymentId, paymentOutcome(status));
    }
    if (bankConsentId === null || linkExpiresAt === null) return yield* this.#createLink(id);

    const { status } = yield* this.bank.readPaymentConsent(bankConsentId);
    const consent = yield* readable(readPaymentConsentCode(status));
    const lapsed = consent === "awaiting" && this.now() >= linkExpiresAt;
    yield* this.db.transactWithOutbox(function* (tx) {
      if (consent === "authorised") {
        const moved = yield* PAYMENTS.transition(tx, id, { from: ["offered"], to: "submitting" });
        if (moved.matched) yield* tx.enqueueOperation({ id: `pay:${id}`, op: "submitPayment", payload: { paymentId: id } });
      } else if (consent === "rejected" || lapsed) {
        yield* PAYMENTS.transition(tx, id, { from: ["offered"], to: "withdrawn" });
      }
    });
  });

  /** Follows up payers who never came back from their bank and payments it had not finished. */
  readonly #checkBanks = Hera.fn("PaymentLedger.checkBanks")(function* (this: PaymentLedger) {
    const payments = yield* this.db.query<PaymentRow>(UNFINISHED_OLDEST_FIRST, [CHECKS_PER_PASS]);
    for (const payment of payments) {
      yield* this.db.exec("UPDATE payments SET checked_at = ? WHERE id = ?", [this.now(), payment.id]);
      // One bank that is down must not hold up the others.
      yield* this.#checkPayment(payment).pipe(
        Effect.catch(({ code }) => this.logger.warn("collections.bank_check_failed", { paymentId: payment.id, code })),
      );
    }
    return payments.length === 0 ? null : this.now() + CHECK_INTERVAL_MS;
  });

  /** Reads one consent, first bringing it up to date with the bank unless it has ended for good. */
  readonly #refreshConsent = Hera.fn("PaymentLedger.refreshConsent")(function* (this: PaymentLedger, consentId: string) {
    const read = () => this.db.query<ConsentRow>(CONSENT_BY_ID, [consentId]);
    const [consent] = yield* read();
    if (consent === undefined) return yield* HeraError.notFound("No such consent");
    const { state, statusAt: knownAt, bankConsentId } = consent;
    if (bankConsentId === null || state === "withdrawn" || state === "rejected" || state === "expired") return consent;

    const answer = yield* this.bank.readVrpConsent(bankConsentId);
    const to = yield* readable(readVrpConsentCode(answer.status));
    if (to === state || to === "awaiting") return consent;
    const newer = { where: "status_at <= ?", params: [knownAt], set: { status_at: Math.max(answer.statusAt, knownAt) } } as const;
    yield* this.db.transactSync((tx) => {
      switch (to) {
        case "authorised":
          return VRP_CONSENTS.transition(tx, consentId, { from: ["awaiting", "cancelled"], to, ...newer });
        case "rejected":
          return VRP_CONSENTS.transition(tx, consentId, { from: ["awaiting"], to, ...newer });
        case "cancelled":
          return VRP_CONSENTS.transition(tx, consentId, { from: ["awaiting", "authorised"], to, ...newer });
        case "expired":
          return VRP_CONSENTS.transition(tx, consentId, { from: ["awaiting", "authorised", "cancelled"], to, ...newer });
      }
    });
    const [updated] = yield* read();
    return updated ?? consent;
  });

  readonly #viewDebt = Hera.fn("PaymentLedger.viewDebt")(function* (this: PaymentLedger, debtId: string) {
    const [debt] = yield* this.db.query<DebtRow>(DEBT_BY_ID, [debtId]);
    return debt === undefined ? yield* HeraError.notFound("No such debt") : viewDebt(debt);
  });

  readonly #recover = Hera.fn("PaymentLedger.recover")(function* (this: PaymentLedger, reference: string) {
    const { source } = this.bank;
    if (!this.isInitialized()) return { source, reference, debts: [], consents: [] };
    const today = ukDate(this.now());
    for (const payment of yield* this.db.query<PaymentRow>(UNFINISHED_BY_REFERENCE, [reference])) yield* this.#checkPayment(payment);

    const offered = yield* this.db.transactWithOutbox(function* (tx) {
      const ids: Array<string> = [];
      for (const debt of yield* tx.query<DebtRow>(DEBTS_BY_REFERENCE, [reference])) {
        if (debt.paymentId === null && routesOf(debt).includes("pay-by-bank")) ids.push(yield* offerLink(tx, debt.id, today));
      }
      return ids;
    });
    // The payer is waiting, so ask now. The queued request then finds the link already there.
    for (const paymentId of offered) yield* this.#createLink(paymentId);

    const consents = [];
    for (const { id } of yield* this.db.query<ConsentRow>(CONSENTS_BY_REFERENCE, [reference])) {
      consents.push(viewConsent(yield* this.#refreshConsent(id)));
    }
    const debts = yield* this.db.query<DebtRow>(DEBTS_BY_REFERENCE, [reference]);
    return { source, reference, debts: debts.map(viewDebt), consents };
  });

  readonly #openConsent = Hera.fn("PaymentLedger.openConsent")(function* (this: PaymentLedger, request: VrpConsentRequest) {
    const { consentId, reference, maxPaymentPence, periodicLimits } = request;
    const now = this.now();
    const today = ukDate(now);
    const asked: VrpTerms = {
      type: "commercial",
      createdOn: today,
      validFrom: today,
      validTo: request.validTo as VrpTerms["validTo"],
      maxPaymentPence,
      periodicLimits,
    };
    const terms = yield* Result.match(checkVrpTerms(asked), {
      onSuccess: (checked) => Effect.succeed(checked),
      onFailure: ({ message }) => Effect.fail(HeraError.badRequest(message)),
    });
    const consent = yield* this.db.transactSync(function* (tx) {
      const [known] = yield* tx.query<ConsentRow>(CONSENT_BY_ID, [consentId]);
      if (known !== undefined) {
        const { createdOn, validFrom } = JSON.parse(known.terms) as VrpTerms;
        const same = known.reference === reference && known.terms === JSON.stringify({ ...terms, createdOn, validFrom });
        return same ? known : yield* HeraError.conflict("This consent id is already in use for something else");
      }
      yield* VRP_CONSENTS.insert(tx, { id: consentId, reference, terms: JSON.stringify(terms), state: "awaiting", status_at: 0 });
      return undefined;
    });
    if (consent === undefined || consent.bankConsentId === null) {
      const { bankConsentId, authorisationUrl } = yield* this.bank.createVrpConsent({ key: consentId, reference, terms });
      yield* this.db.exec("UPDATE vrp_consents SET bank_consent_id = ?, authorisation_url = ? WHERE id = ?", [
        bankConsentId,
        authorisationUrl,
        consentId,
      ]);
    }
    return viewConsent(yield* this.#refreshConsent(consentId));
  });

  readonly #withdrawConsent = Hera.fn("PaymentLedger.withdrawConsent")(function* (this: PaymentLedger, ref: VrpConsentRef) {
    const consent = yield* this.db.transactWithOutbox(function* (tx) {
      const [known] = yield* tx.query<ConsentRow>(CONSENT_BY_ID, [ref.consentId]);
      if (known?.reference !== ref.reference) return yield* HeraError.notFound("No such consent");
      const { matched } = yield* VRP_CONSENTS.transition(tx, known.id, { from: ["awaiting", "authorised", "cancelled"], to: "withdrawn" });
      if (matched && known.bankConsentId !== null) {
        yield* tx.enqueueOperation({ id: `delete:${known.id}`, op: "deleteVrpConsent", payload: { bankConsentId: known.bankConsentId } });
      }
      return matched ? { ...known, state: "withdrawn" as const } : known;
    });
    return viewConsent(consent);
  });

  readonly #collectByVrp = Hera.fn("PaymentLedger.collectByVrp")(function* (this: PaymentLedger, collection: VrpCollection) {
    const { mandate, debtId, consentId } = collection;
    if (SERVICE_USERS[mandate.serviceUserNumber].orgId !== this.orgId) {
      return yield* HeraError.forbidden("Mandate is for another service user");
    }
    if (!this.isInitialized()) return yield* HeraError.notFound("No such debt");
    // The payer may have revoked the consent at their bank since we last looked.
    yield* this.#refreshConsent(consentId);
    const today = ukDate(this.now());

    // Every check comes before the first write, and a refusal rolls the transaction back.
    yield* this.db.transactWithOutbox(function* (tx) {
      const [debt] = yield* tx.query<DebtRow>(DEBT_BY_ID, [debtId]);
      const [consent] = yield* tx.query<ConsentRow>(CONSENT_BY_ID, [consentId]);
      if (debt === undefined || consent?.reference !== debt.reference) return yield* HeraError.notFound("No such debt");
      if (debt.state === "submitting" || debt.state === "settled") {
        if (debt.vrpConsentId === consentId) return;
        return yield* HeraError.conflict("This debt is already being paid, or is paid");
      }
      if (!routesOf(debt).includes("vrp")) return yield* HeraError.conflict("This debt cannot be collected without the payer");

      const { amountPence } = debt;
      const underMandate = yield* tx.query<VrpPayment>(SPENT_BY_MANDATE, [mandate.mandateId]);
      if (sumOf(underMandate) + amountPence > mandate.maxPence) return yield* HeraError.forbidden("Mandate does not cover this amount");
      const check = checkVrpPayment(
        { state: consent.state, terms: JSON.parse(consent.terms) as VrpTerms },
        { on: today, amountPence, payee: "business" },
        yield* tx.query<VrpPayment>(SPENT_BY_CONSENT, [consentId]),
      );
      if (check.status === "refused") return yield* new VrpRefusedError({ rules: check.refusals.map(({ rule }) => rule) });

      // Safe even if the payer has just approved the link: a withdrawn payment is never submitted.
      if (debt.paymentId !== null) yield* PAYMENTS.transition(tx, debt.paymentId, { from: ["offered"], to: "withdrawn" });
      const id = yield* nextPaymentKey(tx, debtId);
      yield* PAYMENTS.insert(tx, {
        id,
        debt_id: debtId,
        route: "vrp",
        state: "submitting",
        vrp_consent_id: consentId,
        mandate_id: mandate.mandateId,
        made_on: today,
      });
      yield* tx.enqueueOperation({ id: `pay:${id}`, op: "submitPayment", payload: { paymentId: id } });
    });
    return yield* this.#viewDebt(debtId);
  });

  takeReturn(event: BacsReturnEvent, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({ name: "takeReturn", service: SERVICE, input: BacsReturnEvent, handler: (input) => this.#takeReturn(input) })(event, meta);
  }

  recovery(query: RecoveryQuery, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "recovery",
      service: SERVICE,
      input: RecoveryQuery,
      handler: ({ reference }) => this.#recover(reference),
    })(query, meta);
  }

  openVrpConsent(request: VrpConsentRequest, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({ name: "openVrpConsent", service: SERVICE, input: VrpConsentRequest, handler: (input) => this.#openConsent(input) })(request, meta);
  }

  withdrawVrpConsent(ref: VrpConsentRef, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({ name: "withdrawVrpConsent", service: SERVICE, input: VrpConsentRef, handler: (input) => this.#withdrawConsent(input) })(ref, meta);
  }

  collectByVrp(collection: VrpCollection, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({ name: "collectByVrp", service: SERVICE, input: VrpCollection, handler: (input) => this.#collectByVrp(input) })(collection, meta);
  }
}
