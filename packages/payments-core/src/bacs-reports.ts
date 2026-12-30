import { Result } from "effect";
import type { BankAccount } from "./bacs-file.ts";
import {
  type BacsCollectionCode,
  type BacsInstructionCode,
  isCollectionCode,
} from "./bacs-standard18.ts";
import { type IsoDate, parseIsoDate } from "./calendar.ts";
import { type BacsError, bacsError } from "./errors.ts";
import { normaliseAccountNumber, normaliseSortCode } from "./modulus.ts";
import { parsePounds, type Pence, sumPence } from "./money.ts";
import {
  ADDACS_REASONS,
  type AddacsReasonCode,
  ARUDD_REASONS,
  type AruddReasonCode,
  AUDDIS_REASONS,
  type AuddisReasonCode,
  DDICA_REASONS,
  type DdicaReasonCode,
} from "./reason-codes.ts";
import { childOf, descendants, parseXml, type XmlElement } from "./xml.ts";

interface MessagingAdvice {
  readonly serviceUserNumber: string;
  readonly effectiveDate: IsoDate;
  /** The DDI reference the service user lodged. */
  readonly reference: string;
  readonly payer: BankAccount;
  /**
   * Attributes this parser does not interpret, by their XML name. Bacs does not
   * publish the names that carry a payer's new account, so read them from here.
   */
  readonly otherAttributes: Readonly<Record<string, string>>;
}

export interface AddacsAdvice extends MessagingAdvice {
  readonly reasonCode: AddacsReasonCode;
}

export interface AuddisAdvice extends MessagingAdvice {
  readonly reasonCode: AuddisReasonCode;
  /** The instruction being returned. */
  readonly returnedCode: BacsInstructionCode;
}

export interface UnpaidDirectDebit {
  readonly reference: string;
  readonly transactionCode: BacsCollectionCode;
  readonly reasonCode: AruddReasonCode;
  /** The return code as the paying bank wrote it, e.g. `1363`. */
  readonly bankReturnCode: string;
  readonly originalProcessingDay: IsoDate;
  readonly amountPence: Pence;
  readonly payer: BankAccount;
}

export interface AruddReport {
  readonly serviceUserNumber: string;
  readonly processingDay: IsoDate;
  /** The Header `adviceNumber` exactly as written, if it has one. */
  readonly adviceNumber: string | undefined;
  readonly returns: ReadonlyArray<UnpaidDirectDebit>;
  readonly totalPence: Pence;
}

export interface IndemnityClaim {
  readonly sequenceNumber: string;
  readonly payingBankReference: string;
  readonly serviceUserNumber: string;
  readonly reference: string;
  readonly reasonCode: DdicaReasonCode;
  readonly payer: BankAccount;
  readonly collections: ReadonlyArray<{ readonly collectedOn: IsoDate; readonly amountPence: Pence }>;
  /** The sum of `collections`. */
  readonly amountPence: Pence;
}

export interface DdicaReport {
  readonly claims: ReadonlyArray<IndemnityClaim>;
  readonly totalPence: Pence;
  /** The day the claims are debited from the service user. */
  readonly debitedOn: IsoDate;
}

/** The element that only this kind of report holds. AUDDIS and ADDACS share one. */
const ADVICE_ELEMENT = {
  AUDDIS: "MessagingAdvice",
  ADDACS: "MessagingAdvice",
  ARUDD: "ReturnedDebitItem",
  DDICA: "DDICAdvice",
} as const;

export type BacsReportKind = keyof typeof ADVICE_ELEMENT;

/**
 * Fails a file that holds another report's advices. Each parser reads only its own element,
 * so they would be dropped without a trace.
 */
export function checkReportKind(xml: string, kind: BacsReportKind): Result.Result<void, BacsError> {
  return Result.flatMap(parseXml(xml), (root) =>
    Object.values(ADVICE_ELEMENT).some((name) => name !== ADVICE_ELEMENT[kind] && descendants(root, name).length > 0)
      ? Result.fail(bacsError("wrong-report", "The file holds another report's advices"))
      : Result.succeed(undefined),
  );
}

