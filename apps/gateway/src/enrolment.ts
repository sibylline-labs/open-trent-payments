/** Whose passkeys the gateway knows, and the most one mandate of each may allow, read from one secret. */
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { secret, statusToEffect } from "@sibylline-labs/hera/config";
import { HeraError } from "@sibylline-labs/hera/core";
import { mandateScopeRegistered } from "@sibylline-labs/mandate";
import type { GatewayEnv } from "./env.ts";
import { PAYMENT_MANDATES } from "./scopes.ts";

const text = (max: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));
/** One half of a P-256 public key: 32 bytes as unpadded base64url. */
const Coordinate = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));
const KnownScope = Schema.String.check(
  Schema.makeFilter((scope: string) => mandateScopeRegistered(scope, { registry: PAYMENT_MANDATES }), {
    expected: "a scope this gateway defines",
  }),
);

const Signer = Schema.Struct({
  /** Whose access token has to come with the signer's mandates. */
  clientId: text(128),
  /** Lower-case hex SHA-256 of the client's secret. The secret itself is never stored. */
  secretSha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  /** The `member_id` the signer signs as. */
  memberId: text(128),
  publicKey: Schema.Struct({ x: Coordinate, y: Coordinate }),
  /** Where the passkey was created: a signature made for any other site is refused. */
  rpId: text(253),
  origin: text(300),
  /** The most one mandate of this passkey may allow. A mandate that says more is held to this. */
  scopes: Schema.Array(KnownScope).check(Schema.isMinLength(1)),
});

/** Two entries for one client or passkey would leave it to their order which one applies. */
const Signers = Schema.fromJsonString(
  Schema.Array(Signer).check(
    Schema.makeFilter(
      (signers: ReadonlyArray<typeof Signer.Type>) =>
        [new Set(signers.map(({ clientId }) => clientId)), new Set(signers.map(({ publicKey: { x, y } }) => `${x}.${y}`))].every(
          ({ size }) => size === signers.length,
        ),
      { expected: "no client or passkey listed twice" },
    ),
  ),
);

/** An unset or malformed list is a 503, never an empty one. */
export const readSigners = (env: GatewayEnv) =>
  statusToEffect(secret({ MANDATE_SIGNERS: env.MANDATE_SIGNERS }, "MANDATE_SIGNERS", Signers)).pipe(
    Effect.map(Redacted.value),
    Effect.mapError(HeraError.fromConfigError),
  );
