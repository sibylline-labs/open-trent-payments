import { dstAwait, type DstCommand, type DstSuite, makeMemoryDoStorage } from "@sibylline-labs/hera/testing/dst";
import { pence } from "@open-trent-payments/payments-core";
import type { ServiceUserNumber } from "../../bacs-ingest/src/contract.ts";
import type { BankStatement, CollectionFile, Reconciliation, StatementLine, SuspenseAllocation, VrpCollection, VrpConsentRequest } from "../src/contract.ts";
import { type Message, startCollections } from "./support.ts";

type Command =
  | { readonly op: "collection_file"; readonly file: CollectionFile }
  | { readonly op: "bacs_return"; readonly sun: ServiceUserNumber; readonly event: Message }
  | { readonly op: "statement"; readonly statement: BankStatement }
  /** The payer comes back from their bank. */
  | { readonly op: "payer_returns"; readonly sun: ServiceUserNumber; readonly reference: string }
  | { readonly op: "open_vrp"; readonly request: VrpConsentRequest }
  | { readonly op: "collect_vrp"; readonly collection: VrpCollection }
  /** Finance staff set cash in suspense against a debt. */
  | { readonly op: "allocate"; readonly allocation: SuspenseAllocation }
  /** The bank puts whatever open banking payments have settled so far on the statement. */
  | { readonly op: "bank_feed"; readonly sun: ServiceUserNumber }
  | { readonly op: "time_passes"; readonly ms: number }
  /** Runs last: lets every payment finish, then reads the reports. */
  | { readonly op: "close" };

type Worker = ReturnType<typeof startCollections>;

const SUNS = ["990001", "990002"] as const;
const DAY = "2027-01-08";
const STRAY = "WHO KNOWS";
const DAY_CAP = 9_000;
const MONTH_CAP = 14_000;
const MINUTE_MS = 60_000;

/** A fixed draw from a payment's own key, so that the bank treats a repeat the way it treated the first. */
const drawOf = (key: string) => [...key].reduce((hash, letter) => (Math.imul(hash, 31) + letter.charCodeAt(0)) >>> 0, 7) % 10;
const bankRejects = (key: string) => drawOf(key) < 2;

function startWorker(): Worker {
  const asked = new Set<string>();
  return startCollections({
    // Loses the first answer to half the orders, after the bank has taken them.
    answers: ({ key }) => asked.has(key) || drawOf(`${key}!`) < 5 || !asked.add(key),
    settle: (bankPaymentId) => (bankRejects(bankPaymentId.slice("twin-payment-".length)) ? "RJCT" : "ACSC"),
  });
}

/** Rows of one company's ledger, which stores nothing until something happens to that company. */
const rowsOf = (worker: Worker, sun: ServiceUserNumber, sql: string) => {
  const { query } = worker.brands[sun];
  return query("SELECT 1 FROM sqlite_master WHERE name = 'journal'").length === 0 ? [] : query(sql);
};

const settledAtBank = (worker: Worker, sun: ServiceUserNumber) => [...worker.brands[sun].bank.payments.values()].filter(({ key }) => !bankRejects(key));

const send = async (reply: Promise<{ readonly ok: boolean; readonly status?: number }>, refusals: ReadonlyArray<number> = []) => {
  const { ok, status } = await reply;
  if (!ok && !refusals.includes(status ?? 0)) throw new Error(`the Worker answered ${status}`);
};

/** Every allocation a Worker agreed to, whether or not the caller lived to hear so. */
type Allocated = Map<string, SuspenseAllocation & { readonly amountPence: number }>;

