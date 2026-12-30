import { WorkerEntrypoint } from "cloudflare:workers";
import { getTenantStub, Hera, HeraError, type HeraRpcInvokeMeta, type OrgId } from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import { ReturnMessage, SERVICE_USERS, type ServiceUserNumber } from "../../bacs-ingest/src/contract.ts";
import {
  BankStatement,
  CollectionFile,
  type CollectionsBinding,
  ReconciliationQuery,
  RecoveryQuery,
  SuspenseAllocation,
  VrpCollection,
  VrpConsentRef,
  VrpConsentRequest,
} from "./contract.ts";
import { PaymentLedger } from "./ledger.ts";
import { openBanking } from "./port.ts";

export { PaymentLedger };

const SERVICE = "open-trent-payments-collections";

export interface CollectionsEnv {
  /** Local development only; see the Hera Durable Objects guide. */
  readonly HERA_LOCAL_WORKERD?: string;
}

interface OwnExports {
  readonly PaymentLedger: DurableObjectNamespace<PaymentLedger>;
}
type LedgerFor = (orgId: OrgId) => DurableObjectStub<PaymentLedger>;

export const collectDoor = defineDoor({
  door: "srn:door:open-trent-payments-collections/collect",
  accepts: ["srn:obj:payments/mandate#verified"],
});

export const returnsDoor = defineDoor({
  door: "srn:door:open-trent-payments-collections/returns",
  exposure: "queue",
  via: "queue:pull",
  from: "srn:res:cloudflare/queue/collection-returns",
  accepts: ["srn:obj:bacs/return-event#reconciled"],
});

const ledgersOf = (ctx: ExecutionContext, env: CollectionsEnv): LedgerFor => (orgId) =>
  getTenantStub((ctx.exports as unknown as OwnExports).PaymentLedger, orgId, {
    jurisdiction: "us",
    env: { HERA_LOCAL_WORKERD: env.HERA_LOCAL_WORKERD },
  });

const ledgerClient = (ledgerFor: LedgerFor, sun: ServiceUserNumber) =>
  Hera.rpcClient(() => ledgerFor(SERVICE_USERS[sun].orgId), { service: "payment-ledger" });

export class CollectionsEntrypoint extends WorkerEntrypoint<CollectionsEnv> implements CollectionsBinding {
  recovery(query: RecoveryQuery, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "recovery",
      service: SERVICE,
      input: RecoveryQuery,
      handler: (input) => this.#ledger(input.sun).recovery(input),
    })(query, meta);
  }

  openVrpConsent(request: VrpConsentRequest, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "openVrpConsent",
      service: SERVICE,
      input: VrpConsentRequest,
      handler: (input) => this.#ledger(input.sun).openVrpConsent(input),
    })(request, meta);
  }

  withdrawVrpConsent(ref: VrpConsentRef, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "withdrawVrpConsent",
      service: SERVICE,
      input: VrpConsentRef,
      handler: (input) => this.#ledger(input.sun).withdrawVrpConsent(input),
    })(ref, meta);
  }

  collectByVrp(collection: VrpCollection, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "collectByVrp",
      service: SERVICE,
      input: VrpCollection,
      handler: (input) => this.#ledger(input.mandate.serviceUserNumber).collectByVrp(input),
    })(collection, meta);
  }

  recordCollectionFile(file: CollectionFile, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "recordCollectionFile",
      service: SERVICE,
      input: CollectionFile,
      handler: (input) => this.#ledger(input.sun).recordCollectionFile(input),
    })(file, meta);
  }

  recordStatement(statement: BankStatement, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "recordStatement",
      service: SERVICE,
      input: BankStatement,
      handler: (input) => this.#ledger(input.sun).recordStatement(input),
    })(statement, meta);
  }

  allocateSuspense(allocation: SuspenseAllocation, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "allocateSuspense",
      service: SERVICE,
      input: SuspenseAllocation,
      handler: (input) => this.#ledger(input.sun).allocateSuspense(input),
    })(allocation, meta);
  }

  reconciliation(query: ReconciliationQuery, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "reconciliation",
      service: SERVICE,
      input: ReconciliationQuery,
      handler: (input) => this.#ledger(input.sun).reconciliation(input),
    })(query, meta);
  }

  #ledger(sun: ServiceUserNumber) {
    return ledgerClient(ledgersOf(this.ctx, this.env), sun);
  }
}

/** Settles each return by itself, so one the ledger cannot take holds up no other. */
const consumeReturns = Hera.queueConsumer({
  name: "Collections.consumeReturns",
  service: SERVICE,
  schema: ReturnMessage,
  settle: "message",
  handler: Hera.fn("Collections.consumeReturns")(function* ({ body }, env: { readonly ledgerFor: LedgerFor }) {
    yield* ledgerClient(env.ledgerFor, body.payload.sun).takeReturn(body.payload);
  }),
});

export default Hera.worker(
  {
    fetch(request: Request): Response {
      if (new URL(request.url).pathname === "/healthz") {
        return Response.json({ ok: true, service: SERVICE, openBanking: openBanking.source });
      }
      return HeraError.toResponse(HeraError.notFound());
    },
    queue: (batch: MessageBatch, env: CollectionsEnv, ctx: ExecutionContext) =>
      consumeReturns(batch, { ledgerFor: ledgersOf(ctx, env) }, ctx),
  },
  { service: SERVICE },
);
