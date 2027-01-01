/** What a signed request may ask of the collections Worker, over REST or MCP. Nothing reaches it without a verified mandate. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type HttpRpcRequest, toHttpRpcRequest } from "@sibylline-labs/hera";
import { fn as heraFn, HeraError } from "@sibylline-labs/hera/core";
import { rpcBoundary } from "@sibylline-labs/hera/v1";
import { ServiceUserNumber } from "../../bacs-ingest/src/contract.ts";
import { BankStatement, BankStatementFields, CollectionFile, CollectionFileFields, ReconciliationQueryFields, SuspenseAllocation, SuspenseAllocationFields, VrpCollectionFields } from "../../collections/src/contract.ts";
import type { GatewayEnv } from "./env.ts";
import {
  type FinanceMandate,
  type PaymentMandate,
  verifyAllocateMandate,
  verifyPaymentMandate,
  verifyReconcileMandate,
  verifyRecordMandate,
} from "./mandate.ts";
import { CollectablePence, SignableReference } from "./scopes.ts";

/** Room for a Standard 18 file of some 3,900 records. */
export const MAX_BODY_BYTES = 512 * 1024;

const Payment = Schema.Struct({
  debtId: VrpCollectionFields.debtId,
  consentId: VrpCollectionFields.consentId.annotate({ description: "The customer's authorised VRP consent" }),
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
  on: ReconciliationQueryFields.on.annotate({ description: "The day to read, as YYYY-MM-DD" }),
});
export type BooksRequest = typeof BooksRequest.Type;

const { serviceUserNumber: brand } = BooksRequest.fields;
export const CollectionFileRequest = Schema.Struct({
  serviceUserNumber: brand,
  source: CollectionFileFields.source,
  fileId: CollectionFileFields.fileId,
  totalPence: CollectionFileFields.totalPence,
});
export const StatementRequest = Schema.Struct({
  serviceUserNumber: brand,
  source: BankStatementFields.source,
  lines: BankStatementFields.lines,
});
export const AllocationRequest = Schema.Struct({
  serviceUserNumber: brand,
  lineId: SuspenseAllocationFields.lineId.annotate({ description: "The suspense item, as dd_reconciliation_summary lists it" }),
  debtId: SuspenseAllocationFields.debtId.annotate({ description: "The debt it pays, for exactly the same amount" }),
});

/** The request with its body read once, so that the bytes checked are the bytes used. */
export const holdRequest = (request: Request) =>
  Effect.tryPromise({
    try: () => toHttpRpcRequest(request, { maxBytes: MAX_BODY_BYTES }),
    catch: (cause) => (HeraError.is(cause) ? cause : HeraError.badRequest()),
  });

/** Every call to the collections Worker is one of those below. Each takes whom it is about from the mandate. */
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
const recordFile = (env: GatewayEnv, { serviceUserNumber: sun }: FinanceMandate<"record">, file: Omit<CollectionFile, "sun">) =>
  ledger(env).recordCollectionFile({ sun, ...file });
const recordLines = (env: GatewayEnv, { serviceUserNumber: sun }: FinanceMandate<"record">, statement: Omit<BankStatement, "sun">) =>
  ledger(env).recordStatement({ sun, ...statement });
const allocateCash = (
  env: GatewayEnv,
  { serviceUserNumber: sun, mandateId }: FinanceMandate<"allocate">,
  { lineId, debtId }: Pick<SuspenseAllocation, "lineId" | "debtId">,
) => ledger(env).allocateSuspense({ sun, lineId, debtId, mandateId });
const readBooks = (env: GatewayEnv, { serviceUserNumber: sun }: FinanceMandate<"reconcile">, on: string) => ledger(env).reconciliation({ sun, on });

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
  return yield* readBooks(env, yield* verifyReconcileMandate(env, signed, serviceUserNumber), on);
});

export const recordCollectionFile = heraFn("Gateway.recordCollectionFile")(function* (
  env: GatewayEnv,
  signed: HttpRpcRequest,
  { serviceUserNumber, ...file }: typeof CollectionFileRequest.Type,
) {
  yield* recordFile(env, yield* verifyRecordMandate(env, signed, serviceUserNumber), file);
  return { status: "recorded" };
});

export const recordStatement = heraFn("Gateway.recordStatement")(function* (
  env: GatewayEnv,
  signed: HttpRpcRequest,
  { serviceUserNumber, ...statement }: typeof StatementRequest.Type,
) {
  yield* recordLines(env, yield* verifyRecordMandate(env, signed, serviceUserNumber), statement);
  return { status: "recorded" };
});

export const allocate = heraFn("Gateway.allocate")(function* (
  env: GatewayEnv,
  signed: HttpRpcRequest,
  { serviceUserNumber, ...item }: typeof AllocationRequest.Type,
) {
  return { debt: yield* allocateCash(env, yield* verifyAllocateMandate(env, signed, serviceUserNumber), item) };
});
