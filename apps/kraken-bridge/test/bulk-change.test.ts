import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pence } from "@open-trent-payments/payments-core";
import { type InstructionRow, verifyBulkChange } from "../src/bulk-change.ts";

const row = (n: number): InstructionRow => ({
  reference: `STW-${String(n).padStart(10, "0")}`,
  sortCode: "000001",
  accountNumber: String(n % 100_000_000).padStart(8, "0"),
  status: n % 50 === 0 ? "cancelled" : "active",
  nextCollectionOn: "2027-06-07",
  nextAmountPence: pence(1000 + (n % 9000)),
});
type Change = (row: InstructionRow) => ReadonlyArray<InstructionRow>;
function* book(size: number, changes: ReadonlyMap<number, Change> = new Map()) {
  for (let n = 1; n <= size; n += 1) {
    const change = changes.get(n);
    if (change === undefined) yield row(n);
    else yield* change(row(n));
  }
}
const line = (r: InstructionRow) =>
  [r.reference, r.sortCode, r.accountNumber, r.status, r.nextCollectionOn, r.nextAmountPence].join(",");
const FIRST_SAFE = "2027-06-01";

describe("Bulk Change", () => {
  // admits: algorithmic: each way a migration can go wrong must be counted once among 2.4 million sound instructions.
  test("finds every planted fault in a book of 2.4 million", async () => {
    const faults = new Map<number, Change>([
      [11, () => []],
      [21, (r) => [r, { ...r, reference: `${r.reference}X` }]],
      [31, (r) => [r, r]],
      [41, (r) => [{ ...r, accountNumber: "99999999" }]],
      [51, (r) => [{ ...r, nextAmountPence: pence(r.nextAmountPence + 1) }]],
      [61, (r) => [{ ...r, nextCollectionOn: null }]],
      [100, (r) => [{ ...r, status: "active" }]],
      [71, (r) => [{ ...r, status: "cancelled" }]],
      [81, (r) => [{ ...r, nextCollectionOn: "2027-05-28" }]],
      [150, () => []],
      [2_400_000, (r) => [{ ...r, status: "active" }]],
    ]);
    const report = await verifyBulkChange(book(2_400_000), book(2_400_000, faults), FIRST_SAFE);
    expect(report).toMatchObject({ ok: false, sourceRows: 2_400_000, targetRows: 2_400_000 });
    expect(report.issues).toEqual({
      missing: 1,
      unexpected: 1,
      duplicate: 1,
      bank_details_changed: 1,
      amount_changed: 1,
      collection_date_changed: 2,
      cancelled_became_active: 2,
      active_became_cancelled: 1,
      collected_too_soon: 1,
    });
  }, 60_000);

  // admits: boundary-io: the command reads real files, and its exit code is what a release step trusts.
  test("passes a clean book, and refuses an unsorted or unreadable one without printing it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bulk-change-"));
    try {
      const lines = [...book(3000)].map(line);
      const write = (name: string, text: string) => Bun.write(join(dir, name), text);
      await write("old.csv", `${lines.join("\n")}\n`);
      await write("new.csv", lines.join("\r\n"));
      await write("unsorted.csv", lines.toReversed().join("\n"));
      await write("bad.csv", lines.join("\n").replace(",active,", ",live,"));
      const check = (target: string) => {
        const { exitCode, stdout, stderr } = Bun.spawnSync(
          [process.execPath, join(import.meta.dir, "../scripts/verify-bulk-change.ts"), join(dir, "old.csv"), join(dir, target), FIRST_SAFE],
        );
        return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
      };
      const clean = check("new.csv");
      expect(clean.exitCode).toBe(0);
      expect(JSON.parse(clean.stdout)).toMatchObject({ ok: true, sourceRows: 3000, targetRows: 3000, issues: {} });
      const unsorted = check("unsorted.csv");
      expect(unsorted.exitCode).toBe(1);
      expect(unsorted.stderr).toContain("LC_ALL=C");
      const bad = check("bad.csv");
      expect(bad.exitCode).toBe(1);
      expect(bad.stderr).toContain("row 1 is not a valid instruction");
      expect(bad.stderr).not.toContain("00000001");
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});
