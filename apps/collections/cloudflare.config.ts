import { defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-trent-payments-collections",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    exports: {
      PaymentLedger: exports.durableObject({ storage: "sqlite" }),
    },
    triggers: [
      triggers.queue({
        name: "collection-returns",
        deadLetterQueue: "collection-returns-dlq",
        maxBatchSize: 100,
        retryDelay: 30,
      }),
    ],
  },
});
