import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import {
  type AdvanceNotice,
  checkAdvanceNotice,
  earliestDueDate,
  fromBacsDate,
  type IsoDate,
  pence,
  toBacsDate,
} from "../src/index.ts";

const day = (text: string) => text as IsoDate;
const amountPence = pence(4875);

function check(notice: Partial<AdvanceNotice>, entryDay: string, proposedPence = amountPence) {
  const given = { receivedOn: day("2026-12-14"), dueDate: day("2026-12-31"), amountPence, ...notice };
  return Result.getOrThrow(checkAdvanceNotice(given, { entryDay: day(entryDay), amountPence: proposedPence }));
}

function rules(result: ReturnType<typeof check>) {
  return result.status === "breach" ? result.breaches.map((breach) => breach.rule) : [];
}

describe("Direct Debit Guarantee calendar", () => {
  // admits: algorithmic: ten working days must skip weekends, Christmas Day and the substitute Boxing Day
  test("counts ten working days of notice over the Christmas bank holidays", () => {
    expect(Result.getOrThrow(earliestDueDate(day("2026-12-14")))).toBe(day("2026-12-30"));
    expect(check({ dueDate: day("2026-12-30") }, "2026-12-30")).toEqual({
      status: "compliant",
      cycle: { inputDay: day("2026-12-24"), processingDay: day("2026-12-29"), entryDay: day("2026-12-30") },
    });
    expect(check({ dueDate: day("2026-12-29") }, "2026-12-29")).toEqual({
      status: "breach",
      breaches: [{ rule: "notice-too-short", givenWorkingDays: 9, requiredWorkingDays: 10 }],
    });
  });

  // admits: algorithmic: the window is the due date to three working days after, over a bank holiday and a weekend
  test("allows collection up to three working days after the due date", () => {
    expect(rules(check({}, "2026-12-30"))).toEqual(["before-due-date"]);
    expect(rules(check({}, "2027-01-06"))).toEqual([]);
    expect(rules(check({}, "2027-01-07"))).toEqual(["after-collection-window"]);
  });

  // admits: algorithmic: independent breaches must all surface, not only the first
  test("reports every breach of one proposal", () => {
    expect(rules(check({ receivedOn: day("2026-12-21") }, "2027-01-01", pence(4900)))).toEqual([
      "notice-too-short",
      "amount-differs-from-notice",
      "not-a-working-day",
    ]);
  });

  // admits: algorithmic: past the published holidays a computed answer would be a guess about proclaimed days
  test("refuses to answer beyond the published bank holidays", () => {
    const result = earliestDueDate(day("2029-12-20"));
    expect(Result.isFailure(result) && result.failure.code).toBe("date-outside-calendar");
  });

  // admits: algorithmic: day-of-year arithmetic across a leap day
  test("round-trips Bacs dates and refuses day 366 of a common year", () => {
    expect(Result.getOrThrow(toBacsDate(day("2028-12-31")))).toBe(" 28366");
    expect(Result.getOrThrow(fromBacsDate(" 28060"))).toBe(day("2028-02-29"));
    expect(Result.isFailure(fromBacsDate(" 27366"))).toBe(true);
  });
});
