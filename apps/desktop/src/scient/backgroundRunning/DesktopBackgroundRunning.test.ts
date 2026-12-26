import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { vi } from "vite-plus/test";

const icons = vi.hoisted(
  () =>
    new Set<{
      open: () => void;
      quit: () => void;
    }>(),
);

vi.mock("electron", () => ({
  Tray: class {
    open = () => {};
    quit = () => {};
    constructor() {
      icons.add(this);
    }
    destroy() {
      icons.delete(this);
    }
    setToolTip() {}
    setContextMenu(menu: readonly [{ click: () => void }, unknown, { click: () => void }]) {
      this.open = menu[0].click;
      this.quit = menu[2].click;
    }
    on(_event: string, activate: () => void) {
      this.open = activate;
    }
  },
  Menu: { buildFromTemplate: (menu: unknown) => menu },
  nativeImage: { createFromPath: () => ({ resize: () => ({ isEmpty: () => false }) }) },
}));

import * as DesktopAssets from "../../app/DesktopAssets.ts";
import * as DesktopTray from "../../window/DesktopTray.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopState from "../../app/DesktopState.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import type * as DesktopUpdateFacts from "../updateOutcomes/DesktopUpdateFacts.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as DesktopBackgroundDefault from "./DesktopBackgroundDefault.ts";
import * as DesktopBackgroundFacts from "./DesktopBackgroundFacts.ts";
import * as DesktopBackgroundRunning from "./DesktopBackgroundRunning.ts";

interface Scenario {
  readonly platform?: NodeJS.Platform;
  /** The stored choice; `null` is nothing stored. Defaults to on. */
  readonly keepRunningInBackground?: boolean | null;
  /** Whether a Linux desktop has a tray area. Defaults to none. */
  readonly linuxTrayHost?: boolean;
  readonly missingIcon?: boolean;
}

interface RecordedFact {
  readonly name: string;
  readonly properties: DesktopUpdateFacts.DesktopUpdateFactProperties;
}

const setup = Effect.fn("test.setup")(function* (scenario: Scenario = {}) {
  const platform = scenario.platform ?? "win32";
  const enabledByDefault = DesktopBackgroundDefault.enabledByDefault(
    platform,
    scenario.linuxTrayHost ?? false,
  );
  assert.equal(icons.size, 0);
  const recorded: Array<RecordedFact> = [];
  const appListeners = new Map<string, (...args: ReadonlyArray<unknown>) => void>();
  const activations = yield* Ref.make<ReadonlyArray<DesktopBackgroundFacts.ReturnVia>>([]);
  const activated = yield* Deferred.make<void>();
  const quitRequested = yield* Deferred.make<void>();
  const context = yield* Layer.build(
    DesktopTray.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.mock(DesktopAssets.DesktopAssets, {
            iconPaths: Effect.succeed({
              ico: scenario.missingIcon ? Option.none() : Option.some("tray.ico"),
              icns: Option.none(),
              png: Option.some("tray.png"),
            }),
          }),
          Layer.mock(ElectronWindow.ElectronWindow, { currentMainOrFirst: Effect.succeedNone }),
          DesktopAppSettings.layerTest({
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            keepRunningInBackground:
              scenario.keepRunningInBackground === undefined
                ? true
                : scenario.keepRunningInBackground,
          }),
          DesktopState.layer,
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            platform,
            displayName: "Scient",
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
          DesktopBackgroundDefault.layerTest(enabledByDefault),
          Layer.effect(
            DesktopBackgroundFacts.DesktopBackgroundFacts,
            DesktopBackgroundFacts.make({
              platform,
              enabledByDefault,
              record: (name, properties) =>
                Effect.sync(() => void recorded.push({ name, properties })),
            }),
          ),
          Layer.mock(DesktopWindow.DesktopWindow, {
            activate: Effect.gen(function* () {
              const via = yield* DesktopBackgroundFacts.CurrentReturnVia;
              yield* Ref.update(activations, (vias) => [...vias, via]);
              yield* Deferred.succeed(activated, undefined);
            }),
          }),
          Layer.mock(ElectronApp.ElectronApp, {
            quit: Deferred.succeed(quitRequested, undefined).pipe(Effect.asVoid),
            on: (eventName, listener) =>
              Effect.sync(() => {
                appListeners.set(eventName, listener as (...args: ReadonlyArray<unknown>) => void);
              }),
          }),
        ),
      ),
    ),
  );
  const provide = Effect.provideContext(context);
  const tray = yield* provide(DesktopTray.DesktopTray);
  yield* tray.initialize;
  return {
    setEnabled: (enabled: boolean) =>
      provide(DesktopBackgroundRunning.setKeepRunningInBackground.handler(enabled)),
    state: yield* provide(DesktopState.DesktopState),
    settings: yield* provide(DesktopAppSettings.DesktopAppSettings),
    facts: yield* provide(DesktopBackgroundFacts.DesktopBackgroundFacts),
    recorded,
    appListeners,
    activations,
    activated,
    quitRequested,
    /** What the Settings switch reads through IPC. */
    readSwitch: provide(
      DesktopBackgroundRunning.getKeepRunningInBackground.handler({} as Electron.IpcMainEvent),
    ),
  };
});

