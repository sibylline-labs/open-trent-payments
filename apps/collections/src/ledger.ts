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
  type IsoDate,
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
import { BacsReturnEvent, type ReturnSource, SERVICE_USERS, type ServiceUserNumber } from "../../bacs-ingest/src/contract.ts";
import {
  BankStatement,
  CollectionFile,
  type DebtView,
  type Reconciliation,
  ReconciliationQuery,
  RecoveryQuery,
  SuspenseAllocation,
  VrpCollection,
  VrpConsentRef,
  VrpConsentRequest,
  type VrpConsentView,
} from "./contract.ts";
import {
  EMPTY_BOOKS,
  findSuspenseCredit,
  JOURNAL_MIGRATION,
  postAllocation,
  postCollectionFile,
  postIndemnity,
  postReturn,
  postSettlement,
  postStatementLine,
  readBooks,
} from "./journal.ts";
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
        reason_code TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX debts_by_reference ON debts (reference);
      CREATE TABLE representations (
        id TEXT PRIMARY KEY,
        reference TEXT NOT NULL,
        amount_pence INTEGER NOT NULL,
        collected_on TEXT NOT NULL,
        reason_code TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX representations_by_reference ON representations (reference, amount_pence);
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
  JOURNAL_MIGRATION,
];

const PAYMENTS = HeraStateMachine.define({ table: "payments", pk: "id", column: "state", ...PAYMENT_STATES });
const VRP_CONSENTS = HeraStateMachine.define({ table: "vrp_consents", pk: "id", column: "state", ...VRP_CONSENT_STATES });

const CHECK_INTERVAL_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Early morning in the UK all year, once the day before is over. */
const RECONCILE_AT = "0 6 * * *";
/** Payments asked about in one pass, so that a brand never exceeds a bank's fair use. */
const CHECKS_PER_PASS = 100;
/** Enough to outlast any outage: a failed call is tried again every five minutes at most. */
const maxAttempts = 10_000;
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
  /** Why it came back again each time it was re-presented, comma-separated. */
  readonly laterReasons: string | null;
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
  readonly vrpConsentId: string | null;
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

/**
 * Bacs lets an unpaid collection be presented again for a month, for the same amount, and its report does
 * not say which collection that was. So a further return counts against every debt it could belong to.
 * Working this out on each read means the returns can arrive in any order.
 */
const LATER_REASONS =
  "(SELECT group_concat(r.reason_code) FROM representations r WHERE r.reference = d.reference AND r.amount_pence = d.amount_pence " +
  "AND r.collected_on BETWEEN d.collected_on AND date(d.collected_on, '+31 days')) AS laterReasons, ";
const SELECT_DEBTS =
  "SELECT d.id, d.reference, d.amount_pence AS amountPence, d.collected_on AS collectedOn, d.reason_code AS reasonCode, " +
  LATER_REASONS +
  "s.reference IS NOT NULL AS stopped, p.id AS paymentId, p.state, p.vrp_consent_id AS vrpConsentId, " +
  "p.authorisation_url AS authorisationUrl, p.link_expires_at AS linkExpiresAt FROM debts d " +
  "LEFT JOIN stopped s ON s.reference = d.reference " +
  "LEFT JOIN payments p ON p.debt_id = d.id AND p.state IN ('offered', 'submitting', 'settled') ";
const DEBT_BY_ID = SELECT_DEBTS + "WHERE d.id = ?";
const DEBTS_BY_REFERENCE = SELECT_DEBTS + "WHERE d.reference = ? ORDER BY d.collected_on, d.id";

const SELECT_PAYMENTS =
  "SELECT p.id, p.route, p.state, p.debt_id AS debtId, d.reference, d.amount_pence AS amountPence, " +
  "COALESCE(c.bank_consent_id, p.bank_consent_id) AS bankConsentId, p.link_expires_at AS linkExpiresAt, " +
  "p.bank_payment_id AS bankPaymentId, p.sent_at AS sentAt, p.vrp_consent_id AS vrpConsentId FROM payments p " +
  "JOIN debts d ON d.id = p.debt_id LEFT JOIN vrp_consents c ON c.id = p.vrp_consent_id ";
const PAYMENT_BY_ID = SELECT_PAYMENTS + "WHERE p.id = ?";
const UNFINISHED_BY_REFERENCE = SELECT_PAYMENTS + "WHERE d.reference = ? AND p.state IN ('offered', 'submitting')";
const UNFINISHED_OLDEST_FIRST = SELECT_PAYMENTS + "WHERE p.state IN ('offered', 'submitting') ORDER BY p.checked_at LIMIT ?";

