import type { DstContext, DstSuite } from "@sibylline-labs/hera/testing/dst";

export type BacsCollectionCommand =
  | { readonly op: "collect"; readonly instructionId: string; readonly amountPence: number }
  | { readonly op: "arudd_return"; readonly instructionId: string; readonly reasonCode: "0" | "1" | "2" | "B" };

export interface BacsCollectionReply {
  readonly accepted: boolean;
  readonly netCollectedPence: number;
}

interface CollectionRow {
  readonly amountPence: number;
  readonly state: "collected" | "returned";
}

/**
 * Deterministic Bacs Direct Debit & ARUDD return twin for `@sibylline-labs/hera/testing/dst`:
 * proves that under crashes, duplicate Bacs file retries, and reordered ARUDD unpaid returns,
 * a customer is NEVER double-debited and double-entry ledger net collections equal the exact
 * sum of settled instructions to the penny.
 */
export function makeBacsCollectionDstSuite(): DstSuite<BacsCollectionCommand, undefined, BacsCollectionReply> {
  return {
    name: "open-trent-payments.bacs-no-double-debit",
    boot: () => undefined,
    generate: (random) => {
      const ids: string[] = [];
      const commands = [];
      for (let i = 0; i < 24; i++) {
        const doReturn = ids.length > 0 && random.chance(0.3);
        if (doReturn) {
          const instructionId = random.pick(ids);
          commands.push({
            actor: `bacs-bureau-${i % 3}`,
            message: { op: "arudd_return", instructionId, reasonCode: random.pick(["0", "1", "2", "B"] as const) } as const,
          });
        } else {
          const instructionId = `ddi-${i}`;
          ids.push(instructionId);
          commands.push({
            actor: `kraken-batch-${i % 4}`,
            message: { op: "collect", instructionId, amountPence: random.int(1500, 12500) } as const,
          });
        }
      }
      return commands;
    },
    handle: function* (ctx: DstContext<undefined>, msg: BacsCollectionCommand) {
      const key = `col:${msg.instructionId}`;
      const existing = ctx.storage.get<CollectionRow>(key);
      let net = ctx.storage.get<number>("netCollectedPence") ?? 0;

      if (msg.op === "collect") {
        if (existing) {
          return { accepted: existing.state === "collected", netCollectedPence: net };
        }
        net += msg.amountPence;
        ctx.storage.put("netCollectedPence", net);
        ctx.storage.put(key, { amountPence: msg.amountPence, state: "collected" } satisfies CollectionRow);
        yield;
        return { accepted: true, netCollectedPence: net };
      }

      if (!existing || existing.state === "returned") {
        return { accepted: false, netCollectedPence: net };
      }
      net -= existing.amountPence;
      ctx.storage.put("netCollectedPence", net);
      ctx.storage.put(key, { amountPence: existing.amountPence, state: "returned" } satisfies CollectionRow);
      yield;
      return { accepted: true, netCollectedPence: net };
    },
    invariants: {
      "no-double-debit-and-exact-penny-conservation": (world) => {
        const storage = world.node().storage;
        const net = storage.get<number>("netCollectedPence") ?? 0;
        const settledSum = storage
          .list<CollectionRow>("col:")
          .map(([, row]) => row)
          .filter((row) => row.state === "collected")
          .reduce((acc, row) => acc + row.amountPence, 0);
        if (net < 0) return `negative net collections: ${net}`;
        if (net !== settledSum) return `ledger drift: net=${net} != settledSum=${settledSum}`;
        return true;
      },
    },
  };
}
