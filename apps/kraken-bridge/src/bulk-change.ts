/**
 * Checks a Bacs Bulk Change before it is submitted: the instruction book leaving the old system against
 * the one arriving in Kraken. Both must be sorted by reference in byte order (`LC_ALL=C sort`), so the
 * check holds one row of each at a time, whatever their length.
 */
import type { Pence } from "@open-trent-payments/payments-core";

export interface InstructionRow {
  readonly reference: string;
  readonly sortCode: string;
  readonly accountNumber: string;
  readonly status: "active" | "cancelled";
  readonly nextCollectionOn: string | null;
  readonly nextAmountPence: Pence;
}

export type BulkChangeIssue =
  /** An active instruction has no row in Kraken: the customer would stop paying. */
  | "missing"
  /** Kraken has an instruction the old system never held: no authority to collect. */
  | "unexpected"
  | "duplicate"
  | "bank_details_changed"
  | "amount_changed"
  | "collection_date_changed"
  /** A payer's cancellation was undone. */
  | "cancelled_became_active"
  | "active_became_cancelled"
  /** The next collection falls before the new instructions are safe to use. */
  | "collected_too_soon";

export interface BulkChangeReport {
  readonly ok: boolean;
  readonly sourceRows: number;
  readonly targetRows: number;
  /** Next-collection value of the active instructions on each side. */
  readonly sourcePence: number;
  readonly targetPence: number;
  readonly issues: Readonly<Partial<Record<BulkChangeIssue, number>>>;
  /** The first few, by reference. Never bank details. */
  readonly examples: ReadonlyArray<{ readonly issue: BulkChangeIssue; readonly reference: string }>;
}

const MAX_EXAMPLES = 20;

export class UnsortedBookError extends Error {
  constructor(side: "source" | "target", row: number) {
    super(`The ${side} book is not in byte order of reference at row ${row}; sort it with LC_ALL=C and try again`);
    this.name = "UnsortedBookError";
  }
}

type Rows = AsyncIterable<InstructionRow> | Iterable<InstructionRow>;
type Report = (issue: BulkChangeIssue, reference: string) => void;
interface Tally {
  rows: number;
  pence: number;
}

/** Reads one side in order, reporting repeats and yielding each reference once. */
async function* distinct(rows: Rows, side: "source" | "target", tally: Tally, report: Report) {
  let previous: string | undefined;
  for await (const row of rows) {
    tally.rows += 1;
    if (row.status === "active") tally.pence += row.nextAmountPence;
    if (previous !== undefined && row.reference < previous) throw new UnsortedBookError(side, tally.rows);
    if (row.reference === previous) report("duplicate", row.reference);
    else yield row;
    previous = row.reference;
  }
}

function compare(source: InstructionRow, target: InstructionRow, firstSafeOn: string, report: Report): void {
  const { reference } = source;
  if (source.status !== target.status) {
    report(source.status === "active" ? "active_became_cancelled" : "cancelled_became_active", reference);
    return;
  }
  if (source.status === "cancelled") return;
  if (source.sortCode !== target.sortCode || source.accountNumber !== target.accountNumber) {
    report("bank_details_changed", reference);
  }
  if (source.nextAmountPence !== target.nextAmountPence) report("amount_changed", reference);
  if (source.nextCollectionOn !== target.nextCollectionOn) report("collection_date_changed", reference);
  if (target.nextCollectionOn !== null && target.nextCollectionOn < firstSafeOn) report("collected_too_soon", reference);
}

/** `firstSafeOn` is the first date the sponsor bank lets the new instructions be collected on. */
export async function verifyBulkChange(source: Rows, target: Rows, firstSafeOn: string): Promise<BulkChangeReport> {
  const issues: Partial<Record<BulkChangeIssue, number>> = {};
  const examples: Array<{ issue: BulkChangeIssue; reference: string }> = [];
  const report: Report = (issue, reference) => {
    issues[issue] = (issues[issue] ?? 0) + 1;
    if (examples.length < MAX_EXAMPLES) examples.push({ issue, reference });
  };
  const totals = { source: { rows: 0, pence: 0 }, target: { rows: 0, pence: 0 } };
  const left = distinct(source, "source", totals.source, report);
  const right = distinct(target, "target", totals.target, report);

  let a = await left.next();
  let b = await right.next();
  while (!a.done || !b.done) {
    if (b.done || (!a.done && a.value.reference < b.value.reference)) {
      if (!a.done && a.value.status === "active") report("missing", a.value.reference);
      a = await left.next();
    } else if (a.done || b.value.reference < a.value.reference) {
      report("unexpected", b.value.reference);
      b = await right.next();
    } else {
      compare(a.value, b.value, firstSafeOn, report);
      a = await left.next();
      b = await right.next();
    }
  }
  return {
    // An empty book proves nothing.
    ok: Object.keys(issues).length === 0 && totals.source.rows > 0,
    sourceRows: totals.source.rows,
    targetRows: totals.target.rows,
    sourcePence: totals.source.pence,
    targetPence: totals.target.pence,
    issues,
    examples,
  };
}
