/**
 * Lets clients of the older, session-based MCP versions use this server, which keeps no sessions.
 *
 * Those versions make the session optional, so their handshake has a fixed answer and every other
 * message can be restated as a self-contained request of the current version.
 */
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { HttpRpcRequest } from "@sibylline-labs/hera";

export const CURRENT_VERSION = "2026-07-28";
const OLDER_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const isOlder = Schema.is(Schema.Literals(OLDER_VERSIONS));

const Message = Schema.fromJsonString(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Finite])),
    method: Schema.String,
    params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);
const decodeMessage = Schema.decodeUnknownResult(Message);

export interface ServerInfo {
  readonly name: string;
  readonly version: string;
  readonly instructions: string;
}

const invalidRequest = (message: string) =>
  Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message } }, { status: 400 });

/** A request for the current version's server, or the answer when none is needed. */
export function toCurrentVersion(held: HttpRpcRequest, server: ServerInfo): Request | Response {
  try {
    return restate(held, server);
  } catch {
    // A method or tool name that no header can carry, or arguments nested too deep to write out again.
    return invalidRequest("The message cannot be read");
  }
}

function restate(held: HttpRpcRequest, server: ServerInfo): Request | Response {
  const headers = new Headers(held.headers.map(([name, value]): [string, string] => [name, value]));
  const unchanged = () => new Request(held.url, { method: held.method, headers, body: held.body });
  const version = headers.get("mcp-protocol-version");
  // Everything the server itself refuses, a browser's cross-origin call among it, is left to it.
  if (held.method !== "POST" || headers.has("origin") || (version !== null && !isOlder(version))) return unchanged();
  const decoded = decodeMessage(new TextDecoder().decode(held.body ?? new ArrayBuffer(0)));
  if (Result.isFailure(decoded)) {
    return invalidRequest("Send one JSON-RPC message in each request");
  }
  const { id, method, params = {} } = decoded.success;
  if (id === undefined) return new Response(null, { status: 202 });
  if (method === "initialize") {
    const asked = params["protocolVersion"];
    const { instructions, ...serverInfo } = server;
    const protocolVersion = isOlder(asked) ? asked : OLDER_VERSIONS[0];
    return Response.json({
      jsonrpc: "2.0",
      id,
      result: { protocolVersion, capabilities: { tools: {} }, serverInfo, instructions },
    });
  }
  if (method === "ping") return Response.json({ jsonrpc: "2.0", id, result: {} });

  headers.set("mcp-protocol-version", CURRENT_VERSION);
  headers.set("mcp-method", method);
  if (typeof params["name"] === "string") headers.set("mcp-name", params["name"]);
  headers.delete("content-length");
  const claims = {
    "io.modelcontextprotocol/protocolVersion": CURRENT_VERSION,
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  return new Request(held.url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: claims } }),
  });
}
