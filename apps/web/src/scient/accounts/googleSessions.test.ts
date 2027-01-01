import * as Effect from "effect/Effect";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopGoogleSession } from "@t3tools/contracts/scient/desktopAccountsBridge";
import { expect, it, vi } from "vite-plus/test";

import { GoogleCheckFinished, observeGoogleSession } from "./googleRecovery";
import { watchGoogleSessions } from "./googleSessions";

const state = vi.hoisted(() => ({
  profiles: [] as Array<{ id: string; kind: string }>,
  seen: [] as unknown[],
  retry: false,
}));
vi.mock("~/browser/browserDefaults", () => ({
  resolveBrowserDefaults: async () => ({ profiles: state.profiles }),
}));
vi.mock("./accountsState", () => ({
  accountsState: {
    googleSessionsSeen: {
      run: (_registry: unknown, input: { input: { profileId: string } }) =>
        Effect.sync(() => {
          state.seen.push(input.input);
          return state.retry && input.input.profileId === "work" ? { recheckAfterMs: 60_000 } : {};
        }),
    },
  },
}));
vi.mock("./googleCopyObservation", () => ({
  googleCopyGeneration: () => undefined,
  observeGoogleCopy: () => undefined,
  pruneGoogleCopies: () => undefined,
}));

/** The owner window's watcher; each profile's read waits until the test answers it. */
function watcher() {
  const reads: Array<{
    readonly profileId: string;
    readonly answer: PromiseWithResolvers<ReadonlyArray<DesktopGoogleSession> | null>;
  }> = [];
  let activity: (() => void) | undefined;
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      desktopBridge: {
        accounts: {
          googleSessions: (profileId: string) => {
            const answer = Promise.withResolvers<ReadonlyArray<DesktopGoogleSession> | null>();
            reads.push({ profileId, answer });
            return answer.promise;
          },
          onGoogleActivity: (listener: () => void) => {
            activity = listener;
            return () => (activity = undefined);
          },
        },
      },
    }),
  );
  const dispose = watchGoogleSessions({} as never, EnvironmentId.make("synthetic"));
  return { reads, activity: () => activity?.(), dispose };
}

it("asks Google again after a signed-in Google page, and a hung profile holds no other", async () => {
  vi.useFakeTimers();
  state.profiles = [
    { id: "work", kind: "custom" },
    { id: "private", kind: "incognito" },
    { id: "home", kind: "custom" },
    { id: "lab", kind: "custom" },
  ];
  state.seen = [];
  const watching = watcher();
  try {
    await vi.advanceTimersByTimeAsync(3_000);
    expect(watching.reads.map((read) => read.profileId)).toEqual(["work", "home"]);
    // regression: one probe that never answered stalled every later check.

    watching.reads[1]!.answer.resolve([{ email: "a@example.com", valid: true }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.seen).toHaveLength(1);
    expect(watching.reads.map((read) => read.profileId)).toEqual(["work", "home", "lab"]);
    // A timed out read does not overwrite the next result.
    await vi.advanceTimersByTimeAsync(20_000);
    watching.reads[0]!.answer.resolve([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.seen.slice(1)).toEqual([
      { profileId: "work", sessions: null },
      { profileId: "lab", sessions: null },
    ]);

    await vi.advanceTimersByTimeAsync(60_000);
    watching.activity();
    await vi.advanceTimersByTimeAsync(0);
    expect(watching.reads.map((read) => read.profileId)).toEqual([
      "work",
      "home",
      "lab",
      "work",
      "home",
    ]);
  } finally {
    watching.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("honors a second deadline in the same profile and stops after an unavailable check", async () => {
  vi.useFakeTimers();
  state.profiles = [
    { id: "work", kind: "custom" },
    { id: "home", kind: "custom" },
  ];
  state.retry = true;
  const watching = watcher();
  try {
    await vi.advanceTimersByTimeAsync(3000);
    for (const read of watching.reads) read.answer.resolve([]);
    await vi.advanceTimersByTimeAsync(60_001);
    expect(watching.reads.map(({ profileId }) => profileId)).toEqual(["work", "home", "work"]);
    watching.reads[2]!.answer.resolve([]);
    await vi.advanceTimersByTimeAsync(60_001);
    expect(watching.reads.map(({ profileId }) => profileId)).toEqual([
      "work",
      "home",
      "work",
      "work",
    ]);
    watching.reads[3]!.answer.resolve(null);
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(watching.reads).toHaveLength(4);
  } finally {
    state.retry = false;
    watching.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("discards an older background answer and cancels a scheduled confirmation after a manual check", async () => {
  vi.useFakeTimers();
  state.profiles = [{ id: "work", kind: "custom" }];
  state.seen = [];
  state.retry = true;
  const watching = watcher();
  const checked = () =>
    window.dispatchEvent(new GoogleCheckFinished(EnvironmentId.make("synthetic"), "work"));
  try {
    await vi.advanceTimersByTimeAsync(3000);
    checked();
    watching.reads[0]!.answer.resolve([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.seen).toHaveLength(0);
    window.dispatchEvent(new Event("scient-accounts-session-changed"));
    await vi.advanceTimersByTimeAsync(0);
    watching.reads[1]!.answer.resolve([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.seen).toHaveLength(1);
    checked();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(watching.reads).toHaveLength(2);
  } finally {
    state.retry = false;
    watching.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("coalesces a manual observation with a background one only on the same computer and profile", async () => {
  vi.useFakeTimers();
  state.profiles = [{ id: "work", kind: "custom" }];
  state.seen = [];
  const watching = watcher();
  try {
    await vi.advanceTimersByTimeAsync(3000);
    const joined = observeGoogleSession("work", EnvironmentId.make("synthetic"), true);
    const other = observeGoogleSession("work", EnvironmentId.make("remote"));
    const different = observeGoogleSession("home", EnvironmentId.make("synthetic"));
    expect(watching.reads).toHaveLength(3);
    for (const read of watching.reads) read.answer.resolve([]);
    await Promise.all([joined.read, other.read, different.read]);
    expect(state.seen).toEqual([]); // The foreground publishes the observation exactly once.
    const next = observeGoogleSession("work", EnvironmentId.make("synthetic"));
    expect(watching.reads).toHaveLength(4);
    watching.reads.at(-1)!.answer.resolve(null);
    expect(await next.read).toBeNull();
  } finally {
    watching.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("a sign-in during a check discards the old negative and publishes only the new address", async () => {
  vi.useFakeTimers();
  state.profiles = [{ id: "work", kind: "custom" }];
  state.seen = [];
  const watching = watcher();
  try {
    await vi.advanceTimersByTimeAsync(3000);
    window.dispatchEvent(new Event("scient-accounts-session-changed"));
    watching.reads[0]!.answer.resolve([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.seen).toEqual([]);
    const sessions = [{ email: "me@example.org", valid: true }];
    watching.reads[1]!.answer.resolve(sessions);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.seen).toEqual([{ profileId: "work", sessions }]);
  } finally {
    watching.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
