import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import { scientBatchGraph } from "./scient-fork/DeletedThreadPurge.ts";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";

// Scient forks and handoffs show their sources' rows by reference, so purging a deleted source
// must wait until nothing shows it.

const database = SqlitePersistence.layerMemory;
const eventStoreProvided = EventStore.layer.pipe(Layer.provideMerge(database));
const projectionStoreProvided = ProjectionStore.layer.pipe(Layer.provideMerge(database));
const stores = Layer.mergeAll(database, eventStoreProvided, projectionStoreProvided);
const layerTest = Layer.mergeAll(
  stores,
  OrchestrationEventStore.layer.pipe(Layer.provide(database)),
  EventSink.layer.pipe(Layer.provide(stores)),
  ProjectionMaintenance.layer.pipe(Layer.provide(stores)),
);

const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };

function makeThread(threadId: ThreadId, now: DateTime.Utc): OrchestrationV2AppThread {
  return {
    id: threadId,
    projectId: ProjectId.make(`project:${threadId}`),
    title: "Turn item compaction",
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function threadCreated(thread: OrchestrationV2AppThread, now: DateTime.Utc) {
  return {
    id: EventId.make("event:turn-item-compaction:thread"),
    type: "thread.created",
    threadId: thread.id,
    providerInstanceId,
    occurredAt: now,
    payload: thread,
  } satisfies OrchestrationV2DomainEvent;
}
function messageUpdated(threadId: ThreadId, now: DateTime.Utc, text: string) {
  return {
    id: EventId.make(`event:purge:${threadId}:message`),
    type: "message.updated",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: MessageId.make(`message:${threadId}`),
      threadId,
      runId: null,
      nodeId: null,
      role: "user",
      text,
      attachments: [],
      streaming: false,
      createdAt: now,
      updatedAt: now,
    },
  } satisfies OrchestrationV2DomainEvent;
}

const writeThread = (thread: OrchestrationV2AppThread, now: DateTime.Utc) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    Effect.gen(function* () {
      yield* sink.write({
        events: [{ ...threadCreated(thread, now), id: EventId.make(`event:purge:${thread.id}`) }],
      });
      yield* sink.write({ events: [messageUpdated(thread.id, now, `secret in ${thread.id}`)] });
    }),
  );

const deleteThread = (thread: OrchestrationV2AppThread, now: DateTime.Utc) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    sink.write({
      events: [
        {
          id: EventId.make(`event:purge:${thread.id}:deleted`),
          type: "thread.deleted",
          threadId: thread.id,
          providerInstanceId,
          occurredAt: now,
          payload: { ...thread, deletedAt: now, updatedAt: now },
        },
      ],
    }),
  );