/** Amendments and cancellations a payer's bank has made to live instructions. */
export function parseAddacsReport(xml: string): Result.Result<ReadonlyArray<AddacsAdvice>, BacsError> {
  return parseItems(xml, "MessagingAdvice", (element) =>
    Result.gen(function* () {
      if (RETURNED_CODES.has(element.attributes.get("record-type") ?? "")) {
        return yield* Result.fail(bacsError("wrong-report", "This is an AUDDIS return, not an ADDACS advice"));
      }
      return {
        ...(yield* readMessagingAdvice(element, ADDACS_ATTRIBUTES)),
        reasonCode: yield* reasonIn(ADDACS_REASONS, yield* attribute(element, "reason-code")),
      };
    }),
  );
}

/** Instructions the service user sent that could not be lodged. */
export function parseAuddisReport(xml: string): Result.Result<ReadonlyArray<AuddisAdvice>, BacsError> {
  return parseItems(xml, "MessagingAdvice", (element) =>
    Result.gen(function* () {
      const returnedCode = RETURNED_CODES.get(yield* attribute(element, "record-type"));
      if (!returnedCode) {
        return yield* Result.fail(bacsError("wrong-report", "The record type is not a returned 0N, 0C or 0S"));
      }
      return {
        ...(yield* readMessagingAdvice(element, AUDDIS_ATTRIBUTES)),
        reasonCode: yield* reasonIn(AUDDIS_REASONS, yield* attribute(element, "reason-code")),
        returnedCode,
      };
    }),
  );
}

/** Collections returned unpaid. Refused when the stated totals differ from the items. */
export function parseAruddReport(xml: string): Result.Result<AruddReport, BacsError> {
  return Result.gen(function* () {
    const root = yield* parseXml(xml);
    const returns = yield* readItems(root, "ReturnedDebitItem", readUnpaid);
    let read = 0;
    for (const account of descendants(root, "OriginatingAccountRecord")) {
      const items = returns.slice(read, read + descendants(account, "ReturnedDebitItem").length);
      read += items.length;
      const totals = yield* only(account, "Totals");
      yield* sterling(totals);
      const stated = yield* parsePounds(yield* attribute(totals, "valueOf"));
      const count = yield* attribute(totals, "numberOf");
      if (count !== String(items.length) || stated !== (yield* sumPence(items.map((item) => item.amountPence)))) {
        return yield* Result.fail(bacsError("total-mismatch", "An account's totals differ from its returned items"));
      }
    }
    if (read !== returns.length) {
      return yield* Result.fail(bacsError("file-structure", "A returned item is outside an originating account"));
    }
    const sun = yield* serviceUserNumber(
      yield* attribute(yield* only(root, "ServiceLicenseInformation"), "userNumber"),
    );
    const header = yield* only(root, "Header");
    return {
      serviceUserNumber: sun,
      processingDay: yield* parseIsoDate(yield* attribute(header, "currentProcessingDate")),
      adviceNumber: header.attributes.get("adviceNumber"),
      returns,
      totalPence: yield* sumPence(returns.map((item) => item.amountPence)),
    };
  });
}

/** Direct Debit Indemnity Claim advices. Refused when the stated totals differ from the claims. */
export function parseDdicaReport(xml: string): Result.Result<DdicaReport, BacsError> {
  return Result.gen(function* () {
    const root = yield* parseXml(xml);
    const claims = yield* readItems(root, "DDICAdvice", readClaim);
    const totalPence = yield* sumPence(claims.map((claim) => claim.amountPence));
    const advices = yield* only(root, "NewAdvices");
    const count = yield* childText(advices, "TotalNumberOfNewAdvices");
    if (count !== String(claims.length) || (yield* poundsIn(advices, "TotalValueOfDebits")) !== totalPence) {
      return yield* Result.fail(bacsError("total-mismatch", "The report totals differ from its claims"));
    }
    return { claims, totalPence, debitedOn: yield* parseIsoDate(yield* childText(advices, "DateOfDebit")) };
  });
}

const RETURNED_CODES: ReadonlyMap<string, BacsInstructionCode> = new Map([
  ["N", "0N"],
  ["D", "0C"],
  ["S", "0S"],
]);

