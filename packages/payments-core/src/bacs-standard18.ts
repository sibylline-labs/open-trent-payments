import type { Pence } from "./money.ts";

export type BacsTransactionCode = "01" | "17" | "18" | "19" | "0N" | "0C" | "0S";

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

function padRight(s: string, len: number): string {
  return s.toUpperCase().replace(/[^A-Z0-9 .\-/]/g, " ").slice(0, len).padEnd(len, " ");
}

function padDigits(s: string, len: number): string {
  const clean = s.replace(/\D/g, "");
  if (clean.length !== len) {
    throw new RangeError(`Expected ${len} digits, got "${s}"`);
  }
  return clean;
}

/**
 * Encodes one Bacs Standard 18 100-byte Direct Debit / AUDDIS data record.
 * Field positions strictly follow Bacs Standard 18 (Pay.UK):
 *  1-6   dest sort code (6)
 *  7-14  dest account (8)
 *  15    account type ("0")
 *  16-17 transaction code (2: 01 first DD, 17 regular DD, 18 re-presented, 19 final, 0N/0C/0S AUDDIS)
 *  18-23 originating sort code (6)
 *  24-31 originating account (8)
 *  32-35 free format ("0000")
 *  36-46 amount in pence (11 zero-padded digits)
 *  47-64 service user name (18)
 *  65-82 reference (18)
 *  83-100 payer name (18)
 */
export function encodeStandard18Record(rec: BacsTransactionRecord): string {
  const amountDigits = String(rec.amountPence).padStart(11, "0");
  if (amountDigits.length > 11) {
    throw new RangeError(`Amount exceeds Bacs 11-digit pence ceiling: ${rec.amountPence}`);
  }
  const line =
    padDigits(rec.destinationSortCode, 6) +
    padDigits(rec.destinationAccount, 8) +
    "0" +
    rec.transactionCode +
    padDigits(rec.originatingSortCode, 6) +
    padDigits(rec.originatingAccount, 8) +
    "0000" +
    amountDigits +
    padRight(rec.serviceUserName, 18) +
    padRight(rec.reference, 18) +
    padRight(rec.payerName, 18);

  if (line.length !== 100) {
    throw new Error(`Bacs Standard 18 record must be exactly 100 bytes, got ${line.length}`);
  }
  return line;
}

export function decodeStandard18Record(line: string): Omit<BacsTransactionRecord, "processingDateJulian"> {
  if (line.length !== 100) {
    throw new RangeError(`Invalid Bacs Standard 18 record length: ${line.length}`);
  }
  return {
    destinationSortCode: line.slice(0, 6),
    destinationAccount: line.slice(6, 14),
    transactionCode: line.slice(15, 17) as BacsTransactionCode,
    originatingSortCode: line.slice(17, 23),
    originatingAccount: line.slice(23, 31),
    amountPence: Number.parseInt(line.slice(35, 46), 10) as Pence,
    serviceUserName: line.slice(46, 64).trimEnd(),
    reference: line.slice(64, 82).trimEnd(),
    payerName: line.slice(82, 100).trimEnd(),
  };
}
