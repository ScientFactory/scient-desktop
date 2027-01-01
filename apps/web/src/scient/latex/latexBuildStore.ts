/**
 * The server owns builds; watchers read status without compiling. Keep low-frequency freshness
 * checks after success so agent/external edits cannot leave an open stale PDF labeled current
 * indefinitely.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientLatexBuildSnapshot } from "@t3tools/contracts/scientLatex";
import { create } from "zustand";

import {
  readLatexBuildStatus,
  readLatexToolchain,
  requestLatexBuild,
  requestLatexCancel,
  requestLatexToolchainInstall,
} from "./client";
import { isActiveLatexInstall } from "./latexToolchainSetupModel";
import {
  isActiveLatexBuildState,
  latexSnapshotsEqual,
  toolchainsEqual,
  type LatexBuildStatus,
} from "./scientLatexSurfaceModel";

export const LATEX_POLL_INTERVAL_MS = 1_500;
/**
 * Backstop for changes outside Scient (editors, agents, and included files),
 * which cannot emit the document-store binding notification.
 */
export const LATEX_CURRENTNESS_POLL_INTERVAL_MS = 15_000;
/** A transport failure backs the loop off so an unreachable environment is not hammered. */
export const LATEX_OFFLINE_POLL_INTERVAL_MS = 5_000;

export interface LatexBuildTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
}

const EMPTY_ENTRY: LatexBuildStatus = {
  snapshot: null,
  toolchain: null,
  toolchainReport: null,
  canInstallManaged: false,
  managedInstall: null,
  installRequesting: false,
  error: null,
  requesting: false,
};

function latexBuildKey(target: LatexBuildTarget): string {
  return `${target.environmentId}\0${target.cwd}\0${target.relativePath}`;
}

interface LatexBuildStoreState {
  /**
   * One entry per document watched in this window, kept after its watchers
   * go: reopening a document paints its last known build at once instead of
   * flashing an empty viewer at the reader. A closed document holds one small
   * snapshot and no timers, so nothing is evicted before the window is.
   */
  readonly entries: Readonly<Record<string, LatexBuildStatus>>;
}

const useLatexBuildStore = create<LatexBuildStoreState>()(() => ({ entries: {} }));

export function useLatexBuild(target: LatexBuildTarget | null): LatexBuildStatus {
  const key = target === null ? null : latexBuildKey(target);
  return useLatexBuildStore((state) =>
    key === null ? EMPTY_ENTRY : (state.entries[key] ?? EMPTY_ENTRY),
  );
}

export function readLatexBuild(target: LatexBuildTarget): LatexBuildStatus {
  return useLatexBuildStore.getState().entries[latexBuildKey(target)] ?? EMPTY_ENTRY;
}

function updateEntry(key: string, update: (current: LatexBuildStatus) => LatexBuildStatus): void {
  useLatexBuildStore.setState((state) => {
    const current = state.entries[key] ?? EMPTY_ENTRY;
    const next = update(current);
    return next === current ? state : { entries: { ...state.entries, [key]: next } };
  });
}

function applySnapshot(key: string, snapshot: ScientLatexBuildSnapshot): void {
  updateEntry(key, (current) => {
    // The report the server sends is rebuilt for every poll, so keeping the
    // one already held whenever the two say the same thing is what lets the
    // equal-snapshot return below fire at all.
    const incoming = snapshot.toolchain;
    const toolchain =
      incoming === null || toolchainsEqual(current.toolchain, incoming)
        ? current.toolchain
        : incoming;
    // Every poll of a running build answers the same thing. Replacing the
    // entry with an equal one would re-render the surface and the PDF beside
    // it once a second for no news.
    const unchanged = current.snapshot !== null && latexSnapshotsEqual(current.snapshot, snapshot);
    if (unchanged && current.error === null && current.toolchain === toolchain) return current;
    return {
      ...current,
      snapshot: unchanged ? current.snapshot : snapshot,
      toolchain,
      error: null,
    };
  });
}

function applyTransportError(key: string, error: unknown): void {
  const message = error instanceof Error ? error.message : "The LaTeX build could not be reached.";
  updateEntry(key, (current) => ({ ...current, error: message }));
}

function setRequesting(key: string, requesting: boolean): void {
  updateEntry(key, (current) =>
    current.requesting === requesting ? current : { ...current, requesting },
  );
}

