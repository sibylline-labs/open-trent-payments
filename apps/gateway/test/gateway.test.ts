import { makeStack } from "./harness.ts";
import { describe, expect, test } from "bun:test";
import { VECTOR_SUBSTITUTIONS, VECTOR_WEIGHT_ROWS } from "../../../packages/payments-core/test/fixtures/modulus-vectors.ts";
import { CLIENT_SECRET, makeSigner, makeSigningKey, toolRequest } from "../../../packages/threat-sim/src/index.ts";
import { allocateScope, collectScope, recordScope } from "../src/scopes.ts";

const ORIGIN = "https://gateway.example";
type Secrets = Parameters<typeof makeStack>[0];

async function postMcp(body: object, headers: Record<string, string> = {}) {
  const reply = await makeStack({}).gateway(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", ...body }),
    }),
  );
  const text = await reply.text();
  return { status: reply.status, body: text === "" ? null : JSON.parse(text) };
}

async function callTool(name: string, args: object, secrets: Secrets = {}) {
  const reply = await makeStack(secrets).gateway(toolRequest(name, args));
  const { result } = (await reply.json()) as { result: Record<string, any> };
  return result["isError"] ? JSON.parse(result["content"][0].text) : result["structuredContent"];
}

const TOOLS = [
  "dd_allocate_suspense",
  "dd_initiate_with_mandate",
  "dd_inspect_standard18",
  "dd_lookup_schedule",
  "dd_reconciliation_summary",
  "dd_validate_bank_details",
];

describe("the MCP server", () => {
  // admits: boundary-io: two generations of the MCP wire format meet one server, and clients of both are in use
  test("offers the same tools to clients of the current and the older versions", async () => {
    const hello = await postMcp({
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } },
    });
    expect(hello.body.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    expect((await postMcp({ method: "notifications/initialized" })).status).toBe(202);

    const current = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const lists = [
      await postMcp({ id: 2, method: "tools/list" }, { "mcp-protocol-version": "2025-06-18" }),
      await postMcp({ id: 2, method: "tools/list", params: { _meta: current } }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" }),
    ];
    for (const { body } of lists) {
      expect(body.result.tools.map(({ name }: { name: string }) => name).toSorted()).toEqual(TOOLS);
    }
    // A web page may not drive the server from its visitor's browser.
    expect((await postMcp({ id: 3, method: "initialize" }, { origin: "https://elsewhere.example" })).status).toBe(403);
  });

  // admits: boundary-io: anyone can send these, and a 503 would report the sender's mistake as an outage of ours
  test.each([
    ["a method no header can carry", { method: "tools/\u4e2d" }],
    ["a method with a line break", { method: "a\nb" }],
    ["a tool name with a line break", { method: "tools/call", params: { name: "a\r\nx: y" } }],
  ])("refuses %s as the sender's mistake", async (_name, message) => {
    expect(await postMcp({ id: 1, ...message })).toMatchObject({ status: 400, body: { error: { code: -32600 } } });
  });
  // admits: boundary-io: the depth passes the parser and fails only when the message is written out again
  test("refuses arguments nested too deep as the sender's mistake", async () => {
    const depth = 100_000;
    const body = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"dd_lookup_schedule","arguments":${"[".repeat(depth)}${"]".repeat(depth)}}}`;
    expect((await makeStack({}).gateway(new Request(`${ORIGIN}/mcp`, { method: "POST", body }))).status).toBe(400);
  });

  // admits: integration: the tool, the Kraken bridge and its refusals must agree across the binding
  test("reads an account's schedule, and says when there is none", async () => {
    expect(await callTool("dd_lookup_schedule", { accountId: "A-1A2B3C4D" })).toMatchObject({
      source: "fixture",
      serviceUserNumber: "990001",
      instruction: { reference: "STW-0001234567" },
    });
    expect(await callTool("dd_lookup_schedule", { accountId: "A-00000000" })).toMatchObject({ code: "not_found", status: 404 });
  });
});

const tableOf = (weights: string | null): Secrets => ({
  MODULUS_DATA: { get: async (name: string) => (name === "VALACDOS.txt" ? weights : VECTOR_SUBSTITUTIONS) } as unknown as NonNullable<Secrets["MODULUS_DATA"]>,
});

// admits: boundary-io: an account that nobody checked must never read as valid, whichever way the check could not be made
test.each([
  ["a number that passes", tableOf(VECTOR_WEIGHT_ROWS), "08-99-99", "66374958", { status: "valid" }],
  ["a number that fails", tableOf(VECTOR_WEIGHT_ROWS), "089999", "66374959", { status: "invalid", reason: "modulus-check" }],
  ["a sort code outside the table", tableOf(VECTOR_WEIGHT_ROWS), "000000", "66374958", { status: "uncheckable", reason: "sort-code-not-in-table" }],
  ["a sort code that is not one", tableOf(VECTOR_WEIGHT_ROWS), "0899", "66374958", { status: "invalid", reason: "sort-code-format" }],
  ["no table bound", {}, "089999", "66374958", { status: "uncheckable", reason: "no-modulus-table" }],
  ["a table nobody has uploaded", tableOf(null), "089999", "66374958", { status: "uncheckable", reason: "no-modulus-table" }],
  ["a table in another format", tableOf("<html>"), "089999", "66374958", { code: "service_unavailable", status: 503 }],
] as const)("checks bank details: %s", async (_name, secrets, sortCode, accountNumber, expected) => {
  expect(await callTool("dd_validate_bank_details", { sortCode, accountNumber }, secrets)).toMatchObject(expected);
});

// admits: boundary-io: the list is typed by hand into a secret, and one read loosely would admit someone nobody meant to
test("signs in only a client on a list it can read exactly", async () => {
  const { clientId, enrolment } = await makeSigner([collectScope("990001", "STW-0004417201", 5000)]);
  const SESSION_SIGNING_KEY = await makeSigningKey();
  const signIn = async (signers: ReadonlyArray<object>, change: Record<string, string> = {}) => {
    const { gateway } = makeStack({ SESSION_SIGNING_KEY, MANDATE_SIGNERS: JSON.stringify(signers) });
    const fields = { grant_type: "client_credentials", client_id: clientId, client_secret: CLIENT_SECRET, ...change };
    return gateway(new Request(`${ORIGIN}/v1/oauth/token`, { method: "POST", body: new URLSearchParams(fields) }));
  };
  const issued = await signIn([enrolment]);
  expect(issued.status).toBe(200);
  expect(issued.headers.get("cache-control")).toBe("no-store");
  expect(await issued.json()).toEqual({ access_token: expect.any(String), token_type: "Bearer", expires_in: 3600 });
  expect((await signIn([enrolment], { client_secret: "a guess" })).status).toBe(401);
  expect((await signIn([enrolment], { client_id: "nobody" })).status).toBe(401);

  const { enrolment: other } = await makeSigner([collectScope("990001", "STW-0004417202", 5000)]);
  const [recorder, allocator] = [await makeSigner([recordScope("990001")], "one-person"), await makeSigner([allocateScope("990002")], "one-person")];
  expect((await signIn([enrolment, recorder.enrolment])).status).toBe(200);
  const unreadable = [
    [enrolment, recorder.enrolment, allocator.enrolment],
    [enrolment, { ...other, publicKey: (enrolment as { publicKey: object }).publicKey }],
    [enrolment, { ...other, clientId }],
    [{ ...enrolment, scopes: ["mandate:utility:dd_collect?service_user_number=990001"] }],
    [{ ...enrolment, scopes: [] }],
  ];
  for (const signers of unreadable) expect((await signIn(signers)).status).toBe(503);
});
