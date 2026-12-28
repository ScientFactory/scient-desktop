import { assert, it } from "@effect/vitest";
import { ProjectId, ProviderThreadId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  makeProviderThread,
  makeRun,
  makeThread,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../../testkit/PersistenceFixtures.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { ProjectOperationError } from "../../project/ProjectService.ts";
import { overleafActiveThreads } from "./OverleafSync.ts";

it.effect("Overleaf reads only live candidates and still reports work after a turn ends", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const stamp = DateTime.formatIso(now);
    const projectId = ProjectId.make("paper");
    const project = {
      id: projectId,
      title: "Paper",
      workspaceRoot: "/project",
      defaultModelSelection: null,
      scripts: [],
      createdAt: stamp,
      updatedAt: stamp,
      deletedAt: null,
    };
    const projects = { snapshot: Effect.succeed({ projects: [project], updatedAt: stamp }) };
    const decoded: ThreadId[] = [];
    const threads: Parameters<typeof overleafActiveThreads>[0] = {
      listActiveShellIndex: () => Effect.orDie(store.listActiveShellIndex()),
      getShellSnapshot: (options) =>
        store.getShellSnapshot(options).pipe(
          Effect.orDie,
          Effect.map((shell) => {
            for (const thread of [...shell.threads, ...shell.archivedThreads]) {
              decoded.push(thread.id);
            }
            return shell;
          }),
        ),
    };
    const active = overleafActiveThreads(threads, projects);
    const author = ThreadId.make("author");
    const assistant = ThreadId.make("assistant");
    const archived = ThreadId.make("archived");
    for (const threadId of [author, assistant, archived, ThreadId.make("idle")]) {
      yield* store.apply(
        threadCreatedEvent(
          `create:${threadId}`,
          makeThread(threadId, now, {
            projectId,
            archivedAt: threadId === archived ? now : null,
            ...(threadId === assistant
              ? {
                  worktreePath: "/worktree",
                  lineage: {
                    rootThreadId: author,
                    parentThreadId: author,
                    relationshipToParent: "subagent",
                  },
                }
              : {}),
          }),
        ),
      );
    }
    assert.deepEqual(yield* active, []);
    assert.deepEqual(decoded, []);
    for (const threadId of [author, archived]) {
      yield* store.apply(
        runEvent(
          `run:${threadId}`,
          "run.created",
          makeRun(threadId, RunId.make(threadId), now, { status: "running" }),
        ),
      );
    }
    yield* store.apply(
      runEvent("finished", "run.created", makeRun(assistant, RunId.make("finished"), now)),
    );
    yield* store.apply(
      providerThreadUpdatedEvent(
        "task",
        makeProviderThread(assistant, ProviderThreadId.make("provider"), now, {
          pendingBackgroundTasks: [{ taskId: "shell", kind: "command" }],
        }),
      ),
    );
    assert.deepEqual(yield* active, [
      {
        threadId: assistant,
        title: "Thread assistant",
        checkoutPath: "/worktree",
        parentThreadId: author,
        subagent: true,
      },
      {
        threadId: author,
        title: "Thread author",
        checkoutPath: "/project",
        parentThreadId: null,
        subagent: false,
      },
    ]);
    assert.sameMembers(decoded, [author, assistant]);
    const unavailable = overleafActiveThreads(threads, {
      snapshot: Effect.fail(
        new ProjectOperationError({ operation: "list-projects", cause: "offline" }),
      ),
    });
    assert.isNull(yield* unavailable);
  }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provide(Sqlite.layerMemory)))),
);
