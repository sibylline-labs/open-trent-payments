import { Result } from "effect";
import {
  type BacsCollectionCode,
  type BacsInstructionCode,
  CONTRA_CODE,
  CONTRA_REFERENCE,
  isCollectionCode,
  isInstructionCode,
  layoutRecord,
  MAX_RECORD_PENCE,
  readRecord,
  type RecordFields,
} from "./bacs-standard18.ts";
import { fromBacsDate, type IsoDate, isBacsWorkingDay, toBacsDate } from "./calendar.ts";
import { type BacsError, bacsError } from "./errors.ts";
import { type Pence, pence, sumPence } from "./money.ts";

export interface BankAccount {
  readonly sortCode: string;
  readonly accountNumber: string;
  readonly name: string;
}

export interface CollectionItem {
  readonly transactionCode: BacsCollectionCode;
  readonly payer: BankAccount;
  readonly reference: string;
  readonly amountPence: Pence;
}

export interface InstructionItem {
  readonly transactionCode: BacsInstructionCode;
  readonly payer: BankAccount;
  readonly reference: string;
}

interface SubmissionHeader {
  /** Six digit Service User Number (SUN). */
  readonly serviceUserNumber: string;
  /** Six letters or digits, unique per submission. */
  readonly serialNumber: string;
  /** 1 to 999. */
  readonly fileNumber: number;
  readonly createdOn: IsoDate;
  readonly expiresOn: IsoDate;
  /** Day 2 of the Bacs cycle, the working day before payers are debited. */
  readonly processingDay: IsoDate;
  /** The service user's own account, credited by the contra record. */
  readonly originator: BankAccount;
}

export interface CollectionFile extends SubmissionHeader {
  readonly kind: "collection";
  readonly items: ReadonlyArray<CollectionItem>;
  /** The service user's own text on the contra record. */
  readonly contraNarrative: string;
}

/** An AUDDIS submission: instructions only, no money and no contra record. */
export interface InstructionFile extends SubmissionHeader {
  readonly kind: "auddis";
  readonly items: ReadonlyArray<InstructionItem>;
}

/** A single-processing-day Standard 18 submission for one originating account. */
export type Standard18File = CollectionFile | InstructionFile;

const LABEL_LENGTH = 80;
const HEADER_LABELS = ["VOL1", "HDR1", "HDR2", "UHL1"] as const;
const TRAILER_LABELS = ["EOF1", "EOF2", "UTL1"] as const;
const FIRST_RECORD_LINE = HEADER_LABELS.length + 1;
const HDR2_BODY = `F0200000100${" ".repeat(35)}00${" ".repeat(28)}`;
const SINGLE_DAY_WORK_CODE = "1 DAILY  ";
const EOL = "\r\n";

const zeros = (value: number, width: number) => String(value).padStart(width, "0");
const at = (position: number) => (error: BacsError) => bacsError(error.code, error.message, position);

/**
 * Builds the file: `VOL1 HDR1 HDR2 UHL1`, one record per item, the `99` contra for
 * a collection, then `EOF1 EOF2 UTL1`. Lines end CRLF.
 */
export function buildStandard18File(file: Standard18File): Result.Result<string, BacsError> {
  return Result.gen(function* () {
    yield* checkHeader(file);
    if (file.items.length === 0) return yield* Result.fail(bacsError("empty-file", "The file has no records"));

    const lines: string[] = [];
    for (const [index, item] of file.items.entries()) {
      const fields = itemFields(file.originator, item);
      lines.push(yield* Result.mapError(layoutRecord(fields), at(FIRST_RECORD_LINE + index)));
    }
    let debitTotal = pence(0);
    if (file.kind === "collection") {
      debitTotal = yield* sumPence(file.items.map((item) => item.amountPence));
      if (debitTotal > MAX_RECORD_PENCE) {
        return yield* Result.fail(
          bacsError("amount-out-of-range", "The contra would pass £20,000,000.00; split the collection across files"),
        );
      }
      lines.push(yield* layoutRecord(contraFields(file, debitTotal)));
    }

    const created = yield* toBacsDate(file.createdOn);
    const expires = yield* toBacsDate(file.expiresOn);
    const sun = file.serviceUserNumber;
    const hdr1 = `A${sun}S  1${sun}${file.serialNumber}00010001${" ".repeat(6)}${created}${expires} `;
    const tail = " ".repeat(20);
    return [
      `VOL1${file.serialNumber}${" ".repeat(31)}${sun}${" ".repeat(32)}1`,
      `HDR1${hdr1}000000${tail}`,
      `HDR2${HDR2_BODY}`,
      `UHL1${yield* toBacsDate(file.processingDay)}999999    00000000${SINGLE_DAY_WORK_CODE}${zeros(file.fileNumber, 3)}${" ".repeat(40)}`,
      ...lines,
      `EOF1${hdr1}      ${tail}`,
      `EOF2${HDR2_BODY}`,
      totalsLabel(file.kind, debitTotal, file.items.length),
      "",
    ].join(EOL);
  });
}

