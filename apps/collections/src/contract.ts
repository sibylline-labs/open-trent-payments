import * as Schema from "effect/Schema";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera";
import { HeraSchema } from "@sibylline-labs/hera/core";
import type { Pence, RecoveryRoute, VrpConsentState, VrpTerms } from "@open-trent-payments/payments-core";
import { InstructionReference, IsoDate, PenceAmount, ReturnSource, ServiceUserNumber } from "../../bacs-ingest/src/contract.ts";

const DebtId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
/** Chosen by the caller, so that repeating a request cannot make a second consent. */
const ConsentId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{8,36}$/));

/*
 * Every request below is closed at each level, so a key nobody declared is refused and never dropped.
 * The `...Fields` records are for the gateway's public schemas, which a closed struct cannot describe.
 */

const MandateId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));

/** A mandate the gateway has verified. `maxPence` caps everything collected under it, not each payment. */
export const VerifiedMandate = HeraSchema.closedStruct({
  mandateId: MandateId,
  maxPence: PenceAmount,
  serviceUserNumber: ServiceUserNumber,
});

export const RecoveryQuery = HeraSchema.closedStruct({ sun: ServiceUserNumber, reference: InstructionReference });
export type RecoveryQuery = typeof RecoveryQuery.Type;

export const VrpConsentRequest = HeraSchema.closedStruct({
  sun: ServiceUserNumber,
  reference: InstructionReference,
  consentId: ConsentId,
  validTo: IsoDate,
  maxPaymentPence: PenceAmount,
  periodicLimits: Schema.Array(
    HeraSchema.closedStruct({
      period: Schema.Literals(["day", "week", "fortnight", "month", "half-year", "year"]),
      alignment: Schema.Literals(["consent", "calendar"]),
      limitPence: PenceAmount,
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
});
export type VrpConsentRequest = typeof VrpConsentRequest.Type;

export const VrpConsentRef = HeraSchema.closedStruct({ sun: ServiceUserNumber, reference: InstructionReference, consentId: ConsentId });
export type VrpConsentRef = typeof VrpConsentRef.Type;

export const VrpCollectionFields = { mandate: VerifiedMandate, debtId: DebtId, consentId: ConsentId };
export const VrpCollection = HeraSchema.closedStruct(VrpCollectionFields);
export type VrpCollection = typeof VrpCollection.Type;

/** An id the sender chose. The same id always means the same thing, so a repeat changes nothing. */
const SenderId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,64}$/));
const PositivePence = Schema.declare((value: unknown): value is Pence => Number.isSafeInteger(value) && (value as number) > 0, {
  expected: "whole pence above zero",
});

/** A collection file Bacs has taken, as the total of its collections. Record it on the day payers are debited. */
export const CollectionFileFields = { sun: ServiceUserNumber, source: ReturnSource, fileId: SenderId, totalPence: PositivePence };
export const CollectionFile = HeraSchema.closedStruct(CollectionFileFields);
export type CollectionFile = typeof CollectionFile.Type;

/**
 * One line of the brand's own bank statement. `bacs` is collections paid in and returns taken out,
 * `indemnity` is Direct Debit Guarantee refunds taken out.
 */
export const StatementLine = Schema.Struct({
  lineId: SenderId,
  channel: Schema.Literals(["bacs", "indemnity", "faster-payments", "other"]),
  direction: Schema.Literals(["in", "out"]),
  amountPence: PositivePence,
  /** As the bank shows it. */
  reference: Schema.NullOr(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(35))),
});
export type StatementLine = typeof StatementLine.Type;

const statementOf = <S extends Schema.Top>(line: S) => Schema.Array(line).check(Schema.isMinLength(1), Schema.isMaxLength(500));
export const BankStatementFields = { sun: ServiceUserNumber, source: ReturnSource, lines: statementOf(StatementLine) };
export const BankStatement = HeraSchema.closedStruct({
  ...BankStatementFields,
  lines: statementOf(HeraSchema.closedStruct(StatementLine.fields)),
});
export type BankStatement = typeof BankStatement.Type;

