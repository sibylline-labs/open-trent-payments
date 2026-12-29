import {
  type AruddReasonCode,
  checkVrpPayment,
  type IsoDate,
  paymentOutcome,
  type PaymentOutcome,
  pence,
  type Pence,
  recoveryRoutes,
  type RecoveryRoute,
  type VrpCheck,
  type VrpTerms,
} from "@open-trent-payments/payments-core";

/** The bill the demo tries to recover. */
export const UNPAID_PENCE = pence(48_75);

/** ISO 20022 status codes a payer's bank can answer with. */
export const BANK_ANSWERS = { settles: "ACSC", rejects: "RJCT", silent: "PDNG" } as const;
export type BankAnswer = keyof typeof BANK_ANSWERS;

/** What the example customer agreed to in their bank's app. */
export const consentOn = (today: IsoDate): VrpTerms => ({
  type: "commercial",
  createdOn: today,
  validFrom: today,
  validTo: `${Number(today.slice(0, 4)) + 1}${today.slice(4, 8)}01` as IsoDate,
  maxPaymentPence: pence(90_00),
  // Aligned to the consent, so the first month is not cut short.
  periodicLimits: [{ period: "month", alignment: "consent", limitPence: pence(120_00) }],
});

export interface RecoveryInput {
  readonly today: IsoDate;
  readonly reason: AruddReasonCode;
  readonly route: RecoveryRoute;
  readonly spentPence: Pence;
  readonly answer: BankAnswer;
}

export type RecoveryResult =
  | { readonly status: "not-offered" }
  | { readonly status: "refused"; readonly refusals: Extract<VrpCheck, { status: "refused" }>["refusals"] }
  | { readonly status: PaymentOutcome };

/** Runs the scheme's own rules on one attempt. Nothing leaves the browser. */
export function attemptRecovery({ today, reason, route, spentPence, answer }: RecoveryInput): RecoveryResult {
  if (!recoveryRoutes(reason).includes(route)) return { status: "not-offered" };
  if (route === "vrp") {
    const check = checkVrpPayment(
      { state: "authorised", terms: consentOn(today) },
      { on: today, amountPence: UNPAID_PENCE, payee: "business" },
      [{ on: today, amountPence: spentPence }],
    );
    if (check.status === "refused") return check;
  }
  return { status: paymentOutcome(BANK_ANSWERS[answer]) };
}
