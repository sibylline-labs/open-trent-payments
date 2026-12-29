import * as Effect from "effect/Effect";
import { HeraError } from "@sibylline-labs/hera";
import type { OpenBankingPort, PaymentOrder } from "./port.ts";

const LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** What the invented payer and bank do. Each answers a UK Open Banking v4 status code. */
export interface TwinBehaviour {
  readonly paymentConsent: (bankConsentId: string) => string;
  readonly vrpConsent: (bankConsentId: string) => string;
  /** The status a payment has when the bank takes the order. */
  readonly accept: (order: PaymentOrder) => string;
  /** False loses the bank's answer to an order after it took the order. */
  readonly answers: (order: PaymentOrder) => boolean;
  /** The status it has when asked later. */
  readonly settle: (bankPaymentId: string) => string;
}

const APPROVES_AND_PAYS: TwinBehaviour = {
  paymentConsent: () => "AUTH",
  vrpConsent: () => "AUTH",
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
}

/**
 * The offline bank. Ids are made from the caller's key, so the same calls always give the same answers
 * and a restart loses nothing the ledger needs. By default every payer approves and every payment settles.
 */
export function makeOpenBankingTwin(behaviour: Partial<TwinBehaviour> = {}, now: () => number = Date.now): OpenBankingTwin {
  const bank = { ...APPROVES_AND_PAYS, ...behaviour };
  const payments = new Map<string, PaymentOrder>();
  const deleted = new Set<string>();
  return {
    source: "fixture",
    payments,
    createPaymentConsent: ({ key }) => Effect.sync(() => ({ ...consent(key), expiresAt: now() + LINK_LIFETIME_MS })),
    readPaymentConsent: (id) => Effect.sync(() => ({ status: bank.paymentConsent(id) })),
    executePaymentRail: (order) =>
      Effect.suspend(() => {
        const approval = order.route === "vrp" ? bank.vrpConsent : bank.paymentConsent;
        const approved = approval(order.bankConsentId) === "AUTH" && !deleted.has(order.bankConsentId);
        const status = payments.has(order.key) || approved ? bank.accept(order) : "RJCT";
        if (status !== "RJCT") payments.set(order.key, order);
        return bank.answers(order)
          ? Effect.succeed({ bankPaymentId: `twin-payment-${order.key}`, status })
          : Effect.fail(HeraError.serviceUnavailable("The bank did not answer"));
      }),
    readPayment: (id) => Effect.sync(() => ({ status: bank.settle(id) })),
    createVrpConsent: ({ key }) => Effect.sync(() => consent(key)),
    readVrpConsent: (id) => Effect.sync(() => ({ status: deleted.has(id) ? "CANC" : bank.vrpConsent(id), statusAt: now() })),
    deleteVrpConsent: (id) => Effect.sync(() => void deleted.add(id)),
  };
}
