/** Reads a gateway reply as one short line, so that a refusal for the wrong reason shows. */
import * as Schema from "effect/Schema";

const Body = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  debt: Schema.optionalKey(Schema.Struct({ status: Schema.String })),
  debts: Schema.optionalKey(Schema.Array(Schema.Struct({ status: Schema.String }))),
  /** Words from a tool, the HTTP status again in a refusal. */
  status: Schema.optionalKey(Schema.Union([Schema.String, Schema.Finite])),
});
const decodeBody = Schema.decodeUnknownSync(Body);
const ToolReply = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.Boolean,
    content: Schema.Array(Schema.Struct({ text: Schema.String })),
  }),
});
const decodeToolReply = Schema.decodeUnknownSync(ToolReply);

function describe(outcome: string, body: unknown): string {
  const { code, reason, debt, debts, status } = decodeBody(body);
  return [outcome, reason ?? code ?? debt?.status ?? debts?.map((owed) => owed.status).join(", ") ?? status].join(" ");
}

/** `403 not_covered`, `200 in-progress`. */
export const describeReply = async (reply: Response): Promise<string> => describe(String(reply.status), await reply.json());

export async function readToolReply(reply: Response): Promise<{ readonly isError: boolean; readonly text: string }> {
  const { isError, content } = decodeToolReply(await reply.json()).result;
  return { isError, text: content[0]?.text ?? "" };
}

/** `tool error not_covered`, `tool ok in-progress`. */
export async function describeToolReply(reply: Response): Promise<string> {
  const { isError, text } = await readToolReply(reply);
  if (isError && !text.startsWith("{")) return "tool error invalid arguments";
  return describe(isError ? "tool error" : "tool ok", JSON.parse(text));
}
