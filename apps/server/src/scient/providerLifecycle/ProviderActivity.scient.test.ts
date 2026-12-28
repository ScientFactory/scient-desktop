import { expect, it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  makeNode,
  makeProviderSession,
  makeProviderThread,
  makeRun,
  makeThread,
  nodeUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../../testkit/PersistenceFixtures.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { layerMemory } from "../../persistence/Sqlite.ts";
import { traceSqlRouting } from "../../persistence/testkit/SqliteRouting.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as Activity from "./ProviderActivity.ts";

const now = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
const codex = ProviderDriverKind.make("codex");
const omp = ProviderDriverKind.make("omp");
const firstInstance = ProviderInstanceId.make("codex");
const second = ProviderInstanceId.make("codex-second");
const layerTest = Activity.layer.pipe(
  Layer.provide(ProviderInstanceRegistry.layerEmpty),
  Layer.provideMerge(ProjectionStore.layer),
  Layer.provideMerge(layerMemory),
);

it.effect("checks archived and unknown live runs in one query regardless of history", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const { isBusy } = yield* Activity.ProviderActivity;
    for (let i = 0; i < 12; i++) {
      const id = ThreadId.make(`settled:${i}`);
      yield* store.apply(threadCreatedEvent(id, makeThread(id, now)));
      yield* store.apply(runEvent(`run:${i}`, "run.created", makeRun(id, RunId.make(id), now)));
    }
    const id = ThreadId.make("archive");
    const thread = makeThread(id, now, { archivedAt: now });
    yield* store.apply(threadCreatedEvent("archived", thread));
    const run = makeRun(id, RunId.make("run"), now, {
      providerInstanceId: second,
      status: "queued",
    });
    yield* store.apply(runEvent("queued", "run.created", run));
    const { queries, trace } = traceSqlRouting();
    expect(yield* isBusy(codex).pipe(trace)).toBe(false);
    expect(queries).toHaveLength(1);
    const driverByInstance = new Map([
      [firstInstance, codex],
      [second, codex],
    ]);
    for (const status of ["preparing", "starting", "running", "waiting"] as const) {
      yield* store.apply(runEvent(status, "run.updated", { ...run, status }));
      const input = { driverByInstance, ...(yield* store.getProviderActivityCandidates()) };
      expect(Activity.hasProviderActivity({ ...input, provider: codex })).toBe(true);
      expect(Activity.hasProviderActivity({ ...input, provider: omp })).toBe(false);
      // Without the mapping, the service must guard even an unrelated driver.
      expect(yield* isBusy(omp)).toBe(true);
    }
    yield* store.apply({
      id: EventId.make("deleted"),
      type: "thread.deleted",
      threadId: id,
      occurredAt: now,
      payload: { ...thread, deletedAt: now },
    });
    expect(yield* isBusy(omp)).toBe(false);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("counts a shared session only while a non-deleted thread remains bound", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const { isBusy } = yield* Activity.ProviderActivity;
    const first = makeThread(ThreadId.make("first"), now, { archivedAt: now });
    const last = makeThread(ThreadId.make("last"), now);
    const session = makeProviderSession(ProviderSessionId.make("session"), now);
    for (const thread of [first, last]) {
      yield* store.apply(threadCreatedEvent(thread.id, thread));
      yield* store.apply({
        id: EventId.make(`attach:${thread.id}`),
        type: "provider-session.attached",
        threadId: thread.id,
        occurredAt: now,
        payload: session,
      });
    }
    expect(yield* isBusy(codex)).toBe(false);
    for (const status of ["starting", "running", "waiting"] as const) {
      yield* store.apply({
        id: EventId.make(status),
        type: "provider-session.updated",
        threadId: last.id,
        occurredAt: now,
        payload: { ...session, status },
      });
      expect(yield* isBusy(codex)).toBe(true);
      expect(yield* isBusy(omp)).toBe(false);
    }
    yield* store.apply({
      id: EventId.make("detach"),
      type: "provider-session.detached",
      threadId: last.id,
      occurredAt: now,
      payload: { providerSessionId: session.id, detachedAt: now },
    });
    // The last writer is still alive, but only the archived sibling remains bound.
    expect(yield* isBusy(codex)).toBe(true);
    yield* store.apply({
      id: EventId.make("delete:first"),
      type: "thread.deleted",
      threadId: first.id,
      occurredAt: now,
      payload: { ...first, deletedAt: now },
    });
    expect(yield* isBusy(codex)).toBe(false);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("finds older provider threads through direct, owner-node and subagent links", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const { isBusy } = yield* Activity.ProviderActivity;
    const id = ThreadId.make("parent");
    const parent = makeThread(id, now, { archivedAt: now });
    yield* store.apply(threadCreatedEvent("parent", parent));
    const pt = makeProviderThread(id, ProviderThreadId.make("native"), now, {
      providerInstanceId: second,
      status: "active",
    });
    yield* store.apply(providerThreadUpdatedEvent("active", pt));
    expect(yield* isBusy(codex)).toBe(true);
    expect(yield* isBusy(omp)).toBe(false);
    const ownerNodeId = NodeId.make("owner");
    const owned = { ...pt, appThreadId: null, ownerNodeId };
    yield* store.apply(providerThreadUpdatedEvent("owned", owned, now, id));
    expect(yield* isBusy(codex)).toBe(false);
    yield* store.apply(nodeUpdatedEvent("node", makeNode(id, ownerNodeId, now)));
    expect(yield* isBusy(codex)).toBe(true);
    const pending = makeProviderThread(id, pt.id, now, {
      appThreadId: null,
      providerInstanceId: second,
      pendingBackgroundTasks: [{ kind: "command", taskId: "command" }],
    });
    yield* store.apply(providerThreadUpdatedEvent("pending", pending, now, id));
    expect(yield* isBusy(codex)).toBe(false);
    yield* store.apply({
      id: EventId.make("link"),
      type: "subagent.updated",
      threadId: id,
      occurredAt: now,
      payload: {
        id: NodeId.make("task"),
        threadId: id,
        runId: null,
        parentNodeId: ownerNodeId,
        origin: "app_owned",
        createdBy: "agent",
        driver: codex,
        providerInstanceId: pt.providerInstanceId,
        providerThreadId: pt.id,
        childThreadId: ThreadId.make("child"),
        nativeTaskRef: null,
        prompt: "Task",
        title: null,
        model: null,
        status: "completed",
        result: "Done",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
    });
    expect(yield* isBusy(codex)).toBe(true);
    yield* store.apply(providerThreadUpdatedEvent("done", { ...pt, status: "idle" }));
    expect(yield* isBusy(codex)).toBe(false);
    yield* store.apply(providerThreadUpdatedEvent("again", { ...pending, appThreadId: id }));
    expect(yield* isBusy(codex)).toBe(true);
    yield* store.apply({
      id: EventId.make("delete:parent"),
      type: "thread.deleted",
      threadId: id,
      occurredAt: now,
      payload: { ...parent, deletedAt: now },
    });
    expect(yield* isBusy(codex)).toBe(false);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("refuses runtime replacement on an unreadable live candidate", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const { isBusy } = yield* Activity.ProviderActivity;
    const sql = yield* SqlClient.SqlClient;
    const id = ThreadId.make("unreadable");
    yield* store.apply(threadCreatedEvent(id, makeThread(id, now)));
    const pt = makeProviderThread(id, ProviderThreadId.make("active"), now, { status: "active" });
    yield* store.apply(providerThreadUpdatedEvent("running", pt));
    expect(yield* isBusy(omp)).toBe(false);
    yield* sql`
      UPDATE orchestration_v2_projection_provider_threads
      SET payload_json = '{}' WHERE provider_thread_id = ${pt.id}
    `;
    expect(yield* isBusy(omp)).toBe(true);
  }).pipe(Effect.provide(layerTest)),
);