/**
 * Parses a submission and refuses it unless the labels agree with each other and
 * the contra record and `UTL1` totals agree with the records.
 */
export function parseStandard18File(text: string): Result.Result<Standard18File, BacsError> {
  return Result.gen(function* () {
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    const header = yield* readHeader(lines);
    const recordLines = lines.slice(HEADER_LABELS.length, -TRAILER_LABELS.length);

    const records: RecordFields[] = [];
    for (const [index, line] of recordLines.entries()) {
      records.push(yield* Result.mapError(readRecord(line), at(FIRST_RECORD_LINE + index)));
    }
    const [first] = records;
    if (!first) return yield* Result.fail(bacsError("empty-file", "The file has no records"));

    const collects = !isInstructionCode(first.transactionCode);
    const contra = collects ? records.pop() : undefined;
    const originator = {
      sortCode: first.originatingSortCode,
      accountNumber: first.originatingAccount,
      name: first.serviceUserName,
    };
    const collections: CollectionItem[] = [];
    const instructions: InstructionItem[] = [];
    for (const [index, record] of records.entries()) {
      const line = FIRST_RECORD_LINE + index;
      if (
        record.originatingSortCode !== originator.sortCode ||
        record.originatingAccount !== originator.accountNumber ||
        record.serviceUserName !== originator.name
      ) {
        return yield* Result.fail(bacsError("originator-mismatch", "Every record must name one originator", line));
      }
      const code = record.transactionCode;
      const item = {
        payer: {
          sortCode: record.destinationSortCode,
          accountNumber: record.destinationAccount,
          name: record.payerName,
        },
        reference: record.reference,
      };
      if (code === CONTRA_CODE) {
        return yield* Result.fail(bacsError("contra-mismatch", "The one contra record must come last", line));
      }
      if (collects && isCollectionCode(code)) {
        collections.push({ ...item, transactionCode: code, amountPence: record.amountPence });
      } else if (!collects && isInstructionCode(code)) {
        instructions.push({ ...item, transactionCode: code });
      } else {
        return yield* Result.fail(
          bacsError("mixed-instruction-and-collection", "Instructions and collections need separate files", line),
        );
      }
    }

    const debitTotal = yield* sumPence(collections.map((item) => item.amountPence));
    if (contra) {
      const isContra =
        contra.transactionCode === CONTRA_CODE &&
        contra.reference === CONTRA_REFERENCE &&
        contra.destinationSortCode === originator.sortCode &&
        contra.destinationAccount === originator.accountNumber &&
        contra.originatingSortCode === originator.sortCode &&
        contra.originatingAccount === originator.accountNumber &&
        contra.payerName === originator.name;
      const contraLine = HEADER_LABELS.length + recordLines.length;
      if (!isContra) {
        return yield* Result.fail(
          bacsError("contra-mismatch", "The last record must be a contra for the originating account", contraLine),
        );
      }
      if (contra.amountPence !== debitTotal) {
        return yield* Result.fail(
          bacsError("contra-mismatch", "The contra amount differs from the sum of the debits", contraLine),
        );
      }
    }

    const kind = collects ? "collection" : "auddis";
    // Columns 55-80 (60-80 in an AUDDIS file) are the submitter's own.
    const checkedColumns = collects ? 44 : 59;
    const expected = totalsLabel(kind, debitTotal, records.length);
    if (lines.at(-1)!.slice(0, checkedColumns) !== expected.slice(0, checkedColumns)) {
      return yield* Result.fail(
        bacsError("total-mismatch", "UTL1 totals or counts differ from the records", lines.length),
      );
    }

    return contra
      ? { ...header, kind: "collection", originator, items: collections, contraNarrative: contra.serviceUserName }
      : { ...header, kind: "auddis", originator, items: instructions };
  });
}

function itemFields(originator: BankAccount, item: CollectionItem | InstructionItem): RecordFields {
  return {
    destinationSortCode: item.payer.sortCode,
    destinationAccount: item.payer.accountNumber,
    transactionCode: item.transactionCode,
    originatingSortCode: originator.sortCode,
    originatingAccount: originator.accountNumber,
    amountPence: "amountPence" in item ? item.amountPence : pence(0),
    serviceUserName: originator.name,
    reference: item.reference,
    payerName: item.payer.name,
  };
}

function contraFields(file: CollectionFile, total: Pence): RecordFields {
  return {
    destinationSortCode: file.originator.sortCode,
    destinationAccount: file.originator.accountNumber,
    transactionCode: CONTRA_CODE,
    originatingSortCode: file.originator.sortCode,
    originatingAccount: file.originator.accountNumber,
    amountPence: total,
    serviceUserName: file.contraNarrative,
    reference: CONTRA_REFERENCE,
    payerName: file.originator.name,
  };
}

function totalsLabel(kind: Standard18File["kind"], debitTotal: Pence, count: number): string {
  const label =
    kind === "collection"
      ? `UTL1${zeros(debitTotal, 13)}${zeros(debitTotal, 13)}${zeros(count, 7)}${zeros(1, 7)}`
      : `UTL1${zeros(0, 40)}${" ".repeat(8)}${zeros(count, 7)}`;
  return label.padEnd(LABEL_LENGTH);
}

