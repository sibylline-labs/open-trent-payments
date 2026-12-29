import * as Schema from "effect/Schema";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera";
import type { Pence } from "@open-trent-payments/payments-core";
import type { Brand, ReturnSource, ServiceUserNumber } from "../../bacs-ingest/src/contract.ts";

/** Kraken account number, such as `A-1A2B3C4D`. */
export const AccountId = Schema.String.check(Schema.isPattern(/^A-[0-9A-F]{8}$/));
export const ScheduleQuery = Schema.Struct({ accountId: AccountId });
export type ScheduleQuery = typeof ScheduleQuery.Type;

export type InstructionStatus = "active" | "suspended" | "cancelled" | "rejected";

/** What has to happen before the next collection. */
export type NextStep =
  | "none"
  | "contact_payer"
  | "new_instruction"
  | "update_bank_details"
  | "new_advance_notice"
  | "check_submission";

/** A second or later attempt at one unpaid collection. Bacs requires the same amount and code 18. */
export interface Representation {
  readonly presentOn: string;
  readonly amountPence: Pence;
  readonly transactionCode: "18";
  readonly attempt: number;
}

export interface InstructionState {
  readonly status: InstructionStatus;
  readonly nextStep: NextStep;
}

export interface Instalment {
  readonly dueOn: string;
  readonly amountPence: Pence;
  readonly display: string;
  readonly status: "scheduled" | "collected" | "unpaid" | "refunded";
  readonly representation: Representation | null;
}

export type Locale = "en-GB" | "cy-GB";

export interface GuaranteeNotice {
  readonly locale: Locale;
  readonly title: string;
  readonly paragraphs: ReadonlyArray<string>;
}

export interface PaymentSchedule {
  /** `fixture` marks an invented account, never a customer's. */
  readonly source: ReturnSource;
  readonly accountId: string;
  readonly brand: Brand;
  readonly serviceUserName: string;
  readonly serviceUserNumber: ServiceUserNumber;
  readonly instruction: InstructionState & { readonly reference: string };
  readonly instalments: ReadonlyArray<Instalment>;
  /** Always both languages, whichever brand the account belongs to. */
  readonly notices: ReadonlyArray<GuaranteeNotice>;
}

/** RPC surface of `KrakenEntrypoint`, as a caller's service binding sees it. */
export interface KrakenScheduleBinding {
  schedule(query: ScheduleQuery, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<PaymentSchedule>>;
}
