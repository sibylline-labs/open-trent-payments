import { defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-trent-payments-kraken-bridge",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    exports: {
      KrakenSyncStore: exports.durableObject({ storage: "sqlite" }),
    },
    triggers: [
      triggers.queue({
        name: "payment-events",
        deadLetterQueue: "payment-events-dlq",
        maxBatchSize: 100,
        retryDelay: 30,
      }),
    ],
  },
});
