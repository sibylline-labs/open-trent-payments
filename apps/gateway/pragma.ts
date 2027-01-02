import { defineClient, defineDoor, defineKey, defineService } from "@sibylline-labs/pragma";
import { EdgeGateway } from "@sibylline-labs/pragma/arch";

// @pragma-allow arch-ingress-forbidden: no custom domain deployed yet; workersDev and previewUrls are false so nothing reaches it until a hostname is declared
export default defineService("open-trent-payments-gateway", {
  archetype: EdgeGateway,
  keys: [
    defineKey({ name: "SESSION_SIGNING_KEY", category: "signing" }),
    defineKey({ name: "MANDATE_SIGNERS", category: "auth" }),
  ],
  doors: {
    api: defineDoor({
      door: "srn:door:open-trent-payments-gateway/api",
      exposure: "public",
      accepts: ["srn:obj:kraken/schedule-query#raw", "srn:obj:payments/mandate#presented"],
    }),
    mcp: defineDoor({
      door: "srn:door:open-trent-payments-gateway/mcp",
      exposure: "public",
      accepts: ["srn:obj:kraken/schedule-query#raw", "srn:obj:payments/mandate#presented"],
    }),
  },
  clients: {
    bacsIngest: defineClient({
      to: "srn:door:open-trent-payments-bacs-ingest/status",
      via: "binding",
      entrypoint: "BacsIngestEntrypoint",
    }),
    kraken: defineClient({
      to: "srn:door:open-trent-payments-kraken-bridge/schedule",
      via: "binding",
      entrypoint: "KrakenEntrypoint",
    }),
    collections: defineClient({
      to: "srn:door:open-trent-payments-collections/collect",
      via: "binding",
      entrypoint: "CollectionsEntrypoint",
    }),
  },
});
