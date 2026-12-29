import { rpcBoundary } from "@sibylline-labs/hera/v1";
import type { ScheduleQuery } from "../../kraken-bridge/src/contract.ts";
import type { GatewayEnv } from "./env.ts";

/** Open to anyone: the Kraken bridge answers for invented accounts only until customers can sign in. */
export const readSchedule = (env: GatewayEnv, query: ScheduleQuery) =>
  rpcBoundary(
    { to: "srn:door:open-trent-payments-kraken-bridge/schedule", in: ["srn:obj:kraken/schedule-query#raw"] },
    () => env.KRAKEN,
    { service: "kraken" },
  ).schedule(query);
