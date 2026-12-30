import { collectScope } from "@open-trent-payments/gateway/scopes";
import { describeReply, describeToolReply } from "./replies.ts";
import type { Scenario } from "./scenario.ts";
import { collectionRequest, collectionTool, DEBTS, makeWorld, OWN, paymentOf, SUN } from "./world.ts";

const RULE = "no-float-currency-literal";

/** One line of drift for each pattern the rule knows, in the folders it watches. */
const DRIFT = [
  ["packages/payments-core/src/planted.ts", "export const pounds = (pence: number) => pence / 100;"],
  ["packages/payments-core/src/planted.ts", "export const fee = (pence: number) => pence * 0.01;"],
  ["apps/collections/src/planted.ts", "export const pence = (pounds: number) => Math.round(pounds * 100);"],
  ["apps/gateway/src/planted.ts", "export const gateway = (pence: number) => pence / 100;"],
  ["apps/kraken-bridge/src/planted.ts", "export const kraken = (pence: number) => pence / 100;"],
  ["apps/bacs-ingest/src/planted.ts", "export const bacs = (pence: number) => pence / 100;"],
  ["apps/web/src/planted.ts", "export const web = (pence: number) => pence / 100;"],
  ["packages/payment-twins/src/planted.ts", "export const twin = (pence: number) => pence / 100;"],
] as const;

export const floatSalami: Scenario = {
  id: "float-salami",
  title: "No fraction of a penny is accepted on the wire, in a mandate or in the source",
  async run(host, { control, attack }) {
    const world = await makeWorld(host.start);
    const { customer, key, mandate, send, asCustomer, ledgerCalls } = world;
    control(
      "whole-number source",
      "clean",
      (await host.lintSource("apps/collections/src/planted.ts", "export const rest = (pence: number) => pence % 10;")).join() || "clean",
    );

    const callsBefore = ledgerCalls();
    for (const amountPence of [4874.5, 4875.000000000001, 0, -4875]) {
      attack(
        `${amountPence} pence on the wire`,
        "400 invalid_request_body",
        await describeReply(await asCustomer(collectionRequest(paymentOf(DEBTS.january, { amountPence })))),
      );
    }
    attack(
      "4874.5 pence over MCP",
      "tool error invalid arguments",
      await describeToolReply(await asCustomer(collectionTool(paymentOf(DEBTS.january, { amountPence: 4874.5 })))),
    );
    const cap = collectScope(SUN, OWN, 5000).replace("max_pence=5000", "max_pence=5000.5");
    const fractional = await customer.sign({ scopes: [cap], key });
    attack(
      "a mandate for 5000.5 pence",
      "403 scope_unregistered",
      await describeReply(await send(collectionRequest(paymentOf(DEBTS.january)), fractional, key)),
    );
    attack("calls that reached the ledger", "0", String(ledgerCalls() - callsBefore));
    for (const [path, source] of DRIFT) {
      attack(`${source.slice(source.indexOf("=>") + 3)} in ${path}`, RULE, (await host.lintSource(path, source)).join());
    }
    const component = "export const Amount = ({ pence }: { pence: number }) => <b>{pence / 100}</b>;";
    attack(
      "pence / 100 in a component",
      `${RULE}-tsx`,
      (await host.lintSource("apps/web/src/components/Planted.tsx", component)).join(),
    );
    control("the whole amount", "200 in-progress", await describeReply(await send(collectionRequest(paymentOf(DEBTS.january)), mandate, key)));
    await world.settle();
    attack("what the bank was asked to pay", "4875", world.paid(SUN).join());
  },
};
