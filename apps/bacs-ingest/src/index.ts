import { Hera } from "@sibylline-labs/hera";
import { defineClient, defineDoor, defineTransition } from "@sibylline-labs/hera/v1/descriptors";

export interface BacsIngestEnv {
  /** @pragma:key srn:secret:open-trent-payments-bacs-ingest/BACS_BUREAU_TOKEN */
  readonly BACS_BUREAU_TOKEN: string;
}

/** @pragma:obj srn:obj:bacs/return-event#raw (entry) */
export type RawBacsReturn = unknown;

/** @pragma:obj srn:obj:bacs/return-event#reconciled (minted: open-trent-payments-bacs-ingest) */
export interface ReconciledBacsReturn {
  readonly reportType: "AUDDIS" | "ADDACS" | "ARUDD" | "DDICA";
  readonly reference: string;
}

export const statusDoor = defineDoor({
  door: "srn:door:open-trent-payments-bacs-ingest/status",
  accepts: ["srn:obj:bacs/return-event#raw"],
  open: { because: "read-only Bacs ingest health & synthetic return status reachable only over gateway binding" },
});

export const pollDoor = defineDoor({
  door: "srn:door:open-trent-payments-bacs-ingest/poll",
  exposure: "cron",
  accepts: ["srn:obj:bacs/return-event#raw"],
});

export const bacsBureauClient = defineClient({
  to: "srn:res:bacs/service/bacstel-ip",
  via: "https",
});

export const reconcileReturn = defineTransition({
  name: "reconcile-bacs-return",
  from: ["srn:obj:bacs/return-event#raw"],
  to: "srn:obj:bacs/return-event#reconciled",
  anchor: { srn: "srn:secret:open-trent-payments-bacs-ingest/BACS_BUREAU_TOKEN" },
});

export const paymentEventsClient = defineClient({
  to: "srn:res:cloudflare/queue/payment-events",
  via: "queue:push",
  in: ["srn:obj:bacs/return-event#reconciled"],
});

export default Hera.worker<BacsIngestEnv, { fetch(req: Request, env: BacsIngestEnv): Response }>(
  {
    fetch(_req, env) {
      return Response.json({
        ok: true,
        service: "open-trent-payments-bacs-ingest",
        liveBureauConfigured: Boolean(env.BACS_BUREAU_TOKEN),
      });
    },
  },
  { service: "open-trent-payments-bacs-ingest" },
);
