import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, type HeraRpcResult, type OrgId } from "@sibylline-labs/hera";
import { sha256Hex } from "@sibylline-labs/hera/core";
import { createHeraLogger } from "@sibylline-labs/hera/logger";
import { verifier } from "@sibylline-labs/hera/v1";
import type { BacsBureauPort } from "./bureau.ts";
import {
  type BacsReturnEvent,
  decodeReturnEvent,
  MAX_EVENTS_PER_CALL,
  type ReturnSource,
  SERVICE_USER_LIST,
} from "./contract.ts";
import { type RawBacsReport, readReport } from "./reports.ts";

/** @pragma:obj srn:obj:bacs/return-event#raw (entry) */
export type RawBacsReturn = unknown;

/** @pragma:obj srn:obj:bacs/return-event#reconciled (minted: open-trent-payments-bacs-ingest) */
export type ReconciledBacsReturn = BacsReturnEvent;

export class ReportRefusedError extends HeraError.define("ReportRefusedError", {
  code: "bad_request",
  publicMessage: "Bacs report refused",
  fields: { reason: Schema.String },
}) {}

/** Mints one return event: a known service user, a reason code of its report, a real date and whole pence. */
export const reconcileReturn = verifier(
  {
    name: "Bacs.reconcileReturn",
    from: ["srn:obj:bacs/return-event#raw"],
    to: "srn:obj:bacs/return-event#reconciled",
    anchor: { srn: "srn:secret:open-trent-payments-bacs-ingest/BACS_BUREAU_TOKEN" },
  },
  (candidate: RawBacsReturn) => decodeReturnEvent(candidate),
);

const eventIdOf = (identity: ReadonlyArray<unknown>) => Effect.promise(() => sha256Hex(JSON.stringify(identity)));

/** Turns a report into verified events, or refuses all of it. */
export const verifyReport = Hera.fn("Bacs.verifyReport")(function* (report: RawBacsReport, source: ReturnSource) {
  const read = readReport(report);
  if (!read.ok) return yield* new ReportRefusedError({ reason: read.reason });

  const seen = new Map<string, number>();
  const events: Array<ReconciledBacsReturn> = [];
  for (const { identity, fields } of read.advices) {
    const key = JSON.stringify([source, report.reportType, fields["sun"], ...identity]);
    // Two equal debits in one report are two returns, so the second gets its own id.
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    const event = yield* reconcileReturn({
      type: "bacs.return",
      version: 1,
      eventId: yield* eventIdOf([key, occurrence]),
      source,
      reportType: report.reportType,
      ...fields,
    }).pipe(Effect.mapError(() => new ReportRefusedError({ reason: "invalid_advice" })));
    events.push(event);
  }
  return events;
});

const LOG_EVENTS = ["bacs.report_failed", "bacs.reports_ingested"] as const;
export const makeLogger = (sink?: Parameters<typeof createHeraLogger>[0]["sink"]) =>
  createHeraLogger({ service: "open-trent-payments-bacs-ingest", events: LOG_EVENTS, sink });
type IngestLogger = ReturnType<typeof makeLogger>;

/** What ingest needs of a brand's store. */
export interface ReturnRecorder {
  record(input: { readonly events: ReadonlyArray<BacsReturnEvent> }): Promise<HeraRpcResult<number>>;
}

const recordEvents = Hera.fn("Bacs.recordEvents")(function* (
  events: ReadonlyArray<BacsReturnEvent>,
  storeFor: (orgId: OrgId) => ReturnRecorder,
) {
  let added = 0;
  for (const { sun, orgId } of SERVICE_USER_LIST) {
    const group = events.filter((event) => event.sun === sun);
    const store = Hera.rpcClient(() => storeFor(orgId), { service: "bacs-returns" });
    for (let start = 0; start < group.length; start += MAX_EVENTS_PER_CALL) {
      added += yield* store.record({ events: group.slice(start, start + MAX_EVENTS_PER_CALL) });
    }
  }
  return added;
});

/** Records every report the bureau lists. One report's failure is logged and leaves the others alone. */
export const ingestReports = Hera.fn("Bacs.ingestReports")(function* (
  bureau: BacsBureauPort,
  storeFor: (orgId: OrgId) => ReturnRecorder,
  log: IngestLogger,
) {
  const result = { added: 0, repeated: 0, failed: 0 };
  for (const report of yield* bureau.listReports()) {
    const outcome = yield* verifyReport(report, bureau.source).pipe(
      Effect.flatMap((events) =>
        Effect.map(recordEvents(events, storeFor), (added) => ({ added, repeated: events.length - added, failed: 0 })),
      ),
      Effect.catch((error) =>
        log
          .error("bacs.report_failed", {
            fileName: report.fileName,
            reportType: report.reportType,
            code: error.code,
            reason: error instanceof ReportRefusedError ? error.reason : undefined,
          })
          .pipe(Effect.as({ added: 0, repeated: 0, failed: 1 })),
      ),
    );
    result.added += outcome.added;
    result.repeated += outcome.repeated;
    result.failed += outcome.failed;
  }
  return result;
});
