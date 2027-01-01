import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../../config.ts";
import { ProjectStoreV2 } from "../../../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import { WorkspaceAuthorityProjection } from "../../projectScope/WorkspaceAuthorityProjection.ts";
import { ScientificRunServices } from "../../analysis/ScientificRunServices.ts";
import { layerRoutes } from "./AgentShellPython.ts";
import { agentShellLayout } from "./agentShellFiles.ts";

type Inspect = (cwd: string | null, refresh: boolean) => Effect.Effect<string | null>;

const answering = (locate: Effect.Effect<string>) =>
  ChildProcessSpawner.make(() => {
    const stdout = Stream.fromEffect(locate).pipe(Stream.encodeText);
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout,
        stderr: Stream.empty,
        all: stdout,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });

const withRoutes = <A, E>(
  workspaceRoot: string,
  /** Stands in for the process that says where the folder is; the real one when absent. */
  locate: Effect.Effect<string> | undefined,
  inspect: Inspect,
  body: Effect.Effect<
    A,
    E,
    FileSystem.FileSystem | ServerConfig.ServerConfig | ServerSettings.ServerSettingsService
  >,
  worktrees: ReadonlyArray<string> = [],
) => {
  const services = {
    computeGateway: {
      inspectRuntimes: (request: { readonly cwd: string | null; readonly refresh: boolean }) =>
        inspect(request.cwd, request.refresh).pipe(
          Effect.map((executable) => ({
            languages: [{ descriptor: { languageId: "python" }, selection: { executable } }],
          })),
        ),
    },
  } as unknown as ScientificRunServices["Service"];
  const projects = {
    listShells: () => Effect.succeed([{ id: "project-1", workspaceRoot }]),
  } as unknown as ProjectStoreV2["Service"];
  return body.pipe(
    Effect.provide(
      layerRoutes.pipe(
        Layer.provide(Layer.succeed(ScientificRunServices, services)),
        Layer.provide(Layer.succeed(ProjectStoreV2, projects)),
        Layer.provide(
          Layer.succeed(WorkspaceAuthorityProjection, {
            getProjectContext: () => Effect.succeedNone,
            getThreadContext: () => Effect.succeedNone,
            listRegisteredRoots: () =>
              Effect.succeed(
                [workspaceRoot, ...worktrees].map((root) => ({
                  projectId: ProjectId.make("project-1"),
                  workspaceRoot: root,
                  threadId: null,
                })),
              ),
          }),
        ),
        Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
        Layer.provide(
          locate === undefined
            ? NodeServices.layer
            : Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, answering(locate)),
        ),
        Layer.provideMerge(
          ServerSettings.layerTest({
            scientificComputing: { schemaVersion: 1, languages: {}, agentShellPython: true },
          }),
        ),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "agent-shell-routes-" }),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );
};

const state = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const layout = agentShellLayout((yield* ServerConfig.ServerConfig).computeDir);
  const read = (file: string) =>
    fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined));
  const routes = yield* read(layout.routes);
  return {
    bootstrap: yield* read(layout.bootstrap),
    routes: routes === undefined ? undefined : JSON.parse(routes),
  };
});

/** Waits for the files the layer writes in the background. */
const until = (reached: (now: Effect.Success<typeof state>) => boolean) =>
  state.pipe(Effect.repeat({ until: reached }), Effect.timeout("5 seconds"));

const turnOff = Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
  settings.updateSettings({ scientificComputing: { agentShellPython: false } }),
);

/** A project folder registered through a link, and where it really is. Windows has no `/bin/sh`. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const real = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "agent-shell-" }));
  if ((yield* HostProcess.Platform) === "win32")
    return { real, registered: real, locate: Effect.succeed(`${real}\n`) };
  const link = `${real}-link`;
  yield* Effect.acquireRelease(fs.symlink(real, link), () => fs.remove(link).pipe(Effect.ignore));
  return { real, registered: link, locate: undefined };
}).pipe(Effect.provide(NodeServices.layer));

describe("agent shell routes", () => {
  it.live("writes Compute's current choices, then steps aside when turned off", () =>
    Effect.gen(function* () {
      const refreshes: Array<boolean> = [];
      const { real, registered, locate } = yield* project;
      yield* withRoutes(
        registered,
        locate,
        (cwd, refresh) => {
          refreshes.push(refresh);
          return Effect.succeed(cwd === null ? "/usr/bin/python3" : "/chosen/python");
        },
        Effect.gen(function* () {
          const on = yield* until((now) => now.bootstrap !== undefined);
          expect(on.bootstrap).toBe("/usr/bin/python3");
          expect(on.routes).toMatchObject({
            enabled: true,
            default: { python: "/usr/bin/python3" },
            projects: [{ root: real, python: "/chosen/python" }],
          });
          // An answer from Compute's last look would miss a new .venv.
          expect(refreshes).not.toContain(false);

          yield* turnOff;
          const off = yield* until((now) => now.routes?.enabled === false);
          expect(off.bootstrap).toBeUndefined();
        }),
      );
    }),
  );

  it.live("inspects a sibling worktree once even when two threads use it", () =>
    Effect.gen(function* () {
      const { registered, locate } = yield* project;
      const other = yield* project;
      const inspected: Array<string | null> = [];
      yield* withRoutes(
        registered,
        locate,
        (cwd) => {
          inspected.push(cwd);
          return Effect.succeed("/usr/bin/python3");
        },
        until((now) => now.bootstrap !== undefined),
        [other.registered, other.registered],
      );
      expect(inspected.filter((cwd) => cwd === other.registered)).toHaveLength(1);
    }),
  );

  it.effect("neither reads nor keeps asking about a folder that stopped answering", () => {
    let asked = 0;
    const inspected: Array<string | null> = [];
    return withRoutes(
      "/gone/project",
      Effect.suspend(() => {
        asked += 1;
        return Effect.never;
      }),
      (cwd) => {
        inspected.push(cwd);
        return Effect.succeed("/usr/bin/python3");
      },
      Effect.gen(function* () {
        // Each look at the machine's own Python is one refresh.
        yield* state.pipe(
          Effect.tap(() => TestClock.adjust("1 minute")),
          Effect.repeat({ until: () => inspected.length >= 4 }),
        );
        expect(asked).toBe(1);
        expect(inspected).not.toContain("/gone/project");
        expect((yield* state).routes.projects).toMatchObject([
          { root: "/gone/project", python: null },
        ]);
      }),
    );
  });

  it.live("turns off while a project folder is not answering, and stays off", () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<void>();
      yield* withRoutes(
        "/work/a",
        Effect.succeed("/work/a\n"),
        (cwd) =>
          cwd === null
            ? Effect.succeed("/usr/bin/python3")
            : Deferred.succeed(asked, undefined).pipe(
                Effect.andThen(Deferred.await(answer)),
                Effect.as("/chosen/python"),
              ),
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const layout = agentShellLayout((yield* ServerConfig.ServerConfig).computeDir);
          yield* Deferred.await(asked);
          // As left by the refresh before this one.
          yield* fs.writeFileString(layout.bootstrap, "/usr/bin/python3");
          yield* turnOff;
          yield* until((now) => now.bootstrap === undefined && now.routes?.enabled === false);
          yield* Deferred.succeed(answer, undefined);
          // The refresh that was waiting must not publish what it found, even briefly.
          const published = yield* state.pipe(
            Effect.repeat({
              until: (now) => now.bootstrap !== undefined || now.routes?.enabled === true,
            }),
            Effect.timeoutOption("300 millis"),
          );
          expect(Option.isNone(published)).toBe(true);
        }),
      );
    }),
  );
});
