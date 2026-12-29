import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, type HeraMigration, type HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { sha256Hex } from "@sibylline-labs/hera/core";
import {
  BacsReturnEvent,
  InstructionReference,
  MAX_EVENTS_PER_CALL,
  SERVICE_USERS,
} from "../../bacs-ingest/src/contract.ts";
import { type InstructionUpdate, kraken } from "./port.ts";
import { assessReturns } from "./rules.ts";

const SERVICE = "open-trent-payments-kraken-bridge";

const MIGRATIONS: ReadonlyArray<HeraMigration> = [
  {
    version: 1,
    name: "returns",
    sql: `
      CREATE TABLE returns (event_id TEXT PRIMARY KEY, reference TEXT NOT NULL, event TEXT NOT NULL) WITHOUT ROWID;
      CREATE INDEX returns_by_reference ON returns (reference);
    `,
  },
];

const ApplyInput = Schema.Struct({
  events: Schema.Array(BacsReturnEvent).check(Schema.isMaxLength(MAX_EVENTS_PER_CALL)),
});

const SELECT_RETURNS = "SELECT event FROM returns WHERE reference = ?";
const readRow = (row: { readonly event: string }) => JSON.parse(row.event) as BacsReturnEvent;

/**
 * One brand's Bacs returns, kept as they were received. Instruction state is worked out from the whole
 * set each time, so repeats and late arrivals cannot leave it wrong. Every change is staged for Kraken
 * in the same transaction.
 */
export class KrakenSyncStore extends Hera.TenantDurableObject.configure({
  service: SERVICE,
  migrations: MIGRATIONS,
  deliverStateOutboxBatch: (records) =>
    Hera.fn("KrakenSyncStore.syncInstructions")(function* () {
      const failed: Array<{ channel: string; key: string; reason: string }> = [];
      for (const { channel, key, version, payload } of records) {
        yield* kraken
          .syncInstruction(payload as InstructionUpdate, version)
          .pipe(Effect.catch(({ code }) => Effect.sync(() => void failed.push({ channel, key, reason: code }))));
      }
      return { failed };
    })(),
}) {
  readonly #applyNew = Hera.fn("KrakenSyncStore.apply")(function* (
    this: KrakenSyncStore,
    events: ReadonlyArray<BacsReturnEvent>,
  ) {
    if (events.some((event) => SERVICE_USERS[event.sun].orgId !== this.orgId)) {
      return yield* HeraError.forbidden("Return event belongs to another service user");
    }
    // Invented returns must never touch real accounts, nor real returns be settled against invented ones.
    if (events.some((event) => event.source !== kraken.source)) {
      return yield* HeraError.conflict("Return event and Kraken connection are not from the same source");
    }
    const keys = new Map<string, string>();
    for (const { reference } of events) {
      if (!keys.has(reference)) keys.set(reference, yield* Effect.promise(() => sha256Hex(reference)));
    }
    return yield* this.db.transactWithOutbox(function* (tx) {
      const changed = new Map<string, BacsReturnEvent>();
      let added = 0;
      for (const event of events) {
        const inserted = yield* tx.query(
          "INSERT INTO returns (event_id, reference, event) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING event_id",
          [event.eventId, event.reference, JSON.stringify(event)],
        );
        added += inserted.length;
        if (inserted.length > 0) changed.set(event.reference, event);
      }
      for (const [reference, { sun }] of changed) {
        const rows = yield* tx.query<{ event: string }>(SELECT_RETURNS, [reference]);
        const payload: InstructionUpdate = { sun, reference, ...assessReturns(rows.map(readRow)) };
        // The key can reach a log line, so it is the reference's hash.
        yield* tx.stageState({ channel: "instructions", key: keys.get(reference) ?? "", payload });
      }
      return added;
    });
  });

  readonly #apply = Hera.rpcMethod({
    name: "apply",
    service: SERVICE,
    input: ApplyInput,
    handler: ({ events }) => this.#applyNew(events),
  });

  readonly #returnsFor = Hera.rpcMethod({
    name: "returnsFor",
    service: SERVICE,
    input: Schema.Struct({ reference: InstructionReference }),
    handler: ({ reference }) =>
      this.isInitialized()
        ? Effect.map(this.db.query<{ event: string }>(SELECT_RETURNS, [reference]), (rows) => rows.map(readRow))
        : Effect.succeed<ReadonlyArray<BacsReturnEvent>>([]),
  });

  /** Answers how many of the events were new. */
  apply(input: { readonly events: ReadonlyArray<BacsReturnEvent> }, meta?: HeraRpcInvokeMeta) {
    return this.#apply(input, meta);
  }

  returnsFor(input: { readonly reference: string }, meta?: HeraRpcInvokeMeta) {
    return this.#returnsFor(input, meta);
  }
}
