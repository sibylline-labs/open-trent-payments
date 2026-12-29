import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-trent-payments-kraken-bridge",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
  },
});
