/** One gateway and ledger with customers who owe money, for a scenario to attack. */
import type { MandateOfflineProof } from "@sibylline-labs/mandate";
import { collectScope, reconcileScope } from "@open-trent-payments/gateway/scopes";
import { makeRequestKey, makeSigner, type RequestKey, type Signer, withMandate } from "./signer.ts";

export type Sun = "990001" | "990002";
export interface Debt {
  readonly debtId: string;
  readonly sun: Sun;
  readonly reference: string;
  readonly amountPence: number;
}
export interface Payment {
  readonly debtId: string;
  readonly consentId: string;
  readonly amountPence: number;
}

/** The running system under attack. The package reaches nothing else, so any host can supply it. */
export interface Stack {
  readonly gateway: (request: Request) => Promise<Response>;
  /** Calls the gateway has made on the collections Worker, of any kind. */
  readonly ledgerCalls: () => number;
  /** Has a Direct Debit come back unpaid. The same debt again is the same Bacs advice sent twice. */
  readonly bounce: (debt: Debt) => Promise<void>;
  /** Has the customer approve a VRP consent at their bank. */
  readonly consent: (of: Pick<Debt, "sun" | "reference"> & { readonly consentId: string }) => Promise<void>;
  /** Lets everything that has fallen due run. */
  readonly settle: () => Promise<void>;
  /** The bank's own record of what it was asked to pay, in pence. */
  readonly paid: (sun: Sun) => ReadonlyArray<number>;
}
export type StartStack = (secrets: { readonly MANDATE_SIGNERS: string }) => Stack;

const GATEWAY = "https://gateway.example";
export const SUN = "990001";
export const OWN = "STW-0004417201";
export const NEIGHBOUR = "STW-0004417202";
export const CONSENT = "consent-own-1";
export const NEIGHBOURS_CONSENT = "consent-neighbour-1";
/** The most the customer's mandate lets anyone collect, in all. */
export const CAP = 5000;
/** The most the customer is enrolled to sign for. */
export const ENROLLED = 10_000;

const debt = (digit: string, amountPence: number, reference = OWN): Debt => ({ debtId: digit.repeat(64), sun: SUN, reference, amountPence });
/** Three bills of one amount, one over the mandate's cap, and a neighbour's bill. */
export const DEBTS = {
  january: debt("a", 4875),
  february: debt("b", 4875),
  march: debt("e", 4875),
  large: debt("c", 9000),
  neighbours: debt("d", 3612, NEIGHBOUR),
} as const;

export const paymentOf = ({ debtId, amountPence }: Debt, change: Partial<Payment> = {}): Payment => ({
  debtId,
  consentId: CONSENT,
  amountPence,
  ...change,
});

export const collectionRequest = (payment?: Payment, about: object = {}) =>
  new Request(`${GATEWAY}/v1/collections`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ serviceUserNumber: SUN, reference: OWN, payment, ...about }),
  });

export const toolRequest = (name: string, args: object) =>
  new Request(`${GATEWAY}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
export const collectionTool = (payment?: Payment, about: object = {}) =>
  toolRequest("dd_initiate_with_mandate", { serviceUserNumber: SUN, reference: OWN, payment, ...about });
export const booksTool = (serviceUserNumber: Sun = SUN) =>
  toolRequest("dd_reconciliation_summary", { serviceUserNumber, on: "2027-01-08" });

export interface World extends Stack {
  readonly customer: Signer;
  readonly key: RequestKey;
  /** The customer's own: `OWN`, up to `CAP`. */
  readonly mandate: MandateOfflineProof;
  /** Finance staff for `SUN` only. */
  readonly finance: Signer;
  /** Sends a request signed with the customer's mandate. */
  readonly asCustomer: (request: Request) => Promise<Response>;
  /** Sends a request signed with any mandate and key. */
  readonly send: (request: Request, proof: MandateOfflineProof, by: RequestKey, iat?: number) => Promise<Response>;
}

export async function makeWorld(start: StartStack): Promise<World> {
  const customer = await makeSigner([collectScope(SUN, OWN, ENROLLED)]);
  const finance = await makeSigner([reconcileScope(SUN)]);
  const key = await makeRequestKey();
  const stack = start({ MANDATE_SIGNERS: JSON.stringify([customer.enrolment, finance.enrolment]) });
  for (const each of Object.values(DEBTS)) await stack.bounce(each);
  await stack.consent({ sun: SUN, reference: OWN, consentId: CONSENT });
  await stack.consent({ sun: SUN, reference: NEIGHBOUR, consentId: NEIGHBOURS_CONSENT });

  const mandate = await customer.sign({ scopes: [collectScope(SUN, OWN, CAP)], key });
  const send: World["send"] = async (request, proof, by, iat) => stack.gateway(await withMandate(request, proof, by, iat));
  return { ...stack, customer, finance, key, mandate, send, asCustomer: (request) => send(request, mandate, key) };
}
