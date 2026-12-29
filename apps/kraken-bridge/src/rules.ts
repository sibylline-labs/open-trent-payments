/**
 * What the Direct Debit scheme makes of a set of returns. Both answers depend on the set alone, never
 * on the order the returns arrived in, because the queue may repeat and reorder them.
 */
import { addWorkingDays, parseIsoDate } from "@open-trent-payments/payments-core";
import { Result } from "effect";
import type { AruddReturn, BacsReturnEvent } from "../../bacs-ingest/src/contract.ts";
import type { InstructionState, Representation } from "./contract.ts";

type Unpaid = typeof AruddReturn.Type;
type Reasons<T extends BacsReturnEvent["reportType"]> = Extract<BacsReturnEvent, { reportType: T }>["reasonCode"];
type Effect = InstructionState | "reinstated" | null;

const NEW_INSTRUCTION = { status: "cancelled", nextStep: "new_instruction" } as const;
const CLOSED = { status: "cancelled", nextStep: "none" } as const;
const DISPUTED = { status: "suspended", nextStep: "contact_payer" } as const;
const NEW_DETAILS = { status: "suspended", nextStep: "update_bank_details" } as const;
const OUR_ERROR = { status: "suspended", nextStep: "check_submission" } as const;
const REFUSED = { status: "rejected", nextStep: "new_instruction" } as const;
const REFUSED_CLOSED = { status: "rejected", nextStep: "none" } as const;
const REFUSED_OUR_ERROR = { status: "rejected", nextStep: "check_submission" } as const;

/** `null`: the return says nothing about the instruction itself. */
const EFFECTS: { readonly [T in BacsReturnEvent["reportType"]]: { readonly [R in Reasons<T>]: Effect } } = {
  ARUDD: {
    "0": null,
    "1": NEW_INSTRUCTION,
    "2": CLOSED,
    "3": NEW_INSTRUCTION,
    "4": DISPUTED,
    "5": NEW_INSTRUCTION,
    "6": NEW_INSTRUCTION,
    "7": DISPUTED,
    "8": DISPUTED,
    "9": { status: "suspended", nextStep: "new_advance_notice" },
    A: OUR_ERROR,
    B: NEW_INSTRUCTION,
  },
  ADDACS: {
    "0": NEW_INSTRUCTION,
    "1": NEW_INSTRUCTION,
    "2": CLOSED,
    "3": NEW_DETAILS,
    B: NEW_INSTRUCTION,
    C: NEW_DETAILS,
    D: DISPUTED,
    E: NEW_DETAILS,
    R: "reinstated",
  },
  AUDDIS: {
    "1": REFUSED,
    "2": REFUSED_CLOSED,
    "3": REFUSED,
    "5": REFUSED,
    "6": REFUSED_OUR_ERROR,
    "7": REFUSED_OUR_ERROR,
    B: REFUSED,
    C: REFUSED,
    F: REFUSED,
    G: REFUSED,
    H: REFUSED,
    I: REFUSED_OUR_ERROR,
    K: REFUSED,
    L: REFUSED,
    M: REFUSED_OUR_ERROR,
    N: REFUSED,
    O: REFUSED_OUR_ERROR,
    P: REFUSED_OUR_ERROR,
    Q: REFUSED_OUR_ERROR,
  },
  DDICA: {
    "1": null,
    "2": null,
    "3": NEW_INSTRUCTION,
    "4": NEW_INSTRUCTION,
    "5": NEW_INSTRUCTION,
    "6": NEW_INSTRUCTION,
    "7": null,
    "8": NEW_INSTRUCTION,
  },
};

function effectOf(event: BacsReturnEvent): Effect {
  // Our own cancellation came back, so the payer's bank may still hold the instruction as live.
  if (event.reportType === "AUDDIS" && event.instructionCode === "0C") return OUR_ERROR;
  return (EFFECTS[event.reportType] as Readonly<Record<string, Effect>>)[event.reasonCode] ?? null;
}

const isLater = (a: BacsReturnEvent, b: BacsReturnEvent) =>
  a.effectiveOn === b.effectiveOn ? a.eventId > b.eventId : a.effectiveOn > b.effectiveOn;

