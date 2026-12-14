import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopAppSettings from "./DesktopAppSettings.ts";

const DesktopSettingsPatch = Schema.Struct({
  linuxPasswordStore: Schema.optionalKey(
    Schema.Literals(["auto", "gnome-libsecret", "kwallet", "kwallet5", "kwallet6"]),
  ),
  mainWindowBounds: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        x: Schema.Number,
        y: Schema.Number,
        width: Schema.Number,
        height: Schema.Number,
      }),
    ),
  ),
  mainWindowMaximized: Schema.optionalKey(Schema.Boolean),
  mainWindowSizeIncreaseApplied: Schema.optionalKey(Schema.Boolean),
  mainWindowNearFullSizeApplied: Schema.optionalKey(Schema.Boolean),
  serverExposureMode: Schema.optionalKey(Schema.Literals(["local-only", "network-accessible"])),
  tailscaleServeEnabled: Schema.optionalKey(Schema.Boolean),
  tailscaleServePort: Schema.optionalKey(Schema.Number),
  updateChannel: Schema.optionalKey(Schema.Literals(["latest", "beta", "nightly"])),
  updateChannelConfiguredByUser: Schema.optionalKey(Schema.Boolean),
  wslBackendEnabled: Schema.optionalKey(Schema.Boolean),
  wslMode: Schema.optionalKey(Schema.Literals(["local", "wsl"])),
  wslDistro: Schema.optionalKey(Schema.NullOr(Schema.String)),
  voiceSelectedModelId: Schema.optionalKey(
    Schema.NullOr(
      Schema.Literals([
        "whisper-small-multilingual-q5_1",
        "whisper-medium-multilingual-q5_0",
        "whisper-large-v3-turbo-multilingual-q5_0",
      ]),
    ),
  ),
  wslOnly: Schema.optionalKey(Schema.Boolean),
});

const decodeDesktopSettingsPatch = Schema.decodeEffect(Schema.fromJsonString(DesktopSettingsPatch));
const encodeDesktopSettingsPatch = Schema.encodeEffect(Schema.fromJsonString(DesktopSettingsPatch));

function layerEnvironment(baseDir: string, appVersion = "0.0.17") {
  return DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: baseDir,
    platform: "darwin",
    processArch: "x64",
    appVersion,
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
}

const withSettings = <A, E, R>(
  effect: Effect.Effect<
    A,
    E,
    R | DesktopAppSettings.DesktopAppSettings | DesktopEnvironment.DesktopEnvironment
  >,
  options?: { readonly appVersion?: string },
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-desktop-settings-test-",
    });
    return yield* effect.pipe(
      Effect.provide(
        DesktopAppSettings.layer.pipe(
          Layer.provideMerge(layerEnvironment(baseDir, options?.appVersion)),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped);

function writeSettingsPatch(patch: typeof DesktopSettingsPatch.Type) {
  return Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const fileSystem = yield* FileSystem.FileSystem;
    const encoded = yield* encodeDesktopSettingsPatch(patch);
    yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
    yield* fileSystem.writeFileString(environment.desktopSettingsPath, `${encoded}\n`);
  });
}

