import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as Events from "../../persistence/OrchestrationEventStore.ts";
import { layerMemory } from "../../persistence/Sqlite.ts";
import * as EventStore from "../EventStore.ts";
import * as EventSink from "../EventSink.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as Importer from "../legacy/LegacyV1ThreadImporter.ts";
import { writeLegacySourceEvents } from "../legacy/LegacySourceReconciliation.ts";
import { hasActivityPage, packActivityPage } from "./PackedActivities.ts";
import { maintainHistory } from "./HistoryMaintenance.ts";
import { unpackHistory } from "./UnpackHistory.ts";

const stores = Layer.mergeAll(EventStore.layer, Events.layer, ProjectionStore.layer).pipe(
  Layer.provideMerge(layerMemory),
);
const testLayer = Importer.layer.pipe(
  Layer.provideMerge(EventSink.layer.pipe(Layer.provideMerge(stores))),
);
const threadId = ThreadId.make("history");
const id = "migration:v1:history:activity:call";
const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const importer = yield* Importer.LegacyV1ThreadImporter;
  const now = "2026-01-01T00:00:00.000Z";
  assert.isFalse(yield* hasActivityPage(sql));
  yield* sql`INSERT INTO projection_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES ('project','Test','/tmp/test','[]',${now},${now})`;
  yield* sql`INSERT INTO projection_threads (thread_id,project_id,title,model_selection_json,runtime_mode,interaction_mode,created_at,updated_at)
    VALUES (${threadId},'project','Test','{"instanceId":"codex","model":"gpt-5.4"}','full-access','default',${now},${now})`;
  yield* sql`INSERT INTO projection_thread_activities (activity_id,thread_id,tone,kind,summary,payload_json,sequence,created_at)
    VALUES ('call',${threadId},'tool','tool.completed','Read',${JSON.stringify({ toolCallId: "x", toolName: "read", input: "\n☃".repeat(3000) })},7,${now})`;
  yield* importer.reconcileShells;
  yield* importer.ensureTranscript(threadId);
  const [row] = yield* sql<{
    sequence: number;
    payload_json: string;
  }>`SELECT sequence,payload_json FROM orchestration_events WHERE event_id=${id}`;
  assert.ok(row);
  yield* sql`INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json,application_event_version)
    SELECT 'later','thread',stream_id,9999,event_type,occurred_at,actor_kind,payload_json,metadata_json,2 FROM orchestration_events WHERE event_id=${id}`;
  assert.isFalse(yield* hasActivityPage(sql));
  yield* sql`INSERT OR REPLACE INTO orchestration_v2_projection_metadata VALUES ('event-log-pruned-through',1,${row.sequence},${now})`;
  assert.isTrue(yield* hasActivityPage(sql));
  return {
    sql,
    raw: row.payload_json,
    range: {
      threadId,
      afterSequence: row.sequence - 1,
      throughSequence: row.sequence,
      maxEvents: 1,
    },
  };
});

