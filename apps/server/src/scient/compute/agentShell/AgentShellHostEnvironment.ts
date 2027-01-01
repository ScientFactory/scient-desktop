import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../../config.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { agentShellLauncherSource } from "./agentShellLauncher.ts";
import {
  agentShellLayout,
  agentShellShimFiles,
  agentShellSupported,
  withAgentShellPath,
  type AgentShellLayout,
} from "./agentShellFiles.ts";

/** Writes a file only when its contents differ, so a running shim is never replaced needlessly. */
export const writeIfChanged = Effect.fn("AgentShellPython.writeIfChanged")(function* (
  filePath: string,
  contents: string,
  mode: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const current = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => null));
  if (current === contents) return;
  yield* writeFileStringAtomically({ filePath, contents, mode });
});

export const materialize = Effect.fn("AgentShellPython.materialize")(function* (
  layout: AgentShellLayout,
) {
  const path = yield* Path.Path;
  yield* writeIfChanged(layout.launcher, agentShellLauncherSource, 0o644);
  for (const file of agentShellShimFiles(layout))
    yield* writeIfChanged(
      path.join(layout.bin, file.name),
      file.contents,
      file.executable ? 0o755 : 0o644,
    );
});

const RoutesSwitch = Schema.fromJsonString(Schema.Struct({ enabled: Schema.Boolean }));
const decodeRoutesSwitch = Schema.decodeEffect(RoutesSwitch);

/** Whether routes on disk say the setting was turned off. Before the first ones it is still on. */
const turnedOff = (fs: FileSystem.FileSystem, routes: string) =>
  fs.readFileString(routes).pipe(
    Effect.flatMap(decodeRoutesSwitch),
    Effect.map(({ enabled }) => !enabled),
    Effect.orElseSucceed(() => false),
  );

/**
 * The provider host environment, with the shim folder first on PATH when the setting is on at
 * startup. Never fails: anything that goes wrong leaves agents with the environment they had.
 */
export const agentShellHostEnvironment = Effect.fn("AgentShellPython.hostEnvironment")(
  function* (environment: NodeJS.ProcessEnv) {
    if (!agentShellSupported(yield* HostProcess.Platform)) return environment;
    const settings = yield* ServerSettingsService;
    const current = yield* settings.getSettings;
    if (current.scientificComputing.agentShellPython !== true) return environment;
    const layout = agentShellLayout((yield* ServerConfig).computeDir);
    yield* materialize(layout);
    const fs = yield* FileSystem.FileSystem;
    // Left from when the setting was last turned off.
    if (yield* turnedOff(fs, layout.routes)) yield* fs.remove(layout.routes);
    return withAgentShellPath(environment, layout.bin);
  },
  (effect, environment) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Agent shell Python is unavailable", cause).pipe(Effect.as(environment)),
      ),
    ),
);
