import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerSettingsError } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { deriveProviderInstanceConfigMap } from "../provider/ProviderInstanceRegistryHydration.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "./Manager.ts";

// A failed secret read must not leak the secret's name or the settings error into the message.
it.effect("preserves the settings failure when provider environment resolution fails", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const providerInstanceId = ProviderInstanceId.make("codex_work");
    const settingsCause = new Error("secret store read failed");
    const settingsError = new ServerSettingsError({
      settingsPath: "/test/settings.json",
      operation: "read-secret",
      providerInstanceId,
      environmentVariable: "OPENROUTER_API_KEY",
      cause: settingsCause,
    });
    const serverSettings = ServerSettings.ServerSettingsService.of({
      start: Effect.void,
      ready: Effect.void,
      getSettings: Effect.fail(settingsError),
      updateSettings: () => Effect.fail(settingsError),
      updateProviderInstance: () => Effect.fail(settingsError),
      updateProjectMcpServer: () => Effect.fail(settingsError),
      updateProjectSettingsOverrides: () => Effect.fail(settingsError),
      withThreadSectionCatalog: () => Effect.die("unused in this fixture"),
      hasLegacyAntigravityHistory: () => Effect.die("Unexpected Antigravity history read"),
      withSettingsSnapshot: () => Effect.fail(settingsError),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.succeed(Stream.empty),
    });

    const error = yield* TerminalManager.resolveProviderInstanceTerminalEnvironment({
      deriveProviderInstanceConfigMap,
      serverSettings,
      path,
      rawProviderInstanceId: providerInstanceId,
      env: undefined,
    }).pipe(Effect.flip);

    expect(error).toMatchObject({
      _tag: "TerminalProviderEnvironmentError",
      providerInstanceId,
    });
    expect(error.cause).toBe(settingsError);
    expect(error.message).not.toContain(settingsError.message);
    expect(error.message).not.toContain("OPENROUTER_API_KEY");
  }).pipe(Effect.provide(NodeServices.layer)),
);
