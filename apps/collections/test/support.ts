import { recordingQueue, storesFor } from "../../bacs-ingest/test/support.ts";
import type { OpenBankingTwin, TwinBehaviour } from "../src/twin.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { BacsReturnStore, default: ingest } = await import("../../bacs-ingest/src/index.ts");
const { SERVICE_USER_LIST } = await import("../../bacs-ingest/src/contract.ts");
const { CollectionsEntrypoint, default: worker, PaymentLedger } = await import("../src/index.ts");
const { makeOpenBankingTwin } = await import("../src/twin.ts");

type Call<A = void> = (...args: ReadonlyArray<unknown>) => Promise<A>;
export interface Message {
  readonly obj: string;
  readonly payload: Record<string, unknown>;
}

export const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.parse("2027-01-08T09:00:00Z");

/** The offline Bacs feed's own messages, as the ingest Worker publishes them. */
export async function bacsReturns(): Promise<ReadonlyArray<Message>> {
  const queue = recordingQueue();
  const stores = storesFor(BacsReturnStore, { PAYMENT_EVENTS: queue });
  await (ingest.scheduled as Call)({}, { PAYMENT_EVENTS: queue }, { exports: { BacsReturnStore: stores.namespace }, waitUntil() {} });
  await stores.flush();
  return queue.sent;
}

/** The collections Worker over in-memory ledgers, each brand with its own offline bank. */
export function startCollections(behaviour: Partial<TwinBehaviour> = {}, wrap: (bank: OpenBankingTwin) => OpenBankingTwin = (bank) => bank) {
  let now = START;
  const brands = SERVICE_USER_LIST.map(({ orgId }) => {
    const bank = wrap(makeOpenBankingTwin(behaviour, () => now));
    class Ledger extends PaymentLedger {
      protected override readonly bank = bank;
    }
    const harness = HeraTest.makeTestTenantDoHarness(Ledger as never, { orgId, initialTimeMs: START } as never);
    return { orgId, bank, harness };
  });
  const namespace = {
    jurisdiction: () => namespace,
    idFromName: (name: string) => name,
    get: (name: string) => brands.find(({ orgId }) => orgId === name)?.harness.instance,
  };
  const ctx = { exports: { PaymentLedger: namespace }, waitUntil() {} };
  const [severnTrent, hafrenDyfrdwy] = brands as [(typeof brands)[0], (typeof brands)[0]];

  const queryOf = (brand: (typeof brands)[0]) => (sql: string) => brand.harness.sqliteDb.prepare(sql).all() as ReadonlyArray<Record<string, unknown>>;

  return {
    api: new CollectionsEntrypoint(ctx as never, {} as never),
    severnTrent: severnTrent.bank,
    hafrenDyfrdwy: hafrenDyfrdwy.bank,
    severnTrentLedger: severnTrent.harness.instance as InstanceType<typeof PaymentLedger>,
    /** Hands messages to the queue consumer and answers what became of each. */
    consume: async (bodies: ReadonlyArray<unknown>) => {
      const settled: Array<string> = [];
      const messages = bodies.map((body, i) => ({
        id: `m${i}`,
        timestamp: new Date(now),
        attempts: 1,
        body,
        ack: () => void (settled[i] = "ack"),
        retry: () => void (settled[i] = "retry"),
      }));
      await (worker.queue as Call)({ queue: "collection-returns", messages, ackAll() {}, retryAll() {} }, {}, ctx);
      return settled;
    },
    /** Moves the clock and runs nothing. */
    wait: (ms: number) => {
      now += ms;
      for (const { harness } of brands) harness.setClock(now);
    },
    /** Moves the clock and lets everything that has fallen due run. */
    pass: async (ms = 0) => {
      now += ms;
      for (const { harness } of brands) {
        harness.setClock(now);
        await harness.triggerAlarm();
      }
    },
    /** Each brand's bank, and its ledger's own tables. */
    brands: {
      "990001": { bank: severnTrent.bank, query: queryOf(severnTrent) },
      "990002": { bank: hafrenDyfrdwy.bank, query: queryOf(hafrenDyfrdwy) },
    },
    /** Severn Trent's debts, payments and queued bank calls, row by row. */
    rows: () =>
      ["debts", "payments", "_hera_operations"].map((table) => severnTrent.harness.sqliteDb.prepare(`SELECT * FROM ${table}`).all()),
  };
}
