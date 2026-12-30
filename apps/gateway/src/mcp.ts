/** The MCP server at `/mcp`: Streamable HTTP, no sessions, six tools. */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter, HttpServer } from "effect/http";
import type { HttpRpcRequest } from "@sibylline-labs/hera";
import { HeraError } from "@sibylline-labs/hera/core";
import { ScheduleQuery } from "../../kraken-bridge/src/contract.ts";
import { BankDetails, validateBankDetails } from "./bank-details.ts";
import { allocate, AllocationRequest, BooksRequest, collect, CollectionRequest, holdRequest, reconcile } from "./collections.ts";
import { type GatewayEnv, SERVICE } from "./env.ts";
import { MandateRefusedError } from "./mandate.ts";
import { toCurrentVersion } from "./mcp-legacy.ts";
import { readSchedule } from "./schedule.ts";
import { FileToInspect, inspectStandard18 } from "./standard18.ts";

const SERVER = {
  name: SERVICE,
  version: "0.1.0",
  instructions:
    "UK utility Direct Debits for Severn Trent Water and Hafren Dyfrdwy. Every amount is whole pence (4875 is £48.75). Collecting money, reading the books and setting cash against a debt need an access token and the HTTP request signed with a Mandate; the other tools need nothing. A source of fixture marks invented data.",
};

/** The HTTP request a tool call came in, as sent, and the Worker's bindings. */
class Call extends Context.Service<Call, { readonly env: GatewayEnv; readonly request: HttpRpcRequest }>()("open-trent-payments-gateway/mcp/Call") {}

const ToolRefusal = Schema.Struct({
  code: Schema.String,
  status: Schema.Int,
  detail: Schema.String,
  /** Which rule refused a mandate. */
  reason: Schema.optionalKey(Schema.String),
  help: Schema.optionalKey(Schema.String),
});

const signWith = (verb: string) =>
  `Send Authorization: Bearer with a token from POST /v1/oauth/token. Also sign this HTTP request with signHttpRequest from @sibylline-labs/mandate, using a mandate for ${verb}, and send its X-Mandate-Proof and X-Mandate-Pop headers. See https://docs.sibylline.group/mandate/.`;
const COLLECT_HELP = signWith("utility:dd_collect that names the customer's reference and a cap in pence");
const RECONCILE_HELP = signWith("utility:dd_reconcile that names the service user, from a passkey enrolled for finance");

const ALLOCATE_HELP = signWith("utility:dd_allocate that names the service user, from a passkey enrolled for finance");

const toRefusal =
  (help?: string) =>
  (error: HeraError | MandateRefusedError): typeof ToolRefusal.Type => ({
    code: error.code,
    status: error.httpStatus,
    detail: error.publicMessage,
    ...(error instanceof MandateRefusedError ? { reason: error.reason } : {}),
    ...(help !== undefined && (error.httpStatus === 401 || error instanceof MandateRefusedError) ? { help } : {}),
  });

const answers = { success: Schema.Record(Schema.String, Schema.Unknown), failure: ToolRefusal, dependencies: [Call] };

const LookupSchedule = Tool.make("dd_lookup_schedule", {
  ...answers,
  description: "Reads one Kraken account's Direct Debit schedule: each instalment, whether it was paid, and the Guarantee in English and Welsh.",
  parameters: ScheduleQuery,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ValidateBankDetails = Tool.make("dd_validate_bank_details", {
  ...answers,
  description:
    "Checks a UK sort code and account number with the published modulus rules. valid means the number could exist, not that the account is open or whose it is. uncheckable is not a pass.",
  parameters: BankDetails,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const InitiateWithMandate = Tool.make("dd_initiate_with_mandate", {
  ...answers,
  description:
    "Collects one unpaid Direct Debit under the customer's VRP consent. The HTTP request needs an access token and must be signed with the customer's Mandate. Call it without payment first to see the debts and consents. Sending the same payment again is safe.",
  parameters: CollectionRequest,
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true);

const InspectStandard18 = Tool.make("dd_inspect_standard18", {
  ...answers,
  description:
    "Checks a Bacs Standard 18 file: its layout, its contra record and its totals. Keep the sha256 it answers, and pass it as approvedSha256 before the file is sent to find any change made in between.",
  parameters: FileToInspect,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ReconciliationSummary = Tool.make("dd_reconciliation_summary", {
  ...answers,
  description:
    "For finance staff: one brand's books at the end of a day, with cash that nothing explains. The HTTP request needs an access token and must be signed with a finance Mandate.",
  parameters: BooksRequest,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const AllocateSuspense = Tool.make("dd_allocate_suspense", {
  ...answers,
  description:
    "For finance staff: settles one customer's debt with one item of unexplained cash of the same amount, and ends any payment link for it. It cannot be undone here. The HTTP request needs an access token and must be signed with a finance Mandate for allocating. Sending the same item and debt again is safe.",
  parameters: AllocationRequest,
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true);

const tools = Toolkit.make(LookupSchedule, ValidateBankDetails, InitiateWithMandate, InspectStandard18, ReconciliationSummary, AllocateSuspense);

const answer = (run: (call: Call["Service"]) => Effect.Effect<object, HeraError | MandateRefusedError>, help?: string) =>
  Effect.flatMap(Call, run).pipe(
    Effect.map((value) => Object.fromEntries(Object.entries(value))),
    Effect.mapError(toRefusal(help)),
  );

const handlers = tools.toLayer({
  dd_lookup_schedule: (query) => answer(({ env }) => readSchedule(env, query)),
  dd_validate_bank_details: (details) => answer(({ env }) => validateBankDetails(env, details)),
  dd_initiate_with_mandate: (input) => answer(({ env, request }) => collect(env, request, input), COLLECT_HELP),
  dd_inspect_standard18: (input) => answer(() => inspectStandard18(input)),
  dd_reconciliation_summary: (input) => answer(({ env, request }) => reconcile(env, request, input), RECONCILE_HELP),
  dd_allocate_suspense: (input) => answer(({ env, request }) => allocate(env, request, input), ALLOCATE_HELP),
});

/** Built once for the isolate and holding nothing of any request, which arrives with its own `Call`. */
const server = HttpRouter.toWebHandler(
  McpServer.layerHttpRequestScoped({
    ...SERVER,
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28],
    registrations: McpServer.toolkit(tools).pipe(Layer.provide(handlers)),
  }).pipe(Layer.provide(HttpServer.layerServices)),
  { disableLogger: true },
);

export const serveMcp = (request: Request, env: GatewayEnv): Promise<Response> =>
  holdRequest(request).pipe(
    Effect.flatMap((held) => {
      const next = toCurrentVersion(held, SERVER);
      return next instanceof Response
        ? Effect.succeed(next)
        : Effect.promise(() => server.handler(next, Context.make(Call, { env, request: held })));
    }),
    Effect.catch((error) => Effect.succeed(HeraError.toResponse(error))),
    Effect.runPromise,
  );
