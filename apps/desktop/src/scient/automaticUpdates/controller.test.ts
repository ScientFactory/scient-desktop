// SCIENT-OWNED: use the production coordinator, clock and update pipeline with a fake installer.
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import { ElectronUpdaterPrepareUpdateError } from "../../electron/ElectronUpdater.ts";
import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { UPDATE_NOTICE } from "../../ipc/channels.ts";
import { DesktopState } from "../../app/DesktopState.ts";
import { DesktopAppSettings } from "../../settings/DesktopAppSettings.ts";
import { DesktopUpdates } from "../../updates/DesktopUpdates.ts";
import { DesktopUpdateFacts } from "../updateOutcomes/DesktopUpdateFacts.ts";
import { makeHarness } from "../../updates/updatesTestHarness.ts";
import { startAutomaticUpdates } from "./controller.ts";

it.effect("only a downloaded version starts the idle countdown, and returning cancels it", () => {
  let idle = 3600;
  let checks = 0;
  const harness = makeHarness({ idleSeconds: () => idle });
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates;
      yield* updates.configure;
      yield* startAutomaticUpdates(
        Effect.sync(() => {
          checks++;
          return true;
        }),
      );
      yield* TestClock.adjust("5 minutes");
      assert.equal(checks, 0);
      const { changes } = yield* updates.subscribe;
      harness.emit("update-downloaded", { version: "1.2.4" });
      yield* Stream.runHead(changes);
      yield* TestClock.adjust("24 minutes");
      assert.equal(checks, 0);
      yield* TestClock.adjust("89 seconds");
      assert.equal(checks, 1);
      assert.equal(harness.quitAndInstalls(), 0);
      idle = 0;
      yield* TestClock.adjust("1 second");
      assert.equal(harness.quitAndInstalls(), 0);
      idle = 1800;
      yield* TestClock.adjust("90 seconds");
      assert.deepEqual(harness.relaunches, [true]);
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
});

