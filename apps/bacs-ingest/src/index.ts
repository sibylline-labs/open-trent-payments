import { WorkerEntrypoint } from "cloudflare:workers";
import { getTenantStub, Hera, HeraError, type HeraRpcInvokeMeta, type OrgId } from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import { type BureauEnv, bureauState, openBureau } from "./bureau.ts";
import { type BacsIngestBinding, SERVICE_USER_LIST } from "./contract.ts";
import { ingestReports, makeLogger } from "./events.ts";
import { BacsReturnStore, type ReturnStoreEnv } from "./store.ts";

export { BacsReturnStore };

const SERVICE = "open-trent-payments-bacs-ingest";

export interface BacsIngestEnv extends BureauEnv, ReturnStoreEnv {
  /** Local development only; see the Hera Durable Objects guide. */
  readonly HERA_LOCAL_WORKERD?: string;
}

interface OwnExports {
  readonly BacsReturnStore: DurableObjectNamespace<BacsReturnStore>;
}

export const statusDoor = defineDoor({
  door: "srn:door:open-trent-payments-bacs-ingest/status",
  accepts: ["srn:obj:bacs/return-event#raw"],
  open: { because: "read-only return counts, reachable only over the gateway's service binding" },
});

export const pollDoor = defineDoor({
  door: "srn:door:open-trent-payments-bacs-ingest/poll",
  exposure: "cron",
  via: "cron",
  from: "srn:res:cloudflare/cron/bacs-poll",
  accepts: ["srn:obj:bacs/return-event#raw"],
});

const logger = makeLogger();

const storesOf = (ctx: ExecutionContext, env: BacsIngestEnv) => (orgId: OrgId) =>
  getTenantStub((ctx.exports as unknown as OwnExports).BacsReturnStore, orgId, {
    jurisdiction: "us",
    env: { HERA_LOCAL_WORKERD: env.HERA_LOCAL_WORKERD },
  });

const readStatus = Hera.fn("Bacs.readStatus")(function* (env: BacsIngestEnv, storeFor: ReturnType<typeof storesOf>) {
  const serviceUsers = [];
  for (const { sun, brand, orgId } of SERVICE_USER_LIST) {
    const store = Hera.rpcClient(() => storeFor(orgId), { service: "bacs-returns" });
    serviceUsers.push({ sun, brand, reports: yield* store.totals() });
  }
  return { bureau: bureauState(env), serviceUsers };
});

export class BacsIngestEntrypoint extends WorkerEntrypoint<BacsIngestEnv> implements BacsIngestBinding {
  status(_input?: undefined, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "status",
      service: SERVICE,
      handler: () => readStatus(this.env, storesOf(this.ctx, this.env)),
    })(undefined, meta);
  }
}

const poll = Hera.fn("Bacs.poll")(function* (env: BacsIngestEnv, ctx: ExecutionContext) {
  const bureau = yield* openBureau(env);
  const result = yield* ingestReports(bureau, storesOf(ctx, env), logger);
  yield* logger.info("bacs.reports_ingested", { source: bureau.source, ...result });
  return result;
});

export default Hera.worker(
  {
    fetch(request: Request, env: BacsIngestEnv): Response {
      if (new URL(request.url).pathname === "/healthz") {
        return Response.json({ ok: true, service: SERVICE, bureau: bureauState(env), queueBound: Boolean(env.PAYMENT_EVENTS && env.COLLECTION_RETURNS) });
      }
      return HeraError.toResponse(HeraError.notFound());
    },
    async scheduled(_controller: ScheduledController, env: BacsIngestEnv, ctx: ExecutionContext): Promise<void> {
      const result = await Hera.rpcMethod({ name: "poll", service: SERVICE, handler: () => poll(env, ctx) })();
      // Good reports are already recorded. Failing the run is what makes a bad one visible.
      if (!result.ok || result.value.failed > 0) {
        throw HeraError.serviceUnavailable("Bacs poll failed for at least one report");
      }
    },
  },
  { service: SERVICE },
);
