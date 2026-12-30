import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { fn as heraFn, HeraError } from "@sibylline-labs/hera/core";
import { publicRoute } from "@sibylline-labs/hera/routes";
import { decodeUnknownEffect } from "@sibylline-labs/hera/schema";
import { HeraHttp } from "@sibylline-labs/hera/http";
import { ScheduleQuery } from "../../kraken-bridge/src/contract.ts";
import { issueToken, TokenRequest } from "./access.ts";
import {
  allocate,
  AllocationRequest,
  collect,
  CollectionFileRequest,
  CollectionRequest,
  holdRequest,
  recordCollectionFile,
  recordStatement,
  StatementRequest,
} from "./collections.ts";
import { type GatewayEnv, SERVICE } from "./env.ts";
import { readSchedule } from "./schedule.ts";

/** Holds the exact bytes the sender's key signed, and decodes the same ones. */
const readSigned = <Body>(schema: Schema.Codec<Body, unknown>) => {
  const decode = decodeUnknownEffect(Schema.fromJsonString(schema));
  return heraFn("Gateway.readSigned")(function* (request: Request) {
    const signed = yield* holdRequest(request);
    const body = yield* decode(new TextDecoder().decode(signed.body ?? new ArrayBuffer(0))).pipe(
      Effect.mapError((error) => HeraError.fromSchemaError(error, "Invalid request body", "invalid_request_body")),
    );
    return { signed, body };
  });
};
const readCollection = readSigned(CollectionRequest);
const readCollectionFile = readSigned(CollectionFileRequest);
const readStatement = readSigned(StatementRequest);
const readAllocation = readSigned(AllocationRequest);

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
    handler: ({ request }) => Effect.flatMap(readCollection(request), ({ signed, body }) => collect(env, signed, body)),
  }),
  publicRoute({
    name: "Gateway.recordCollectionFile",
    method: "POST",
    path: "/v1/books/collection-files",
    service: SERVICE,
    handler: ({ request }) => Effect.flatMap(readCollectionFile(request), ({ signed, body }) => recordCollectionFile(env, signed, body)),
  }),
  publicRoute({
    name: "Gateway.recordStatement",
    method: "POST",
    path: "/v1/books/statements",
    service: SERVICE,
    handler: ({ request }) => Effect.flatMap(readStatement(request), ({ signed, body }) => recordStatement(env, signed, body)),
  }),
  publicRoute({
    name: "Gateway.allocate",
    method: "POST",
    path: "/v1/books/allocations",
    service: SERVICE,
    handler: ({ request }) => Effect.flatMap(readAllocation(request), ({ signed, body }) => allocate(env, signed, body)),
  }),
];
