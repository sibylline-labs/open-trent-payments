import { Result } from "effect";
import { ENGLAND_WALES_BANK_HOLIDAYS } from "./bank-holidays.ts";
import { type BacsError, bacsError } from "./errors.ts";

/** A real calendar date written `YYYY-MM-DD`. */
export type IsoDate = string & { readonly __brand: "IsoDate" };

const DAY_MS = 86_400_000;

function toEpochDay(date: IsoDate): number {
  return Date.parse(`${date}T00:00:00Z`) / DAY_MS;
}

function fromEpochDay(day: number): IsoDate {
  return new Date(day * DAY_MS).toISOString().slice(0, 10) as IsoDate;
}

export function parseIsoDate(text: string): Result.Result<IsoDate, BacsError> {
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const time = Date.parse(`${text}T00:00:00Z`);
    if (!Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === text) {
      return Result.succeed(text as IsoDate);
    }
  }
  return Result.fail(bacsError("date-format", "Expected a real date as YYYY-MM-DD"));
}

/** Encodes a date as the Bacs `bYYDDD` form: a space, two year digits, day of year. */
export function toBacsDate(date: IsoDate): Result.Result<string, BacsError> {
  const year = date.slice(0, 4);
  if (!year.startsWith("20")) {
    return Result.fail(bacsError("date-format", "Bacs dates carry two year digits and are read as 20YY"));
  }
  const dayOfYear = toEpochDay(date) - toEpochDay(`${year}-01-01` as IsoDate) + 1;
  return Result.succeed(` ${year.slice(2)}${String(dayOfYear).padStart(3, "0")}`);
}

export function fromBacsDate(text: string): Result.Result<IsoDate, BacsError> {
  const match = /^ (\d{2})(\d{3})$/.exec(text);
  if (match) {
    const year = `20${match[1]}`;
    const dayOfYear = Number(match[2]);
    const date = fromEpochDay(toEpochDay(`${year}-01-01` as IsoDate) + dayOfYear - 1);
    if (dayOfYear >= 1 && date.startsWith(year)) return Result.succeed(date);
  }
  return Result.fail(bacsError("date-format", "Expected a Bacs date as a space then YYDDD"));
}

/** Monday to Friday, less England and Wales bank holidays. */
export function isBacsWorkingDay(date: IsoDate): Result.Result<boolean, BacsError> {
  const holidays = ENGLAND_WALES_BANK_HOLIDAYS[Number(date.slice(0, 4))];
  if (!holidays) {
    return Result.fail(bacsError("date-outside-calendar", "No published bank holidays for that year"));
  }
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return Result.succeed(weekday !== 0 && weekday !== 6 && !holidays.includes(date.slice(5)));
}

/**
 * The working day `count` working days after `date` (before it when negative).
 * `date` itself is never counted, and may be a weekend or holiday. Zero returns `date`.
 */
export function addWorkingDays(date: IsoDate, count: number): Result.Result<IsoDate, BacsError> {
  if (!Number.isSafeInteger(count)) {
    return Result.fail(bacsError("field-format", "Expected a whole number of working days"));
  }
  return Result.gen(function* () {
    const step = count < 0 ? -1 : 1;
    let day = toEpochDay(date);
    let remaining = Math.abs(count);
    while (remaining > 0) {
      day += step;
      if (yield* isBacsWorkingDay(fromEpochDay(day))) remaining -= 1;
    }
    return fromEpochDay(day);
  });
}

/** Working days after `from`, up to and including `to`; negative when `to` is earlier. */
export function workingDaysBetween(from: IsoDate, to: IsoDate): Result.Result<number, BacsError> {
  return Result.gen(function* () {
    const forwards = from <= to;
    const last = toEpochDay(forwards ? to : from);
    let count = 0;
    for (let day = toEpochDay(forwards ? from : to) + 1; day <= last; day++) {
      if (yield* isBacsWorkingDay(fromEpochDay(day))) count += 1;
    }
    return forwards ? count : 0 - count;
  });
}

/** The three consecutive working days of one Bacs clearing cycle. */
export interface BacsCycle {
  /** Day 1: the latest day the file can be submitted. */
  readonly inputDay: IsoDate;
  /** Day 2: the processing day the file's UHL1 label carries. */
  readonly processingDay: IsoDate;
  /** Day 3: the payer is debited and the service user credited. */
  readonly entryDay: IsoDate;
}

export function bacsCycleForEntryDay(entryDay: IsoDate): Result.Result<BacsCycle, BacsError> {
  return Result.gen(function* () {
    if (!(yield* isBacsWorkingDay(entryDay))) {
      return yield* Result.fail(bacsError("not-a-working-day", "Payers are only debited on a Bacs working day"));
    }
    return {
      inputDay: yield* addWorkingDays(entryDay, -2),
      processingDay: yield* addWorkingDays(entryDay, -1),
      entryDay,
    };
  });
}
