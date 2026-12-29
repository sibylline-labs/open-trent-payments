import { Result } from "effect";
import { type IsoDate, parseIsoDate } from "./calendar.ts";
import { type BacsError, bacsError } from "./errors.ts";
import { addPence, type Pence, pence } from "./money.ts";
import type { VrpConsentState } from "./open-banking.ts";

export type VrpPeriod = "day" | "week" | "fortnight" | "month" | "half-year" | "year";

export interface VrpPeriodicLimit {
  readonly period: VrpPeriod;
  /** Whether periods run from the day the consent was created or follow the calendar. */
  readonly alignment: "consent" | "calendar";
  readonly limitPence: Pence;
}

/** The control parameters of a UK Open Banking VRP consent. The standard compares dates only, never times. */
export interface VrpTerms {
  /** `sweeping` moves money between the payer's own accounts. Paying a business needs `commercial`. */
  readonly type: "commercial" | "sweeping";
  readonly createdOn: IsoDate;
  readonly validFrom: IsoDate;
  /** The last day a payment can be made. */
  readonly validTo: IsoDate;
  readonly maxPaymentPence: Pence;
  readonly periodicLimits: ReadonlyArray<VrpPeriodicLimit>;
}

/** £100 million. It keeps the pro-rating product well inside the safe integers. */
export const MAX_VRP_LIMIT_PENCE = pence(10_000_000_000);

const isLimit = (amount: Pence) => amount > 0 && amount <= MAX_VRP_LIMIT_PENCE;

/** Refuses terms a bank would refuse, or that would set no real limit. */
export function checkVrpTerms(terms: VrpTerms): Result.Result<VrpTerms, BacsError> {
  if (terms.validFrom < terms.createdOn || terms.validTo < terms.validFrom) {
    return Result.fail(bacsError("date-order", "A consent runs from the day it is created or later, to a later or equal day"));
  }
  if (terms.periodicLimits.length === 0) {
    return Result.fail(bacsError("missing-field", "A consent needs at least one periodic limit"));
  }
  if (![terms.maxPaymentPence, ...terms.periodicLimits.map((limit) => limit.limitPence)].every(isLimit)) {
    return Result.fail(bacsError("amount-out-of-range", "Every limit must be above zero and at most £100 million"));
  }
  if (terms.periodicLimits.some((limit) => limit.period === "fortnight" && limit.alignment === "calendar")) {
    return Result.fail(bacsError("field-format", "Fortnights have no calendar start, so they must follow the consent"));
  }
  return Result.succeed(terms);
}

const DAY_MS = 86_400_000;
const toDay = (date: IsoDate) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
const fromDay = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10) as IsoDate;

const MONTHS = { month: 1, "half-year": 6, year: 12 } as const;
const DAYS = { day: 1, week: 7, fortnight: 14 } as const;
/** A Monday, and the first of a January: calendar periods are counted from these. */
const CALENDAR_WEEK_ORIGIN = "1970-01-05" as IsoDate;
const CALENDAR_MONTH_ORIGIN = "1970-01-01" as IsoDate;

/** The same day of the month `count` months on, or that month's last day when it is shorter. */
function monthsAfter(origin: IsoDate, count: number): number {
  const [year, month, day] = origin.split("-").map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(year, month + count, 0)).getUTCDate();
  return Date.UTC(year, month - 1 + count, Math.min(day, lastDay)) / DAY_MS;
}

const monthNumber = (date: IsoDate) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

export interface VrpPeriodWindow {
  readonly start: IsoDate;
  readonly end: IsoDate;
  readonly limitPence: Pence;
}

/**
 * The period of `limit` that holds `on`, and what can be spent in it. The standard pro-rates the first
 * period of a calendar limit to the days that remain. Part pence are dropped, so rounding never lets
 * more through than the bank does.
 */
