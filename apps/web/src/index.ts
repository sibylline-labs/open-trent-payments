import { Hera } from "@sibylline-labs/hera";
import { defineClient, defineDoor } from "@sibylline-labs/hera/v1/descriptors";

export const appDoor = defineDoor({
  door: "srn:door:open-trent-payments-web/app",
  accepts: ["srn:obj:kraken/schedule-query#raw"],
  open: { because: "public Direct Debit & Open Banking portal (en-GB Severn Trent / cy-GB Hafren Dyfrdwy)" },
});

export const gatewayClient = defineClient({
  to: "srn:door:open-trent-payments-gateway/api",
  in: ["srn:obj:kraken/schedule-query#raw"],
});

export default Hera.worker(
  {
    fetch() {
      return new Response("Open Trent Payments — Reference Portal (FTS 117829-2026)", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    },
  },
  { service: "open-trent-payments-web" },
);
