import { Hera } from "@sibylline-labs/hera";
import { defineClient, defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import { makeSite, SERVICE, type WebEnv } from "./bff.ts";
import type { PageContext } from "./router.tsx";

declare module "@tanstack/react-start" {
  interface Register {
    server: { requestContext: PageContext };
  }
}

export const appDoor = defineDoor({
  door: "srn:door:open-trent-payments-web/app",
  accepts: ["srn:obj:kraken/schedule-query#raw"],
  open: { because: "public Direct Debit & Open Banking portal (en-GB Severn Trent / cy-GB Hafren Dyfrdwy)" },
});

export const gatewayClient = defineClient({
  to: "srn:door:open-trent-payments-gateway/api",
  in: ["srn:obj:kraken/schedule-query#raw"],
});

const startFetch = createStartHandler(defaultStreamHandler);

const site = makeSite({
  renderPage: (request, nonce) => startFetch(request, { context: { nonce } }),
  enforceCsp: import.meta.env.PROD,
});

export default Hera.worker<WebEnv, typeof site>(site, { service: SERVICE });
