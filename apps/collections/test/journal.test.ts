import { bacsReturns, DAY_MS, type Message, startCollections } from "./support.ts";
import { describe, expect, test } from "bun:test";
import type { BankStatement, CollectionFile, Reconciliation, StatementLine, SuspenseAllocation } from "../src/contract.ts";

const SUN = "990001";
const REFERENCE = "STW-0001234567";
const AMOUNT = 4875;
const TODAY = "2027-01-08";

const messages = await bacsReturns();
const unpaid = messages.find(({ payload }) => payload["reference"] === REFERENCE)!;
const event = (digit: string, change: Record<string, unknown> = {}): Message => ({
  ...unpaid,
  payload: { ...unpaid.payload, eventId: digit.repeat(64), ...change },
});

type Worker = ReturnType<typeof startCollections>;
const file = (fileId: string, totalPence: number) => ({ sun: SUN, source: "fixture", fileId, totalPence }) as CollectionFile;
const line = (lineId: string, amountPence: number, change: Partial<StatementLine> = {}) =>
  ({ lineId, amountPence, channel: "faster-payments", direction: "in", reference: REFERENCE, ...change }) as StatementLine;
const statement = (...lines: ReadonlyArray<StatementLine>) => ({ sun: SUN, source: "fixture", lines }) as BankStatement;

async function books(worker: Worker, on = TODAY, sun: "990001" | "990002" = SUN): Promise<Reconciliation> {
  const reply = await worker.api.reconciliation({ sun, on });
  if (!reply.ok) throw new Error(`reconciliation answered ${reply.status}`);
  return reply.value;
}
const closing = ({ accounts }: Reconciliation) =>
  Object.fromEntries(accounts.filter(({ closingPence }) => closingPence !== 0).map(({ account, closingPence }) => [account, closingPence]));

/** Pays the debt by link, up to the bank saying it settled. */
async function settle(worker: Worker) {
  await worker.pass();
  await worker.api.recovery({ sun: SUN, reference: REFERENCE });
  await worker.pass();
  await worker.pass(60_000);
}

