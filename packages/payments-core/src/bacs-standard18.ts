import { Result } from "effect";
import { type BacsError, bacsError } from "./errors.ts";
import { normaliseAccountNumber, normaliseSortCode } from "./modulus.ts";
import { type Pence, pence } from "./money.ts";

/** 01 first, 17 regular, 18 re-presented, 19 final collection. */
export type BacsCollectionCode = "01" | "17" | "18" | "19";
/** 0N new, 0C cancelled, 0S converted Direct Debit Instruction. */
export type BacsInstructionCode = "0N" | "0C" | "0S";
export type BacsTransactionCode = BacsCollectionCode | BacsInstructionCode;

export interface BacsTransactionRecord {
  readonly destinationSortCode: string; // 6 digits
  readonly destinationAccount: string;  // 8 digits
  readonly transactionCode: BacsTransactionCode;
  readonly originatingSortCode: string; // 6 digits
  readonly originatingAccount: string;  // 8 digits
  readonly amountPence: Pence;
  readonly serviceUserName: string;     // max 18 chars
  readonly reference: string;           // max 18 chars (DDI reference)
  readonly payerName: string;           // max 18 chars
  readonly processingDateJulian: string; // " YYDDD" (6 chars)
}

export const CONTRA_CODE = "99";
export const CONTRA_REFERENCE = "CONTRA";
export const RECORD_LENGTH = 100;
/** The £20,000,000.00 limit on one Bacs record. */
export const MAX_RECORD_PENCE = pence(2_000_000_000);

export function isCollectionCode(code: string): code is BacsCollectionCode {
  return code === "01" || code === "17" || code === "18" || code === "19";
}

export function isInstructionCode(code: string): code is BacsInstructionCode {
  return code === "0N" || code === "0C" || code === "0S";
}

/**
 * Writes a name in the Bacs character set: accents are dropped (`Siân` becomes
 * `SIAN`), anything else unsupported becomes a space, and it is cut to 18 characters.
 */
export function toBacsName(text: string): Result.Result<string, BacsError> {
  const name = text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 .&/-]/g, " ")
    .trimStart()
    .slice(0, 18)
    .trimEnd();
  return name === "" ? Result.fail(bacsError("missing-field", "A name is blank")) : Result.succeed(name);
}

/**
 * A reference identifies the instruction at the payer's bank, so it is refused
 * rather than cut or cleaned when it breaks the scheme's rules.
 */
export function toBacsReference(text: string): Result.Result<string, BacsError> {
  const reference = text.trim().toUpperCase();
  const significant = reference.replace(/[^A-Z0-9]/g, "");
  const ok =
    /^[A-Z0-9 .&/-]{1,18}$/.test(reference) && significant.length >= 6 && !/^(.)\1*$/.test(significant);
  return ok
    ? Result.succeed(reference)
    : Result.fail(
        bacsError(
          "reference-format",
          "A reference needs 6 to 18 Bacs characters, at least 6 of them letters or digits and not all the same",
        ),
      );
}

/** The eleven fields every 100-byte record shares, contra records included. */
export interface RecordFields<Code extends string = string> {
  readonly destinationSortCode: string;
  readonly destinationAccount: string;
  readonly transactionCode: Code;
  readonly originatingSortCode: string;
  readonly originatingAccount: string;
  readonly amountPence: Pence;
  readonly serviceUserName: string;
  readonly reference: string;
  readonly payerName: string;
}

/**
 * Lays out one record (Bacs Standard 18, 1-based positions):
 *  1-6   destination sort code
 *  7-14  destination account
 *  15    account type ("0")
 *  16-17 transaction code
 *  18-23 originating sort code
 *  24-31 originating account
 *  32-35 free format (blank for Direct Debits)
 *  36-46 amount in pence, zero padded
 *  47-64 service user name
 *  65-82 reference
 *  83-100 payer name
 */
