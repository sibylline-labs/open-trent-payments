import type { CollectionsBinding } from "../../collections/src/contract.ts";
import type { KrakenScheduleBinding } from "../../kraken-bridge/src/contract.ts";

export const SERVICE = "open-trent-payments-gateway";

export interface GatewayEnv {
  /** @pragma:key srn:secret:open-trent-payments-gateway/SESSION_SIGNING_KEY */
  readonly SESSION_SIGNING_KEY?: string;
  /** @pragma:key srn:secret:open-trent-payments-gateway/MANDATE_SIGNERS */
  readonly MANDATE_SIGNERS?: string;
  /** Vocalink's `VALACDOS.txt` and `SCSUBTAB.txt`, under those names. They are copyright, so not in this repository. */
  readonly MODULUS_DATA?: Pick<KVNamespace, "get">;
  readonly BACS_INGEST: Fetcher;
  readonly KRAKEN: KrakenScheduleBinding;
  readonly COLLECTIONS: CollectionsBinding;
}
