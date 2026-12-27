import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopGoogleSession } from "@t3tools/contracts/scient/desktopAccountsBridge";
import { expect, it, vi } from "vite-plus/test";

import {
  forgetGoogleCopy,
  googleCopyGeneration,
  noteGoogleCopy,
  observeGoogleCopy,
  pruneGoogleCopies,
} from "./googleCopyObservation";

const state = vi.hoisted(() => ({
  /** The consent context in force now; undefined while nothing may be collected. */
  context: "consent-a" as string | undefined,
  contexts: [] as string[],
  events: [] as Array<[string, unknown]>,
}));
vi.mock("../analytics/accountBrowserAnalytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../analytics/accountBrowserAnalytics")>()),
  beginAccountBrowserObservation: () => ({ context: state.context, record: () => undefined }),
  recordInAccountBrowserContext: (
    _environmentId: string,
    context: string,
    name: string,
    fields: unknown,
  ) => {
    state.contexts.push(context);
    state.events.push([name, fields]);
  },
}));

const environmentId = EnvironmentId.make("synthetic");
const MINUTE = 60_000;
const T0 = 1_800_000_000_000;
const valid = [{ email: "a@example.com", valid: true }];
const invalid = [{ email: "a@example.com", valid: false }];

function setup({ storage = new Map<string, string>() } = {}) {
  state.context = "consent-a";
  state.contexts = [];
  state.events = [];
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  return { storage, [Symbol.dispose]: () => void vi.unstubAllGlobals() };
}

/** A copy whose work began under `began`, by default the consent in force now. */
const note = (
  source: Parameters<typeof noteGoogleCopy>[2],
  at: number,
  { profileId = "work", began = state.context } = {},
) => noteGoogleCopy(environmentId, profileId, source, { context: began }, at);

const observe = (sessions: ReadonlyArray<DesktopGoogleSession> | null, at: number) =>
  observeGoogleCopy(
    environmentId,
    "work",
    googleCopyGeneration(environmentId, "work")!,
    sessions,
    at,
  );

it("keeps a copy only under the consent it was made in", () => {
  using _ = setup();
  // Analytics off: nothing is followed.
  state.context = undefined;
  note("browser_window", T0);
  expect(googleCopyGeneration(environmentId, "work")).toBeUndefined();
  // A window opened while off finishes after it was turned on: still nothing.
  state.context = "consent-b";
  noteGoogleCopy(environmentId, "work", "browser_window", { context: undefined }, T0);
  expect(googleCopyGeneration(environmentId, "work")).toBeUndefined();
  // Turned off and on again while a window was open: its copy isn't followed either.
  note("browser_window", T0, { began: "consent-a" });
  expect(googleCopyGeneration(environmentId, "work")).toBeUndefined();
  // A copy followed under one consent. While consent is off or unknown, answers are set aside.
  note("browser_window", T0);
  observe(valid, T0 + MINUTE);
  state.context = undefined;
  observe(invalid, T0 + 2 * MINUTE);
  expect(googleCopyGeneration(environmentId, "work")).toBeDefined();
  // Consent given again is a new context: the copy is forgotten and nothing more is sent.
  state.context = "consent-c";
  observe(invalid, T0 + 3 * MINUTE);
  expect(googleCopyGeneration(environmentId, "work")).toBeUndefined();
  expect(state.contexts).toEqual(["consent-b"]);
});

it("follows nothing after a sign-out through Scient, or past its bounds", () => {
  using f = setup();
  note("browser_window", T0);
  forgetGoogleCopy(environmentId, "work");
  expect(googleCopyGeneration(environmentId, "work")).toBeUndefined();
  for (const profileId of ["work", "gone", "old"])
    note("browser_window", profileId === "old" ? T0 : T0 + 29 * 86_400_000, { profileId });
  pruneGoogleCopies(environmentId, ["work", "old"], T0 + 30 * 86_400_000);
  expect(Object.keys(JSON.parse(f.storage.get(`scient:google-copies:${environmentId}`)!))).toEqual([
    "work",
  ]);
  // Anything else in storage reads as no record.
  f.storage.set(`scient:google-copies:${environmentId}`, JSON.stringify({ work: { v: 2 } }));
  expect(googleCopyGeneration(environmentId, "work")).toBeUndefined();
});

it("reports Google's answers under Google's host, in buckets of the copy's age", () => {
  using _ = setup();
  note("main_copy", T0);
  observe(valid, T0 + MINUTE);
  observe(invalid, T0 + 3 * 3_600_000);
  expect(state.events).toEqual([
    [
      "accounts.google_copy.checked",
      { variant: "main_copy", outcome: "valid", site: "google.com" },
    ],
    [
      "accounts.google_copy.ended",
      { variant: "main_copy", ageBucket: "2h_24h", lastValidBucket: "lt_5m", site: "google.com" },
    ],
  ]);
});