const contentRowCount = (threadId: ThreadId) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(ProjectionMaintenance.DELETED_THREAD_CONTENT_TABLES, (table) =>
      sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM ${sql(table)} WHERE thread_id = ${threadId}
        `.pipe(Effect.map((rows) => rows[0]?.count ?? 0)),
    ),
  ).pipe(Effect.map((counts) => counts.reduce((sum, count) => sum + count, 0)));

it.effect.each([false, true])(
  "a deleted source a Scient fork shows stays until that fork is deleted (offline=%s)",
  (offline) =>
    Effect.gen(function* () {
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const source = makeThread(ThreadId.make("thread:purge-scient-source"), now);
      const fork = makeThread(ThreadId.make("thread:purge-scient-fork"), now);
      yield* writeThread(source, now);
      yield* writeThread(fork, now);
      yield* sql`
      INSERT INTO scient_fork_history
        (thread_id, position, source_thread_id, source_item_id, item_type, message_id, turn_start, user_turn)
      VALUES (${fork.id}, 0, ${source.id}, 'item:shown', 'user_message', NULL, 1, 1)
    `;
      yield* sql`
      INSERT INTO scient_fork_frozen_items (thread_id, position, item_json, message_json)
      VALUES (${fork.id}, 0, '{"text":"frozen secret"}', NULL)
    `;

      yield* deleteThread(source, now);
      if (offline) yield* maintenance.pruneEventStore(Effect.void, { offline });
      else assert.equal(yield* maintenance.purgeDeletedThread(source.id), 0);
      assert.isAbove(yield* contentRowCount(source.id), 0);

      yield* deleteThread(fork, now);
      if (offline) yield* maintenance.pruneEventStore(Effect.void, { offline });
      else yield* maintenance.purgeDeletedThread(fork.id);
      assert.equal(yield* contentRowCount(source.id), 0);
      assert.equal(yield* contentRowCount(fork.id), 0);
      assert.isEmpty(
        yield* sql`SELECT thread_id FROM scient_fork_history WHERE thread_id = ${fork.id}`,
      );
      assert.deepStrictEqual(
        yield* sql`SELECT thread_id FROM scient_fork_frozen_items WHERE thread_id = ${fork.id}`,
        [],
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a deleted thread a handoff reads by reference keeps its content", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const source = makeThread(ThreadId.make("thread:purge-handoff-source"), now);
    yield* writeThread(source, now);
    yield* sql`
      INSERT INTO scient_handoff_history
        (source_id, position, view_thread_id, source_thread_id, source_item_id, fork_position, run_status, body_id)
      VALUES ('handoff-source:purge', 0, ${source.id}, ${source.id}, 'item:handed-off', NULL, NULL, NULL)
    `;

    yield* deleteThread(source, now);
    assert.equal(yield* maintenance.purgeDeletedThread(source.id), 0);
    assert.isAbove(yield* contentRowCount(source.id), 0);

    yield* sql`UPDATE scient_handoff_history SET body_id = 'body:frozen' WHERE source_id = 'handoff-source:purge'`;
    yield* maintenance.purgeDeletedThread(source.id);
    assert.equal(yield* contentRowCount(source.id), 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a handoff range keeps its deleted fork view and the source that view shows", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const source = makeThread(ThreadId.make("thread:purge-range-source"), now);
    const fork = makeThread(ThreadId.make("thread:purge-range-fork"), now);
    yield* writeThread(source, now);
    yield* writeThread(fork, now);
    yield* sql`
      INSERT INTO scient_fork_history
        (thread_id, position, source_thread_id, source_item_id, item_type, message_id, turn_start, user_turn)
      VALUES (${fork.id}, 0, ${source.id}, 'item:ranged', 'user_message', NULL, 1, 1)
    `;
    yield* sql`
      INSERT INTO scient_fork_frozen_items (thread_id, position, item_json, message_json)
      VALUES (${fork.id}, 0, '{"text":"frozen view"}', NULL)
    `;
    yield* sql`
      INSERT INTO scient_handoff_history_ranges
        (source_id, position, item_count, view_thread_id, fork_position)
      VALUES ('handoff-source:range', 0, 1, ${fork.id}, 0)
    `;

    yield* deleteThread(fork, now);
    yield* deleteThread(source, now);
    assert.equal(yield* maintenance.purgeDeletedThread(fork.id), 0);
    assert.equal(yield* maintenance.purgeDeletedThread(source.id), 0);
    assert.isAbove(yield* contentRowCount(source.id), 0);
    assert.equal(
      (yield* sql`SELECT thread_id FROM scient_fork_frozen_items WHERE thread_id = ${fork.id}`)
        .length,
      1,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  "live",
  "merge",
  "source",
  "view",
  "range",
  "work",
  "task",
  "restore",
  "unowned",
] as const)("rechecks a deleted fork between batches with a late %s owner", (kind) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    for (const id of ["victim", "raw", "shared", "run", "parent"]) {
      const thread = makeThread(ThreadId.make(id), now);
      yield* writeThread(thread, now);
      if (id !== "parent") yield* deleteThread(thread, now);
    }
    // Reverse traversal must cross an ordinary fork, a shared block and a run fork.
    // The cycle must terminate even when no root keeps any of these deleted threads.
    yield* sql`INSERT INTO scient_fork_history VALUES
      ('raw',0,'victim','v','user_message',NULL,1,1),('raw',1,'run','r','user_message',NULL,1,1)`;
    yield* sql`INSERT INTO scient_fork_blocks VALUES (1,zeroblob(32))`;
    yield* sql`INSERT INTO scient_fork_members VALUES (1,0,'raw','c','user_message',NULL,1,1)`;
    yield* sql`INSERT INTO scient_fork_spans(thread_id,base,block) VALUES ('shared',0,1)`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,
      '$.forkedFrom',json_object('type','run','threadId','shared')) WHERE thread_id='run'`;
    yield* sql`WITH RECURSIVE ids(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM ids WHERE i<74)
      INSERT INTO scient_fork_history SELECT 'victim',i,'parent','item:'||i,'user_message',NULL,1,1 FROM ids`;
    const between = {
      live: sql`UPDATE orchestration_v2_projection_threads SET deleted_at=NULL WHERE thread_id='run'`,
      merge: sql`INSERT INTO orchestration_v2_projection_context_transfers
        (context_transfer_id,source_thread_id,target_thread_id,type,status,updated_at,payload_json)
        VALUES ('m','run','parent','merge_back','pending','now','{}')`,
      source: sql`INSERT INTO scient_handoff_history VALUES ('h',0,'parent','run','i',NULL,NULL,NULL)`,
      view: sql`INSERT INTO scient_handoff_history VALUES ('h',0,'run','parent','i',0,NULL,NULL)`,
      range: sql`INSERT INTO scient_handoff_history_ranges VALUES ('h',0,1,'run',0)`,
      work: sql`INSERT INTO orchestration_v2_effect_outbox
        (effect_id,command_id,thread_id,effect_type,payload_json,status,available_at,created_at,updated_at)
        VALUES ('e','cmd','victim','terminal.cleanup','{}','pending','now','now','now')`,
      task: sql`INSERT INTO orchestration_v2_projection_subagents
        (subagent_id,thread_id,parent_node_id,provider,child_thread_id,origin,status,updated_at,payload_json)
        VALUES ('s','parent','n','codex','victim','test','running','now','{}')`,
      restore: sql`UPDATE orchestration_v2_projection_threads SET deleted_at=NULL WHERE thread_id='victim'`,
      unowned: sql`INSERT INTO scient_handoff_history VALUES ('h',0,'run','run','i',0,NULL,'frozen')`,
    }[kind];
    let batches = 0;
    yield* maintenance.purgeDeletedThread(ThreadId.make("victim")).pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) => {
        if (!/DELETE FROM "scient_fork_history"/.test(statement.compile()[0]) || ++batches !== 2)
          return Effect.succeed(statement);
        return between.pipe(
          Effect.provideService(Statement.CurrentTransformer, undefined),
          Effect.orDie,
          Effect.as(statement),
        );
      }),
    );
    assert.equal(batches, 2);
    assert.deepEqual(
      yield* sql`SELECT COUNT(*) AS n FROM scient_fork_history WHERE thread_id='victim'`,
      [{ n: kind === "unowned" ? 0 : 25 }],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("uses indexed owner lookups on the writer", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const plan = yield* sql<{
      detail: string;
    }>`EXPLAIN QUERY PLAN ${scientBatchGraph(sql, "victim")} SELECT * FROM shown`;
    const detail = plan.map((row) => row.detail).join("\n");
    for (const index of [
      "scient_run_forks_by_source",
      "scient_fork_history_source(?:_message)?",
      "scient_fork_blocks_by_source",
      "scient_spans_block",
      "scient_handoff_fork_owner",
      "scient_handoff_history_owner",
      "scient_handoff_history_ranges_fork",
    ]) {
      assert.match(detail, new RegExp("SEARCH .*" + index + " "));
    }
  }).pipe(Effect.provide(layerTest)),
);
