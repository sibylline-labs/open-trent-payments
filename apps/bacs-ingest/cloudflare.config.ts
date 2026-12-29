import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-trent-payments-bacs-ingest",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    env: {
      PAYMENT_EVENTS: bindings.queue({ name: "payment-events" }),
      COLLECTION_RETURNS: bindings.queue({ name: "collection-returns" }),
    },
    exports: {
      BacsReturnStore: exports.durableObject({ storage: "sqlite" }),
    },
    triggers: [triggers.scheduled({ schedule: "0 6 * * 1-5" })],
  },
});
