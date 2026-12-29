import { expect, test } from "bun:test";
import { HeraDst } from "@sibylline-labs/hera/testing/dst";
import { makeLedgerDstSuite } from "./simulation.ts";

// admits: integration: the pure twins model a ledger; only driving the real one shows that it keeps the same promises.
test("the real ledger conserves every penny over 250 seeds", async () => {
  const report = await HeraDst.runAsync(makeLedgerDstSuite(), { seeds: { start: 1, count: 250 } });
  HeraDst.assertPassed(report);
  expect(report.seedsRun).toBe(250);
}, 120_000);
