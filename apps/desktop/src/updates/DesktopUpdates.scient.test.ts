import * as NodeModule from "node:module";

import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopUpdateFacts from "../scient/updateOutcomes/DesktopUpdateFacts.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { flushCallbacks, makeHarness, type UpdatesHarnessOptions } from "./updatesTestHarness.ts";

const requireFromUpdater = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("electron-updater"),
);
const { newError } = requireFromUpdater("builder-util-runtime") as {
  newError: (message: string, code: string) => Error;
};

type Recorded = { readonly name: string; readonly properties: Record<string, unknown> };

/** The updater with a journal that keeps what it was given. */
function recordingHarness(
  options: UpdatesHarnessOptions = {},
  /** Runs before a fact is journaled, as a slow disk would. */
  beforeRecord: (name: string, properties: Record<string, unknown>) => Effect.Effect<void> = () =>
    Effect.void,
) {
  const recorded: Recorded[] = [];
  const harness = makeHarness(options);
  const facts = Layer.succeed(
    DesktopUpdateFacts.DesktopUpdateFacts,
    DesktopUpdateFacts.DesktopUpdateFacts.of({
      record: (name, properties) =>
        beforeRecord(name, properties).pipe(
          Effect.andThen(Effect.sync(() => void recorded.push({ name, properties }))),
        ),
      deliveries: () => Stream.empty,
      sourceReady: () => Effect.void,
      sourceRemoved: () => Effect.void,
      acknowledge: () => Effect.void,
      pending: Effect.succeed([]),
    }),
  );
  const outcomes = (step: string) =>
    recorded
      .filter((fact) => fact.name === "app.update.outcome" && fact.properties.step === step)
      .map((fact) => fact.properties);
  return {
    harness,
    outcomes,
    facts,
    recorded,
    layer: Layer.merge(TestClock.layer(), harness.layer.pipe(Layer.provide(facts))),
  };
}

describe("DesktopUpdates outcomes", () => {
  describe("GitHub behind Scient's mirror", () => {
    const github = { provider: "github", owner: "ScientFactory", repo: "scient-desktop" } as const;
    const isMirror = (feed: unknown) =>
      typeof feed === "object" &&
      feed !== null &&
      "provider" in feed &&
      feed.provider === "generic";
    const missingFeed = newError(
      'Cannot find channel "latest.yml" update info: HttpError: 404',
      "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
    );
    const failCheck = (cause: Error) =>
      Effect.fail(
        new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({ channel: "latest", cause }),
      );
    const realFeeds = {
      env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
      appUpdateYml: "provider: github\nowner: ScientFactory\nrepo: scient-desktop\n",
    } as const;

    it.effect("checks GitHub in the same check when the mirror cannot answer", () => {
      const { harness, outcomes, layer } = recordingHarness({
        ...realFeeds,
        checkForUpdates: Effect.suspend(() =>
          isMirror(harness.feedUrls().at(-1)) ? failCheck(missingFeed) : Effect.void,
        ),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          const before = harness.checkCount();
          yield* updates.check("menu");
          yield* flushCallbacks;
          assert.equal(harness.checkCount() - before, 2);
          assert.deepEqual(harness.feedUrls().at(-1), github);
          const checks = outcomes("check");
          assert.deepEqual(
            checks.map((check) => check.outcome),
            ["started", "completed"],
          );
          assert.equal(checks[1]?.sourceKind, "github");
          assert.notEqual((yield* updates.getState).status, "error");
          // The next check tries the mirror again.
          yield* updates.check("menu");
          assert.isTrue(harness.feedUrls().some(isMirror));
          assert.equal(harness.checkCount() - before, 4);
        }),
      ).pipe(Effect.provide(layer));
    });

    it.effect("reports GitHub's failure once when neither source answers", () => {
      const offline = newError(
        "net::ERR_INTERNET_DISCONNECTED",
        "ERR_UPDATER_LATEST_VERSION_NOT_FOUND",
      );
      const { outcomes, layer } = recordingHarness({
        ...realFeeds,
        checkForUpdates: Effect.suspend(() => failCheck(offline)),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* updates.check("menu");
          yield* flushCallbacks;
          const checks = outcomes("check");
          assert.deepEqual(
            checks.map((check) => check.outcome),
            ["started", "failed"],
          );
          assert.include(checks[1], { sourceKind: "github", failureClass: "network" });
          assert.equal((yield* updates.getState).status, "error");
        }),
      ).pipe(Effect.provide(layer));
    });

    it.effect("offers a manual update to an extracted AppImage of Scient's own release", () => {
      const harness = makeHarness({
        ...realFeeds,
        platform: "linux",
        extractedAppImage: true,
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          const desktop = yield* DesktopState.DesktopState;
          assert.isFalse(yield* Ref.get(desktop.canInstallUpdates));
          assert.isTrue((yield* updates.check("menu")).checked);
          harness.emit("update-available", { version: "1.2.4" });
          yield* flushCallbacks;
          const offer = yield* updates.getState;
          assert.equal(offer.status, "manual");
          assert.equal(offer.availableVersion, "1.2.4");
          assert.isFalse(offer.enabled);
          assert.isFalse((yield* updates.download).accepted);
          assert.equal(harness.downloadCount(), 0);
        }),
      ).pipe(Effect.provide(harness.layer));
    });

    it.effect(
      "attributes a retained download to the offering mirror when both rechecks fail",
      () => {
        const { harness, outcomes, layer } = recordingHarness({
          ...realFeeds,
          metered: true,
          checkForUpdates: failCheck(missingFeed),
          downloadUpdate: Effect.fail(
            new ElectronUpdater.ElectronUpdaterDownloadUpdateError({
              channel: "latest",
              cause: new Error("net::ERR_CONNECTION_RESET"),
            }),
          ),
        });
        return Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            harness.emit("update-available", { version: "1.2.4" });
            yield* flushCallbacks;
            assert.isFalse((yield* updates.download).completed);
            assert.deepEqual(harness.feedUrls().at(-1), github);
            assert.deepEqual(
              outcomes("download").map(({ outcome, sourceKind }) => [outcome, sourceKind]),
              [
                ["started", "scient_mirror"],
                ["failed", "scient_mirror"],
              ],
            );
            // A failed cached mirror download must also move the next check to GitHub.
            const before = harness.checkCount();
            yield* updates.check("menu");
            assert.equal(harness.checkCount() - before, 1);
            assert.equal(outcomes("check").at(-1)?.sourceKind, "github");
          }),
        ).pipe(Effect.provide(layer));
      },
    );

    it.effect(
      "keeps the archive's source after failed rechecks and another provider's offer",
      () => {
        const { harness, outcomes, layer } = recordingHarness({
          ...realFeeds,
          metered: true,
          checkForUpdates: failCheck(missingFeed),
          downloadUpdate: Effect.suspend(() => {
            harness.emit("update-downloaded", { version: "1.2.4" });
            return flushCallbacks;
          }),
        });
        return Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            harness.emit("update-available", { version: "1.2.4" });
            yield* flushCallbacks;
            assert.isTrue((yield* updates.download).completed);
            assert.deepEqual(harness.feedUrls().at(-1), github);
            assert.include(outcomes("download").at(-1), {
              outcome: "completed",
              sourceKind: "scient_mirror",
            });
            harness.emit("update-available", { version: "1.2.4" });
            yield* flushCallbacks;
            yield* updates.noteAutomaticInstallSkipped("work-running");
            assert.include(outcomes("install").at(-1), {
              outcome: "skipped",
              sourceKind: "scient_mirror",
            });
          }),
        ).pipe(Effect.provide(layer));
      },
    );

    it.effect("updates from GitHub for the rest of the run after a mirror download fails", () => {
      const { harness, outcomes, layer } = recordingHarness({
        ...realFeeds,
        downloadUpdate: Effect.fail(
          new ElectronUpdater.ElectronUpdaterDownloadUpdateError({
            channel: "latest",
            cause: new Error("net::ERR_CONTENT_LENGTH_MISMATCH"),
          }),
        ),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-available", { version: "1.2.4" });
          yield* flushCallbacks;
          assert.isFalse((yield* updates.download).completed);
          assert.isTrue(isMirror(harness.feedUrls().at(-1)));
          const before = harness.checkCount();
          yield* updates.check("menu");
          assert.equal(harness.checkCount() - before, 1);
          assert.deepEqual(harness.feedUrls().at(-1), github);
          assert.deepEqual(
            outcomes("check")
              .slice(-2)
              .map((event) => event.sourceKind),
            ["github", "github"],
          );
          // The new GitHub offer automatically retries even if the version is unchanged.
          harness.emit("update-available", { version: "1.2.4" });
          yield* flushCallbacks;
          assert.deepEqual(
            outcomes("download").map((event) => event.sourceKind),
            ["scient_mirror", "scient_mirror", "github", "github"],
          );
          // A track switch keeps the run on GitHub.
          yield* updates.setChannel("beta");
          assert.deepEqual(harness.feedUrls().at(-1), { ...github, repo: "scient-desktop-beta" });
        }),
      ).pipe(Effect.provide(layer));
    });
  });
});

