import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-trent-payments-gateway",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    env: {
      MODULUS_DATA: bindings.kv(),
      BACS_INGEST: bindings.worker({ worker: "open-trent-payments-bacs-ingest", exportName: "BacsIngestEntrypoint" }),
      KRAKEN: bindings.worker({ worker: "open-trent-payments-kraken-bridge", exportName: "KrakenEntrypoint" }),
      COLLECTIONS: bindings.worker({ worker: "open-trent-payments-collections", exportName: "CollectionsEntrypoint" }),
    },
  },
});
