/** Checks that an enrolled signer's mandate covers what a request does, before any of it is done. */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { HttpRpcRequest, Minted } from "@sibylline-labs/hera";
import { fn as heraFn, HeraError } from "@sibylline-labs/hera/core";
import { verifier } from "@sibylline-labs/hera/v1";
import {
  coveringScope,
  decodeProofHeader,
  decodeRegisteredScope,
  DEFAULT_MAX_PROOF_HEADER_BYTES,
  MANDATE_PROOF_HEADER,
  verifyHttpRequest,
} from "@sibylline-labs/mandate";
import { type Pence, pence } from "@open-trent-payments/payments-core";
import type { ServiceUserNumber } from "../../bacs-ingest/src/contract.ts";
import { readAccess } from "./access.ts";
import { readSigners } from "./enrolment.ts";
import type { GatewayEnv } from "./env.ts";
import { allocateScope, collectScope, PAYMENT_MANDATES, reconcileScope, recordScope } from "./scopes.ts";

/** @pragma:obj srn:obj:payments/mandate#presented (entry) */
export type PresentedPaymentMandate = HttpRpcRequest;

/** @pragma:obj srn:obj:payments/mandate#verified (minted: open-trent-payments-gateway) */
export interface VerifiedPaymentMandate {
  readonly may: "collect";
  /** The same for a mandate and everything delegated from it, so that they share one cap. */
  readonly mandateId: string;
  /** Caps the total collected under `mandateId`. */
  readonly maxPence: Pence;
  readonly serviceUserNumber: ServiceUserNumber;
  /** The customer whose debts this covers. */
  readonly reference: string;
}
const FINANCE_SCOPES = { reconcile: reconcileScope, record: recordScope, allocate: allocateScope } as const;
type FinanceAct = keyof typeof FINANCE_SCOPES;

export interface VerifiedFinanceMandate<Act extends FinanceAct> {
  readonly may: Act;
  readonly mandateId: string;
  readonly serviceUserNumber: ServiceUserNumber;
}

/** `reason` is one of Mandate's own error codes, `unknown_signer`, `not_enrolled` or `token_of_another_client`. */
export class MandateRefusedError extends HeraError.define("MandateRefusedError", {
  code: "forbidden",
  status: 403,
  publicMessage: "No valid mandate covers this request",
  fields: { reason: Schema.String },
}) {}
const refuse = (reason: string) => new MandateRefusedError({ reason });

const decodeRootKey = Schema.decodeUnknownResult(
  Schema.Struct({
    root: Schema.Struct({ public_key_jwk: Schema.Struct({ x: Schema.String, y: Schema.String }) }),
  }),
);

/**
 * Answers the signed scope and the enrolled scope that both cover `needed`.
 *
 * An access token and a mandate are both needed, and must belong to one signer, so neither is any use
 * stolen alone. Mandate proves that some passkey signed the chain and that the chain's last key signed this exact
 * request. Whose passkey it is, and what they may speak for, is known only from `MANDATE_SIGNERS`,
 * so a proof is looked up there before it is believed.
 */
