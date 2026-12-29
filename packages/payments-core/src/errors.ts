import { Data } from "effect";

export type BacsErrorCode =
  | "account-number-format"
  | "amount-format"
  | "amount-not-zero"
  | "amount-out-of-range"
  | "contra-mismatch"
  | "date-format"
  | "date-order"
  | "date-outside-calendar"
  | "empty-file"
  | "field-format"
  | "file-structure"
  | "label-mismatch"
  | "line-length"
  | "missing-field"
  | "mixed-instruction-and-collection"
  | "not-a-working-day"
  | "originator-mismatch"
  | "reason-description-mismatch"
  | "reference-format"
  | "report-empty"
  | "report-too-large"
  | "service-user-number-format"
  | "sort-code-format"
  | "total-mismatch"
  | "unknown-reason-code"
  | "unknown-status-code"
  | "unknown-transaction-code"
  | "unsupported-currency"
  | "unsupported-file-kind"
  | "weight-table-format"
  | "wrong-report"
  | "xml-malformed";

/**
 * Every refusal in this package. `message` names the field and the position and
 * never the refused value, so it is safe to log beside payer records.
 */
export class BacsError extends Data.TaggedError("BacsError")<{
  readonly code: BacsErrorCode;
  readonly message: string;
  /** 1-based line of a Standard 18 file, or 1-based item of a report. */
  readonly position?: number;
}> {}

export function bacsError(code: BacsErrorCode, message: string, position?: number): BacsError {
  return new BacsError(position === undefined ? { code, message } : { code, message, position });
}