it.effect(
  "round trips a real folded import, keeps both replay budgets and retries reconciliation",
  () =>
    Effect.gen(function* () {
      const { sql, raw, range } = yield* seed;
      const store = yield* Events.OrchestrationEventStore;
      const sink = yield* EventSink.EventSinkV2;
      const read = store.readAgentEvents(range).pipe(Stream.runCollect);
      const projection = yield* ProjectionStore.ProjectionStoreV2;
      const candidates = yield* projection.getContextHistoryCandidates(threadId);
      assert.deepEqual(
        candidates.map((c) => c.id),
        [id],
      );
      const before = yield* read;
      const event = before[0]!.event;
      assert.equal(event.id, id);
      const stats = yield* store.getAgentReplayStats(range);
      assert.equal(stats.rawPayloadBytes, Buffer.byteLength(raw));
      assert.isTrue(yield* packActivityPage(sql));
      assert.isFalse(yield* packActivityPage(sql));
      assert.deepEqual(
        yield* sql`SELECT converted,saved_bytes>8000 AS saved FROM scient_storage_progress WHERE job='activities'`,
        [{ converted: 2, saved: 1 }],
      );
      assert.deepEqual(
        yield* sql`SELECT json_extract(payload_json,'$.input.foldedRowCount') n,json_type(payload_json,'$.input.payload') body
      FROM orchestration_v2_projection_turn_items WHERE turn_item_id=${id}`,
        [{ n: 1, body: "null" }],
      );
      assert.deepEqual(yield* projection.getContextHistoryCandidates(threadId), candidates);
      assert.deepEqual(yield* read, before);
      assert.deepEqual(yield* store.getAgentReplayStats(range), stats);
      assert.deepEqual(yield* store.getReplayStats(range), {
        eventCount: 1,
        rawPayloadBytes: stats.rawPayloadBytes,
      });
      yield* sql`DELETE FROM scient_legacy_reconciliation_entities`;
      for (const revision of [1, 2]) yield* writeLegacySourceEvents(sql, sink, [event], revision);
      assert.deepEqual(
        yield* sql`SELECT event_id FROM orchestration_events WHERE event_id GLOB 'migration:v1:recovered:*'`,
        [],
      );
      assert.isTrue(
        yield* Effect.isFailure(
          sql`UPDATE orchestration_events SET payload_json='{}' WHERE event_id=${id}`,
        ),
      );
      assert.equal(yield* unpackHistory(Effect.void), 2);
      assert.equal(yield* unpackHistory(Effect.void), 0);
      assert.deepEqual(
        yield* sql`SELECT payload_json FROM orchestration_events WHERE event_id=${id}
      UNION ALL SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE turn_item_id=${id}`,
        [{ payload_json: raw }, { payload_json: raw }],
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "commits the cursor with the pair and preserves a racing user edit on repeated imports",
  () =>
    Effect.gen(function* () {
      const { sql, range } = yield* seed;
      const store = yield* Events.OrchestrationEventStore;
      const sink = yield* EventSink.EventSinkV2;
      yield* sql`CREATE TRIGGER abort_page BEFORE INSERT ON scient_storage_progress WHEN NEW.job='activities'
       BEGIN SELECT RAISE(ABORT,'interrupted'); END`;
      assert.isTrue(yield* Effect.isFailure(packActivityPage(sql)));
      assert.deepEqual(
        yield* sql`SELECT 1 FROM orchestration_events WHERE scient_packed IS NOT NULL
      UNION ALL SELECT 1 FROM orchestration_v2_projection_turn_items WHERE scient_packed IS NOT NULL`,
        [],
      );
      yield* sql`DROP TRIGGER abort_page`;
      let edited = false;
      yield* packActivityPage(sql).pipe(
        Effect.provideService(Statement.CurrentTransformer, (statement) => {
          if (edited || !statement.compile()[0].includes("UPDATE orchestration_events AS e"))
            return Effect.succeed(statement);
          edited = true;
          return sql`UPDATE orchestration_v2_projection_turn_items SET payload_json=replace(payload_json,'Read','Edit') WHERE turn_item_id=${id}`.pipe(
            Effect.provideService(Statement.CurrentTransformer, undefined),
            Effect.orDie,
            Effect.as(statement),
          );
        }),
      );
      assert.isTrue(edited);
      const [original] = yield* store.readAgentEvents(range).pipe(Stream.runCollect);
      yield* sql`DELETE FROM scient_legacy_reconciliation_entities`;
      for (const revision of [1, 2])
        yield* writeLegacySourceEvents(sql, sink, [original!.event], revision);
      assert.deepEqual(
        yield* sql`SELECT count(*) n FROM orchestration_events WHERE event_id GLOB 'migration:v1:recovered:*'`,
        [{ n: 2 }],
      );
      assert.deepEqual(
        yield* sql`SELECT scient_packed,instr(payload_json,'Edit')>0 edited FROM orchestration_v2_projection_turn_items WHERE turn_item_id=${id}`,
        [{ scient_packed: null, edited: 1 }],
      );
      yield* sql`UPDATE orchestration_events SET event_type='thread.deleted',payload_json='{}' WHERE event_id=${id}`;
      assert.deepEqual(
        yield* sql`SELECT scient_packed FROM orchestration_events WHERE event_id=${id}`,
        [{ scient_packed: null }],
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect("refuses damaged event bytes without clearing them or serving the header", () =>
  Effect.gen(function* () {
    const { sql, range } = yield* seed;
    const store = yield* Events.OrchestrationEventStore;
    yield* packActivityPage(sql);
    yield* sql`UPDATE orchestration_events SET scient_packed=zeroblob(50) WHERE event_id=${id}`;
    assert.isTrue(yield* Effect.isFailure(store.getReplayStats(range)));
    assert.isTrue(yield* Effect.isFailure(store.readAgentEvents(range).pipe(Stream.runCollect)));
    assert.isTrue(yield* Effect.isFailure(unpackHistory(Effect.void)));
    assert.deepEqual(
      yield* sql`SELECT length(scient_packed) n FROM orchestration_events WHERE event_id=${id}`,
      [{ n: 50 }],
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("skips a stale original, a stream head and bodies outside the pruning boundary", () =>
  Effect.gen(function* () {
    const { sql, range } = yield* seed;
    const count = sql`SELECT count(scient_packed) n FROM orchestration_events`;
    yield* sql`UPDATE orchestration_v2_projection_metadata SET last_sequence=${range.throughSequence - 1} WHERE projection_name='event-log-pruned-through'`;
    yield* packActivityPage(sql);
    assert.deepEqual(yield* count, [{ n: 0 }]);
    yield* sql`UPDATE orchestration_v2_projection_metadata SET last_sequence=${range.throughSequence} WHERE projection_name='event-log-pruned-through'`;
    yield* sql`DELETE FROM scient_storage_progress WHERE job='activities'`;
    let changed = false;
    yield* packActivityPage(sql).pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) => {
        if (changed || !statement.compile()[0].includes("UPDATE orchestration_events AS e"))
          return Effect.succeed(statement);
        changed = true;
        return sql`UPDATE orchestration_events SET payload_json=replace(payload_json,'Read','Edit') WHERE event_id=${id}`.pipe(
          Effect.provideService(Statement.CurrentTransformer, undefined),
          Effect.orDie,
          Effect.as(statement),
        );
      }),
    );
    assert.isTrue(changed);
    assert.deepEqual(yield* count, [{ n: 0 }]);
    yield* sql`DELETE FROM orchestration_events WHERE stream_id=${threadId} AND sequence>${range.throughSequence}`;
    yield* sql`DELETE FROM scient_storage_progress WHERE job='activities'`;
    yield* packActivityPage(sql);
    assert.deepEqual(yield* count, [{ n: 0 }]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("leaves functional tool pages, active items and other threads inline", () =>
  Effect.gen(function* () {
    const { sql } = yield* seed;
    for (const [marker, thread, status] of [
      ["htmlRender", "history", "completed"],
      ["t3McpApp", "history", "completed"],
      ["read", "other", "completed"],
      ["read", "history", "running"],
    ] as const) {
      yield* sql`UPDATE orchestration_events SET payload_json=json_set(payload_json,'$.toolName',${marker}),scient_packed=NULL WHERE event_id=${id}`;
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET thread_id=${thread},status=${status},
        payload_json=(SELECT payload_json FROM orchestration_events WHERE event_id=${id}) WHERE turn_item_id=${id}`;
      yield* packActivityPage(sql);
      assert.deepEqual(
        yield* sql`SELECT scient_packed FROM orchestration_v2_projection_turn_items WHERE turn_item_id=${id}`,
        [{ scient_packed: null }],
      );
      yield* unpackHistory(Effect.void);
    }
  }).pipe(Effect.provide(testLayer)),
);

it.effect("respects storage pressure, defers a failed page and revisits it on rescan", () =>
  Effect.gen(function* () {
    const { sql } = yield* seed;
    const failures = new Map<string, number>();
    const run = maintainHistory(sql, Effect.succeed("active"), () => {}, failures).pipe(
      Effect.provideService(Clock.Clock, { ...(yield* Clock.Clock), sleep: () => Effect.yieldNow }),
    );
    yield* maintainHistory(sql, Effect.succeed("low-space"), () => {});
    const progress = sql`SELECT converted, skipped FROM scient_storage_progress WHERE job='activities'`;
    assert.deepEqual(yield* progress, []);
    yield* sql`CREATE TRIGGER refuse BEFORE UPDATE OF scient_packed ON orchestration_events
      BEGIN SELECT RAISE(ABORT,'busy'); END`;
    for (let i = 0; i < 3; i++) yield* run;
    assert.deepEqual(yield* progress, [{ converted: 0, skipped: 1 }]);
    yield* sql`DROP TRIGGER refuse`;
    yield* run;
    assert.deepEqual(yield* progress, [{ converted: 0, skipped: 1 }]);
    yield* sql`INSERT INTO scient_storage_progress(job,cursor) VALUES('rescan',1)`;
    yield* run;
    yield* run;
    assert.deepEqual(yield* progress, [{ converted: 2, skipped: 0 }]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("replays an already packed event after its successor is removed", () =>
  Effect.gen(function* () {
    const { sql, range } = yield* seed;
    const store = yield* Events.OrchestrationEventStore;
    const read = store.readAgentEvents(range).pipe(Stream.runCollect);
    const original = yield* read;
    yield* packActivityPage(sql);
    yield* sql`DELETE FROM orchestration_events WHERE event_id='later'`;
    assert.deepEqual(
      yield* sql`SELECT scient_packed IS NOT NULL packed FROM orchestration_events
      WHERE stream_id=${threadId} ORDER BY sequence DESC LIMIT 1`,
      [{ packed: 1 }],
    );
    assert.deepEqual(yield* read, original);
    assert.equal(yield* unpackHistory(Effect.void), 2);
    assert.deepEqual(yield* read, original);
  }).pipe(Effect.provide(testLayer)),
);
