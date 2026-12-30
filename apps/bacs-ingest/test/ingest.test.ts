import { recordingQueue, storesFor } from "./support.ts";
import { describe, expect, test } from "bun:test";
import type { BacsBureauPort } from "../src/bureau.ts";
import { FIXTURE_REPORTS } from "../src/fixture.ts";
import type { RawBacsReport } from "../src/reports.ts";

const Effect = await import("effect/Effect");
const { Hera } = await import("@sibylline-labs/hera");
const { ingestReports, makeLogger } = await import("../src/events.ts");
const { openBureau } = await import("../src/bureau.ts");
const { BacsReturnStore } = await import("../src/store.ts");
const { BacsIngestEntrypoint, default: worker } = await import("../src/index.ts");

const TOKEN = "bureau-token-abc123";
const run = <A>(effect: unknown) =>
  Hera.rpcMethod({ name: "run", service: "test", handler: () => effect as never })() as Promise<{ ok: boolean; status?: number; value?: A }>;

function pipeline() {
  const queue = recordingQueue();
  const collections = recordingQueue();
  const stores = storesFor(BacsReturnStore, { PAYMENT_EVENTS: queue, COLLECTION_RETURNS: collections });
  const deliver = async (reports: ReadonlyArray<RawBacsReport>) => {
    const bureau: BacsBureauPort = { source: "fixture", listReports: () => Effect.succeed(reports) };
    const result = await run(ingestReports(bureau, stores.namespace.get as never, makeLogger(() => {})));
    await stores.flush();
    return result.value;
  };
  return { queue, collections, stores, deliver };
}

describe("return events", () => {
  // admits: integration: the same report arrives again, reformatted or beside new advices, and only new advices may be published.
  test("publishes each advice once however often its report is delivered", async () => {
    const { queue, deliver } = pipeline();
    expect(await deliver(FIXTURE_REPORTS)).toEqual({ added: 8, repeated: 0, failed: 0 });
    const reformatted = FIXTURE_REPORTS.map((report) => ({ ...report, fileName: "again.xml", xml: report.xml.replaceAll(/>\s+</g, "><") }));
    expect(await deliver(reformatted)).toEqual({ added: 0, repeated: 8, failed: 0 });
    // admits: boundary-io: an id that moves republishes returns already sent, and no type holds a hash.
    const arudd = queue.sent.filter(({ payload }) => payload["reportType"] === "ARUDD");
    expect(arudd.map(({ payload }) => payload["eventId"]).toSorted()).toEqual([
      "241cb37df159936070580f8b1fe80709e0aecd609257943964047f62fcde9882",
      "aa029e95bebf45447ae24f174197e1446b08e35f78f03b9672687343962ed95f",
      "f333c2cac4c7a4935d68e1935941101c79dce43362f6aa5346cfa843d2d8dd79",
    ]);

    const [first] = FIXTURE_REPORTS;
    const later = { ...first!, xml: first!.xml.replace('adviceNumber="101"', 'adviceNumber="109"') };
    expect(await deliver([later])).toEqual({ added: 2, repeated: 0, failed: 0 });
    expect(new Set(queue.sent.map(({ payload }) => payload["eventId"])).size).toBe(10);
    expect(queue.sent).toHaveLength(10);
    expect(queue.sent[0]).toMatchObject({ obj: "srn:obj:bacs/return-event#reconciled", payload: { source: "fixture" } });
  });

  // admits: integration: a queue that is down must neither lose its returns nor hold up the other queue's.
  test.each(["queue", "collections"] as const)("sends each return to both queues while %s is down", async (name) => {
    const pipes = pipeline();
    const down = pipes[name];
    const up = name === "queue" ? pipes.collections : pipes.queue;
    const send = down.sendBatch;
    down.sendBatch = async () => {
      throw new Error("queue is down");
    };
    await pipes.deliver(FIXTURE_REPORTS);
    expect([up.sent.length, down.sent.length]).toEqual([8, 0]);
    // A report arriving while the first is still backing off must not queue behind it.
    const [first] = FIXTURE_REPORTS;
    await pipes.deliver([{ ...first!, xml: first!.xml.replace('adviceNumber="101"', 'adviceNumber="109"') }]);
    expect([up.sent.length, down.sent.length]).toEqual([10, 0]);
    down.sendBatch = send;
    await pipes.stores.advance(600_000);
    await pipes.deliver(FIXTURE_REPORTS);
    expect([up.sent.length, down.sent.length]).toEqual([10, 10]);
    expect(new Set(down.sent.map(({ payload }) => payload["eventId"]))).toEqual(new Set(up.sent.map(({ payload }) => payload["eventId"])));
  });

  // admits: boundary-io: the parsers return payer bank details, which must not reach the queue.
  test("puts no payer name, sort code or account number on the queue", async () => {
    const { queue, deliver } = pipeline();
    await deliver(FIXTURE_REPORTS);
    expect(queue.sent).toHaveLength(8);
    expect(JSON.stringify(queue.sent)).not.toMatch(/TEST PAYER|0000001[1-4]|0000002[12]|00-?00-?0[12]/);
  });

  // admits: integration: two equal debits returned in one report are two returns, not a duplicate.
  test("keeps equal returns in one report apart", async () => {
    const { deliver } = pipeline();
    const item = '<ReturnedDebitItem ref="STW-0001234567" transCode="17" returnCode="0205" originalProcessingDate="2027-01-05" valueOf="48.75" currency="GBP"><PayerAccount number="00000011" sortCode="00-00-01" /></ReturnedDebitItem>';
    const xml = `<BACSDocument><Header adviceNumber="1" currentProcessingDate="2027-01-07" /><ServiceLicenseInformation userNumber="990001" /><OriginatingAccountRecord>${item}${item}<Totals numberOf="2" valueOf="97.50" currency="GBP" /></OriginatingAccountRecord></BACSDocument>`;
    expect(await deliver([{ fileName: "twice.xml", reportType: "ARUDD", xml }])).toEqual({ added: 2, repeated: 0, failed: 0 });
  });

  // admits: integration: one bad report must neither publish a part of itself nor hold up the good ones.
  test("refuses a report with an unknown reason or service user, and records the rest", async () => {
    const { queue, deliver } = pipeline();
    const [arudd, ...others] = FIXTURE_REPORTS;
    for (const [from, to] of [['returnCode="1205"', 'returnCode="Z205"'], ['userNumber="990001"', 'userNumber="123456"']] as const) {
      const result = await deliver([{ ...arudd!, xml: arudd!.xml.replace(from, to) }, ...others]);
      expect(result).toMatchObject({ failed: 1 });
    }
    expect(queue.sent).toHaveLength(6);
    expect(queue.sent.some(({ payload }) => payload["reference"] === "STW-0001234567")).toBe(false);
  });

  // admits: integration: the cron, the store and the status door are joined only through the runtime's own exports object.
  test("runs from the cron and reports what it holds", async () => {
    const queue = recordingQueue();
    const { namespace } = storesFor(BacsReturnStore, { PAYMENT_EVENTS: queue, COLLECTION_RETURNS: recordingQueue() });
    const ctx = { exports: { BacsReturnStore: namespace }, waitUntil() {} };
    const scheduled = worker.scheduled as (...args: ReadonlyArray<unknown>) => Promise<void>;
    await scheduled({}, { PAYMENT_EVENTS: queue, COLLECTION_RETURNS: recordingQueue() }, ctx);
    const status = await new BacsIngestEntrypoint(ctx as never, { PAYMENT_EVENTS: queue, COLLECTION_RETURNS: recordingQueue() } as never).status();
    expect(status).toMatchObject({
      ok: true,
      value: {
        bureau: "fixture",
        serviceUsers: [
          { sun: "990001", reports: [{ reportType: "ADDACS", events: 1 }, { reportType: "ARUDD", events: 2, latestEffectiveOn: "2027-01-07" }, { reportType: "AUDDIS" }, { reportType: "DDICA", events: 2 }] },
          { sun: "990002", reports: [{ reportType: "ADDACS" }, { reportType: "ARUDD", events: 1 }] },
        ],
      },
    });
  });
});

