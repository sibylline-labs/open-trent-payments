import { HeraError, type HeraMigration, type HeraSyncTx } from "@sibylline-labs/hera";
import type { IsoDate, Pence } from "@open-trent-payments/payments-core";
import { type AccountDay, JOURNAL_ACCOUNTS, type JournalAccount, type Reconciliation, type StatementLine, type SuspenseItem } from "./contract.ts";

/**
 * One row is one movement of money: it debits one account and credits another by the same whole pence, so
 * an entry that does not balance cannot be stored. `clears` names the earlier entry this one accounts for,
 * and an entry can be accounted for once.
 */
export const JOURNAL_MIGRATION: HeraMigration = {
  version: 2,
  name: "journal",
  sql: `
    CREATE TABLE journal (
      id TEXT PRIMARY KEY,
      posted_on TEXT NOT NULL,
      kind TEXT NOT NULL,
      debit TEXT NOT NULL CHECK (debit IN ('bank', 'bacs-clearing', 'open-banking-clearing', 'indemnity-due', 'receivable', 'indemnity', 'suspense')),
      credit TEXT NOT NULL CHECK (credit IN ('bank', 'bacs-clearing', 'open-banking-clearing', 'indemnity-due', 'receivable', 'indemnity', 'suspense')),
      amount_pence INTEGER NOT NULL CHECK (typeof(amount_pence) = 'integer' AND amount_pence > 0),
      reference TEXT,
      clears TEXT REFERENCES journal (id),
      CHECK (debit <> credit)
    ) WITHOUT ROWID;
    CREATE INDEX journal_by_day ON journal (posted_on, debit, credit, amount_pence);
    CREATE INDEX journal_by_reference ON journal (reference, amount_pence) WHERE reference IS NOT NULL;
    CREATE UNIQUE INDEX journal_one_match ON journal (clears) WHERE clears IS NOT NULL;
    CREATE TRIGGER journal_no_update BEFORE UPDATE ON journal BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
    CREATE TRIGGER journal_no_delete BEFORE DELETE ON journal BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
  `,
};

type EntryKind = "file" | "return" | "indemnity" | "payment" | "allocation" | `statement-${StatementLine["channel"]}`;

interface Entry {
  readonly id: string;
  readonly kind: EntryKind;
  readonly debit: JournalAccount;
  readonly credit: JournalAccount;
  readonly amountPence: Pence;
  readonly reference: string | null;
  readonly clears?: string | undefined;
}

/**
 * Writes one entry on the day it is learned of, never the day it is about, so a finished day never changes.
 * Repeating an id writes nothing. Bacs can report an amount of zero, which moves nothing.
 */
const post = (tx: HeraSyncTx, on: IsoDate, { id, kind, debit, credit, amountPence, reference, clears }: Entry) =>
  tx.gen(function* () {
    if (amountPence === 0) return;
    yield* tx.exec(
      "INSERT INTO journal (id, posted_on, kind, debit, credit, amount_pence, reference, clears) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING",
      [id, on, kind, debit, credit, amountPence, reference, clears ?? null],
    );
  });

interface Money {
  readonly id: string;
  readonly reference: string;
  readonly amountPence: Pence;
}

/** A collection came back unpaid, so the customer owes it again. A re-presentation was collected again first, so its return counts too. */
export const postReturn = (tx: HeraSyncTx, on: IsoDate, { id, ...money }: Money) =>
  post(tx, on, { ...money, id: `return:${id}`, kind: "return", debit: "receivable", credit: "bacs-clearing" });

/** The payer's bank refunded them under the Guarantee. Bacs takes the money from us some days later. */
export const postIndemnity = (tx: HeraSyncTx, on: IsoDate, { id, ...money }: Money) =>
  post(tx, on, { ...money, id: `indemnity:${id}`, kind: "indemnity", debit: "indemnity", credit: "indemnity-due" });

const OPEN = "NOT EXISTS (SELECT 1 FROM journal c WHERE c.clears = o.id)";
const OLDEST = "ORDER BY o.posted_on, o.id LIMIT 1";
const UNBANKED_PAYMENT = `SELECT o.id FROM journal o WHERE o.reference = ? AND o.amount_pence = ? AND o.kind = 'payment' AND o.debit = 'open-banking-clearing' AND ${OPEN} ${OLDEST}`;
const UNEXPLAINED_CREDIT = `SELECT o.id FROM journal o WHERE o.reference = ? AND o.amount_pence = ? AND o.credit = 'suspense' AND ${OPEN} ${OLDEST}`;

