import type { DstMessage, DstSuite } from "@sibylline-labs/hera/testing/dst";
import { BACS_MUTANTS, makeBacsCollectionDstSuite } from "./bacs-twin.ts";
import { makeReconciliationDstSuite, RECONCILIATION_MUTANTS } from "./reconciliation-twin.ts";
import { makeVrpCapDstSuite, VRP_MUTANTS } from "./vrp-twin.ts";

/** A suite with its message types hidden, so that one loop or one page can run them all. */
export type AnyPaymentSuite = DstSuite<DstMessage, unknown, unknown>;

export interface PaymentMutant {
  readonly name: string;
  /** What is wrong with it, for a reader. */
  readonly breaks: string;
}

export interface PaymentProof {
  readonly name: string;
  /** What the proof shows, for a reader. */
  readonly holds: string;
  readonly mutants: ReadonlyArray<PaymentMutant>;
  /** The correct ledger, or the one with the named mistake. An unknown name throws. */
  readonly suite: (mutant?: string) => AnyPaymentSuite;
}

function proof<Mutant extends string, M extends DstMessage, Reply>(
  name: string,
  holds: string,
  mutants: ReadonlyArray<PaymentMutant & { readonly name: Mutant }>,
  makeSuite: (mutant?: Mutant) => DstSuite<M, undefined, Reply>,
): PaymentProof {
  return {
    name,
    holds,
    mutants,
    suite: (mutant) => {
      const known = mutants.find((candidate) => candidate.name === mutant);
      if (mutant !== undefined && known === undefined) throw new RangeError(`${name} has no such mutant`);
      // Safe because a runner only ever feeds a suite the messages that suite generated.
      return makeSuite(known?.name) as unknown as AnyPaymentSuite;
    },
  };
}

/** Every proof here, each with the broken ledgers it must catch. Pure, so CI and a browser run the same code. */
export const PAYMENT_PROOFS: ReadonlyArray<PaymentProof> = [
  proof("bacs-no-double-debit", "A payer never has two live debits for one instalment.", BACS_MUTANTS, makeBacsCollectionDstSuite),
  proof("vrp-cap-never-exceeded", "The payer's bank is never asked for more than the consent allows.", VRP_MUTANTS, makeVrpCapDstSuite),
  proof(
    "reconciliation-exact-penny-conservation",
    "Every penny on the bank statement is in the books once.",
    RECONCILIATION_MUTANTS,
    makeReconciliationDstSuite,
  ),
];
