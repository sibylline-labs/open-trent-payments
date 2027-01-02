import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-trent-payments-web",
    compatibilityDate: "2026-07-01",
    // TanStack Start's server renderer reads `node:stream` and `node:async_hooks`.
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    env: {
      GATEWAY: bindings.worker({ worker: "open-trent-payments-gateway" }),
    },
  },
});
