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

it.effect("a deleted source a Scient fork shows stays until that fork is deleted", () =>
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
    assert.equal(yield* maintenance.purgeDeletedThread(source.id), 0);
    assert.isAbove(yield* contentRowCount(source.id), 0);

    yield* deleteThread(fork, now);
    yield* maintenance.purgeDeletedThread(fork.id);
    assert.equal(yield* contentRowCount(source.id), 0);
    assert.equal(yield* contentRowCount(fork.id), 0);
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