async function run(worker: Worker, allocated: Allocated, command: Command): Promise<ReadonlyArray<Reconciliation>> {
  const { api } = worker;
  switch (command.op) {
    case "collection_file":
      await send(api.recordCollectionFile(command.file));
      return [];
    case "bacs_return": {
      const [settled] = await worker.consume([command.event]);
      if (settled !== "ack") throw new Error("the Worker did not take a return");
      return [];
    }
    case "statement":
      await send(api.recordStatement(command.statement));
      return [];
    case "payer_returns":
      await send(api.recovery({ sun: command.sun, reference: command.reference }));
      return [];
    case "open_vrp":
      await send(api.openVrpConsent(command.request));
      return [];
    case "collect_vrp":
      // Refused when the debt or the consent is not here yet, is being paid, or the cap is reached.
      await send(api.collectByVrp(command.collection), [404, 409, 412]);
      return [];
    case "allocate": {
      // Refused when the cash or the debt is not here yet, the debt is being paid or paid, or the cash is spoken for.
      const reply = await api.allocateSuspense(command.allocation);
      await send(Promise.resolve(reply), [404, 409]);
      if (reply.ok) allocated.set(`${command.allocation.sun}/${command.allocation.debtId}`, { ...command.allocation, amountPence: reply.value.amountPence });
      return [];
    }
    case "bank_feed": {
      const lines = settledAtBank(worker, command.sun).map(({ key, amountPence, reference }): StatementLine => ({
        lineId: key,
        channel: "faster-payments",
        direction: "in",
        amountPence,
        reference,
      }));
      if (lines.length > 0) await send(api.recordStatement({ sun: command.sun, source: "fixture", lines }));
      return [];
    }
    case "time_passes":
      await worker.pass(command.ms);
      return [];
    case "close": {
      const unfinished = () => SUNS.some((sun) => rowsOf(worker, sun, "SELECT 1 FROM payments WHERE state IN ('offered', 'submitting')").length > 0);
      for (let pass = 0; pass < 60 && unfinished(); pass += 1) await worker.pass(MINUTE_MS);
      const reports: Array<Reconciliation> = [];
      for (const sun of SUNS) {
        await run(worker, allocated, { op: "bank_feed", sun });
        const reply = await api.reconciliation({ sun, on: DAY });
        if (!reply.ok) throw new Error(`the report answered ${reply.status}`);
        reports.push(reply.value);
      }
      return reports;
    }
  }
}

