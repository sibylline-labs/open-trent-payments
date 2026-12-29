/** What a signed request may ask of the collections Worker, over REST or MCP. Nothing reaches it without a verified mandate. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type HttpRpcRequest, toHttpRpcRequest } from "@sibylline-labs/hera";
import { fn as heraFn, HeraError } from "@sibylline-labs/hera/core";
import { rpcBoundary } from "@sibylline-labs/hera/v1";
import { ServiceUserNumber } from "../../bacs-ingest/src/contract.ts";
import { ReconciliationQuery, VrpCollection } from "../../collections/src/contract.ts";
import type { GatewayEnv } from "./env.ts";
import { type FinanceMandate, type PaymentMandate, verifyFinanceMandate, verifyPaymentMandate } from "./mandate.ts";
import { CollectablePence, SignableReference } from "./scopes.ts";

/** Room for a Standard 18 file of some 3,900 records. */
export const MAX_BODY_BYTES = 512 * 1024;

const Payment = Schema.Struct({
  debtId: VrpCollection.fields.debtId,
  consentId: VrpCollection.fields.consentId.annotate({ description: "The customer's authorised VRP consent" }),
  amountPence: CollectablePence.annotate({ description: "The whole debt, in pence: £48.75 is 4875" }),
});
export const CollectionRequest = Schema.Struct({
  serviceUserNumber: ServiceUserNumber.annotate({ description: "990001 is Severn Trent Water, 990002 is Hafren Dyfrdwy" }),
  reference: SignableReference.annotate({ description: "The customer's Direct Debit reference" }),
  payment: Schema.optionalKey(Payment).annotate({ description: "Leave out to be told what is owed. Nothing is collected then" }),
});
export type CollectionRequest = typeof CollectionRequest.Type;

export const BooksRequest = Schema.Struct({
  serviceUserNumber: CollectionRequest.fields.serviceUserNumber,
  on: ReconciliationQuery.fields.on.annotate({ description: "The day to read, as YYYY-MM-DD" }),
});
export type BooksRequest = typeof BooksRequest.Type;

/** The request with its body read once, so that the bytes checked are the bytes used. */
export const holdRequest = (request: Request) =>
  Effect.tryPromise({
    try: () => toHttpRpcRequest(request, { maxBytes: MAX_BODY_BYTES }),
    catch: (cause) => (HeraError.is(cause) ? cause : HeraError.badRequest()),
  });

/** Every call to the collections Worker is one of the three below. Each takes whom it is about from the mandate. */
const ledger = (env: GatewayEnv) =>
  rpcBoundary(
    { to: "srn:door:open-trent-payments-collections/collect", in: ["srn:obj:payments/mandate#verified"] },
    () => env.COLLECTIONS,
    { service: "collections" },
  );
const readDebts = (env: GatewayEnv, { serviceUserNumber: sun, reference }: PaymentMandate) => ledger(env).recovery({ sun, reference });
const collectDebt = (env: GatewayEnv, { mandateId, maxPence, serviceUserNumber }: PaymentMandate, payment: typeof Payment.Type) =>
  ledger(env).collectByVrp({
    mandate: { mandateId, maxPence, serviceUserNumber },
    debtId: payment.debtId,
    consentId: payment.consentId,
  });
const readBooks = (env: GatewayEnv, { serviceUserNumber: sun }: FinanceMandate, on: string) => ledger(env).reconciliation({ sun, on });

/**
 * Collects one debt, or answers what is owed when the request names none. It never picks a debt itself:
 * a repeat of the request could then pick a second one.
 */
export const collect = heraFn("Gateway.collect")(function* (env: GatewayEnv, signed: HttpRpcRequest, request: CollectionRequest) {
  const { serviceUserNumber, reference, payment } = request;
  const mandate = yield* verifyPaymentMandate(env, signed, { serviceUserNumber, reference, amountPence: payment?.amountPence ?? 1 });
  // The collections Worker cannot tell whose debt a mandate covers, so that is settled here.
  const { source, debts, consents } = yield* readDebts(env, mandate);
  if (payment === undefined) return { source, debts, consents };
  const debt = debts.find(({ debtId }) => debtId === payment.debtId);
  if (debt === undefined) return yield* HeraError.notFound("No such debt under this reference");
  if (Number(debt.amountPence) !== payment.amountPence) return yield* HeraError.conflict("The debt is for another amount");
  return { source, debt: yield* collectDebt(env, mandate, payment) };
});

export const reconcile = heraFn("Gateway.reconcile")(function* (env: GatewayEnv, signed: HttpRpcRequest, { serviceUserNumber, on }: BooksRequest) {
  return yield* readBooks(env, yield* verifyFinanceMandate(env, signed, serviceUserNumber), on);
});
