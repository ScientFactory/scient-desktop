import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { resolveBrowserDefaults } from "~/browser/browserDefaults";
import { checkGoogle } from "./googleRecovery";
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
  const check = async () => {
    if (checking) {
      checkAgain = true;
      return;
    }
    checking = true;
    lastCheck = Date.now();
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
          if (kind === "incognito") continue;
          const generation = googleCopyGeneration(environmentId, id);
          const sessions = await checkGoogle(id, environmentId);
          if (disposed) return;
          if (generation !== googleCopyGeneration(environmentId, id)) continue;
          if (generation) observeGoogleCopy(environmentId, id, generation, sessions);
          if (sessions)
            await runQuietly(registry, accountsState.googleSessionsSeen, environmentId, {
              profileId: BrowserProfileId.make(id),
              sessions,
            });
        }
      };
      await Promise.all([worker(), worker()]);
    } finally {
      checking = false;
      if (checkAgain && !disposed) {
        checkAgain = false;
        void check();
      }
    }
  };
  const onFocus = () => {
    if (Date.now() - lastCheck >= FOCUS_CHECK_GAP_MS) void check();
  };
  const onChange = () => void check();
  const offActivity = bridge?.onGoogleActivity?.(() => {
    if (Date.now() - lastCheck >= ACTIVITY_CHECK_GAP_MS) void check();
  });
  const first = setTimeout(onChange, FIRST_CHECK_DELAY_MS);
  window.addEventListener("focus", onFocus);
  window.addEventListener("scient-accounts-session-changed", onChange);
  return () => {
    disposed = true;
    offActivity?.();
    clearTimeout(first);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("scient-accounts-session-changed", onChange);
  };
}
