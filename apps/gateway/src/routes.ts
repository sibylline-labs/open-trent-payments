import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { fn as heraFn, HeraError } from "@sibylline-labs/hera/core";
import { publicRoute } from "@sibylline-labs/hera/routes";
import { decodeUnknownEffect } from "@sibylline-labs/hera/schema";
import { HeraHttp } from "@sibylline-labs/hera/http";
import { ScheduleQuery } from "../../kraken-bridge/src/contract.ts";
import { issueToken, TokenRequest } from "./access.ts";
import { collect, CollectionRequest, holdRequest } from "./collections.ts";
import { type GatewayEnv, SERVICE } from "./env.ts";
import { readSchedule } from "./schedule.ts";

const decodeCollection = decodeUnknownEffect(Schema.fromJsonString(CollectionRequest));

/** Holds the exact bytes the customer's key signed, and decodes the same ones. */
const collectSigned = heraFn("Gateway.collectSigned")(function* (env: GatewayEnv, request: Request) {
  const signed = yield* holdRequest(request);
  const body = yield* decodeCollection(new TextDecoder().decode(signed.body ?? new ArrayBuffer(0))).pipe(
    Effect.mapError((error) => HeraError.fromSchemaError(error, "Invalid request body", "invalid_request_body")),
  );
  return yield* collect(env, signed, body);
});

export const makeRoutes = (env: GatewayEnv) => [
  publicRoute({
    name: "Gateway.krakenSchedule",
    method: "GET",
    path: "/v1/kraken/schedules/:accountId",
    service: SERVICE,
    params: ScheduleQuery,
    strictQuery: true,
    handler: ({ params }) => readSchedule(env, params),
  }),
  publicRoute({
    name: "Gateway.token",
    method: "POST",
    path: "/v1/oauth/token",
    service: SERVICE,
    maxBodyBytes: 4096,
    bodyFormat: "json-or-form",
    body: TokenRequest,
    handler: ({ body }) => Effect.map(issueToken(env, body), (token) => HeraHttp.raw(token)),
  }),
  publicRoute({
    name: "Gateway.collect",
    method: "POST",
    path: "/v1/collections",
    service: SERVICE,
    handler: ({ request }) => collectSigned(env, request),
  }),
];