const find = (tx: HeraSyncTx, query: string, reference: string | null, amountPence: Pence) =>
  tx.gen(function* () {
    if (reference === null) return undefined;
    const [found] = yield* tx.query<{ id: string }>(query, [reference, amountPence]);
    return found?.id;
  });

/** The payer's bank says it paid us. The cash can reach our own statement before we hear so, and then waits in suspense. */
export const postSettlement = (tx: HeraSyncTx, on: IsoDate, { id, ...money }: Money) =>
  tx.gen(function* () {
    const clears = yield* find(tx, UNEXPLAINED_CREDIT, money.reference, money.amountPence);
    const debit = clears === undefined ? "open-banking-clearing" : "suspense";
    yield* post(tx, on, { ...money, id: `payment:${id}`, kind: "payment", debit, credit: "receivable", clears });
  });

interface SuspenseCredit {
  readonly reference: string | null;
  readonly amountPence: Pence;
  /** The entry that has accounted for it since, if any. */
  readonly clearedBy: string | null;
  readonly clearedKind: EntryKind | null;
}

/** Cash that came in with nothing to explain it. */
export const findSuspenseCredit = (tx: HeraSyncTx, lineId: string) =>
  tx.gen(function* () {
    const [credit] = yield* tx.query<SuspenseCredit>(
      "SELECT o.reference, o.amount_pence AS amountPence, c.id AS clearedBy, c.kind AS clearedKind " +
        "FROM journal o LEFT JOIN journal c ON c.clears = o.id WHERE o.id = ? AND o.credit = 'suspense'",
      [`statement:${lineId}`],
    );
    return credit;
  });

/** A payment a person found in suspense, so its cash is already on our statement. */
export const postAllocation = (tx: HeraSyncTx, on: IsoDate, { id, ...money }: Money, lineId: string) =>
  post(tx, on, { ...money, id: `payment:${id}`, kind: "allocation", debit: "suspense", credit: "receivable", clears: `statement:${lineId}` });

/** Refuses an id that was already used for something else, and answers whether it was used for the same. */
const isRepeat = (tx: HeraSyncTx, { id, kind, amountPence, reference }: Omit<Entry, "debit" | "credit">, bankSide: "debit" | "credit" | null) =>
  tx.gen(function* () {
    const [known] = yield* tx.query<{ same: number }>(
      "SELECT kind = ? AND amount_pence = ? AND reference IS ? AND CASE 'bank' WHEN debit THEN 'debit' WHEN credit THEN 'credit' END IS ? AS same FROM journal WHERE id = ?",
      [kind, amountPence, reference, bankSide, id],
    );
    if (known !== undefined && !known.same) return yield* HeraError.conflict("This id is already in use for something else");
    return known !== undefined;
  });

/** Everyone in the file is taken to have paid. Those who did not come back as returns. */
export const postCollectionFile = (tx: HeraSyncTx, on: IsoDate, fileId: string, totalPence: Pence) =>
  tx.gen(function* () {
    const entry = { id: `file:${fileId}`, kind: "file", amountPence: totalPence, reference: null } as const;
    if (yield* isRepeat(tx, entry, null)) return;
    yield* post(tx, on, { ...entry, debit: "bacs-clearing", credit: "receivable" });
  });

const CLEARING = { bacs: "bacs-clearing", indemnity: "indemnity-due" } as const;

/** Records cash on our own bank statement against whatever was waiting for it, or in suspense. */
export const postStatementLine = (tx: HeraSyncTx, on: IsoDate, line: StatementLine) =>
  tx.gen(function* () {
    const { lineId, channel, direction, amountPence, reference } = line;
    const entry = { id: `statement:${lineId}`, kind: `statement-${channel}`, amountPence, reference } as const;
    const received = direction === "in";
    if (yield* isRepeat(tx, entry, received ? "debit" : "credit")) return;

    let other: JournalAccount = "suspense";
    let clears: string | undefined;
    if (channel === "bacs" || channel === "indemnity") {
      other = CLEARING[channel];
    } else if (!received) {
      clears = yield* find(tx, UNEXPLAINED_CREDIT, reference, amountPence);
    } else if (channel === "faster-payments") {
      clears = yield* find(tx, UNBANKED_PAYMENT, reference, amountPence);
      if (clears !== undefined) other = "open-banking-clearing";
    }
    yield* post(tx, on, { ...entry, clears, debit: received ? "bank" : other, credit: received ? other : "bank" });
  });

