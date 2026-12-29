import type { DoStorage, DstCommand, DstRandom, DstSuite } from "@sibylline-labs/hera/testing/dst";

export type ReconciliationCommand =
  | { readonly op: "collection_file" | "arudd_return" | "indemnity_claim"; readonly id: string; readonly amountPence: number }
  /** The payer's bank says an open banking payment has settled. */
  | { readonly op: "payment_settled"; readonly id: string; readonly amountPence: number; readonly reference: string }
  /** One line of our own bank statement. */
  | {
      readonly op: "statement_line";
      readonly id: string;
      readonly amountPence: number;
      readonly channel: "bacs" | "indemnity" | "faster-payments";
      readonly direction: "in" | "out";
      readonly reference: string;
    };

export interface ReconciliationReply {
  readonly posted: boolean;
}

/** Broken ledgers, each with one mistake this proof has to catch. */
export const RECONCILIATION_MUTANTS = [
  { name: "posts-one-side-at-a-time", breaks: "The debit and the credit are written separately, so a crash between them loses money." },
  { name: "posts-repeats-again", breaks: "A message delivered twice is posted twice." },
  { name: "leaves-early-cash-in-suspense", breaks: "Cash that arrives before the news of its payment is never matched to it." },
] as const;
export type ReconciliationMutant = (typeof RECONCILIATION_MUTANTS)[number]["name"];

type Account = "bank" | "bacs-clearing" | "open-banking-clearing" | "indemnity-due" | "receivable" | "indemnity" | "suspense";

interface Entry {
  readonly debit: Account;
  readonly credit: Account;
  readonly amountPence: number;
  readonly reference: string | null;
  /** Whether a later entry has accounted for this one. */
  readonly matched: boolean;
}

/** The test Service User Numbers of the two companies. Each has books of its own. */
const SERVICE_USERS = ["990001", "990002"] as const;
const STRAY = "UNKNOWN PAYER";

function workload(random: DstRandom): ReadonlyArray<DstCommand<ReconciliationCommand>> {
  const commands: DstCommand<ReconciliationCommand>[] = [];
  for (const node of SERVICE_USERS) {
    const send = (actor: string, message: ReconciliationCommand) => commands.push({ actor, node, message });
    const line = (id: string, amountPence: number, channel: "bacs" | "indemnity" | "faster-payments", direction: "in" | "out", reference = "BACS") =>
      send("bank-statement", { op: "statement_line", id, amountPence, channel, direction, reference });
    const file = random.int(50_000, 900_000);
    send("bureau", { op: "collection_file", id: "file", amountPence: file });
    line("file", file, "bacs", "in");
    for (let i = 0; i < 7; i++) {
      const id = `${i}`;
      const amountPence = random.int(1, 12_500);
      const kind = random.pick(["return", "indemnity", "payment", "payment", "stray"] as const);
      if (kind === "return") {
        send("bureau", { op: "arudd_return", id, amountPence });
        line(id, amountPence, "bacs", "out");
      } else if (kind === "indemnity") {
        send("bureau", { op: "indemnity_claim", id, amountPence });
        line(id, amountPence, "indemnity", "out");
      } else if (kind === "payment") {
        // Few references and one amount each, so that payments have to be told apart one for one.
        const customer = random.int(1, 2);
        const payment = { id, amountPence: customer * 1_999, reference: `STW-000000000${customer}` };
        const news = () => send("payer-bank", { op: "payment_settled", ...payment });
        const cash = () => line(id, payment.amountPence, "faster-payments", "in", payment.reference);
        for (const step of random.chance(0.5) ? [news, cash] : [cash, news]) step();
      } else {
        line(id, amountPence, "faster-payments", "in", STRAY);
      }
    }
  }
  return commands;
}

/** What really happened to one company, message by message, whatever its ledger believes. */
const factsOf = (serviceUser: string) => `${serviceUser}-facts`;

const balance = (storage: DoStorage, account: Account) => storage.get<number>(`balance:${account}`) ?? 0;
const move = (storage: DoStorage, account: Account, by: number) => storage.put(`balance:${account}`, balance(storage, account) + by);

/** An entry for the same reference and amount that nothing has accounted for yet. */
const findOpen = (storage: DoStorage, side: "debit" | "credit", account: Account, { amountPence, reference }: { readonly amountPence: number; readonly reference: string }) =>
  storage
    .list<Entry>("entry:")
    .find(([, entry]) => !entry.matched && entry[side] === account && entry.amountPence === amountPence && entry.reference === reference);

