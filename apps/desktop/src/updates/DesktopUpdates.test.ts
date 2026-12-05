import * as NodeModule from "node:module";

import { assert, describe, it } from "@effect/vitest";
import { DESKTOP_UPDATE_RESTART_MARKER_FILE } from "@t3tools/contracts";
import { computeReleaseNotes } from "electron-updater/out/providers/GitHubProvider.js";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { flushCallbacks, makeHarness } from "./updatesTestHarness.ts";

type ReleaseFeed = Parameters<typeof computeReleaseNotes>[2];
type RunningVersion = Parameters<typeof computeReleaseNotes>[0];

// electron-updater's own dependencies, which apps/desktop does not declare.
const requireFromUpdater = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("electron-updater"),
);
const { parseXml } = requireFromUpdater("builder-util-runtime") as {
  parseXml: (xml: string) => ReleaseFeed;
};
const semver = requireFromUpdater("semver") as { parse: (version: string) => RunningVersion };

const releaseTitle = (version: string) =>
  version.includes("-nightly.")
    ? `T3 Code Nightly ${version} (0123456789ab)`
    : `T3 Code v${version}`;

const releaseFeed = (...versions: ReadonlyArray<string>) =>
  parseXml(
    `<feed xmlns="http://www.w3.org/2005/Atom">${versions
      .map(
        (version) =>
          `<entry><link rel="alternate" type="text/html" href="https://github.com/pingdotgg/t3code/releases/tag/v${version}"/><title>${releaseTitle(version)}</title><content type="html">&lt;ul&gt;&lt;li&gt;${version} change&lt;/li&gt;&lt;/ul&gt;</content></entry>`,
      )
      .join("")}</feed>`,
  );

/** The update info electron-updater's GitHub provider reports when /releases/latest names `version`. */
const stableUpdateInfo = (
  feed: ReleaseFeed,
  version: string,
  runningVersion: string,
  fullChangelog: boolean,
) => {
  const latestRelease =
    feed
      .getElements("entry")
      .find((entry) => entry.element("link").attribute("href").endsWith(`/tag/v${version}`)) ??
    feed.element("entry");
  return {
    version,
    releaseName: latestRelease.elementValueOrEmpty("title"),
    releaseNotes: computeReleaseNotes(
      semver.parse(runningVersion),
      fullChangelog,
      feed,
      latestRelease,
    ),
  };
};

