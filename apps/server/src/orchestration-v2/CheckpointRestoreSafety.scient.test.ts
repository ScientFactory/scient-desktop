import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  makeProviderSession,
  makeThread,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import { isCheckpointRestoreIsolated } from "./CheckpointRestoreSafety.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const NOW = DateTime.makeUnsafe("2026-12-18T00:00:00.000Z");

const isolationStoreLayer = () => {
  const databaseLayer = SqlitePersistence.layerMemory;
  return Layer.mergeAll(
    NodeServices.layer,
    databaseLayer,
    ProjectionStore.layer.pipe(
      Layer.provide(NodeCrypto.layerDigest),
      Layer.provideMerge(databaseLayer),
    ),
    ProjectStore.layer.pipe(Layer.provide(databaseLayer)),
  );
};

// A close that times out records its session stopped while the process can still write to its
// folder; restoring files there would overwrite that work.
it.effect("counts a stopped session's folder as shared while its process still runs", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const parent = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-restore-closing-session-" }),
    );
    const restored = path.join(parent, "restored");
    const otherWorktree = path.join(parent, "other");
    yield* fileSystem.makeDirectory(restored);
    yield* fileSystem.makeDirectory(otherWorktree);
    const otherId = ThreadId.make("restore-closing-other");
    const sessionId = ProviderSessionId.make("restore-closing-session");
    yield* projections.apply(
      threadCreatedEvent(
        "seed:closing:other",
        makeThread(otherId, NOW, {
          projectId: ProjectId.make("restore-project"),
          worktreePath: otherWorktree,
        }),
      ),
    );
    yield* projections.apply({
      id: EventId.make("seed:closing:session"),
      type: "provider-session.attached",
      threadId: otherId,
      occurredAt: NOW,
      payload: makeProviderSession(sessionId, NOW, {
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        status: "stopped",
        cwd: restored,
        capabilities: {
          ...CodexProviderCapabilities,
          sessions: {
            ...CodexProviderCapabilities.sessions,
            supportsMultipleProviderThreadsPerSession: false,
          },
        },
      }),
    });
    let closing: ReadonlyArray<{
      readonly providerSessionId: ProviderSessionId;
      readonly cwd: string;
      readonly threadIds: ReadonlyArray<ThreadId>;
    }> = [{ providerSessionId: sessionId, cwd: restored, threadIds: [otherId] }];
    const check = isCheckpointRestoreIsolated(
      { id: ThreadId.make("restore-closing"), worktreePath: restored },
      { cwd: restored },
      null,
      {
        fileSystem,
        path,
        projections,
        projects,
        providerSessions: { getClosingSessionFolders: () => Effect.sync(() => closing) },
      },
    );

    assert.isFalse(yield* check);
    // Once its process exits, the stopped session no longer holds the folder.
    closing = [];
    assert.isTrue(yield* check);
  }).pipe(Effect.scoped, Effect.provide(isolationStoreLayer())),
);

// Deleting a thread detaches its session before the process stops. If that stop hangs, the
// folder is still in use although no surviving thread or binding names the session.
it.effect("counts a detached session's folder as shared while its process still runs", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const parent = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-restore-detached-session-" }),
    );
    const restored = path.join(parent, "restored");
    yield* fileSystem.makeDirectory(restored);
    const deletedId = ThreadId.make("restore-detached-deleted");
    const restoringId = ThreadId.make("restore-detached");
    const sessionId = ProviderSessionId.make("restore-detached-session");
    yield* projections.apply(
      threadCreatedEvent(
        "seed:detached:deleted",
        makeThread(deletedId, NOW, {
          projectId: ProjectId.make("restore-project"),
          worktreePath: restored,
          deletedAt: NOW,
        }),
      ),
    );
    yield* projections.apply({
      id: EventId.make("seed:detached:session"),
      type: "provider-session.attached",
      threadId: deletedId,
      occurredAt: NOW,
      payload: makeProviderSession(sessionId, NOW, {
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        status: "stopped",
        cwd: restored,
        capabilities: {
          ...CodexProviderCapabilities,
          sessions: {
            ...CodexProviderCapabilities.sessions,
            supportsMultipleProviderThreadsPerSession: false,
          },
        },
      }),
    });
    yield* projections.apply({
      id: EventId.make("seed:detached:detach"),
      type: "provider-session.detached",
      threadId: deletedId,
      occurredAt: NOW,
      payload: { providerSessionId: sessionId, detachedAt: NOW },
    });
    let closing: ReadonlyArray<{
      readonly providerSessionId: ProviderSessionId;
      readonly cwd: string;
      readonly threadIds: ReadonlyArray<ThreadId>;
    }> = [{ providerSessionId: sessionId, cwd: restored, threadIds: [] }];
    const check = isCheckpointRestoreIsolated(
      { id: restoringId, worktreePath: restored },
      { cwd: restored },
      null,
      {
        fileSystem,
        path,
        projections,
        projects,
        providerSessions: { getClosingSessionFolders: () => Effect.sync(() => closing) },
      },
    );

    assert.isFalse(yield* check);
    // The restoring thread's own session closing in its folder does not count as another's work.
    closing = [{ providerSessionId: sessionId, cwd: restored, threadIds: [restoringId] }];
    assert.isTrue(yield* check);
    // Once its process exits, nothing holds the folder.
    closing = [];
    assert.isTrue(yield* check);
  }).pipe(Effect.scoped, Effect.provide(isolationStoreLayer())),
);
