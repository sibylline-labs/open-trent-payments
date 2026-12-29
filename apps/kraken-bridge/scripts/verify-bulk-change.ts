/**
 * bun run verify:bulk-change <old-book.csv> <kraken-book.csv> <first-safe-date>
 *
 * Each book: `reference,sortCode,accountNumber,status,nextCollectionOn,nextAmountPence`, no header row,
 * sorted by reference with `LC_ALL=C sort -t, -k1,1`. Prints the report as JSON; exits 0 when clean and
 * 1 when not.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, fn, HeraCli } from "@sibylline-labs/hera/cli";
import { pence } from "@open-trent-payments/payments-core";
import { IsoDate } from "../../bacs-ingest/src/contract.ts";
import { type InstructionRow, UnsortedBookError, verifyBulkChange } from "../src/bulk-change.ts";

const ROW = /^([A-Z0-9][A-Z0-9 .&/-]{4,16}[A-Z0-9]),(\d{6}),(\d{8}),(active|cancelled),(\d{4}-\d{2}-\d{2})?,(\d{1,11})$/;

class BadRowError extends Error {}

function readRow(line: string, file: string, row: number): InstructionRow {
  const [, reference, sortCode, accountNumber, status, nextCollectionOn, amount] = ROW.exec(line) ?? [];
  // The line holds bank details, so only its position is named.
  if (reference === undefined || sortCode === undefined || accountNumber === undefined) {
    throw new BadRowError(`${file} row ${row} is not a valid instruction`);
  }
  return {
    reference,
    sortCode,
    accountNumber,
    status: status === "active" ? "active" : "cancelled",
    nextCollectionOn: nextCollectionOn ?? null,
    nextAmountPence: pence(Number(amount)),
  };
}

async function* readBook(file: string): AsyncGenerator<InstructionRow> {
  const decoder = new TextDecoder();
  let rest = "";
  let row = 0;
  for await (const chunk of Bun.file(file).stream()) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) yield readRow(line.replace(/\r$/, ""), file, (row += 1));
  }
  if (rest !== "") yield readRow(rest, file, row + 1);
}

const verify = HeraCli.verb({
  name: "verify-bulk-change",
  slug: "verify-bulk-change-usage",
  args: Schema.Struct({ source: Schema.NonEmptyString, target: Schema.NonEmptyString, firstSafeOn: IsoDate }),
  handler: fn("BulkChange.verify")(function* (args, ctx) {
    const report = yield* Effect.tryPromise({
      try: () => verifyBulkChange(readBook(args.source), readBook(args.target), args.firstSafeOn),
      catch: (error) =>
        ErisError.operational("bulk-change-unreadable", {
          what:
            error instanceof BadRowError || error instanceof UnsortedBookError
              ? error.message
              : "an instruction book could not be read",
          fix: "Correct the file and run the check again.",
        }),
    });
    ctx.stdout(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.ok) {
      return yield* ErisError.operational("bulk-change-not-safe", {
        what: "the two instruction books disagree",
        fix: "Resolve every issue in the report before submitting the Bulk Change.",
      });
    }
  }),
});

const [source = "", target = "", firstSafeOn = ""] = process.argv.slice(2);
process.exitCode = await verify({ source, target, firstSafeOn });