/** Debits count up and credits count down, over every entry up to and including the day. */
const ACCOUNT_DAYS = `
  SELECT account,
    SUM(CASE WHEN posted_on < ? THEN debit - credit ELSE 0 END) AS openingPence,
    SUM(CASE WHEN posted_on < ? THEN 0 ELSE debit END) AS debitsPence,
    SUM(CASE WHEN posted_on < ? THEN 0 ELSE credit END) AS creditsPence,
    SUM(debit - credit) AS closingPence
  FROM (
    SELECT posted_on, debit AS account, amount_pence AS debit, 0 AS credit FROM journal WHERE posted_on <= ?
    UNION ALL
    SELECT posted_on, credit, 0, amount_pence FROM journal WHERE posted_on <= ?
  ) GROUP BY account`;

const SUSPENSE_ITEMS = `
  SELECT substr(o.id, length('statement:') + 1) AS lineId, o.posted_on AS "on", o.reference, o.amount_pence AS amountPence,
    CASE o.debit WHEN 'bank' THEN 'in' ELSE 'out' END AS direction, COUNT(*) OVER () AS total
  FROM journal o
  WHERE o.posted_on <= ? AND o.kind <> 'payment' AND 'suspense' IN (o.debit, o.credit) AND o.clears IS NULL
    AND NOT EXISTS (SELECT 1 FROM journal c WHERE c.clears = o.id AND c.posted_on <= ?)
  ORDER BY o.posted_on, o.id LIMIT ?`;

/** Money the debts and payments tables know of and the journal does not. Anything but zero is a fault in this Worker. */
const UNPOSTED = `
  SELECT
    (SELECT COUNT(*) FROM payments p WHERE p.state = 'settled' AND NOT EXISTS (SELECT 1 FROM journal j WHERE j.id = 'payment:' || p.id)) +
    (SELECT COUNT(*) FROM debts d WHERE d.amount_pence > 0 AND NOT EXISTS (SELECT 1 FROM journal j WHERE j.id = 'return:' || d.id))
  AS unposted`;

/** Suspense items listed in one report, the oldest first. */
export const MAX_SUSPENSE_ITEMS = 100;

type Books = Pick<Reconciliation, "status" | "accounts" | "suspense" | "unposted">;

const untouched = (account: JournalAccount): AccountDay => ({ account, openingPence: 0, debitsPence: 0, creditsPence: 0, closingPence: 0 });

/** The books of a company nothing has happened to yet. */
export const EMPTY_BOOKS: Books = { status: "reconciled", accounts: JOURNAL_ACCOUNTS.map(untouched), suspense: { count: 0, oldest: [] }, unposted: 0 };

export const readBooks = (tx: HeraSyncTx, on: IsoDate) =>
  tx.gen(function* () {
    const days = yield* tx.query<AccountDay>(ACCOUNT_DAYS, [on, on, on, on, on]);
    const accounts = JOURNAL_ACCOUNTS.map((account) => days.find((day) => day.account === account) ?? untouched(account));
    const open = yield* tx.query<SuspenseItem & { total: number }>(SUSPENSE_ITEMS, [on, on, MAX_SUSPENSE_ITEMS]);
    const [{ unposted } = { unposted: 0 }] = yield* tx.query<{ unposted: number }>(UNPOSTED);
    const uncleared = accounts.some(({ account, closingPence }) => account.endsWith("-clearing") && closingPence !== 0);
    const books: Books = {
      status: uncleared || open.length > 0 || unposted > 0 ? "open" : "reconciled",
      accounts,
      suspense: { count: open[0]?.total ?? 0, oldest: open.map(({ total: _total, ...item }) => item) },
      unposted,
    };
    return books;
  });