/** Which accounts a message moves money between, and the earlier entry it accounts for, if any. */
function postingFor(storage: DoStorage, message: ReconciliationCommand, mutant: ReconciliationMutant | undefined) {
  switch (message.op) {
    case "collection_file":
      return { debit: "bacs-clearing", credit: "receivable" } as const;
    case "arudd_return":
      return { debit: "receivable", credit: "bacs-clearing" } as const;
    case "indemnity_claim":
      return { debit: "indemnity", credit: "indemnity-due" } as const;
    case "payment_settled": {
      const early = mutant === "leaves-early-cash-in-suspense" ? undefined : findOpen(storage, "credit", "suspense", message);
      return { debit: early === undefined ? "open-banking-clearing" : "suspense", credit: "receivable", clears: early } as const;
    }
    case "statement_line": {
      const { channel, direction } = message;
      let other: Account = channel === "bacs" ? "bacs-clearing" : "indemnity-due";
      let clears: ReturnType<typeof findOpen>;
      if (channel === "faster-payments") {
        clears = findOpen(storage, "debit", "open-banking-clearing", message);
        other = clears === undefined ? "suspense" : "open-banking-clearing";
      }
      return direction === "in" ? { debit: "bank" as const, credit: other, clears } : { debit: other, credit: "bank" as const, clears };
    }
  }
}

/**
 * Works out from scratch what each account should hold once every message is in, in whatever order they came.
 * Payments and cash with the same reference and amount pair off, and only the surplus of either is left over.
 */
function recount(facts: ReadonlyArray<ReconciliationCommand>): Readonly<Record<Account, number>> {
  const total = (counts: (fact: ReconciliationCommand) => boolean) =>
    facts.reduce((sum, fact) => (counts(fact) ? sum + fact.amountPence : sum), 0);
  const news = (op: ReconciliationCommand["op"]) => total((fact) => fact.op === op);
  const cash = (channel?: string) => {
    const lines = (direction: string) =>
      total((fact) => fact.op === "statement_line" && fact.direction === direction && fact.channel === (channel ?? fact.channel));
    return lines("in") - lines("out");
  };

  const surplus = new Map<string, { readonly amountPence: number; readonly payments: number }>();
  for (const fact of facts) {
    if (fact.op !== "payment_settled" && !(fact.op === "statement_line" && fact.channel === "faster-payments")) continue;
    const key = `${fact.reference}|${fact.amountPence}`;
    const payments = (surplus.get(key)?.payments ?? 0) + (fact.op === "payment_settled" ? 1 : -1);
    surplus.set(key, { amountPence: fact.amountPence, payments });
  }
  const left = [...surplus.values()].map(({ amountPence, payments }) => amountPence * payments);

  return {
    bank: cash(),
    "bacs-clearing": news("collection_file") - news("arudd_return") - cash("bacs"),
    "open-banking-clearing": left.reduce((sum, pence) => sum + Math.max(pence, 0), 0),
    "indemnity-due": 0 - news("indemnity_claim") - cash("indemnity"),
    receivable: news("arudd_return") - news("collection_file") - news("payment_settled"),
    indemnity: news("indemnity_claim"),
    suspense: left.reduce((sum, pence) => sum + Math.min(pence, 0), 0),
  };
}

/**
 * The double-entry books of both companies. Collections, returns, refunds, payments and cash arrive late,
 * twice, out of order and through crashes, and every account still ends at what a recount from scratch
 * gives: each penny on the bank statement is in the books once, and suspense holds only what nothing explains.
 */
export function makeReconciliationDstSuite(mutant?: ReconciliationMutant): DstSuite<ReconciliationCommand, undefined, ReconciliationReply> {
  return {
    name: "open-trent-payments.reconciliation-exact-penny-conservation",
    boot: () => undefined,
    generate: workload,
    handle: function* ({ name, storage, peer }, message) {
      const { op, id, amountPence } = message;
      peer(factsOf(name)).storage.put(`fact:${op}:${id}`, message);
      yield;

      const key = `entry:${op}:${id}`;
      if (storage.get(key) !== undefined && mutant !== "posts-repeats-again") return { posted: false };
      const { debit, credit, clears } = { clears: undefined, ...postingFor(storage, message, mutant) };
      move(storage, debit, amountPence);
      if (mutant === "posts-one-side-at-a-time") yield;
      move(storage, credit, 0 - amountPence);
      if (clears !== undefined) storage.put(clears[0], { ...clears[1], matched: true } satisfies Entry);
      const reference = "reference" in message ? message.reference : null;
      storage.put(key, { debit, credit, amountPence, reference, matched: clears !== undefined } satisfies Entry);
      yield;
      return { posted: true };
    },
    invariants: {
      "debits-equal-credits": (world) => {
        for (const serviceUser of SERVICE_USERS) {
          const balances = world.node(serviceUser).storage.list<number>("balance:");
          if (!balances.every(([, pence]) => Number.isSafeInteger(pence))) return `${serviceUser} holds a fraction of a penny`;
          const difference = balances.reduce((total, [, pence]) => total + pence, 0);
          if (difference !== 0) return `${serviceUser} is out of balance by ${difference}p`;
        }
        return true;
      },
    },
    settled: {
      "every-penny-accounted-for": (world) => {
        for (const serviceUser of SERVICE_USERS) {
          const { storage } = world.node(serviceUser);
          const facts = world.node(factsOf(serviceUser)).storage.list<ReconciliationCommand>("fact:").map(([, fact]) => fact);
          for (const [account, expected] of Object.entries(recount(facts)) as ReadonlyArray<[Account, number]>) {
            const held = balance(storage, account);
            if (held !== expected) return `${serviceUser} holds ${held}p in ${account}, not ${expected}p`;
          }
        }
        return true;
      },
    },
  };
}
