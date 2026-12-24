import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { keepChatImage, readChatImage } from "../../assets/ChatImages.ts";
import { ServerConfig } from "../../config.ts";
import { layerMemory as SqlitePersistenceMemory } from "../../persistence/Sqlite.ts";
import { ProjectionStoreV2 } from "../ProjectionStore.ts";
import * as ThreadFileRelease from "./ThreadFileRelease.ts";

const testLayer = ThreadFileRelease.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      Layer.mock(ProjectionStoreV2)({ getReleasableFiles: () => Effect.succeed([]) }),
      SqlitePersistenceMemory,
      ServerConfig.layerTest(process.cwd(), { prefix: "scient-thread-file-release-" }),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const source = ThreadId.make("thread-source");
const fork = ThreadId.make("thread-fork");
const subagent = ThreadId.make("thread-subagent");
const forkOfFork = ThreadId.make("thread-fork-of-fork");
const other = ThreadId.make("thread-other");

const addThread = Effect.fnUntraced(function* (
  threadId: ThreadId,
  relationshipToParent: "fork" | "subagent" | null = null,
  parent: ThreadId = source,
) {
  const sql = yield* SqlClient.SqlClient;
  const root = relationshipToParent === null ? threadId : source;
  const now = "2026-01-01T00:00:00.000Z";
  yield* sql`INSERT INTO orchestration_v2_projection_threads
    (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${threadId}, 'project', 'Thread', 'codex', 'full-access', 'default', ${now}, ${now},
      json_object('lineage', json_object('rootThreadId', ${root}, 'parentThreadId', ${relationshipToParent === null ? null : parent}, 'relationshipToParent', ${relationshipToParent})))`;
  const fs = yield* FileSystem.FileSystem;
  const workspaceRoot = yield* fs.makeTempDirectoryScoped();
  const path = (yield* Path.Path).join(workspaceRoot, "shot.png");
  yield* fs.writeFileString(path, `image of ${threadId}`);
  const id = yield* keepChatImage({ threadId, path, workspaceRoot });
  assert.isDefined(id);
  return readChatImage(id!).pipe(Effect.map((image) => image !== null));
});

const deleteThread = Effect.fnUntraced(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE orchestration_v2_projection_threads
    SET deleted_at = '2026-01-02T00:00:00.000Z' WHERE thread_id = ${threadId}`;
  yield* (yield* ThreadFileRelease.ThreadFileRelease).release(threadId);
});

it.effect("removes a deleted chat's images and leaves every other chat's", () =>
  Effect.gen(function* () {
    const sourceKept = yield* addThread(source);
    const subagentKept = yield* addThread(subagent, "subagent");
    const otherKept = yield* addThread(other);
    yield* deleteThread(source);
    assert.isFalse(yield* sourceKept);
    assert.isTrue(yield* subagentKept);
    assert.isTrue(yield* otherKept);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("keeps a deleted chat's images while a live fork below it still shows them", () =>
  Effect.gen(function* () {
    const sourceKept = yield* addThread(source);
    const forkKept = yield* addThread(fork, "fork");
    const forkOfForkKept = yield* addThread(forkOfFork, "fork", fork);
    yield* deleteThread(source);
    yield* deleteThread(fork);
    assert.isTrue(yield* sourceKept);
    assert.isTrue(yield* forkKept);
    yield* deleteThread(forkOfFork);
    for (const kept of [sourceKept, forkKept, forkOfForkKept]) assert.isFalse(yield* kept);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("does not keep a deleted fork's images for a sibling that cannot show them", () =>
  Effect.gen(function* () {
    const sourceKept = yield* addThread(source);
    const forkKept = yield* addThread(fork, "fork");
    const siblingKept = yield* addThread(forkOfFork, "fork");
    yield* deleteThread(fork);
    assert.isFalse(yield* forkKept);
    assert.isTrue(yield* siblingKept);
    assert.isTrue(yield* sourceKept);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
