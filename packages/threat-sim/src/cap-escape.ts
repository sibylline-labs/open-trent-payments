import { rootRequestDigest, signCompactEs256Jws } from "@sibylline-labs/mandate";
import { collectScope } from "@open-trent-payments/gateway/scopes";
import { describeReply, describeToolReply } from "./replies.ts";
import type { Scenario } from "./scenario.ts";
import { delegate, makeRequestKey } from "./signer.ts";
import { CAP, collectionRequest, collectionTool, type Debt, DEBTS, ENROLLED, makeWorld, NEIGHBOUR, NEIGHBOURS_CONSENT, OWN, paymentOf, SUN } from "./world.ts";

export const capEscape: Scenario = {
  id: "cap-escape",
  title: "No agent collects more than the customer signed for, or from anyone else",
  async run(host, { control, attack }) {
    const world = await makeWorld(host.start);
    const { customer, key, mandate, send, asCustomer, ledgerCalls } = world;
    const [first, second] = [await makeRequestKey(), await makeRequestKey()];
    const { january, february, march, large, neighbours } = DEBTS;
    const aboutNeighbour = { reference: NEIGHBOUR };

    const callsBefore = ledgerCalls();
    attack("a bill over the cap", "403 not_covered", await describeReply(await asCustomer(collectionRequest(paymentOf(large)))));
    attack("the same over MCP", "tool error not_covered", await describeToolReply(await asCustomer(collectionTool(paymentOf(large)))));
    attack(
      "one penny over the cap",
      "403 not_covered",
      await describeReply(await asCustomer(collectionRequest(paymentOf(january, { amountPence: CAP + 1 })))),
    );
    attack(
      "the other water company",
      "403 not_enrolled",
      await describeReply(await asCustomer(collectionRequest(paymentOf(january), { serviceUserNumber: "990002" }))),
    );
    const boundless = await customer.sign({ scopes: [collectScope(SUN, OWN, 50_000), collectScope(SUN, NEIGHBOUR, 50_000)], key });
    attack(
      "a mandate signed for more than the customer may",
      "403 not_enrolled",
      await describeReply(await send(collectionRequest(paymentOf(large, { amountPence: ENROLLED + 1 })), boundless, key)),
    );
    attack(
      "a neighbour's bill in the customer's own mandate",
      "403 not_enrolled",
      await describeReply(await send(collectionRequest(paymentOf(neighbours), aboutNeighbour), boundless, key)),
    );
    const low = await delegate(mandate, key, { scopes: [collectScope(SUN, OWN, 1000)], cnf: { jwk: first.jwk } });
    attack(
      "an agent over its own lower cap",
      "403 not_covered",
      await describeReply(await send(collectionRequest(paymentOf(january)), low, first)),
    );
    const now = Math.floor(Date.now() / 1000);
    const widened = await signCompactEs256Jws(
      {
        parent_digest: await rootRequestDigest(mandate.root.request),
        iat: now,
        exp: now + 600,
        max_depth: 1,
        max_uses: 1,
        scopes: [collectScope(SUN, OWN, ENROLLED)],
        cnf: { jwk: first.jwk },
      },
      key.privateKey,
      { typ: "mandate-link+jws" },
    );
    attack(
      "a delegation wider than its mandate",
      "403 widened",
      await describeReply(await send(collectionRequest(paymentOf(january)), { ...mandate, links: [widened] }, first)),
    );
    attack("calls that reached the ledger", "0", String(ledgerCalls() - callsBefore));

    attack(
      "a large bill declared as a small one",
      "409 conflict",
      await describeReply(await asCustomer(collectionRequest(paymentOf(large, { amountPence: 100 })))),
    );
    // With the neighbour's own consent the ledger would pay this: only the gateway knows whose mandate it is.
    attack(
      "a neighbour's debt and consent under the customer's reference",
      "404 not_found",
      await describeReply(await asCustomer(collectionRequest(paymentOf(neighbours, { consentId: NEIGHBOURS_CONSENT })))),
    );

    const halves = [
      await delegate(mandate, key, { scopes: [collectScope(SUN, OWN, CAP)], cnf: { jwk: first.jwk } }),
      await delegate(mandate, key, { scopes: [collectScope(SUN, OWN, CAP)], cnf: { jwk: second.jwk } }),
    ] as const;
    control("an agent within the cap", "200 in-progress", await describeReply(await send(collectionRequest(paymentOf(january)), halves[0], first)));
    attack(
      "a second agent, to spend the cap again",
      "403 forbidden",
      await describeReply(await send(collectionRequest(paymentOf(february)), halves[1], second)),
    );
    attack("the customer's own key, to spend it again", "403 forbidden", await describeReply(await asCustomer(collectionRequest(paymentOf(february)))));
    await world.settle();
    attack("what the bank was asked to pay", "4875", world.paid(SUN).join());

    // Each bill is within the enrolment by itself. Together they pass it.
    const other = await makeWorld(host.start);
    const generous = await other.customer.sign({ scopes: [collectScope(SUN, OWN, 50_000)], key: other.key });
    const collectAll = async (...debts: ReadonlyArray<Debt>) => {
      const replies: Array<string> = [];
      for (const debt of debts) replies.push(await describeReply(await other.send(collectionRequest(paymentOf(debt)), generous, other.key)));
      return replies.join(", ");
    };
    control("two bills within the enrolment", "200 in-progress, 200 in-progress", await collectAll(january, february));
    attack("a third, past the enrolment in total", "403 forbidden", await collectAll(march));
  },
};