/** Only a reinstatement on or after the same day lifts a cancellation, a refusal or a suspension. */
function instructionState(returns: ReadonlyArray<BacsReturnEvent>): InstructionState {
  let reinstatedOn = "";
  for (const event of returns) {
    if (effectOf(event) === "reinstated" && event.effectiveOn > reinstatedOn) reinstatedOn = event.effectiveOn;
  }
  let ended: BacsReturnEvent | undefined;
  let held: BacsReturnEvent | undefined;
  for (const event of returns) {
    const effect = effectOf(event);
    if (effect === null || effect === "reinstated" || event.effectiveOn <= reinstatedOn) continue;
    if (effect.status === "suspended") held = held === undefined || isLater(event, held) ? event : held;
    else ended = ended === undefined || isLater(event, ended) ? event : ended;
  }
  const deciding = ended ?? held;
  const effect = deciding === undefined ? null : effectOf(deciding);
  return effect === null || effect === "reinstated" ? { status: "active", nextStep: "none" } : effect;
}

/** Working days between telling the payer and trying again, as Bacs recommends. */
const NOTICE_WORKING_DAYS = 5;
/** The scheme sets no count, only the one-month limit. */
const MAX_REPRESENTATIONS = 2;

/** `null` when the count reaches a year whose bank holidays are not published. */
function workingDaysAfter(day: string, count: number): string | null {
  return Result.getOrNull(Result.flatMap(parseIsoDate(day), (date) => addWorkingDays(date, count)));
}

/** The same day next month, or that month's last day when it is shorter. */
function addOneMonth(from: string): string {
  const start = new Date(`${from}T00:00:00Z`);
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 2, 0)).getUTCDate();
  const day = Math.min(start.getUTCDate(), lastDay);
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, day)).toISOString().slice(0, 10);
}

/**
 * Bacs lets a debit returned "refer to payer" be presented again, for the same amount, up to one month
 * after it was first presented. Any other reason needs the payer first.
 */
function planRepresentation(unpaid: Unpaid, firstPresentedOn: string, attempt: number): Representation | null {
  if (unpaid.reasonCode !== "0" || attempt > MAX_REPRESENTATIONS) return null;
  const presentOn = workingDaysAfter(unpaid.effectiveOn, NOTICE_WORKING_DAYS);
  if (presentOn === null || presentOn > addOneMonth(firstPresentedOn)) return null;
  return { presentOn, amountPence: unpaid.amountPence, transactionCode: "18", attempt };
}

export interface UnpaidCollection {
  readonly collectedOn: string;
  readonly amountPence: Unpaid["amountPence"];
  readonly representation: Representation | null;
}

/** Follows each unpaid collection through its own re-presentations to the next one due, if any. */
function unpaidCollections(returns: ReadonlyArray<BacsReturnEvent>): ReadonlyArray<UnpaidCollection> {
  const unpaid = returns
    .filter((event): event is Unpaid => event.reportType === "ARUDD")
    .toSorted((a, b) => (isLater(a, b) ? 1 : -1));
  const again = unpaid.filter((event) => event.transactionCode === "18");
  return unpaid
    .filter((event) => event.transactionCode !== "18")
    .map((first) => {
      let representation = planRepresentation(first, first.collectedOn, 1);
      while (representation !== null) {
        const { presentOn, amountPence, attempt } = representation;
        const index = again.findIndex((event) => event.collectedOn === presentOn && event.amountPence === amountPence);
        const [returned] = index < 0 ? [] : again.splice(index, 1);
        if (returned === undefined) break;
        representation = planRepresentation(returned, first.collectedOn, attempt + 1);
      }
      return { collectedOn: first.collectedOn, amountPence: first.amountPence, representation };
    });
}

export interface Assessment {
  readonly instruction: InstructionState;
  readonly unpaid: ReadonlyArray<UnpaidCollection>;
}

/** Reads every return held for one instruction. Nothing is presented again unless the instruction is active. */
export function assessReturns(returns: ReadonlyArray<BacsReturnEvent>): Assessment {
  const instruction = instructionState(returns);
  const unpaid = unpaidCollections(returns);
  if (instruction.status !== "active") {
    return { instruction, unpaid: unpaid.map((collection) => ({ ...collection, representation: null })) };
  }
  const stuck = unpaid.some(({ representation }) => representation === null);
  return { instruction: stuck ? { status: "active", nextStep: "contact_payer" } : instruction, unpaid };
}
