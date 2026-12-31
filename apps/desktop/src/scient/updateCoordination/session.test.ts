// oxlint-disable effecttsgo/node-builtin-import -- Unit test exercises synchronous update session lease helpers.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  appendPendingActivation,
  DESKTOP_UPDATE_SESSION_TTL_MS,
  describeUpdateProgressStage,
  evaluateSessionLiveness,
  extendSessionForSleep,
  readUpdateInstallSessionSync,
  removeUpdateInstallSessionSync,
  shouldStartProgressHelper,
  transitionSessionStage,
  writeUpdateInstallSessionSync,
  type UpdateInstallSession,
} from "./session.ts";

function makeSession(overrides: Partial<UpdateInstallSession> = {}): UpdateInstallSession {
  const now = 1_700_000_000_000;
  return {
    schemaVersion: 1,
    attemptId: "attempt-1",
    fromVersion: "0.6.24",
    targetVersion: "0.6.25",
    installMode: "click",
    stage: "installing",
    reopenAfterInstall: true,
    visibleProgress: true,
    preserveQuietRelaunch: false,
    startedAt: now,
    stageStartedAt: now,
    updatedAt: now,
    expiresAt: now + DESKTOP_UPDATE_SESSION_TTL_MS,
    ownerPid: 4242,
    helperPid: 5353,
    pendingActivations: [],
    ...overrides,
  };
}

