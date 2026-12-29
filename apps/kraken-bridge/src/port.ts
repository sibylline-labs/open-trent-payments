import * as Effect from "effect/Effect";
import { HeraError } from "@sibylline-labs/hera";
import { type Pence, pence } from "@open-trent-payments/payments-core";
import type { ReturnSource, ServiceUserNumber } from "../../bacs-ingest/src/contract.ts";
import type { InstructionState } from "./contract.ts";
import type { UnpaidCollection } from "./rules.ts";

/** A customer's instalment plan as Kraken holds it. */
export interface InstalmentPlan {
  readonly accountId: string;
  readonly sun: ServiceUserNumber;
  readonly reference: string;
  readonly instalments: ReadonlyArray<{
    readonly dueOn: string;
    readonly amountPence: Pence;
    readonly collected: boolean;
  }>;
}

/**
 * What Bacs' returns say about one instruction, whole each time, so a later update replaces an earlier
 * one. Bacs never reports a dispute settled or new bank details saved: Kraken knows that itself.
 */
export interface InstructionUpdate {
  readonly sun: ServiceUserNumber;
  readonly reference: string;
  readonly instruction: InstructionState;
  readonly unpaid: ReadonlyArray<UnpaidCollection>;
}

/** Everything this Worker asks of Kraken. */
export interface KrakenPort {
  readonly source: ReturnSource;
  /** Fails with `not_found` for an account Kraken does not have. */
  readonly readPlan: (accountId: string) => Effect.Effect<InstalmentPlan, HeraError>;
  /** May repeat. `version` only grows for an instruction: ignore one that is not greater. */
  readonly syncInstruction: (update: InstructionUpdate, version: number) => Effect.Effect<void, HeraError>;
}

function plan(accountId: string, sun: ServiceUserNumber, reference: string, collected: ReadonlyArray<[string, number]>, next: number): InstalmentPlan {
  const upcoming = ["2027-02-05", "2027-03-05", "2027-04-05"];
  return {
    accountId,
    sun,
    reference,
    instalments: [
      ...collected.map(([dueOn, amount]) => ({ dueOn, amountPence: pence(amount), collected: true })),
      ...upcoming.map((dueOn) => ({ dueOn, amountPence: pence(next), collected: false })),
    ],
  };
}

/** Invented accounts. Their references match the offline Bacs reports of `bacs-ingest`. */
const PLANS: ReadonlyMap<string, InstalmentPlan> = new Map(
  [
    plan("A-1A2B3C4D", "990001", "STW-0001234567", [["2026-12-07", 4875], ["2027-01-05", 4875]], 4875),
    plan("A-2B3C4D5E", "990001", "STW-0001234568", [["2026-12-07", 3620], ["2027-01-05", 3620]], 3620),
    plan("A-3C4D5E6F", "990001", "STW-0001234569", [], 5130),
    plan("A-4D5E6F7A", "990001", "STW-0001234570", [["2026-11-05", 4200], ["2026-12-07", 4250], ["2027-01-05", 4250]], 4250),
    plan("A-5E6F7A8B", "990002", "HDD-0007654321", [["2027-01-05", 2910]], 2910),
    plan("A-6F7A8B9C", "990002", "HDD-0007654322", [["2027-01-05", 3345]], 3345),
  ].map((entry) => [entry.accountId, entry]),
);

/** The offline Kraken: invented plans to read, and nowhere to send an update. */
const fixtureKraken: KrakenPort = {
  source: "fixture",
  readPlan: (accountId) => {
    const found = PLANS.get(accountId);
    return found === undefined ? Effect.fail(HeraError.notFound("No such account")) : Effect.succeed(found);
  },
  syncInstruction: () => Effect.void,
};

/** The Kraken this Worker talks to. */
export const kraken: KrakenPort = fixtureKraken;
