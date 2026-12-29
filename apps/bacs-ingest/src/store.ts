import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, type HeraMigration, HeraOutbox, type HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import {
  BacsReturnEvent,
  MAX_EVENTS_PER_CALL,
  type ReportTotals,
  RETURN_EVENT,
  SERVICE_USERS,
} from "./contract.ts";

const SERVICE = "open-trent-payments-bacs-ingest";

/** Outbox row types, one row per queue, so each queue is retried on its own. */
const PAYMENT_EVENT = "bacs.return";
const COLLECTION_RETURN = "bacs.return.collections";

const MIGRATIONS: ReadonlyArray<HeraMigration> = [
  {
    version: 1,
    name: "return_events",
    sql: `
      CREATE TABLE return_events (event_id TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE report_totals (
        report_type TEXT PRIMARY KEY,
        events INTEGER NOT NULL,
        latest_effective_on TEXT NOT NULL
      ) WITHOUT ROWID;
    `,
  },
];

export const paymentEventsClient = defineClient({
  to: "srn:res:cloudflare/queue/payment-events",
  via: "queue:push",
  in: ["srn:obj:bacs/return-event#reconciled"],
});

export const collectionReturnsClient = defineClient({
  to: "srn:res:cloudflare/queue/collection-returns",
  via: "queue:push",
  in: ["srn:obj:bacs/return-event#reconciled"],
});

export interface ReturnStoreEnv {
  readonly PAYMENT_EVENTS: Queue;
  readonly COLLECTION_RETURNS: Queue;
}

const returnSink = (binding: (env: ReturnStoreEnv) => Queue) =>
  HeraOutbox.queueSink({
    binding,
    encode: (record) => {
      const body = { obj: RETURN_EVENT, payload: record.payload };
      return Effect.succeed({ body, bytes: HeraOutbox.utf8Bytes(JSON.stringify(body)), contentType: "json" as const });
    },
  });

const DESTINATIONS = [
  { type: PAYMENT_EVENT, sink: returnSink((env) => env.PAYMENT_EVENTS) },
  { type: COLLECTION_RETURN, sink: returnSink((env) => env.COLLECTION_RETURNS) },
];

const RecordInput = Schema.Struct({
  events: Schema.Array(BacsReturnEvent).check(Schema.isMaxLength(MAX_EVENTS_PER_CALL)),
});

/**
 * One brand's record of the return events already published. An event id and its queue message commit
 * message for each queue commit together, so a report delivered twice, or a crash half way through one, still
 * publishes each event once to each queue.
 */
export class BacsReturnStore extends Hera.TenantDurableObject.configure<ReturnStoreEnv>({
  service: SERVICE,
  migrations: MIGRATIONS,
  outboxBatchSize: HeraOutbox.QUEUE_LIMITS.maxMessages,
  // A row backing off for one queue must not hold the rows behind it.
  outboxOrdering: "independent",
  deliverOutboxBatch: (records, context) =>
    Effect.forEach(
      DESTINATIONS,
      ({ type, sink }) => {
        const due = records.filter((record) => record.type === type);
        return (sink(due, context) as Effect.Effect<unknown, unknown>).pipe(
          Effect.as([]),
          Effect.catchCause((cause) =>
            Effect.succeed(due.map((record) => ({ id: record.id, reason: Cause.squash(cause) }))),
          ),
        );
      },
      { concurrency: "unbounded" },
    ).pipe(Effect.map((failed) => ({ failed: failed.flat() }))),
}) {
  readonly #record = Hera.rpcMethod({
    name: "record",
    service: SERVICE,
    input: RecordInput,
    handler: ({ events }) => this.#recordNew(events),
  });

  readonly #recordNew = Hera.fn("BacsReturnStore.record")(function* (
    this: BacsReturnStore,
    events: ReadonlyArray<BacsReturnEvent>,
  ) {
    if (events.some((event) => SERVICE_USERS[event.sun].orgId !== this.orgId)) {
      return yield* HeraError.forbidden("Return event belongs to another service user");
    }
    return yield* this.db.transactWithOutbox(function* (tx) {
      let added = 0;
      for (const event of events) {
        const inserted = yield* tx.query(
          "INSERT INTO return_events (event_id) VALUES (?) ON CONFLICT DO NOTHING RETURNING event_id",
          [event.eventId],
        );
        if (inserted.length === 0) continue;
        added += 1;
        yield* tx.enqueueOutbox({ id: event.eventId, type: PAYMENT_EVENT, payload: event });
        yield* tx.enqueueOutbox({ id: `${event.eventId}:collections`, type: COLLECTION_RETURN, payload: event });
        yield* tx.exec(
          `INSERT INTO report_totals (report_type, events, latest_effective_on) VALUES (?, 1, ?)
           ON CONFLICT (report_type) DO UPDATE SET events = events + 1,
             latest_effective_on = MAX(latest_effective_on, excluded.latest_effective_on)`,
          [event.reportType, event.effectiveOn],
        );
      }
      return added;
    });
  });

  readonly #totals = Hera.rpcMethod({
    name: "totals",
    service: SERVICE,
    handler: () =>
      this.isInitialized()
        ? this.db.query<ReportTotals>(
            `SELECT report_type AS reportType, events, latest_effective_on AS latestEffectiveOn
             FROM report_totals ORDER BY report_type`,
          )
        : Effect.succeed<ReadonlyArray<ReportTotals>>([]),
  });

  /** Answers how many of the events were new. */
  record(input: { readonly events: ReadonlyArray<BacsReturnEvent> }, meta?: HeraRpcInvokeMeta) {
    return this.#record(input, meta);
  }

  totals(_input?: undefined, meta?: HeraRpcInvokeMeta) {
    return this.#totals(undefined, meta);
  }
}
