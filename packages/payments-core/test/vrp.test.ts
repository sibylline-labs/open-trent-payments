import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import {
  checkVrpPayment,
  checkVrpTerms,
  type IsoDate,
  pence,
  ukDate,
  type VrpPeriodicLimit,
  vrpPeriodOn,
  type VrpTerms,
} from "../src/index.ts";

const day = (text: string) => text as IsoDate;
const limit = (period: VrpPeriodicLimit["period"], alignment: VrpPeriodicLimit["alignment"], amount: number) => ({
  period,
  alignment,
  limitPence: pence(amount),
});

const terms = (change: Partial<VrpTerms> = {}): VrpTerms => ({
  type: "commercial",
  createdOn: day("2027-01-10"),
  validFrom: day("2027-01-10"),
  validTo: day("2027-12-31"),
  maxPaymentPence: pence(12_000),
  periodicLimits: [limit("month", "consent", 20_000)],
  ...change,
});
const from = (date: string) => terms({ createdOn: day(date), validFrom: day(date), validTo: day("2099-12-31") });

function window(created: string, periodic: VrpPeriodicLimit, on: string) {
  const { start, end } = vrpPeriodOn(periodic, from(created), day(on));
  return `${start}/${end}`;
}

function termsCode(change: Partial<VrpTerms>) {
  return Result.match(checkVrpTerms(terms(change)), { onSuccess: () => "ok", onFailure: ({ code }) => code });
}

function rules(consent: VrpTerms, on: string, amount: number, spent: ReadonlyArray<[string, number]> = [], state: "authorised" | "cancelled" = "authorised") {
  const check = checkVrpPayment(
    { state, terms: consent },
    { on: day(on), amountPence: pence(amount), payee: "business" },
    spent.map(([date, value]) => ({ on: day(date), amountPence: pence(value) })),
  );
  return check.status === "refused" ? check.refusals.map(({ rule }) => rule) : [];
}

describe("VRP periods", () => {
  // admits: algorithmic: the four worked examples of the UK Open Banking v4 consent page, pro-rating included
  test.each([
    ["2021-06-06", limit("month", "calendar", 30_000), "2021-06-20", ["2021-06-01", "2021-06-30", 25_000]],
    ["2021-06-06", limit("month", "calendar", 30_000), "2021-07-01", ["2021-07-01", "2021-07-31", 30_000]],
    ["2021-06-05", limit("month", "consent", 50_000), "2021-07-04", ["2021-06-05", "2021-07-04", 50_000]],
    ["2021-06-05", limit("month", "consent", 50_000), "2021-07-05", ["2021-07-05", "2021-08-04", 50_000]],
    ["2021-06-06", limit("year", "calendar", 50_000), "2021-12-31", ["2021-01-01", "2021-12-31", 28_630]],
    ["2021-06-05", limit("year", "consent", 50_000), "2022-06-05", ["2022-06-05", "2023-06-04", 50_000]],
  ] as const)("consent from %s, %o, on %s", (created, periodic, on, expected) => {
    const [start, end, amount] = expected;
    expect(vrpPeriodOn(periodic, from(created), day(on))).toEqual({ start: day(start), end: day(end), limitPence: pence(amount) });
  });

  // admits: algorithmic: the days before a consent can be used must not add to its first calendar period
  test("pro-rates from the first valid day when that is after creation", () => {
    const consent = terms({ createdOn: day("2027-04-01"), validFrom: day("2027-04-16") });
    expect(vrpPeriodOn(limit("month", "calendar", 30_000), consent, day("2027-04-20")).limitPence).toBe(pence(15_000));
  });

  // admits: algorithmic: a month that lacks the consent's day must not lose or repeat a day, and weeks start on Monday
  test("covers short months, weeks, fortnights and half-years without a gap", () => {
    expect(window("2027-01-31", limit("month", "consent", 1), "2027-02-27")).toBe("2027-01-31/2027-02-27");
    expect(window("2027-01-31", limit("month", "consent", 1), "2027-02-28")).toBe("2027-02-28/2027-03-30");
    expect(window("2027-01-31", limit("month", "consent", 1), "2027-03-31")).toBe("2027-03-31/2027-04-29");
    expect(window("2027-01-07", limit("week", "calendar", 1), "2027-01-10")).toBe("2027-01-04/2027-01-10");
    expect(window("2027-01-07", limit("fortnight", "consent", 1), "2027-01-21")).toBe("2027-01-21/2027-02-03");
    expect(window("2027-01-07", limit("half-year", "calendar", 1), "2027-07-01")).toBe("2027-07-01/2027-12-31");
    expect(window("2027-01-07", limit("day", "calendar", 1), "2027-01-10")).toBe("2027-01-10/2027-01-10");
  });
});

