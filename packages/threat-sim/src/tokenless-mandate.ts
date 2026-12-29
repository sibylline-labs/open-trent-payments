import { signCompactEs256Jws } from "@sibylline-labs/mandate";
import { describeReply, describeToolReply } from "./replies.ts";
import type { Scenario } from "./scenario.ts";
import { makeRequestKey, withMandate } from "./signer.ts";
import { collectionRequest, collectionTool, DEBTS, makeWorld, paymentOf, tokenOf, withToken } from "./world.ts";

const ISSUER = "open-trent-payments-gateway";

export const tokenlessMandate: Scenario = {
  id: "tokenless-mandate",
  title: "A stolen mandate is no use without its own signer's access token",
  async run(host, { control, attack }) {
    const world = await makeWorld(host.start);
    const { customer, finance, mandate, key, gateway, ledgerCalls } = world;
    const january = paymentOf(DEBTS.january);

    const callsBefore = ledgerCalls();
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: ISSUER, aud: ISSUER, sub: customer.clientId, iat: now, exp: now + 3600 };
    const forged = await signCompactEs256Jws(claims, (await makeRequestKey()).privateKey, { typ: "at+jwt", kid: "v1" });
    const real = await tokenOf(world, customer);
    const [head, , signature] = real.split(".");
    const extended = [head, btoa(JSON.stringify({ ...claims, exp: now + 86_400 })).replace(/=+$/, ""), signature].join(".");
    const tokens = [
      ["no token", null, "401 invalid_token"],
      ["a token signed by another key", forged, "401 invalid_token"],
      ["a token whose end date was moved", extended, "401 invalid_token"],
      ["another signer's own token", await tokenOf(world, finance), "403 token_of_another_client"],
    ] as const;
    for (const [name, token, refusal] of tokens) {
      const send = async (request: Request) => {
        const signed = await withMandate(request, mandate, key);
        return gateway(token === null ? signed : withToken(signed, token));
      };
      attack(name, refusal, await describeReply(await send(collectionRequest(january))));
      attack(`${name}, over MCP`, `tool error ${refusal.slice(4)}`, await describeToolReply(await send(collectionTool(january))));
    }
    attack("calls that reached the ledger", "0", String(ledgerCalls() - callsBefore));
    control("the customer's own token and mandate", "200 in-progress", await describeReply(await world.asCustomer(collectionRequest(january))));
  },
};
