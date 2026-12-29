import "@sibylline-labs/hera/testing/bun-preload";
import { SERVICE_USER_LIST } from "../src/contract.ts";

// Loaded after the preload has registered its stub: static imports would resolve first.
const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");

interface Harness {
  readonly instance: object;
  triggerAlarm(): Promise<unknown>;
  setClock(timeMs: number): Promise<unknown>;
}

const START = 1_000;

/** One in-memory object per brand, behind the namespace calls a Worker makes to reach it. */
export function storesFor(StoreClass: unknown, env: object = {}) {
  const harnesses = new Map<string, Harness>(
    SERVICE_USER_LIST.map(({ orgId }) => [
      orgId,
      HeraTest.makeTestTenantDoHarness(StoreClass as never, { orgId, env, initialTimeMs: START } as never) as unknown as Harness,
    ]),
  );
  const namespace = {
    jurisdiction: () => namespace,
    idFromName: (name: string) => name,
    get: (name: string) => harnesses.get(name)?.instance,
  };
  return {
    namespace,
    flush: async () => {
      for (const harness of harnesses.values()) await harness.triggerAlarm();
    },
    /** Moves every store's clock on, so a backed-off message falls due. */
    advance: async (ms: number) => {
      for (const harness of harnesses.values()) await harness.setClock(START + ms);
    },
  };
}

/** A queue that keeps what it is sent. */
export function recordingQueue() {
  const sent: Array<{ readonly obj: string; readonly payload: Record<string, unknown> }> = [];
  return {
    sent,
    sendBatch: async (messages: Iterable<{ readonly body: never }>) => {
      for (const { body } of messages) sent.push(body);
    },
  };
}
