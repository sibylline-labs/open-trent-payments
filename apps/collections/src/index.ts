import { Hera } from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";

export const collectDoor = defineDoor({
  door: "srn:door:open-trent-payments-collections/collect",
  accepts: ["srn:obj:payments/mandate#verified"],
});

export default Hera.worker(
  {
    fetch() {
      return Response.json({ ok: true, service: "open-trent-payments-collections", mode: "test-bureau" });
    },
  },
  { service: "open-trent-payments-collections" },
);
