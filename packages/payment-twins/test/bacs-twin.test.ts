import { describe, expect, test } from "bun:test";
import { HeraDst } from "@sibylline-labs/hera/testing/dst";
import { makeBacsCollectionDstSuite } from "../src/index.ts";

describe("BacsCollectionTwin DST", () => {
  // admits: proves idempotent Bacs collection and ARUDD return value conservation across 250 fault-injected crash/retry seeds; no static type or lint rung checks async crash/retry interleavings
  test("never double-debits and conserves exact penny totals across 250 seeds", () => {
    const report = HeraDst.run(makeBacsCollectionDstSuite(), {
      seeds: { start: 1, count: 250 },
    });
    HeraDst.assertPassed(report);
    expect(report.status).toBe("pass");
    expect(report.seedsRun).toBe(250);
  });
});