it.effect("a late download cannot replace the currently offered release", () => {
  const harness = makeHarness();
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      harness.emit("update-available", { version: "1.2.5" });
      const { changes } = yield* updates.subscribe;
      harness.emit("update-downloaded", { version: "1.2.4" });
      harness.emit("update-downloaded", { version: "1.2.5" });
      yield* Stream.runHead(Stream.filter(changes, (state) => state.downloadedVersion === "1.2.5"));
      assert.notInclude(
        harness.sentStates.map((state) => state.downloadedVersion),
        "1.2.4",
      );
      assert.equal((yield* updates.getState).downloadedVersion, "1.2.5");
      assert.isFalse((yield* updates.installPrepared("1.2.4")).accepted);
      assert.equal(harness.quitAndInstalls(), 0);
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
});

it.effect("separates waiting for progress, a transfer change and the wait after progress", () => {
  const { harness, layer, outcomes } = recordingHarness({
    downloadUpdate: Effect.gen(function* () {
      yield* TestClock.adjust("4 seconds");
      harness.emit("download-progress", { percent: 40, total: 10, transferred: 4, delta: 4 });
      yield* flushCallbacks;
      yield* TestClock.adjust("10 seconds");
      harness.emit("download-progress", { percent: 100, total: 80, transferred: 80, delta: 80 });
      yield* flushCallbacks;
      yield* TestClock.adjust("2 seconds");
    }),
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      harness.emit("update-available", { version: "1.2.4" });
      yield* flushCallbacks;
      yield* updates.download;
      const downloads = outcomes("download");
      assert.deepEqual(
        downloads.map((fact) => fact.outcome),
        ["started", "completed"],
      );
      assert.notProperty(downloads[0]!, "progressPattern");
      assert.include(downloads[1], {
        progressPattern: "total-changed",
        firstProgressBucket: "4-8s",
        longestProgressGapBucket: "8-15s",
        progressToEndBucket: "2-4s",
        downloadElapsedBucket: "15-30s",
      });
    }),
  ).pipe(Effect.provide(layer));
});

it.effect("reports a long pause even when a resumed download has no counter reset", () => {
  const { harness, layer, outcomes } = recordingHarness({
    downloadUpdate: Effect.gen(function* () {
      for (const [wait, transferred] of [
        [1, 10],
        [63, 20],
        [1, 30],
      ] as const) {
        yield* TestClock.adjust(`${wait} seconds`);
        harness.emit("download-progress", {
          percent: transferred,
          total: 30,
          transferred,
          delta: 10,
        });
        yield* flushCallbacks;
      }
    }),
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      harness.emit("update-available", { version: "1.2.4" });
      yield* flushCallbacks;
      yield* updates.download;
      assert.include(
        outcomes("download").find((fact) => fact.outcome === "completed"),
        {
          progressPattern: "no-change-observed",
          firstProgressBucket: "under-2s",
          longestProgressGapBucket: "1-3m",
          progressToEndBucket: "under-2s",
        },
      );
    }),
  ).pipe(Effect.provide(layer));
});

it.effect("keeps an early failure distinct from a reported transfer", () => {
  const { harness, layer, outcomes } = recordingHarness({
    downloadUpdate: Effect.fail(
      new ElectronUpdater.ElectronUpdaterDownloadUpdateError({
        channel: "latest",
        cause: new Error("net::ERR_INTERNET_DISCONNECTED"),
      }),
    ),
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      harness.emit("update-available", { version: "1.2.4" });
      yield* flushCallbacks;
      yield* updates.download;
      const failure = outcomes("download").find((fact) => fact.outcome === "failed");
      assert.exists(failure);
      assert.equal(failure.progressPattern, "no-reports");
      assert.notProperty(failure, "firstProgressBucket");
      assert.notProperty(failure, "longestProgressGapBucket");
      assert.notProperty(failure, "progressToEndBucket");
    }),
  ).pipe(Effect.provide(layer));
});

it.effect("a completion cannot overtake a progress broadcast that is still in flight", () =>
  Effect.gen(function* () {
    const sending = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const harness = makeHarness({
      beforeBroadcast: (state) =>
        state.downloadPercent === 42
          ? Deferred.succeed(sending, undefined).pipe(Effect.andThen(Deferred.await(resume)))
          : Effect.void,
    });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* updates.download;
        const start = harness.sentStates.length;
        harness.emit("download-progress", { percent: 42 });
        yield* Deferred.await(sending);
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* Deferred.succeed(resume, undefined);
        yield* flushCallbacks;
        assert.deepEqual(
          harness.sentStates.slice(start).map((state) => state.status),
          ["downloading", "downloaded"],
        );
      }),
    ).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("late progress cannot hide a completed download from the renderer", () => {
  const harness = makeHarness();
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      harness.emit("update-available", { version: "1.2.4" });
      yield* flushCallbacks;
      yield* updates.download;
      harness.emit("download-progress", { percent: 42 });
      yield* flushCallbacks;
      assert.equal(harness.sentStates.at(-1)?.downloadPercent, 42);
      harness.emit("update-downloaded", { version: "1.2.4" });
      yield* flushCallbacks;
      assert.equal((yield* updates.getState).status, "downloaded");
      const sent = harness.sentStates.length;
      harness.emit("download-progress", { percent: 97 });
      yield* flushCallbacks;
      assert.equal((yield* updates.getState).status, "downloaded");
      assert.equal(harness.sentStates.length, sent);
      assert.equal(harness.sentStates.at(-1)?.downloadedVersion, "1.2.4");
    }),
  ).pipe(Effect.provide(harness.layer));
});

it.effect("late update events cannot change the release reserved for installation", () =>
  Effect.gen(function* () {
    const stopping = yield* Deferred.make<void>();
    const releaseStop = yield* Deferred.make<void>();
    const harness = makeHarness({
      stopBackend: Deferred.succeed(stopping, undefined).pipe(
        Effect.andThen(Deferred.await(releaseStop)),
      ),
    });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        const install = yield* updates.installPrepared("1.2.4").pipe(Effect.forkChild);
        yield* Deferred.await(stopping);
        harness.emit("update-available", { version: "1.2.5" });
        harness.emit("update-downloaded", { version: "1.2.5" });
        harness.emit("download-progress", { percent: 25 });
        harness.emit("update-not-available");
        yield* Deferred.succeed(releaseStop, undefined);
        const result = yield* Fiber.join(install);
        assert.isTrue(result.accepted);
        assert.equal(result.state.downloadedVersion, "1.2.4");
        assert.equal(result.state.status, "preparing");
        assert.equal(harness.quitAndInstalls(), 1);
        assert.deepEqual(
          [...harness.installRecords.values()].map((record) => JSON.parse(record).targetVersion),
          ["1.2.4"],
        );
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  }),
);