interface WatchLoop {
  watchers: number;
  timer: ReturnType<typeof setTimeout> | null;
  polling: boolean;
  probingForBuild: boolean;
  stopped: boolean;
  /**
   * Stamped on every request this loop issues. Only the newest issue may write
   * to the store: a status poll already in flight when a rebuild starts
   * answers with the finished previous build, and adopting that would stop the
   * spinner on a build that is still queued.
   */
  sequence: number;
  probe: number;
}

const loops = new Map<string, WatchLoop>();

/** Explicit rebuild requests made while no surface is watching. */
const pendingRebuilds = new Set<string>();

/** Only an explicitly requested build may be resumed when a watcher opens. */
type LatexOpenBuild = "none" | "always";

function issueSequence(loop: WatchLoop): number {
  loop.sequence += 1;
  return loop.sequence;
}

function isCurrentIssue(loop: WatchLoop, issued: number): boolean {
  return !loop.stopped && loop.sequence === issued;
}

function clearTimer(loop: WatchLoop): void {
  if (loop.timer === null) return;
  clearTimeout(loop.timer);
  loop.timer = null;
}

function schedulePoll(
  key: string,
  target: LatexBuildTarget,
  loop: WatchLoop,
  delayMs: number,
  buildOnOpen: LatexOpenBuild = "none",
): void {
  if (loop.stopped || loop.timer !== null) return;
  loop.timer = setTimeout(() => {
    loop.timer = null;
    void pollStatus(key, target, loop, buildOnOpen);
  }, delayMs);
}

/** An install this loop still has to watch, whoever on this client started it. */
function installUnderway(key: string): boolean {
  const entry = useLatexBuildStore.getState().entries[key] ?? EMPTY_ENTRY;
  return entry.installRequesting || isActiveLatexInstall(entry.managedInstall);
}

function scheduleFollowUp(
  key: string,
  target: LatexBuildTarget,
  loop: WatchLoop,
  snapshot: ScientLatexBuildSnapshot,
): void {
  // The coordinator re-arms a coalesced rerun after writing the terminal
  // state, so a terminal snapshot with pendingRerun still has work coming.
  if (isActiveLatexBuildState(snapshot.state) || snapshot.pendingRerun || installUnderway(key)) {
    schedulePoll(key, target, loop, LATEX_POLL_INTERVAL_MS);
    return;
  }
  // The server's status read verifies persisted build evidence. Saves inside
  // Scient trigger an immediate status refresh; this slower lane covers writes
  // with no browser event, without paying the active-build cadence forever.
  if (snapshot.state === "succeeded" || snapshot.descriptor !== null) {
    schedulePoll(key, target, loop, LATEX_CURRENTNESS_POLL_INTERVAL_MS);
  }
}

async function pollStatus(
  key: string,
  target: LatexBuildTarget,
  loop: WatchLoop,
  buildOnOpen: LatexOpenBuild = "none",
): Promise<void> {
  if (loop.stopped) return;
  // A binding notification can arrive while Rebuild checks for an engine.
  // The build will read fresh status. A poll now cannot answer that request.
  if (loop.probingForBuild) return;
  // A poll that outlives its slot must not silently drop the cadence with it.
  if (loop.polling) {
    schedulePoll(key, target, loop, LATEX_POLL_INTERVAL_MS, buildOnOpen);
    return;
  }
  loop.polling = true;
  const issued = issueSequence(loop);
  try {
    // An install running on the environment is watched by the same loop, one
    // poll ahead of the build status so a finished install rebuilds at once.
    if (installUnderway(key)) {
      await pollToolchain(key, target);
      if (loop.stopped) return;
    }
    const snapshot = await readLatexBuildStatus(target.environmentId, {
      workspaceRoot: target.cwd,
      relativePath: target.relativePath,
    });
    if (!isCurrentIssue(loop, issued)) return;
    applySnapshot(key, snapshot);
    // Asked after any request still unanswered, this answer covers it.
    setRequesting(key, false);
    if (buildOnOpen === "always") {
      pendingRebuilds.delete(key);
      runBuild(key, target, loop);
      return;
    }
    scheduleFollowUp(key, target, loop, snapshot);
  } catch (error) {
    if (!isCurrentIssue(loop, issued)) return;
    applyTransportError(key, error);
    setRequesting(key, false);
    // The retry inherits the open's intent: a document opened with a build
    // owed to it still owes that build once the environment answers.
    schedulePoll(key, target, loop, LATEX_OFFLINE_POLL_INTERVAL_MS, buildOnOpen);
  } finally {
    loop.polling = false;
  }
}