/** Two companies' busy morning: a file each, then returns, claims, payments, consents and stray cash. */
const generate: DstSuite<Command>["generate"] = (random) => {
  const commands: Array<DstCommand<Command>> = [];
  const add = (actor: string, message: Command) => commands.push({ actor, message });
  let ids = 0;
  for (const sun of SUNS) {
    const line = (amountPence: number, change: Partial<StatementLine>) =>
      add("statement", {
        op: "statement",
        statement: {
          sun,
          source: "fixture",
          lines: [{ lineId: `line-${(ids += 1)}`, channel: "bacs", direction: "in", reference: null, ...change, amountPence } as StatementLine],
        },
      });
    const customers = [1, 2].map((digit) => `STW-000123456${digit}`);
    const debts: Array<{ readonly debtId: string; readonly reference: string; readonly amountPence: number }> = [];
    const collect = ({ debtId, reference }: (typeof debts)[number]) => {
      const mandate = { mandateId: `mandate-${sun}`, maxPence: 1_000_000, serviceUserNumber: sun };
      add("collector", { op: "collect_vrp", collection: { mandate, debtId, consentId: `consent-${reference.slice(-4)}` } as VrpCollection });
    };
    const allocate = (lineId: string, debtId: string) =>
      add("finance", { op: "allocate", allocation: { sun, lineId, debtId, mandateId: `finance-${sun}` } });
    const total = random.int(100_000, 900_000);
    add("bureau", { op: "collection_file", file: { sun, source: "fixture", fileId: "file-1", totalPence: total } as CollectionFile });
    line(total, {});
    for (const reference of customers) {
      add("payer", {
        op: "open_vrp",
        request: {
          sun,
          reference,
          consentId: `consent-${reference.slice(-4)}`,
          validTo: "2027-12-31",
          maxPaymentPence: pence(DAY_CAP),
          periodicLimits: [
            { period: "day", alignment: "calendar", limitPence: pence(DAY_CAP) },
            { period: "month", alignment: "consent", limitPence: pence(MONTH_CAP) },
          ],
        },
      });
    }
    for (let i = 0; i < 12; i += 1) {
      const reference = random.pick(customers);
      const amountPence = random.pick([1_999, 3_250, 4_875]);
      const debt = random.pick(debts.length === 0 ? [undefined] : debts);
      const kind = random.pick(["unpaid", "unpaid", "claim", "stray", "transfer", "transfer", "mix-up", "vrp", "vrp", "payer", "feed", "time"] as const);
      if (kind === "unpaid" || kind === "claim") {
        // The ledger's payment keys use the start of an id, which a real one, a SHA-256, never shares.
        const eventId = (ids += 1).toString(16).padStart(4, "0").padEnd(64, "0");
        const common = { type: "bacs.return", version: 1, eventId, source: "fixture", sun, reference, effectiveOn: DAY, reasonCode: "0", amountPence, collectedOn: "2027-01-05" };
        const claim = kind === "claim";
        const payload = claim ? { ...common, reportType: "DDICA", reasonCode: "1" } : { ...common, reportType: "ARUDD", transactionCode: "17" };
        add("bureau", { op: "bacs_return", sun, event: { obj: "srn:obj:bacs/return-event#reconciled", payload } });
        line(amountPence, { channel: claim ? "indemnity" : "bacs", direction: "out" });
        if (!claim) debts.push({ debtId: eventId, reference, amountPence });
      } else if (kind === "transfer" && debt !== undefined) {
        // The payer pays by bank transfer, with or without the reference we match on.
        line(debt.amountPence, { channel: "faster-payments", reference: random.pick([STRAY, debt.reference]) });
        const lineId = `line-${ids}`;
        // Finance tries another debt as well, first or second.
        for (const { debtId } of random.pick([[debt], [debt, random.pick(debts)], [random.pick(debts), debt]])) allocate(lineId, debtId);
      } else if (kind === "stray") line(random.int(1, 5_000), { channel: "faster-payments", reference: STRAY });
      else if (kind === "vrp" && debt !== undefined) collect(debt);
      else if (kind === "mix-up" && debt !== undefined) {
        // Its bank takes an order and we are paid before we hear so. Finance sets that cash against a debt just like it.
        collect(debt);
        add("clock", { op: "time_passes", ms: 1_000 });
        add("statement", { op: "bank_feed", sun });
        const alike = debts.filter(({ reference: whose, amountPence: owed }) => whose === debt.reference && owed === debt.amountPence);
        allocate(`${debt.debtId.slice(0, 32)}-${random.pick([1, 2])}`, random.pick(alike).debtId);
      } else if (kind === "feed") add("statement", { op: "bank_feed", sun });
      else if (kind === "time") add("clock", { op: "time_passes", ms: random.pick([1_000, MINUTE_MS]) });
      else add("payer", { op: "payer_returns", sun, reference });
    }
  }
  commands.push({ actor: "finance", message: { op: "close" } });
  return commands;
};

/**
 * The real `CollectionsEntrypoint` and `PaymentLedger`, over SQLite, under a hostile day: messages arrive
 * late, twice and out of order, callers retry, and the bank loses answers and rejects payments. Every
 * check compares the ledger with what the messages and the bank's own record add up to.
 */