export function layoutRecord(fields: RecordFields): Result.Result<string, BacsError> {
  return Result.gen(function* () {
    yield* checkAmount(fields.transactionCode, fields.amountPence);
    return [
      yield* normaliseSortCode(fields.destinationSortCode),
      yield* normaliseAccountNumber(fields.destinationAccount),
      "0",
      fields.transactionCode,
      yield* normaliseSortCode(fields.originatingSortCode),
      yield* normaliseAccountNumber(fields.originatingAccount),
      "    ",
      String(fields.amountPence).padStart(11, "0"),
      (yield* toBacsName(fields.serviceUserName)).padEnd(18),
      (yield* toBacsReference(fields.reference)).padEnd(18),
      (yield* toBacsName(fields.payerName)).padEnd(18),
    ].join("");
  });
}

export function readRecord(line: string): Result.Result<RecordFields, BacsError> {
  return Result.gen(function* () {
    if (line.length !== RECORD_LENGTH) {
      return yield* Result.fail(bacsError("line-length", `A data record is ${RECORD_LENGTH} characters`));
    }
    if (line[14] !== "0" || line.slice(31, 35) !== "    ") {
      return yield* Result.fail(bacsError("field-format", "Account type must be 0 and free format blank"));
    }
    const amount = line.slice(35, 46);
    if (!/^\d{11}$/.test(amount)) {
      return yield* Result.fail(bacsError("amount-format", "The amount must be 11 digits of pence"));
    }
    if (!/^[A-Z0-9 .&/-]{54}$/.test(line.slice(46))) {
      return yield* Result.fail(bacsError("field-format", "A name or reference has a non-Bacs character"));
    }
    if (line[64] === " ") {
      return yield* Result.fail(bacsError("reference-format", "The reference must begin at the left of its field"));
    }
    const amountPence = pence(Number(amount));
    const transactionCode = line.slice(15, 17);
    yield* checkAmount(transactionCode, amountPence);
    return {
      destinationSortCode: yield* normaliseSortCode(line.slice(0, 6)),
      destinationAccount: yield* normaliseAccountNumber(line.slice(6, 14)),
      transactionCode,
      originatingSortCode: yield* normaliseSortCode(line.slice(17, 23)),
      originatingAccount: yield* normaliseAccountNumber(line.slice(23, 31)),
      amountPence,
      serviceUserName: yield* toBacsName(line.slice(46, 64)),
      reference: yield* toBacsReference(line.slice(64, 82)),
      payerName: yield* toBacsName(line.slice(82, 100)),
    };
  });
}

function checkAmount(code: string, amount: Pence): Result.Result<void, BacsError> {
  if (isInstructionCode(code)) {
    return amount === 0
      ? Result.succeed(undefined)
      : Result.fail(bacsError("amount-not-zero", "A Direct Debit Instruction carries a zero amount"));
  }
  if (!isCollectionCode(code) && code !== CONTRA_CODE) {
    return Result.fail(bacsError("unknown-transaction-code", "Not a Direct Debit, instruction or contra code"));
  }
  return amount > 0 && amount <= MAX_RECORD_PENCE
    ? Result.succeed(undefined)
    : Result.fail(bacsError("amount-out-of-range", "The amount must be from 1p to £20,000,000.00"));
}

/** Encodes one Direct Debit or AUDDIS record; throws `BacsError` when a field is unusable. */
export function encodeStandard18Record(rec: BacsTransactionRecord): string {
  return Result.getOrThrow(layoutRecord(rec));
}

/** Decodes one Direct Debit or AUDDIS record; throws `BacsError` when it is malformed. */
export function decodeStandard18Record(line: string): Omit<BacsTransactionRecord, "processingDateJulian"> {
  const { transactionCode, ...fields } = Result.getOrThrow(readRecord(line));
  if (!isCollectionCode(transactionCode) && !isInstructionCode(transactionCode)) {
    throw bacsError("unknown-transaction-code", "A contra record is not a Direct Debit record");
  }
  return { ...fields, transactionCode };
}
