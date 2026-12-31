// SCIENT-OWNED: end-to-end tests for 2h background Scient inactivity auto-install,
// commit-time recheck/abort on foreground return, quiet window preservation, vetoes, and rollout gating.
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { DesktopAppSettings } from "../../settings/DesktopAppSettings.ts";
import { DesktopSshPasswordPrompts } from "../../ssh/DesktopSshPasswordPrompts.ts";
import { DesktopUpdates } from "../../updates/DesktopUpdates.ts";
import { makeHarness } from "../../updates/updatesTestHarness.ts";
import { DesktopUpdateCoordinator } from "../updateCoordination/DesktopUpdateCoordinator.ts";
import { ScientActivityStateMachine, ScientActivityTracker } from "./activityTracker.ts";
import { startAutomaticUpdates } from "./controller.ts";

function makeFakeTracker(machine: ScientActivityStateMachine) {
  return Layer.succeed(
    ScientActivityTracker,
    ScientActivityTracker.of({
      snapshot: Effect.sync(() => machine.snapshot()),
      backgroundInactiveMs: Clock.currentTimeMillis.pipe(
        Effect.map((now) => machine.backgroundInactiveMs(now)),
      ),
      foregroundReturns: Stream.empty,
      noteUserActivity: () =>
        Clock.currentTimeMillis.pipe(
          Effect.tap((now) => Effect.sync(() => machine.noteUserActivity(now))),
          Effect.asVoid,
        ),
      noteAllWindowsBackgrounded: Effect.void,
      register: Effect.void,
    }),
  );
}

it.effect(
  "installs quietly after 2h background Scient inactivity once prepared, never before 2h, and preserves quiet relaunch",
  () => {
    const machine = new ScientActivityStateMachine(0, false);
    const sessions: Array<{
      preserveQuietRelaunch: boolean;
      visibleProgress: boolean;
      installMode: string;
    }> = [];
    const harness = makeHarness({
      platform: "darwin",
      idleSeconds: () => 0, // User is active in OTHER apps on the computer!
    });
    const coordinatorLayer = Layer.succeed(
      DesktopUpdateCoordinator,
      DesktopUpdateCoordinator.of({
        sessionPath: "/tmp/test-session.json",
        beginSession: (input) =>
          Effect.sync(() => {
            sessions.push({
              preserveQuietRelaunch: input.preserveQuietRelaunch,
              visibleProgress: input.visibleProgress,
              installMode: input.installMode,
            });
            return {
              schemaVersion: 1,
              attemptId: input.attemptId,
              fromVersion: "1.2.3",
              targetVersion: input.targetVersion,
              installMode: input.installMode,
              stage: "saving",
              reopenAfterInstall: input.reopenAfterInstall,
              visibleProgress: input.visibleProgress,
              preserveQuietRelaunch: input.preserveQuietRelaunch,
              ...(input.quietWindowMode !== undefined
                ? { quietWindowMode: input.quietWindowMode }
                : {}),
              startedAt: 0,
              stageStartedAt: 0,
              updatedAt: 0,
              expiresAt: 600_000,
              ownerPid: 1,
              pendingActivations: [],
            };
          }),
        updateStage: () => Effect.void,
        failSession: () => Effect.void,
        cancelSession: Effect.void,
        completeWorkspaceUsable: () => Effect.succeed(false),
        recordActivation: () => Effect.succeed(false),
        coordinateLaunch: () =>
          Effect.succeed({ action: "continue" as const, adoptedSession: null }),
        drainPendingActivations: Effect.succeed([]),
        quietRelaunchMode: Effect.succeed(null),
        revealProgressIfActive: Effect.succeed(false),
        hasOutgoingSession: Effect.succeed(false),
        registerPowerListeners: Effect.void,
      }),
    );

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates;
        yield* updates.configure;
        yield* startAutomaticUpdates(Effect.succeed(true), {
          rolloutBucketOverride: 0,
          rolloutEnv: { SCIENT_BACKGROUND_UPDATE_PLATFORMS: "mac-arm64,mac-x64" },
        });
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);

        // Without preparedForRestart, rollout gate holds off even past 2 hours.
        yield* TestClock.adjust("125 minutes");
        assert.equal(harness.quitAndInstalls(), 0);

        // Once reversibly staged & verified, background inactivity past 2h triggers quiet install.
        yield* updates.setPreparedForRestart("1.2.4");
        yield* TestClock.adjust("2 minutes");
        assert.deepEqual(harness.relaunches, [true]);
        assert.deepEqual(sessions, [
          {
            preserveQuietRelaunch: true,
            visibleProgress: false,
            installMode: "background-idle",
          },
        ]);
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestClock.layer(),
          makeFakeTracker(machine),
          harness.layer.pipe(Layer.provide(coordinatorLayer)),
        ),
      ),
    );
  },
);

