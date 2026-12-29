import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Hera, HeraConfig, HeraError, HeraHttp } from "@sibylline-labs/hera";
import { type HeraHttpError, RateLimitedError } from "@sibylline-labs/hera/http";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import { ReportType, type ReturnSource } from "./contract.ts";
import { FIXTURE_REPORTS } from "./fixture.ts";
import type { RawBacsReport } from "./reports.ts";

export interface BureauEnv {
  /** @pragma:key srn:secret:open-trent-payments-bacs-ingest/BACS_BUREAU_TOKEN */
  readonly BACS_BUREAU_TOKEN?: string;
  /** @pragma:key srn:config:open-trent-payments-bacs-ingest/BACS_BUREAU_URL */
  readonly BACS_BUREAU_URL?: string;
}

/** Where return reports come from. A report may be listed again on a later call. */
export interface BacsBureauPort {
  readonly source: ReturnSource;
  readonly listReports: () => Effect.Effect<ReadonlyArray<RawBacsReport>, HeraError>;
}

export const bacsBureauClient = defineClient({
  to: "srn:res:bacs/service/bacstel-ip",
  via: "https",
});

/** This project's own report drop. A bureau with another interface gets its own `BacsBureauPort`. */
const ReportDrop = Schema.Struct({
  reports: Schema.Array(
    Schema.Struct({
      fileName: Schema.String.check(Schema.isPattern(/^[\w.-]{1,120}$/)),
      reportType: ReportType,
      xml: Schema.String,
    }),
  ),
});

const TIMEOUT_MS = 30_000;
/** About 25,000 returned debits, which parses well inside a Worker's memory. */
const MAX_DROP_BYTES = 8 * 1024 * 1024;

/** Drops the bureau's error on purpose: its body can echo the request, token included. */
function toBureauError(error: HeraHttpError | RateLimitedError): HeraError {
  const limited = RateLimitedError.is(error);
  return HeraError.serviceUnavailable("Bacs bureau is unavailable", {
    fields: {
      reason: limited ? "RateLimited" : error.reason,
      ...(limited || error.status === undefined ? {} : { upstreamStatus: error.status }),
    },
  });
}

const fetchReports = Hera.fn("Bacs.fetchReports")(function* (
  url: string,
  token: Redacted.Redacted<string>,
  fetchImpl?: typeof fetch,
) {
  const reply = yield* HeraHttp.get(url, {
    headers: { authorization: Redacted.make(`Bearer ${Redacted.value(token)}`), accept: "application/json" },
    schema: ReportDrop,
    timeoutMs: TIMEOUT_MS,
    maxBytes: MAX_DROP_BYTES,
    redirect: "refuse",
    fetch: fetchImpl,
  }).pipe(Effect.mapError(toBureauError));
  return reply.data.reports;
});

const isSet = (value: string | undefined) => value !== undefined && value.trim() !== "";

export function bureauState(env: BureauEnv): ReturnSource | "misconfigured" {
  const token = isSet(env.BACS_BUREAU_TOKEN);
  const url = env.BACS_BUREAU_URL;
  if (!token && !isSet(url)) return "fixture";
  return token && url?.startsWith("https://") ? "live" : "misconfigured";
}

const readToken = Hera.fn("Bacs.readToken")(function* () {
  return yield* HeraConfig.secret("BACS_BUREAU_TOKEN", Schema.NonEmptyString);
});

/** The fixture stands in only when nothing is configured. A half-configured bureau is an error. */
export const openBureau = Hera.fn("Bacs.openBureau")(function* (env: BureauEnv, fetchImpl?: typeof fetch) {
  const state = bureauState(env);
  if (state === "fixture") {
    return { source: state, listReports: () => Effect.succeed(FIXTURE_REPORTS) } satisfies BacsBureauPort;
  }
  const url = env.BACS_BUREAU_URL;
  if (state === "misconfigured" || url === undefined) {
    return yield* HeraError.serviceUnavailable("Set both BACS_BUREAU_TOKEN and an https BACS_BUREAU_URL, or neither");
  }
  const token = yield* readToken().pipe(
    Effect.mapError(HeraError.fromConfigError),
    Effect.provide(HeraConfig.layer({ BACS_BUREAU_TOKEN: env.BACS_BUREAU_TOKEN })),
  );
  return { source: state, listReports: () => fetchReports(url, token, fetchImpl) } satisfies BacsBureauPort;
});
