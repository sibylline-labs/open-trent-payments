import { describe, expect, test } from "bun:test";
import { HeraDst } from "@sibylline-labs/hera/testing/dst";
import { PAYMENT_PROOFS } from "../src/index.ts";

const seeds = { start: 1, count: 1_000 };

describe.each(PAYMENT_PROOFS.map((proof) => [proof.name, proof] as const))("%s", (_name, { suite, mutants }) => {
  // admits: algorithmic: only running the interleavings of crashes, retries and late messages shows whether money is conserved.
  test("holds over 1,000 seeds", () => {
    const report = HeraDst.run(suite(), { seeds });
    HeraDst.assertPassed(report);
    expect(report.seedsRun).toBe(1_000);
  }, 60_000);

  // admits: algorithmic: a proof that cannot fail proves nothing, so each known mistake must be found.
  test.each(mutants.map(({ name }) => name))("catches a ledger that %s", (mutant) => {
    const report = HeraDst.run(suite(mutant), { seeds });
    expect(report.status).toBe("fail");
    // The same steps must pass on the correct ledger, or the trace shows a flaw in the proof and not the mistake.
    expect(HeraDst.replay(suite(), report.shrunkCounterexample!.plan).violation).toBeUndefined();
  });
});
