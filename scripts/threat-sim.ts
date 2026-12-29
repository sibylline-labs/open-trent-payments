/** Attacks the real gateway and ledger, held in memory, and fails if any attack gets through. */
import { mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { holds, type Host, passed, runScenario, SCENARIOS } from "../packages/threat-sim/src/index.ts";
import { makeStack } from "../apps/gateway/test/harness.ts";

const ROOT = join(import.meta.dir, "..");
const SCRATCH = join(ROOT, "node_modules/.cache/threat-sim");
/** The folders Pragma reads, less the tests it leaves out. */
const PRAGMA_FILES = ["pragma.ts", "apps/*/pragma.ts", "apps/*/cloudflare.config.ts", "{apps,packages}/*/src/**/*.ts"];

const host: Host = {
  start: makeStack,
  async lintSource(path, source) {
    // A copy of the rules with only the planted file beside them, so the rule's own file globs apply.
    await rm(SCRATCH, { recursive: true, force: true });
    await mkdir(dirname(join(SCRATCH, path)), { recursive: true });
    await Bun.write(join(SCRATCH, "sgconfig.yml"), "ruleDirs:\n  - rules\n");
    for (const rule of await readdir(join(ROOT, "rules"))) {
      await Bun.write(join(SCRATCH, "rules", rule), Bun.file(join(ROOT, "rules", rule)));
    }
    await Bun.write(join(SCRATCH, path), source);
    const scan = Bun.spawnSync(["ast-grep", "scan", "--json=compact", "--no-ignore", "hidden"], { cwd: SCRATCH });
    await rm(SCRATCH, { recursive: true, force: true });
    const hits = JSON.parse(scan.stdout.toString()) as ReadonlyArray<{ readonly ruleId: string }>;
    return hits.map(({ ruleId }) => ruleId);
  },
  async pragmaFiles() {
    const files: Record<string, string> = {};
    for (const pattern of PRAGMA_FILES) {
      for (const path of new Bun.Glob(pattern).scanSync({ cwd: ROOT })) files[path] = await Bun.file(join(ROOT, path)).text();
    }
    return files;
  },
};

let isSafe = true;
for (const scenario of SCENARIOS) {
  const result = await runScenario(scenario, host);
  const { id, title, controls, attacks } = result;
  const isHeld = passed(result);
  isSafe &&= isHeld;
  console.log(`${isHeld ? "HELD    " : "BREACHED"} ${id}: ${title} (${attacks.length} attacks, ${controls.length} controls)`);
  for (const finding of [...controls, ...attacks].filter((found) => !holds(found))) {
    console.error(`  ${finding.name}: expected "${finding.expected}", got "${finding.actual}"`);
  }
}
process.exit(isSafe ? 0 : 1);
