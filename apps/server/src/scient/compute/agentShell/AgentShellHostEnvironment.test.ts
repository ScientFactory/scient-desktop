import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../../config.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import { agentShellCodexArgs, agentShellHostEnvironment } from "./AgentShellHostEnvironment.ts";
import { AGENT_SHELL_MARKER, agentShellLayout } from "./agentShellFiles.ts";

const HOST: NodeJS.ProcessEnv = { PATH: "/usr/bin", HOME: "/home/a" };

const prepared = (platform: NodeJS.Platform, agentShellPython?: boolean) =>
  Effect.gen(function* () {
    const environment = yield* agentShellHostEnvironment(HOST).pipe(
      Effect.provideService(HostProcess.Platform, platform),
    );
    const fs = yield* FileSystem.FileSystem;
    const layout = agentShellLayout((yield* ServerConfig.ServerConfig).computeDir);
    return { environment, layout, written: yield* fs.exists(layout.root) };
  }).pipe(
    Effect.provide(
      Layer.merge(
        ServerSettings.layerTest(
          agentShellPython === undefined
            ? {}
            : { scientificComputing: { schemaVersion: 1, languages: {}, agentShellPython } },
        ),
        ServerConfig.layerTest(process.cwd(), { prefix: "agent-shell-env-" }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );

describe("agent shell host environment", () => {
  it.effect("writes the shims and puts them first on PATH only when turned on", () =>
    Effect.gen(function* () {
      const on = yield* prepared("darwin", true);
      expect(on.written).toBe(true);
      expect(on.environment.PATH?.split(":").at(-1)).toBe("/usr/bin");
      expect(on.environment.PATH).toContain(on.layout.bin);
      expect(on.environment.HOME).toBe("/home/a");

      for (const setting of [undefined, false]) {
        const off = yield* prepared("darwin", setting);
        expect(off.environment).toBe(HOST);
        expect(off.written).toBe(false);
      }
    }),
  );

  it.effect("keeps Codex out of a login shell only while the shims are in use", () =>
    Effect.gen(function* () {
      const args = (PATH: string, files: Readonly<Record<string, string>>) =>
        agentShellCodexArgs(
          { PATH },
          FileSystem.makeNoop({
            exists: (path) => Effect.succeed(path in files),
            readFileString: (path) =>
              path in files ? Effect.succeed(files[path]!) : Effect.die("missing"),
          }),
        );
      const bin = "/state/agent-shell/bin";
      const shims = { [`${bin}/${AGENT_SHELL_MARKER}`]: "" };
      const routes = "/state/agent-shell/routes.json";
      const KEPT = ["-c", "allow_login_shell=false"];
      const path = `/codex:${bin}:/usr/bin`;
      expect(yield* args(path, { ...shims, [routes]: '{"enabled":true}' })).toEqual(KEPT);
      expect(yield* args(path, { ...shims, [routes]: '{"enabled":false}' })).toEqual([]);
      expect(yield* args(path, {})).toEqual([]);
      expect(yield* args("/usr/bin", shims)).toEqual([]);
    }),
  );

  it.effect("does nothing on Windows", () =>
    Effect.gen(function* () {
      const windows = yield* prepared("win32", true);
      expect(windows.environment).toBe(HOST);
      expect(windows.written).toBe(false);
    }),
  );
});