describe("updateCoordination session state machine", () => {
  it("keeps ordinary Quit silent unless explicitly reopened, then shows progress and reopens once", () => {
    const base = makeSession({
      installMode: "quit",
      reopenAfterInstall: false,
      visibleProgress: false,
    });
    expect(base.reopenAfterInstall).toBe(false);
    expect(base.visibleProgress).toBe(false);

    // Explicit reopen during silent Quit flips reopen + visibleProgress and queues activation.
    const reopened = appendPendingActivation(base, {
      kind: "activate",
      source: "dock",
      receivedAt: base.startedAt + 2_000,
    });
    expect(reopened.reopenAfterInstall).toBe(true);
    expect(reopened.visibleProgress).toBe(true);
    expect(reopened.pendingActivations).toHaveLength(1);

    // Repeated Dock/Taskbar clicks deduplicate bare activate and preserve distinct files/links.
    const withRepeat = appendPendingActivation(reopened, {
      kind: "activate",
      source: "taskbar",
      receivedAt: base.startedAt + 3_000,
    });
    expect(withRepeat.pendingActivations).toHaveLength(1);

    const withFile = appendPendingActivation(withRepeat, {
      kind: "open-file",
      value: "/tmp/example.scic",
      receivedAt: base.startedAt + 4_000,
    });
    const withUrl = appendPendingActivation(withFile, {
      kind: "open-url",
      value: "scient://prompt/hello",
      receivedAt: base.startedAt + 5_000,
    });
    expect(withUrl.pendingActivations.map((a) => a.kind)).toEqual([
      "activate",
      "open-file",
      "open-url",
    ]);
  });

  it("blocks old version workspace during active install and adopts on target version", () => {
    const session = makeSession();
    const now = session.startedAt + 5_000;

    const oldLaunch = evaluateSessionLiveness({
      session,
      now,
      runningVersion: "0.6.24",
      currentPid: 9999,
      isPidAlive: (pid) => pid === 5353,
    });
    expect(oldLaunch.kind).toBe("active-old-version");

    const newLaunch = evaluateSessionLiveness({
      session,
      now,
      runningVersion: "0.6.25",
      currentPid: 8888,
      isPidAlive: (pid) => pid === 5353,
    });
    expect(newLaunch.kind).toBe("active-new-version");
  });

  it("keeps a single progress owner on repeated launches and replaces a crashed helper", () => {
    const session = makeSession();
    const ownerAlive = (pid: number | undefined) => pid === session.ownerPid;
    expect(shouldStartProgressHelper(session, true, ownerAlive)).toBe(false);
    expect(shouldStartProgressHelper(session, false, ownerAlive)).toBe(true);
    expect(shouldStartProgressHelper(session, true, () => false)).toBe(true);
    expect(shouldStartProgressHelper(session, false, (pid) => pid === session.helperPid)).toBe(
      false,
    );
    expect(
      shouldStartProgressHelper({ ...session, progressHelperPid: 19 }, false, (pid) => pid === 19),
    ).toBe(false);
  });

  it("expires a dead fallback installer even when progress is still visible", () => {
    const { helperPid: _omitted, ...base } = makeSession();
    const session = { ...base, progressHelperPid: 6262 };
    expect(
      evaluateSessionLiveness({
        session,
        runningVersion: session.fromVersion,
        now: session.startedAt + 240_000,
        currentPid: 9999,
        isPidAlive: (pid) => pid === session.progressHelperPid,
      }),
    ).toMatchObject({ kind: "stale", reason: "installer-grace-elapsed" });
  });

  it("handles stale attempts safely without deadlocking startup", () => {
    const base = makeSession();
    // 1) Owner crashed before handoff
    const { helperPid: _omitted, ...withoutHelper } = makeSession({ stage: "saving" });
    const crashedBeforeHandoff: UpdateInstallSession = withoutHelper;
    expect(
      evaluateSessionLiveness({
        session: crashedBeforeHandoff,
        now: base.startedAt + 5_000,
        runningVersion: "0.6.24",
        currentPid: 9999,
        isPidAlive: () => false,
      }).kind,
    ).toBe("stale");

    // 2) Helper exited without launching target past grace window
    expect(
      evaluateSessionLiveness({
        session: base,
        now: base.startedAt + 20_000,
        runningVersion: "0.6.24",
        currentPid: 9999,
        isPidAlive: () => false,
      }).kind,
    ).toBe("stale");

    // 3) Expired session
    expect(
      evaluateSessionLiveness({
        session: base,
        now: base.expiresAt + 1_000,
        runningVersion: "0.6.24",
        currentPid: 9999,
        isPidAlive: () => false,
      }).kind,
    ).toBe("stale");

    // 4) Running even newer version -> superseded
    expect(
      evaluateSessionLiveness({
        session: base,
        now: base.startedAt + 1_000,
        runningVersion: "0.6.26",
        currentPid: 9999,
        isPidAlive: () => false,
      }).kind,
    ).toBe("superseded");
  });

  it("extends deadlines across sleep and reports truthful stages, long wait, and recovery", () => {
    const base = makeSession({ stage: "saving" });
    const extended = extendSessionForSleep(base, 45 * 60_000, base.startedAt + 45 * 60_000);
    expect(extended.expiresAt).toBeGreaterThan(base.startedAt + 45 * 60_000);
    expect(extended.sleepExtendedMs).toBeGreaterThanOrEqual(45 * 60_000);

    const early = describeUpdateProgressStage(base, base.stageStartedAt + 500);
    expect(early.title).toContain("Saving");
    expect(early.longWait).toBe(false);
    expect(early.showRecovery).toBe(false);

    const installing = transitionSessionStage(base, "installing", base.startedAt + 1_000);
    const waiting = describeUpdateProgressStage(installing, installing.stageStartedAt + 20_000);
    expect(waiting.longWait).toBe(true);
    expect(waiting.showRecovery).toBe(false);

    const stuck = describeUpdateProgressStage(installing, installing.stageStartedAt + 50_000);
    expect(stuck.showRecovery).toBe(true);

    const failed = transitionSessionStage(installing, "failed", base.startedAt + 60_000, {
      errorMessage: "Disk full",
    });
    const failedView = describeUpdateProgressStage(failed, failed.stageStartedAt);
    expect(failedView.failed).toBe(true);
    expect(failedView.detail).toContain("Disk full");
    expect(failedView.showRecovery).toBe(true);
  });

  it("persists and reloads sessions atomically on disk", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-update-session-"));
    try {
      const path = NodePath.join(dir, "runtime", "desktop-update-session.json");
      const session = makeSession();
      expect(writeUpdateInstallSessionSync(path, session)).toBe(true);
      expect(readUpdateInstallSessionSync(path)).toEqual(session);
      removeUpdateInstallSessionSync(path);
      expect(readUpdateInstallSessionSync(path)).toBeNull();
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });
});
