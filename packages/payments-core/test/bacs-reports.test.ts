import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import {
  type BacsError,
  buildStandard18File,
  checkAdvanceNotice,
  type IsoDate,
  parseAddacsReport,
  parseAruddReport,
  parseAuddisReport,
  parseDdicaReport,
  parseStandard18File,
  pence,
} from "../src/index.ts";
import {
  HAFREN_DYFRDWY_COLLECTION,
  HAFREN_DYFRDWY_CUSTOMERS,
  SEED_ADDACS_REPORT,
  SEED_ARUDD_REPORT,
  SEED_AUDDIS_REPORT,
  SEED_DDICA_REPORT,
  SEED_ENTRY_DAY,
  SEVERN_TRENT_COLLECTION,
  SEVERN_TRENT_CUSTOMERS,
  SEVERN_TRENT_INSTRUCTIONS,
} from "../src/seed.ts";

const HUGE_COLLECTION =
  "<DDCollection><DateOfDirectDebit>2027-02-01</DateOfDirectDebit><Amount>99999999999.99</Amount></DDCollection>";

type Parser = (xml: string) => Result.Result<unknown, BacsError>;

describe("Bacs return reports", () => {
  // admits: integration: files built from the seed, their returns and the notices must agree on references and pence
  test("reconciles a month of seed collections against its returns", () => {
    const files = [SEVERN_TRENT_COLLECTION, HAFREN_DYFRDWY_COLLECTION, SEVERN_TRENT_INSTRUCTIONS].map((file) =>
      Result.getOrThrow(parseStandard18File(Result.getOrThrow(buildStandard18File(file)))),
    );
    expect(files).toEqual([SEVERN_TRENT_COLLECTION, HAFREN_DYFRDWY_COLLECTION, SEVERN_TRENT_INSTRUCTIONS]);

    for (const { notice, instalmentPence } of [...SEVERN_TRENT_CUSTOMERS, ...HAFREN_DYFRDWY_CUSTOMERS]) {
      const check = checkAdvanceNotice(notice, { entryDay: SEED_ENTRY_DAY, amountPence: instalmentPence });
      expect(Result.getOrThrow(check).status).toBe("compliant");
    }

    const collected = new Map(SEVERN_TRENT_COLLECTION.items.map((item) => [item.reference, item]));
    const arudd = Result.getOrThrow(parseAruddReport(SEED_ARUDD_REPORT));
    expect(arudd.adviceNumber).toBe(/adviceNumber="([^"]*)"/.exec(SEED_ARUDD_REPORT)![1]);
    for (const unpaid of arudd.returns) {
      expect(collected.get(unpaid.reference)).toMatchObject({ amountPence: unpaid.amountPence, payer: unpaid.payer });
    }
    expect(arudd.returns.map((unpaid) => unpaid.reasonCode)).toEqual(["0", "1"]);

    const ddica = Result.getOrThrow(parseDdicaReport(SEED_DDICA_REPORT));
    const [claim] = ddica.claims;
    expect(claim).toMatchObject({ reasonCode: "2", collections: [{ collectedOn: SEED_ENTRY_DAY }] });
    expect(collected.get(claim!.reference)?.amountPence).toBe(claim!.amountPence);
    expect([arudd.totalPence, ddica.totalPence]).toEqual([pence(6611), pence(4108)]);

    const [returned] = Result.getOrThrow(parseAuddisReport(SEED_AUDDIS_REPORT));
    expect(returned).toMatchObject({ reasonCode: "5", returnedCode: "0N" });
    expect(SEVERN_TRENT_INSTRUCTIONS.items.map((item) => item.reference)).toContain(returned!.reference);
    expect(Result.getOrThrow(parseAddacsReport(SEED_ADDACS_REPORT)).map((advice) => advice.reasonCode)).toEqual(["1", "3"]);
  });

  // admits: boundary-io: Bacs does not publish the new-account attribute names, so an unknown one must reach the caller
  test("hands back ADDACS attributes it does not interpret", () => {
    const xml = SEED_ADDACS_REPORT.replace('reason-code="3"', `reason-code="3" new-detail='A &amp; B'`);
    expect(Result.getOrThrow(parseAddacsReport(xml))[1]).toMatchObject({
      effectiveDate: "2027-02-03" as IsoDate,
      otherAttributes: { "record-type": "A", aosn: "00000035", "new-detail": "A & B" },
    });
  });

  // admits: boundary-io: external XML that is altered, ambiguous or another report must be refused, not half read
  test.each<[string, Parser, string, string, string, string]>([
    ["whole-number DDICA amounts", parseDdicaReport, SEED_DDICA_REPORT, "<TotalAmount>41.08", "<TotalAmount>4108", "amount-format"],
    ["a DDICA total off by a penny", parseDdicaReport, SEED_DDICA_REPORT, "<TotalValueOfDebits>41.08", "<TotalValueOfDebits>41.09", "total-mismatch"],
    ["an ARUDD total off by a penny", parseAruddReport, SEED_ARUDD_REPORT, 'valueOf="66.11"', 'valueOf="66.12"', "total-mismatch"],
    ["a return code its description contradicts", parseAruddReport, SEED_ARUDD_REPORT, 'returnCode="1032"', 'returnCode="0032"', "reason-description-mismatch"],
    ["a reason code only AUDDIS defines", parseAddacsReport, SEED_ADDACS_REPORT, 'reason-code="3"', 'reason-code="L"', "unknown-reason-code"],
    ["an AUDDIS return read as ADDACS", parseAddacsReport, SEED_AUDDIS_REPORT, "", "", "wrong-report"],
    ["an ARUDD report read as DDICA", parseDdicaReport, SEED_ARUDD_REPORT, "", "", "report-empty"],
    ["an AUDDIS return with an unknown record type", parseAuddisReport, SEED_AUDDIS_REPORT, 'record-type="N"', 'record-type="constructor"', "wrong-report"],
    ["an entity named after an object method", parseAddacsReport, SEED_ADDACS_REPORT, "MR T BREWSTER", "&toString;", "xml-malformed"],
    ["an ARUDD account without totals", parseAruddReport, SEED_ARUDD_REPORT, '<Totals numberOf="2" valueOf="66.11" currency="GBP"/>', "", "missing-field"],
    ["amounts past the safe integer range", parseDdicaReport, SEED_DDICA_REPORT, "<DDCollections>", `<DDCollections>${HUGE_COLLECTION.repeat(901)}`, "amount-out-of-range"],
    ["a document type", parseAuddisReport, SEED_AUDDIS_REPORT, "<BACSDocument>", '<!DOCTYPE x [<!ENTITY e "1">]><BACSDocument>', "xml-malformed"],
    ["a cut-off document", parseAuddisReport, SEED_AUDDIS_REPORT, "</BACSDocument>", "", "xml-malformed"],
  ])("refuses %s", (_, parse, xml, from, to, code) => {
    expect(xml).toContain(from);
    const result = parse(xml.replace(from, to));
    expect(Result.isFailure(result) ? result.failure.code : "accepted").toBe(code);
  });
});
