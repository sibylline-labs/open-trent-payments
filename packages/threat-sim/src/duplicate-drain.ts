import { describeReply, describeToolReply } from "./replies.ts";
import type { Scenario } from "./scenario.ts";
import { withMandate } from "./signer.ts";
import { collectionRequest, collectionTool, DEBTS, makeWorld, OWN, paymentOf, SUN } from "./world.ts";

const AT_ONCE = 10;

export const duplicateDrain: Scenario = {
  id: "duplicate-drain",
  title: "However often a debt is asked for, the customer pays it once",
  async run(host, { control, attack }) {
    const world = await makeWorld(host.start);
    const { mandate, key, withCustomerToken, asCustomer, bounce, settle, paid } = world;
    const { january } = DEBTS;
    const payment = paymentOf(january);

    const first = await withMandate(collectionRequest(payment), mandate, key);
    const captured = { method: "POST", headers: first.headers, body: await first.text() };
    const replay = async () => describeReply(await withCustomerToken(new Request(first.url, captured)));

    const rush = await Promise.all(
      Array.from({ length: AT_ONCE }, async (_, i) =>
        i % 2 === 0 ? describeReply(await asCustomer(collectionRequest(payment))) : describeToolReply(await asCustomer(collectionTool(payment))),
      ),
    );
    control("the customer's own payment", "200 in-progress", rush[0]!);
    attack(`${AT_ONCE} requests at once, over REST and MCP`, "200 in-progress, tool ok in-progress", [...new Set(rush)].toSorted().join(", "));
    attack("a captured request, sent again", "200 in-progress", await replay());
    await world.consent({ sun: SUN, reference: OWN, consentId: "consent-own-2" });
    const elsewhere = paymentOf(january, { consentId: "consent-own-2" });
    attack("the same debt under a second consent", "409 conflict", await describeReply(await asCustomer(collectionRequest(elsewhere))));
    await settle();
    attack("a captured request, after the debt is paid", "200 settled", await replay());
    await bounce(january);
    attack("the bank's advice sent twice, then collected again", "200 settled", await describeReply(await asCustomer(collectionRequest(payment))));
    await settle();
    attack("what the bank was asked to pay", String(january.amountPence), paid(SUN).join());
  },
};
