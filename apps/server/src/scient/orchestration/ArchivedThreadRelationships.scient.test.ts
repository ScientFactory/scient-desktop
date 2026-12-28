import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2ArchivedShellSnapshot,
  OrchestrationV2GetArchivedShellSnapshotInput,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { makeThread, threadCreatedEvent } from "../../../testkit/PersistenceFixtures.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { loadShellSnapshotParts } from "../../orchestration-v2/ShellStream.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { archiveShellOptions } from "./ArchivedThreadRelationships.ts";

const request = Schema.toCodecJson(OrchestrationV2GetArchivedShellSnapshotInput);
const response = Schema.toCodecJson(OrchestrationV2ArchivedShellSnapshot);

it.effect("compact archive includes reverse links and cross-family transfers only", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const id = (name: string) => ThreadId.make(name);
    const create = (
      name: string,
      parent: string | null,
      root: string,
      options: { active?: boolean; deleted?: boolean; sideChat?: boolean; agent?: boolean } = {},
    ) =>
      store.apply(
        threadCreatedEvent(
          `create:${name}`,
          makeThread(id(name), now, {
            archivedAt: options.active ? null : now,
            deletedAt: options.deleted ? now : null,
            lineage: {
              rootThreadId: id(root),
              parentThreadId: parent === null ? null : id(parent),
              relationshipToParent: parent === null ? null : options.agent ? "subagent" : "fork",
              ...(options.sideChat ? { sideChat: true } : {}),
            },
          }),
        ),
      );
    yield* create("parent", null, "parent");
    yield* create("current", "parent", "parent", { active: true });
    yield* create("fork", "current", "parent");
    yield* create("side", "current", "parent", { sideChat: true });
    yield* create("agent", "current", "parent", { agent: true });
    yield* create("live", "current", "parent", { active: true });
    yield* create("gone", "current", "parent", { deleted: true });
    yield* create("grandchild", "fork", "parent");
    yield* create("sibling", "parent", "parent");
    yield* create("visibility-parent", null, "visibility-parent");
    yield* create("transfer", "visibility-parent", "visibility-parent", { agent: true });
    yield* create("unrelated", null, "unrelated");

    const read = Effect.fn("ArchivedThreadRelationshipsTest.read")(function* (
      input: OrchestrationV2GetArchivedShellSnapshotInput,
    ) {
      const encoded = yield* Schema.encodeEffect(request)(input);
      const decoded = yield* Schema.decodeEffect(request)(encoded);
      const parts = yield* loadShellSnapshotParts({
        sql,
        readThreads: archiveShellOptions(sql, decoded).pipe(
          Effect.flatMap(store.readShellSnapshot),
        ),
        listProjects: Effect.succeed([]),
        latestSequence: Effect.succeed(1),
      });
      const wire = yield* Schema.encodeEffect(response)({
        schemaVersion: parts.threads.schemaVersion,
        snapshotSequence: parts.snapshotSequence,
        threads: parts.threads.archivedThreads,
        projects: parts.projects,
        compactShell: true,
        idTable: true,
      });
      return (yield* Schema.decodeEffect(response)(wire)).threads;
    });
    const all = yield* read({ compactShell: true, compactIds: true });
    const scoped = yield* read({
      compactShell: true,
      compactIds: true,
      relationships: { threadId: id("current"), linkedThreadIds: [id("transfer"), id("agent")] },
    });
    const names = ["parent", "fork", "side", "agent", "transfer", "visibility-parent"];
    assert.sameMembers(
      scoped.map((thread) => thread.id),
      names,
    );
    assert.deepEqual(
      scoped,
      all.filter((thread) => names.includes(thread.id)),
    );
    assert.isTrue(all.some((thread) => thread.id === id("unrelated")));
    const archived = yield* read({ relationships: { threadId: id("fork"), linkedThreadIds: [] } });
    assert.sameMembers(
      archived.map((thread) => thread.id),
      [id("fork"), id("grandchild")],
    );
    assert.deepEqual(
      yield* read({ relationships: { threadId: id("unknown"), linkedThreadIds: [] } }),
      [],
    );

    // A broken live link isn't in the archive, but the ancestry walk still encounters it.
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = '{'
      WHERE thread_id = ${id("live")}`;
    assert.deepEqual(
      yield* read({
        relationships: { threadId: id("current"), linkedThreadIds: [id("live"), id("transfer")] },
      }),
      scoped,
    );
    assert.sameMembers(
      (yield* read({
        relationships: { threadId: id("live"), linkedThreadIds: [id("transfer")] },
      })).map((thread) => thread.id),
      ["transfer", "visibility-parent"],
    );
  }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(Sqlite.layerMemory)))),
);