const events = (recorded: ReadonlyArray<RecordedFact>) =>
  recorded.filter((fact) => fact.name === "app.background.event").map((fact) => fact.properties);

describe("DesktopBackgroundRunning", () => {
  it.effect(
    "the switch saves the choice for the next start; the tray stays as this start applied it",
    () =>
      Effect.gen(function* () {
        const harness = yield* setup();
        assert.equal(icons.size, 1);
        yield* harness.setEnabled(false);
        assert.isFalse((yield* harness.settings.get).keepRunningInBackground);
        assert.isFalse(yield* harness.readSwitch);
        // The backend this start launched still defers its keychain, so window closing and the tray
        // keep this start's behaviour.
        assert.equal(icons.size, 1);
        assert.isTrue(yield* Ref.get(harness.state.backgroundRunningInEffect));
        yield* harness.setEnabled(true);
        assert.isTrue((yield* harness.settings.get).keepRunningInBackground);
        assert.equal(icons.size, 1);
        // Saving the value already stored is no change.
        yield* harness.setEnabled(true);
        assert.deepEqual(events(harness.recorded), [
          { kind: "setting-changed", platform: "windows", enabled: false, previousSetBy: "person" },
          { kind: "setting-changed", platform: "windows", enabled: true, previousSetBy: "person" },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { platform: "win32", linuxTrayHost: false, enabled: true },
    { platform: "darwin", linuxTrayHost: false, enabled: true },
    { platform: "linux", linuxTrayHost: true, enabled: true },
    { platform: "linux", linuxTrayHost: false, enabled: false },
  ] satisfies ReadonlyArray<{
    platform: NodeJS.Platform;
    linuxTrayHost: boolean;
    enabled: boolean;
  }>)(
    "with no choice stored, the switch, the tray and the summary follow this computer's default: %o",
    ({ platform, linuxTrayHost, enabled }) =>
      Effect.gen(function* () {
        const harness = yield* setup({ platform, linuxTrayHost, keepRunningInBackground: null });
        assert.strictEqual(yield* harness.readSwitch, enabled);
        assert.strictEqual(yield* Ref.get(harness.state.backgroundRunningInEffect), enabled);
        // macOS has the Dock instead of a tray.
        assert.strictEqual(icons.size === 1, enabled && platform !== "darwin");
        const summary = harness.recorded.find((fact) => fact.name === "app.background.summary");
        assert.deepInclude(summary?.properties, { reason: "launch", enabled, setBy: "default" });
      }).pipe(Effect.scoped),
  );

  it.effect("a saved off choice wins over the Windows default", () =>
    Effect.gen(function* () {
      const harness = yield* setup({ keepRunningInBackground: false });
      assert.isFalse(yield* harness.readSwitch);
      assert.isFalse(yield* Ref.get(harness.state.backgroundRunningInEffect));
      assert.isFalse(yield* Ref.get(harness.state.closeToTray));
      assert.equal(icons.size, 0);
    }).pipe(Effect.scoped),
  );

  it.effect("a missing icon leaves close-to-tray off without changing the saved choice", () =>
    Effect.gen(function* () {
      const harness = yield* setup({ missingIcon: true });
      assert.isTrue(yield* harness.readSwitch);
      assert.isFalse(yield* Ref.get(harness.state.closeToTray));
      assert.equal(icons.size, 0);
      assert.deepEqual(events(harness.recorded), [
        { kind: "tray-failed", platform: "windows", reason: "no-icon" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("the tray opens Scient and quits it completely, and says it was the tray", () =>
    Effect.gen(function* () {
      const { activated, activations, quitRequested, facts, recorded } = yield* setup();
      const [tray] = icons;
      assert.isDefined(tray);
      tray?.open();
      yield* Deferred.await(activated);
      assert.deepEqual(yield* Ref.get(activations), ["tray"]);
      yield* facts.windowlessStarted;
      tray?.quit();
      yield* Deferred.await(quitRequested);
      yield* facts.quitDecided(yield* facts.quitStarted, "none");
      assert.deepEqual(events(recorded), [
        {
          kind: "quit",
          platform: "windows",
          via: "tray",
          quitPrompt: "none",
          windowlessBucket: "under-1m",
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("launching Scient again opens a window when none is open, as a second launch", () =>
    Effect.gen(function* () {
      const { appListeners, state, activated, activations } = yield* setup();
      yield* Ref.set(state.background, true);
      appListeners.get("second-instance")?.({}, ["/app/Scient"]);
      yield* Deferred.await(activated);
      assert.deepEqual(yield* Ref.get(activations), ["second-launch"]);
    }).pipe(Effect.scoped),
  );
});
