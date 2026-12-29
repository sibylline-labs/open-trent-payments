import * as Effect from "effect/Effect";
import { HeraError } from "@sibylline-labs/hera";
import type { OpenBankingPort, PaymentOrder } from "./port.ts";

const LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** What the invented payer and bank do. Each answers a UK Open Banking v4 status code. */
export interface TwinBehaviour {
  /** False makes every call fail before the bank has seen it. */
  readonly up: () => boolean;
  readonly paymentConsent: (bankConsentId: string) => string;
  readonly vrpConsent: (bankConsentId: string) => string;
  /** When the bank last changed a VRP consent, if not just now. */
  readonly vrpConsentAt: () => number | undefined;
  /** The status a payment has when the bank takes the order. */
  readonly accept: (order: PaymentOrder) => string;
  /** False loses the bank's answer to an order after it took the order. */
  readonly answers: (order: PaymentOrder) => boolean;
  /** The status it has when asked later. */
  readonly settle: (bankPaymentId: string) => string;
}

const APPROVES_AND_PAYS: TwinBehaviour = {
  up: () => true,
  paymentConsent: () => "AUTH",
  vrpConsent: () => "AUTH",
  vrpConsentAt: () => undefined,
  accept: () => "RCVD",
  answers: () => true,
  settle: () => "ACSC",
};

function consent(key: string) {
  const bankConsentId = `twin-consent-${key}`;
  return { bankConsentId, authorisationUrl: `https://bank.example/authorise?consent=${encodeURIComponent(bankConsentId)}` };
}

export interface OpenBankingTwin extends OpenBankingPort {
  /** The bank's own record: every payment it took, by idempotency key. */
  readonly payments: ReadonlyMap<string, PaymentOrder>;
  /** Every VRP consent it was told the payer withdrew. */
  readonly deleted: ReadonlySet<string>;
}

/**
 * The offline bank. Ids are made from the caller's key, so the same calls always give the same answers
 * and a restart loses nothing the ledger needs. By default every payer approves and every payment settles.
 */
export function makeOpenBankingTwin(behaviour: Partial<TwinBehaviour> = {}, now: () => number = Date.now): OpenBankingTwin {
  const bank = { ...APPROVES_AND_PAYS, ...behaviour };
  const payments = new Map<string, PaymentOrder>();
  const deleted = new Set<string>();
  const noAnswer = Effect.suspend(() => Effect.fail(HeraError.serviceUnavailable("The bank did not answer")));
  const answer = <A>(reply: () => A) => Effect.suspend(() => (bank.up() ? Effect.succeed(reply()) : noAnswer));
  return {
    source: "fixture",
    payments,
    deleted,
    createPaymentConsent: ({ key }) => answer(() => ({ ...consent(key), expiresAt: now() + LINK_LIFETIME_MS })),
    readPaymentConsent: (id) => answer(() => ({ status: bank.paymentConsent(id) })),
    executePaymentRail: (order) =>
      Effect.suspend(() => {
        if (!bank.up()) return noAnswer;
        const approval = order.route === "vrp" ? bank.vrpConsent : bank.paymentConsent;
        const approved = approval(order.bankConsentId) === "AUTH" && !deleted.has(order.bankConsentId);
        const status = payments.has(order.key) || approved ? bank.accept(order) : "RJCT";
        if (status !== "RJCT") payments.set(order.key, order);
        return bank.answers(order) ? Effect.succeed({ bankPaymentId: `twin-payment-${order.key}`, status }) : noAnswer;
      }),
    readPayment: (id) => answer(() => ({ status: bank.settle(id) })),
    createVrpConsent: ({ key }) => answer(() => consent(key)),
    readVrpConsent: (id) =>
      answer(() => ({ status: deleted.has(id) ? "CANC" : bank.vrpConsent(id), statusAt: bank.vrpConsentAt() ?? now() })),
    deleteVrpConsent: (id) => answer(() => void deleted.add(id)),
  };
}