describe("DesktopUpdates", () => {
  // SCIENT-FORK:START desktop-release-channels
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
  // SCIENT-FORK:END desktop-release-channels

  it.effect("updates Linux .deb installs and leaves other non-AppImage installs off", () =>
    Effect.gen(function* () {
      const linuxState = (packageType: string | undefined) =>
        Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            const desktopState = yield* DesktopState.DesktopState;
            yield* updates.configure;
            return {
              state: yield* updates.getState,
              canInstallUpdates: yield* Ref.get(desktopState.canInstallUpdates),
            };
          }),
        ).pipe(Effect.provide(makeHarness({ platform: "linux", packageType }).layer));

      const deb = yield* linuxState("deb\n");
      assert.equal(deb.state.status, "idle");
      assert.isTrue(deb.canInstallUpdates);

      const unmarked = yield* linuxState(undefined);
      assert.equal(unmarked.state.status, "disabled");
      assert.isFalse(unmarked.canInstallUpdates);
    }),
  );

  // SCIENT-FORK:START desktop-release-channels
  it.effect(
    "carries a Beta through download, restart preparation and the existing install boundary",
    () => {
      const harness = makeHarness();
      const version = "1.2.4-beta.20261010.1";
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* updates.setChannel("beta");
          harness.emit("update-available", { version });
          yield* flushCallbacks;
          assert.equal((yield* updates.getState).availableVersion, version);
          assert.isTrue((yield* updates.download).accepted);
          harness.emit("update-downloaded", { version });
          yield* flushCallbacks;
          assert.equal((yield* updates.getState).downloadedVersion, version);
          const result = yield* updates.installPrepared(version);
          assert.isTrue(result.accepted);
          assert.isFalse(result.failed);
          // Native installation completes after this process exits.
          assert.isFalse(result.completed);
          assert.equal(harness.quitAndInstalls(), 1);
          const desktopState = yield* DesktopState.DesktopState;
          assert.isTrue(yield* Ref.get(desktopState.quitting));
          assert.equal(harness.updateRestartMarkers.size, 1);
          assert.equal(result.state.channel, "beta");
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );
  // SCIENT-FORK:END desktop-release-channels

  it.effect("keeps the disabled reason available after configuration and channel changes", () => {
    const harness = makeHarness({ env: { T3CODE_DISABLE_AUTO_UPDATE: "true" } });
    const reason = "Automatic updates are disabled by the T3CODE_DISABLE_AUTO_UPDATE setting.";

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        const configured = yield* updates.getState;
        assert.equal(configured.message, reason);

        // SCIENT-FORK:START desktop-release-channels
        const changed = yield* updates.setChannel("beta");
        assert.equal(changed.channel, "beta");
        // SCIENT-FORK:END desktop-release-channels
        assert.equal(changed.enabled, false);
        assert.equal(changed.status, "disabled");
        assert.equal(changed.message, reason);
        assert.equal(harness.sentStates.at(-1)?.message, reason);
        assert.equal(harness.checkCount(), 0);
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  // SCIENT-FORK:START desktop-release-channels
  it.effect("enables the owned updater after the release gate opens", () => {
    const harness = makeHarness({ env: { SCIENT_NEXT_SAFETY_ENVELOPE: "true" } });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        const state = yield* updates.getState;
        const disabledReason = yield* updates.disabledReason;
        assert.equal(state.enabled, true);
        assert.equal(state.status, "idle");
        assert.isTrue(Option.isNone(disabledReason));
        assert.deepEqual(harness.feedUrls(), [
          { provider: "generic", url: "http://localhost:4141" },
        ]);
        assert.equal(harness.listenerCount(), 7);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("broadcasts every download progress event within ten-percent milestones", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;

        const progress = [0, 1, 2.5, 2.8, 9, 10, 11, 99, 100];
        const firstProgressIndex = harness.sentStates.length;
        for (const percent of progress) {
          harness.emit("download-progress", { percent });
          yield* flushCallbacks;
          assert.equal((yield* updates.getState).downloadPercent, percent);
        }
        assert.deepEqual(
          harness.sentStates.slice(firstProgressIndex).map((state) => state.downloadPercent),
          progress,
        );
        // Transfer completion alone does not make the update installable.
        assert.equal((yield* updates.getState).status, "downloading");
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).status, "downloaded");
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
  // SCIENT-FORK:END desktop-release-channels

  // SCIENT-FORK:START — offered updates download in the background.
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

  it.effect("stops retrying once the app is quitting", () => {
    const { harness, feed } = feedHarness(() => Effect.fail(downloadFailure));

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        const desktopState = yield* DesktopState.DesktopState;
        yield* updates.configure;
        feed.version = "1.2.4";
        yield* updates.check("poll");
        yield* flushCallbacks;
        assert.equal(harness.downloadCount(), 1);

        yield* Ref.set(desktopState.quitting, true);
        yield* TestClock.adjust("1 hour");
        assert.equal(harness.downloadCount(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
  // SCIENT-FORK:END

  it.effect.each([
    {
      name: "shows no notes for a Stable release missing from the releases feed",
      runningVersion: "1.2.3",
      feedVersions: ["1.2.5-nightly.20261102.1", "1.2.5-nightly.20261101.1"],
      expected: [],
    },
    {
      name: "shows a Stable release's own notes from the releases feed",
      runningVersion: "1.2.3",
      feedVersions: ["1.2.5-nightly.20261102.1", "1.2.4", "1.2.4-nightly.20261030.1"],
      expected: [{ version: "1.2.4", items: ["1.2.4 change"], totalItems: 1 }],
    },
    {
      name: "shows a Stable release's notes when switching down from a newer Nightly",
      runningVersion: "1.2.5-nightly.20261027.1",
      feedVersions: ["1.2.5-nightly.20261102.1", "1.2.4"],
      expected: [{ version: "1.2.4", items: ["1.2.4 change"], totalItems: 1 }],
    },
  ])("$name", ({ runningVersion, feedVersions, expected }) => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit(
          "update-available",
          stableUpdateInfo(
            releaseFeed(...feedVersions),
            "1.2.4",
            runningVersion,
            harness.fullChangelog(),
          ),
        );
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.availableVersion, "1.2.4");
        assert.deepEqual(state.releaseNotes, expected);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("preserves a queued installer when the feed has no update", () => {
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
        harness.emit("update-not-available");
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

  it.effect("checks shortly after startup, every hour, and after a wake", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.checkCount(), 1);

        yield* TestClock.adjust("59 minutes");
        assert.equal(harness.checkCount(), 1);

        yield* TestClock.adjust("1 minute");
        assert.equal(harness.checkCount(), 2);

        harness.emit("resume");
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.checkCount(), 3);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps an offered update and retries once when a poll fails", () => {
    let online = true;
    const harness = makeHarness({
      // SCIENT-FORK: the background download failed, so the update is offered again.
      downloadUpdate: Effect.fail(downloadFailure),
      checkForUpdates: Effect.suspend(() =>
        online
          ? Effect.void
          : Effect.fail(
              new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
                channel: null,
                cause: new Error("net::ERR_INTERNET_DISCONNECTED"),
              }),
            ),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-available", {
          version: "1.2.4",
          releaseNotes: "## What's changed\n- fix: queued update",
        });
        yield* flushCallbacks;

        online = false;
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.checkCount(), 1);
        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.availableVersion, "1.2.4");
        // SCIENT-FORK: the download's failure stays; the failed check adds none of its own.
        assert.include(state.message, "failed to download");
        assert.lengthOf(state.releaseNotes, 1);

        online = true;
        yield* TestClock.adjust("2 minutes");
        // SCIENT-FORK: the background download's retry a minute later checks the feed first too.
        assert.equal(harness.checkCount(), 3);
        yield* TestClock.adjust("2 minutes");
        assert.equal(harness.checkCount(), 3);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  // SCIENT-FORK:START desktop-release-channels

  // regression: a354dd9ddc fix(desktop): refresh queued updates before install (#6269)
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
  // SCIENT-FORK:END desktop-release-channels

  it.effect.each([
    { action: "download", offer: "update-available", found: null, accepted: true },
    { action: "install", offer: "update-downloaded", found: null, accepted: true },
    { action: "download", offer: "update-available", found: "1.2.5", accepted: true },
    { action: "install", offer: "update-downloaded", found: "1.2.5", accepted: false },
  ] as const)(
    "a $action waiting out a refresh check acts on what it found ($found)",
    ({ action, offer, found, accepted }) =>
      Effect.gen(function* () {
        const checkStarted = yield* Deferred.make<void>();
        const releaseCheck = yield* Deferred.make<void>();
        const harness = makeHarness({
          checkForUpdates: Deferred.succeed(checkStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseCheck)),
            // electron-updater emits the check's outcome before its promise resolves.
            Effect.andThen(
              Effect.sync(() => {
                if (found !== null) harness.emit("update-available", { version: found });
              }),
            ),
          ),
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            harness.emit(offer, { version: "1.2.4" });
            yield* flushCallbacks;

            const checkFiber = yield* updates.check("poll").pipe(Effect.forkScoped);
            yield* Deferred.await(checkStarted);
            const actionFiber = yield* updates[action].pipe(Effect.forkScoped);
            yield* flushCallbacks;

            yield* Deferred.succeed(releaseCheck, undefined);
            assert.isTrue((yield* Fiber.join(checkFiber)).checked);
            assert.equal((yield* Fiber.join(actionFiber)).accepted, accepted);
            const state = yield* updates.getState;
            assert.equal(state.availableVersion, found ?? "1.2.4");
            if (action === "download") assert.equal(state.status, "downloading");
          }),
        ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
      }),
  );

  it.effect("rejects refresh checks while install is in progress", () =>
    Effect.gen(function* () {
      const installStarted = yield* Deferred.make<void>();
      const releaseInstall = yield* Deferred.make<void>();
      const harness = makeHarness({
        stopBackend: Deferred.succeed(installStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseInstall)),
        ),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* flushCallbacks;

          const installFiber = yield* updates.install.pipe(Effect.forkScoped);
          yield* Deferred.await(installStarted);
          const checksBefore = harness.checkCount();

          const checkResult = yield* updates.check("manual");
          assert.isFalse(checkResult.checked);
          assert.equal(harness.checkCount(), checksBefore);

          yield* Deferred.succeed(releaseInstall, undefined);
          const installResult = yield* Fiber.join(installFiber);
          assert.isTrue(installResult.accepted);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("preserves a queued installer after a background updater error", () => {
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        harness.emit("error", new Error("background updater failure"));
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.status, "error");
        assert.equal(state.downloadedVersion, "1.2.4");
        assert.isNull(state.errorContext);

        const result = yield* updates.install;
        assert.isTrue(result.accepted);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("logs the redacted cause of a rejected update check", () => {
    const cause = Object.assign(
      new Error("request failed for https://user:secret@example.com/update?token=secret"),
      { code: "ERR_UPDATER_LATEST_VERSION_NOT_FOUND" },
    );
    const updaterError = new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
      channel: null,
      cause,
    });
    const harness = makeHarness({ checkForUpdates: Effect.fail(updaterError) });
    const loggedAnnotations: Array<Record<string, unknown>> = [];
    const logger = Logger.make(({ fiber }) => {
      const annotations = fiber.getRef(References.CurrentLogAnnotations);
      if (annotations.errorTag === "ElectronUpdaterCheckForUpdatesError") {
        loggedAnnotations.push(annotations);
      }
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        yield* updates.check("manual");

        const state = yield* updates.getState;
        const loggedAnnotation = loggedAnnotations.at(-1);
        assert.isDefined(loggedAnnotation);
        assert.equal(loggedAnnotation.errorTag, "ElectronUpdaterCheckForUpdatesError");
        assert.isNull(loggedAnnotation.channel);
        assert.equal(
          loggedAnnotation.cause,
          "Error [ERR_UPDATER_LATEST_VERSION_NOT_FOUND]: request failed for [redacted URL]",
        );
        assert.notProperty(loggedAnnotation, "error");
        assert.notInclude(Object.values(loggedAnnotation).map(String).join(" "), "secret");
        assert.equal(
          state.message,
          "Electron updater failed to check for updates on channel default.",
        );
        assert.notInclude(state.message ?? "", "secret");
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestClock.layer(),
          harness.layer,
          Logger.layer([logger], { mergeWithExisting: false }),
        ),
      ),
    );
  });

  it.effect("recovers download state after an unexpected setup failure", () => {
    let disableDifferentialCalls = 0;
    const harness = makeHarness({
      // SCIENT-FORK:START desktop-release-channels
      beforeSetUpdateChannel: Effect.void,
      // SCIENT-FORK:END desktop-release-channels
      setDisableDifferentialDownload: Effect.suspend(() => {
        disableDifferentialCalls += 1;
        return disableDifferentialCalls === 1
          ? Effect.void
          : Effect.die(new Error("download setup failed"));
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;

        const result = yield* updates.download;
        assert.isTrue(result.accepted);
        assert.isFalse(result.completed);

        const failedState = yield* updates.getState;
        assert.equal(failedState.status, "available");
        assert.equal(failedState.errorContext, "download");
        assert.equal(failedState.message, "Desktop update download action failed unexpectedly.");

        // SCIENT-FORK:START desktop-release-channels
        const changedState = yield* updates.setChannel("beta");
        assert.equal(changedState.channel, "beta");
        // SCIENT-FORK:END desktop-release-channels
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("shows why a download failed, not only the channel", () => {
    const harness = makeHarness({
      downloadUpdate: Effect.fail(
        new ElectronUpdater.ElectronUpdaterDownloadUpdateError({
          channel: "nightly",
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

        const result = yield* updates.download;
        assert.isFalse(result.completed);

        const state = yield* updates.getState;
        assert.equal(state.errorContext, "download");
        assert.include(state.message ?? "", "ERR_CONTENT_LENGTH_MISMATCH");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("downloads the newest release published since the last check", () => {
    // electron-updater downloads the release its last checkForUpdates found.
    let published = "1.2.4";
    let lastChecked: string | undefined;
    // SCIENT-FORK: the background download fails once, so the user's download is the next one.
    let backgroundFailed = false;
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => {
        lastChecked = published;
        harness.emit("update-available", { version: published });
      }),
      downloadUpdate: Effect.suspend(() => {
        if (!backgroundFailed) {
          backgroundFailed = true;
          return Effect.fail(downloadFailure);
        }
        harness.emit("update-downloaded", { version: lastChecked });
        return Effect.void;
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("poll");
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "1.2.4");

        published = "1.2.5";
        const result = yield* updates.download;
        yield* flushCallbacks;
        assert.isTrue(result.completed);
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.5");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("refuses a replacement release discovered after the prepared offer", () => {
    let published = "1.2.4";
    let lastChecked: string | undefined;
    let installedVersion: string | null | undefined;
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => {
        lastChecked = published;
        harness.emit("update-available", { version: published });
      }),
      downloadUpdate: Effect.sync(() => {
        harness.emit("update-downloaded", { version: lastChecked });
      }),
      quitAndInstall: Effect.sync(() => {
        installedVersion = harness.sentStates.at(-1)?.downloadedVersion;
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("poll");
        yield* flushCallbacks;
        yield* updates.download;
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");

        published = "1.2.5";
        yield* updates.check("poll");
        yield* flushCallbacks;
        const checksBefore = harness.checkCount();
        const result = yield* updates.installPrepared("1.2.4");
        assert.isFalse(result.accepted);
        assert.equal(harness.checkCount(), checksBefore);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.isUndefined(installedVersion);
        assert.equal(result.state.downloadedVersion, "1.2.5");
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

  it.effect("downloads the known offer when the check before downloading fails", () => {
    let checks = 0;
    let backgroundFailed = false;
    const harness = makeHarness({
      checkForUpdates: Effect.suspend(() => {
        checks += 1;
        if (checks > 1) {
          return Effect.fail(
            new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
              channel: null,
              cause: new Error("offline"),
            }),
          );
        }
        harness.emit("update-available", { version: "1.2.4" });
        return Effect.void;
      }),
      // SCIENT-FORK: the background download fails once, so the user's download is the next one.
      downloadUpdate: Effect.suspend(() => {
        if (!backgroundFailed) {
          backgroundFailed = true;
          return Effect.fail(downloadFailure);
        }
        harness.emit("update-downloaded", { version: "1.2.4" });
        return Effect.void;
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("poll");
        yield* flushCallbacks;

        const result = yield* updates.download;
        yield* flushCallbacks;
        assert.isTrue(result.completed);
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");
        // Remote requests treat a published error after their own check as final.
        assert.notInclude(
          harness.sentStates.map((state) => state.status),
          "error",
        );
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("installs the retained download when a stale feed offers an older release", () => {
    let published: string | null = "1.2.5";
    let installedVersion: string | null | undefined;
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: published })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.5" })),
      quitAndInstall: Effect.sync(() => {
        installedVersion = harness.sentStates.at(-1)?.downloadedVersion;
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("poll");
        yield* updates.download;
        yield* flushCallbacks;

        published = "1.2.4";
        const result = yield* updates.installPrepared("1.2.5");
        assert.isTrue(result.accepted);
        assert.equal(harness.downloadCount(), 1);
        assert.equal(installedVersion, "1.2.5");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each([
    { name: "same version", republished: "1.2.5", checkFails: false, recovers: true },
    { name: "older offer", republished: "1.2.4", checkFails: false, recovers: false },
    { name: "failed check", republished: "1.2.4", checkFails: true, recovers: false },
    { name: "no offer", republished: null, checkFails: false, recovers: false },
  ])("recovers a deleted update download only at its version ($name)", (row) => {
    const preparedFile = "/cache/pending/T3-Code-1.2.5-arm64.zip";
    let published: string | null = "1.2.5";
    let downloadedVersion: string | null = null;
    let installedVersion: string | null = null;
    const harness = makeHarness({
      checkForUpdates: Effect.suspend(() =>
        row.checkFails && published !== "1.2.5"
          ? Effect.fail(
              new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
                channel: null,
                cause: null,
              }),
            )
          : Effect.sync(() =>
              published === null
                ? harness.emit("update-not-available")
                : harness.emit("update-available", { version: published }),
            ),
      ),
      // A failed check leaves electron-updater downloading whatever the feed now serves.
      downloadUpdate: Effect.sync(() => {
        const file = `/cache/pending/T3-Code-${published}-arm64.zip`;
        harness.deletedFiles.delete(file);
        downloadedVersion = published;
        harness.emit("update-downloaded", { version: published, downloadedFile: file });
      }),
      quitAndInstall: Effect.sync(() => {
        installedVersion = downloadedVersion;
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("poll");
        yield* updates.download;
        yield* flushCallbacks;

        harness.deletedFiles.add(preparedFile);
        published = row.republished;
        const result = yield* updates.installPrepared("1.2.5");
        if (row.recovers) {
          assert.isTrue(result.accepted);
          assert.equal(harness.downloadCount(), 2);
          assert.equal(installedVersion, "1.2.5");
        } else {
          assert.isTrue(result.failed);
          assert.equal(harness.downloadCount(), 1);
          assert.equal(harness.quitAndInstalls(), 0);
          assert.equal((yield* updates.getState).errorContext, "download");
        }
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("restores download state and permits retry after interruption", () =>
    Effect.gen(function* () {
      const actionStarted = yield* Deferred.make<void>();
      let disableDifferentialCalls = 0;
      const harness = makeHarness({
        setDisableDifferentialDownload: Effect.suspend(() => {
          disableDifferentialCalls += 1;
          if (disableDifferentialCalls === 1) {
            return Effect.void;
          }
          if (disableDifferentialCalls === 2) {
            return Deferred.succeed(actionStarted, undefined).pipe(Effect.andThen(Effect.never));
          }
          return Effect.void;
        }),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-available", { version: "1.2.4" });
          yield* flushCallbacks;

          const downloadFiber = yield* updates.download.pipe(Effect.forkScoped);
          yield* Deferred.await(actionStarted);
          yield* Fiber.interrupt(downloadFiber);

          const interruptedState = yield* updates.getState;
          assert.equal(interruptedState.status, "available");
          assert.isNull(interruptedState.message);

          const retry = yield* updates.download;
          assert.isTrue(retry.accepted);
          assert.isTrue(retry.completed);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("clears quitting state after an unexpected install setup failure", () => {
    const harness = makeHarness({
      // SCIENT-FORK:START desktop-release-channels
      beforeSetUpdateChannel: Effect.void,
      // SCIENT-FORK:END desktop-release-channels
      stopBackend: Effect.die(new Error("backend stop failed")),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const desktopState = yield* DesktopState.DesktopState;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        const result = yield* updates.install;
        assert.isTrue(result.accepted);
        assert.isFalse(result.completed);
        assert.isFalse(yield* Ref.get(desktopState.quitting));

        const failedState = yield* updates.getState;
        assert.equal(failedState.status, "downloaded");
        assert.equal(failedState.errorContext, "install");
        assert.equal(failedState.message, "Desktop update install action failed unexpectedly.");

        // SCIENT-FORK:START desktop-release-channels
        const changedState = yield* updates.setChannel("beta");
        assert.equal(changedState.channel, "beta");
        // SCIENT-FORK:END desktop-release-channels
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("marks the backend stop for an install as an update restart", () => {
    let markersAtStop: ReadonlyArray<string> = [];
    let inProgressAtStop: string | undefined;
    const harness = makeHarness({
      stopBackend: Effect.sync(() => {
        markersAtStop = [...harness.updateRestartMarkers];
        inProgressAtStop = harness.updateInProgressMarker();
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(1_000);
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        assert.isTrue((yield* updates.install).accepted);
        assert.deepEqual(markersAtStop, [
          environment.path.join(environment.baseDir, "runtime", DESKTOP_UPDATE_RESTART_MARKER_FILE),
        ]);
        // SSH launchers wait on this until the replacement backend publishes its runtime.
        assert.deepEqual(JSON.parse(inProgressAtStop ?? "null"), {
          startedAt: 1_000,
          expiresAt: 61_000,
        });
        assert.isDefined(harness.updateInProgressMarker());
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("records the version an install hands to the installer", () => {
    let recordsAtStop: ReadonlyArray<string> = [];
    const harness = makeHarness({
      stopBackend: Effect.sync(() => {
        recordsAtStop = [...harness.installRecords.values()];
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        assert.isTrue((yield* updates.install).accepted);
        assert.deepEqual(
          recordsAtStop.map((record) => JSON.parse(record)),
          [{ fromVersion: "1.2.3", targetVersion: "1.2.4", startedAt: 0 }],
        );
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("flags an install that did not apply and keeps the flag through checks", () => {
    const harness = makeHarness({
      installRecord: JSON.stringify({ fromVersion: "1.2.3", targetVersion: "1.2.4" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.equal((yield* updates.getState).notAppliedVersion, "1.2.4");
        assert.isDefined(harness.previousInstallRecord());

        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.notAppliedVersion, "1.2.4");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  // regression: #19291 an install that did apply was still flagged as not applied
  it.effect("does not flag an install that applied", () => {
    const harness = makeHarness({
      installRecord: JSON.stringify({ fromVersion: "1.2.2", targetVersion: "1.2.3" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.isUndefined((yield* updates.getState).notAppliedVersion);
        assert.isUndefined(harness.previousInstallRecord());
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("drops the update restart marker when an install is interrupted", () =>
    Effect.gen(function* () {
      const stopping = yield* Deferred.make<void>();
      const harness = makeHarness({
        stopBackend: Deferred.succeed(stopping, undefined).pipe(Effect.andThen(Effect.never)),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* flushCallbacks;

          const installFiber = yield* updates.install.pipe(Effect.forkScoped);
          yield* Deferred.await(stopping);
          assert.equal(harness.updateRestartMarkers.size, 1);
          assert.isDefined(harness.updateInProgressMarker());

          yield* Fiber.interrupt(installFiber);
          assert.equal(harness.updateRestartMarkers.size, 0);
          assert.isUndefined(harness.updateInProgressMarker());
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("keeps windows and restarts backends when quitAndInstall fails", () => {
    const harness = makeHarness({
      quitAndInstall: Effect.fail(
        new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
          channel: "latest",
          isSilent: true,
          isForceRunAfter: true,
          cause: new Error("installer refused"),
        }),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const desktopState = yield* DesktopState.DesktopState;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        const result = yield* updates.install;
        assert.isTrue(result.accepted);
        assert.isFalse(yield* Ref.get(desktopState.quitting));
        assert.deepEqual(harness.installSteps, [
          "closeSshTunnels",
          "quitAndInstall",
          "startBackend",
        ]);
        assert.equal(harness.updateRestartMarkers.size, 0);
        assert.isUndefined(harness.updateInProgressMarker());
        assert.equal(harness.installRecords.size, 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps the disabled primary stopped when quitAndInstall fails", () => {
    const harness = makeHarness({
      backendDesiredRunning: false,
      quitAndInstall: Effect.fail(
        new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
          channel: "latest",
          isSilent: true,
          isForceRunAfter: true,
          cause: new Error("installer refused"),
        }),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        const pool = yield* DesktopBackendPool.DesktopBackendPool;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        const result = yield* updates.install;
        assert.equal(result.state.errorContext, "install");
        assert.deepEqual(harness.installSteps, ["closeSshTunnels", "quitAndInstall"]);
        assert.isFalse((yield* (yield* pool.primary).snapshot).desiredRunning);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("restores only desired-running instances after an installer error event", () => {
    const starts: string[] = [];
    const stops: string[] = [];
    const makeInstance = (id: DesktopBackendPool.BackendInstanceId, initiallyRunning: boolean) => {
      let desiredRunning = initiallyRunning;
      return {
        id,
        label: Effect.succeed(id),
        currentConfig: Effect.succeedNone,
        start: Effect.sync(() => {
          starts.push(id);
          desiredRunning = true;
        }),
        stop: () =>
          Effect.sync(() => {
            stops.push(id);
            desiredRunning = false;
          }),
        snapshot: Effect.sync(() => ({
          desiredRunning,
          ready: false,
          activePid: Option.none(),
          restartAttempt: 0,
          restartScheduled: false,
        })),
        waitForReady: () => Effect.succeed(true),
      } satisfies DesktopBackendPool.DesktopBackendInstance;
    };
    const primary = makeInstance(DesktopBackendPool.PRIMARY_INSTANCE_ID, false);
    const wsl = makeInstance(DesktopBackendPool.BackendInstanceId("wsl:default"), true);
    const harness = makeHarness({ backendInstances: [primary, wsl] });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        yield* updates.install;
        assert.sameMembers(stops, [primary.id, wsl.id]);
        assert.isFalse((yield* wsl.snapshot).desiredRunning);
        const { changes } = yield* updates.subscribe;
        const recovered = yield* Stream.runHead(changes).pipe(Effect.forkChild);
        yield* flushCallbacks;
        harness.emit("error", new Error("native installer refused"));
        assert.equal(Option.getOrThrow(yield* Fiber.join(recovered)).errorContext, "install");

        assert.deepEqual(starts, [wsl.id]);
        assert.isFalse((yield* primary.snapshot).desiredRunning);
        assert.isTrue((yield* wsl.snapshot).desiredRunning);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("holds the install reservation until failed-install recovery finishes", () => {
    const recoveryStarted = Deferred.makeUnsafe<void>();
    const releaseRecovery = Deferred.makeUnsafe<void>();
    const harness = makeHarness({
      quitAndInstall: Effect.fail(
        new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
          channel: "latest",
          isSilent: true,
          isForceRunAfter: true,
          cause: new Error("installer refused"),
        }),
      ),
      startBackend: Deferred.succeed(recoveryStarted, undefined).pipe(
        Effect.andThen(Deferred.await(releaseRecovery)),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        const failedInstall = yield* updates.install.pipe(Effect.forkChild);
        yield* Deferred.await(recoveryStarted);
        assert.isFalse(yield* updates.isInstallActive);

        const overlappingInstall = yield* updates.install;
        assert.isFalse(overlappingInstall.accepted);
        assert.equal(harness.quitAndInstalls(), 1);
        harness.emit("error", new Error("duplicate native installer error"));
        yield* flushCallbacks;
        assert.deepEqual(harness.installSteps, [
          "closeSshTunnels",
          "quitAndInstall",
          "startBackend",
        ]);

        yield* Deferred.succeed(releaseRecovery, undefined);
        const failedResult = yield* Fiber.join(failedInstall);
        assert.equal(failedResult.state.errorContext, "install");

        const retry = yield* updates.install;
        assert.isTrue(retry.accepted);
        assert.equal(harness.quitAndInstalls(), 2);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("rejects a prepared install when the downloaded version changed", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.5" });
        yield* flushCallbacks;

        const result = yield* updates.installPrepared("1.2.4");
        assert.isFalse(result.accepted);
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  // SCIENT-FORK:START desktop-release-channels
  it.effect("honors the product update-channel policy returned by the settings service", () => {
    // SCIENT-FORK:END desktop-release-channels
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        // SCIENT-FORK:START desktop-release-channels
        const state = yield* updates.setChannel("beta");
        const persistedSettings = yield* settings.get;

        assert.equal(state.channel, "beta");
        assert.equal(persistedSettings.updateChannel, "beta");
        // SCIENT-FORK:END desktop-release-channels
        assert.equal(persistedSettings.updateChannelConfiguredByUser, true);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("ignores a finished download from a track it no longer follows", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        // A backed-out switch's download keeps reporting progress until it finishes.
        harness.emit("download-progress", { percent: 40 });
        yield* flushCallbacks;
        harness.emit("update-downloaded", { version: "1.2.4-nightly.20261027.1" });
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.downloadedVersion, null);
        assert.notEqual(state.status, "downloading");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("offers older releases only to checks that leave the running build's track", () => {
    const harness = makeHarness({ beforeSetUpdateChannel: Effect.void });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const before = harness.checkAllowedDowngrade.length;
        yield* updates.setChannel("nightly");
        yield* updates.setChannel("latest");
        yield* updates.check("remote-update", { allowDowngrade: true });

        // Back on its own Stable track the build never needs an older release.
        assert.deepEqual(harness.checkAllowedDowngrade.slice(before), [true, false, true]);
        assert.isFalse(harness.allowDowngrade());
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("re-checks a saved track that differs from the running build's track", () => {
    const harness = makeHarness({
      appVersion: "1.2.4-nightly.20261027.1",
      beforeSetUpdateChannel: Effect.void,
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.setChannel("latest");
        const checks = harness.checkCount();

        yield* updates.setChannel("latest");

        assert.equal(harness.checkCount(), checks + 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("does not persist an unchanged update channel as a user preference", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        const state = yield* updates.setChannel("latest");
        const persistedSettings = yield* settings.get;

        assert.equal(state.channel, "latest");
        assert.equal(persistedSettings.updateChannel, "latest");
        assert.equal(persistedSettings.updateChannelConfiguredByUser, false);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("offers nothing below a track switch's checked release", () => {
    const harness = makeHarness({
      appVersion: "1.2.4-nightly.20261027.1",
      beforeSetUpdateChannel: Effect.void,
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.setChannel("latest", { minimumVersion: "1.2.3" });

        harness.emit("update-available", { version: "1.2.2" });
        yield* flushCallbacks;
        assert.isNull((yield* updates.getState).availableVersion);
        harness.emit("update-downloaded", { version: "1.2.2" });
        yield* flushCallbacks;
        assert.isNull((yield* updates.getState).downloadedVersion);

        harness.emit("update-available", { version: "1.2.3" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "1.2.3");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps the current track's offers when a track switch fails to save", () => {
    const harness = makeHarness({
      setUpdateChannelError: new DesktopAppSettings.DesktopSettingsWriteError({
        operation: "replace-settings-file",
        path: "desktop-settings.json",
        cause: new Error("rename failed"),
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const error = yield* updates
          .setChannel("nightly", { minimumVersion: "1.2.5-nightly.20261028.1" })
          .pipe(Effect.flip);
        assert.equal(error._tag, "DesktopUpdateChannelPersistenceError");
        assert.equal((yield* updates.getState).channel, "latest");

        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "1.2.4");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  // SCIENT-FORK:START desktop-release-channels — without a floor, Scient offers a build newer
  // than the running app across Stable and Beta, and nothing older.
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
  // SCIENT-FORK:END desktop-release-channels

  it.effect("waits out a background check instead of refusing a track change", () =>
    Effect.gen(function* () {
      const checkStarted = yield* Deferred.make<void>();
      const releaseCheck = yield* Deferred.make<void>();
      const harness = makeHarness({
        beforeSetUpdateChannel: Effect.void,
        checkForUpdates: Deferred.succeed(checkStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseCheck)),
        ),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* updates.check("poll").pipe(Effect.forkScoped);
          yield* Deferred.await(checkStarted);

          const channelFiber = yield* updates.setChannel("nightly").pipe(Effect.forkScoped);
          yield* Deferred.succeed(releaseCheck, undefined);
          yield* TestClock.adjust(Duration.seconds(2));
          const state = yield* Fiber.join(channelFiber);

          assert.equal(state.channel, "nightly");
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("rejects checks while an update channel change is being persisted", () =>
    Effect.gen(function* () {
      const channelChangeStarted = yield* Deferred.make<void>();
      const releaseChannelChange = yield* Deferred.make<void>();
      const harness = makeHarness({
        beforeSetUpdateChannel: Deferred.succeed(channelChangeStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseChannelChange)),
        ),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          // SCIENT-FORK:START desktop-release-channels
          const channelFiber = yield* updates.setChannel("beta").pipe(Effect.forkScoped);
          // SCIENT-FORK:END desktop-release-channels
          yield* Deferred.await(channelChangeStarted);

          const checkResult = yield* updates.check("manual");
          assert.isFalse(checkResult.checked);
          assert.equal(harness.checkCount(), 0);

          yield* Deferred.succeed(releaseChannelChange, undefined);
          const state = yield* Fiber.join(channelFiber);

          // SCIENT-FORK:START desktop-release-channels
          assert.equal(state.channel, "beta");
          // SCIENT-FORK:END desktop-release-channels
          assert.equal(harness.checkCount(), 1);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  // SCIENT-FORK:START restored-behavior-guards

  // regression: 9f7861aadd [codex] Structure desktop update persistence errors (#3261)
  it.effect("preserves settings failure context when an update channel cannot be persisted", () => {
    const diskFailure = new Error("disk exploded");
    const settingsFailure = new DesktopAppSettings.DesktopSettingsWriteError({
      operation: "replace-settings-file",
      path: "/tmp/settings.json",
      cause: diskFailure,
    });
    const harness = makeHarness({ setUpdateChannelError: settingsFailure });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        const error = yield* updates.setChannel("beta").pipe(Effect.flip);

        assert.instanceOf(error, DesktopUpdates.DesktopUpdateChannelPersistenceError);
        assert.equal(error.channel, "beta");
        assert.strictEqual(error.cause, settingsFailure);
        assert.strictEqual(error.cause.cause, diskFailure);
        assert.equal(error.message, "Failed to persist the beta desktop update channel.");
        assert.notInclude(error.message, diskFailure.message);

        const checkResult = yield* updates.check("manual");
        assert.isTrue(checkResult.checked);
        assert.equal(harness.checkCount(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
  // SCIENT-FORK:END restored-behavior-guards

  // SCIENT-FORK:START restored-behavior-guards

  // regression: aa219be713 port desktop app to Effect (#2546)
  it.effect("fails channel changes with a typed error while a check is in progress", () =>
    Effect.gen(function* () {
      const checkStarted = yield* Deferred.make<void>();
      const releaseCheck = yield* Deferred.make<void>();
      const harness = makeHarness({
        checkForUpdates: Deferred.succeed(checkStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseCheck)),
        ),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          const checkFiber = yield* updates.check("manual").pipe(Effect.forkScoped);
          yield* Deferred.await(checkStarted);

          // A channel change waits out a background check, then fails while it still holds.
          const channelFiber = yield* Effect.exit(updates.setChannel("beta")).pipe(
            Effect.forkScoped,
          );
          yield* TestClock.adjust(Duration.seconds(31));
          const exit = yield* Fiber.join(channelFiber);
          assert.equal(exit._tag, "Failure");
          if (exit._tag === "Failure") {
            const error = Cause.squash(exit.cause);
            assert.instanceOf(error, DesktopUpdates.DesktopUpdateActionInProgressError);
            assert.equal(error.action, "check");
            assert.equal(error.requestedChannel, "beta");
          }

          yield* Deferred.succeed(releaseCheck, undefined);
          yield* Fiber.join(checkFiber);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );
  // SCIENT-FORK:END restored-behavior-guards

  // SCIENT-FORK:START restored-behavior-guards

  // regression: aa219be713 port desktop app to Effect (#2546)
  it.effect("updates and broadcasts state from updater events", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.availableVersion, "1.2.4");
        assert.isNotNull(state.checkedAt);
        assert.equal(harness.sentStates.at(-1)?.status, "available");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
  // SCIENT-FORK:END restored-behavior-guards

  // SCIENT-FORK:START restored-behavior-guards

  // regression: b2f25d390a feat(desktop): update the desktop app on remote Macs from the Update button (#6554)
  it.effect("subscribe delivers the latest state plus subsequent changes", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        const { latest, changes } = yield* updates.subscribe;
        assert.equal(latest.status, "idle");

        const nextState = yield* Stream.runHead(changes).pipe(Effect.forkChild);
        yield* flushCallbacks;
        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;

        const observed = yield* Fiber.join(nextState);
        assert.equal(Option.getOrThrow(observed).status, "available");
        assert.equal(Option.getOrThrow(observed).availableVersion, "1.2.4");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
  // SCIENT-FORK:END restored-behavior-guards

  // SCIENT-FORK:START restored-behavior-guards

  // regression: aa219be713 port desktop app to Effect (#2546)
  it.effect("configures the updater and runs startup checks on the test clock", () => {
    const harness = makeHarness();

    return Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          const state = yield* updates.getState;
          assert.equal(state.enabled, true);
          assert.equal(state.status, "idle");
          assert.deepEqual(harness.feedUrls(), [
            { provider: "generic", url: "http://localhost:4141" },
          ]);
          assert.equal(harness.listenerCount(), 7);
          assert.equal(harness.checkCount(), 0);

          yield* TestClock.adjust(Duration.millis(15_000));
          assert.equal(harness.checkCount(), 1);
        }),
      );

      assert.equal(harness.listenerCount(), 0);
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
  // SCIENT-FORK:END restored-behavior-guards
});

describe("describeUpdateErrorCause", () => {
  it("removes URLs, credentials, response bodies, and headers from summaries", () => {
    const messages = [
      "Cannot download https://user:url-secret@example.com/update?token=query-secret, status 403",
      "Request failed: Bearer bearer-secret",
      "Request failed: Basic basic-secret",
      "Request failed: Authorization: Bearer header-secret",
      "Request failed: Cookie=session-secret",
      "Request failed: api_key=\"key-secret\" password='password-secret' access_token=token-secret",
      '404 Not Found\n{"body":"body-secret"}\nHeaders: cookie=header-secret',
      "Request failed\rHeaders: cookie=header-secret",
    ];

    for (const message of messages) {
      const summary = DesktopUpdates.describeUpdateErrorCause(new Error(message));
      assert.include(summary, "Error:");
      assert.notInclude(summary, "secret");
      assert.notInclude(summary, "https://");
      assert.notInclude(summary, "Headers:");
    }
    assert.equal(
      DesktopUpdates.describeUpdateErrorCause("404 Not Found\nbody-secret"),
      "404 Not Found",
    );
  });

  it("bounds long messages, parallel failures, and cyclic causes", () => {
    const longError = new Error("x".repeat(10_000));
    const parallel = Cause.combine(Cause.fail(longError), Cause.die(longError));
    assert.isAtMost(DesktopUpdates.describeUpdateErrorCause(parallel).length, 1024);

    const cyclic = new Error("retry failed");
    cyclic.cause = cyclic;
    assert.include(DesktopUpdates.describeUpdateErrorCause(cyclic), "[truncated cause]");
    assert.isAtMost(DesktopUpdates.describeUpdateErrorCause(cyclic).length, 1024);

    const describeCause = (outer: string, inner: string) =>
      DesktopUpdates.describeUpdateErrorCause(
        Object.assign(new Error(outer), { cause: new Error(inner) }),
      );
    const a = "a".repeat(512);
    const b = "b".repeat(485);
    assert.equal(describeCause(`${a.slice(1)}🚀`, "b"), `Error: ${a.slice(1)}; caused by Error: b`);
    assert.equal(describeCause(a, `${b}🚀`), `Error: ${a}; caused by Error: ${b}`);
  });

  it("does not serialize arbitrary payloads or let unreadable errors break logging", () => {
    assert.equal(DesktopUpdates.describeUpdateErrorCause({ payload: "secret" }), "object");
    const unreadable = Object.defineProperty({}, "message", {
      get() {
        throw new Error("unreadable error");
      },
    });
    assert.equal(DesktopUpdates.describeUpdateErrorCause(unreadable), "UnknownError");
  });
});

describe("DesktopUpdates under a managed policy", () => {
  const message = "Example Corp manages T3 Code updates.";
  const managed = (
    policy: Partial<DesktopUpdatePolicy.UpdatePolicy>,
  ): DesktopUpdatePolicy.UpdatePolicy => ({
    ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
    message,
    ...policy,
  });

  it.effect("never checks when updates are off", () => {
    const harness = makeHarness({ policy: managed({ mode: "off" }) });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("10 minutes");

        const state = yield* updates.getState;
        assert.equal(state.status, "disabled");
        assert.equal(state.message, message);
        assert.isFalse((yield* updates.check("menu")).checked);
        assert.deepEqual(yield* updates.disabledReason, Option.some(message));
        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.listenerCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("updates from the administrator's feed", () => {
    const harness = makeHarness({
      // Any user can set the mock flag; it must not redirect a managed feed.
      env: { T3CODE_DESKTOP_MOCK_UPDATES: "true" },
      policy: managed({ feedUrl: "https://updates.example.com/t3code" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.equal((yield* updates.getState).status, "idle");
        assert.deepEqual(harness.feedUrls(), [
          { provider: "generic", url: "https://updates.example.com/t3code" },
        ]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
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

  it.effect("shows the mirror's notes for a release name without its version", () => {
    const harness = makeHarness({
      policy: managed({ feedUrl: "https://updates.example.com/t3code" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-available", {
          version: "1.2.4",
          releaseName: "December rollout",
          releaseNotes: "- Fix startup",
        });
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.availableVersion, "1.2.4");
        assert.deepEqual(state.releaseNotes, [
          { version: "1.2.4", items: ["Fix startup"], totalItems: 1 },
        ]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("refuses the nightly channel without nightly", () => {
    const harness = makeHarness({ policy: managed({ allowNightly: false }) });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const error = yield* updates.setChannel("nightly").pipe(Effect.flip);
        assert.equal(error._tag, "DesktopUpdateChannelManagedError");
        assert.equal((yield* updates.getState).channel, "latest");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("does not report the channel as the only block when updates are off anyway", () => {
    const harness = makeHarness({
      appVersion: "1.2.3-nightly.20261028.1",
      env: { T3CODE_DISABLE_AUTO_UPDATE: "true" },
      policy: managed({ allowNightly: false, feedUrl: "https://updates.example.com/t3code" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const state = yield* updates.getState;
        assert.isFalse(state.enabled);
        assert.isUndefined(state.channelBlockedByPolicy);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});
