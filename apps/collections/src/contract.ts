import * as Schema from "effect/Schema";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera";
import type { Pence, RecoveryRoute, VrpConsentState, VrpTerms } from "@open-trent-payments/payments-core";
import { InstructionReference, IsoDate, PenceAmount, type ReturnSource, ServiceUserNumber } from "../../bacs-ingest/src/contract.ts";

const DebtId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
/** Chosen by the caller, so that repeating a request cannot make a second consent. */
const ConsentId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{8,36}$/));

/** A mandate the gateway has verified. `maxPence` caps everything collected under it, not each payment. */
export const VerifiedMandate = Schema.Struct({
  mandateId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  maxPence: PenceAmount,
  serviceUserNumber: ServiceUserNumber,
});

export const RecoveryQuery = Schema.Struct({ sun: ServiceUserNumber, reference: InstructionReference });
export type RecoveryQuery = typeof RecoveryQuery.Type;

export const VrpConsentRequest = Schema.Struct({
  sun: ServiceUserNumber,
  reference: InstructionReference,
  consentId: ConsentId,
  validTo: IsoDate,
  maxPaymentPence: PenceAmount,
  periodicLimits: Schema.Array(
    Schema.Struct({
      period: Schema.Literals(["day", "week", "fortnight", "month", "half-year", "year"]),
      alignment: Schema.Literals(["consent", "calendar"]),
      limitPence: PenceAmount,
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
});
export type VrpConsentRequest = typeof VrpConsentRequest.Type;

export const VrpConsentRef = Schema.Struct({ sun: ServiceUserNumber, reference: InstructionReference, consentId: ConsentId });
export type VrpConsentRef = typeof VrpConsentRef.Type;

export const VrpCollection = Schema.Struct({ mandate: VerifiedMandate, debtId: DebtId, consentId: ConsentId });
export type VrpCollection = typeof VrpCollection.Type;

export interface DebtView {
  readonly debtId: string;
  /** The day of the Direct Debit that came back unpaid. */
  readonly collectedOn: string;
  readonly amountPence: Pence;
  readonly display: string;
  /** `in-progress`: a bank has been asked to pay, so nothing else may be tried until it answers. */
  readonly status: "owed" | "in-progress" | "settled";
  /** Empty when a person has to look at the debt first. */
  readonly routes: ReadonlyArray<RecoveryRoute>;
  readonly link: { readonly authorisationUrl: string; readonly expiresAt: string } | null;
}

export interface VrpConsentView {
  readonly consentId: string;
  readonly state: VrpConsentState;
  readonly terms: VrpTerms;
  readonly authorisationUrl: string | null;
}

export interface Recovery {
  /** `fixture` marks invented payers and banks, never a customer's. */
  readonly source: ReturnSource;
  readonly reference: string;
  readonly debts: ReadonlyArray<DebtView>;
  readonly consents: ReadonlyArray<VrpConsentView>;
}

type Reply<A> = Promise<HeraRpcResult<A>>;

/**
 * RPC surface of `CollectionsEntrypoint`, as a caller's service binding sees it. The caller must have
 * signed the customer in: nothing here checks that `reference` is theirs.
 */
export interface CollectionsBinding {
  /** Asks the banks about anything unfinished, renews a lapsed link and answers what is owed. Call it when the payer returns from their bank. */
  recovery(query: RecoveryQuery, meta?: HeraRpcInvokeMeta): Reply<Recovery>;
  openVrpConsent(request: VrpConsentRequest, meta?: HeraRpcInvokeMeta): Reply<VrpConsentView>;
  withdrawVrpConsent(ref: VrpConsentRef, meta?: HeraRpcInvokeMeta): Reply<VrpConsentView>;
  /** Collects one whole debt under a consent. Repeating it changes nothing. */
  collectByVrp(collection: VrpCollection, meta?: HeraRpcInvokeMeta): Reply<DebtView>;
}
