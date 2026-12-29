import * as Schema from "effect/Schema";
import { Hera, resolveRequestId } from "@sibylline-labs/hera";
import { rpcBoundary } from "@sibylline-labs/hera/v1";
import { defineClient, defineDoor, defineTransition } from "@sibylline-labs/hera/v1/descriptors";
import { AccountId, type KrakenScheduleBinding } from "../../kraken-bridge/src/contract.ts";

export interface GatewayEnv {
  /** @pragma:key srn:secret:open-trent-payments-gateway/SESSION_SIGNING_KEY */
  readonly SESSION_SIGNING_KEY: string;
  readonly BACS_INGEST: Fetcher;
  readonly KRAKEN: KrakenScheduleBinding;
  readonly COLLECTIONS: Fetcher;
}

/** @pragma:obj srn:obj:kraken/schedule-query#raw (entry) */
export type RawScheduleQuery = unknown;

/** @pragma:obj srn:obj:payments/mandate#presented (entry) */
export type PresentedPaymentMandate = unknown;

/** @pragma:obj srn:obj:payments/mandate#verified (minted: open-trent-payments-gateway) */
export interface VerifiedPaymentMandate {
  readonly mandateId: string;
  readonly maxPence: number;
  readonly serviceUserNumber: string;
}

export const apiDoor = defineDoor({
  door: "srn:door:open-trent-payments-gateway/api",
  accepts: ["srn:obj:kraken/schedule-query#raw", "srn:obj:payments/mandate#presented", "srn:obj:bacs/return-event#raw"],
  open: { because: "public customer Direct Debit schedule lookup, bureau status and passkey-signed Mandate submission entrypoint" },
});

export const verifyMandate = defineTransition({
  name: "verify-mandate",
  from: ["srn:obj:payments/mandate#presented"],
  to: "srn:obj:payments/mandate#verified",
  anchor: { srn: "srn:secret:open-trent-payments-gateway/SESSION_SIGNING_KEY" },
});

export const bacsIngestClient = defineClient({
  to: "srn:door:open-trent-payments-bacs-ingest/status",
  in: ["srn:obj:bacs/return-event#raw"],
});

const krakenClient = (env: GatewayEnv) =>
  rpcBoundary(
    { to: "srn:door:open-trent-payments-kraken-bridge/schedule", in: ["srn:obj:kraken/schedule-query#raw"] },
    () => env.KRAKEN,
    { service: "kraken" },
  );

const krakenRoutes = (env: GatewayEnv) =>
  Hera.router([
    Hera.publicRoute({
      name: "Gateway.krakenSchedule",
      method: "GET",
      path: "/v1/kraken/schedules/:accountId",
      service: "open-trent-payments-gateway",
      params: Schema.Struct({ accountId: AccountId }),
      strictQuery: true,
      handler: ({ params }) => krakenClient(env).schedule(params),
    }),
  ]);

export const collectionsClient = defineClient({
  to: "srn:door:open-trent-payments-collections/collect",
  in: ["srn:obj:payments/mandate#verified"],
});

export default Hera.worker<GatewayEnv, { fetch(req: Request, env: GatewayEnv): Response | Promise<Response> }>(
  {
    fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") {
        return Response.json({
          ok: true,
          service: "open-trent-payments-gateway",
          signingConfigured: Boolean(env.SESSION_SIGNING_KEY),
          bacsBound: Boolean(env.BACS_INGEST),
          krakenBound: Boolean(env.KRAKEN),
          collectionsBound: Boolean(env.COLLECTIONS),
        });
      }
      if (url.pathname.startsWith("/v1/kraken/")) {
        return krakenRoutes(env)(request, {
          heraCtx: { requestId: resolveRequestId(request, undefined, "external") },
        });
      }
      return Response.json(
        {
          service: "open-trent-payments-gateway",
          notice: "Open Trent Payments reference gateway (FTS 117829-2026). See NOTICE.md.",
        },
        { status: 404 },
      );
    },
  },
  { service: "open-trent-payments-gateway" },
);
