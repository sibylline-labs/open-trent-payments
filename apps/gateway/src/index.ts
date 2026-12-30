import { Hera, resolveRequestId } from "@sibylline-labs/hera";
import { defineClient, defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import { type GatewayEnv, SERVICE } from "./env.ts";
import { serveMcp } from "./mcp.ts";
import { makeRoutes } from "./routes.ts";

/** @pragma:obj srn:obj:kraken/schedule-query#raw (entry) */
export type RawScheduleQuery = unknown;

export const apiDoor = defineDoor({
  door: "srn:door:open-trent-payments-gateway/api",
  accepts: ["srn:obj:kraken/schedule-query#raw", "srn:obj:payments/mandate#presented", "srn:obj:bacs/return-event#raw"],
  open: { because: "public Direct Debit schedule lookup of invented accounts; collecting and every write to the books need an access token and a passkey-signed Mandate" },
});

export const mcpDoor = defineDoor({
  door: "srn:door:open-trent-payments-gateway/mcp",
  accepts: ["srn:obj:kraken/schedule-query#raw", "srn:obj:payments/mandate#presented"],
  open: { because: "public schedule, bank detail and file checks; collecting, reading the books and setting cash against a debt need an access token and a passkey-signed Mandate" },
});

export const bacsIngestClient = defineClient({
  to: "srn:door:open-trent-payments-bacs-ingest/status",
  in: ["srn:obj:bacs/return-event#raw"],
});

const notFound = () =>
  Response.json(
    {
      service: SERVICE,
      notice: "Open Trent Payments reference gateway (FTS 117829-2026). See NOTICE.md.",
    },
    { status: 404 },
  );

export default Hera.worker<GatewayEnv, { fetch(req: Request, env: GatewayEnv): Response | Promise<Response> }>(
  {
    fetch(request, env) {
      const { pathname } = new URL(request.url);
      if (pathname === "/healthz") {
        return Response.json({
          ok: true,
          service: SERVICE,
          signingConfigured: Boolean(env.SESSION_SIGNING_KEY),
          signersConfigured: Boolean(env.MANDATE_SIGNERS),
          bacsBound: Boolean(env.BACS_INGEST),
          krakenBound: Boolean(env.KRAKEN),
          collectionsBound: Boolean(env.COLLECTIONS),
        });
      }
      if (pathname === "/mcp") return serveMcp(request, env);
      return Hera.router(makeRoutes(env), { notFound })(request, {
        heraCtx: { requestId: resolveRequestId(request, undefined, "external") },
      });
    },
  },
  { service: SERVICE },
);
