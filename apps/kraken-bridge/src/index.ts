import { WorkerEntrypoint } from "cloudflare:workers";
import { getTenantStub, Hera, HeraError, type HeraRpcInvokeMeta, type OrgId } from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import { ReturnMessage, SERVICE_USERS } from "../../bacs-ingest/src/contract.ts";
import { type KrakenScheduleBinding, ScheduleQuery } from "./contract.ts";
import { kraken, type KrakenPort } from "./port.ts";
import { buildSchedule } from "./schedule.ts";
import { KrakenSyncStore } from "./store.ts";

export { KrakenSyncStore };

const SERVICE = "open-trent-payments-kraken-bridge";

export interface KrakenBridgeEnv {
  /** Local development only; see the Hera Durable Objects guide. */
  readonly HERA_LOCAL_WORKERD?: string;
}

interface OwnExports {
  readonly KrakenSyncStore: DurableObjectNamespace<KrakenSyncStore>;
}
type StoreFor = (orgId: OrgId) => DurableObjectStub<KrakenSyncStore>;

/** @pragma:obj srn:obj:kraken/schedule-query#raw (entry) */
export type RawScheduleQuery = ScheduleQuery;

export const scheduleDoor = defineDoor({
  door: "srn:door:open-trent-payments-kraken-bridge/schedule",
  accepts: ["srn:obj:kraken/schedule-query#raw"],
  open: { because: "read-only synthetic utility instalment schedule and Direct Debit Guarantee preview reachable only via gateway binding" },
});

export const returnsDoor = defineDoor({
  door: "srn:door:open-trent-payments-kraken-bridge/returns",
  exposure: "queue",
  via: "queue:pull",
  from: "srn:res:cloudflare/queue/payment-events",
  accepts: ["srn:obj:bacs/return-event#reconciled"],
});

const storesOf = (ctx: ExecutionContext, env: KrakenBridgeEnv): StoreFor => (orgId) =>
  getTenantStub((ctx.exports as unknown as OwnExports).KrakenSyncStore, orgId, {
    jurisdiction: "us",
    env: { HERA_LOCAL_WORKERD: env.HERA_LOCAL_WORKERD },
  });

export const readSchedule = Hera.fn("Kraken.readSchedule")(function* (
  port: KrakenPort,
  accountId: string,
  storeFor: StoreFor,
) {
  // Callers of this door are not signed in, so it answers for invented accounts only.
  if (port.source !== "fixture") return yield* HeraError.forbidden("Sign in to see a customer's schedule");
  const plan = yield* port.readPlan(accountId);
  const store = Hera.rpcClient(() => storeFor(SERVICE_USERS[plan.sun].orgId), { service: "kraken-sync" });
  return buildSchedule(port.source, plan, yield* store.returnsFor({ reference: plan.reference }));
});

export class KrakenEntrypoint extends WorkerEntrypoint<KrakenBridgeEnv> implements KrakenScheduleBinding {
  schedule(query: ScheduleQuery, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "schedule",
      service: SERVICE,
      input: ScheduleQuery,
      handler: ({ accountId }) => readSchedule(kraken, accountId, storesOf(this.ctx, this.env)),
    })(query, meta);
  }
}

/** Settles each brand's returns by themselves, so one brand's bad message cannot hold up the other's. */
const consumeReturns = Hera.queueConsumer({
  name: "Kraken.consumeReturns",
  service: SERVICE,
  schema: ReturnMessage,
  settle: "group",
  groupBy: ({ body }) => `${body.payload.sun}/${body.payload.source}`,
  handler: Hera.fn("Kraken.consumeReturns")(function* (group, env: { readonly storeFor: StoreFor }) {
    const events = group.messages.map(({ body }) => body.payload);
    const [first] = events;
    if (first === undefined) return;
    const store = Hera.rpcClient(() => env.storeFor(SERVICE_USERS[first.sun].orgId), { service: "kraken-sync" });
    yield* store.apply({ events });
  }),
});

export default Hera.worker(
  {
    fetch(request: Request): Response {
      if (new URL(request.url).pathname === "/healthz") {
        return Response.json({ ok: true, service: SERVICE, kraken: kraken.source });
      }
      return HeraError.toResponse(HeraError.notFound());
    },
    queue: (batch: MessageBatch, env: KrakenBridgeEnv, ctx: ExecutionContext) =>
      consumeReturns(batch, { storeFor: storesOf(ctx, env) }, ctx),
  },
  { service: SERVICE },
);