async function runRequest(
  key: string,
  target: LatexBuildTarget,
  loop: WatchLoop,
  request: () => Promise<ScientLatexBuildSnapshot>,
): Promise<void> {
  if (loop.stopped) return;
  clearTimer(loop);
  const issued = issueSequence(loop);
  setRequesting(key, true);
  try {
    const snapshot = await request();
    if (!isCurrentIssue(loop, issued)) return;
    applySnapshot(key, snapshot);
    scheduleFollowUp(key, target, loop, snapshot);
  } catch (error) {
    if (!isCurrentIssue(loop, issued)) return;
    applyTransportError(key, error);
    schedulePoll(key, target, loop, LATEX_OFFLINE_POLL_INTERVAL_MS);
  } finally {
    // An answer a newer poll overtook was dropped: the request stays pending
    // until that poll's answer, asked after it, is shown, or the loop stops.
    if (isCurrentIssue(loop, issued)) setRequesting(key, false);
  }
}

function runBuild(key: string, target: LatexBuildTarget, loop: WatchLoop): void {
  void runRequest(key, target, loop, () =>
    requestLatexBuild(target.environmentId, {
      workspaceRoot: target.cwd,
      relativePath: target.relativePath,
    }),
  );
}

/**
 * Reads the toolchain endpoint, which answers with the probe result and what
 * this environment can do about a missing engine. A finished install is the
 * one transition worth acting on: the report only says `ready` once the probe
 * behind it has already seen the installed engine, so the document can build.
 */
async function pollToolchain(
  key: string,
  target: LatexBuildTarget,
  refresh = false,
): Promise<void> {
  const loop = loops.get(key);
  if (!loop || loop.stopped) return;
  const probe = ++loop.probe;
  try {
    const report = await readLatexToolchain(target.environmentId, { refresh });
    if (loop.stopped || loop.probe !== probe) return;
    updateEntry(key, (current) => {
      const managedInstall = report.managedInstall ?? current.managedInstall;
      // This small, decoded report also contains compiler choices and install
      // progress, which are absent from the build snapshot.
      if (
        toolchainsEqual(current.toolchain, report) &&
        JSON.stringify(current.toolchainReport) === JSON.stringify(report) &&
        JSON.stringify(current.managedInstall) === JSON.stringify(managedInstall)
      )
        return current;
      return {
        ...current,
        toolchain: report,
        toolchainReport: report,
        canInstallManaged: report.canInstallManaged,
        managedInstall,
      };
    });
  } catch {
    // Build snapshots carry the toolchain too; a failed probe is not a build failure.
  }
}

/**
 * Watch one document without compiling; keep its snapshot current until all
 * watchers leave. Compilation belongs only to explicit requests.
 * Repeat calls for the same document share the single loop.
 */
export function startWatchingLatexBuild(target: LatexBuildTarget): () => void {
  const key = latexBuildKey(target);
  const existing = loops.get(key);
  if (existing) {
    existing.watchers += 1;
    return () => releaseWatcher(key, existing);
  }

  const loop: WatchLoop = {
    watchers: 1,
    timer: null,
    polling: false,
    probingForBuild: false,
    stopped: false,
    sequence: 0,
    probe: 0,
  };
  loops.set(key, loop);
  // One probe per opened document: the empty state has to know whether this
  // environment can install an engine before any build has run. Every later
  // toolchain read belongs to an install this loop is already watching.
  void pollToolchain(key, target);
  // Opening is observational unless an explicit request was deferred.
  void pollStatus(key, target, loop, pendingRebuilds.has(key) ? "always" : "none");
  return () => releaseWatcher(key, loop);
}

function releaseWatcher(key: string, loop: WatchLoop): void {
  if (loop.stopped) return;
  loop.watchers -= 1;
  if (loop.watchers > 0) return;
  loop.stopped = true;
  clearTimer(loop);
  if (loops.get(key) !== loop) return;
  loops.delete(key);
  // Its answers are no longer shown: nothing it asked for is pending.
  setRequesting(key, false);
}

