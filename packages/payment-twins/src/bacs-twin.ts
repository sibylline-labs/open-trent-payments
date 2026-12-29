import type { DoStorage, DstSuite } from "@sibylline-labs/hera/testing/dst";

export type BacsCollectionCommand =
  | { readonly op: "collect"; readonly instructionId: string; readonly amountPence: number }
  /** Ask Bacs again for a collection that came back unpaid. */
  | { readonly op: "represent"; readonly instructionId: string }
  /** The payer's bank returns one presentation unpaid, and the ARUDD report reaches the ledger. */
  | { readonly op: "arudd_return"; readonly instructionId: string; readonly presentation: number };

export interface BacsCollectionReply {
  readonly accepted: boolean;
  readonly netCollectedPence: number;
}

/** Broken ledgers, each with one mistake this proof has to catch. */
export const BACS_MUTANTS = [
  { name: "new-key-each-attempt", breaks: "A collection Bacs has not answered yet is sent again under a new key, so the payer is debited twice." },
  { name: "collects-again-while-live", breaks: "A collection is presented again without checking that the last one came back." },
  { name: "counts-return-twice", breaks: "The same ARUDD return, delivered twice, is taken off the ledger twice." },
] as const;
export type BacsMutant = (typeof BACS_MUTANTS)[number]["name"];

interface CollectionRow {
  readonly amountPence: number;
  /** How many times Bacs has been asked, this time included. */
  readonly presentation: number;
  readonly state: "submitting" | "collected" | "returned";
}

/** One debit as Bacs has it, whatever the ledger believes. */
interface BacsDebit {
  readonly instructionId: string;
  readonly amountPence: number;
  readonly returned: boolean;
}

const BACS = "bacs";
const NET = "netCollectedPence";
const debitKey = (instructionId: string, presentation: number) => `${instructionId}-${presentation}`;
const liveDebits = (storage: DoStorage) =>
  storage.list<BacsDebit>("debit:").flatMap(([, debit]) => (debit.returned ? [] : [debit]));

/**
 * A collections ledger and Bacs, each with its own record. A payer never has two live debits for one
 * instruction, and the ledger's net collections equal what Bacs holds, whatever crashes, repeats or
 * arrives out of order.
 */
export function makeBacsCollectionDstSuite(mutant?: BacsMutant): DstSuite<BacsCollectionCommand, undefined, BacsCollectionReply> {
  return {
    name: "open-trent-payments.bacs-no-double-debit",
    boot: () => undefined,
    generate: (random) => {
      const ids: string[] = [];
      return Array.from({ length: 24 }, (_, i) => {
        if (ids.length > 0 && random.chance(0.55)) {
          const instructionId = random.pick(ids);
          return random.chance(0.6)
            ? { actor: `payer-bank-${i % 3}`, message: { op: "arudd_return", instructionId, presentation: random.int(1, 2) } as const }
            : { actor: `kraken-batch-${i % 4}`, message: { op: "represent", instructionId } as const };
        }
        const instructionId = `ddi-${i}`;
        ids.push(instructionId);
        return { actor: `kraken-batch-${i % 4}`, message: { op: "collect", instructionId, amountPence: random.int(1500, 12500) } as const };
      });
    },
    handle: function* ({ storage, peer, step, attempt }, message) {
      const rowKey = `collection:${message.instructionId}`;
      const read = () => storage.get<CollectionRow>(rowKey);
      const net = () => storage.get<number>(NET) ?? 0;
      const reply = (accepted: boolean): BacsCollectionReply => ({ accepted, netCollectedPence: net() });
      const bacs = peer(BACS).storage;

      if (message.op === "arudd_return") {
        const { instructionId, presentation } = message;
        const key = `debit:${debitKey(instructionId, presentation)}`;
        const debit = bacs.get<BacsDebit>(key);
        if (debit === undefined) return reply(false);
        bacs.put(key, { ...debit, returned: true } satisfies BacsDebit);
        yield;
        const row = read();
        if (row?.presentation !== presentation) return reply(false);
        if (row.state === "returned" && mutant !== "counts-return-twice") return reply(false);
        // A return can overtake Bacs's answer to the submission, and then nothing was counted yet.
        if (row.state !== "submitting") storage.put(NET, net() - row.amountPence);
        storage.put(rowKey, { ...row, state: "returned" } satisfies CollectionRow);
        yield;
        return reply(true);
      }

      let row = read();
      if (message.op === "collect") {
        row ??= { amountPence: message.amountPence, presentation: 1, state: "submitting" };
      } else if (row?.state === "returned" || (row?.state === "collected" && mutant === "collects-again-while-live")) {
        row = { ...row, presentation: row.presentation + 1, state: "submitting" };
      }
      if (row?.state !== "submitting") return reply(false);
      // Claimed before Bacs is asked, so a retry finds the claim and asks again under the same key.
      storage.put(rowKey, row);
      yield;

      const { presentation, amountPence } = row;
      const key = debitKey(message.instructionId, presentation) + (mutant === "new-key-each-attempt" ? `-${step}-${attempt}` : "");
      if (bacs.get(`debit:${key}`) === undefined) {
        bacs.put(`debit:${key}`, { instructionId: message.instructionId, amountPence, returned: false } satisfies BacsDebit);
      }
      yield;

      const now = read();
      if (now?.state === "submitting" && now.presentation === presentation) {
        storage.put(NET, net() + amountPence);
        storage.put(rowKey, { ...now, state: "collected" } satisfies CollectionRow);
      }
      return reply(true);
    },
    invariants: {
      "payer-never-debited-twice": (world) => {
        const live = new Set<string>();
        for (const { instructionId } of liveDebits(world.node(BACS).storage)) {
          if (live.has(instructionId)) return `${instructionId} has two live debits`;
          live.add(instructionId);
        }
        return true;
      },
    },
    settled: {
      "ledger-agrees-with-bacs": (world) => {
        const net = world.node().storage.get<number>(NET) ?? 0;
        const held = liveDebits(world.node(BACS).storage).reduce((total, { amountPence }) => total + amountPence, 0);
        return net === held || `the ledger has ${net}p and Bacs has ${held}p`;
      },
    },
  };
}
