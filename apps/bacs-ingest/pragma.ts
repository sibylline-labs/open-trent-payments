import { defineClient, defineDoor, defineKey, defineService } from "@sibylline-labs/pragma";
import { IngestWorker } from "@sibylline-labs/pragma/arch";
import { BacsReturnEvent } from "../../pragma.ts";

export default defineService("open-trent-payments-bacs-ingest", {
  archetype: IngestWorker,
  owns: { objects: [BacsReturnEvent] },
  keys: [defineKey({ name: "BACS_BUREAU_TOKEN", category: "vendor" })],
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
    reconcile: defineDoor({
      door: "srn:door:open-trent-payments-bacs-ingest/reconcile",
      exposure: "queue",
      accepts: ["srn:obj:bacs/return-event#reconciled"],
    }),
  },
  clients: {
    events: defineClient({
      to: "srn:res:cloudflare/queue/payment-events",
      via: "queue:push",
    }),
  },
});