const checkAuthority = heraFn("Gateway.checkAuthority")(function* (env: GatewayEnv, presented: PresentedPaymentMandate, needed: string) {
  const headers = new Headers(presented.headers.map(([name, value]): [string, string] => [name, value]));
  const access = yield* readAccess(env, headers.get("authorization"));
  const header = headers.get(MANDATE_PROOF_HEADER);
  if (header === null) return yield* refuse("missing_proof");
  const proof = decodeProofHeader(header, DEFAULT_MAX_PROOF_HEADER_BYTES);
  const rootKey = decodeRootKey(proof);
  if (Result.isFailure(rootKey)) return yield* refuse("invalid_format");
  const { x, y } = rootKey.success.root.public_key_jwk;
  const signer = (yield* readSigners(env)).find(({ publicKey }) => publicKey.x === x && publicKey.y === y);
  if (signer === undefined) return yield* refuse("unknown_signer");
  if (signer.clientId !== access.clientId) return yield* refuse("token_of_another_client");

  const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
  const checked = yield* Effect.promise(() =>
    verifyHttpRequest(
      { method: presented.method, url: presented.url, headers, body: presented.body },
      {
        proof,
        registry: PAYMENT_MANDATES,
        expectedRpId: signer.rpId,
        expectedWebAuthnOrigin: signer.origin,
        requireBodyHash: true,
        // Cover is decided below, from what the body asks for. The path says too little.
        scopeMapper: () => null,
        now,
      },
    ),
  );
  if (!checked.ok) return yield* refuse(checked.code);
  if (checked.root.principal.member_id !== signer.memberId) return yield* refuse("unknown_signer");

  const enrolled = coveringScope(signer.scopes, needed, { registry: PAYMENT_MANDATES });
  if (enrolled === null) return yield* refuse("not_enrolled");
  const signed = coveringScope(checked.leaf.scopes, needed, { registry: PAYMENT_MANDATES });
  if (signed === null) return yield* refuse("not_covered");
  return { rootDigest: checked.rootDigest, signed, enrolled };
});

const capOf = (scope: string) => Number(decodeRegisteredScope(scope, PAYMENT_MANDATES)?.params.get("max_pence"));

/** For collecting `amountPence` of one customer's debt. */
export const verifyPaymentMandate = verifier(
  {
    name: "verify-payment-mandate",
    from: ["srn:obj:payments/mandate#presented"],
    to: "srn:obj:payments/mandate#verified",
    anchor: {
      allOf: [
        { srn: "srn:secret:open-trent-payments-gateway/SESSION_SIGNING_KEY" },
        { srn: "srn:secret:open-trent-payments-gateway/MANDATE_SIGNERS" },
      ],
    },
  },
  (
    env: GatewayEnv,
    presented: PresentedPaymentMandate,
    { serviceUserNumber, reference, amountPence }: { readonly serviceUserNumber: ServiceUserNumber; readonly reference: string; readonly amountPence: number },
  ) =>
    Effect.gen(function* () {
      const { rootDigest, signed, enrolled } = yield* checkAuthority(env, presented, collectScope(serviceUserNumber, reference, amountPence));
      const verified: VerifiedPaymentMandate = {
        may: "collect",
        // Not the chain's digest: each delegation has its own, and would get the whole cap again.
        mandateId: `${rootDigest}/${reference}`,
        maxPence: pence(Math.min(capOf(signed), capOf(enrolled))),
        serviceUserNumber,
        reference,
      };
      return verified;
    }),
);
export type PaymentMandate = Minted<VerifiedPaymentMandate, "verified">;

/** For one act on one brand's books. A mandate for one act is none for another. */
const financeVerifier = <const Act extends FinanceAct>(may: Act) =>
  verifier(
    {
      name: "verify-finance-mandate",
      from: ["srn:obj:payments/mandate#presented"],
      to: "srn:obj:payments/mandate#verified",
      anchor: {
        allOf: [
          { srn: "srn:secret:open-trent-payments-gateway/SESSION_SIGNING_KEY" },
          { srn: "srn:secret:open-trent-payments-gateway/MANDATE_SIGNERS" },
        ],
      },
    },
    (env: GatewayEnv, presented: PresentedPaymentMandate, serviceUserNumber: ServiceUserNumber) =>
      Effect.map(
        checkAuthority(env, presented, FINANCE_SCOPES[may](serviceUserNumber)),
        ({ rootDigest }): VerifiedFinanceMandate<Act> => ({ may, mandateId: rootDigest, serviceUserNumber }),
      ),
  );
export const verifyReconcileMandate = financeVerifier("reconcile");
export const verifyRecordMandate = financeVerifier("record");
export const verifyAllocateMandate = financeVerifier("allocate");
export type FinanceMandate<Act extends FinanceAct> = Minted<VerifiedFinanceMandate<Act>, "verified">;
