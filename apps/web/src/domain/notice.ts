import { Result } from "effect";
import {
  addWorkingDays,
  type BacsErrorCode,
  checkAdvanceNotice,
  earliestDueDate,
  type GuaranteeCheck,
  type IsoDate,
  isBacsWorkingDay,
  parseIsoDate,
  parsePounds,
} from "@open-trent-payments/payments-core";

export interface NoticeInput {
  readonly receivedOn: string;
  /** Blank means the first day the Guarantee allows. */
  readonly debitOn: string;
  readonly notifiedPounds: string;
  readonly debitPounds: string;
}

export interface CalendarDay {
  readonly date: IsoDate;
  readonly isWorkingDay: boolean;
  /** Working days since the notice, or null outside the count. */
  readonly count: number | null;
}

export interface NoticeAnswer {
  readonly receivedOn: IsoDate;
  readonly earliest: IsoDate;
  readonly debitOn: IsoDate;
  readonly check: GuaranteeCheck;
  /** Whole weeks, Monday first. Empty when the dates are too far apart to draw. */
  readonly calendar: ReadonlyArray<CalendarDay>;
}

const DAY_MS = 86_400_000;
const MAX_WEEKS = 6;
const dayNumber = (date: IsoDate) => Date.parse(date) / DAY_MS;
const dateOf = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10) as IsoDate;
/** 1970-01-05 was a Monday. */
const mondayOf = (day: number) => day - ((((day - 4) % 7) + 7) % 7);

/** The due date the notice names is the day of the debit asked about, unless that is too early to name. */
export function answerNotice(input: NoticeInput): Result.Result<NoticeAnswer, BacsErrorCode> {
  const answer = Result.gen(function* () {
    const receivedOn = yield* parseIsoDate(input.receivedOn);
    const earliest = yield* earliestDueDate(receivedOn);
    const debitOn = input.debitOn === "" ? earliest : yield* parseIsoDate(input.debitOn);
    const amountPence = yield* parsePounds(input.notifiedPounds.trim());
    const check = yield* checkAdvanceNotice(
      { receivedOn, dueDate: debitOn, amountPence },
      { entryDay: debitOn, amountPence: yield* parsePounds(input.debitPounds.trim()) },
    );
    return { receivedOn, earliest, debitOn, check, calendar: yield* calendarOf(receivedOn, debitOn > earliest ? debitOn : earliest) };
  });
  return Result.mapError(answer, ({ code }) => code);
}

function calendarOf(receivedOn: IsoDate, last: IsoDate) {
  return Result.gen(function* () {
    const start = mondayOf(dayNumber(receivedOn));
    const end = mondayOf(dayNumber(last)) + 6;
    const days: CalendarDay[] = [];
    if (end - start >= MAX_WEEKS * 7) return days;
    let count = 0;
    for (let day = start; day <= end; day++) {
      const date = dateOf(day);
      const isWorkingDay = yield* isBacsWorkingDay(date);
      const isCounted = date > receivedOn && date <= last && isWorkingDay;
      if (isCounted) count += 1;
      days.push({ date, isWorkingDay, count: isCounted ? count : null });
    }
    return days;
  });
}

/** A first notice day for the page to open with: the next Bacs working day after `today`. */
export const suggestedNoticeDay = (today: IsoDate): string => Result.getOrElse(addWorkingDays(today, 1), () => today);
