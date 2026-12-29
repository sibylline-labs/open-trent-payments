import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-trent-payments-web",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    env: {
      GATEWAY: bindings.worker({ worker: "open-trent-payments-gateway" }),
    },
  },
});
