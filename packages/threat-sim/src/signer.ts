/** Customers and finance staff with software passkeys, who sign mandates and requests exactly as real ones would. */
import {
  attenuateOfflineProof,
  type AttenuateOfflineTerms,
  generateUlid,
  type MandateOfflineProof,
  type P256PublicJwk,
  signHttpRequest,
} from "@sibylline-labs/mandate";
import { createSoftAuthenticator, type SignAssertionOverrides } from "@sibylline-labs/mandate/testing";
import { PAYMENT_MANDATES } from "@open-trent-payments/gateway/scopes";

const RP_ID = "pay.example";
const ORIGIN = `https://${RP_ID}`;

/** A key that signs requests, held by an agent. */
export interface RequestKey {
  readonly privateKey: CryptoKey;
  readonly jwk: P256PublicJwk;
}

export async function makeRequestKey(): Promise<RequestKey> {
  const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const { x, y } = await crypto.subtle.exportKey("jwk", publicKey);
  if (x === undefined || y === undefined) throw new Error("the runtime exported no public key");
  return { privateKey, jwk: { kty: "EC", crv: "P-256", x, y } };
}

export interface MandateTerms {
  readonly scopes: ReadonlyArray<string>;
  readonly key: RequestKey;
  /** Seconds from now, an hour by default. */
  readonly expiresIn?: number;
  readonly passkey?: SignAssertionOverrides;
}

/** Only ever used in memory, and the same for everyone: what matters is whose token a client gets. */
export const CLIENT_SECRET = "only-ever-used-in-memory";
export const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export interface Signer {
  readonly clientId: string;
  /** The signer's entry in the gateway's `MANDATE_SIGNERS`. */
  readonly enrolment: object;
  readonly publicKey: P256PublicJwk;
  readonly memberId: string;
  readonly sign: (terms: MandateTerms) => Promise<MandateOfflineProof>;
}

/** Someone with a new passkey, enrolled to sign `scopes`. One given another's `memberId` is an impostor. */
export async function makeSigner(scopes: ReadonlyArray<string>, memberId: string = generateUlid()): Promise<Signer> {
  const passkey = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
  const { x, y } = passkey.publicKeyJwk;
  const clientId = `client-${generateUlid()}`;
  const secretSha256 = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(CLIENT_SECRET)));
  return {
    clientId,
    enrolment: { clientId, secretSha256, memberId, publicKey: { x, y }, rpId: RP_ID, origin: ORIGIN, scopes },
    publicKey: passkey.publicKeyJwk,
    memberId,
    sign: ({ scopes: signed, key, expiresIn = 3600, passkey: overrides }) => {
      const now = Math.floor(Date.now() / 1000);
      return passkey.signRootProof(
        {
          request_id: generateUlid(),
          iat: now - 7200,
          exp: now + expiresIn,
          max_depth: 2,
          max_uses: 1000,
          scopes: signed,
          principal: { _tag: "member", member_id: memberId },
          cnf: { jwk: key.jwk },
        },
        overrides,
      );
    },
  };
}

/** Hands part of a mandate on to another key. */
export async function delegate(proof: MandateOfflineProof, holder: RequestKey, terms: AttenuateOfflineTerms): Promise<MandateOfflineProof> {
  const result = await attenuateOfflineProof(proof, holder.privateKey, terms, { registry: PAYMENT_MANDATES });
  if (!result.ok) throw new Error(`could not delegate: ${result.code}`);
  return result.proof;
}

/** Signs `request` with a mandate and the key it names. `iat` dates the signature. */
export async function withMandate(request: Request, proof: MandateOfflineProof, key: RequestKey, iat?: number): Promise<Request> {
  const { headers } = await signHttpRequest(request, proof, key.privateKey, iat === undefined ? {} : { iat });
  const signed = new Request(request);
  for (const [name, value] of Object.entries(headers)) signed.headers.set(name, value);
  return signed;
}
