import { ComputeLanguageId } from "@scientfactory/compute";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../../config.ts";
import { ProjectStoreV2 } from "../../../orchestration-v2/ProjectStore.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { ScientificRunServices } from "../../analysis/ScientificRunServices.ts";
import { materialize, writeIfChanged } from "./AgentShellHostEnvironment.ts";
import {
  AGENT_SHELL_RUNS_KEPT,
  agentShellBootstrap,
  agentShellLayout,
  agentShellRoutesFile,
  isAgentShellRunFile,
  type AgentShellProjectRoute,
} from "./agentShellFiles.ts";

const PYTHON = ComputeLanguageId.make("python");
const REFRESH_EVERY = Duration.minutes(5);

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
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const settings = yield* ServerSettingsService;
    const projects = yield* ProjectStoreV2;
    const { computeGateway } = yield* ScientificRunServices;
    const platform = yield* HostProcess.Platform;
    const layout = agentShellLayout((yield* ServerConfig).computeDir, platform);

    const inspect = (cwd: string | null) =>
      computeGateway.inspectRuntimes({ cwd, refresh: false, languageIds: [PYTHON] }).pipe(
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

    const refresh = Effect.fn("AgentShellPython.refresh")(function* () {
      const current = yield* settings.getSettings;
      const enabled = current.scientificComputing.agentShellPython === true;
      if (!enabled) {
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
            platform,
          }),
        });
        return;
      }
      yield* materialize(layout, platform);
      const defaultPython = yield* inspect(null);
      const shells = yield* projects.listShells();
      const routes: ReadonlyArray<AgentShellProjectRoute> = yield* Effect.forEach(
        shells.filter((shell) => !shell.archivedAt),
        (shell) =>
          inspect(shell.workspaceRoot).pipe(
            Effect.map((python) => ({
              projectId: shell.id,
              root: shell.workspaceRoot,
              python,
            })),
          ),
        { concurrency: 2 },
      );
      yield* writeFileStringAtomically({
        filePath: layout.routes,
        contents: agentShellRoutesFile({
          enabled,
          defaultPython,
          projects: routes,
          layout,
          platform,
        }),
      });
      const bootstrap = agentShellBootstrap(defaultPython, routes);
      if (bootstrap === null) yield* fs.remove(layout.bootstrap).pipe(Effect.ignore);
      // No trailing newline: cmd.exe's `set /p` keeps it otherwise.
      else yield* writeIfChanged(layout.bootstrap, bootstrap, 0o644);
      yield* prune();
    });

    // The timer and settings changes both refresh; one at a time, so the last write wins in order.
    const serial = yield* Semaphore.make(1);
    const refreshLogged = refresh().pipe(
      serial.withPermit,
      Effect.catchCause((cause) =>
        Effect.logWarning("Agent shell Python routes not refreshed", cause),
      ),
    );
    yield* refreshLogged.pipe(Effect.repeat(Schedule.spaced(REFRESH_EVERY)), Effect.forkScoped);
    yield* Effect.scoped(
      settings.subscribeChanges.pipe(
        Effect.flatMap((changes) =>
          Stream.runForEach(
            changes.pipe(
              // Interpreter choices and the setting both live here; compared by value.
              Stream.map((next) => JSON.stringify(next.scientificComputing)),
              Stream.changes,
            ),
            () => refreshLogged,
          ),
        ),
      ),
    ).pipe(Effect.forkScoped);
  }),
);