export function makeLedgerDstSuite(start: () => Worker = startWorker): DstSuite<Command, undefined, ReadonlyArray<Reconciliation>> {
  let worker: Worker;
  let allocated: Allocated;
  return {
    name: "open-trent-payments.payment-ledger-value-conservation",
    boot: () => undefined,
    // The kernel asks for storage once a run, so this is where a run's own Worker starts.
    storage: () => {
      worker = start();
      allocated = new Map();
      return makeMemoryDoStorage();
    },
    // The Worker's own transactions cannot be cut in half, so a crash here is a caller that never heard back.
    generate,
    *handle(_context, message) {
      if (message.op === "close") yield 60_000;
      return yield* dstAwait(run(worker, allocated, message));
    },
    invariants: {
      "one-payment-per-debt": () => {
        for (const sun of SUNS) {
          const paid = settledAtBank(worker, sun).map(({ key }) => key.slice(0, 32));
          if (new Set(paid).size !== paid.length) return `${sun}: the bank paid one debt twice`;
          const byTransfer = [...allocated.values()].filter((allocation) => allocation.sun === sun);
          if (byTransfer.some(({ debtId }) => paid.includes(debtId.slice(0, 32)))) return `${sun}: a debt was paid by its bank and by transfer`;
          if (new Set(byTransfer.map(({ lineId }) => lineId)).size !== byTransfer.length) return `${sun}: one transfer settled two debts`;
        }
        return true;
      },
      "vrp-cap-never-exceeded": () => {
        for (const sun of SUNS) {
          const spent = new Map<string, number>();
          for (const { route, bankConsentId, amountPence } of settledAtBank(worker, sun)) {
            if (route !== "vrp") continue;
            // A run lasts one UK day, so the day's cap is the tighter of the two.
            const total = (spent.get(bankConsentId) ?? 0) + amountPence;
            if (total > DAY_CAP) return `${sun}: the bank paid ${total}p under one consent in a day`;
            spent.set(bankConsentId, total);
          }
        }
        return true;
      },
    },
    settled: {
      "every-penny-accounted-for": ({ replies }) => {
        const delivered = [...new Map(replies.map(({ step, message }) => [step, message] as const)).values()];
        const reports = replies.flatMap((reply) => (reply.message.op === "close" && reply.status === "ok" ? [reply.value] : [])).at(-1) ?? [];
        for (const { sun, status, accounts, suspense, unposted } of reports) {
          const expected = { bank: 0, "bacs-clearing": 0, "open-banking-clearing": 0, "indemnity-due": 0, receivable: 0, indemnity: 0, suspense: 0 };
          for (const message of delivered) {
            if (message.op === "collection_file" && message.file.sun === sun) {
              expected["bacs-clearing"] += message.file.totalPence;
              expected.receivable -= message.file.totalPence;
            } else if (message.op === "bacs_return" && message.sun === sun) {
              const amount = Number(message.event.payload["amountPence"]);
              const claim = message.event.payload["reportType"] === "DDICA";
              expected[claim ? "indemnity" : "receivable"] += amount;
              expected[claim ? "indemnity-due" : "bacs-clearing"] -= amount;
            } else if (message.op === "statement" && message.statement.sun === sun) {
              for (const { channel, direction, amountPence } of message.statement.lines) {
                const amount = direction === "in" ? amountPence : 0 - amountPence;
                expected.bank += amount;
                expected[channel === "bacs" ? "bacs-clearing" : channel === "indemnity" ? "indemnity-due" : "suspense"] -= amount;
              }
            }
          }
          for (const { amountPence } of settledAtBank(worker, sun)) {
            expected.bank += amountPence;
            expected.receivable -= amountPence;
          }
          for (const { amountPence } of [...allocated.values()].filter((allocation) => allocation.sun === sun)) {
            expected.suspense += amountPence;
            expected.receivable -= amountPence;
          }
          for (const { account, closingPence } of accounts) {
            if (closingPence !== expected[account]) return `${sun} holds ${closingPence}p in ${account}, not ${expected[account]}p`;
          }
          const [raw] = rowsOf(worker, sun, "SELECT COALESCE(SUM(CASE WHEN debit = 'bank' THEN amount_pence WHEN credit = 'bank' THEN -amount_pence END), 0) AS cash FROM journal");
          if (Number(raw?.["cash"] ?? 0) !== expected.bank) return `${sun}: the report and the journal disagree on cash`;
          const clean = expected["bacs-clearing"] === 0 && expected.suspense === 0;
          if ((status === "reconciled") !== clean || (suspense.count === 0) !== (expected.suspense === 0)) return `${sun} was reported ${status}`;
          if (unposted !== 0) return `${sun} has ${unposted} movements missing from the journal`;
        }
        return true;
      },
    },
  };
}
