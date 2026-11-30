// @effect-diagnostics nodeBuiltinImport:off -- The save writes real watch files.
import * as NodeFSP from "node:fs/promises";

import { readLiteratureWatch } from "@scientfactory/scient-sources/literature-watch-store";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { afterEach, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../../config.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { literatureWatchTaskId } from "../../../scient/sources/literatureWatch/LiteratureWatchSchedule.ts";
import {
  literatureWatchFixture,
  literatureWatchTaskForTest,
  scheduledTasksForTest,
} from "../../../scient/sources/literatureWatch/LiteratureWatchSchedule.testkit.ts";
import { ScientSourcesBackend } from "../../../scient/sources/SourcesBackend.ts";
import { ScientLiteratureWatchToolkitHandlersLive } from "./handlers.ts";
import { ScientLiteratureWatchToolkit } from "./tools.ts";

const roots: Array<string> = [];
afterEach(() => Promise.all(roots.splice(0).map((root) => NodeFSP.rm(root, { recursive: true }))));

it.effect("keeps a watch turned off in Scheduled tasks off when chat edits it", () =>
  Effect.gen(function* () {
    const { stateDir, library, watchId } = yield* Effect.promise(() =>
      literatureWatchFixture(roots),
    );
    const scheduler = scheduledTasksForTest([
      literatureWatchTaskForTest(watchId, { enabled: false, everyDays: 7 }),
    ]);
    const saved = yield* Effect.gen(function* () {
      const toolkit = yield* ScientLiteratureWatchToolkit;
      return yield* toolkit
        .handle("scient_watch_save", {
          watchId,
          title: "Replay in sleep",
          request: "Hippocampal replay",
          queries: { arxiv: "abs:replay" },
          everyDays: 7,
        })
        .pipe(Stream.unwrap, Stream.runCollect);
    }).pipe(
      Effect.provide(ScientLiteratureWatchToolkitHandlersLive.pipe(Layer.provide(scheduler.layer))),
      Effect.provideService(
        AgentInvocationContext.AgentInvocationContext,
        AgentInvocationContext.AgentInvocationContext.of({
          environmentId: EnvironmentId.make("environment-watch"),
          threadId: ThreadId.make("thread-watch"),
          providerSessionId: "session-watch",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["sources:read", "sources:write"]),
          issuedAt: 1,
        }),
      ),
      Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]),
      Effect.provideService(ScientSourcesBackend, "library"),
      // Whole-Library tools never resolve a project.
      Effect.provide(Layer.mock(WorkspaceBindingResolver)({})),
    );
    expect(saved.at(-1)?.result).toMatchObject({ watchId, created: false });
    expect(scheduler.tasks.get(literatureWatchTaskId(watchId))).toMatchObject({
      title: "Literature watch: Replay in sleep",
      enabled: false,
    });
    expect(yield* Effect.promise(() => readLiteratureWatch(library, watchId))).toMatchObject({
      title: "Replay in sleep",
      paused: true,
    });
  }),
);
