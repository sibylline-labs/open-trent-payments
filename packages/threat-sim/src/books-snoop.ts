import { reconcileScope } from "@open-trent-payments/gateway/scopes";
import { describeReply, describeToolReply } from "./replies.ts";
import type { Scenario } from "./scenario.ts";
import { booksTool, collectionRequest, DEBTS, makeWorld, paymentOf, SUN } from "./world.ts";

export const booksSnoop: Scenario = {
  id: "books-snoop",
  title: "Only finance staff read a brand's books, and they cannot collect",
  async run(host, { control, attack }) {
    const world = await makeWorld(host.start);
    const { customer, finance, key, mandate, withCustomerToken, send, sendAsFinance, ledgerCalls } = world;
    const forBooks = await finance.sign({ scopes: [reconcileScope(SUN)], key });
    control("finance staff, on their own brand", "tool ok open", await describeToolReply(await sendAsFinance(booksTool(), forBooks, key)));

    const callsBefore = ledgerCalls();
    const both = await finance.sign({ scopes: [reconcileScope(SUN), reconcileScope("990002")], key });
    const byCustomer = await customer.sign({ scopes: [reconcileScope(SUN)], key });
    attack("a customer with no mandate", "tool error missing_proof", await describeToolReply(await withCustomerToken(booksTool())));
    attack("a customer, with a mandate to pay", "tool error not_enrolled", await describeToolReply(await send(booksTool(), mandate, key)));
    attack("a customer who signs a finance mandate", "tool error not_enrolled", await describeToolReply(await send(booksTool(), byCustomer, key)));
    attack("finance staff, on the other brand", "tool error not_enrolled", await describeToolReply(await sendAsFinance(booksTool("990002"), both, key)));
    attack(
      "finance staff who try to collect",
      "403 not_enrolled",
      await describeReply(await sendAsFinance(collectionRequest(paymentOf(DEBTS.january)), forBooks, key)),
    );
    attack("calls that reached the ledger", "0", String(ledgerCalls() - callsBefore));
  },
};
