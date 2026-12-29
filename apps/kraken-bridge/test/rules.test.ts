import { describe, expect, test } from "bun:test";
import type { BacsReturnEvent } from "../../bacs-ingest/src/contract.ts";
import { assessReturns } from "../src/rules.ts";

let serial = 0;
function returned(reportType: string, reasonCode: string, effectiveOn: string, rest: object = {}): BacsReturnEvent {
  serial += 1;
  return {
    type: "bacs.return",
    version: 1,
    eventId: serial.toString(16).padStart(64, "0"),
    source: "fixture",
    sun: "990001",
    reference: "STW-0001234567",
    reportType,
    reasonCode,
    effectiveOn,
    ...rest,
  } as unknown as BacsReturnEvent;
}
const unpaid = (reasonCode: string, collectedOn: string, effectiveOn: string, transactionCode = "17") =>
  returned("ARUDD", reasonCode, effectiveOn, { collectedOn, transactionCode, amountPence: 4875 });
const next = (...returns: ReadonlyArray<BacsReturnEvent>) => assessReturns(returns).unpaid[0]?.representation ?? null;

describe("re-presentation", () => {
  // admits: algorithmic: five working days must skip weekends and both Easter bank holidays.
  test("tries the same amount again after five working days' notice", () => {
    expect(next(unpaid("0", "2027-01-05", "2027-01-07"))).toEqual({
      presentOn: "2027-01-14",
      amountPence: 4875 as never,
      transactionCode: "18",
      attempt: 1,
    });
    expect(next(unpaid("0", "2027-03-22", "2027-03-24"))?.presentOn).toBe("2027-04-02");
  });

  // admits: algorithmic: the one-month limit runs from the first presentation, not from the latest return.
  test("stops after two tries, or one month from the first presentation", () => {
    const first = unpaid("0", "2027-01-05", "2027-01-07");
    const second = unpaid("0", "2027-01-14", "2027-01-18", "18");
    expect(next(second, first)).toMatchObject({ presentOn: "2027-01-25", attempt: 2 });
    expect(next(first, second, unpaid("0", "2027-01-25", "2027-01-27", "18"))).toBeNull();
    expect(next(first, unpaid("0", "2027-01-14", "2027-02-01", "18"))).toBeNull();
    // 31 January plus a month is 28 February: the 26th is inside the limit, 1 March is not.
    expect(next(unpaid("0", "2027-01-31", "2027-02-19"))?.presentOn).toBe("2027-02-26");
    expect(next(unpaid("0", "2027-01-31", "2027-02-22"))).toBeNull();
    expect(assessReturns([unpaid("0", "2027-01-05", "2027-02-01")]).instruction).toEqual({ status: "active", nextStep: "contact_payer" });
  });

  // admits: algorithmic: a debit must never be tried again once the payer's bank has ended the instruction.
  test("never tries again for another reason or on a cancelled instruction", () => {
    for (const reason of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "A", "B"]) {
      expect(next(unpaid(reason, "2027-01-05", "2027-01-07"))).toBeNull();
    }
    expect(next(unpaid("0", "2027-01-05", "2027-01-07"), returned("ADDACS", "1", "2027-01-08"))).toBeNull();
  });
});

function* orders<T>(items: ReadonlyArray<T>): Generator<ReadonlyArray<T>> {
  if (items.length < 2) yield items;
  else for (const [i, item] of items.entries()) for (const rest of orders(items.toSpliced(i, 1))) yield [item, ...rest];
}

describe("instruction state", () => {
  // admits: algorithmic: the queue reorders messages, so every order of the same returns must give one answer.
  test("does not depend on the order returns arrive in", () => {
    const history = [
      unpaid("0", "2027-01-05", "2027-01-07"),
      unpaid("0", "2027-01-14", "2027-01-18", "18"),
      returned("ADDACS", "D", "2027-01-15"),
      returned("ADDACS", "1", "2027-01-16"),
      returned("ADDACS", "R", "2027-01-16"),
    ];
    const answers = new Set([...orders(history)].map((order) => JSON.stringify(assessReturns(order))));
    expect(answers.size).toBe(1);
    expect(assessReturns(history).instruction.status).toBe("active");
    const refusedCancellation = returned("AUDDIS", "6", "2027-01-20", { instructionCode: "0C" });
    expect(assessReturns([refusedCancellation]).instruction).toEqual({ status: "suspended", nextStep: "check_submission" });
    const cancelledAgain = [...history, returned("ADDACS", "1", "2027-01-20")];
    expect(assessReturns(cancelledAgain).instruction).toEqual({ status: "cancelled", nextStep: "new_instruction" });
  });
});