describe("bureau", () => {
  // admits: boundary-io: a half-configured bureau that quietly served invented returns would hide a broken deployment.
  test("uses the fixture only when nothing is configured", async () => {
    expect(await run(openBureau({}))).toMatchObject({ ok: true, value: { source: "fixture" } });
    for (const env of [
      { BACS_BUREAU_TOKEN: TOKEN },
      { BACS_BUREAU_URL: "https://bureau.test/reports" },
      { BACS_BUREAU_TOKEN: TOKEN, BACS_BUREAU_URL: "http://bureau.test/reports" },
    ]) {
      expect(await run(openBureau(env))).toMatchObject({ ok: false, status: 503 });
    }
  });

  // admits: boundary-io: the bureau's error page can echo the request, so the token could leave through an error.
  test("sends the token to the bureau and never lets it out in an error", async () => {
    const env = { BACS_BUREAU_TOKEN: `${TOKEN}\n`, BACS_BUREAU_URL: "https://bureau.test/reports" };
    const ask = (answer: (init: RequestInit) => Response) =>
      run(Effect.flatMap(openBureau(env, (async (_url: string, init: RequestInit) => answer(init)) as never), (bureau) => bureau.listReports()));
    let sent: string | null = null;
    const good = await ask((init) => {
      sent = new Headers(init.headers).get("authorization");
      return Response.json({ reports: FIXTURE_REPORTS });
    });
    expect(sent as string | null).toBe(`Bearer ${TOKEN}`);
    expect(good.value).toHaveLength(FIXTURE_REPORTS.length);
    for (const answer of [
      () => new Response(`denied for ${TOKEN}`, { status: 401 }),
      () => Response.json({ reports: [{ fileName: TOKEN }] }),
      () => { throw new Error(TOKEN); },
    ]) {
      const reply = await ask(answer);
      expect(reply).toMatchObject({ ok: false, status: 503 });
      expect(JSON.stringify(reply)).not.toContain(TOKEN);
    }
  });
});
