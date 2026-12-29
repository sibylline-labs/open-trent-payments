/** The wire inspector: samples built by `payments-core`, a map of their fixed-width fields, and edits to tamper with them. */
import { Result } from "effect";
import {
  type BacsError,
  buildStandard18File,
  type InstructionEffect,
  parseAddacsReport,
  parseAruddReport,
  parseAuddisReport,
  parseDdicaReport,
  parseStandard18File,
  type Pence,
  pence,
  ADDACS_REASONS,
  ARUDD_REASONS,
  AUDDIS_REASONS,
  DDICA_REASONS,
} from "@open-trent-payments/payments-core";
import {
  HAFREN_DYFRDWY_COLLECTION,
  SEED_ADDACS_REPORT,
  SEED_ARUDD_REPORT,
  SEED_AUDDIS_REPORT,
  SEED_DDICA_REPORT,
  SEVERN_TRENT_COLLECTION,
  SEVERN_TRENT_INSTRUCTIONS,
} from "@open-trent-payments/payments-core/seed";

export type FieldName =
  | "label" | "serial" | "sun" | "level" | "fileId" | "set" | "created" | "expires" | "format" | "processing" | "destination"
  | "currency" | "work" | "fileNumber" | "debitTotal" | "creditTotal" | "debitCount" | "creditCount" | "ddiCount" | "blocks"
  | "payerSort" | "payerAccount" | "accountType" | "code" | "ownSort" | "ownAccount" | "free" | "amount" | "userName"
  | "reference" | "payerName" | "reserved";

export interface WireField {
  readonly name: FieldName;
  /** 1-based, inclusive, as the standard counts. */
  readonly from: number;
  readonly to: number;
}

/** Turns `[name, last position]` pairs into fields that touch end to end. */
function layout(...ends: ReadonlyArray<readonly [FieldName, number]>): ReadonlyArray<WireField> {
  return ends.map(([name, to], index) => ({ name, from: (ends[index - 1]?.[1] ?? 0) + 1, to }));
}

const RECORD = layout(
  ["payerSort", 6], ["payerAccount", 14], ["accountType", 15], ["code", 17], ["ownSort", 23], ["ownAccount", 31],
  ["free", 35], ["amount", 46], ["userName", 64], ["reference", 82], ["payerName", 100],
);
const HDR1 = layout(["label", 4], ["fileId", 21], ["serial", 27], ["set", 41], ["created", 47], ["expires", 53], ["reserved", 54], ["blocks", 60], ["reserved", 80]);
const HDR2 = layout(["label", 4], ["format", 15], ["reserved", 80]);
const LABELS: Readonly<Record<string, ReadonlyArray<WireField>>> = {
  VOL1: layout(["label", 4], ["serial", 10], ["reserved", 41], ["sun", 47], ["reserved", 79], ["level", 80]),
  HDR1,
  HDR2,
  UHL1: layout(["label", 4], ["processing", 10], ["destination", 20], ["currency", 22], ["reserved", 28], ["work", 37], ["fileNumber", 40], ["reserved", 80]),
  EOF1: HDR1,
  EOF2: HDR2,
  UTL1: layout(["label", 4], ["debitTotal", 17], ["creditTotal", 30], ["debitCount", 37], ["creditCount", 44], ["reserved", 52], ["ddiCount", 59], ["reserved", 80]),
};

/** The fields of one line. A line of the wrong length still gets the fields it reaches. */
export function fieldsOf(line: string): ReadonlyArray<WireField> {
  return (LABELS[line.slice(0, 4)] ?? RECORD).filter(({ from }) => from <= line.length);
}

export const linesOf = (text: string): ReadonlyArray<string> => text.replace(/\r?\n$/, "").split(/\r?\n/);

export interface WireItem {
  readonly reference: string;
  /** Transaction code of a sent record, or the reason code of a returned one. */
  readonly code: string;
  /** Bacs' own wording for the reason, where there is one. */
  readonly meaning: string | null;
  readonly effect: InstructionEffect | null;
  readonly amountPence: Pence | null;
}

export interface WireSummary {
  readonly items: ReadonlyArray<WireItem>;
  readonly totalPence: Pence | null;
}

type Read = (text: string) => Result.Result<WireSummary, BacsError>;

const standard18: Read = (text) =>
  Result.map(parseStandard18File(text), (file) => ({
    items: file.items.map((item) => ({
      reference: item.reference,
      code: item.transactionCode,
      meaning: null,
      effect: null,
      amountPence: "amountPence" in item ? item.amountPence : null,
    })),
    totalPence: file.kind === "collection" ? pence(file.items.reduce((total, { amountPence }) => total + amountPence, 0)) : null,
  }));

const reason = ({ description, instruction }: { readonly description: string; readonly instruction: InstructionEffect }) => ({
  meaning: description,
  effect: instruction,
});