describe("DesktopSettings (Scient)", () => {
  it.effect("defaults to automatic updates and persists the opt-out through other writes", () =>
    withSettings(
      Effect.gen(function* () {
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        assert.isTrue((yield* settings.load).automaticUpdates);
        yield* settings.setAutomaticUpdates(false);
        yield* settings.setKeepRunningInBackground(false);
        assert.isFalse((yield* settings.load).automaticUpdates);
        yield* settings.setAutomaticUpdates(true);
        assert.isTrue((yield* settings.load).automaticUpdates);
      }),
    ),
  );
  it.effect(
    "keeps the platform's background default until the person chooses, then their choice",
    () =>
      withSettings(
        Effect.gen(function* () {
          const settings = yield* DesktopAppSettings.DesktopAppSettings;
          const environment = yield* DesktopEnvironment.DesktopEnvironment;
          const fileSystem = yield* FileSystem.FileSystem;
          assert.isNull((yield* settings.load).keepRunningInBackground);
          // Turning it on matches macOS's default today, and is still kept as the person's choice.
          assert.isTrue((yield* settings.setKeepRunningInBackground(true)).changed);
          const stored = JSON.parse(
            yield* fileSystem.readFileString(environment.desktopSettingsPath),
          );
          assert.isTrue(stored.keepRunningInBackground);
          assert.isTrue((yield* settings.load).keepRunningInBackground);
          yield* settings.setKeepRunningInBackground(false);
          assert.isFalse((yield* settings.load).keepRunningInBackground);
        }),
      ),
  );

  it.effect(
    "defaults a direct Beta installation to Beta without overriding an explicit Stable preference",
    () =>
      withSettings(
        Effect.gen(function* () {
          const settings = yield* DesktopAppSettings.DesktopAppSettings;
          assert.equal((yield* settings.load).updateChannel, "beta");
          yield* settings.setUpdateChannel("latest");
          assert.equal((yield* settings.load).updateChannel, "latest");
        }),
        { appVersion: "0.6.23-beta.20261010.1" },
      ),
  );

  it.effect("keeps a migrated Nightly preference on Stable when a Beta installation reloads", () =>
    withSettings(
      Effect.gen(function* () {
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        yield* writeSettingsPatch({ updateChannel: "nightly", tailscaleServePort: 8443 });
        assert.equal((yield* settings.load).updateChannel, "latest");
        const reloaded = yield* settings.load;
        assert.equal(reloaded.updateChannel, "latest");
        assert.isTrue(reloaded.updateChannelConfiguredByUser);
        assert.equal(reloaded.tailscaleServePort, 8443);
      }),
      { appVersion: "0.6.23-beta.20261010.1" },
    ),
  );

  it.effect.each([
    { channel: "beta", first: "0.6.22", middle: "0.6.23-beta.20261010.1", last: "0.6.23" },
    {
      channel: "latest",
      first: "0.6.23-beta.20261010.1",
      middle: "0.6.23",
      last: "0.6.24-beta.20261010.1",
    },
  ] as const)("keeps explicit $channel across Stable and Beta build defaults", (scenario) =>
    withSettings(
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        yield* settings.load;
        yield* settings.setUpdateChannel(scenario.channel);

        for (const appVersion of [scenario.middle, scenario.last]) {
          yield* Effect.gen(function* () {
            const reopened = yield* DesktopAppSettings.DesktopAppSettings;
            assert.equal((yield* reopened.load).updateChannel, scenario.channel);
            // A normal settings write must retain a choice even when this build defaults to it.
            yield* reopened.setTailscaleServe({ enabled: true, port: Option.some(8443) });
            assert.isTrue((yield* reopened.get).updateChannelConfiguredByUser);
          }).pipe(
            Effect.provide(
              DesktopAppSettings.layer.pipe(
                Layer.provideMerge(layerEnvironment(environment.baseDir, appVersion)),
                Layer.provideMerge(NodeServices.layer),
              ),
            ),
          );
        }
      }),
      { appVersion: scenario.first },
    ),
  );

  it.effect("reads the legacy selected voice model for migration", () =>
    withSettings(
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const settings = yield* DesktopAppSettings.DesktopAppSettings;

        yield* writeSettingsPatch({
          voiceSelectedModelId: "whisper-large-v3-turbo-multilingual-q5_0",
        });
        assert.equal(
          (yield* settings.load).voiceSelectedModelId,
          "whisper-large-v3-turbo-multilingual-q5_0",
        );
        assert.include(
          yield* fileSystem.readFileString(environment.desktopSettingsPath),
          "whisper-large-v3-turbo-multilingual-q5_0",
        );

        assert.equal(
          (yield* settings.load).voiceSelectedModelId,
          "whisper-large-v3-turbo-multilingual-q5_0",
        );
      }),
    ),
  );

  it.effect("applies legacy window sizing once, then remembers later user resizing", () =>
    withSettings(
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        yield* writeSettingsPatch({
          mainWindowBounds: { x: 300, y: 150, width: 1000, height: 700 },
          mainWindowMaximized: true,
          serverExposureMode: "network-accessible",
        });

        assert.isFalse((yield* settings.load).mainWindowSizeIncreaseApplied);
        const increased = yield* settings.applyMainWindowSizeIncrease({
          x: 300,
          y: 150,
          width: 1280,
          height: 840,
        });
        assert.isTrue(increased.changed);
        assert.isTrue(increased.settings.mainWindowMaximized);
        assert.isTrue((yield* settings.load).mainWindowSizeIncreaseApplied);
        assert.isFalse(
          (yield* settings.applyMainWindowSizeIncrease({ x: 0, y: 0, width: 1600, height: 900 }))
            .changed,
        );

        yield* settings.setMainWindowBounds({ x: 80, y: 40, width: 900, height: 650 }, false);
        const reloaded = yield* settings.load;
        assert.deepEqual(reloaded.mainWindowBounds, { x: 80, y: 40, width: 900, height: 650 });
        assert.isFalse(reloaded.mainWindowMaximized);
        assert.isTrue(reloaded.mainWindowSizeIncreaseApplied);
        assert.equal(reloaded.serverExposureMode, "network-accessible");
        assert.isTrue(
          (yield* decodeDesktopSettingsPatch(
            yield* fileSystem.readFileString(environment.desktopSettingsPath),
          )).mainWindowSizeIncreaseApplied,
        );
      }),
    ),
  );

  it.effect("applies the near-full size once and persists its marker", () =>
    withSettings(
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        yield* writeSettingsPatch({
          mainWindowBounds: { x: 15, y: 39, width: 1698, height: 977 },
          mainWindowSizeIncreaseApplied: true,
        });
        assert.isFalse((yield* settings.load).mainWindowNearFullSizeApplied);

        const target = { x: 8, y: 33, width: 1712, height: 989 };
        assert.isTrue((yield* settings.applyMainWindowNearFullSize(target)).changed);
        assert.deepEqual((yield* settings.load).mainWindowBounds, target);
        assert.isTrue((yield* settings.get).mainWindowNearFullSizeApplied);
        assert.isFalse((yield* settings.applyMainWindowNearFullSize(null)).changed);
        assert.isTrue(
          (yield* decodeDesktopSettingsPatch(
            yield* fileSystem.readFileString(environment.desktopSettingsPath),
          )).mainWindowNearFullSizeApplied,
        );
      }),
    ),
  );

  it.effect("keeps legacy bounds and retries later when the one-time write fails", () =>
    withSettings(
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        const legacyBounds = { x: 70, y: 60, width: 1000, height: 700 };
        yield* writeSettingsPatch({ mainWindowBounds: legacyBounds });
        yield* settings.load;

        yield* fileSystem.remove(environment.desktopSettingsPath);
        yield* fileSystem.makeDirectory(environment.desktopSettingsPath);
        const failure = yield* settings
          .applyMainWindowSizeIncrease({ x: 70, y: 60, width: 1280, height: 840 })
          .pipe(Effect.flip);
        assert.instanceOf(failure, DesktopAppSettings.DesktopSettingsWriteError);
        assert.deepEqual((yield* settings.get).mainWindowBounds, legacyBounds);
        assert.isFalse((yield* settings.get).mainWindowSizeIncreaseApplied);
      }),
    ),
  );

  it.effect("removes legacy update channel overrides while preserving other settings", () =>
    withSettings(
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        yield* writeSettingsPatch({
          serverExposureMode: "network-accessible",
          updateChannel: "nightly",
        });

        assert.deepEqual(yield* settings.load, {
          linuxPasswordStore: "auto",
          localEnvironmentEnabled: true,
          mainWindowBounds: null,
          mainWindowMaximized: false,
          mainWindowSizeIncreaseApplied: false,
          mainWindowNearFullSizeApplied: false,
          serverExposureMode: "network-accessible",
          tailscaleServeEnabled: false,
          tailscaleServePort: 443,
          updateChannel: "latest",
          updateChannelConfiguredByUser: false,
          wslBackendEnabled: false,
          wslOnly: false,
          wslDistro: null,
          voiceSelectedModelId: null,
          keepRunningInBackground: null,
          automaticUpdates: true,
          customFrontend: null,
        } satisfies DesktopAppSettings.DesktopSettings);

        assert.deepEqual(
          yield* decodeDesktopSettingsPatch(
            yield* fileSystem.readFileString(environment.desktopSettingsPath),
          ),
          { serverExposureMode: "network-accessible" } satisfies typeof DesktopSettingsPatch.Type,
        );
      }),
      { appVersion: "0.0.17-nightly.20260415.1" },
    ),
  );
});