it.effect(
  "prepares only after consent and keeps backends usable until native readiness and both saves",
  () =>
    Effect.gen(function* () {
      const preparing = yield* Deferred.make<void>();
      const nativeReady = yield* Deferred.make<void>();
      let stopped = false;
      let saves = 0;
      const preparedVersions: string[] = [];
      const harness = makeHarness({
        saveBeforeInstall: Effect.sync(() => {
          saves += 1;
          return true;
        }),
        prepareUpdate: (version) =>
          Effect.sync(() => {
            preparedVersions.push(version);
          }).pipe(
            Effect.andThen(Deferred.succeed(preparing, undefined)),
            Effect.andThen(Deferred.await(nativeReady)),
          ),
        stopBackend: Effect.sync(() => {
          stopped = true;
        }),
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          const desktop = yield* DesktopState.DesktopState;
          yield* updates.configure;
          const { changes } = yield* updates.subscribe;
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* Stream.runHead(changes);
          assert.deepEqual(preparedVersions, []);
          const install = yield* updates.installPrepared("1.2.4").pipe(Effect.forkChild);
          yield* Deferred.await(preparing);
          assert.equal((yield* updates.getState).status, "preparing");
          assert.isFalse(yield* Ref.get(desktop.quitting));
          assert.isFalse(stopped);
          assert.equal(saves, 1);
          assert.isFalse((yield* updates.installPrepared("1.2.4")).accepted);
          harness.emit("error", new Error("duplicate native error event"));
          assert.isTrue(yield* updates.isInstallActive);
          yield* Deferred.succeed(nativeReady, undefined);
          assert.isTrue((yield* Fiber.join(install)).accepted);
          assert.equal(saves, 2);
          assert.isTrue(stopped);
          assert.deepEqual(preparedVersions, ["1.2.4"]);
          assert.equal(harness.quitAndInstalls(), 1);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
);

it.effect(
  "native preparation timeout leaves the app running and allows retry of the authorized version",
  () =>
    Effect.gen(function* () {
      const preparing = yield* Deferred.make<void>();
      let attempts = 0;
      let stops = 0;
      const harness = makeHarness({
        prepareUpdate: () =>
          Effect.suspend(() => {
            attempts += 1;
            return attempts === 1
              ? Deferred.succeed(preparing, undefined).pipe(Effect.andThen(Effect.never))
              : Effect.void;
          }),
        stopBackend: Effect.sync(() => {
          stops += 1;
        }),
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          const desktop = yield* DesktopState.DesktopState;
          yield* updates.configure;
          const { changes } = yield* updates.subscribe;
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* Stream.runHead(changes);
          const install = yield* updates.installPrepared("1.2.4").pipe(Effect.forkChild);
          yield* Deferred.await(preparing);
          yield* TestClock.adjust("5 minutes");
          const failed = yield* Fiber.join(install);
          assert.isTrue(failed.failed);
          assert.equal(failed.state.errorContext, "install");
          assert.equal(stops, 0);
          assert.isFalse(yield* Ref.get(desktop.quitting));
          assert.isFalse(yield* updates.isActionActive);
          assert.isTrue((yield* updates.installPrepared("1.2.4")).accepted);
          assert.equal(attempts, 2);
          assert.equal(stops, 1);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
);

it.effect(
  "startup recovery installs without asking windows that never loaded the app to save",
  () => {
    let saves = 0;
    const harness = makeHarness({
      // A boot shell never answers the save request.
      saveBeforeInstall: Effect.sync(() => {
        saves += 1;
        return false;
      }),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        const result = yield* updates.installPrepared("1.2.4", {
          noAppLoaded: Effect.succeed(true),
        });
        assert.isTrue(result.accepted);
        assert.isFalse(result.failed);
        assert.equal(saves, 0);
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  },
);

it.effect.each([1, 2])(
  "a failed workspace save at barrier %s prevents native handoff and backend shutdown",
  (failedSave) => {
    let saves = 0;
    let preparations = 0;
    let stops = 0;
    const harness = makeHarness({
      saveBeforeInstall: Effect.sync(() => {
        saves += 1;
        return saves !== failedSave;
      }),
      prepareUpdate: () =>
        Effect.sync(() => {
          preparations += 1;
        }),
      stopBackend: Effect.sync(() => {
        stops += 1;
      }),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        const desktop = yield* DesktopState.DesktopState;
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        const failed = yield* updates.installPrepared("1.2.4");
        assert.isTrue(failed.failed);
        assert.equal(preparations, failedSave - 1);
        assert.equal(stops, 0);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.isFalse(yield* Ref.get(desktop.quitting));
        assert.isFalse(yield* updates.isActionActive);
        assert.equal(failed.state.errorContext, "install");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  },
);

it.effect(
  "a terminal native error requires a fresh download and new consent without touching running backends",
  () => {
    let attempts = 0;
    let stops = 0;
    let lastRejectedCheck = 0;
    let downloadedAfterFreshCheck = false;
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
      downloadUpdate: Effect.sync(() => {
        downloadedAfterFreshCheck = harness.checkCount() > lastRejectedCheck;
        harness.emit("update-downloaded", { version: "1.2.4" });
      }),
      prepareUpdate: () =>
        Effect.suspend(() => {
          attempts += 1;
          return attempts === 1 || !downloadedAfterFreshCheck
            ? Effect.fail(
                new ElectronUpdater.ElectronUpdaterPrepareUpdateError({
                  channel: "latest",
                  cause: new Error("signature refused"),
                  retryDownload: true,
                }),
              )
            : Effect.void;
        }),
      stopBackend: Effect.sync(() => {
        stops += 1;
      }),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        const failed = yield* updates.installPrepared("1.2.4");
        assert.isTrue(failed.failed);
        assert.isNull(failed.state.downloadedVersion);
        assert.equal(failed.state.errorContext, "download");
        assert.equal(stops, 0);
        assert.equal(harness.quitAndInstalls(), 0);
        lastRejectedCheck = harness.checkCount();
        yield* TestClock.adjust("1 minute");
        yield* Stream.runHead(
          changes.pipe(Stream.filter((state) => state.status === "downloaded")),
        );
        assert.equal(attempts, 1);
        assert.isTrue((yield* updates.installPrepared("1.2.4")).accepted);
        assert.equal(stops, 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  },
);

it.effect("releases the final workspace lock when an install is interrupted before shutdown", () =>
  Effect.gen(function* () {
    const locking = yield* Deferred.make<void>();
    let released = false;
    let stopped = false;
    const harness = makeHarness({
      lockBeforeInstall: Deferred.succeed(locking, undefined).pipe(Effect.andThen(Effect.never)),
      releaseAfterInstallFailure: Effect.sync(() => {
        released = true;
      }),
      stopBackend: Effect.sync(() => {
        stopped = true;
      }),
    });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        const desktop = yield* DesktopState.DesktopState;
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        const install = yield* updates.installPrepared("1.2.4").pipe(Effect.forkChild);
        yield* Deferred.await(locking);
        assert.isTrue(yield* Ref.get(desktop.quitting));
        yield* Fiber.interrupt(install);
        assert.isTrue(released);
        assert.isFalse(stopped);
        assert.isFalse(yield* Ref.get(desktop.quitting));
        assert.isFalse(yield* updates.isActionActive);
        assert.equal((yield* updates.getState).status, "downloaded");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  }),
);

describe("DesktopUpdates reading a check's result", () => {
  const checkThatOffers = (info: Record<string, unknown>) => {
    let harness: ReturnType<typeof makeHarness> | undefined;
    harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness?.emit("update-available", info)),
    });
    return harness;
  };

  it.effect("offers an update whose feed wrote its release date unquoted", () => {
    // electron-updater reads feeds as YAML 1.1, where an unquoted date becomes a Date.
    const harness = checkThatOffers({
      version: "1.2.4",
      // oxlint-disable-next-line effecttsgo/global-date -- electron-updater hands over a plain Date.
      releaseDate: new Date("2026-11-18T05:00:00Z"),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("menu");
        yield* flushCallbacks;
        const state = yield* updates.getState;
        // Offered, so the background download has already taken it.
        assert.include(["available", "downloading"], state.status);
        assert.equal(state.availableVersion, "1.2.4");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("ends a check whose offer cannot be read as a failed check, not checking", () => {
    const harness = checkThatOffers({ version: 4 });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("menu");
        yield* flushCallbacks;
        const state = yield* updates.getState;
        assert.equal(state.status, "error");
        assert.equal(state.errorContext, "check");
        assert.include(state.message ?? "", "could not read the update information");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});

describe("DesktopUpdates channels and background downloads", () => {
  /** A feed whose checks offer `feed.version`, emitting events as electron-updater does. */
  const feedHarness = (
    download: (
      version: string,
    ) => Effect.Effect<void, ElectronUpdater.ElectronUpdaterDownloadUpdateError> = () =>
      Effect.void,
  ) => {
    const feed = {
      version: null as string | null,
      releaseNotes: undefined as string | undefined,
      checkFails: false,
    };
    // The harness's own emitter, wired once it exists.
    const updater = { emit: (_eventName: string, _payload?: unknown) => {} };
    const harness = makeHarness({
      checkForUpdates: Effect.suspend(() => {
        if (feed.checkFails) {
          return Effect.fail(
            new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
              channel: "latest",
              cause: new Error("net::ERR_INTERNET_DISCONNECTED"),
            }),
          );
        }
        if (feed.version === null) updater.emit("update-not-available");
        else
          updater.emit("update-available", {
            version: feed.version,
            releaseNotes: feed.releaseNotes,
          });
        return Effect.void;
      }),
      downloadUpdate: Effect.suspend(() => {
        const version = feed.version!;
        return download(version).pipe(
          Effect.andThen(Effect.sync(() => updater.emit("update-downloaded", { version }))),
        );
      }),
    });
    updater.emit = harness.emit;
    return { harness, feed };
  };
  const downloadFailure = new ElectronUpdater.ElectronUpdaterDownloadUpdateError({
    channel: "latest",
    cause: new Error("net::ERR_CONNECTION_RESET"),
  });

  it.effect(
    "switches official feeds only on explicit enrollment and never enables downgrades",
    () => {
      const harness = makeHarness({
        env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
        appUpdateYml: "provider: github\nowner: ScientFactory\nrepo: scient-desktop\n",
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          const mirror = (channel: string) => ({
            provider: "generic" as const,
            url: `https://downloads.scientfactory.com/scient-desktop/updates/${channel}`,
            useMultipleRangeRequest: false,
          });
          assert.deepEqual(harness.feedUrls(), [mirror("stable")]);
          assert.isFalse(harness.allowDowngrade());
          yield* updates.setChannel("beta");
          assert.deepEqual(harness.feedUrls().at(-1), mirror("beta"));
          assert.isFalse(harness.allowDowngrade());
          yield* updates.setChannel("latest");
          assert.deepEqual(harness.feedUrls().at(-1), mirror("stable"));
          assert.isFalse(harness.allowDowngrade());
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect("treats an unpublished Beta feed as no update without hiding real failures", () => {
    const harness = makeHarness({
      checkForUpdates: Effect.fail(
        new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
          channel: "beta",
          cause: new Error("No published versions on GitHub"),
        }),
      ),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const beta = yield* updates.setChannel("beta");
        assert.equal(beta.status, "up-to-date");
        const stable = yield* updates.setChannel("latest");
        assert.equal(stable.status, "error");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("enables beta full changelog release notes and broadcasts summaries", () => {
    const harness = makeHarness({ beforeSetUpdateChannel: Effect.void });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        yield* updates.setChannel("beta");
        assert.equal(harness.fullChangelog(), true);

        harness.emit("update-available", {
          version: "1.2.4-beta.20260709.766",
          releaseNotes: [
            {
              version: "1.2.4-beta.20260709.766",
              note: `<h2>What's Changed</h2><ul><li>feat(client): persist offline environment data by <a>@juliusmarminge</a> in <a>#3795</a></li></ul><h2>Full Changelog</h2>`,
            },
            {
              version: "1.2.4-beta.20260709.765",
              note: "- [codex] Upgrade Clerk stack by @juliusmarminge in #3821",
            },
            { version: "1.2.4-beta.20260709.764", note: "- Change 764" },
            { version: "1.2.4-beta.20260709.763", note: "- Change 763" },
            { version: "1.2.4-beta.20260709.762", note: "- Change 762" },
            { version: "1.2.4-beta.20260709.761", note: "- Change 761" },
            { version: "1.2.4-beta.20260709.760", note: "- Change 760" },
          ],
        });
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.deepEqual(state.releaseNotes, [
          {
            version: "1.2.4-beta.20260709.766",
            items: ["feat(client): persist offline environment data by @juliusmarminge in #3795"],
            totalItems: 1,
          },
          {
            version: "1.2.4-beta.20260709.765",
            items: ["[codex] Upgrade Clerk stack by @juliusmarminge in #3821"],
            totalItems: 1,
          },
          { version: "1.2.4-beta.20260709.764", items: ["Change 764"], totalItems: 1 },
          { version: "1.2.4-beta.20260709.763", items: ["Change 763"], totalItems: 1 },
          { version: "1.2.4-beta.20260709.762", items: ["Change 762"], totalItems: 1 },
          { version: "1.2.4-beta.20260709.761", items: ["Change 761"], totalItems: 1 },
        ]);
        assert.equal(state.omittedReleaseCount, 1);
        assert.deepEqual(harness.sentStates.at(-1)?.releaseNotes, state.releaseNotes);
        assert.equal(harness.sentStates.at(-1)?.omittedReleaseCount, 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect(
    "resends the snapshot on resume before checking the feed, without another download",
    () => {
      const { harness, feed } = feedHarness();
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          feed.version = "1.2.4";
          yield* updates.check("poll");
          yield* flushCallbacks;
          const ready = yield* updates.getState;
          assert.equal(ready.status, "downloaded");
          const sent = harness.sentStates.length;
          harness.emit("resume");
          yield* TestClock.adjust("1 second");
          assert.deepEqual(harness.sentStates.slice(sent), [ready]);
          assert.equal(harness.checkCount(), 1);
          assert.equal(harness.downloadCount(), 1);
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect("downloads an offered update by itself and keeps it through re-checks", () => {
    const { harness, feed } = feedHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        feed.version = "1.2.4";
        feed.releaseNotes = "## What's changed\n- fix: queued update";
        yield* updates.check("poll");
        yield* flushCallbacks;
        assert.equal(harness.downloadCount(), 1);
        const ready = yield* updates.getState;
        assert.equal(ready.status, "downloaded");
        assert.equal(ready.downloadedVersion, "1.2.4");

        // Finding the same release again announces nothing and downloads nothing.
        const readyStates = harness.sentStates.length;
        feed.releaseNotes = undefined;
        assert.isTrue((yield* updates.check("poll")).checked);
        yield* flushCallbacks;
        assert.equal(harness.sentStates.length, readyStates);
        assert.equal(harness.downloadCount(), 1);
        assert.deepEqual((yield* updates.getState).releaseNotes, [
          { version: "1.2.4", items: ["fix: queued update"], totalItems: 1 },
        ]);

        // A newer release replaces the pending download.
        feed.version = "1.2.5";
        yield* updates.check("poll");
        yield* flushCallbacks;
        assert.equal(harness.downloadCount(), 2);
        const replaced = yield* updates.getState;
        assert.equal(replaced.status, "downloaded");
        assert.equal(replaced.downloadedVersion, "1.2.5");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("retries a failed download on its own schedule, which a check does not reset", () => {
    let failuresLeft = 3;
    const { harness, feed } = feedHarness(() =>
      Effect.suspend(() => (failuresLeft-- > 0 ? Effect.fail(downloadFailure) : Effect.void)),
    );

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        feed.version = "1.2.4";
        yield* updates.check("poll");
        yield* flushCallbacks;
        assert.equal(harness.downloadCount(), 1);
        const failed = yield* updates.getState;
        assert.equal(failed.status, "available");
        assert.equal(failed.errorContext, "download");

        yield* TestClock.adjust("59 seconds");
        yield* updates.check("poll");
        yield* flushCallbacks;
        assert.equal(harness.downloadCount(), 1);
        // A failed check keeps the offer and its retry schedule.
        feed.checkFails = true;
        yield* updates.check("poll");
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).status, "available");
        feed.checkFails = false;

        yield* TestClock.adjust("1 second");
        assert.equal(harness.downloadCount(), 2);
        yield* TestClock.adjust("4 minutes");
        assert.equal(harness.downloadCount(), 2);
        yield* TestClock.adjust("1 minute");
        assert.equal(harness.downloadCount(), 3);
        yield* TestClock.adjust("15 minutes");
        assert.equal(harness.downloadCount(), 4);
        assert.equal((yield* updates.getState).status, "downloaded");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("a newer release does not wait out an older one's retry delay", () => {
    const { harness, feed } = feedHarness((version) =>
      version === "1.2.4" ? Effect.fail(downloadFailure) : Effect.void,
    );

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        feed.version = "1.2.4";
        yield* updates.check("poll");
        yield* flushCallbacks;
        assert.equal(harness.downloadCount(), 1);

        feed.version = "1.2.5";
        yield* updates.check("poll");
        yield* flushCallbacks;
        assert.equal(harness.downloadCount(), 2);
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.5");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("preserves a queued installer when the feed offers another channel", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-available", {
          version: "1.2.4",
          releaseNotes: "## What's changed\n- fix: queued update",
        });
        yield* flushCallbacks;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        yield* updates.check("poll");
        harness.emit("update-available", { version: "1.2.5-beta.20260710.1" });
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.status, "downloaded");
        assert.equal(state.availableVersion, "1.2.4");
        assert.equal(state.downloadedVersion, "1.2.4");
        assert.deepEqual(state.releaseNotes, [
          { version: "1.2.4", items: ["fix: queued update"], totalItems: 1 },
        ]);
        assert.equal(state.omittedReleaseCount, 0);
        assert.equal(state.downloadPercent, 100);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("commits the consented downloaded version without waiting for feed discovery", () => {
    let installedVersion: string | null | undefined;
    const harness = makeHarness({
      checkForUpdates: Effect.never,
      quitAndInstall: Effect.sync(() => {
        installedVersion = harness.sentStates.at(-1)?.downloadedVersion;
      }),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        assert.isTrue((yield* updates.installPrepared("1.2.4")).accepted);
        assert.equal(installedVersion, "1.2.4");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps a saved Stable track across a restart without offering an older release", () => {
    // A Beta build whose switch to Stable has no Stable at least as new yet.
    const harness = makeHarness({ appVersion: "1.2.4-beta.20261027.1", savedChannel: "latest" });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("startup");

        assert.equal((yield* updates.getState).channel, "latest");
        assert.deepEqual(harness.checkAllowedDowngrade, [false]);
        harness.emit("update-available", { version: "1.2.3" });
        yield* flushCallbacks;
        assert.isNull((yield* updates.getState).availableVersion);
        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "1.2.4");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("offers a saved Beta track's newer build to a Stable build across a restart", () => {
    const harness = makeHarness({ savedChannel: "beta" });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("startup");
        harness.emit("update-available", { version: "1.2.3-beta.20261027.1" });
        yield* flushCallbacks;

        assert.equal((yield* updates.getState).channel, "beta");
        assert.isNull((yield* updates.getState).availableVersion);
        assert.deepEqual(harness.checkAllowedDowngrade, [false]);

        harness.emit("update-available", { version: "1.2.4-beta.20261027.1" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "1.2.4-beta.20261027.1");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("never offers an older Beta to a Beta build's own checks", () => {
    const harness = makeHarness({ appVersion: "1.2.4-beta.20261027.1" });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("poll");

        assert.equal((yield* updates.getState).channel, "beta");
        assert.deepEqual(harness.checkAllowedDowngrade, [false]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});

describe("DesktopUpdates under a managed policy (Scient)", () => {
  const message = "Example Corp manages T3 Code updates.";
  const managed = (
    policy: Partial<DesktopUpdatePolicy.UpdatePolicy>,
  ): DesktopUpdatePolicy.UpdatePolicy => ({
    ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
    message,
    ...policy,
  });

  // regression: the public feed for the channel replaced the administrator's mirror
  it.effect("keeps the administrator's feed on every channel", () => {
    const harness = makeHarness({
      env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
      policy: managed({ feedUrl: "https://updates.example.com/t3code" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.setChannel("beta");
        yield* updates.setChannel("latest");
        assert.deepEqual(harness.feedUrls(), [
          { provider: "generic", url: "https://updates.example.com/t3code" },
        ]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});

it.effect.each(["quit", "idle"] as const)(
  "automatic %s saves twice and selects the native relaunch mode",
  (reason) => {
    let saves = 0;
    const harness = makeHarness({
      saveBeforeInstall: Effect.sync(() => {
        saves++;
        return true;
      }),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        const result = yield* updates.installPrepared("1.2.4", {
          automatic: { reason, safe: Effect.succeed(true) },
        });
        assert.isTrue(result.accepted);
        assert.isFalse(result.failed);
        assert.equal(saves, 2);
        assert.deepEqual(harness.relaunches, [reason === "idle"]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  },
);

it.effect.each([1, 2, 3])(
  "work arriving at safety check %s postpones without stopping backends or holding input",
  (barrier) => {
    let checks = 0;
    let releases = 0;
    let stops = 0;
    const harness = makeHarness({
      releaseAfterInstallFailure: Effect.sync(() => {
        releases++;
      }),
      stopBackend: Effect.sync(() => {
        stops++;
      }),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        const desktop = yield* DesktopState.DesktopState;
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        const result = yield* updates.installPrepared("1.2.4", {
          automatic: { reason: "idle", safe: Effect.sync(() => ++checks !== barrier) },
        });
        assert.isFalse(result.accepted);
        assert.isFalse(result.failed);
        assert.equal(result.state.status, "downloaded");
        // Admission precedes the first save and acquires no editing lock.
        assert.equal(releases, barrier === 1 ? 0 : 1);
        assert.equal(stops, 0);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.isFalse(yield* Ref.get(desktop.quitting));
        assert.isFalse(yield* updates.isActionActive);
        assert.isTrue((yield* updates.installPrepared("1.2.4")).accepted);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  },
);

it.effect.each(["pending", "native-error"] as const)(
  "Quit records no speculative handoff for %s",
  (scenario) => {
    const { harness, outcomes, layer } = recordingHarness({
      prepareUpdate: () =>
        scenario === "pending"
          ? Effect.never
          : Effect.fail(
              new ElectronUpdater.ElectronUpdaterPrepareUpdateError({
                channel: null,
                cause: new Error("native error"),
              }),
            ),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        const install = yield* updates
          .installPrepared("1.2.4", {
            automatic: { reason: "quit", safe: Effect.succeed(true) },
          })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("6 seconds");
        assert.isFalse((yield* Fiber.join(install)).failed);
        assert.deepEqual(
          outcomes("install").map((event) => event.outcome),
          scenario === "pending" ? [] : ["failed"],
        );
        assert.equal(harness.installRecords.size, 0);
      }),
    ).pipe(Effect.provide(layer));
  },
);

describe("DesktopUpdates install at launch", () => {
  const ARCHIVE = "/cache/Scient-1.2.4.zip";
  const ready = (version = "1.2.4", readySince = 0) =>
    JSON.stringify({ version, readySince, downloadedFile: ARCHIVE });

  /** A feed offering `offered`, whose archive is already in electron-updater's cache. */
  function launch(
    options: UpdatesHarnessOptions & { readonly offered?: string } = {},
    beforeRecord?: Parameters<typeof recordingHarness>[1],
  ) {
    const offered = options.offered ?? "1.2.4";
    let emit: (eventName: string, payload?: unknown) => void = () => {};
    const recording = recordingHarness(
      {
        readyRecord: ready(),
        checkForUpdates: Effect.sync(() => emit("update-available", { version: offered })),
        // A cached archive is verified, not transferred: no progress events.
        downloadUpdate: Effect.sync(() =>
          emit("update-downloaded", { version: offered, downloadedFile: ARCHIVE }),
        ),
        ...options,
      },
      beforeRecord,
    );
    emit = recording.harness.emit;
    return recording;
  }

  /** No shutdown is requested; `activationPending` says whether a file or link opened the app. */
  const runLaunch = Effect.fn("test.runLaunch")(function* (
    activationPending: Effect.Effect<boolean> = Effect.succeed(false),
  ) {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    yield* updates.configure;
    let attempts = 0;
    const fiber = yield* updates
      .installReadyUpdateAtLaunch({
        onAttempt: Effect.sync(() => {
          attempts += 1;
        }),
        shutdown: { awaitRequest: Effect.never, isRequested: Effect.succeed(false) },
        activationPending,
      })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust("2 seconds");
    const result = yield* Fiber.join(fiber);
    // A skip is journaled in the background.
    yield* flushCallbacks;
    return { result, attempts };
  });

  it.effect("installs an update an earlier run downloaded, before the app starts", () => {
    const { harness, outcomes, layer } = launch();
    return Effect.scoped(
      Effect.gen(function* () {
        const { result, attempts } = yield* runLaunch();
        assert.equal(result, "handed-off");
        assert.equal(attempts, 1);
        // Reopens after installing, as an idle restart does.
        assert.deepEqual(harness.relaunches, [true]);
        assert.deepEqual(
          outcomes("install").map(({ outcome, trigger, installMode }) => ({
            outcome,
            trigger,
            installMode,
          })),
          [{ outcome: "handoff-attempted", trigger: "background", installMode: "launch" }],
        );
        // The next launch reports how this install began, and never starts it again.
        const [installRecord] = [...harness.installRecords.values()];
        assert.equal(JSON.parse(installRecord ?? "{}").installMode, "launch");
        assert.isTrue(JSON.parse(harness.readyRecord() ?? "{}").launchAttempted);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect.each(["off", "not-applied", "archive-gone"] as const)(
    "leaves the update and starts as usual when %s",
    (scenario) => {
      const { harness, outcomes, layer } = launch(
        scenario === "not-applied"
          ? {
              installRecord: JSON.stringify({
                fromVersion: "1.2.3",
                targetVersion: "1.2.4",
                startedAt: 0,
              }),
            }
          : {},
      );
      if (scenario === "archive-gone") harness.deletedFiles.add(ARCHIVE);
      return Effect.scoped(
        Effect.gen(function* () {
          if (scenario === "off") {
            yield* (yield* DesktopAppSettings.DesktopAppSettings).setAutomaticUpdates(false);
          }
          const { result, attempts } = yield* runLaunch();
          assert.equal(result, "skipped");
          assert.equal(attempts, 0);
          assert.equal(harness.checkCount(), 0);
          assert.equal(harness.quitAndInstalls(), 0);
          assert.deepEqual(
            outcomes("install").map(({ outcome, installMode, skipReason }) => ({
              outcome,
              installMode,
              skipReason,
            })),
            [
              {
                outcome: "skipped",
                installMode: "launch",
                skipReason: scenario === "off" ? "automatic-off" : "not-installable",
              },
            ],
          );
        }),
      ).pipe(Effect.provide(layer));
    },
  );

  it.effect.each(["check-failed", "newer-offer"] as const)(
    "starts as usual without installing when %s",
    (scenario) => {
      const { harness, outcomes, layer } = launch(
        scenario === "check-failed"
          ? {
              checkForUpdates: Effect.fail(
                new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
                  channel: "latest",
                  cause: new Error("offline"),
                }),
              ),
            }
          : { offered: "1.2.5" },
      );
      return Effect.scoped(
        Effect.gen(function* () {
          const { result, attempts } = yield* runLaunch();
          assert.equal(result, "skipped");
          assert.equal(attempts, 1);
          assert.equal(harness.quitAndInstalls(), 0);
          assert.deepEqual(
            outcomes("install").map(({ skipReason }) => skipReason),
            [scenario],
          );
        }),
      ).pipe(Effect.provide(layer));
    },
  );

  it.effect("leaves the update when a file or link opened the app, without checking", () => {
    const { harness, outcomes, layer } = launch();
    return Effect.scoped(
      Effect.gen(function* () {
        const { result, attempts } = yield* runLaunch(Effect.succeed(true));
        assert.equal(result, "skipped");
        assert.equal(attempts, 0);
        assert.equal(harness.checkCount(), 0);
        assert.deepEqual(
          outcomes("install").map(({ skipReason }) => skipReason),
          ["pending-open"],
        );
        // Not counted as a launch attempt: the next plain launch may still install it.
        assert.isUndefined(JSON.parse(harness.readyRecord() ?? "{}").launchAttempted);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("a file or link that arrives while the update prepares postpones the handoff", () => {
    const preparing = gate();
    let opened = false;
    const { harness, outcomes, layer } = launch({
      platform: "darwin",
      prepareUpdate: () => preparing.wait.pipe(Effect.asVoid),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const fiber = yield* updates
          .installReadyUpdateAtLaunch({
            onAttempt: Effect.void,
            shutdown: { awaitRequest: Effect.never, isRequested: Effect.succeed(false) },
            activationPending: Effect.sync(() => opened),
          })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        assert.equal((yield* updates.getState).status, "preparing");
        opened = true;
        preparing.open();
        yield* TestClock.adjust("1 second");
        assert.equal(yield* Fiber.join(fiber), "skipped");
        assert.equal(harness.quitAndInstalls(), 0);
        assert.isFalse(yield* updates.isActionActive);
        assert.deepEqual(
          outcomes("install").map(({ outcome, skipReason }) => skipReason ?? outcome),
          ["pending-open"],
        );
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("startup never waits on the facts journal to record a skip", () => {
    const journal = gate();
    const { harness, outcomes, layer } = launch({}, () => journal.wait.pipe(Effect.asVoid));
    return Effect.scoped(
      Effect.gen(function* () {
        yield* (yield* DesktopAppSettings.DesktopAppSettings).setAutomaticUpdates(false);
        const { result } = yield* runLaunch();
        assert.equal(result, "skipped");
        assert.equal(harness.checkCount(), 0);
        journal.open();
        yield* TestClock.adjust("1 second");
        assert.deepEqual(
          outcomes("install").map(({ skipReason }) => skipReason),
          ["automatic-off"],
        );
      }),
    ).pipe(Effect.provide(layer));
  });

  /** A gate the test opens; effects waiting on it resume in order. */
  function gate() {
    let open: (fail?: boolean) => void = () => {};
    const promise = new Promise<boolean>((resolve) => {
      open = (fail = false) => resolve(fail);
    });
    return { wait: Effect.promise(() => promise), open: (fail?: boolean) => open(fail) };
  }

  /** The launch install with the lifecycle's shutdown request, which a Quit or a signal makes. */
  const startLaunch = Effect.gen(function* () {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    yield* updates.configure;
    const shutdown = yield* Deferred.make<void>();
    const fiber = yield* updates
      .installReadyUpdateAtLaunch({
        onAttempt: Effect.void,
        shutdown: {
          awaitRequest: Deferred.await(shutdown),
          isRequested: Deferred.isDone(shutdown),
        },
        activationPending: Effect.succeed(false),
      })
      .pipe(Effect.forkChild);
    return { fiber, requestShutdown: Deferred.succeed(shutdown, undefined) };
  });

  it.effect("a slow Mac Quit leaves the verified update for one longer launch attempt", () => {
    const first = recordingHarness({ platform: "darwin", prepareUpdate: () => Effect.never });
    return Effect.gen(function* () {
      const record = yield* Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        first.harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: ARCHIVE });
        yield* Stream.runHead(changes);
        const quit = yield* updates
          .installPrepared("1.2.4", {
            automatic: { reason: "quit", safe: Effect.succeed(true) },
          })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("5 seconds");
        assert.isTrue((yield* Fiber.join(quit)).accepted);
        assert.equal(first.harness.quitAndInstalls(), 0);
        assert.equal(first.harness.installRecords.size, 0);
        const record = first.harness.readyRecord();
        assert.isDefined(record);
        return record;
      }).pipe(Effect.scoped, Effect.provide(first.layer));

      const second = launch({
        platform: "darwin",
        readyRecord: record,
        // On Intel, even a cache hit can spend over 15 seconds hashing and copying the ZIP.
        downloadUpdate: Effect.sleep("25 seconds").pipe(
          Effect.map(() =>
            second.harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: ARCHIVE }),
          ),
        ),
        prepareUpdate: () => Effect.sleep("86 seconds"),
      });
      yield* Effect.gen(function* () {
        const { fiber } = yield* startLaunch;
        yield* TestClock.adjust("105 seconds");
        assert.isTrue(yield* (yield* DesktopUpdates.DesktopUpdates).isActionActive);
        assert.equal(second.harness.quitAndInstalls(), 0);
        yield* TestClock.adjust("8 seconds");
        assert.equal(yield* Fiber.join(fiber), "handed-off");
        assert.deepEqual(second.harness.relaunches, [true]);
        assert.isTrue(JSON.parse(second.harness.readyRecord() ?? "{}").launchAttempted);
      }).pipe(Effect.scoped, Effect.provide(second.layer));
    });
  });

  it.effect.each(["timeout", "link", "quit", "windows", "transfer"] as const)(
    "a slow archive check releases startup on %s without spending the install attempt",
    (reason) => {
      const { harness, layer } = launch({
        platform: reason === "windows" ? "win32" : "darwin",
        downloadUpdate: Effect.never,
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          const stop = yield* Deferred.make<void>();
          let opened = false;
          const fiber = yield* updates
            .installReadyUpdateAtLaunch({
              onAttempt: Effect.void,
              shutdown: { awaitRequest: Deferred.await(stop), isRequested: Deferred.isDone(stop) },
              activationPending: Effect.sync(() => opened),
            })
            .pipe(Effect.forkChild);
          yield* TestClock.adjust("2 seconds");
          if (reason === "link") opened = true;
          if (reason === "quit") yield* Deferred.succeed(stop, undefined);
          if (reason === "transfer") harness.emit("download-progress", { percent: 25 });
          if (reason === "timeout") {
            yield* TestClock.adjust("42 seconds");
            assert.isUndefined(fiber.pollUnsafe());
            yield* TestClock.adjust("2 seconds");
          } else {
            yield* TestClock.adjust(
              reason === "windows" || reason === "transfer" ? "14 seconds" : "1 second",
            );
          }
          assert.isDefined(fiber.pollUnsafe());
          assert.equal(yield* Fiber.join(fiber), "skipped");
          assert.isUndefined(JSON.parse(harness.readyRecord() ?? "{}").launchAttempted);
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(layer));
    },
  );

  it.effect.each(["timeout", "quit", "link"] as const)(
    "a slow Mac launch preparation yields to %s and never restarts later",
    (reason) => {
      const preparing = gate();
      let opened = false;
      const { harness, layer } = launch({
        platform: "darwin",
        prepareUpdate: () => preparing.wait.pipe(Effect.asVoid),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          const stop = yield* Deferred.make<void>();
          const fiber = yield* updates
            .installReadyUpdateAtLaunch({
              onAttempt: Effect.void,
              shutdown: { awaitRequest: Deferred.await(stop), isRequested: Deferred.isDone(stop) },
              activationPending: Effect.sync(() => opened),
            })
            .pipe(Effect.forkChild);
          yield* TestClock.adjust("85 seconds");
          assert.isTrue(yield* updates.isActionActive);
          if (reason === "quit") yield* Deferred.succeed(stop, undefined);
          if (reason === "link") opened = true;
          yield* TestClock.adjust(reason === "timeout" ? "36 seconds" : "1 second");
          assert.isFalse(yield* updates.isActionActive);
          assert.equal(yield* Fiber.join(fiber), "skipped");
          preparing.open();
          yield* TestClock.adjust("1 second");
          assert.equal(harness.quitAndInstalls(), 0);
          assert.equal(harness.installRecords.size, 0);
          assert.isTrue(JSON.parse(harness.readyRecord() ?? "{}").launchAttempted);
        }),
      ).pipe(Effect.provide(layer));
    },
  );

  it.effect("a shutdown while the update prepares stops it, and leaves `quitting` set", () => {
    const preparing = gate();
    const { harness, layer } = launch({ prepareUpdate: () => preparing.wait.pipe(Effect.asVoid) });
    return Effect.scoped(
      Effect.gen(function* () {
        const state = yield* DesktopState.DesktopState;
        const { fiber, requestShutdown } = yield* startLaunch;
        yield* TestClock.adjust("2 seconds");
        assert.equal((yield* (yield* DesktopUpdates.DesktopUpdates).getState).status, "preparing");
        // The lifecycle marks the app quitting, then requests its shutdown.
        yield* Ref.set(state.quitting, true);
        yield* requestShutdown;
        yield* TestClock.adjust("1 second");
        assert.equal(yield* Fiber.join(fiber), "skipped");
        assert.isTrue(yield* Ref.get(state.quitting));
        // Preparation finishing late hands nothing off.
        preparing.open();
        yield* TestClock.adjust("1 minute");
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect.each([
    ["staging", "win32"],
    ["handoff bookkeeping", "win32"],
    ["handoff bookkeeping", "darwin"],
  ] as const)(
    "a shutdown during %s on %s installs without reopening Scient",
    ([step, platform]) => {
      const blocked = gate();
      let reached = false;
      const block = Effect.sync(() => {
        reached = true;
      }).pipe(Effect.andThen(blocked.wait), Effect.asVoid);
      const { harness, layer } = launch(
        { platform, ...(step === "staging" ? { prepareInstall: block } : {}) },
        (name, properties) =>
          step === "handoff bookkeeping" &&
          name === "app.update.outcome" &&
          properties.outcome === "handoff-attempted"
            ? block
            : Effect.void,
      );
      return Effect.scoped(
        Effect.gen(function* () {
          const { fiber, requestShutdown } = yield* startLaunch;
          yield* TestClock.adjust("2 seconds");
          assert.isTrue(reached);
          assert.equal(harness.quitAndInstalls(), 0);
          yield* requestShutdown;
          blocked.open();
          assert.equal(yield* Fiber.join(fiber), "handed-off");
          // Not reopening is decided only from the shutdown request, so on macOS, where the
          // installer then leaves the exit to the lifecycle, that shutdown is already under way.
          assert.deepEqual(harness.relaunches, [false]);
          assert.equal(harness.updateRestartMarkers.size, 0);
        }),
      ).pipe(Effect.provide(layer));
    },
  );

  it.effect("without a shutdown request, the handoff leaves the installer to reopen Scient", () => {
    const blocked = gate();
    const { harness, layer } = launch({ platform: "darwin" }, (name, properties) =>
      name === "app.update.outcome" && properties.outcome === "handoff-attempted"
        ? blocked.wait.pipe(Effect.asVoid)
        : Effect.void,
    );
    return Effect.scoped(
      Effect.gen(function* () {
        const state = yield* DesktopState.DesktopState;
        const { fiber } = yield* startLaunch;
        yield* TestClock.adjust("2 seconds");
        // The install marks the app quitting; nothing requested a shutdown.
        assert.isTrue(yield* Ref.get(state.quitting));
        blocked.open();
        assert.equal(yield* Fiber.join(fiber), "handed-off");
        // The installer quits and reopens the app itself: nothing waits on a shutdown.
        assert.deepEqual(harness.relaunches, [true]);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("gives the updater back when interrupted while recording its attempt", () => {
    const writing = gate();
    let writes = 0;
    const { harness, layer } = launch({
      beforeReadyRecordWrite: Effect.suspend(() =>
        ++writes === 1 ? Effect.void : writing.wait.pipe(Effect.asVoid),
      ),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        const { fiber } = yield* startLaunch;
        yield* TestClock.adjust("1 second");
        // Held in the attempt record's write, with the updater reserved.
        assert.isTrue(yield* updates.isActionActive);
        yield* Fiber.interrupt(fiber);
        assert.isFalse(yield* updates.isActionActive);
        writing.open();
        const checks = harness.checkCount();
        yield* updates.check("poll");
        assert.equal(harness.checkCount(), checks + 1);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("gives the updater back when its attempt cannot be recorded in time", () => {
    const writing = gate();
    let writes = 0;
    const { harness, layer, outcomes } = launch({
      beforeReadyRecordWrite: Effect.suspend(() =>
        ++writes === 1 ? Effect.void : writing.wait.pipe(Effect.asVoid),
      ),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        const { fiber } = yield* startLaunch;
        yield* TestClock.adjust("7 seconds");
        assert.equal(yield* Fiber.join(fiber), "skipped");
        assert.deepEqual(
          outcomes("install").map(({ skipReason }) => skipReason),
          ["not-installable"],
        );
        assert.isFalse(yield* updates.isActionActive);
        assert.equal(harness.quitAndInstalls(), 0);
        writing.open();
        const checks = harness.checkCount();
        yield* updates.check("poll");
        assert.equal(harness.checkCount(), checks + 1);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect.each(["once", "always"] as const)(
    "a ready-record rename that fails %s keeps the record whole and leaves no temp file",
    (failing) => {
      let renames = 0;
      const { harness, layer } = launch({
        readyRecord: undefined,
        renameReadyRecord: Effect.suspend(() =>
          ++renames === 1 || failing === "always"
            ? Effect.fail(
                PlatformError.systemError({
                  module: "FileSystem",
                  method: "rename",
                  _tag: "Busy",
                  pathOrDescriptor: "desktop-update-ready.json",
                }),
              )
            : Effect.void,
        ),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: ARCHIVE });
          yield* flushCallbacks;
          yield* TestClock.adjust("1 second");
          if (failing === "once") {
            assert.equal(JSON.parse(harness.readyRecord() ?? "{}").version, "1.2.4");
          } else {
            assert.isUndefined(harness.readyRecord());
            assert.equal(renames, 3);
          }
          assert.equal(harness.readyRecordTemps(), 0);
        }),
      ).pipe(Effect.provide(layer));
    },
  );

  it.effect("an install at launch never waits behind another check", () => {
    const checking = gate();
    const { harness, layer } = launch({
      readyRecord: undefined,
      checkForUpdates: checking.wait.pipe(Effect.asVoid),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: ARCHIVE });
        yield* flushCallbacks;
        const check = yield* updates.check("poll").pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.isTrue(yield* updates.isActionActive);
        // Answered at once: Quit during a launch must never wait on the network.
        const result = yield* updates.installPrepared("1.2.4", {
          automatic: { reason: "launch", safe: Effect.succeed(true) },
        });
        assert.isFalse(result.accepted);
        assert.equal(harness.quitAndInstalls(), 0);
        checking.open();
        yield* Fiber.join(check);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("an older ready-record write never lands after a newer one", () => {
    const first = gate();
    let writes = 0;
    const { harness, layer } = launch({
      readyRecord: undefined,
      beforeReadyRecordWrite: Effect.suspend(() =>
        ++writes === 1 ? first.wait.pipe(Effect.asVoid) : Effect.void,
      ),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        // Two downloads of the same version: the first write stalls, the second carries more.
        harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: ARCHIVE });
        yield* flushCallbacks;
        harness.emit("update-downloaded", {
          version: "1.2.4",
          downloadedFile: "/cache/Scient-1.2.4-again.zip",
        });
        yield* flushCallbacks;
        first.open();
        yield* TestClock.adjust("1 second");
        assert.equal(writes, 2);
        assert.equal(
          JSON.parse(harness.readyRecord() ?? "{}").downloadedFile,
          "/cache/Scient-1.2.4-again.zip",
        );
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("a shutdown while the launch checks the feed ends the wait", () => {
    const checking = gate();
    const { harness, outcomes, layer } = launch({
      checkForUpdates: checking.wait.pipe(Effect.asVoid),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const { fiber, requestShutdown } = yield* startLaunch;
        yield* TestClock.adjust("1 second");
        yield* requestShutdown;
        assert.equal(yield* Fiber.join(fiber), "skipped");
        assert.equal(harness.quitAndInstalls(), 0);
        assert.deepEqual(outcomes("install"), []);
        checking.open();
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect.each(["late success", "late failure"] as const)(
    "a check past the launch's wait keeps its reservation and its own outcome (%s)",
    (scenario) => {
      const checking = gate();
      let emit: (eventName: string, payload?: unknown) => void = () => {};
      const recording = launch({
        checkForUpdates: checking.wait.pipe(
          Effect.flatMap((fail) =>
            fail
              ? Effect.fail(
                  new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
                    channel: "latest",
                    cause: new Error("offline"),
                  }),
                )
              : Effect.sync(() => emit("update-not-available", { version: "1.2.3" })),
          ),
        ),
      });
      emit = recording.harness.emit;
      const { harness, outcomes, layer } = recording;
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          const { fiber: launchFiber } = yield* startLaunch;
          yield* TestClock.adjust("11 seconds");
          assert.equal(yield* Fiber.join(launchFiber), "skipped");
          assert.deepEqual(
            outcomes("install").map(({ skipReason }) => skipReason),
            ["check-failed"],
          );
          // Still the check's: nothing else can act on the updater until it answers.
          assert.isTrue(yield* updates.isActionActive);
          checking.open(scenario === "late failure");
          yield* TestClock.adjust("1 second");
          assert.isFalse(yield* updates.isActionActive);
          const checks = outcomes("check");
          assert.deepEqual(
            checks.map(({ outcome }) => outcome),
            ["started", scenario === "late failure" ? "failed" : "completed"],
          );
          assert.equal(checks[0]?.attemptRef, checks[1]?.attemptRef);
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(layer));
    },
  );

  it.effect("a launch install that began once is not started again at launch", () => {
    const { harness, outcomes, layer } = launch({
      readyRecord: JSON.stringify({
        version: "1.2.4",
        readySince: 0,
        downloadedFile: ARCHIVE,
        launchAttempted: true,
      }),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const { result, attempts } = yield* runLaunch();
        assert.equal(result, "skipped");
        assert.equal(attempts, 0);
        assert.equal(harness.checkCount(), 0);
        assert.deepEqual(
          outcomes("install").map(({ skipReason }) => skipReason),
          ["launch-tried"],
        );
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("a failed launch install is remembered, so the next launch starts at once", () => {
    const { harness, outcomes, layer } = launch({
      prepareUpdate: () =>
        Effect.fail(
          new ElectronUpdater.ElectronUpdaterPrepareUpdateError({
            channel: null,
            cause: new Error("signature"),
          }),
        ),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const { result } = yield* runLaunch();
        assert.equal(result, "failed");
        assert.equal(harness.quitAndInstalls(), 0);
        assert.deepEqual(
          outcomes("install").map(({ outcome }) => outcome),
          ["failed"],
        );
        assert.isTrue(JSON.parse(harness.readyRecord() ?? "{}").launchAttempted);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("never starts a launch install it could not record", () => {
    const { harness, layer, outcomes } = launch({
      beforeReadyRecordWrite: Effect.fail(
        PlatformError.systemError({
          module: "FileSystem",
          method: "writeFileString",
          _tag: "PermissionDenied",
          pathOrDescriptor: "desktop-update-ready.json",
        }),
      ),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const { result } = yield* runLaunch();
        assert.equal(result, "skipped");
        assert.equal(harness.quitAndInstalls(), 0);
        assert.deepEqual(
          outcomes("install").map(({ skipReason }) => skipReason),
          ["not-installable"],
        );
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("publishes a finished download before its ready record reaches the disk", () => {
    const writing = gate();
    const { harness, layer } = launch({
      readyRecord: undefined,
      beforeReadyRecordWrite: writing.wait.pipe(Effect.asVoid),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: ARCHIVE });
        yield* Stream.runHead(changes);
        yield* flushCallbacks;
        const state = yield* updates.getState;
        assert.equal(state.status, "downloaded");
        assert.equal(state.downloadedVersion, "1.2.4");
        assert.isUndefined(harness.readyRecord());
        writing.open();
        yield* TestClock.adjust("1 second");
        assert.equal(JSON.parse(harness.readyRecord() ?? "{}").version, "1.2.4");
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("does nothing without an update an earlier run downloaded", () => {
    const { harness, outcomes, layer } = launch({ readyRecord: undefined });
    return Effect.scoped(
      Effect.gen(function* () {
        const { result, attempts } = yield* runLaunch();
        assert.equal(result, "none");
        assert.equal(attempts, 0);
        assert.equal(harness.checkCount(), 0);
        assert.deepEqual(outcomes("install"), []);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("forgets a ready update once this version or a newer one runs", () => {
    const { harness, layer } = launch({ readyRecord: ready("1.2.3") });
    return Effect.scoped(
      Effect.gen(function* () {
        const { result } = yield* runLaunch();
        assert.equal(result, "none");
        assert.isUndefined(harness.readyRecord());
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("counts a ready update's wait from its first download, across launches", () => {
    const { harness, recorded, layer } = launch({ readyRecord: ready("1.2.4", 0) });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* TestClock.adjust("2 days");
        yield* updates.configure;
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: ARCHIVE });
        yield* Stream.runHead(changes);
        yield* flushCallbacks;
        const summary = recorded
          .filter(({ name }) => name === "app.update.summary")
          .map(({ properties }) => properties)
          .find(({ status }) => status === "downloaded");
        assert.equal(summary?.readyAgeMs, 2 * 86_400_000);
        assert.equal(JSON.parse(harness.readyRecord() ?? "{}").readySince, 0);
      }),
    ).pipe(Effect.provide(layer));
  });
});