it.effect.each([true, false])(
  "a failed notice (visible=%s) cancels this restart and permits a fresh countdown",
  (failOn) => {
    const harness = makeHarness({ idleSeconds: () => 1800 });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates;
        const windows = yield* ElectronWindow;
        yield* updates.configure;
        const notices: unknown[] = [];
        let failed = false;
        yield* startAutomaticUpdates(Effect.succeed(true)).pipe(
          Effect.provideService(ElectronWindow, {
            ...windows,
            sendAll: (channel, visible) =>
              Effect.sync(() => {
                assert.equal(channel, UPDATE_NOTICE);
                assert.isBoolean(visible);
                notices.push(visible);
                if (!failed && visible === failOn) {
                  failed = true;
                  throw new Error("window closed during notice");
                }
              }),
          }),
        );
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        yield* TestClock.adjust("30 minutes");
        if (!failOn) yield* TestClock.adjust("30 seconds");
        assert.deepEqual(notices, [true, false]);
        yield* TestClock.adjust("89 seconds");
        assert.deepEqual(notices, [true, false, true]);
        assert.deepEqual(harness.relaunches, []);
        yield* TestClock.adjust("1 second");
        assert.deepEqual(notices, [true, false, true, false]);
        assert.deepEqual(harness.relaunches, [true]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  },
);

it.effect("a locked screen counts as idle after 30 minutes", () => {
  const harness = makeHarness({
    idleSeconds: () => 1800,
    idleState: () => "locked",
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates;
      yield* updates.configure;
      yield* startAutomaticUpdates(Effect.succeed(true));
      const { changes } = yield* updates.subscribe;
      harness.emit("update-downloaded", { version: "1.2.4" });
      yield* Stream.runHead(changes);
      yield* TestClock.adjust("32 minutes");
      assert.deepEqual(harness.relaunches, [true]);
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
});

it.effect.each(["ready", "busy", "off", "failed", "previous"] as const)(
  "normal Quit with a %s update",
  (scenario) => {
    const harness = makeHarness({
      installRecord:
        scenario === "previous"
          ? JSON.stringify({ fromVersion: "1.2.3", targetVersion: "1.2.4", startedAt: 0 })
          : undefined,
      saveBeforeInstall: Effect.succeed(scenario !== "failed"),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates;
        const state = yield* DesktopState;
        yield* updates.configure;
        yield* startAutomaticUpdates(Effect.succeed(scenario !== "busy"));
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        if (scenario === "off") yield* (yield* DesktopAppSettings).setAutomaticUpdates(false);
        const onQuit = yield* Ref.get(state.updateOnQuit);
        const outcome = yield* onQuit(false);
        if (scenario === "failed") assert.equal(outcome, "unsaved");
        else if (scenario === "ready")
          assert.equal(
            outcome,
            (yield* DesktopEnvironment).platform === "darwin" ? "proceed" : "handled",
          );
        else assert.equal(outcome, "proceed");
        assert.deepEqual(harness.relaunches, scenario === "ready" ? [false] : []);
        assert.equal(harness.updateRestartMarkers.size, 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  },
);

it.effect("keeps a prepared macOS update for the next confirmed Quit", () => {
  let nativeVersion: string | null = null;
  let safe = true;
  let preparations = 0;
  const harness = makeHarness({
    platform: "darwin",
    prepareUpdate: () =>
      Effect.sync(() => {
        preparations++;
        nativeVersion = "1.2.4";
        safe = false;
      }),
    authorizedNativeVersion: Effect.sync(() => nativeVersion),
    readyNativeVersion: Effect.sync(() => nativeVersion),
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates;
      const state = yield* DesktopState;
      yield* updates.configure;
      yield* startAutomaticUpdates(Effect.sync(() => safe));
      const { changes } = yield* updates.subscribe;
      harness.emit("update-downloaded", { version: "1.2.4" });
      yield* Stream.runHead(changes);

      const onQuit = yield* Ref.get(state.updateOnQuit);
      assert.equal(yield* onQuit(false), "confirm");
      assert.isTrue(yield* updates.canAutomaticallyInstall);
      assert.match((yield* updates.getState).message ?? "", /prepared/);

      yield* (yield* DesktopAppSettings).setAutomaticUpdates(false);
      assert.equal(yield* onQuit(false), "confirm");
      assert.equal(harness.installRecords.size, 0);
      assert.isUndefined(harness.updateInProgressMarker());
      assert.isFalse(yield* Ref.get(state.quitting));

      assert.equal(yield* onQuit(true), "proceed");
      assert.equal(preparations, 1);
      assert.equal(harness.installRecords.size, 1);
      assert.isDefined(harness.updateInProgressMarker());
      assert.isTrue(yield* Ref.get(state.quitting));
      assert.deepEqual(harness.relaunches, [false]);
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
});

it.effect.each(["pending", "late-ready", "busy", "save-failed", "native-error"] as const)(
  "bounded macOS Quit with %s preparation",
  (scenario) => {
    let safe = true;
    let ready = false;
    let preparations = 0;
    let nativeVersion: string | null = null;
    const harness = makeHarness({
      platform: "darwin",
      prepareUpdate: () =>
        scenario === "native-error"
          ? Effect.fail(
              new ElectronUpdaterPrepareUpdateError({
                channel: null,
                cause: new Error("unavailable"),
              }),
            )
          : Effect.sync(() => {
              preparations++;
              nativeVersion = "1.2.4";
            }).pipe(Effect.andThen(Effect.never)),
      lockBeforeInstall: Effect.sync(() => {
        ready = scenario === "late-ready";
        if (scenario === "busy" && preparations === 1) safe = false;
        return scenario !== "save-failed";
      }),
      readyNativeVersion: Effect.sync(() => (ready ? nativeVersion : null)),
      authorizedNativeVersion: Effect.sync(() => nativeVersion),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates;
        yield* updates.configure;
        yield* startAutomaticUpdates(Effect.sync(() => safe));
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);

        const onQuit = yield* Ref.get((yield* DesktopState).updateOnQuit);
        const fiber = yield* onQuit(false).pipe(Effect.forkScoped);
        yield* TestClock.adjust("6 seconds");
        assert.equal(
          yield* Fiber.join(fiber),
          scenario === "busy" ? "confirm" : scenario === "save-failed" ? "unsaved" : "proceed",
        );
        assert.equal(harness.installRecords.size, ready ? 1 : 0);
        assert.equal(Boolean(harness.updateInProgressMarker()), ready);
        assert.deepEqual(harness.relaunches, ready ? [false] : []);
        if (scenario === "busy") {
          assert.match((yield* updates.getState).message ?? "", /macOS/);
          assert.equal(yield* onQuit(true), "proceed");
          assert.equal(preparations, 1);
          assert.equal(harness.installRecords.size, 0);
        }
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  },
);

it.effect("keeps the longer preparation window for automatic idle installs", () => {
  let nativeVersion: string | null = null;
  const harness = makeHarness({
    idleSeconds: () => 1800,
    prepareUpdate: () =>
      Effect.sync(() => {
        nativeVersion = "1.2.4";
      }).pipe(Effect.andThen(Effect.never)),
    authorizedNativeVersion: Effect.sync(() => nativeVersion),
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates;
      yield* updates.configure;
      yield* startAutomaticUpdates(Effect.succeed(true));
      const { changes } = yield* updates.subscribe;
      harness.emit("update-downloaded", { version: "1.2.4" });
      yield* Stream.runHead(changes);
      yield* TestClock.adjust("32 minutes");
      yield* TestClock.adjust("46 seconds");
      assert.equal((yield* updates.getState).status, "preparing");
      const onQuit = yield* Ref.get((yield* DesktopState).updateOnQuit);
      assert.equal(yield* onQuit(false), "proceed");
      assert.equal(harness.installRecords.size, 0);
      assert.deepEqual(harness.relaunches, []);
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
});

it.effect("an ordinary Quit cannot tear down a manual install during the final save", () => {
  let finalSave = false;
  let readQuit: Effect.Effect<string> = Effect.die("missing quit hook");
  const harness = makeHarness({
    lockBeforeInstall: Effect.gen(function* () {
      assert.equal(yield* readQuit, "cancel");
      finalSave = true;
      return true;
    }),
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates;
      yield* updates.configure;
      yield* startAutomaticUpdates(Effect.succeed(true));
      const state = yield* DesktopState;
      readQuit = (yield* Ref.get(state.updateOnQuit))(false);
      const { changes } = yield* updates.subscribe;
      harness.emit("update-downloaded", { version: "1.2.4" });
      yield* Stream.runHead(changes);
      yield* updates.installPrepared("1.2.4");
      assert.isTrue(finalSave);
      assert.deepEqual(harness.relaunches, [true]);
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
});

it.effect("a removed archive never starts the idle warning or makes Quit download it again", () => {
  const harness = makeHarness({
    idleSeconds: () => 3600,
    downloadUpdate: Effect.die("unexpected download"),
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates;
      yield* updates.configure;
      yield* startAutomaticUpdates(Effect.die("unexpected preflight"));
      const { changes } = yield* updates.subscribe;
      harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: "/cache/update.zip" });
      yield* Stream.runHead(changes);
      assert.isTrue(yield* updates.canAutomaticallyInstall);
      harness.deletedFiles.add("/cache/update.zip");
      assert.isFalse(yield* updates.canAutomaticallyInstall);
      yield* TestClock.adjust("32 minutes");
      const onQuit = yield* Ref.get((yield* DesktopState).updateOnQuit);
      assert.equal(yield* onQuit(false), "proceed");
      assert.deepEqual(harness.relaunches, []);
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
});

it.effect.each(["missing", "unsaved", "manual"] as const)(
  "confirmed Quit with a %s native update",
  (scenario) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const harness = makeHarness({
        platform: "darwin",
        authorizedNativeVersion: Effect.succeed("1.2.4"),
        saveBeforeInstall: Effect.succeed(scenario !== "unsaved"),
        prepareUpdate: () =>
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates;
          yield* updates.configure;
          yield* startAutomaticUpdates(Effect.succeed(false));
          if (scenario !== "missing") {
            const { changes } = yield* updates.subscribe;
            harness.emit("update-downloaded", { version: "1.2.4" });
            yield* Stream.runHead(changes);
          }
          const manual =
            scenario === "manual"
              ? yield* updates.installPrepared("1.2.4").pipe(Effect.forkChild)
              : undefined;
          if (manual) yield* Deferred.await(started);
          const quit = yield* Ref.get((yield* DesktopState).updateOnQuit);
          assert.equal(yield* quit(true), scenario === "unsaved" ? "unsaved" : "proceed");
          if (manual) assert.isFalse((yield* Fiber.join(manual)).accepted);
          assert.equal(harness.installRecords.size, 0);
          assert.isUndefined(harness.updateInProgressMarker());
          assert.isFalse(yield* updates.isInstallActive);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
);

it.effect.each(["win32", "linux"] as const)(
  "Quit on %s skips a disabled update but asks about late work",
  (platform) =>
    Effect.gen(function* () {
      for (const busy of [false, true]) {
        let safe = true;
        let disable = Effect.void;
        const harness = makeHarness({
          platform,
          packageType: platform === "linux" ? "deb" : undefined,
          dpkgSearchFinds: true,
          saveBeforeInstall: Effect.gen(function* () {
            if (busy) safe = false;
            else yield* disable;
            return true;
          }),
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates;
            yield* updates.configure;
            disable = (yield* DesktopAppSettings)
              .setAutomaticUpdates(false)
              .pipe(Effect.orDie, Effect.asVoid);
            yield* startAutomaticUpdates(Effect.sync(() => safe));
            const { changes } = yield* updates.subscribe;
            harness.emit("update-downloaded", { version: "1.2.4" });
            yield* Stream.runHead(changes);
            const quit = yield* Ref.get((yield* DesktopState).updateOnQuit);
            assert.equal(yield* quit(false), busy ? "confirm" : "proceed");
            if (busy) assert.equal(yield* quit(true), "proceed");
            assert.equal(harness.quitAndInstalls(), 0);
          }),
        ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
      }
    }),
);

it.effect("Quit waits for an idle final save before taking over without a relaunch", () =>
  Effect.gen(function* () {
    const saving = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    let ready: string | null = null;
    let saves = 0;
    const harness = makeHarness({
      idleSeconds: () => 1800,
      prepareUpdate: (version) =>
        Effect.sync(() => {
          ready = version;
        }),
      authorizedNativeVersion: Effect.sync(() => ready),
      readyNativeVersion: Effect.sync(() => ready),
      lockBeforeInstall: Effect.gen(function* () {
        if (++saves === 1) {
          yield* Deferred.succeed(saving, undefined);
          yield* Deferred.await(finish);
        }
        return true;
      }),
    });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates;
        yield* updates.configure;
        yield* startAutomaticUpdates(Effect.succeed(true));
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        yield* TestClock.adjust("32 minutes");
        yield* Deferred.await(saving);
        const onQuit = yield* Ref.get((yield* DesktopState).updateOnQuit);
        const quit = yield* onQuit(false).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.equal(harness.quitAndInstalls(), 0);
        yield* Deferred.succeed(finish, undefined);
        assert.equal(yield* Fiber.join(quit), "proceed");
        assert.equal(saves, 2);
        assert.deepEqual(harness.relaunches, [false]);
        assert.equal(harness.installRecords.size, 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  }),
);

it.effect("a Quit that leaves a downloaded update records why, once per Quit", () => {
  const skipped: Array<Record<string, unknown>> = [];
  const harness = makeHarness();
  const facts = Layer.succeed(
    DesktopUpdateFacts,
    DesktopUpdateFacts.of({
      record: (name, properties) =>
        Effect.sync(() => {
          if (name === "app.update.outcome" && properties.outcome === "skipped")
            skipped.push(properties);
        }),
      deliveries: () => Stream.empty,
      sourceReady: () => Effect.void,
      sourceRemoved: () => Effect.void,
      acknowledge: () => Effect.void,
      pending: Effect.succeed([]),
    }),
  );
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates;
      const state = yield* DesktopState;
      yield* updates.configure;
      const onQuitBeforeDownload = yield* startAutomaticUpdates(Effect.succeed(false)).pipe(
        Effect.andThen(Ref.get(state.updateOnQuit)),
      );
      // Nothing downloaded: no opportunity, nothing recorded.
      assert.equal(yield* onQuitBeforeDownload(false), "proceed");
      const { changes } = yield* updates.subscribe;
      harness.emit("update-downloaded", { version: "1.2.4" });
      yield* Stream.runHead(changes);
      const onQuit = yield* Ref.get(state.updateOnQuit);
      assert.equal(yield* onQuit(false), "proceed");
      assert.equal(yield* onQuit(true), "proceed");
      assert.deepEqual(
        skipped.map(({ installMode, skipReason, targetVersion, trigger }) => ({
          installMode,
          skipReason,
          targetVersion,
          trigger,
        })),
        [
          {
            installMode: "quit",
            skipReason: "work-running",
            targetVersion: "1.2.4",
            trigger: "background",
          },
          {
            installMode: "quit",
            skipReason: "quit-confirmed",
            targetVersion: "1.2.4",
            trigger: "background",
          },
        ],
      );
      assert.equal(harness.quitAndInstalls(), 0);
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer.pipe(Layer.provide(facts)))));
});