/**
 * Remember close-time saves for the next watcher instead of dropping them. Rebuild explicitly
 * reprobes toolchain: after missing-engine failure polling is quiet and the cached probe would
 * otherwise hide a newly installed system TeX.
 */
export function requestLatexRebuild(
  target: LatexBuildTarget,
  options: { readonly reprobeToolchain?: boolean } = {},
): void {
  const key = latexBuildKey(target);
  const loop = loops.get(key);
  if (!loop) {
    pendingRebuilds.add(key);
    return;
  }
  if (loop.probingForBuild) return;
  pendingRebuilds.delete(key);
  const entry = useLatexBuildStore.getState().entries[key] ?? EMPTY_ENTRY;
  if (
    options.reprobeToolchain === true &&
    entry.toolchain !== null &&
    entry.toolchain.kind === null
  ) {
    void reprobeThenBuild(key, target, loop);
    return;
  }
  runBuild(key, target, loop);
}

/**
 * A producer-neutral binding event is only a wake-up hint. Re-reading the
 * LaTeX status keeps the build coordinator authoritative and also preserves
 * its diagnostics, toolchain phase, and source-evidence checks.
 */
export function notifyLatexBindingChange(target: LatexBuildTarget): void {
  const key = latexBuildKey(target);
  const loop = loops.get(key);
  if (loop === undefined || loop.stopped) return;
  clearTimer(loop);
  schedulePoll(key, target, loop, 0);
}

/** The build waits for the probe: an engine found now is one this build can use. */
async function reprobeThenBuild(
  key: string,
  target: LatexBuildTarget,
  loop: WatchLoop,
): Promise<void> {
  clearTimer(loop);
  issueSequence(loop);
  loop.probingForBuild = true;
  setRequesting(key, true);
  try {
    await pollToolchain(key, target, true);
  } finally {
    loop.probingForBuild = false;
  }
  // Pass the pending state straight to the build. Closing the document
  // already released it, and a reopened document has its own watch loop.
  if (loop.stopped) return;
  runBuild(key, target, loop);
}

/**
 * Ask the environment to install the LaTeX distribution Scient pins. The
 * server answers with the state it left behind and the watch loop takes it
 * from there, so this returns as soon as the install is under way.
 */
export function requestManagedLatexInstall(target: LatexBuildTarget): void {
  const key = latexBuildKey(target);
  const loop = loops.get(key);
  if (!loop) return;
  void runInstallRequest(key, target, loop);
}

async function runInstallRequest(
  key: string,
  target: LatexBuildTarget,
  loop: WatchLoop,
): Promise<void> {
  if (loop.stopped) return;
  if (installUnderway(key)) return;
  clearTimer(loop);
  updateEntry(key, (current) => ({ ...current, installRequesting: true, error: null }));
  try {
    const managedInstall = await requestLatexToolchainInstall(target.environmentId);
    if (loop.stopped) return;
    updateEntry(key, (current) => ({ ...current, managedInstall, installRequesting: false }));
    schedulePoll(key, target, loop, LATEX_POLL_INTERVAL_MS);
  } catch (error) {
    if (loop.stopped) return;
    updateEntry(key, (current) => ({ ...current, installRequesting: false }));
    applyTransportError(key, error);
    schedulePoll(key, target, loop, LATEX_OFFLINE_POLL_INTERVAL_MS);
  } finally {
    updateEntry(key, (current) =>
      current.installRequesting ? { ...current, installRequesting: false } : current,
    );
  }
}

export function cancelLatexBuild(target: LatexBuildTarget): void {
  const key = latexBuildKey(target);
  const loop = loops.get(key);
  if (!loop) return;
  void runRequest(key, target, loop, () =>
    requestLatexCancel(target.environmentId, {
      workspaceRoot: target.cwd,
      relativePath: target.relativePath,
    }),
  );
}

export function resetLatexBuildsForTests(): void {
  for (const [key, loop] of loops) {
    loop.stopped = true;
    clearTimer(loop);
    loops.delete(key);
  }
  pendingRebuilds.clear();
  useLatexBuildStore.setState({ entries: {} });
}
