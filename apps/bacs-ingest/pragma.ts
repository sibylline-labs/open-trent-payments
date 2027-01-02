import { defineClient, defineDoor, defineDurableObject, defineKey, defineService } from "@sibylline-labs/pragma";
import { IngestWorker, OrgTenant } from "@sibylline-labs/pragma/arch";
import { BacsReturnEvent } from "../../pragma.ts";

// @pragma-allow arch-ingress-forbidden: cron poll and service-binding status Worker with no HTTP webhook; workersDev and previewUrls are false
export default defineService("open-trent-payments-bacs-ingest", {
  archetype: IngestWorker,
  tenant: OrgTenant,
  owns: {
    objects: [BacsReturnEvent],
    durableObjects: [
      defineDurableObject({ binding: "BacsReturnStore", className: "BacsReturnStore", jurisdiction: "us" }),
    ],
  },
  keys: [
    defineKey({ name: "BACS_BUREAU_TOKEN", category: "vendor" }),
    defineKey({ name: "BACS_BUREAU_URL", category: "routing" }),
  ],
  vendors: ["bacs/service/bacstel-ip"],
  doors: {
    poll: defineDoor({
      door: "srn:door:open-trent-payments-bacs-ingest/poll",
      exposure: "cron",
      accepts: ["srn:obj:bacs/return-event#raw"],
    }),
    status: defineDoor({
      door: "srn:door:open-trent-payments-bacs-ingest/status",
      entrypoint: "BacsIngestEntrypoint",
      accepts: ["srn:obj:bacs/return-event#raw"],
      allowedCallers: ["open-trent-payments-gateway"],
    }),
  },
  clients: {
    events: defineClient({
      to: "srn:res:cloudflare/queue/payment-events",
      via: "queue:push",
    }),
    collectionReturns: defineClient({
      to: "srn:res:cloudflare/queue/collection-returns",
      via: "queue:push",
    }),
  },
});
