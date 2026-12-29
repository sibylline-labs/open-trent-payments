/** The gateway in front of the real collections and Kraken Workers, their Durable Objects held in memory. */
import { storesFor } from "../../bacs-ingest/test/support.ts";
import { startCollections } from "../../collections/test/support.ts";
import type { Debt, Stack } from "../../../packages/threat-sim/src/index.ts";
import type { CollectionsBinding } from "../../collections/src/contract.ts";
import type { GatewayEnv } from "../src/env.ts";

// Loaded after the preload has registered its `cloudflare:workers` stub.
const { KrakenEntrypoint, KrakenSyncStore } = await import("../../kraken-bridge/src/index.ts");
const gateway = (await import("../src/index.ts")).default as unknown as {
  fetch(request: Request, env: object, ctx: object): Promise<Response>;
};

const adviceOf = ({ debtId, sun, reference, amountPence }: Debt) => ({
  obj: "srn:obj:bacs/return-event#reconciled",
  payload: {
    type: "bacs.return",
    version: 1,
    eventId: debtId,
    source: "fixture",
    sun,
    reference,
    effectiveOn: "2027-01-07",
    amountPence,
    collectedOn: "2027-01-05",
    reportType: "ARUDD",
    reasonCode: "0",
    transactionCode: "17",
  },
});

export function makeStack(secrets: Pick<GatewayEnv, "SESSION_SIGNING_KEY" | "MANDATE_SIGNERS" | "MODULUS_DATA">): Stack {
  // Payers do not open their pay-by-bank links here, so a debt is paid only by the request under test.
  const collections = startCollections({ paymentConsent: () => "AWAU" });
  let ledgerCalls = 0;
  /** Counts each call, and copies what is sent as a binding would, so nothing is shared by reference. */
  const COLLECTIONS = new Proxy(collections.api, {
    get(api, name) {
      const method = Reflect.get(api, name) as unknown;
      if (typeof method !== "function") return method;
      return (...args: ReadonlyArray<unknown>) => {
        ledgerCalls += 1;
        return Reflect.apply(method, api, structuredClone(args)) as unknown;
      };
    },
  }) as CollectionsBinding;
  const kraken = { exports: { KrakenSyncStore: storesFor(KrakenSyncStore).namespace }, waitUntil() {} };
  const env = { ...secrets, BACS_INGEST: {}, KRAKEN: new KrakenEntrypoint(kraken as never, {} as never), COLLECTIONS };
  return {
    gateway: (request) => gateway.fetch(request, env, { waitUntil: () => undefined, passThroughOnException: () => undefined }),
    ledgerCalls: () => ledgerCalls,
    async bounce(debt) {
      const [outcome] = await collections.consume([adviceOf(debt)]);
      if (outcome !== "ack") throw new Error("the ledger did not take the return");
    },
    async consent({ sun, reference, consentId }) {
      const reply = await collections.api.openVrpConsent({
        sun,
        reference,
        consentId,
        validTo: "2027-12-31",
        maxPaymentPence: 20_000 as never,
        periodicLimits: [{ period: "month", alignment: "consent", limitPence: 100_000 as never }],
      });
      if (!reply.ok || reply.value.state !== "authorised") throw new Error("the bank did not authorise the consent");
    },
    settle: async () => {
      await collections.pass();
      await collections.pass(60_000);
    },
    paid: (sun) => [...collections.brands[sun].bank.payments.values()].map(({ amountPence }) => Number(amountPence)),
  };
}