export function vrpPeriodOn(limit: VrpPeriodicLimit, terms: VrpTerms, on: IsoDate): VrpPeriodWindow {
  const calendar = limit.alignment === "calendar";
  let start: number;
  let next: number;
  if (limit.period in DAYS) {
    const length = DAYS[limit.period as keyof typeof DAYS];
    const origin = toDay(calendar ? CALENDAR_WEEK_ORIGIN : terms.createdOn);
    start = origin + Math.floor((toDay(on) - origin) / length) * length;
    next = start + length;
  } else {
    const length = MONTHS[limit.period as keyof typeof MONTHS];
    const origin = calendar ? CALENDAR_MONTH_ORIGIN : terms.createdOn;
    let index = Math.floor((monthNumber(on) - monthNumber(origin)) / length);
    if (monthsAfter(origin, index * length) > toDay(on)) index -= 1;
    start = monthsAfter(origin, index * length);
    next = monthsAfter(origin, (index + 1) * length);
  }
  const firstDay = toDay(terms.validFrom);
  const partial = calendar && start < firstDay && firstDay < next;
  const share = limit.limitPence * (next - firstDay);
  return {
    start: fromDay(start),
    end: fromDay(next - 1),
    limitPence: partial ? pence((share - (share % (next - start))) / (next - start)) : limit.limitPence,
  };
}

export interface VrpPayment {
  readonly on: IsoDate;
  readonly amountPence: Pence;
}

export type VrpRefusal =
  | { readonly rule: "not-authorised"; readonly state: VrpConsentState }
  | { readonly rule: "not-yet-valid"; readonly validFrom: IsoDate }
  | { readonly rule: "expired"; readonly validTo: IsoDate }
  | { readonly rule: "payee-not-covered" }
  | { readonly rule: "nothing-to-pay" }
  | { readonly rule: "over-payment-limit"; readonly limitPence: Pence }
  | ({ readonly rule: "over-period-limit"; readonly period: VrpPeriod; readonly spentPence: Pence } & VrpPeriodWindow);

export type VrpCheck =
  | { readonly status: "allowed" }
  | { readonly status: "refused"; readonly refusals: readonly [VrpRefusal, ...VrpRefusal[]] };

/**
 * Tests a proposed payment against the consent it would use, and reports every refusal together.
 * `spent` holds each earlier payment under this consent that a bank has not rejected, those still
 * waiting for an answer included.
 */
export function checkVrpPayment(
  consent: { readonly state: VrpConsentState; readonly terms: VrpTerms },
  payment: VrpPayment & { readonly payee: "own-account" | "business" },
  spent: ReadonlyArray<VrpPayment>,
): VrpCheck {
  const { state, terms } = consent;
  const refusals: VrpRefusal[] = [];

  if (state !== "authorised") refusals.push({ rule: "not-authorised", state });
  if (payment.on < terms.validFrom) refusals.push({ rule: "not-yet-valid", validFrom: terms.validFrom });
  if (payment.on > terms.validTo) refusals.push({ rule: "expired", validTo: terms.validTo });
  if ((terms.type === "sweeping") !== (payment.payee === "own-account")) refusals.push({ rule: "payee-not-covered" });
  if (payment.amountPence === 0) refusals.push({ rule: "nothing-to-pay" });
  if (payment.amountPence > terms.maxPaymentPence) {
    refusals.push({ rule: "over-payment-limit", limitPence: terms.maxPaymentPence });
  }
  for (const limit of terms.periodicLimits) {
    const window = vrpPeriodOn(limit, terms, payment.on);
    const spentPence = spent
      .filter(({ on }) => on >= window.start && on <= window.end)
      .reduce((total, { amountPence }) => addPence(total, amountPence), pence(0));
    if (addPence(spentPence, payment.amountPence) > window.limitPence) {
      refusals.push({ rule: "over-period-limit", period: limit.period, spentPence, ...window });
    }
  }

  const [first, ...rest] = refusals;
  return first ? { status: "refused", refusals: [first, ...rest] } : { status: "allowed" };
}

const UK_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });

/** The date in the UK at a moment, which is the date a UK bank counts a payment on. */
export const ukDate = (epochMs: number): IsoDate => Result.getOrThrow(parseIsoDate(UK_DAY.format(epochMs)));
