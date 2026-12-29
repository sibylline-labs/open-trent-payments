import { defineClient, defineDoor, defineService } from "@sibylline-labs/pragma";
import { Bff } from "@sibylline-labs/pragma/arch";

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
