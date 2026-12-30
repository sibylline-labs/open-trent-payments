import { allocateScope, recordScope, reconcileScope } from "@open-trent-payments/gateway/scopes";
import { describeReply, describeToolReply } from "./replies.ts";
import type { Scenario } from "./scenario.ts";
import { withMandate } from "./signer.ts";
import { allocationRequest, allocationTool, collectionRequest, DEBTS, fileRequest, makeWorld, paymentOf, statementRequest, SUN } from "./world.ts";

export const falseCredit: Scenario = {
  id: "false-credit",
  title: "A debt is written off only by finance staff, and only with cash that arrived and pays nothing else",
  async run(host, { control, attack }) {
    const world = await makeWorld(host.start);
    const { customer, finance, bankFeed, key, mandate, gateway, send, sendAsFinance, sendAsBankFeed, withCustomerToken, asCustomer, ledgerCalls } = world;
    const { january, february, march, large } = DEBTS;
    const toRecord = await bankFeed.sign({ scopes: [recordScope(SUN)], key });
    const toAllocate = await finance.sign({ scopes: [allocateScope(SUN)], key });
    const writes = [
      ["a collection file", () => fileRequest()],
      ["a statement", () => statementRequest("cash-1")],
      ["an allocation", () => allocationRequest("cash-1", january)],
    ] as const;

    const callsBefore = ledgerCalls();
    const everything = { scopes: [recordScope(SUN), allocateScope(SUN), reconcileScope(SUN)], key };
    const byCustomer = await customer.sign(everything);
    for (const [name, request] of writes) {
      attack(`${name} from a customer with no mandate`, "403 missing_proof", await describeReply(await withCustomerToken(request())));
      attack(`${name} from a customer, with a mandate to pay`, "403 not_enrolled", await describeReply(await asCustomer(request())));
      attack(`${name} from a customer who signs a finance mandate`, "403 not_enrolled", await describeReply(await send(request(), byCustomer, key)));
    }
    attack(
      "an allocation with a finance mandate and no token",
      "401 invalid_token",
      await describeReply(await gateway(await withMandate(allocationRequest("cash-1", january), toAllocate, key))),
    );
    const byFeed = await bankFeed.sign(everything);
    attack(
      "the bank feed, setting cash it reported against a debt",
      "403 not_enrolled",
      await describeReply(await sendAsBankFeed(allocationRequest("cash-1", january), byFeed, key)),
    );
    attack("the same over MCP", "tool error not_enrolled", await describeToolReply(await sendAsBankFeed(allocationTool("cash-1", january), byFeed, key)));
    const byStaff = await finance.sign({ scopes: [...everything.scopes, allocateScope("990002")], key });
    attack("finance staff, inventing cash", "403 not_enrolled", await describeReply(await sendAsFinance(statementRequest("cash-1"), byStaff, key)));
    attack(
      "finance staff, on the other brand",
      "403 not_enrolled",
      await describeReply(await sendAsFinance(allocationRequest("cash-1", january, "990002"), byStaff, key)),
    );
    const toRead = await finance.sign({ scopes: [reconcileScope(SUN)], key });
    attack(
      "finance staff, with a mandate only to read",
      "403 not_covered",
      await describeReply(await sendAsFinance(allocationRequest("cash-1", january), toRead, key)),
    );
    attack("calls that reached the ledger", "0", String(ledgerCalls() - callsBefore));

    const allocate = async (request: Request) => sendAsFinance(request, toAllocate, key);
    control("the bank feed's collection file", "200 recorded", await describeReply(await sendAsBankFeed(fileRequest(), toRecord, key)));
    control("the bank feed's statement", "200 recorded", await describeReply(await sendAsBankFeed(statementRequest("cash-1", "cash-2"), toRecord, key)));
    attack("cash that never arrived", "404 not_found", await describeReply(await allocate(allocationRequest("cash-9", january))));
    attack("a large debt for a small payment", "409 conflict", await describeReply(await allocate(allocationRequest("cash-1", large))));
    control("finance staff, with a customer's bank transfer", "200 settled", await describeReply(await allocate(allocationRequest("cash-1", january))));
    control("the same over MCP, again", "tool ok settled", await describeToolReply(await allocate(allocationTool("cash-1", january))));
    attack("the same cash for a second debt", "409 conflict", await describeReply(await allocate(allocationRequest("cash-1", march))));
    attack("collecting a debt that a transfer has paid", "409 conflict", await describeReply(await asCustomer(collectionRequest(paymentOf(january)))));
    control("the customer's own payment of another", "200 in-progress", await describeReply(await send(collectionRequest(paymentOf(february)), mandate, key)));
    attack("cash for a debt a bank is paying", "409 conflict", await describeReply(await allocate(allocationRequest("cash-2", february))));
    await world.settle();
    attack("what the bank was asked to pay", String(february.amountPence), world.paid(SUN).join());
  },
};