const ADDACS_ATTRIBUTES: ReadonlyArray<string> = [
  "user-number",
  "effective-date",
  "reference",
  "payer-name",
  "payer-sort-code",
  "payer-account-number",
  "reason-code",
];
const AUDDIS_ATTRIBUTES = [...ADDACS_ATTRIBUTES, "record-type"];

function readMessagingAdvice(
  element: XmlElement,
  interpreted: ReadonlyArray<string>,
): Result.Result<MessagingAdvice, BacsError> {
  return Result.gen(function* () {
    return {
      serviceUserNumber: yield* serviceUserNumber(yield* attribute(element, "user-number")),
      effectiveDate: yield* parseIsoDate(yield* attribute(element, "effective-date")),
      reference: yield* attribute(element, "reference"),
      payer: {
        sortCode: yield* normaliseSortCode(yield* attribute(element, "payer-sort-code")),
        accountNumber: yield* normaliseAccountNumber(yield* attribute(element, "payer-account-number")),
        name: element.attributes.get("payer-name")?.trim() ?? "",
      },
      otherAttributes: Object.fromEntries(
        [...element.attributes].filter(([name]) => !interpreted.includes(name)),
      ),
    };
  });
}

function readUnpaid(item: XmlElement): Result.Result<UnpaidDirectDebit, BacsError> {
  return Result.gen(function* () {
    const transactionCode = yield* attribute(item, "transCode");
    if (!isCollectionCode(transactionCode)) {
      return yield* Result.fail(bacsError("unknown-transaction-code", "A returned item must be a Direct Debit"));
    }
    yield* sterling(item);
    const bankReturnCode = yield* attribute(item, "returnCode");
    const account = yield* only(item, "PayerAccount");
    return {
      reference: yield* attribute(item, "ref"),
      transactionCode,
      reasonCode: yield* unpaidReason(bankReturnCode, item.attributes.get("returnDescription") ?? ""),
      bankReturnCode,
      originalProcessingDay: yield* parseIsoDate(yield* attribute(item, "originalProcessingDate")),
      amountPence: yield* parsePounds(yield* attribute(item, "valueOf")),
      payer: {
        sortCode: yield* normaliseSortCode(yield* attribute(account, "sortCode")),
        accountNumber: yield* normaliseAccountNumber(yield* attribute(account, "number")),
        name: account.attributes.get("name")?.trim() ?? "",
      },
    };
  });
}

function sterling(element: XmlElement): Result.Result<void, BacsError> {
  return Result.flatMap(attribute(element, "currency"), (currency) =>
    currency === "GBP"
      ? Result.succeed(undefined)
      : Result.fail(bacsError("unsupported-currency", "Only sterling returns are read")),
  );
}

/**
 * The first character of a return code is the Bacs reason; the rest is the paying
 * bank's. A description that names a different reason means that reading is wrong.
 */
function unpaidReason(returnCode: string, description: string): Result.Result<AruddReasonCode, BacsError> {
  return Result.gen(function* () {
    if (!/^[0-9A-Z](?:\d{3})?$/.test(returnCode)) {
      return yield* Result.fail(bacsError("unknown-reason-code", "The return code is not one or four characters"));
    }
    const reason = yield* reasonIn(ARUDD_REASONS, returnCode[0]!);
    const named = Object.entries(ARUDD_REASONS).find(
      ([, meaning]) => lettersOf(meaning.description) === lettersOf(description),
    );
    if (named && named[0] !== reason) {
      return yield* Result.fail(
        bacsError("reason-description-mismatch", "The return code and its description name different reasons"),
      );
    }
    return reason;
  });
}

function lettersOf(text: string): string {
  return text.toUpperCase().replace(/[^A-Z]+/g, " ").trim();
}