const SELECT_CONSENTS =
  "SELECT id, reference, terms, state, status_at AS statusAt, bank_consent_id AS bankConsentId, " +
  "authorisation_url AS authorisationUrl FROM vrp_consents ";
const CONSENT_BY_ID = SELECT_CONSENTS + "WHERE id = ?";
const CONSENTS_BY_REFERENCE = SELECT_CONSENTS + "WHERE reference = ? ORDER BY id";

/** A payment of this reference and amount whose cash may already be in suspense, because the bank has still to say it paid. */
const UNCONFIRMED_PAYMENT =
  "SELECT p.id FROM payments p JOIN debts d ON d.id = p.debt_id WHERE p.state = 'submitting' AND d.reference = ? AND d.amount_pence = ? LIMIT 1";

/** Everything under a consent or mandate that a bank has not refused counts, answered or not. */
const SPENT = "SELECT p.made_on AS \"on\", d.amount_pence AS amountPence FROM payments p JOIN debts d ON d.id = p.debt_id ";
const SPENT_BY_CONSENT = SPENT + "WHERE p.vrp_consent_id = ? AND p.id <> ? AND p.state IN ('submitting', 'settled')";
const SPENT_BY_MANDATE = SPENT + "WHERE p.mandate_id = ? AND p.state IN ('submitting', 'settled')";

const sumOf = (payments: ReadonlyArray<VrpPayment>) => payments.reduce((total, { amountPence }) => total + amountPence, 0);

/** Every return of a debt has to allow a route, so a later one can only narrow what an earlier one left. */
function routesOf({ stopped, reasonCode, laterReasons }: DebtRow): ReadonlyArray<RecoveryRoute> {
  if (stopped) return [];
  const later = (laterReasons?.split(",") ?? []) as ReadonlyArray<AruddReasonCode>;
  return recoveryRoutes(reasonCode).filter((route) => later.every((reason) => recoveryRoutes(reason).includes(route)));
}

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

/** Claims the debt for a new link and queues the request to the bank. */
const offerLink = (tx: HeraSyncTx, debtId: string, madeOn: string) =>
  tx.gen(function* () {
    const id = yield* nextPaymentKey(tx, debtId);
    yield* PAYMENTS.insert(tx, { id, debt_id: debtId, route: "pay-by-bank", state: "offered", made_on: madeOn });
    yield* tx.enqueueOperation({ id: `link:${id}`, op: "createLink", payload: { paymentId: id } });
    return id;
  });

/** The rules a payment of this debt under this consent would break today, `paymentId` itself not counted as spent. */
const vrpRefusals = (tx: HeraSyncTx, consent: ConsentRow, { amountPence }: DebtRow, today: IsoDate, paymentId: string) =>
  tx.gen(function* () {
    const check = checkVrpPayment(
      { state: consent.state, terms: JSON.parse(consent.terms) as VrpTerms },
      { on: today, amountPence, payee: "business" },
      yield* tx.query<VrpPayment>(SPENT_BY_CONSENT, [consent.id, paymentId]),
    );
    return check.status === "refused" ? check.refusals.map(({ rule }) => rule) : [];
  });

/**
 * Notes when an order is first sent, before it is sent, so a repeat can tell how old it is. What was
 * true when the debt was claimed may not be by now, so the first send is checked again: `sentAt` stays
 * null when the payment may no longer be made. Once an order has been tried it may have reached the
 * bank, so it is always followed up: only the bank knows whether the money moved.
 */
