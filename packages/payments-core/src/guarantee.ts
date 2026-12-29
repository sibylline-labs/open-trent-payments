import { Result } from "effect";
import { addWorkingDays, type BacsCycle, bacsCycleForEntryDay, type IsoDate, isBacsWorkingDay, workingDaysBetween } from "./calendar.ts";
import { type BacsError, bacsError } from "./errors.ts";
import type { Pence } from "./money.ts";

/** Scheme default. A shorter period needs the payer's and the sponsoring bank's agreement. */
export const DEFAULT_NOTICE_WORKING_DAYS = 10;
/** A collection may run on the notified date or up to this many working days after it. */
export const COLLECTION_WINDOW_WORKING_DAYS = 3;

export interface AdvanceNotice {
  /** The day the payer has the notice. For a posted notice, add postal time before passing it. */
  readonly receivedOn: IsoDate;
  readonly dueDate: IsoDate;
  readonly amountPence: Pence;
  /** Agreed notice period, when it differs from the scheme default. */
  readonly agreedWorkingDays?: number;
}

export interface ProposedCollection {
  /** The day the payer would be debited. */
  readonly entryDay: IsoDate;
  readonly amountPence: Pence;
}

export type GuaranteeBreach =
  | { readonly rule: "notice-too-short"; readonly givenWorkingDays: number; readonly requiredWorkingDays: number }
  | { readonly rule: "amount-differs-from-notice"; readonly notifiedPence: Pence; readonly proposedPence: Pence }
  | { readonly rule: "before-due-date"; readonly dueDate: IsoDate }
  | { readonly rule: "after-collection-window"; readonly lastEntryDay: IsoDate }
  | { readonly rule: "not-a-working-day" };

export type GuaranteeCheck =
  | { readonly status: "compliant"; readonly cycle: BacsCycle }
  | { readonly status: "breach"; readonly breaches: readonly [GuaranteeBreach, ...GuaranteeBreach[]] };

/** The first date a collection can fall due on, given when the payer has the notice. */
export function earliestDueDate(
  receivedOn: IsoDate,
  noticeWorkingDays: number = DEFAULT_NOTICE_WORKING_DAYS,
): Result.Result<IsoDate, BacsError> {
  return Result.flatMap(checkedNoticePeriod(noticeWorkingDays), (days) => addWorkingDays(receivedOn, days));
}

/**
 * Tests a proposed collection against the notice the payer was given. All
 * breaches are reported together. A `Failure` means the question could not be
 * answered (a date outside the published calendar), never that it was compliant.
 */
export function checkAdvanceNotice(
  notice: AdvanceNotice,
  proposed: ProposedCollection,
): Result.Result<GuaranteeCheck, BacsError> {
  return Result.gen(function* () {
    const breaches: GuaranteeBreach[] = [];

    const requiredWorkingDays = yield* checkedNoticePeriod(notice.agreedWorkingDays ?? DEFAULT_NOTICE_WORKING_DAYS);
    const givenWorkingDays = yield* workingDaysBetween(notice.receivedOn, notice.dueDate);
    if (givenWorkingDays < requiredWorkingDays || notice.receivedOn > notice.dueDate) {
      breaches.push({ rule: "notice-too-short", givenWorkingDays, requiredWorkingDays });
    }
    if (proposed.amountPence !== notice.amountPence) {
      breaches.push({
        rule: "amount-differs-from-notice",
        notifiedPence: notice.amountPence,
        proposedPence: proposed.amountPence,
      });
    }
    if (proposed.entryDay < notice.dueDate) {
      breaches.push({ rule: "before-due-date", dueDate: notice.dueDate });
    }
    const lastEntryDay = yield* addWorkingDays(notice.dueDate, COLLECTION_WINDOW_WORKING_DAYS);
    if (proposed.entryDay > lastEntryDay) {
      breaches.push({ rule: "after-collection-window", lastEntryDay });
    }
    if (!(yield* isBacsWorkingDay(proposed.entryDay))) {
      breaches.push({ rule: "not-a-working-day" });
    }

    const [first, ...rest] = breaches;
    if (first) return { status: "breach", breaches: [first, ...rest] } as const;
    return { status: "compliant", cycle: yield* bacsCycleForEntryDay(proposed.entryDay) } as const;
  });
}

function checkedNoticePeriod(days: number): Result.Result<number, BacsError> {
  return Number.isSafeInteger(days) && days >= 0
    ? Result.succeed(days)
    : Result.fail(bacsError("field-format", "Notice period must be a whole number of working days"));
}
