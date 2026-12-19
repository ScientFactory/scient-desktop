// oxlint-disable effecttsgo/node-builtin-import -- an accepted conversation file is a real file on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, beforeEach, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopShutdown from "../../app/DesktopShutdown.ts";
import * as DesktopState from "../../app/DesktopState.ts";
import * as DesktopWebLinks from "../../app/DesktopWebLinks.ts";
import * as ElectronUpdater from "../../electron/ElectronUpdater.ts";
import * as DesktopUpdates from "../../updates/DesktopUpdates.ts";
import { makeHarness, type UpdatesHarnessOptions } from "../../updates/updatesTestHarness.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import { installApprovedConversationFileHandoff } from "../conversationImport/openedConversationFiles.ts";
import { installAtLaunch } from "./installAtLaunch.ts";
import { resetExternalActivationForTest } from "./launchActivation.ts";

const ARCHIVE = "/cache/Scient-1.2.4.zip";

/** Startup with an update an earlier run downloaded, whose archive is still cached. */
function launch(options: UpdatesHarnessOptions = {}) {
  let emit: (eventName: string, payload?: unknown) => void = () => {};
  const harness = makeHarness({
    readyRecord: JSON.stringify({ version: "1.2.4", readySince: 0, downloadedFile: ARCHIVE }),
    checkForUpdates: Effect.sync(() => emit("update-available", { version: "1.2.4" })),
    downloadUpdate: Effect.sync(() =>
      emit("update-downloaded", { version: "1.2.4", downloadedFile: ARCHIVE }),
    ),
    ...options,
  });
  emit = harness.emit;
  const layer = DesktopWebLinks.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        harness.layer,
        DesktopShutdown.layer,
        Layer.mock(DesktopWindow.DesktopWindow, {
          showConnectingSplash: Effect.void,
          activate: Effect.void,
        }),
      ),
    ),
  );
  return { harness, layer };
}

/** True when startup goes on after it. */
const startInstall = Effect.gen(function* () {
  yield* (yield* DesktopUpdates.DesktopUpdates).configure;
  return yield* installAtLaunch.pipe(Effect.forkChild);
});

/** A gate the test opens. */
function gate() {
  let open: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait: Effect.promise(() => promise), open: () => open() };
}

beforeEach(() => resetExternalActivationForTest());

describe("the install at launch, as startup runs it", () => {
  it.effect("hands off to the installer, which reopens Scient", () => {
    const { harness, layer } = launch();
    return Effect.scoped(
      Effect.gen(function* () {
        const fiber = yield* startInstall;
        yield* TestClock.adjust("2 seconds");
        assert.isTrue(yield* Fiber.join(fiber));
        assert.deepEqual(harness.relaunches, [true]);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect("a cold launch with an app link opens the app and leaves the update", () => {
    const { harness, layer } = launch();
    return Effect.scoped(
      Effect.gen(function* () {
        // The launch's link waits for the renderer, which only this run can give it to.
        yield* (yield* DesktopWebLinks.DesktopWebLinks).receive("scient://app/prompt?text=hello");
        const fiber = yield* startInstall;
        yield* TestClock.adjust("2 seconds");
        assert.isTrue(yield* Fiber.join(fiber));
        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect(
    "a cold launch with an accepted conversation file opens the app and leaves the update",
    () => {
      const { harness, layer } = launch();
      return Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* Effect.acquireRelease(
            Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-launch-"))),
            (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
          );
          const path = NodePath.join(directory, "conversation.scic");
          // Accepted before startup: queued in memory for the renderer.
          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(path, "synthetic fixture");
            const stat = await NodeFSP.lstat(path, { bigint: true });
            const identity = {
              dev: String(stat.dev),
              ino: String(stat.ino),
              size: String(stat.size),
              mtimeNs: String(stat.mtimeNs),
            };
            await installApprovedConversationFileHandoff([{ path, identity, readOnly: false }]);
          });
          const fiber = yield* startInstall;
          yield* TestClock.adjust("2 seconds");
          assert.isTrue(yield* Fiber.join(fiber));
          assert.equal(harness.checkCount(), 0);
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(layer));
    },
  );

  it.effect("a link that arrives while the update prepares keeps Scient from restarting", () => {
    const preparing = gate();
    const { harness, layer } = launch({
      platform: "darwin",
      prepareUpdate: () => preparing.wait,
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const fiber = yield* startInstall;
        yield* TestClock.adjust("2 seconds");
        yield* (yield* DesktopWebLinks.DesktopWebLinks).receive("scient://app/prompt?text=hello");
        preparing.open();
        yield* TestClock.adjust("1 second");
        assert.isTrue(yield* Fiber.join(fiber));
        assert.equal(harness.quitAndInstalls(), 0);
        assert.isFalse(yield* (yield* DesktopUpdates.DesktopUpdates).isActionActive);
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect(
    "a Quit whose install then fails ends startup, and its shutdown keeps `quitting`",
    () => {
      const staging = gate();
      const { harness, layer } = launch({
        platform: "win32",
        prepareInstall: staging.wait.pipe(
          Effect.andThen(
            Effect.fail(
              new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
                channel: "latest",
                isSilent: true,
                isForceRunAfter: true,
                cause: new Error("installer missing"),
              }),
            ),
          ),
        ),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const state = yield* DesktopState.DesktopState;
          const fiber = yield* startInstall;
          yield* TestClock.adjust("2 seconds");
          // The lifecycle takes the Quit: it marks the app quitting and requests its shutdown.
          yield* Ref.set(state.quitting, true);
          yield* (yield* DesktopShutdown.DesktopShutdown).request;
          staging.open();
          yield* TestClock.adjust("1 second");
          // Startup returns: no backend or window starts while the app shuts down.
          assert.isFalse(yield* Fiber.join(fiber));
          assert.isTrue(yield* Ref.get(state.quitting));
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(layer));
    },
  );

  it.effect("SIGINT or SIGTERM interrupting startup ends the install before the installer", () => {
    const preparing = gate();
    const { harness, layer } = launch({
      platform: "darwin",
      prepareUpdate: () => preparing.wait,
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const fiber = yield* startInstall;
        yield* TestClock.adjust("2 seconds");
        // NodeRuntime.runMain interrupts the main fiber, and so startup, on these signals.
        yield* Fiber.interrupt(fiber);
        preparing.open();
        yield* TestClock.adjust("1 minute");
        assert.equal(harness.quitAndInstalls(), 0);
        assert.equal(harness.installRecords.size, 0);
        assert.isFalse(yield* (yield* DesktopUpdates.DesktopUpdates).isActionActive);
      }),
    ).pipe(Effect.provide(layer));
  });
});
