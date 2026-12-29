import { defineEstate, defineObject } from "@sibylline-labs/pragma";
import { ArchPropertyPack } from "@sibylline-labs/pragma/arch";
import { FinancePropertyPack } from "@sibylline-labs/pragma/finance";

export const PaymentScheduleQuery = defineObject({
  id: "srn:obj:kraken/schedule-query",
  domain: "kraken",
  states: { raw: "entry", synced: "minted" },
});

export const CollectionInstruction = defineObject({
  id: "srn:obj:payments/collection",
  domain: "payments",
  states: { scheduled: "entry", settled: "minted" },
});

export const PaymentMandate = defineObject({
  id: "srn:obj:payments/mandate",
  domain: "payments",
  states: { presented: "entry", verified: "minted" },
});

export const BacsReturnEvent = defineObject({
  id: "srn:obj:bacs/return-event",
  domain: "bacs",
  states: { raw: "entry", reconciled: "minted" },
});

export default defineEstate({
  name: "open-trent-payments",
  packs: [ArchPropertyPack, FinancePropertyPack],
});
