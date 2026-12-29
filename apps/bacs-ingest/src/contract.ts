import * as Schema from "effect/Schema";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera";
import { HeraSchema, OrgId } from "@sibylline-labs/hera/schema";
import {
  ADDACS_REASONS,
  ARUDD_REASONS,
  AUDDIS_REASONS,
  DDICA_REASONS,
  type Pence,
} from "@open-trent-payments/payments-core";

/** The queue object every message on `payment-events` and `collection-returns` carries. */
export const RETURN_EVENT = "srn:obj:bacs/return-event#reconciled";

/** Synthetic service users. Neither number is valid for live clearing. */
export const SERVICE_USERS = {
  "990001": { brand: "severn-trent", orgId: OrgId.make("org_01KSEVERNTRENTWATER0000001") },
  "990002": { brand: "hafren-dyfrdwy", orgId: OrgId.make("org_01KHAFRENDYFRDWY0000000001") },
} as const;

export const ServiceUserNumber = Schema.Literals(["990001", "990002"]);
export type ServiceUserNumber = typeof ServiceUserNumber.Type;
export const SERVICE_USER_LIST = ServiceUserNumber.literals.map((sun) => ({ sun, ...SERVICE_USERS[sun] }));
export type Brand = (typeof SERVICE_USERS)[ServiceUserNumber]["brand"];

export const REPORT_TYPES = ["AUDDIS", "ADDACS", "ARUDD", "DDICA"] as const;
export const ReportType = Schema.Literals(REPORT_TYPES);
export type ReportType = typeof ReportType.Type;

/** `fixture` marks invented reports for offline development, never a customer's return. */
export const ReturnSource = Schema.Literals(["live", "fixture"]);
export type ReturnSource = typeof ReturnSource.Type;

/** Calendar date that exists, as `YYYY-MM-DD`. */
export const IsoDate = Schema.String.check(
  Schema.makeFilter(
    (text: string) => {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
      return date !== null && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
    },
    { expected: "a real YYYY-MM-DD date" },
  ),
);

export const PenceAmount = Schema.declare(
  (value: unknown): value is Pence => Number.isSafeInteger(value) && (value as number) >= 0,
  { expected: "non-negative whole pence" },
);

/** Direct Debit Instruction reference: 6 to 18 characters of the Bacs set. */
export const InstructionReference = Schema.String.check(Schema.isPattern(/^[A-Z0-9][A-Z0-9 .&/-]{4,16}[A-Z0-9]$/));

/** The codes a `payments-core` reason table defines, as the literals an event may carry. */
const reasonCodes = <Table extends object>(table: Table) =>
  Schema.Literals(Object.keys(table) as Array<`${keyof Table & (string | number)}`>);

const common = {
  type: Schema.Literal("bacs.return"),
  version: Schema.Literal(1),
  /** SHA-256 of the advice's own identity: the same advice always has the same id. */
  eventId: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  source: ReturnSource,
  sun: ServiceUserNumber,
  reference: InstructionReference,
  /** Date the paying bank's advice takes effect. */
  effectiveOn: IsoDate,
};

const returnedPayment = {
  amountPence: PenceAmount,
  /** Processing date of the collection being returned or claimed back. */
  collectedOn: IsoDate,
};

/** An instruction message the paying bank sent back. */
export const AuddisReturn = Schema.Struct({
  ...common,
  reportType: Schema.Literal("AUDDIS"),
  reasonCode: reasonCodes(AUDDIS_REASONS),
  /** What was returned: a new instruction, a cancellation or a conversion. */
  instructionCode: Schema.Literals(["0N", "0C", "0S"]),
});

/** An instruction amended, cancelled or reinstated at the payer's bank. */
export const AddacsReturn = Schema.Struct({
  ...common,
  reportType: Schema.Literal("ADDACS"),
  reasonCode: reasonCodes(ADDACS_REASONS),
});

/** A collection returned unpaid. */
export const AruddReturn = Schema.Struct({
  ...common,
  ...returnedPayment,
  reportType: Schema.Literal("ARUDD"),
  reasonCode: reasonCodes(ARUDD_REASONS),
  transactionCode: Schema.Literals(["01", "17", "18", "19"]),
});

/** A collection refunded to the payer under the Direct Debit Guarantee. */
export const DdicaReturn = Schema.Struct({
  ...common,
  ...returnedPayment,
  reportType: Schema.Literal("DDICA"),
  reasonCode: reasonCodes(DDICA_REASONS),
});

/**
 * One advice from a Bacs report, as it travels on the `payment-events` and `collection-returns` queues. It carries no payer
 * name, sort code or account number. Delivery is at least once, so consumers drop repeats of `eventId`.
 */
export const BacsReturnEvent = Schema.Union([AuddisReturn, AddacsReturn, AruddReturn, DdicaReturn]);
export type BacsReturnEvent = typeof BacsReturnEvent.Type;

export const ReturnMessage = Schema.Struct({ obj: Schema.Literal(RETURN_EVENT), payload: BacsReturnEvent });

/** Most advices one store call takes. */
export const MAX_EVENTS_PER_CALL = 500;

export interface ReportTotals {
  readonly reportType: ReportType;
  readonly events: number;
  readonly latestEffectiveOn: string;
}

export interface IngestStatus {
  /** `misconfigured` when only one of the bureau's token and address is set. */
  readonly bureau: ReturnSource | "misconfigured";
  readonly serviceUsers: ReadonlyArray<{
    readonly sun: ServiceUserNumber;
    readonly brand: Brand;
    readonly reports: ReadonlyArray<ReportTotals>;
  }>;
}

/** RPC surface of `BacsIngestEntrypoint`, as a caller's service binding sees it. */
export interface BacsIngestBinding {
  status(input?: undefined, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<IngestStatus>>;
}

export const decodeReturnEvent = (candidate: unknown) => HeraSchema.decode(BacsReturnEvent, candidate);
