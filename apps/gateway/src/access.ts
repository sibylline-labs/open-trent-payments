/** Signs clients in: a client id and secret for an hour's access token, which every signed request must also carry. */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { constantTimeEqual, fn as heraFn, HeraError, HeraJws, sha256Hex } from "@sibylline-labs/hera/core";
import { keyring } from "@sibylline-labs/hera/config";
import { parseCompactJws, verifyCompactEs256Jws } from "@sibylline-labs/mandate";
import { readSigners } from "./enrolment.ts";
import { type GatewayEnv, SERVICE } from "./env.ts";

const TOKEN_LIFETIME_SECONDS = 3600;
const TOKEN_TYPE = "at+jwt";
const MAX_TOKEN_LENGTH = 2048;

export const TokenRequest = Schema.Struct({
  grant_type: Schema.Literal("client_credentials"),
  client_id: Schema.String.check(Schema.isMaxLength(128)),
  client_secret: Schema.String.check(Schema.isMaxLength(512)),
});

const Claims = Schema.Struct({
  iss: Schema.Literal(SERVICE),
  aud: Schema.Literal(SERVICE),
  sub: Schema.String,
  iat: Schema.Int,
  exp: Schema.Int,
});
const decodeClaims = Schema.decodeUnknownResult(Claims);

const nowSeconds = Effect.map(Clock.currentTimeMillis, (ms) => Math.floor(ms / 1000));
const tokenKeys = (env: GatewayEnv) =>
  HeraJws.signer(keyring({ SESSION_SIGNING_KEY: env.SESSION_SIGNING_KEY }, "SESSION_SIGNING_KEY")).pipe(
    Effect.mapError(HeraError.fromConfigError),
  );

/** Compared against when the client is unknown, so both refusals do the same work. */
const NO_CLIENT_HASH = "0".repeat(64);

export const issueToken = heraFn("Gateway.issueToken")(function* (env: GatewayEnv, request: typeof TokenRequest.Type) {
  const client = (yield* readSigners(env)).find(({ clientId }) => clientId === request.client_id);
  const presented = yield* Effect.promise(() => sha256Hex(request.client_secret));
  const isMatch = constantTimeEqual(presented, client?.secretSha256 ?? NO_CLIENT_HASH);
  if (client === undefined || !isMatch) return yield* HeraError.unauthorized("Unknown client or wrong secret");

  const keys = yield* tokenKeys(env);
  const iat = yield* nowSeconds;
  const claims: typeof Claims.Type = { iss: SERVICE, aud: SERVICE, sub: client.clientId, iat, exp: iat + TOKEN_LIFETIME_SECONDS };
  const accessToken = yield* keys.sign({ payload: JSON.stringify(claims), typ: TOKEN_TYPE }).pipe(Effect.mapError(HeraError.fromConfigError));
  return { access_token: accessToken, token_type: "Bearer", expires_in: TOKEN_LIFETIME_SECONDS };
});

const invalidToken = () => HeraError.unauthorized("Missing, expired or invalid access token", { code: "invalid_token" });

/** Reads an `Authorization` header and answers whose token it is. */
export const readAccess = heraFn("Gateway.readAccess")(function* (env: GatewayEnv, authorization: string | null) {
  const token = /^Bearer ([A-Za-z0-9._-]+)$/i.exec(authorization ?? "")?.[1];
  const kid = token === undefined ? undefined : parseCompactJws(token, MAX_TOKEN_LENGTH)?.header.kid;
  if (token === undefined || kid === undefined) return yield* invalidToken();
  const { jwks } = yield* tokenKeys(env);
  const key = jwks.keys.find((candidate) => candidate.kid === kid);
  if (key === undefined) return yield* invalidToken();
  const signed = yield* Effect.promise(() => verifyCompactEs256Jws(token, key, { expectedTyp: TOKEN_TYPE, maxLength: MAX_TOKEN_LENGTH }));
  if (!signed.ok) return yield* invalidToken();
  const claims = decodeClaims(signed.payload);
  if (Result.isFailure(claims) || claims.success.exp <= (yield* nowSeconds)) return yield* invalidToken();
  return { clientId: claims.success.sub };
});
