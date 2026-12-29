import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-trent-payments-bacs-ingest",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    env: {
      PAYMENT_EVENTS: bindings.queue({ name: "payment-events" }),
    },
    triggers: [
      triggers.scheduled({ schedule: "0 6 * * 1-5" }),
      triggers.queue({ name: "payment-events", deadLetterQueue: "payment-events-dlq" }),
    ],
  },
});
