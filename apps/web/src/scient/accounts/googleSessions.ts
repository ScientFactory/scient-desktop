import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { resolveBrowserDefaults } from "~/browser/browserDefaults";
import { observeGoogleSession, GoogleCheckFinished } from "./googleRecovery";
import { accountsState } from "./accountsState";
import { runQuietly } from "./quietCommands";
import {
  googleCopyGeneration,
  observeGoogleCopy,
  pruneGoogleCopies,
} from "./googleCopyObservation";

/** Coming back to the app asks again at most this often. */
const FOCUS_CHECK_GAP_MS = 5 * 60 * 1000;
/** A signed-in Google page asks again at most this often. */
const ACTIVITY_CHECK_GAP_MS = 60 * 1000;
const FIRST_CHECK_DELAY_MS = 3_000;
/**
 * Keeps Accounts in step with Google: one row per address in each browser profile, saying whether
 * Google still accepts it. It runs at startup, after a sign-in, when the app regains focus, when
 * a Check asks, and when a signed-in Google page refreshes a profile's session.
 */
export function watchGoogleSessions(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
) {
  const bridge = window.desktopBridge?.accounts;
  const read = bridge?.googleSessions;
  if (!read) return () => undefined;
  let lastCheck = 0;
  let checking = false;
  let checkAgain = false;
  // Disposed mid-read (owner handoff, reload): the late answer is no longer this window's to keep.
  let disposed = false;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const due = new Set<string>();
  const inFlight = new Map<string, () => void>();
  const forget = (id: string) => {
    inFlight.get(id)?.();
    inFlight.delete(id);
  };
  const schedule = (profileId: string, delay?: number) => {
    clearTimeout(timers.get(profileId));
    timers.delete(profileId);
    due.delete(profileId);
    if (delay && !disposed)
      timers.set(
        profileId,
        setTimeout(() => {
          timers.delete(profileId);
          due.add(profileId);
          void check(true);
        }, delay),
      );
  };
  const check = async (targeted = false) => {
    if (checking) {
      if (!targeted) checkAgain = true;
      return;
    }
    checking = true;
    if (!targeted) lastCheck = Date.now();
    const requested = new Set(due);
    due.clear();
    try {
      const { profiles } = await resolveBrowserDefaults();
      if (disposed) return;
      pruneGoogleCopies(
        environmentId,
        profiles.map(({ id }) => id),
      );
      // Let another profile make progress while one waits for the network.
      // Two workers share the queue; even many profiles cannot flood Google.
      const remaining = profiles.values();
      const worker = async () => {
        for (const { id, kind } of remaining) {
          if (disposed) return;
          if (kind === "incognito" || (targeted && !requested.has(id))) continue;
          schedule(id);
          const generation = googleCopyGeneration(environmentId, id);
          const observation = observeGoogleSession(id, environmentId);
          inFlight.set(id, observation.forget);
          const sessions = await observation.read;
          if (!inFlight.delete(id)) continue;
          if (disposed) return;
          if (generation !== googleCopyGeneration(environmentId, id)) continue;
          if (generation) observeGoogleCopy(environmentId, id, generation, sessions);
          if (observation.manual()) continue;
          const result = await runQuietly(
            registry,
            accountsState.googleSessionsSeen,
            environmentId,
            {
              profileId: BrowserProfileId.make(id),
              sessions,
            },
          );
          // Only the server knows which negative answers need confirmation.
          // Never start a polling loop when confirmation itself fails.
          if (sessions !== null && result._tag === "Success")
            schedule(id, result.value.recheckAfterMs);
        }
      };
      await Promise.all([worker(), worker()]);
    } finally {
      checking = false;
      if (checkAgain && !disposed) {
        checkAgain = false;
        void check();
      } else if (due.size && !disposed) void check(true);
    }
  };
  const onFocus = () => {
    if (Date.now() - lastCheck >= FOCUS_CHECK_GAP_MS) void check();
  };
  const onChange = () => {
    // A sign-in or import may replace a session before its old read returns.
    for (const id of inFlight.keys()) forget(id);
    void check();
  };
  const onManual = (event: Event) => {
    if (event instanceof GoogleCheckFinished && event.environmentId === environmentId) {
      // A manual answer takes precedence over any older background read.
      forget(event.profileId);
      schedule(event.profileId, event.delay);
    }
  };
  window.addEventListener("scient-google-check-finished", onManual);
  const offActivity = bridge?.onGoogleActivity?.(() => {
    if (Date.now() - lastCheck >= ACTIVITY_CHECK_GAP_MS) void check();
  });
  const first = setTimeout(onChange, FIRST_CHECK_DELAY_MS);
  window.addEventListener("focus", onFocus);
  window.addEventListener("scient-accounts-session-changed", onChange);
  return () => {
    disposed = true;
    for (const id of inFlight.keys()) forget(id);
    offActivity?.();
    clearTimeout(first);
    window.removeEventListener("scient-google-check-finished", onManual);
    for (const timer of timers.values()) clearTimeout(timer);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("scient-accounts-session-changed", onChange);
  };
}
