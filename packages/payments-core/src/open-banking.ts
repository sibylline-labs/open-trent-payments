import { Result } from "effect";
import { type BacsError, bacsError } from "./errors.ts";
import type { AruddReasonCode } from "./reason-codes.ts";

/**
 * One attempt to settle a debt through the payer's bank, as the initiator keeps it.
 * - `offered`: the payer has a link to approve one payment. No money can move yet: a bank
 *   pays only once the initiator submits the approved order.
 * - `submitting`: the order is with the bank, or may be. Only the bank's answer ends it.
 * - `withdrawn`: ended before it was submitted, so it never will be.
 */
export const PAYMENT_STATES = {
  states: ["offered", "submitting", "settled", "rejected", "withdrawn"],
  initial: ["offered", "submitting"],
  terminal: ["settled", "rejected", "withdrawn"],
  transitions: { offered: ["submitting", "withdrawn"], submitting: ["settled", "rejected"] },
} as const;
export type PaymentState = (typeof PAYMENT_STATES.states)[number];

/**
 * A VRP consent.
 * - `cancelled`: revoked at the bank. The payer can approve it again there until it expires.
 * - `withdrawn`: revoked with us. That is final, whatever the bank says afterwards.
 */
export const VRP_CONSENT_STATES = {
  states: ["awaiting", "authorised", "cancelled", "rejected", "expired", "withdrawn"],
  initial: ["awaiting"],
  terminal: ["rejected", "expired", "withdrawn"],
  transitions: {
    awaiting: ["authorised", "rejected", "cancelled", "expired", "withdrawn"],
    authorised: ["cancelled", "expired", "withdrawn"],
    cancelled: ["authorised", "expired", "withdrawn"],
  },
} as const;
export type VrpConsentState = (typeof VRP_CONSENT_STATES.states)[number];

export type PaymentConsentState = "awaiting" | "authorised" | "consumed" | "rejected";

const PAYMENT_CONSENT_CODES: Readonly<Record<string, PaymentConsentState>> = {
  AWAU: "awaiting",
  AUTH: "authorised",
  COND: "consumed",
  RJCT: "rejected",
};

const VRP_CONSENT_CODES: Readonly<Record<string, Exclude<VrpConsentState, "withdrawn">>> = {
  AWAU: "awaiting",
  AUTH: "authorised",
  CANC: "cancelled",
  RJCT: "rejected",
  EXPD: "expired",
};

function readCode<S>(codes: Readonly<Record<string, S>>, code: string): Result.Result<S, BacsError> {
  const state = Object.hasOwn(codes, code) ? codes[code] : undefined;
  return state === undefined
    ? Result.fail(bacsError("unknown-status-code", "The bank gave a consent status outside the standard"))
    : Result.succeed(state);
}

/** Reads the status code of a UK Open Banking v4 single payment consent. */
export const readPaymentConsentCode = (code: string) => readCode(PAYMENT_CONSENT_CODES, code);
/** Reads the status code of a UK Open Banking v4 VRP consent. */
export const readVrpConsentCode = (code: string) => readCode(VRP_CONSENT_CODES, code);

export type PaymentOutcome = "pending" | "settled" | "rejected";

/**
 * What an ISO 20022 payment status means for the debt. Only a completed settlement settles it and only
 * a rejection frees it. Every other code is `pending`, unknown ones and `BLCK` included: the money may
 * have left the payer, so nothing else may be collected.
 */
export function paymentOutcome(code: string): PaymentOutcome {
  if (code === "ACSC" || code === "ACCC") return "settled";
  return code === "RJCT" ? "rejected" : "pending";
}

/** `pay-by-bank`: the payer approves one payment. `vrp`: collected under a consent they already gave. */
export type RecoveryRoute = "pay-by-bank" | "vrp";

const EITHER = ["pay-by-bank", "vrp"] as const;
const PAYER_ONLY = ["pay-by-bank"] as const;
const NONE = [] as const;

/**
 * How an unpaid Direct Debit may be recovered without a person looking at it first. A payer who has
 * cancelled is asked and never charged. Nobody is asked when they have died, when they dispute the
 * collection, or when the collection itself was wrong.
 */
const RECOVERY_ROUTES = {
  "0": EITHER,
  "1": PAYER_ONLY,
  "2": NONE,
  "3": EITHER,
  "4": NONE,
  "5": EITHER,
  "6": PAYER_ONLY,
  "7": NONE,
  "8": NONE,
  "9": NONE,
  A: NONE,
  B: EITHER,
} as const satisfies Readonly<Record<AruddReasonCode, ReadonlyArray<RecoveryRoute>>>;

export const recoveryRoutes = (reason: AruddReasonCode): ReadonlyArray<RecoveryRoute> => RECOVERY_ROUTES[reason];
