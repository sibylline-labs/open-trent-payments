/**
 * bun run --cwd apps/collections dst:attest
 *
 * Runs the real ledger over 1,000 simulated days and writes the result to `dst/attestation.json` as a
 * `dst-attestation@1` for the commit that is checked out. Exits 1, and still writes what it found, when a
 * seed fails.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, fn, HeraCli } from "@sibylline-labs/hera/cli";
import { runDstAsync } from "@sibylline-labs/hera/testing/dst";
import { type DstAttestationV1, sha256HexSync, valueConservationObligationId } from "@sibylline-labs/hera/testing/dst/obligations";
import { makeLedgerDstSuite } from "../test/simulation.ts";

const SEEDS = { start: 1, count: 1_000 };
const OUTPUT = "dst/attestation.json";

const git = fn("Attest.git")(function* (cwd: string, args: ReadonlyArray<string>) {
  const runner = yield* HeraCli.Runner;
  const { exitCode, stdout } = yield* runner.run({ cmd: "git", args: [...args], cwd });
  if (exitCode !== 0) return yield* ErisError.operational("attest-git-failed", { what: `git ${args[0]} failed`, fix: "Run this inside a git checkout." });
  return stdout.trim();
});

const attest = HeraCli.verb({
  name: "dst-attest",
  slug: "dst-attest-usage",
  args: Schema.Struct({}),
  handler: fn("Attest.run")(function* (_args, ctx) {
    const root = yield* git(import.meta.dir, ["rev-parse", "--show-toplevel"]);
    if ((yield* git(root, ["status", "--porcelain"])) !== "") {
      return yield* ErisError.operational("attest-tree-not-clean", {
        what: "the checkout has changes that are not in its commit",
        fix: "Commit or remove them first: the result is recorded against the commit.",
      });
    }
    const commitSha = yield* git(root, ["rev-parse", "HEAD"]);
    const source = yield* Effect.promise(() => Bun.file(new URL("../test/simulation.ts", import.meta.url)).text());

    // The Worker logs every simulated retry.
    for (const level of ["debug", "info", "log", "warn", "error"] as const) console[level] = () => {};
    const report = yield* Effect.promise(() => runDstAsync(makeLedgerDstSuite(), { seeds: SEEDS }));
    const { status, seedsRun, seedRange, regressionSeedsPassed, durationMs, shrunkCounterexample: found } = report;

    const attestation: DstAttestationV1 = {
      schema: "dst-attestation@1",
      commitSha,
      suiteHash: sha256HexSync(source),
      results: [
        {
          // The one obligation Pragma derives for this Worker: `bunx pragma lint . --json` lists it.
          obligationId: valueConservationObligationId("open-trent-payments-collections", "CollectionInstruction"),
          kind: "value-conservation",
          status,
          seedsRun,
          seedRange,
          regressionSeedsPassed,
          durationMs: Math.round(durationMs),
          ...(found === undefined
            ? {}
            : {
                shrunkCounterexample: {
                  seed: found.seed,
                  minimalSteps: found.minimalSteps,
                  invariantViolated: found.invariantViolated,
                  reproCommand: found.reproCommand,
                },
              }),
        },
      ],
    };
    yield* Effect.promise(() => Bun.write(`${root}/${OUTPUT}`, `${JSON.stringify(attestation, null, 2)}\n`));
    ctx.stdout(`${OUTPUT}: ${status}, ${seedsRun} seeds at ${commitSha}\n`);
    if (found !== undefined) {
      return yield* ErisError.operational("attest-seed-failed", { what: `seed ${found.seed} broke ${found.invariantViolated}: ${found.detail}`, fix: `Repeat it with ${found.reproCommand}` });
    }
  }),
});

process.exitCode = await attest({});
