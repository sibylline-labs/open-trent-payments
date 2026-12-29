import { recordingQueue, storesFor } from "../../bacs-ingest/test/support.ts";
import { describe, expect, test } from "bun:test";
import type { KrakenPort } from "../src/port.ts";

const Effect = await import("effect/Effect");
const { Hera } = await import("@sibylline-labs/hera");
const { BacsReturnStore, default: ingest } = await import("../../bacs-ingest/src/index.ts");
const { KrakenEntrypoint, KrakenSyncStore, default: bridge, readSchedule } = await import("../src/index.ts");
const { default: gateway } = await import("../../gateway/src/index.ts");

type Call<A = void> = (...args: ReadonlyArray<unknown>) => Promise<A>;

/** The offline Bacs feed's own messages, as the ingest Worker puts them on the queue. */
async function returnMessages() {
  const queue = recordingQueue();
  const stores = storesFor(BacsReturnStore, { PAYMENT_EVENTS: queue });
  await (ingest.scheduled as Call)({}, { PAYMENT_EVENTS: queue }, { exports: { BacsReturnStore: stores.namespace }, waitUntil() {} });
  await stores.flush();
  return queue.sent;
}

function startBridge() {
  const { namespace } = storesFor(KrakenSyncStore);
  const ctx = { exports: { KrakenSyncStore: namespace }, waitUntil() {} };
  const settled: Array<string> = [];
  const consume = async (bodies: ReadonlyArray<unknown>) => {
    settled.length = 0;
    const messages = bodies.map((body, i) => ({
      id: `m${i}`,
      timestamp: new Date(0),
      attempts: 1,
      body,
      ack: () => void (settled[i] = "ack"),
      retry: () => void (settled[i] = "retry"),
    }));
    const all = (outcome: string) => () => void settled.fill(outcome);
    await (bridge.queue as Call)({ queue: "payment-events", messages, ackAll: all("ack"), retryAll: all("retry") }, {}, ctx);
    return [...settled];
  };
  const env = { KRAKEN: new KrakenEntrypoint(ctx as never, {} as never) };
  const get = async (path: string) => {
    const reply = await (gateway.fetch as Call<Response>)(new Request(`https://gateway.test${path}`), env, { waitUntil() {} });
    return { status: reply.status, body: (await reply.json()) as any };
  };
  return { consume, get, namespace };
}

describe("returns to schedule", () => {
  // admits: integration: report file, queue, store, scheme rules and public route must agree, whatever the queue repeats or reorders.
  test("shows each return on the customer's schedule through the gateway", async () => {
    const sent = await returnMessages();
    const { consume, get } = startBridge();
    const before = await get("/v1/kraken/schedules/A-1A2B3C4D");
    expect(before.body.data.instalments[1]).toMatchObject({ dueOn: "2027-01-05", status: "collected" });

    expect(await consume([...sent.toReversed(), ...sent])).toEqual(Array(sent.length * 2).fill("ack"));

    const { status, body } = await get("/v1/kraken/schedules/A-1A2B3C4D");
    expect(status).toBe(200);
    expect(body.data).toMatchObject({
      source: "fixture",
      brand: "severn-trent",
      serviceUserNumber: "990001",
      instruction: { reference: "STW-0001234567", status: "active", nextStep: "none" },
    });
    expect(body.data.instalments[1]).toEqual({
      dueOn: "2027-01-05",
      amountPence: 4875,
      display: "£48.75",
      status: "unpaid",
      representation: { presentOn: "2027-01-14", amountPence: 4875, transactionCode: "18", attempt: 1 },
    });

    const summary = async (account: string) => {
      const { data } = (await get(`/v1/kraken/schedules/${account}`)).body;
      return [data.brand, data.instruction.status, data.instruction.nextStep, data.instalments.map((i: any) => i.status[0]).join("")];
    };
    expect(await summary("A-2B3C4D5E")).toEqual(["severn-trent", "cancelled", "new_instruction", "cusss"]);
    expect(await summary("A-3C4D5E6F")).toEqual(["severn-trent", "rejected", "new_instruction", "sss"]);
    expect(await summary("A-4D5E6F7A")).toEqual(["severn-trent", "active", "none", "rrcsss"]);
    expect(await summary("A-5E6F7A8B")).toEqual(["hafren-dyfrdwy", "active", "none", "usss"]);
    expect(await summary("A-6F7A8B9C")).toEqual(["hafren-dyfrdwy", "suspended", "update_bank_details", "csss"]);
  });

  // admits: integration: both languages must name the account's own company, on either brand.
  test("carries the Guarantee in English and Welsh, and refuses bad accounts", async () => {
    const { get } = startBridge();
    for (const [account, company] of [["A-1A2B3C4D", "Severn Trent Water"], ["A-5E6F7A8B", "Hafren Dyfrdwy"]] as const) {
      const { notices } = (await get(`/v1/kraken/schedules/${account}`)).body.data;
      expect(notices.map((notice: any) => [notice.locale, notice.title])).toEqual([
        ["en-GB", "The Direct Debit Guarantee"],
        ["cy-GB", "Gwarant Debyd Uniongyrchol"],
      ]);
      expect(notices[0].paragraphs[1]).toContain(`${company} will notify you 10 working days`);
      expect(notices[1].paragraphs[1]).toContain(`bydd ${company} yn rhoi gwybod i chi 10 diwrnod gwaith`);
    }
    expect((await get("/v1/kraken/schedules/A-00000000")).status).toBe(404);
    expect((await get("/v1/kraken/schedules/1a2b3c4d")).status).toBe(400);
    expect((await get("/v1/kraken/other")).status).toBe(404);
  });

  // admits: integration: one message the bridge cannot take must go to the dead-letter queue alone.
  test("settles a bad message, or a live return with no live Kraken, by itself", async () => {
    const [first, second] = await returnMessages();
    const live = { ...second!, payload: { ...second!.payload, source: "live" } };
    expect(await startBridge().consume([{ obj: "nonsense" }, first, live])).toEqual(["retry", "ack", "retry"]);
  });

  // admits: integration: the route has no sign-in, so a real Kraken behind it must answer nothing.
  test("refuses to serve real accounts on the public route", async () => {
    let asked = false;
    const live: KrakenPort = {
      source: "live",
      readPlan: () => Effect.sync(() => void (asked = true)) as never,
      syncInstruction: () => Effect.void,
    };
    const reply = await Hera.rpcMethod({
      name: "read",
      service: "test",
      handler: () => readSchedule(live, "A-1A2B3C4D", startBridge().namespace.get as never),
    })();
    expect(reply).toMatchObject({ ok: false, status: 403 });
    expect(asked).toBe(false);
  });
});
