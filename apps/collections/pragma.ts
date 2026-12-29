import { defineDoor, defineDurableObject, defineService } from "@sibylline-labs/pragma";
import { OrgTenant } from "@sibylline-labs/pragma/arch";
import { FinancialWorker } from "@sibylline-labs/pragma/finance";
import { CollectionInstruction } from "../../pragma.ts";

export default defineService("open-trent-payments-collections", {
  archetype: FinancialWorker,
  tenant: OrgTenant,
  owns: {
    objects: [CollectionInstruction],
    durableObjects: [
      defineDurableObject({ binding: "PaymentLedger", className: "PaymentLedger", jurisdiction: "us" }),
    ],
  },
  doors: {
    collect: defineDoor({
      door: "srn:door:open-trent-payments-collections/collect",
      entrypoint: "CollectionsEntrypoint",
      accepts: ["srn:obj:payments/collection#scheduled", "srn:obj:payments/mandate#verified"],
      allowedCallers: ["open-trent-payments-gateway"],
      money: true,
      mandateScope: { family: "utility:dd:collect", predicates: ["max_pence", "service_user_number"] },
    }),
  },
});
