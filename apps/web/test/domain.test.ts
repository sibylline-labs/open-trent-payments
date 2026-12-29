import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { Result } from "effect";
import { ARUDD_REASONS, decodeStandard18Record, pence } from "@open-trent-payments/payments-core";
import { PUBLISHED_VECTORS } from "../../../packages/payments-core/test/fixtures/modulus-vectors.ts";
import { checkBankDetails } from "../src/domain/bank-check.ts";
import { hostingCost, TENDER_VOLUMES } from "../src/domain/cost.ts";
import { EDITS, viewEstate } from "../src/domain/estate.ts";
import { PROOFS } from "../src/domain/lab.ts";
import { answerNotice } from "../src/domain/notice.ts";
import { attemptRecovery } from "../src/domain/recovery.ts";
import { fieldsOf, linesOf, SAMPLES, tamper } from "../src/domain/wire.ts";
import { WELSH_TERMS } from "../src/i18n/terms.ts";
import { estateFiles } from "./support.ts";

// admits: boundary-io: the page's own weight rows must check every sort code it offers as an example
test("checks the published accounts and calls any other sort code unknown", () => {
  for (const [, sortCode, account, flag] of PUBLISHED_VECTORS) {
    expect(checkBankDetails(sortCode, account) === "invalid" ? "N" : "Y").toBe(flag);
  }
  expect(checkBankDetails("00-00-01", "12345678")).toBe("sort-code-not-in-table");
});

// admits: algorithmic: the count has to skip weekends and bank holidays, and the calendar has to show the same count
test("counts ten working days from the notice to the debit", () => {
  const input = { receivedOn: "2026-12-24", debitOn: "", notifiedPounds: "48.75", debitPounds: "48.75" };
  const { earliest, check, calendar } = Result.getOrThrow(answerNotice(input));
  expect(earliest as string).toBe("2027-01-12");
  expect(check.status).toBe("compliant");
  expect(calendar[0]!.date as string).toBe("2026-12-21");
  expect(calendar.length % 7).toBe(0);
  expect(calendar.find(({ date }) => date === earliest)!.count).toBe(10);

  const early = Result.getOrThrow(answerNotice({ ...input, debitOn: "2027-01-09", debitPounds: "50.00" }));
  expect(early.check).toMatchObject({
    breaches: [{ rule: "notice-too-short", givenWorkingDays: 8 }, { rule: "amount-differs-from-notice" }, { rule: "not-a-working-day" }],
  });
  expect(answerNotice({ ...input, receivedOn: "2035-01-01" })).toMatchObject({ failure: "date-outside-calendar" });
});

// admits: algorithmic: the consent's cap and the bank's silence decide whether a payer could be charged twice
test("stops a payment over the cap, and holds the debt while the bank is silent", () => {
  const attempt = { today: "2027-01-31" as never, reason: "0", route: "vrp", spentPence: pence(0), answer: "settles" } as const;
  expect(attemptRecovery(attempt)).toEqual({ status: "settled" });
  expect(attemptRecovery({ ...attempt, answer: "silent" })).toEqual({ status: "pending" });
  expect(attemptRecovery({ ...attempt, spentPence: pence(7_126) })).toMatchObject({ refusals: [{ rule: "over-period-limit" }] });
  expect(attemptRecovery({ ...attempt, reason: "1" })).toEqual({ status: "not-offered" });
  expect(attemptRecovery({ ...attempt, reason: "2", route: "pay-by-bank" })).toEqual({ status: "not-offered" });
});

// admits: algorithmic: the highlighter's positions are written by hand, and only the codec knows if one is off by a byte
test("maps every byte of every line, as the codec reads them", () => {
  for (const { text } of SAMPLES.filter(({ isFixedWidth }) => isFixedWidth)) {
    for (const line of linesOf(text)) {
      const fields = fieldsOf(line);
      expect(fields.map(({ from }) => from)).toEqual([1, ...fields.slice(0, -1).map(({ to }) => to + 1)]);
      expect(fields.at(-1)!.to).toBe(line.length);
      if (line.length === 80 || line.slice(15, 17) === "99") continue;
      const read = (name: string) => {
        const { from, to } = fields.find((field) => field.name === name)!;
        return line.slice(from - 1, to).trim();
      };
      const record = decodeStandard18Record(line);
      expect([read("payerSort"), read("payerAccount"), read("code"), read("ownSort"), read("ownAccount")]).toEqual([
        record.destinationSortCode, record.destinationAccount, record.transactionCode, record.originatingSortCode, record.originatingAccount,
      ]);
      expect([Number(read("amount")), read("userName"), read("reference"), read("payerName")]).toEqual([
        record.amountPence, record.serviceUserName, record.reference, record.payerName,
      ]);
    }
  }
});

