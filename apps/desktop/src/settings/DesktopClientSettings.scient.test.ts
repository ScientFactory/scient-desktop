import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopClientSettings from "./DesktopClientSettings.ts";

const clientSettings: ClientSettings = {
  ...DEFAULT_CLIENT_SETTINGS,
  notificationMode: "notifications-and-sound",
  inAppNotificationsEnabled: true,
  appearanceContrast: 100,
  browserDefaultViewport: { _tag: "preset", width: 1024, height: 600, presetId: "nest-hub" },
  browserDefaultZoomFactor: 1.25,
  browserDefaultAppearance: "dark",
  browserRecordingFrameRate: 60,
  browserLinkTarget: "app",
  sideThreadOpenTarget: "main",
  browserAutoShowFloatingPreview: false,
  browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
  browserDefaultProfileId: "work",
  confirmQuit: "double-click",
  confirmThreadArchive: true,
  confirmThreadDelete: false,
  contentDirection: "auto",
  confirmThreadUnpin: false,
  diffFilesCollapsed: true,
  diffIgnoreWhitespace: true,
  diffLayout: "stacked",
  environmentIdentificationMode: "artwork",
  favorites: [],
  fontFamilyCode: "",
  fontFamilyComposer: "",
  fontFamilySans: "",
  fontFamilyTerminal: "",
  fontSizeCode: 15,
  fontSizeInterface: 18,
  fontWeightInterface: 500,
  fontSizePrompt: 16,
  fontSizeTerminal: 14,
  fontSmoothing: true,
  glassOpacity: 80,
  onboardingCompletedAt: null,
  panelAnimationDurationMs: 0,
  showSkillsInSlashMenu: true,
  proactivePanelsEnabled: true,
  providerModelPreferences: {},
  sidebarProjectGroupingMode: "repository_path",
  sidebarProjectGroupingOverrides: {
    "environment-1:/tmp/project-a": "separate",
  },
  sidebarProjectSortOrder: "manual",
  sidebarThreadSortOrder: "created_at",
  boringSidebarEnabled: false,
  boringSidebarMultilineRows: false,
  threadDetailsUsageEnabled: false,
  threadDetailsItems: {},
  threadDetailsOrder: [],
  sidebarRowLayout: {},
  sidebarWorkingShelfEnabled: false,
  loadBalancingEnabled: false,
  loadBalancingWeights: { "environment-1": 75, "environment-2": 0 },
  pullRequestMergeMethodOverrides: {},
  timestampFormat: "24-hour",
  voiceLanguagePreference: "auto",
  voiceTranscriptCorrectionEnabled: false,
  wordWrap: true,
};
function layer(baseDir: string) {
  const layerEnvironment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: baseDir,
    platform: "darwin",
    processArch: "x64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        DesktopConfig.layerTest({ SCIENT_NEXT_HOME: baseDir }),
      ),
    ),
  );

  return DesktopClientSettings.layer.pipe(
    Layer.provideMerge(layerEnvironment),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
}

const withClientSettings = <A, E, R>(
  effect: Effect.Effect<A, E, R | DesktopClientSettings.DesktopClientSettings>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-desktop-client-settings-test-",
    });
    return yield* effect.pipe(Effect.provide(layer(baseDir)));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

describe("Scient DesktopClientSettings resets", () => {
  it.effect("returns contrast saved before the reset to 100 once, then keeps a later choice", () =>
    withClientSettings(
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const settings = yield* DesktopClientSettings.DesktopClientSettings;
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(
          environment.clientSettingsPath,
          '{"appearanceContrast":120}\n',
        );
        assert.equal(Option.getOrThrow(yield* settings.get).appearanceContrast, 100);

        yield* settings.set({ ...clientSettings, appearanceContrast: 130 });
        assert.equal(Option.getOrThrow(yield* settings.get).appearanceContrast, 130);
      }),
    ),
  );

  it.effect(
    "returns the old default dictation engine to auto once, then keeps a later choice",
    () =>
      withClientSettings(
        Effect.gen(function* () {
          const environment = yield* DesktopEnvironment.DesktopEnvironment;
          const fileSystem = yield* FileSystem.FileSystem;
          const settings = yield* DesktopClientSettings.DesktopClientSettings;
          yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
          yield* fileSystem.writeFileString(
            environment.clientSettingsPath,
            '{"voiceDictationEngine":"local"}\n',
          );
          yield* fileSystem.writeFileString(
            `${environment.stateDir}/client-settings-resets`,
            "1\n",
          );
          assert.equal(Option.getOrThrow(yield* settings.get).voiceDictationEngine, "auto");

          yield* settings.set({ ...clientSettings, voiceDictationEngine: "local" });
          assert.equal(Option.getOrThrow(yield* settings.get).voiceDictationEngine, "local");
        }),
      ),
  );

  it.effect("keeps ChatGPT dictation chosen before the engine reset", () =>
    withClientSettings(
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const settings = yield* DesktopClientSettings.DesktopClientSettings;
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(
          environment.clientSettingsPath,
          '{"voiceDictationEngine":"chatgpt"}\n',
        );
        assert.equal(Option.getOrThrow(yield* settings.get).voiceDictationEngine, "chatgpt");
      }),
    ),
  );

  it.effect(
    "returns font sizes saved before the size reset to the defaults once, then keeps a later choice",
    () =>
      withClientSettings(
        Effect.gen(function* () {
          const environment = yield* DesktopEnvironment.DesktopEnvironment;
          const fileSystem = yield* FileSystem.FileSystem;
          const settings = yield* DesktopClientSettings.DesktopClientSettings;
          yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
          yield* fileSystem.writeFileString(
            environment.clientSettingsPath,
            '{"fontSizeInterface":17,"fontSizePrompt":18,"fontSizeCode":15,"fontSizeTerminal":12}\n',
          );
          yield* fileSystem.writeFileString(
            `${environment.stateDir}/client-settings-resets`,
            "2\n",
          );
          const reset = Option.getOrThrow(yield* settings.get);
          assert.equal(reset.fontSizeInterface, 15);
          assert.equal(reset.fontSizePrompt, 16);
          assert.equal(reset.fontSizeCode, 14);
          assert.equal(reset.fontSizeTerminal, 14);

          yield* settings.set({ ...clientSettings, fontSizeInterface: 17, fontSizeCode: 16 });
          const kept = Option.getOrThrow(yield* settings.get);
          assert.equal(kept.fontSizeInterface, 17);
          assert.equal(kept.fontSizeCode, 16);
        }),
      ),
  );
});