const writeReconcileKey = (tx: HeraSyncTx, paymentId: string, now: number) =>
  tx.gen(function* () {
    const [payment] = yield* tx.query<PaymentRow>(PAYMENT_BY_ID, [paymentId]);
    if (payment?.state !== "submitting" || payment.bankPaymentId !== null) return undefined;
    if (payment.sentAt !== null) return payment;

    const today = ukDate(now);
    const [debt] = yield* tx.query<DebtRow>(DEBT_BY_ID, [payment.debtId]);
    if (debt === undefined || !routesOf(debt).includes(payment.route)) return payment;
    if (payment.route === "vrp") {
      const [consent] = yield* tx.query<ConsentRow>(CONSENT_BY_ID, [payment.vrpConsentId]);
      if (consent === undefined || (yield* vrpRefusals(tx, consent, debt, today, paymentId)).length > 0) return payment;
    }
    yield* tx.exec("UPDATE payments SET sent_at = ?, made_on = ? WHERE id = ?", [now, today, paymentId]);
    return { ...payment, sentAt: now };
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

const deleteAtBank = (tx: HeraSyncTx, consentId: string, bankConsentId: string) =>
  tx.enqueueOperation({ id: `delete:${consentId}`, op: "deleteVrpConsent", payload: { bankConsentId } });

/** Ends a consent for good and tells the bank. Answers whether there was anything left to end. */
const withdraw = (tx: HeraSyncTx, { id, bankConsentId }: ConsentRow) =>
  tx.gen(function* () {
    const { matched } = yield* VRP_CONSENTS.transition(tx, id, { from: ["awaiting", "authorised", "cancelled"], to: "withdrawn" });
    if (matched && bankConsentId !== null) yield* deleteAtBank(tx, id, bankConsentId);
    return matched;
  });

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
      maxAttempts,
      run: ({ paymentId }, _ctx, self: PaymentLedger) => self.#createLink(paymentId),
    }),
    submitPayment: HeraOperation.define({
      payload: PaymentRef,
      result: Schema.Void,
      maxAttempts,
      run: ({ paymentId }, _ctx, self: PaymentLedger) => self.#submitPayment(paymentId),
    }),
    deleteVrpConsent: HeraOperation.define({
      payload: Schema.Struct({ bankConsentId: Schema.String }),
      result: Schema.Void,
      maxAttempts,
      run: ({ bankConsentId }, _ctx, self: PaymentLedger) => self.bank.deleteVrpConsent(bankConsentId),
    }),
  };
  declare readonly operations: HeraOperations<typeof PaymentLedger.operations>;

  static readonly jobs: HeraJobRegistry<PaymentLedger> = {
    checkBanks: (_nowMs, self) => self.#checkBanks(),
    reconcile: (_nowMs, self) => self.#reconcileYesterday(),
  };
  declare readonly jobs: HeraJobScheduler<"checkBanks" | "reconcile">;

  protected readonly bank: OpenBankingPort = openBanking;

  /** Invented money must never reach a real bank or a real ledger, nor real debts be settled by an invented one. */
  readonly #accept = Hera.fn("PaymentLedger.accept")(function* (this: PaymentLedger, { sun, source }: { readonly sun: ServiceUserNumber; readonly source: ReturnSource }) {
    if (SERVICE_USERS[sun].orgId !== this.orgId) return yield* HeraError.forbidden("This belongs to another service user");
    if (source !== this.bank.source) return yield* HeraError.conflict("This and the bank connection are not from the same source");
  });

  /** Takes one Bacs return. Only an unpaid collection makes a debt, and a repeat of it changes nothing. */
  readonly #takeReturn = Hera.fn("PaymentLedger.takeReturn")(function* (this: PaymentLedger, event: BacsReturnEvent) {
    yield* this.#accept(event);
    const { reference, eventId: id } = event;
    // Reason 2 means the payer has died in every report except DDICA.
    const died = event.reportType !== "DDICA" && event.reasonCode === "2";
    const today = ukDate(this.now());
    const { jobs } = this;
    if (event.reportType === "DDICA") {
      const { amountPence } = event;
      return yield* this.db.transactSync(function* (tx) {
        yield* postIndemnity(tx, today, { id, reference, amountPence });
        yield* jobs.ensure("reconcile", RECONCILE_AT);
      });
    }
    if (event.reportType !== "ARUDD" && !died) return;

    yield* this.db.transactWithOutbox(function* (tx) {
      if (died) {
        yield* tx.exec("INSERT INTO stopped (reference) VALUES (?) ON CONFLICT DO NOTHING", [reference]);
        for (const consent of yield* tx.query<ConsentRow>(CONSENTS_BY_REFERENCE, [reference])) yield* withdraw(tx, consent);
      }
      if (event.reportType === "ARUDD") {
        // The same money, asked for again and unpaid again, is not a second debt: that would collect it twice.
        const table = event.transactionCode === "18" ? "representations" : "debts";
        yield* tx.exec("INSERT INTO " + table + " (id, reference, amount_pence, collected_on, reason_code) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING", [
          id,
          reference,
          event.amountPence,
          event.collectedOn,
          event.reasonCode,
        ]);
        yield* postReturn(tx, today, { id, reference, amountPence: event.amountPence });
        yield* jobs.ensure("reconcile", RECONCILE_AT);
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
    const payment = yield* this.db.transactSync((tx) => writeReconcileKey(tx, paymentId, now));
    if (payment === undefined) return;
    if (payment.sentAt === null) return yield* this.#recordAnswer(payment, null, "rejected");
    const order: Minted<PaymentOrder, "reserved"> = yield* reserveOrder(payment, now);
    if (payment.vrpConsentId !== null) {
      const [consent] = yield* this.db.query<ConsentRow>(CONSENT_BY_ID, [payment.vrpConsentId]);
      // Once the bank has dropped the consent, a repeat can only find the first order, never make a new one.
      if (consent?.state === "withdrawn") yield* this.bank.deleteVrpConsent(order.bankConsentId);
    }
    const { bankPaymentId, status } = yield* this.bank.executePaymentRail(order);
    yield* this.#recordAnswer(payment, bankPaymentId, paymentOutcome(status));
  });

  readonly #recordAnswer = Hera.fn("PaymentLedger.recordAnswer")(function* (
    this: PaymentLedger,
    { id, debtId, route, reference, amountPence }: PaymentRow,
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
      if (moved.matched && outcome === "settled") yield* postSettlement(tx, ukDate(now), { id, reference, amountPence });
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

  /** For work on several banks' answers, where one bank that is down must not hold up the others. */
  readonly #orCarryOn = <A>(id: string, effect: Effect.Effect<A, { readonly code: string }>) =>
    effect.pipe(Effect.catch(({ code }) => this.logger.warn("collections.bank_check_failed", { id, code })));

  /** Follows up payers who never came back from their bank and payments it had not finished. */
  readonly #checkBanks = Hera.fn("PaymentLedger.checkBanks")(function* (this: PaymentLedger) {
    const payments = yield* this.db.query<PaymentRow>(UNFINISHED_OLDEST_FIRST, [CHECKS_PER_PASS]);
    for (const payment of payments) {
      yield* this.db.exec("UPDATE payments SET checked_at = ? WHERE id = ?", [this.now(), payment.id]);
      yield* this.#orCarryOn(payment.id, this.#checkPayment(payment));
    }
    return payments.length === 0 ? null : this.now() + CHECK_INTERVAL_MS;
  });

  /** Brings one consent up to date with the bank, unless it has ended for good. */
  readonly #refreshConsent = Hera.fn("PaymentLedger.refreshConsent")(function* (this: PaymentLedger, consentId: string) {
    const [consent] = yield* this.db.query<ConsentRow>(CONSENT_BY_ID, [consentId]);
    if (consent === undefined) return yield* HeraError.notFound("No such consent");
    const { state, bankConsentId } = consent;
    if (bankConsentId === null || state === "withdrawn" || state === "rejected" || state === "expired") return;

    const { status, statusAt } = yield* this.bank.readVrpConsent(bankConsentId);
    const to = yield* readable(readVrpConsentCode(status));
    // Answers can overtake each other, so an older one never replaces a newer one.
    const newer = { where: "status_at <= ?", params: [statusAt], set: { status_at: statusAt } } as const;
    yield* this.db.transactSync((tx) => {
      switch (to) {
        case "awaiting":
          return tx.succeed(undefined);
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
  });

  readonly #viewConsent = Hera.fn("PaymentLedger.viewConsent")(function* (this: PaymentLedger, consentId: string) {
    const [consent] = yield* this.db.query<ConsentRow>(CONSENT_BY_ID, [consentId]);
    return consent === undefined ? yield* HeraError.notFound("No such consent") : viewConsent(consent);
  });

  readonly #viewDebt = Hera.fn("PaymentLedger.viewDebt")(function* (this: PaymentLedger, debtId: string) {
    const [debt] = yield* this.db.query<DebtRow>(DEBT_BY_ID, [debtId]);
    return debt === undefined ? yield* HeraError.notFound("No such debt") : viewDebt(debt);
  });

  readonly #recover = Hera.fn("PaymentLedger.recover")(function* (this: PaymentLedger, reference: string) {
    const { source } = this.bank;
    if (!this.isInitialized()) return { source, reference, debts: [], consents: [] };
    const today = ukDate(this.now());
    for (const payment of yield* this.db.query<PaymentRow>(UNFINISHED_BY_REFERENCE, [reference])) {
      yield* this.#orCarryOn(payment.id, this.#checkPayment(payment));
    }
    for (const { id } of yield* this.db.query<ConsentRow>(CONSENTS_BY_REFERENCE, [reference])) {
      yield* this.#orCarryOn(id, this.#refreshConsent(id));
    }

    const offered = yield* this.db.transactWithOutbox(function* (tx) {
      const ids: Array<string> = [];
      for (const debt of yield* tx.query<DebtRow>(DEBTS_BY_REFERENCE, [reference])) {
        if (debt.paymentId === null && routesOf(debt).includes("pay-by-bank")) ids.push(yield* offerLink(tx, debt.id, today));
      }
      return ids;
    });
    // The payer is waiting, so ask now. The queued request then finds the link already there.
    for (const paymentId of offered) yield* this.#orCarryOn(paymentId, this.#createLink(paymentId));

    const debts = yield* this.db.query<DebtRow>(DEBTS_BY_REFERENCE, [reference]);
    const consents = yield* this.db.query<ConsentRow>(CONSENTS_BY_REFERENCE, [reference]);
    return { source, reference, debts: debts.map(viewDebt), consents: consents.map(viewConsent) };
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
      const died = yield* tx.query("SELECT reference FROM stopped WHERE reference = ?", [reference]);
      if (died.length > 0) return yield* HeraError.conflict("This customer cannot be asked for a consent");
      yield* VRP_CONSENTS.insert(tx, { id: consentId, reference, terms: JSON.stringify(terms), state: "awaiting", status_at: 0 });
      return undefined;
    });
    if (consent === undefined || (consent.bankConsentId === null && consent.state === "awaiting")) {
      const { bankConsentId, authorisationUrl } = yield* this.bank.createVrpConsent({ key: consentId, reference, terms });
      yield* this.db.transactWithOutbox(function* (tx) {
        yield* tx.exec("UPDATE vrp_consents SET bank_consent_id = ?, authorisation_url = ? WHERE id = ?", [bankConsentId, authorisationUrl, consentId]);
        const [created] = yield* tx.query<ConsentRow>(CONSENT_BY_ID, [consentId]);
        // Withdrawn while the bank was still creating it.
        if (created?.state === "withdrawn") yield* deleteAtBank(tx, consentId, bankConsentId);
      });
    }
    yield* this.#refreshConsent(consentId);
    return yield* this.#viewConsent(consentId);
  });

  readonly #withdrawConsent = Hera.fn("PaymentLedger.withdrawConsent")(function* (this: PaymentLedger, ref: VrpConsentRef) {
    const consent = yield* this.db.transactWithOutbox(function* (tx) {
      const [known] = yield* tx.query<ConsentRow>(CONSENT_BY_ID, [ref.consentId]);
      if (known?.reference !== ref.reference) return yield* HeraError.notFound("No such consent");
      return (yield* withdraw(tx, known)) ? { ...known, state: "withdrawn" as const } : known;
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

    // Every check comes before the debt is claimed, and a refusal rolls the transaction back.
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
      const id = yield* nextPaymentKey(tx, debtId);
      const rules = yield* vrpRefusals(tx, consent, debt, today, id);
      if (rules.length > 0) return yield* new VrpRefusedError({ rules });

      // Safe even if the payer has just approved the link: a withdrawn payment is never submitted.
      if (debt.paymentId !== null) yield* PAYMENTS.transition(tx, debt.paymentId, { from: ["offered"], to: "withdrawn" });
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

  readonly #recordFile = Hera.fn("PaymentLedger.recordFile")(function* (this: PaymentLedger, file: CollectionFile) {
    yield* this.#accept(file);
    const today = ukDate(this.now());
    const { jobs } = this;
    yield* this.db.transactSync(function* (tx) {
      yield* postCollectionFile(tx, today, file.fileId, file.totalPence);
      yield* jobs.ensure("reconcile", RECONCILE_AT);
    });
  });

  readonly #recordStatement = Hera.fn("PaymentLedger.recordStatement")(function* (this: PaymentLedger, statement: BankStatement) {
    yield* this.#accept(statement);
    const today = ukDate(this.now());
    const { jobs } = this;
    yield* this.db.transactSync(function* (tx) {
      for (const line of statement.lines) yield* postStatementLine(tx, today, line);
      yield* jobs.ensure("reconcile", RECONCILE_AT);
    });
  });

  /**
   * Settles a debt with cash that is already here. No bank is asked for anything, so the rules on who may
   * be asked do not apply. It is one more payment of the debt, and takes the same claim as any other.
   */
  readonly #allocate = Hera.fn("PaymentLedger.allocate")(function* (this: PaymentLedger, { sun, lineId, debtId, mandateId }: SuspenseAllocation) {
    if (SERVICE_USERS[sun].orgId !== this.orgId) return yield* HeraError.forbidden("This belongs to another service user");
    if (!this.isInitialized()) return yield* HeraError.notFound("No such debt");
    const today = ukDate(this.now());
    yield* this.db.transactSync(function* (tx) {
      const [debt] = yield* tx.query<DebtRow>(DEBT_BY_ID, [debtId]);
      if (debt === undefined) return yield* HeraError.notFound("No such debt");
      const cash = yield* findSuspenseCredit(tx, lineId);
      if (cash === undefined) return yield* HeraError.notFound("No such cash in suspense");
      if (cash.clearedBy !== null) {
        if (cash.clearedKind === "allocation" && cash.clearedBy === `payment:${debt.paymentId}`) return;
        return yield* HeraError.conflict("This cash is already accounted for");
      }
      if (debt.state === "submitting" || debt.state === "settled") return yield* HeraError.conflict("This debt is already being paid, or is paid");
      const { reference, amountPence } = debt;
      if (cash.amountPence !== amountPence) return yield* HeraError.conflict("The cash and the debt are for different amounts");
      // Set against this debt, that payment's cash would settle two.
      const unconfirmed = yield* tx.query(UNCONFIRMED_PAYMENT, [cash.reference, cash.amountPence]);
      if (unconfirmed.length > 0) return yield* HeraError.conflict("This cash may be from a payment the bank has still to confirm");

      // Safe even if the payer has just approved the link: a withdrawn payment is never submitted.
      if (debt.paymentId !== null) yield* PAYMENTS.transition(tx, debt.paymentId, { from: ["offered"], to: "withdrawn" });
      const id = yield* nextPaymentKey(tx, debtId);
      yield* PAYMENTS.insert(tx, { id, debt_id: debtId, route: "bank-transfer", state: "submitting", mandate_id: mandateId, made_on: today });
      yield* PAYMENTS.transition(tx, id, { from: ["submitting"], to: "settled" });
      yield* postAllocation(tx, today, { id, reference, amountPence }, lineId);
    });
    return yield* this.#viewDebt(debtId);
  });

  readonly #reconcile = Hera.fn("PaymentLedger.reconcile")(function* (this: PaymentLedger, { sun, on }: ReconciliationQuery) {
    if (SERVICE_USERS[sun].orgId !== this.orgId) return yield* HeraError.forbidden("This belongs to another service user");
    if (on > ukDate(this.now())) return yield* HeraError.badRequest("That day has not happened yet");
    const books = this.isInitialized() ? yield* this.db.transactSync((tx) => readBooks(tx, on as IsoDate)) : EMPTY_BOOKS;
    return { source: this.bank.source, sun, on, ...books } satisfies Reconciliation;
  });

  /** Logs how yesterday closed, in totals only: an alert on `open` is how a person hears of it. */
  readonly #reconcileYesterday = Hera.fn("PaymentLedger.reconcileYesterday")(function* (this: PaymentLedger) {
    const on = ukDate(this.now() - DAY_MS);
    const { status, accounts, suspense, unposted } = yield* this.db.transactSync((tx) => readBooks(tx, on));
    const closingPence = Object.fromEntries(accounts.map(({ account, closingPence: closing }) => [account, closing]));
    const report = { on, status, closingPence, suspenseItems: suspense.count, unposted };
    yield* status === "open" ? this.logger.warn("collections.day_open", report) : this.logger.info("collections.day_reconciled", report);
    return null;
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

  recordCollectionFile(file: CollectionFile, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({ name: "recordCollectionFile", service: SERVICE, input: CollectionFile, handler: (input) => this.#recordFile(input) })(file, meta);
  }

  recordStatement(statement: BankStatement, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({ name: "recordStatement", service: SERVICE, input: BankStatement, handler: (input) => this.#recordStatement(input) })(statement, meta);
  }

  allocateSuspense(allocation: SuspenseAllocation, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({ name: "allocateSuspense", service: SERVICE, input: SuspenseAllocation, handler: (input) => this.#allocate(input) })(allocation, meta);
  }

  reconciliation(query: ReconciliationQuery, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({ name: "reconciliation", service: SERVICE, input: ReconciliationQuery, handler: (input) => this.#reconcile(input) })(query, meta);
  }
}