// admits: integration: the page promises what each edit does, and the codecs decide it
test("reads every sample, and refuses every edit but a changed account", () => {
  for (const { id, text, read, tampers } of SAMPLES) {
    expect([id, Result.isSuccess(read(text))]).toEqual([id, true]);
    for (const edit of tampers) {
      expect([id, edit.id, Result.isSuccess(read(tamper(text, edit)))]).toEqual([id, edit.id, edit.id === "account"]);
    }
  }
});

// admits: integration: a boundary somebody relaxes, or an edit whose text has moved, would leave the page showing a refusal that is not there
test("draws the committed boundaries clean, and Pragma refuses every edit", async () => {
  const files = await estateFiles();
  const committed = viewEstate(files, null);
  expect(committed.errors).toEqual([]);
  expect(committed.edges.filter(({ from }) => from === "open-trent-payments-web").map(({ to }) => to)).toEqual(["open-trent-payments-gateway"]);
  for (const { id } of EDITS) expect([id, viewEstate(files, id).errors.length > 0]).toEqual([id, true]);
});

// admits: algorithmic: every step rounds up in whole numbers, checked here against the published prices by hand
test("prices the tender's volumes", () => {
  const { lines, monthPence, contractPence } = hostingCost(TENDER_VOLUMES);
  // 22 million extra CPU ms at $0.02, 2 million extra calls at $0.15 and 82 GB at $0.20, at 80p to the dollar.
  expect(lines.filter(({ pence: cost }) => cost > 0).map(({ id, pence: cost }) => [id, Number(cost)])).toEqual([["cpu", 36], ["ledger-calls", 24], ["storage", 13_12]]);
  expect(Number(monthPence)).toBe(17_72);
  expect(Number(contractPence)).toBe(637_92);
});

// admits: boundary-io: these sentences come from other packages as plain strings, so no type can list the missing ones
test("has Welsh for every sentence the packages supply", () => {
  const sentences = [
    ...Object.values(ARUDD_REASONS).map(({ description }) => description),
    ...PROOFS.flatMap(({ holds, mutants }) => [holds, ...mutants.map(({ breaks }) => breaks)]),
  ];
  expect(sentences.filter((sentence) => WELSH_TERMS[sentence] === undefined)).toEqual([]);
});

// admits: integration: the lab claims to run in a browser, so its bundle runs here where no Node or Bun global exists
test("runs the real proofs with nothing from Node", async () => {
  const builtins: string[] = [];
  const { outputs } = await Bun.build({
    entrypoints: [Bun.fileURLToPath(new URL("../src/domain/lab.ts", import.meta.url))],
    target: "browser",
    format: "cjs",
    plugins: [{ name: "builtins", setup: (build) => void build.onResolve({ filter: /^(node|bun|cloudflare):/ }, ({ path }) => (builtins.push(path), undefined)) }],
  });
  expect(builtins).toEqual([]);
  const page = { module: { exports: {} as typeof import("../src/domain/lab.ts") }, URL, TextEncoder, performance };
  runInNewContext(await outputs[0]!.text(), { ...page, exports: page.module.exports });
  const { PROOFS: proofs, runLab } = page.module.exports;
  const last = (request: Parameters<typeof runLab>[0]) => [...runLab(request)].at(-1)!;
  for (const { name, mutants } of proofs) {
    expect(last({ proof: name, mutant: null, firstSeed: 1, seeds: 100 })).toMatchObject({ seedsRun: 100, isDone: true, failure: null });
    for (const { name: mutant } of mutants) {
      expect([mutant, last({ proof: name, mutant, firstSeed: 1, seeds: 100 }).failure === null]).toEqual([mutant, false]);
    }
  }
}, 30_000);