/** One item in suspense to set against one debt. Both are used whole, so their amounts must be equal. */
export const SuspenseAllocationFields = {
  sun: ServiceUserNumber,
  lineId: SenderId,
  debtId: DebtId,
  /** The finance mandate that allowed it, kept with the payment. */
  mandateId: MandateId,
};
export const SuspenseAllocation = HeraSchema.closedStruct(SuspenseAllocationFields);
export type SuspenseAllocation = typeof SuspenseAllocation.Type;

export const ReconciliationQueryFields = { sun: ServiceUserNumber, on: IsoDate };
export const ReconciliationQuery = HeraSchema.closedStruct(ReconciliationQueryFields);
export type ReconciliationQuery = typeof ReconciliationQuery.Type;

export const JOURNAL_ACCOUNTS = [
  /** What the bank statement says we hold. */
  "bank",
  /** Direct Debits collected or returned, not yet on the statement. */
  "bacs-clearing",
  /** Paid by the payer's bank, not yet on the statement. */
  "open-banking-clearing",
  /** Refunds under the Guarantee that Bacs has still to take from us. */
  "indemnity-due",
  /** What customers owe: returns add to it, collections and payments take from it. */
  "receivable",
  /** Refunds under the Guarantee, for a person to dispute or accept. */
  "indemnity",
  /** Cash nothing here explains. */
  "suspense",
] as const;
export type JournalAccount = (typeof JOURNAL_ACCOUNTS)[number];

/** Whole pence. A balance is above zero when debits exceed credits, below when credits exceed debits. */
export interface AccountDay {
  readonly account: JournalAccount;
  readonly openingPence: number;
  readonly debitsPence: number;
  readonly creditsPence: number;
  readonly closingPence: number;
}

export interface SuspenseItem {
  readonly lineId: string;
  /** The day it was recorded. */
  readonly on: string;
  readonly direction: StatementLine["direction"];
  readonly amountPence: Pence;
  readonly reference: string | null;
}

export interface Reconciliation {
  readonly source: ReturnSource;
  readonly sun: ServiceUserNumber;
  readonly on: string;
  /** `reconciled`: every collection, return and payment is on the bank statement, and nothing is in suspense. */
  readonly status: "reconciled" | "open";
  readonly accounts: ReadonlyArray<AccountDay>;
  /** `oldest` lists at most 100 items. */
  readonly suspense: { readonly count: number; readonly oldest: ReadonlyArray<SuspenseItem> };
  /** Settled payments and unpaid collections with no journal entry, counted now whatever `on` is. Always 0 unless this Worker is at fault. */
  readonly unposted: number;
}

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
 * signed the customer in: nothing here checks that `reference` is theirs. The last four are for finance
 * staff and systems only, and the caller must have checked that too.
 */
export interface CollectionsBinding {
  /** Asks the banks about anything unfinished, renews a lapsed link and answers what is owed. Call it when the payer returns from their bank. */
  recovery(query: RecoveryQuery, meta?: HeraRpcInvokeMeta): Reply<Recovery>;
  openVrpConsent(request: VrpConsentRequest, meta?: HeraRpcInvokeMeta): Reply<VrpConsentView>;
  withdrawVrpConsent(ref: VrpConsentRef, meta?: HeraRpcInvokeMeta): Reply<VrpConsentView>;
  /** Collects one whole debt under a consent. Repeating it changes nothing. */
  collectByVrp(collection: VrpCollection, meta?: HeraRpcInvokeMeta): Reply<DebtView>;
  recordCollectionFile(file: CollectionFile, meta?: HeraRpcInvokeMeta): Reply<void>;
  /** Records every line or none. */
  recordStatement(statement: BankStatement, meta?: HeraRpcInvokeMeta): Reply<void>;
  /** Settles one debt with cash in suspense. Repeating it changes nothing. */
  allocateSuspense(allocation: SuspenseAllocation, meta?: HeraRpcInvokeMeta): Reply<DebtView>;
  /** The books at the end of a day. A day that is over always gets the same answer, `unposted` aside. */
  reconciliation(query: ReconciliationQuery, meta?: HeraRpcInvokeMeta): Reply<Reconciliation>;
}
