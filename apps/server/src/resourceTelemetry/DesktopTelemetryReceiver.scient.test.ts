import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vite-plus/test";
import { makeApplyDesktopShellEnvironmentSnapshot } from "./DesktopTelemetryReceiver.ts";
it.effect("does not reintroduce the owner's shell into the fresh profile after launch", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      SCIENT_DEV_FRESH_USER: "1",
      SCIENT_LOCAL_DEV_APP_MANAGED: "1",
      SCIENT_NEXT_DEVELOPMENT_STATE: "true",
      SCIENT_DEV_IDENTITY: "off",
      T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1",
    };
    yield* makeApplyDesktopShellEnvironmentSnapshot(
      env,
      "darwin",
    )({
      version: 1,
      type: "shellEnvironment",
      platform: "darwin",
      discovered: true,
      environment: { PATH: "/owner/bin", JAVA_HOME: "/owner/java" },
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.JAVA_HOME).toBeUndefined();
    expect(env.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING).toBeUndefined();
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);