describe("VRP payments", () => {
  // admits: algorithmic: each cap allows its exact amount and refuses one penny more, counting only its own period
  test("holds each cap to the penny", () => {
    expect(rules(terms(), "2027-01-10", 12_000)).toEqual([]);
    expect(rules(terms(), "2027-01-10", 12_001)).toEqual(["over-payment-limit"]);
    expect(rules(terms(), "2027-02-09", 8_000, [["2027-01-10", 12_000]])).toEqual([]);
    expect(rules(terms(), "2027-02-09", 8_001, [["2027-01-10", 12_000]])).toEqual(["over-period-limit"]);
    expect(rules(terms(), "2027-02-10", 12_000, [["2027-01-10", 12_000], ["2027-02-09", 8_000]])).toEqual([]);
    const both = terms({ periodicLimits: [limit("month", "consent", 20_000), limit("year", "consent", 30_000)] });
    expect(rules(both, "2027-03-10", 10_001, [["2027-01-10", 20_000]])).toEqual(["over-period-limit"]);
  });

  // admits: algorithmic: both end days are inside the consent, and every refusal is reported at once
  test("refuses outside its dates, without approval, or for the wrong payee", () => {
    const later = terms({ validFrom: day("2027-02-01"), validTo: day("2027-02-28") });
    expect(rules(later, "2027-01-31", 100)).toEqual(["not-yet-valid"]);
    expect(rules(later, "2027-02-01", 100)).toEqual([]);
    expect(rules(later, "2027-02-28", 100)).toEqual([]);
    expect(rules(later, "2027-03-01", 100)).toEqual(["expired"]);
    expect(rules(terms({ type: "sweeping" }), "2028-01-01", 0, [], "cancelled")).toEqual([
      "not-authorised",
      "expired",
      "payee-not-covered",
      "nothing-to-pay",
    ]);
  });

  // admits: algorithmic: terms that set no real limit, or that no bank accepts, must be refused before a consent exists
  test("refuses terms with no limit, reversed dates or a calendar fortnight", () => {
    expect(termsCode({})).toBe("ok");
    expect(termsCode({ periodicLimits: [] })).toBe("missing-field");
    expect(termsCode({ maxPaymentPence: pence(0) })).toBe("amount-out-of-range");
    expect(termsCode({ periodicLimits: [limit("month", "consent", 10_000_000_001)] })).toBe("amount-out-of-range");
    expect(termsCode({ periodicLimits: [limit("fortnight", "calendar", 100)] })).toBe("field-format");
    expect(termsCode({ validTo: day("2027-01-09") })).toBe("date-order");
    expect(termsCode({ validFrom: day("2027-01-09") })).toBe("date-order");
  });

  // admits: algorithmic: a payment late on a summer evening in UTC falls on the next UK day, which can be the next period
  test("dates a payment by the UK clock", () => {
    expect(ukDate(Date.parse("2027-06-30T23:30:00Z"))).toBe(day("2027-07-01"));
    expect(ukDate(Date.parse("2027-01-31T23:30:00Z"))).toBe(day("2027-01-31"));
  });
});
