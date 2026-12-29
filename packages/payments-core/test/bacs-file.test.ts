import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import {
  type BacsErrorCode,
  buildStandard18File,
  type CollectionFile,
  type InstructionFile,
  type IsoDate,
  parseStandard18File,
  pence,
} from "../src/index.ts";
import { GOLDEN_COLLECTION, GOLDEN_INSTRUCTIONS } from "./fixtures/standard18-files.ts";

const header = {
  serviceUserNumber: "999001",
  createdOn: "2027-01-28" as IsoDate,
  expiresOn: "2027-03-01" as IsoDate,
  processingDay: "2027-01-29" as IsoDate,
  originator: { sortCode: "107999", accountNumber: "88837491", name: "SEVERN TRENT WATER" },
};

const collection: CollectionFile = {
  ...header,
  kind: "collection",
  serialNumber: "STW009",
  fileNumber: 7,
  contraNarrative: "FEB 2027 INSTALMTS",
  items: [
    {
      transactionCode: "01",
      payer: { sortCode: "202959", accountNumber: "63748472", name: "MRS P OKAFOR" },
      reference: "STW-0004417201",
      amountPence: pence(4875),
    },
    {
      transactionCode: "17",
      payer: { sortCode: "871427", accountNumber: "46238510", name: "MR D HOLLINGWORTH" },
      reference: "STW-0004417202",
      amountPence: pence(3612),
    },
  ],
};

const instructions: InstructionFile = {
  ...header,
  kind: "auddis",
  serialNumber: "STW010",
  fileNumber: 8,
  items: [
    {
      transactionCode: "0N",
      payer: { sortCode: "827101", accountNumber: "28748352", name: "MR R VENKATESAN" },
      reference: "STW-0004417207",
    },
    {
      transactionCode: "0C",
      payer: { sortCode: "872427", accountNumber: "46238510", name: "MRS L FEARNLEY" },
      reference: "STW-0004417188",
    },
  ],
};

function refusal(result: Result.Result<unknown, { readonly code: BacsErrorCode }>): BacsErrorCode | "accepted" {
  return Result.isFailure(result) ? result.failure.code : "accepted";
}

describe("Bacs Standard 18 files", () => {
  // admits: boundary-io: pins every label and record offset the clearing reads, against text the builder did not produce
  test.each([
    ["collection", collection, GOLDEN_COLLECTION],
    ["AUDDIS", instructions, GOLDEN_INSTRUCTIONS],
  ] as const)("builds the golden %s file byte for byte and parses it back", (_, file, golden) => {
    expect(Result.getOrThrow(buildStandard18File(file))).toBe(golden);
    expect(Result.getOrThrow(parseStandard18File(golden))).toEqual(file);
  });

  // admits: boundary-io: a received file whose money or labels disagree must not parse; each case edits real file text
  test.each([
    ["contra amount", "00000008487FEB", "00000008486FEB", "contra-mismatch"],
    ["a debit amount", "00000003612SEV", "00000003613SEV", "contra-mismatch"],
    ["contra code", "888374910991", "888374910171", "contra-mismatch"],
    ["UTL1 credit total", "0000000008487000000200", "0000000008488000000200", "total-mismatch"],
    ["UTL1 debit count", "00000020000001", "00000030000001", "total-mismatch"],
    ["HDR1 serial number", "HDR1A999001S  1999001STW009", "HDR1A999001S  1999001STW008", "label-mismatch"],
    ["HDR2 record length", "HDR2F0200000100", "HDR2F0200000106", "unsupported-file-kind"],
    ["a weekend processing day", "UHL1 27029", "UHL1 27030", "not-a-working-day"],
    ["an instruction among collections", "4623851001710799988837491    00000003612", "4623851000N10799988837491    00000000000", "mixed-instruction-and-collection"],
    ["a truncated record", "MRS P OKAFOR      ", "MRS P OKAFOR", "line-length"],
  ] as const)("refuses a file with an altered %s", (_, from, to, code) => {
    expect(GOLDEN_COLLECTION.split(from)).toHaveLength(2);
    expect(refusal(parseStandard18File(GOLDEN_COLLECTION.replace(from, to)))).toBe(code);
  });

  // admits: algorithmic: the contra is a sum, so it can pass the record limit when no single item does
  test("refuses a collection whose contra would pass the record limit", () => {
    const [item] = collection.items;
    const large = { ...item!, amountPence: pence(1_500_000_000) };
    expect(refusal(buildStandard18File({ ...collection, items: [large, large] }))).toBe("amount-out-of-range");
  });

  // admits: algorithmic: names fold to the Bacs set, but cutting a reference would point at another instruction
  test("folds accents in names and refuses an overlong reference", () => {
    const [item] = collection.items;
    const named = { ...item!, payer: { ...item!.payer, name: "Siân Tŷ-Gwyn & Meibion" } };
    const text = Result.getOrThrow(buildStandard18File({ ...collection, items: [named] }));
    expect(text).toContain("STW-0004417201    SIAN TY-GWYN & MEI\r\n");
    const overlong = { ...item!, reference: "STW-0004417201-EXTRA" };
    expect(refusal(buildStandard18File({ ...collection, items: [overlong] }))).toBe("reference-format");
  });
});
