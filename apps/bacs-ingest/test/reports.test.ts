import { describe, expect, test } from "bun:test";
import { FIXTURE_REPORTS } from "../src/fixture.ts";
import { type RawBacsReport, readReport, type RefusalReason } from "../src/reports.ts";

const fixture = (fileName: string): RawBacsReport => {
  const report = FIXTURE_REPORTS.find((candidate) => candidate.fileName.startsWith(fileName));
  if (report === undefined) throw new Error(`no fixture ${fileName}`);
  return report;
};
const amounts = (report: RawBacsReport) => {
  const read = readReport(report);
  return read.ok ? read.advices.map(({ fields }) => fields["amountPence"]) : read.reason;
};
const edited = (fileName: string, from: string, to: string): RawBacsReport => {
  const report = fixture(fileName);
  if (!report.xml.includes(from)) throw new Error(`fixture ${fileName} has no ${from}`);
  return { ...report, xml: report.xml.replace(from, to) };
};

describe("Bacs report reader", () => {
  // admits: boundary-io: reports state pounds, and published samples disagree on it; a wrong guess is out a hundredfold.
  test("reads pounds as whole pence, and refuses an amount that could be either", () => {
    expect(amounts(fixture("arudd-990001"))).toEqual([4875, 3620]);
    expect(amounts(fixture("ddica"))).toEqual([4200, 4250]);
    const wholeNumbers = fixture("ddica").xml.replaceAll(/(\d+)\.(\d\d)</g, "$1$2<");
    expect(amounts({ ...fixture("ddica"), xml: wholeNumbers })).toBe("totals_disagree");
  });

  // admits: boundary-io: a claim split over advices repeats its whole total on each, which is not a disagreement.
  test("accepts one part of a split indemnity claim", () => {
    const split = edited("ddica", "<NoOfAdvForClaim>1<", "<NoOfAdvForClaim>2<").xml.replace("<TotalAmount>84.50<", "<TotalAmount>120.00<");
    expect(amounts({ ...fixture("ddica"), xml: split })).toEqual([4200, 4250]);
  });

  // admits: boundary-io: a cut or altered file must be refused whole, since a lost return leaves money unaccounted for.
  test("refuses a file that is cut short, altered or not what it claims to be", () => {
    const arudd = fixture("arudd-990001");
    const refused: ReadonlyArray<[RawBacsReport, RefusalReason]> = [
      [{ ...arudd, xml: arudd.xml.slice(0, 900) }, "malformed_xml"],
      [edited("arudd-990001", 'valueOf="48.75"', 'valueOf="48.76"'), "totals_disagree"],
      [edited("arudd-990001", 'valueOf="48.75"', 'valueOf="48.7"'), "totals_disagree"],
      [edited("arudd-990001", 'numberOf="2"', 'numberOf="3"'), "totals_disagree"],
      [edited("ddica", "<Amount>42.00<", "<Amount>41.00<"), "totals_disagree"],
      [edited("ddica", "<TotalValueOfDebits>84.50<", "<TotalValueOfDebits>84.51<"), "totals_disagree"],
      [edited("ddica", "<TotalNumberOfNewAdvices>1<", "<TotalNumberOfNewAdvices>2<"), "totals_disagree"],
      [{ ...fixture("auddis"), reportType: "ADDACS" }, "wrong_report_type"],
      [{ ...fixture("addacs"), reportType: "AUDDIS" }, "wrong_report_type"],
      [edited("arudd-990001", "<BACSDocument>", '<!DOCTYPE x [<!ENTITY e "x">]><BACSDocument>'), "malformed_xml"],
      [{ ...arudd, reportType: "DDICA" }, "wrong_report_type"],
      [{ ...arudd, xml: "<BACSDocument><Data /></BACSDocument>" }, "no_advices"],
    ];
    expect(refused.map(([report]) => amounts(report))).toEqual(refused.map(([, reason]) => reason));
  });
});
