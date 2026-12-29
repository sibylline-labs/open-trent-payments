import { formatGbp } from "@open-trent-payments/payments-core";
import { type BacsReturnEvent, type ReturnSource, SERVICE_USERS } from "../../bacs-ingest/src/contract.ts";
import type { Instalment, PaymentSchedule } from "./contract.ts";
import { guaranteeNotices } from "./notices.ts";
import type { InstalmentPlan } from "./port.ts";
import { assessReturns } from "./rules.ts";

const SERVICE_USER_NAMES = { "severn-trent": "Severn Trent Water", "hafren-dyfrdwy": "Hafren Dyfrdwy" } as const;

/** Lays the returns Bacs reported over the plan Kraken holds. */
export function buildSchedule(
  source: ReturnSource,
  plan: InstalmentPlan,
  returns: ReadonlyArray<BacsReturnEvent>,
): PaymentSchedule {
  const { instruction, unpaid } = assessReturns(returns);
  const { brand } = SERVICE_USERS[plan.sun];
  const serviceUserName = SERVICE_USER_NAMES[brand];

  const instalments = plan.instalments.map(({ dueOn, amountPence, collected }): Instalment => {
    const failed = unpaid.find((item) => item.collectedOn === dueOn && item.amountPence === amountPence);
    const refunded = returns.some(
      (event) => event.reportType === "DDICA" && event.collectedOn === dueOn && event.amountPence === amountPence,
    );
    return {
      dueOn,
      amountPence,
      display: formatGbp(amountPence),
      status: refunded ? "refunded" : failed ? "unpaid" : collected ? "collected" : "scheduled",
      representation: failed?.representation ?? null,
    };
  });
  return {
    source,
    accountId: plan.accountId,
    brand,
    serviceUserName,
    serviceUserNumber: plan.sun,
    instruction: { reference: plan.reference, ...instruction },
    instalments,
    notices: guaranteeNotices(serviceUserName),
  };
}