const auddis: Read = (text) =>
  Result.map(parseAuddisReport(text), (advices) => ({
    items: advices.map(({ reference, reasonCode }) => ({ reference, code: reasonCode, ...reason(AUDDIS_REASONS[reasonCode]), amountPence: null })),
    totalPence: null,
  }));
const addacs: Read = (text) =>
  Result.map(parseAddacsReport(text), (advices) => ({
    items: advices.map(({ reference, reasonCode }) => ({ reference, code: reasonCode, ...reason(ADDACS_REASONS[reasonCode]), amountPence: null })),
    totalPence: null,
  }));
const arudd: Read = (text) =>
  Result.map(parseAruddReport(text), ({ returns, totalPence }) => ({
    items: returns.map(({ reference, reasonCode, amountPence }) => ({ reference, code: reasonCode, ...reason(ARUDD_REASONS[reasonCode]), amountPence })),
    totalPence,
  }));
const ddica: Read = (text) =>
  Result.map(parseDdicaReport(text), ({ claims, totalPence }) => ({
    items: claims.map(({ reference, reasonCode, amountPence }) => ({ reference, code: reasonCode, ...reason(DDICA_REASONS[reasonCode]), amountPence })),
    totalPence,
  }));

export type TamperId = "amount" | "account" | "cut" | "sun" | "reason" | "report-amount";

export interface Tamper {
  readonly id: TamperId;
  readonly from: string;
  readonly to: string;
}

export interface WireSample {
  readonly id: "collection" | "collection-cy" | "auddis-file" | "auddis" | "addacs" | "arudd" | "ddica";
  /** Whether the file is lines of fixed-width fields. The others are XML reports. */
  readonly isFixedWidth: boolean;
  readonly text: string;
  readonly read: Read;
  readonly tampers: ReadonlyArray<Tamper>;
}

const built = (file: Parameters<typeof buildStandard18File>[0]) => Result.getOrThrow(buildStandard18File(file));

export const SAMPLES: ReadonlyArray<WireSample> = [
  {
    id: "collection",
    isFixedWidth: true,
    text: built(SEVERN_TRENT_COLLECTION),
    read: standard18,
    tampers: [
      // Line 6: £36.12 becomes £136.12.
      { id: "amount", from: "00000003612", to: "00000013612" },
      { id: "account", from: "87142746238510", to: "87142746238511" },
      { id: "cut", from: "MS A KAUR         ", to: "MS A KAUR        " },
      { id: "sun", from: "HDR1A999001", to: "HDR1A999002" },
    ],
  },
  {
    id: "collection-cy",
    isFixedWidth: true,
    text: built(HAFREN_DYFRDWY_COLLECTION),
    read: standard18,
    tampers: [
      { id: "amount", from: "00000004420", to: "00000014420" },
      { id: "account", from: "77279899345694", to: "77279899345695" },
      { id: "sun", from: "HDR1A999002", to: "HDR1A999001" },
    ],
  },
  {
    id: "auddis-file",
    isFixedWidth: true,
    text: built(SEVERN_TRENT_INSTRUCTIONS),
    read: standard18,
    tampers: [
      { id: "amount", from: "00000000000", to: "00000010000" },
      { id: "sun", from: "HDR1A999001", to: "HDR1A999002" },
    ],
  },
  { id: "auddis", isFixedWidth: false, text: SEED_AUDDIS_REPORT, read: auddis, tampers: [{ id: "reason", from: 'reason-code="5"', to: 'reason-code="Z"' }] },
  { id: "addacs", isFixedWidth: false, text: SEED_ADDACS_REPORT, read: addacs, tampers: [{ id: "reason", from: 'reason-code="3"', to: 'reason-code="Z"' }] },
  { id: "arudd", isFixedWidth: false, text: SEED_ARUDD_REPORT, read: arudd, tampers: [{ id: "report-amount", from: 'valueOf="36.12"', to: 'valueOf="136.12"' }] },
  { id: "ddica", isFixedWidth: false, text: SEED_DDICA_REPORT, read: ddica, tampers: [{ id: "report-amount", from: "<Amount>41.08</Amount>", to: "<Amount>141.08</Amount>" }] },
];

/** Makes one edit. An edit whose text is gone would show a check holding that was never tested. */
export function tamper(text: string, { id, from, to }: Tamper): string {
  const edited = text.replace(from, to);
  if (edited === text) throw new Error(`The edit "${id}" no longer applies`);
  return edited;
}

/** 0-based numbers of the lines that differ from `original`. */
export function changedLines(original: string, text: string): ReadonlySet<number> {
  const before = linesOf(original);
  return new Set(linesOf(text).flatMap((line, index) => (line === before[index] ? [] : [index])));
}