describe("reconciling a day", () => {
  // admits: boundary-io: a caller's extra key must be refused at every level of a money request, never dropped.
  test("refuses an undeclared key in a request, and records nothing", async () => {
    const worker = startCollections();
    const extra = { feePence: 1 };
    const refused = { ok: false, status: 400 };
    expect(await worker.api.recordCollectionFile({ ...file("STW001", 500), ...extra })).toMatchObject(refused);
    expect(await worker.api.recordStatement(statement({ ...line("1", 500), ...extra }))).toMatchObject(refused);
    expect(closing(await books(worker))).toEqual({});
  });

  // admits: integration: every source of money has to meet in one set of books, per company, to the penny.
  test("closes once collections, returns and payments are all on the statement, and never changes a finished day", async () => {
    const worker = startCollections();
    expect(await books(worker)).toMatchObject({ source: "fixture", status: "reconciled", suspense: { count: 0 } });

    expect(await worker.api.recordCollectionFile(file("STW001", 1_000_000))).toMatchObject({ ok: true });
    await worker.consume([unpaid, unpaid]);
    await settle(worker);
    expect(closing(await books(worker))).toEqual({ "bacs-clearing": 995_125, "open-banking-clearing": AMOUNT, receivable: -1_000_000 });
    expect((await books(worker)).status).toBe("open");

    await worker.api.recordStatement(
      statement(line("1", 1_000_000, { channel: "bacs", reference: null }), line("2", AMOUNT, { channel: "bacs", direction: "out" }), line("3", AMOUNT)),
    );
    const day = await books(worker);
    expect(day).toMatchObject({ status: "reconciled", unposted: 0 });
    expect(closing(day)).toEqual({ bank: 1_000_000, receivable: -1_000_000 });
    expect(closing(await books(worker, TODAY, "990002"))).toEqual({});

    await worker.pass(DAY_MS);
    await worker.api.recordStatement(statement(line("4", 700, { reference: "WHO KNOWS" })));
    expect(await books(worker)).toEqual(day);
    const next = await books(worker, "2027-01-09");
    expect(next.accounts.find(({ account }) => account === "bank")).toEqual({
      account: "bank",
      openingPence: 1_000_000,
      debitsPence: 700,
      creditsPence: 0,
      closingPence: 1_000_700,
    });
    expect(await worker.api.reconciliation({ sun: SUN, on: "2027-01-10" })).toMatchObject({ ok: false, status: 400 });
  });

  // admits: integration: our bank can show the cash before the payer's bank says it paid, and two equal payments must each find their own.
  test("matches cash that arrives before the news of its payment, one for one", async () => {
    const worker = startCollections();
    await worker.consume([event("a"), event("b")]);
    await worker.api.recordStatement(statement(line("early", AMOUNT)));
    expect((await books(worker)).suspense).toEqual({
      count: 1,
      oldest: [{ lineId: "early", on: TODAY, direction: "in", amountPence: AMOUNT as never, reference: REFERENCE }],
    });

    await settle(worker);
    expect(worker.severnTrent.payments.size).toBe(2);
    expect(await books(worker)).toMatchObject({ suspense: { count: 0 } });
    expect(closing(await books(worker))["open-banking-clearing"]).toBe(AMOUNT);
    await worker.api.recordStatement(statement(line("late", AMOUNT), line("extra", AMOUNT)));
    expect(closing(await books(worker))).toMatchObject({ bank: 3 * AMOUNT, suspense: 0 - AMOUNT });
    expect((await books(worker)).suspense.oldest.map(({ lineId }) => lineId)).toEqual(["extra"]);
  });

  // admits: integration: money sent back to a stranger has to leave suspense, or it is listed for ever.
  test("clears unexplained cash when it is sent back, and shows a finished day as it was", async () => {
    const worker = startCollections();
    const stray = { reference: "WRONG PAYEE" };
    await worker.api.recordStatement(statement(line("in", 250, stray)));
    await worker.pass(DAY_MS);
    await worker.api.recordStatement(statement(line("back", 250, { ...stray, direction: "out" })));
    expect(await books(worker, "2027-01-09")).toMatchObject({ status: "reconciled", suspense: { count: 0 } });
    expect(await books(worker)).toMatchObject({ status: "open", suspense: { count: 1 } });
  });

  // admits: integration: a refund under the Guarantee is owed to Bacs for days, which is not a difference to chase.
  test("holds an indemnity claim until Bacs takes it", async () => {
    const worker = startCollections();
    const claim = messages.filter(({ payload }) => payload["reportType"] === "DDICA");
    await worker.consume([...claim, ...claim]);
    expect(await books(worker)).toMatchObject({ status: "reconciled" });
    expect(closing(await books(worker))).toEqual({ indemnity: 8450, "indemnity-due": -8450 });
    await worker.api.recordStatement(statement(line("ddica", 8450, { channel: "indemnity", direction: "out" })));
    expect(closing(await books(worker))).toEqual({ indemnity: 8450, bank: -8450 });
  });
});

const allocation = (lineId: string, debt: string, change: Partial<SuspenseAllocation> = {}): SuspenseAllocation => ({
  sun: SUN,
  lineId,
  debtId: debt.repeat(64),
  mandateId: "finance-1",
  ...change,
});

