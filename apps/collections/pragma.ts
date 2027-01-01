import { defineClient, defineDoor, defineDurableObject, defineService } from "@sibylline-labs/pragma";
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
  vendors: ["openbanking/service/pisp"],
  doors: {
    collect: defineDoor({
      door: "srn:door:open-trent-payments-collections/collect",
      entrypoint: "CollectionsEntrypoint",
      methods: [
        "recovery",
        "openVrpConsent",
        "withdrawVrpConsent",
        "collectByVrp",
        "recordCollectionFile",
        "recordStatement",
        "allocateSuspense",
        "reconciliation",
      ],
      accepts: ["srn:obj:payments/collection#scheduled", "srn:obj:payments/mandate#verified"],
      allowedCallers: ["open-trent-payments-gateway"],
      money: true,
      mandateScope: { family: "utility:dd_collect", predicates: ["max_pence", "reference", "service_user_number"] },
    }),
    returns: defineDoor({
      door: "srn:door:open-trent-payments-collections/returns",
      exposure: "queue",
      accepts: ["srn:obj:bacs/return-event#reconciled"],
    }),
  },
  clients: {
    openBanking: defineClient({
      to: "srn:res:openbanking/service/pisp",
      via: "https",
      paymentRail: true,
      maxRetries: 0,
      amountFrom: "srn:obj:payments/collection#reserved",
    }),
  },
});
