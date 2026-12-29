/** Runs the payment proofs a few seeds at a time, so the page stays usable while they run. */
import { PAYMENT_PROOFS } from "@open-trent-payments/payment-twins";
import { type DstCounterexample, type DstMessage, HeraDst } from "@sibylline-labs/hera/testing/dst";

export const PROOFS = PAYMENT_PROOFS;
export const MAX_SEEDS = 5_000;
const CHUNK = 50;

export interface LabRequest {
  readonly proof: string;
  /** The broken ledger to run, or null for the correct one. */
  readonly mutant: string | null;
  readonly firstSeed: number;
  readonly seeds: number;
}

export interface LabProgress {
  readonly seedsRun: number;
  readonly durationMs: number;
  readonly isDone: boolean;
  /** The smallest failing run, once one is found. */
  readonly failure: DstCounterexample<DstMessage> | null;
}

/** Yields after every chunk and stops at the first seed that fails. */
export function* runLab({ proof, mutant, firstSeed, seeds }: LabRequest): Generator<LabProgress, void, void> {
  const suite = PROOFS.find(({ name }) => name === proof)?.suite(mutant ?? undefined);
  if (suite === undefined) throw new RangeError(`No proof called ${proof}`);
  let seedsRun = 0;
  let durationMs = 0;
  while (seedsRun < seeds) {
    const count = Math.min(CHUNK, seeds - seedsRun);
    const report = HeraDst.run(suite, { seeds: { start: firstSeed + seedsRun, count } });
    seedsRun += report.seedsRun;
    durationMs += report.durationMs;
    const failure = report.shrunkCounterexample ?? null;
    const isDone = failure !== null || seedsRun >= seeds;
    yield { seedsRun, durationMs, isDone, failure };
    if (isDone) return;
  }
}
