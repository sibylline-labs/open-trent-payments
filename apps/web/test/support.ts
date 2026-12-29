/** The Kraken bridge, the real gateway in front of it, and this site in front of that. */
import { storesFor } from "../../bacs-ingest/test/support.ts";
import type { WebEnv } from "../src/bff.ts";

// Loaded after the harness above has registered its `cloudflare:workers` stub.
const { KrakenEntrypoint, KrakenSyncStore } = await import("../../kraken-bridge/src/index.ts");
const { default: gateway } = await import("../../gateway/src/index.ts");
export const { makeSite } = await import("../src/bff.ts");

const ctx = { exports: { KrakenSyncStore: storesFor(KrakenSyncStore).namespace }, waitUntil() {} };
const gatewayEnv = { KRAKEN: new KrakenEntrypoint(ctx as never, {} as never) };
type Fetch = (...args: ReadonlyArray<unknown>) => Promise<Response>;

export const live: WebEnv = { GATEWAY: { fetch: (request) => (gateway.fetch as Fetch)(request, gatewayEnv, ctx) } };

/** The files `src/domain/estate-files.ts` embeds when Vite builds the site, read from disk. */
export async function estateFiles(): Promise<Record<string, string>> {
  const root = Bun.fileURLToPath(new URL("../../../", import.meta.url));
  const files: Record<string, string> = {};
  for (const pattern of ["pragma.ts", "apps/*/pragma.ts"]) {
    for (const path of new Bun.Glob(pattern).scanSync({ cwd: root })) files[path] = await Bun.file(root + path).text();
  }
  return files;
}
