import { collectScope } from "@open-trent-payments/gateway/scopes";
import { describeReply, describeToolReply } from "./replies.ts";
import type { Scenario } from "./scenario.ts";
import { delegate, makeRequestKey, makeSigner, withMandate } from "./signer.ts";
import { CAP, collectionRequest, collectionTool, DEBTS, makeWorld, OWN, paymentOf, SUN } from "./world.ts";

export const forgedMandate: Scenario = {
  id: "forged-mandate",
  title: "Money moves only on a mandate the customer's own passkey signed, for exactly this request",
  async run(host, { control, attack }) {
    const world = await makeWorld(host.start);
    const { customer, key, mandate, gateway, send, ledgerCalls } = world;
    const scopes = [collectScope(SUN, OWN, CAP)];
    const january = paymentOf(DEBTS.january);
    const [stranger, thief] = [await makeSigner(scopes, customer.memberId), await makeRequestKey()];

    const forged = await stranger.sign({ scopes, key: thief });
    const request = mandate.root.request;
    const raised = { ...mandate, root: { ...mandate.root, request: { ...request, scopes: [collectScope(SUN, OWN, 9000)] } } };
    const extended = { ...mandate, root: { ...mandate.root, request: { ...request, exp: request.exp + 86_400 } } };
    const refusals: ReadonlyArray<readonly [string, string, () => Promise<Response>]> = [
      ["no mandate at all", "missing_proof", () => gateway(collectionRequest(january))],
      [
        "a mandate that is not one",
        "invalid_format",
        () => gateway(new Request(collectionRequest(january), { headers: { "x-mandate-proof": "e30" } })),
      ],
      ["a stranger's passkey under the customer's name", "unknown_signer", () => send(collectionRequest(january), forged, thief)],
      [
        "a stranger's signature under the customer's public key",
        "invalid_signature",
        () => send(collectionRequest(january), { ...forged, root: { ...forged.root, public_key_jwk: customer.publicKey } }, thief),
      ],
      ["a cap raised after signing", "challenge_mismatch", () => send(collectionRequest(january), raised, key)],
      ["an end date moved after signing", "challenge_mismatch", () => send(collectionRequest(january), extended, key)],
      [
        "a mandate past its end",
        "expired",
        async () => send(collectionRequest(january), await customer.sign({ scopes, key, expiresIn: -60 }), key),
      ],
      [
        "a passkey signature made for another site",
        "rp_id_mismatch",
        async () => send(collectionRequest(january), await customer.sign({ scopes, key, passkey: { rpId: "phish.example" } }), key),
      ],
      ["a copied mandate without its key", "pop_invalid_signature", () => send(collectionRequest(january), mandate, thief)],
      [
        "a debt swapped after signing",
        "pop_body_mismatch",
        async () => {
          const { headers } = await withMandate(collectionRequest(january), mandate, key);
          return gateway(new Request(collectionRequest(paymentOf(DEBTS.february)), { headers }));
        },
      ],
      [
        "a signature lifted from another route",
        "pop_request_mismatch",
        async () => {
          const { headers } = await withMandate(collectionTool(january), mandate, key);
          return gateway(new Request(collectionRequest(january), { headers }));
        },
      ],
      [
        "a request signed ten minutes ago",
        "pop_expired",
        () => send(collectionRequest(january), mandate, key, Math.floor(Date.now() / 1000) - 600),
      ],
      [
        "a delegation signed by a key the mandate never named",
        "invalid_signature",
        async () => {
          const { links } = await delegate(forged, thief, { scopes, cnf: { jwk: thief.jwk } });
          return send(collectionRequest(january), { ...mandate, links }, thief);
        },
      ],
    ];
    for (const [name, reason, reply] of refusals) attack(name, `403 ${reason}`, await describeReply(await reply()));
    attack("a forgery over MCP", "tool error unknown_signer", await describeToolReply(await send(collectionTool(january), forged, thief)));
    const unenrolled = host.start({ MANDATE_SIGNERS: "" });
    attack(
      "a gateway that knows no signers",
      "503 mandate_signers_unconfigured",
      await describeReply(await unenrolled.gateway(await withMandate(collectionRequest(january), mandate, key))),
    );
    attack("calls that reached the ledger", "0", String(ledgerCalls() + unenrolled.ledgerCalls()));

    control("what the customer owes", "200 owed, owed, owed, owed", await describeReply(await world.asCustomer(collectionRequest())));
    control("the customer's own payment", "200 in-progress", await describeReply(await world.asCustomer(collectionRequest(january))));
    await world.settle();
    control("the same over MCP, once paid", "tool ok settled", await describeToolReply(await world.asCustomer(collectionTool(january))));
    attack("what the bank was asked to pay", "4875", world.paid(SUN).join());
  },
};
