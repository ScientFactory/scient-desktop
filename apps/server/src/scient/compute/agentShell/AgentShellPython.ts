import { ComputeLanguageId } from "@scientfactory/compute";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ServerConfig } from "../../../config.ts";
import { ProjectStoreV2 } from "../../../orchestration-v2/ProjectStore.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { WorkspaceAuthorityProjection } from "../../projectScope/WorkspaceAuthorityProjection.ts";
import { ScientificRunServices } from "../../analysis/ScientificRunServices.ts";
import { materialize, writeIfChanged } from "./AgentShellHostEnvironment.ts";
import {
  AGENT_SHELL_RUNS_KEPT,
  agentShellBootstrap,
  agentShellLayout,
  agentShellRoutesFile,
  agentShellSupported,
  isAgentShellRunFile,
  type AgentShellProjectRoute,
} from "./agentShellFiles.ts";

const PYTHON = ComputeLanguageId.make("python");
const REFRESH_EVERY = Duration.minutes(5);
const INSPECT_WITHIN = Duration.seconds(20);
const LOCATE_WITHIN = Duration.seconds(5);

const selectedPython = (
  languages: ReadonlyArray<{
    readonly descriptor: { readonly languageId: string };
    readonly selection?: { readonly executable: string | null };
  }>,
) =>
  languages.find((language) => language.descriptor.languageId === PYTHON)?.selection?.executable ??
  null;

/**
 * Keeps `routes.json` and `bootstrap` in step with Compute's choices and the setting: at start, on
 * each settings change, and every few minutes for new projects and environments. Turning the
 * setting off removes `bootstrap`, so the shims step aside at once in agents still running.
 */
