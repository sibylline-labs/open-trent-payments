import { defineDoor, defineDurableObject, defineService } from "@sibylline-labs/pragma";
import { DomainWorker, OrgTenant } from "@sibylline-labs/pragma/arch";
import { PaymentScheduleQuery } from "../../pragma.ts";

export default defineService("open-trent-payments-kraken-bridge", {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: {
    objects: [PaymentScheduleQuery],
    durableObjects: [
      defineDurableObject({ binding: "KrakenSyncStore", className: "KrakenSyncStore", jurisdiction: "us" }),
    ],
  },
  doors: {
    schedule: defineDoor({
      door: "srn:door:open-trent-payments-kraken-bridge/schedule",
      entrypoint: "KrakenEntrypoint",
      accepts: ["srn:obj:kraken/schedule-query#raw"],
      allowedCallers: ["open-trent-payments-gateway"],
    }),
    returns: defineDoor({
      door: "srn:door:open-trent-payments-kraken-bridge/returns",
      exposure: "queue",
      accepts: ["srn:obj:bacs/return-event#reconciled"],
    }),
  },
});
