/**
 * The site's only way to customer data: one read-only route that makes one call to the gateway. When the
 * gateway fails the reader is told so, and no sample stands in for its answer.
 */
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, resolveRequestId } from "@sibylline-labs/hera";
import { bffClient, type BffFetcher, type BffResult } from "@sibylline-labs/hera/v1";
import { AccountId, Schedule } from "./contract.ts";

export const SERVICE = "open-trent-payments-web";
const RETRY_AFTER_SECONDS = 5;

/** @pragma:obj srn:obj:kraken/schedule-query#raw (entry) */
export type RawScheduleQuery = string;

/**
 * The customer's schedule, or the gateway's reason for refusing.
 * @pragma:obj srn:obj:kraken/schedule-query#synced (minted: open-trent-payments-kraken-bridge, terminal: true)
 */
export type ScheduleAnswer = BffResult<Schedule>;

export interface WebEnv {
  readonly GATEWAY?: BffFetcher;
}

const gatewayFor = (env: WebEnv) =>
  bffClient({
    from: "srn:door:open-trent-payments-web/app",
    to: "srn:door:open-trent-payments-gateway/api",
    in: ["srn:obj:kraken/schedule-query#raw"],
    getBinding: () => env.GATEWAY,
    calls: (send) => ({
      schedule: (accountId: RawScheduleQuery): Effect.Effect<ScheduleAnswer> =>
        send({ method: "GET", path: `/v1/kraken/schedules/${encodeURIComponent(accountId)}` }, Schedule),
    }),
  });

const makeRoutes = (env: WebEnv) =>
  Hera.router([
    Hera.publicRoute({
      name: "Web.schedule",
      method: "GET",
      path: "/api/schedules/:accountId",
      service: SERVICE,
      params: Schema.Struct({ accountId: AccountId }),
      strictQuery: true,
      handler: Hera.fn("Web.schedule")(function* ({ params }: { readonly params: { readonly accountId: string } }) {
        const answer = yield* gatewayFor(env).schedule(params.accountId);
        if (answer.ok) return answer.value;
        if (answer.status === 404) return yield* HeraError.notFound("No such account");
        return yield* HeraError.serviceUnavailable("The payment service did not answer", { retryAfter: RETRY_AFTER_SECONDS });
      }),
    }),
  ]);

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "strict-transport-security": "max-age=31536000",
} as const;

/** Scripts need the page's own nonce. Inline styles are allowed: React writes `style` attributes. */
const contentSecurityPolicy = (nonce: string) =>
  [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

export interface SiteOptions {
  readonly renderPage: (request: Request, nonce: string) => Response | Promise<Response>;
  /** Off under the dev server, whose hot reload injects scripts of its own. */
  readonly enforceCsp: boolean;
}

export function makeSite({ renderPage, enforceCsp }: SiteOptions) {
  return {
    async fetch(request: Request, env: WebEnv): Promise<Response> {
      const { pathname } = new URL(request.url);
      const isData = pathname.startsWith("/api/");
      const nonce = crypto.randomUUID();
      let response: Response;
      if (pathname === "/healthz") {
        response = Response.json({ ok: true, service: SERVICE, gatewayBound: Boolean(env.GATEWAY) });
      } else if (isData) {
        response = await makeRoutes(env)(request, {
          heraCtx: { requestId: resolveRequestId(request, undefined, "external") },
        });
      } else {
        response = await renderPage(request, nonce);
      }
      const secured = new Response(response.body, response);
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) secured.headers.set(name, value);
      if (isData) secured.headers.set("cache-control", "no-store");
      else if (enforceCsp) secured.headers.set("content-security-policy", contentSecurityPolicy(nonce));
      return secured;
    },
  };
}