export const layerRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    if (!agentShellSupported(yield* HostProcess.Platform)) return;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const settings = yield* ServerSettingsService;
    const projects = yield* ProjectStoreV2;
    const authority = yield* WorkspaceAuthorityProjection;
    const { computeGateway } = yield* ScientificRunServices;
    const layout = agentShellLayout((yield* ServerConfig).computeDir);

    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const locating = new Map<string, Deferred.Deferred<string | null>>();
    /**
     * Where a project folder really is, or null. Asked in a process of its own, before Scient reads
     * the folder: on a network drive that went away, a lookup here would hold one of the server's
     * few file workers for good. A folder still not answering is not asked about again.
     */
    const locate = Effect.fn("AgentShellPython.locate")(function* (root: string) {
      let answer = locating.get(root);
      if (answer === undefined) {
        const asked = yield* Deferred.make<string | null>();
        locating.set(root, asked);
        yield* spawner
          .string(
            ChildProcess.make("/bin/sh", ["-c", 'cd -- "$1" && exec /bin/pwd -P', "sh", root]),
          )
          .pipe(
            Effect.map((output) => output.replace(/\n$/u, "") || null),
            Effect.orElseSucceed(() => null),
            Effect.flatMap((found) => Deferred.succeed(asked, found)),
            Effect.ensuring(Effect.sync(() => locating.delete(root))),
            // Not tied to this layer, whose end would wait for a process that cannot be stopped.
            Effect.forkDetach,
          );
        answer = asked;
      }
      return yield* Deferred.await(answer).pipe(
        Effect.timeoutOption(LOCATE_WITHIN),
        Effect.map(Option.getOrNull),
      );
    });

    const inspect = (cwd: string | null) =>
      // Without `refresh` Compute answers from its last look and looks again afterwards, so a new
      // .venv would take two rounds to arrive.
      computeGateway.inspectRuntimes({ cwd, refresh: true, languageIds: [PYTHON] }).pipe(
        Effect.timeout(INSPECT_WITHIN),
        Effect.map((result) => selectedPython(result.languages)),
        Effect.orElseSucceed(() => null),
      );

    const prune = Effect.fn("AgentShellPython.prune")(function* () {
      const folders = yield* fs.readDirectory(layout.runs).pipe(Effect.orElseSucceed(() => []));
      for (const folder of folders) {
        const journal = path.join(layout.runs, folder);
        const names = (yield* fs.readDirectory(journal).pipe(Effect.orElseSucceed(() => [])))
          .filter(isAgentShellRunFile)
          .toSorted();
        for (const name of names.slice(0, Math.max(0, names.length - AGENT_SHELL_RUNS_KEPT)))
          yield* fs.remove(path.join(journal, name)).pipe(Effect.ignore);
      }
    });

    const enabled = settings.getSettings.pipe(
      Effect.map((current) => current.scientificComputing.agentShellPython === true),
    );

    const turnOff = Effect.fn("AgentShellPython.turnOff")(function* () {
      // Never turned on: leave no trace in the profile.
      if (!(yield* fs.exists(layout.root))) return;
      yield* fs.remove(layout.bootstrap).pipe(Effect.ignore);
      yield* writeFileStringAtomically({
        filePath: layout.routes,
        contents: agentShellRoutesFile({
          enabled: false,
          defaultPython: null,
          projects: [],
          layout,
        }),
      });
    });

    const refresh = Effect.fn("AgentShellPython.refresh")(function* () {
      if (!(yield* enabled)) return yield* turnOff();
      yield* materialize(layout);
      const defaultPython = yield* inspect(null);
      const shells = yield* projects.listShells();
      const active = new Set(shells.filter((shell) => !shell.archivedAt).map((shell) => shell.id));
      // Several chats can share one worktree. Inspect its own environment only once.
      const roots = new Map<string, { id: string; workspaceRoot: string }>();
      for (const { projectId, workspaceRoot } of yield* authority.listRegisteredRoots()) {
        if (active.has(projectId)) roots.set(workspaceRoot, { id: projectId, workspaceRoot });
      }
      const routes: ReadonlyArray<AgentShellProjectRoute> = yield* Effect.forEach(
        roots.values(),
        (shell) =>
          locate(shell.workspaceRoot).pipe(
            Effect.flatMap((root) =>
              root === null
                ? Effect.succeed({ root: shell.workspaceRoot, python: null })
                : inspect(shell.workspaceRoot).pipe(Effect.map((python) => ({ root, python }))),
            ),
            Effect.map((route) => ({ projectId: shell.id, ...route })),
          ),
        { concurrency: 2 },
      );
      // Looking through the projects can take a while, and the setting may have changed meanwhile.
      if (!(yield* enabled)) return yield* turnOff();
      yield* writeFileStringAtomically({
        filePath: layout.routes,
        contents: agentShellRoutesFile({
          enabled: true,
          defaultPython,
          projects: routes,
          layout,
        }),
      });
      const bootstrap = agentShellBootstrap(defaultPython, routes);
      if (bootstrap === null) yield* fs.remove(layout.bootstrap).pipe(Effect.ignore);
      else yield* writeIfChanged(layout.bootstrap, bootstrap, 0o644);
      yield* prune();
    });

    // The timer and settings changes both refresh, one at a time.
    const serial = yield* Semaphore.make(1);
    const refreshLogged = refresh().pipe(
      serial.withPermit,
      Effect.catchCause((cause) =>
        Effect.logWarning("Agent shell Python routes not refreshed", cause),
      ),
    );
    yield* refreshLogged.pipe(Effect.repeat(Schedule.spaced(REFRESH_EVERY)), Effect.forkScoped);
    /** Runs `action` for each change to Compute's settings, compared by value. */
    const onChange = <R>(action: Effect.Effect<void, never, R>) =>
      settings.subscribeChanges.pipe(
        Effect.flatMap((changes) =>
          Stream.runForEach(
            changes.pipe(
              Stream.map((next) => JSON.stringify(next.scientificComputing)),
              Stream.changes,
            ),
            () => action,
          ),
        ),
        Effect.scoped,
        Effect.forkScoped,
      );
    yield* onChange(refreshLogged);
    // Turning off does not wait for a refresh that is still looking through the projects.
    yield* onChange(
      enabled.pipe(
        Effect.flatMap((on) => (on ? Effect.void : turnOff())),
        Effect.catchCause((cause) =>
          Effect.logWarning("Agent shell Python was not turned off", cause),
        ),
      ),
    );
  }),
);