type HeaderFields = Omit<SubmissionHeader, "originator">;

function checkHeader(header: HeaderFields): Result.Result<void, BacsError> {
  return Result.gen(function* () {
    if (!/^\d{6}$/.test(header.serviceUserNumber)) {
      return yield* Result.fail(bacsError("service-user-number-format", "Expected a six digit SUN"));
    }
    if (!/^[A-Z0-9]{6}$/.test(header.serialNumber) || header.serialNumber === "000000") {
      return yield* Result.fail(bacsError("field-format", "The serial number is six letters or digits, not all zero"));
    }
    if (!Number.isInteger(header.fileNumber) || header.fileNumber < 1 || header.fileNumber > 999) {
      return yield* Result.fail(bacsError("field-format", "The file number is from 1 to 999"));
    }
    if (header.createdOn > header.processingDay || header.expiresOn <= header.processingDay) {
      return yield* Result.fail(
        bacsError("date-order", "Creation cannot follow the processing day, and expiry must"),
      );
    }
    if (!(yield* isBacsWorkingDay(header.processingDay))) {
      return yield* Result.fail(bacsError("not-a-working-day", "The processing day is not a Bacs working day"));
    }
  });
}

function readHeader(lines: ReadonlyArray<string>): Result.Result<HeaderFields, BacsError> {
  return Result.gen(function* () {
    if (lines.length < HEADER_LABELS.length + TRAILER_LABELS.length) {
      return yield* Result.fail(bacsError("file-structure", "The file is shorter than its labels"));
    }
    const label = (name: string, index: number): Result.Result<string, BacsError> => {
      const line = lines[index]!;
      if (!line.startsWith(name)) {
        return Result.fail(bacsError("file-structure", `Expected the ${name} label`, index + 1));
      }
      return line.length === LABEL_LENGTH
        ? Result.succeed(line)
        : Result.fail(bacsError("line-length", `A label is ${LABEL_LENGTH} characters`, index + 1));
    };
    const vol1 = yield* label("VOL1", 0);
    const hdr1 = yield* label("HDR1", 1);
    const hdr2 = yield* label("HDR2", 2);
    const uhl1 = yield* label("UHL1", 3);
    const eof1 = yield* label("EOF1", lines.length - 3);
    const eof2 = yield* label("EOF2", lines.length - 2);
    yield* label("UTL1", lines.length - 1);

    if (vol1[79] !== "1") {
      return yield* Result.fail(bacsError("field-format", "The VOL1 label standard level must be 1", 1));
    }
    const serialNumber = vol1.slice(4, 10);
    const serviceUserNumber = vol1.slice(41, 47);
    const namesServiceUser = (sun: string) => sun === serviceUserNumber || sun === "      ";
    if (
      hdr1[4] !== "A" ||
      hdr1[11] !== "S" ||
      !namesServiceUser(hdr1.slice(5, 11)) ||
      !namesServiceUser(hdr1.slice(15, 21)) ||
      hdr1.slice(21, 35) !== `${serialNumber}00010001`
    ) {
      return yield* Result.fail(bacsError("label-mismatch", "HDR1 does not match VOL1", 2));
    }
    if (hdr2.slice(4, 15) !== HDR2_BODY.slice(0, 11) || uhl1.slice(28, 37) !== SINGLE_DAY_WORK_CODE) {
      return yield* Result.fail(
        bacsError("unsupported-file-kind", "Only single-processing-day files of 100-byte records are read"),
      );
    }
    if (uhl1.slice(20, 22) !== "00") {
      return yield* Result.fail(bacsError("unsupported-currency", "Only sterling files are read", 4));
    }
    // The EOF1 block count (55-60) is not checked by Bacs and submitters fill it differently.
    if (eof1.slice(4, 54) !== hdr1.slice(4, 54) || eof1.slice(60) !== hdr1.slice(60)) {
      return yield* Result.fail(bacsError("label-mismatch", "EOF1 does not repeat HDR1", lines.length - 2));
    }
    if (eof2.slice(4) !== hdr2.slice(4)) {
      return yield* Result.fail(bacsError("label-mismatch", "EOF2 does not repeat HDR2", lines.length - 1));
    }
    if (!/^\d{3}$/.test(uhl1.slice(37, 40))) {
      return yield* Result.fail(bacsError("field-format", "The file number is three digits", 4));
    }
    const header = {
      serviceUserNumber,
      serialNumber,
      fileNumber: Number(uhl1.slice(37, 40)),
      createdOn: yield* Result.mapError(fromBacsDate(hdr1.slice(41, 47)), at(2)),
      expiresOn: yield* Result.mapError(fromBacsDate(hdr1.slice(47, 53)), at(2)),
      processingDay: yield* Result.mapError(fromBacsDate(uhl1.slice(4, 10)), at(4)),
    };
    yield* checkHeader(header);
    return header;
  });
}
