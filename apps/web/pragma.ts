import { defineClient, defineDoor, defineService } from "@sibylline-labs/pragma";
import { Bff } from "@sibylline-labs/pragma/arch";

// @pragma-allow arch-ingress-forbidden: no custom domain deployed yet; workersDev and previewUrls are false so nothing reaches it until a hostname is declared
export default defineService("open-trent-payments-web", {
  archetype: Bff,
  doors: {
    app: defineDoor({
      door: "srn:door:open-trent-payments-web/app",
      exposure: "public",
      accepts: ["srn:obj:kraken/schedule-query#raw"],
    }),
  },
  clients: {
    gateway: defineClient({
      to: "srn:door:open-trent-payments-gateway/api",
      via: "binding",
    }),
  },
});