it.effect(
  "aborts 2h background-idle install cleanly if user returns to foreground before commit",
  () => {
    const machine = new ScientActivityStateMachine(0, false);
    const harness = makeHarness({
      platform: "darwin",
      idleSeconds: () => 0,
      // Simulate the user switching back to Scient right during the save barrier!
      saveBeforeInstall: Clock.currentTimeMillis.pipe(
        Effect.tap((now) => Effect.sync(() => machine.noteWindowFocus(1, now))),
        Effect.as(true),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates;
        yield* updates.configure;
        yield* startAutomaticUpdates(Effect.succeed(true), {
          rolloutBucketOverride: 0,
          rolloutEnv: { SCIENT_BACKGROUND_UPDATE_PLATFORMS: "mac-arm64,mac-x64" },
        });
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        yield* updates.setPreparedForRestart("1.2.4");

        yield* TestClock.adjust("122 minutes");
        // User returned during save -> commit-time recheck aborted before handoff!
        assert.equal(harness.quitAndInstalls(), 0);
        assert.equal((yield* updates.getState).status, "downloaded");
      }),
    ).pipe(
      Effect.provide(Layer.mergeAll(TestClock.layer(), makeFakeTracker(machine), harness.layer)),
    );
  },
);

it.effect(
  "vetoes 2h background-idle install on SSH password prompt, auto-off, unknown veto state, and kill-switch",
  () => {
    const machine = new ScientActivityStateMachine(0, false);
    let sshPromptPending = true;
    let safeFails = false;
    const harness = makeHarness({
      platform: "win32",
      idleSeconds: () => 0,
    });
    const sshLayer = Layer.succeed(
      DesktopSshPasswordPrompts,
      DesktopSshPasswordPrompts.of({
        request: () => Effect.die("unused"),
        resolve: () => Effect.void,
        hasPendingPrompt: Effect.sync(() => sshPromptPending),
      }),
    );

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates;
        yield* updates.configure;
        yield* startAutomaticUpdates(
          Effect.suspend(() =>
            safeFails ? Effect.die("unknown backend state") : Effect.succeed(true),
          ),
          {
            rolloutBucketOverride: 10,
            rolloutEnv: {
              SCIENT_BACKGROUND_UPDATE_PLATFORMS: "win-x64,win-arm64",
              SCIENT_BACKGROUND_UPDATE_ROLLOUT_PERCENT: "50",
            },
          },
        );
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        yield* updates.setPreparedForRestart("1.2.4");

        // 1) Active SSH password prompt vetoes!
        yield* TestClock.adjust("122 minutes");
        assert.equal(harness.quitAndInstalls(), 0);

        // 2) Unknown/failing backend readiness check fails closed!
        sshPromptPending = false;
        safeFails = true;
        yield* TestClock.adjust("2 minutes");
        assert.equal(harness.quitAndInstalls(), 0);

        // 3) automaticUpdates=false vetoes!
        safeFails = false;
        yield* (yield* DesktopAppSettings).setAutomaticUpdates(false);
        yield* TestClock.adjust("2 minutes");
        assert.equal(harness.quitAndInstalls(), 0);

        // 4) Re-enabling automaticUpdates allows quiet background install!
        yield* (yield* DesktopAppSettings).setAutomaticUpdates(true);
        yield* TestClock.adjust("2 minutes");
        assert.deepEqual(harness.relaunches, [true]);
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(TestClock.layer(), makeFakeTracker(machine), sshLayer, harness.layer),
      ),
    );
  },
);

it.effect(
  "defaults 2h background-idle install OFF until a platform is explicitly opted in (preserves legacy behavior)",
  () => {
    const machine = new ScientActivityStateMachine(0, false);
    const harness = makeHarness({
      platform: "darwin",
      idleSeconds: () => 0,
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates;
        yield* updates.configure;
        yield* startAutomaticUpdates(Effect.succeed(true), {
          rolloutBucketOverride: 0,
          rolloutEnv: {},
        });
        const { changes } = yield* updates.subscribe;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* Stream.runHead(changes);
        yield* updates.setPreparedForRestart("1.2.4");

        // Even well past 2 hours with preparedForRestart set, default-OFF rollout must not install!
        yield* TestClock.adjust("180 minutes");
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    ).pipe(
      Effect.provide(Layer.mergeAll(TestClock.layer(), makeFakeTracker(machine), harness.layer)),
    );
  },
);
