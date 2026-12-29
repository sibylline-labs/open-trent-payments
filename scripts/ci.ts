import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const IGNORE = new Set(["node_modules", ".git", "dist", ".cloudflare", ".output"]);
const RETIRED_FILE_RE = /^(wrangler\.(toml|json|jsonc)|eris\.ya?ml|pragma(\.boundaries)?\.ya?ml)$/i;
const PRIVATE_KEY_RE = /\b(SKW|FLUID|ENG|HYP|SDK)-\d+\b/;

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.isFile()) acc.push(full);
  }
  return acc;
}

function checkRetiredAndScrub(): void {
  const files = walk(ROOT);
  const errors: string[] = [];
  for (const full of files) {
    const rel = relative(ROOT, full);
    const base = rel.split("/").pop() ?? "";
    if (RETIRED_FILE_RE.test(base)) {
      errors.push(`retired config forbidden: ${rel} (use pragma.ts and cloudflare.config.ts)`);
    }
    if (rel.startsWith("thoughts/")) {
      errors.push(`private planning directory forbidden in public repo: ${rel}`);
    }
    if (rel === "scripts/ci.ts" || rel === "bun.lock") continue;
    if (statSync(full).size > 250_000) continue;
    const text = readFileSync(full, "utf8");
    const match = text.match(PRIVATE_KEY_RE);
    if (match) {
      errors.push(`private tracker key "${match[0]}" found in public file: ${rel}`);
    }
  }
  if (errors.length > 0) {
    for (const err of errors) console.error(`  FAIL: ${err}`);
    process.exit(1);
  }
  console.log("  OK: retired-configs & public-scrub");
}

function runStep(name: string, cmd: string[]): void {
  console.log(`==> ${name}`);
  const res = spawnSync(cmd[0]!, cmd.slice(1), { stdio: "inherit", cwd: ROOT });
  if (res.status !== 0) {
    console.error(`Step "${name}" failed with exit code ${res.status ?? 1}`);
    process.exit(res.status ?? 1);
  }
}

console.log("==> retired-configs & public-scrub");
checkRetiredAndScrub();
runStep("typecheck", ["bunx", "tsc", "--noEmit"]);
runStep("oxlint", ["bunx", "oxlint", "--deny-warnings"]);
runStep("ast-grep", ["ast-grep", "scan"]);
runStep("ast-grep-tests", ["ast-grep", "test", "--skip-snapshot-tests"]);
runStep("pragma-lint", ["bunx", "pragma", "lint", ".", "--strict"]);
runStep("test", ["bun", "test"]);
runStep("threat-sim", ["bun", "run", "threat-sim"]);
console.log("ALL CI GATES PASSED");
