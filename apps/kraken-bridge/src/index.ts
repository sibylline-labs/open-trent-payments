import { Hera } from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";

export const scheduleDoor = defineDoor({
  door: "srn:door:open-trent-payments-kraken-bridge/schedule",
  accepts: ["srn:obj:kraken/schedule-query#raw"],
  open: { because: "read-only synthetic utility instalment schedule and Direct Debit Guarantee preview reachable only via gateway binding" },
});

export default Hera.worker(
  {
    fetch() {
      return Response.json({ ok: true, service: "open-trent-payments-kraken-bridge", brands: ["severn-trent", "hafren-dyfrdwy"] });
    },
  },
  { service: "open-trent-payments-kraken-bridge" },
);