describe("setting suspense against a debt", () => {
  // admits: integration: a customer who paid by transfer must stop owing, and their open link must stop working, in one step.
  test("settles the debt, clears suspense and ends the link, once", async () => {
    let approved = false;
    const worker = startCollections({ paymentConsent: () => (approved ? "AUTH" : "AWAU") });
    await worker.consume([event("a")]);
    await worker.pass();
    await worker.api.recordStatement(statement(line("transfer", AMOUNT, { reference: "MRS JONES" })));

    const settled = { ok: true, value: { status: "settled", routes: [], link: null } };
    expect(await worker.api.allocateSuspense(allocation("transfer", "a"))).toMatchObject(settled);
    expect(await worker.api.allocateSuspense(allocation("transfer", "a"))).toMatchObject(settled);
    expect(worker.brands[SUN].query("SELECT kind, debit, credit, amount_pence, reference, clears FROM journal WHERE clears IS NOT NULL")).toEqual([
      { kind: "allocation", debit: "suspense", credit: "receivable", amount_pence: AMOUNT, reference: REFERENCE, clears: "statement:transfer" },
    ]);
    expect(await books(worker)).toMatchObject({ suspense: { count: 0 }, unposted: 0 });
    expect(closing(await books(worker))).toEqual({ bank: AMOUNT, "bacs-clearing": 0 - AMOUNT });

    // The payer approves the old link after all.
    approved = true;
    await settle(worker);
    expect(worker.severnTrent.payments.size).toBe(0);
  });

  // admits: integration: each of these would settle a debt with money that is not there, or that another debt has had.
  test("refuses a debt that is being paid or is paid, and cash that is spoken for", async () => {
    let settles = false;
    const worker = startCollections({
      paymentConsent: (id) => (id.includes("a".repeat(32)) ? "AUTH" : "AWAU"),
      settle: () => (settles ? "ACSC" : "PDNG"),
    });
    const refused = async (attempt: SuspenseAllocation, status: number) =>
      expect(await worker.api.allocateSuspense(attempt)).toMatchObject({ ok: false, status });
    await refused(allocation("none", "a"), 404);
    await worker.consume([event("a"), event("b"), event("c", { amountPence: 100 })]);
    await settle(worker);
    await worker.api.recordStatement(
      statement(line("own", AMOUNT), line("stray", AMOUNT, { reference: null }), line("sent", AMOUNT, { reference: "ELSEWHERE", direction: "out" })),
    );
    await refused(allocation("stray", "a"), 409);
    // The payment in progress has the same reference and amount, so this may be its cash.
    await refused(allocation("own", "b"), 409);
    await refused(allocation("stray", "c"), 409);
    await refused(allocation("sent", "b"), 404);
    await refused(allocation("none", "b"), 404);
    await refused(allocation("stray", "d"), 404);

    settles = true;
    await worker.pass(60_000);
    await refused(allocation("own", "a"), 409);
    await refused(allocation("own", "b"), 409);
    await refused(allocation("stray", "a"), 409);
    expect(await worker.api.allocateSuspense(allocation("stray", "b"))).toMatchObject({ ok: true });
    await refused(allocation("stray", "a"), 409);
    expect(await worker.severnTrentLedger.allocateSuspense(allocation("stray", "b", { sun: "990002" }))).toMatchObject({ ok: false, status: 403 });
    expect(closing(await books(worker))).toMatchObject({ receivable: 100, suspense: AMOUNT });
  });
});

describe("what the books refuse", () => {
  // admits: integration: a statement half recorded, or recorded twice, is worse than one refused.
  test("takes a repeat once, and refuses a reused id with everything sent beside it", async () => {
    const worker = startCollections();
    const sent = statement(line("1", 500, { channel: "bacs" }));
    expect(await worker.api.recordStatement(sent)).toMatchObject({ ok: true });
    expect(await worker.api.recordStatement(sent)).toMatchObject({ ok: true });
    for (const change of [{ amountPence: 501 as never }, { direction: "out" }, { channel: "other" }, { reference: null }] as const) {
      const clash = statement(line("2", 900), { ...sent.lines[0]!, ...change });
      expect(await worker.api.recordStatement(clash)).toMatchObject({ ok: false, status: 409 });
    }
    expect(closing(await books(worker))).toEqual({ bank: 500, "bacs-clearing": -500 });

    await worker.api.recordCollectionFile(file("STW001", 500));
    await worker.api.recordCollectionFile(file("STW001", 500));
    expect(await worker.api.recordCollectionFile(file("STW001", 600))).toMatchObject({ ok: false, status: 409 });
    expect((await books(worker)).status).toBe("reconciled");
  });

  // admits: integration: an invented bank statement must not enter real books, nor one company's cash the other's.
  test("refuses another source and another company", async () => {
    const worker = startCollections();
    expect(await worker.api.recordStatement({ ...statement(line("1", 1)), source: "live" })).toMatchObject({ ok: false, status: 409 });
    expect(await worker.severnTrentLedger.recordCollectionFile({ ...file("HD001", 1), sun: "990002" })).toMatchObject({ ok: false, status: 403 });
    expect(await worker.severnTrentLedger.reconciliation({ sun: "990002", on: TODAY })).toMatchObject({ ok: false, status: 403 });
  });

  // admits: boundary-io: only SQLite can show that it refuses to rewrite history or hold part of a penny.
  test.each([
    "UPDATE journal SET amount_pence = 1",
    "DELETE FROM journal",
    "INSERT INTO journal (id, posted_on, kind, debit, credit, amount_pence) VALUES ('x', '2027-01-08', 'file', 'bank', 'suspense', 0.5)",
    "INSERT INTO journal (id, posted_on, kind, debit, credit, amount_pence) VALUES ('x', '2027-01-08', 'file', 'bank', 'bank', 1)",
  ])("the database refuses: %s", async (sql) => {
    const worker = startCollections();
    await worker.api.recordCollectionFile(file("STW001", 500));
    expect(() => worker.brands[SUN].query(sql)).toThrow();
  });
});
