import type * as Effect from "effect/Effect";
import type { HeraError, Minted } from "@sibylline-labs/hera";
import type { Pence, RecoveryRoute, VrpTerms } from "@open-trent-payments/payments-core";
import type { ReturnSource } from "../../bacs-ingest/src/contract.ts";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import { makeOpenBankingTwin } from "./twin.ts";

/** One payment to ask a bank for. */
export interface PaymentOrder {
  /**
   * Sent as `x-idempotency-key`, at most 40 characters. A bank answers a repeat with the payment it
   * already has, but only has to for 24 hours.
   */
  readonly key: string;
  readonly route: RecoveryRoute;
  readonly bankConsentId: string;
  readonly amountPence: Pence;
  /** The customer's reference, which goes on both bank statements. */
  readonly reference: string;
}
/**
 * An order the ledger has claimed a debt for. Only `reserveOrder` makes one.
 * @pragma:obj srn:obj:payments/collection#reserved (minted: open-trent-payments-collections)
 */
export type ReservedOrder = Minted<PaymentOrder, "reserved">;

/**
 * What this Worker asks of the payer's bank, as UK Open Banking v4 defines it. Statuses are the
 * standard's own codes. A call fails only when its answer is not known: a refusal is an answer.
 */
export interface OpenBankingPort {
  readonly source: ReturnSource;
  /** Repeating a `key` answers the same consent. */
  readonly createPaymentConsent: (request: {
    readonly key: string;
    readonly amountPence: Pence;
    readonly reference: string;
  }) => Effect.Effect<{ readonly bankConsentId: string; readonly authorisationUrl: string; readonly expiresAt: number }, HeraError>;
  readonly readPaymentConsent: (bankConsentId: string) => Effect.Effect<{ readonly status: string }, HeraError>;
  /** Moves the money. Nothing else here does. */
  readonly executePaymentRail: (order: ReservedOrder) => Effect.Effect<{ readonly bankPaymentId: string; readonly status: string }, HeraError>;
  readonly readPayment: (bankPaymentId: string) => Effect.Effect<{ readonly status: string }, HeraError>;
  /** Repeating a `key` answers the same consent. */
  readonly createVrpConsent: (request: {
    readonly key: string;
    readonly reference: string;
    readonly terms: VrpTerms;
  }) => Effect.Effect<{ readonly bankConsentId: string; readonly authorisationUrl: string }, HeraError>;
  /** `statusAt` is when the bank last changed the status, in epoch milliseconds. */
  readonly readVrpConsent: (bankConsentId: string) => Effect.Effect<{ readonly status: string; readonly statusAt: number }, HeraError>;
  /** Tells the bank the payer withdrew the consent with us. May repeat. */
  readonly deleteVrpConsent: (bankConsentId: string) => Effect.Effect<void, HeraError>;
}

export const openBankingClient = defineClient({
  to: "srn:res:openbanking/service/pisp",
  via: "https",
  in: ["srn:obj:payments/collection#reserved"],
});

/** The banks this Worker talks to. */
export const openBanking: OpenBankingPort = makeOpenBankingTwin();
