/** Reads the four Bacs return reports into advices. Money becomes whole pence without passing through a fraction. */
import { type Pence, pence } from "@open-trent-payments/payments-core";
import type { ReportType } from "./contract.ts";
import { childText, findAll, parseXml, type XmlElement } from "./xml.ts";

export interface RawBacsReport {
  readonly fileName: string;
  readonly reportType: ReportType;
  readonly xml: string;
}

/** An advice before verification: any field may still be missing or wrong. */
export interface Advice {
  readonly identity: ReadonlyArray<string | number | undefined>;
  readonly fields: Readonly<Record<string, unknown>>;
}

export type RefusalReason = "malformed_xml" | "wrong_report_type" | "no_advices" | "totals_disagree" | "invalid_advice";
export type ReadReport =
  | { readonly ok: true; readonly advices: ReadonlyArray<Advice> }
  | { readonly ok: false; readonly reason: RefusalReason };

const refuse = (reason: RefusalReason): ReadReport => ({ ok: false, reason });

/** ARUDD states pounds and pence, such as `48.75`. */
function poundsToPence(text: string | undefined): Pence | undefined {
  const match = /^(\d{1,9})\.(\d{2})$/.exec(text ?? "");
  return match === null ? undefined : pence(Number(`${match[1]}${match[2]}`));
}

/** DDICA states whole pence, such as `4875`. */
function wholePence(text: string | undefined): Pence | undefined {
  return /^\d{1,11}$/.test(text ?? "") ? pence(Number(text)) : undefined;
}

/** False when a value is missing or the sum differs from the stated total. */
function sumsTo(values: ReadonlyArray<Pence | undefined>, total: Pence | undefined): boolean {
  return total !== undefined && values.reduce<number>((sum, value) => sum + (value ?? Number.NaN), 0) === total;
}

function readArudd(report: XmlElement): ReadReport {
  const header = findAll(report, "Header")[0]?.attributes;
  const sun = findAll(report, "ServiceLicenseInformation")[0]?.attributes.get("userNumber");
  const effectiveOn = header?.get("currentProcessingDate");
  const advices: Array<Advice> = [];

  for (const account of findAll(report, "OriginatingAccountRecord")) {
    const items = findAll(account, "ReturnedDebitItem").map(({ attributes }) => {
      const amountPence = attributes.get("currency") === "GBP" ? poundsToPence(attributes.get("valueOf")) : undefined;
      const fields = {
        sun,
        effectiveOn,
        reference: attributes.get("ref")?.trim(),
        // Four characters on the wire; only the first is the scheme's reason code.
        reasonCode: attributes.get("returnCode")?.[0],
        transactionCode: attributes.get("transCode"),
        collectedOn: attributes.get("originalProcessingDate"),
        amountPence,
      };
      const { reference, reasonCode, transactionCode, collectedOn } = fields;
      const identity = [header?.get("adviceNumber"), effectiveOn, reference, transactionCode, collectedOn, reasonCode, amountPence];
      return { identity, fields };
    });
    const stated = findAll(account, "Totals")[0]?.attributes;
    if (
      stated !== undefined &&
      (Number(stated.get("numberOf")) !== items.length ||
        !sumsTo(items.map(({ fields }) => fields.amountPence), poundsToPence(stated.get("valueOf"))))
    ) {
      return refuse("totals_disagree");
    }
    advices.push(...items);
  }
  // A returned debit outside an account record would otherwise go missing without a trace.
  if (advices.length !== findAll(report, "ReturnedDebitItem").length) return refuse("malformed_xml");
  return { ok: true, advices };
}

function readMessagingAdvices(root: XmlElement): ReadReport {
  const advices = findAll(root, "MessagingAdvice").map(({ attributes }) => {
    const fields = {
      sun: attributes.get("user-number"),
      effectiveOn: attributes.get("effective-date"),
      reference: attributes.get("reference")?.trim(),
      reasonCode: attributes.get("reason-code"),
    };
    return { identity: [attributes.get("aosn"), fields.effectiveOn, fields.reference, fields.reasonCode], fields };
  });
  return { ok: true, advices };
}

/** `SeqNo` opens with the advice date, as `YYYYMMDD`. */
function sequenceDate(sequence: string | undefined): string | undefined {
  return /^\d{8}/.exec(sequence ?? "")?.[0].replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
}

function readDdica(root: XmlElement): ReadReport {
  const advices: Array<Advice> = [];
  for (const claim of findAll(root, "DDICAdvice")) {
    const sequence = childText(claim, "SeqNo");
    const debits = findAll(claim, "DDCollection").map((debit) => ({
      collectedOn: childText(debit, "DateOfDirectDebit"),
      amountPence: wholePence(childText(debit, "Amount")),
    }));
    if (debits.length === 0 || !sumsTo(debits.map((d) => d.amountPence), wholePence(childText(claim, "TotalAmount")))) {
      return refuse("totals_disagree");
    }
    for (const debit of debits) {
      advices.push({
        identity: [sequence, childText(claim, "PayingBankReference"), debit.collectedOn, debit.amountPence],
        fields: {
          sun: childText(claim, "SUNumber"),
          effectiveOn: sequenceDate(sequence),
          reference: childText(claim, "SUReference"),
          reasonCode: childText(claim, "ReasonCode"),
          ...debit,
        },
      });
    }
  }
  return { ok: true, advices };
}

/** The element that only this kind of report holds. AUDDIS and ADDACS share one. */
const ADVICE_ELEMENT = {
  AUDDIS: "MessagingAdvice",
  ADDACS: "MessagingAdvice",
  ARUDD: "ReturnedDebitItem",
  DDICA: "DDICAdvice",
} as const satisfies Record<ReportType, string>;

/** A report is read whole or refused whole, so a damaged file never loses part of its returns quietly. */
export function readReport({ reportType, xml }: RawBacsReport): ReadReport {
  const root = parseXml(xml);
  if (root === null) return refuse("malformed_xml");
  const kinds = new Set(Object.values(ADVICE_ELEMENT).filter((name) => findAll(root, name).length > 0));
  if (kinds.size === 0) return refuse("no_advices");
  if (kinds.size > 1 || !kinds.has(ADVICE_ELEMENT[reportType])) return refuse("wrong_report_type");
  if (reportType === "ARUDD") return readArudd(root);
  return reportType === "DDICA" ? readDdica(root) : readMessagingAdvices(root);
}
