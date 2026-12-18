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
    let liveSessionIds: ReadonlyArray<ProviderSessionId> = [sessionId];
    const check = isCheckpointRestoreIsolated(
      { id: ThreadId.make("restore-closing"), worktreePath: restored },
      { cwd: restored },
      null,
      {
        fileSystem,
        path,
        projections,
        projects,
        providerSessions: { getLiveSessionIds: () => Effect.sync(() => liveSessionIds) },
      },
    );

    assert.isFalse(yield* check);
    // Once its process exits, the stopped session no longer holds the folder.
    liveSessionIds = [];
    assert.isTrue(yield* check);
  }).pipe(Effect.scoped, Effect.provide(isolationStoreLayer())),
);