function readClaim(advice: XmlElement): Result.Result<IndemnityClaim, BacsError> {
  return Result.gen(function* () {
    const collections = yield* readItems(advice, "DDCollection", (element) =>
      Result.gen(function* () {
        return {
          collectedOn: yield* parseIsoDate(yield* childText(element, "DateOfDirectDebit")),
          amountPence: yield* poundsIn(element, "Amount"),
        };
      }),
    );
    const amountPence = yield* sumPence(collections.map((collection) => collection.amountPence));
    // A claim spread over several advices states the whole claim's total on each.
    const claimed = yield* poundsIn(advice, "TotalAmount");
    const advicesForClaim = yield* childText(advice, "NoOfAdvForClaim");
    if (!/^[1-9]\d*$/.test(advicesForClaim)) {
      return yield* Result.fail(bacsError("field-format", "NoOfAdvForClaim must be a whole number from 1"));
    }
    if (advicesForClaim === "1" ? claimed !== amountPence : claimed < amountPence) {
      return yield* Result.fail(bacsError("total-mismatch", "The claim total differs from its collections"));
    }
    return {
      sequenceNumber: yield* childText(advice, "SeqNo"),
      payingBankReference: yield* childText(advice, "PayingBankReference"),
      serviceUserNumber: yield* serviceUserNumber(yield* childText(advice, "SUNumber")),
      reference: yield* childText(advice, "SUReference"),
      reasonCode: yield* reasonIn(DDICA_REASONS, yield* childText(advice, "ReasonCode")),
      payer: {
        sortCode: yield* normaliseSortCode(yield* childText(advice, "PayerSortCode")),
        accountNumber: yield* normaliseAccountNumber(yield* childText(advice, "PayerAccount")),
        name: childOf(advice, "PayerName")?.text ?? "",
      },
      collections,
      amountPence,
    };
  });
}

function parseItems<A>(
  xml: string,
  name: string,
  read: (element: XmlElement) => Result.Result<A, BacsError>,
): Result.Result<ReadonlyArray<A>, BacsError> {
  return Result.flatMap(parseXml(xml), (root) => readItems(root, name, read));
}

/** Reads every `name` element, and refuses a document with none: it is not that report. */
function readItems<A>(
  root: XmlElement,
  name: string,
  read: (element: XmlElement) => Result.Result<A, BacsError>,
): Result.Result<ReadonlyArray<A>, BacsError> {
  const elements = descendants(root, name);
  return elements.length === 0
    ? Result.fail(bacsError("report-empty", `The report has no ${name} element`))
    : readAll(elements, read);
}

function readAll<A>(
  elements: ReadonlyArray<XmlElement>,
  read: (element: XmlElement) => Result.Result<A, BacsError>,
): Result.Result<ReadonlyArray<A>, BacsError> {
  return Result.gen(function* () {
    const items: A[] = [];
    for (const [index, element] of elements.entries()) {
      items.push(yield* Result.mapError(read(element), (error) => bacsError(error.code, error.message, index + 1)));
    }
    return items;
  });
}

function reasonIn<Table extends object>(
  table: Table,
  code: string,
): Result.Result<`${keyof Table & (string | number)}`, BacsError> {
  return Object.hasOwn(table, code)
    ? Result.succeed(code as `${keyof Table & (string | number)}`)
    : Result.fail(bacsError("unknown-reason-code", "The reason code is not one this report defines"));
}

function serviceUserNumber(text: string): Result.Result<string, BacsError> {
  return /^\d{6}$/.test(text)
    ? Result.succeed(text)
    : Result.fail(bacsError("service-user-number-format", "Expected a six digit SUN"));
}

function only(root: XmlElement, name: string): Result.Result<XmlElement, BacsError> {
  const [element, extra] = descendants(root, name);
  return element && !extra
    ? Result.succeed(element)
    : Result.fail(bacsError("missing-field", `Expected exactly one ${name} element`));
}

function attribute(element: XmlElement, name: string): Result.Result<string, BacsError> {
  return required(element.attributes.get(name)?.trim(), name);
}

function childText(element: XmlElement, name: string): Result.Result<string, BacsError> {
  const [child, extra] = element.children.filter((candidate) => candidate.name === name);
  return extra
    ? Result.fail(bacsError("file-structure", `${name} appears more than once`))
    : required(child?.text, name);
}

function poundsIn(element: XmlElement, name: string): Result.Result<Pence, BacsError> {
  return Result.flatMap(childText(element, name), parsePounds);
}

function required(value: string | undefined, name: string): Result.Result<string, BacsError> {
  return value ? Result.succeed(value) : Result.fail(bacsError("missing-field", `${name} is missing or blank`));
}
