import { observation } from "./experience";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadShells } from "../../state/threads";
import { useEffect } from "react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { recordScientAnalyticsInContext, scientAnalyticsProductContext } from "./client";

/** A sampled window, not elapsed time. Never backfill ticks missed during sleep or throttling. */
export function useAttentionSamples() {
  const environmentId = usePrimaryEnvironmentId();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns window listeners and the sampling timer
  useEffect(() => {
    if (!environmentId) return;
    let context: string | undefined;
    let lastInput = -Infinity;
    const empty = () => ({ samples: 0, visible: 0, focused: 0, recent: 0 });
    let counts = empty();
    function input(event: Event) {
      if (context && event.isTrusted) lastInput = Date.now();
    }
    // A foreground delayed timer is a responsiveness signal. Sleep, hiding, and
    // resuming must not turn into a fabricated multi-hour renderer freeze.
    let baseline = 0;
    let nextSample = 0;
    function workload() {
      try {
        if (!environmentId) return {};
        const overlapping = appAtomRegistry
          .get(environmentThreadShells.environmentThreadsAtom(environmentId))
          .filter(
            (t) => t.status === "running" || t.status === "starting" || t.status === "preparing",
          ).length;
        return { overlapping };
      } catch {
        return {};
      }
    }
    const reset = () => {
      baseline = 0;
    };
    const pulse = () => {
      const now = performance.now();
      const gap = now - baseline - 2000;
      if (!document.hasFocus() || document.visibilityState !== "visible") {
        reset();
        return;
      }
      if (
        baseline &&
        ((gap >= 500 && gap < 60_000) || now >= nextSample) &&
        context &&
        context === scientAnalyticsProductContext(environmentId)
      ) {
        const observe = observation(environmentId, "experience");
        const fields = { ...workload(), active: Date.now() - lastInput < 60_000 };
        if (now >= nextSample) {
          observe?.("renderer_sample", fields);
          nextSample = now + 300_000;
        }
        if (gap >= 500 && gap < 60_000)
          observe?.("renderer_gap", { ...fields, elapsedMs: Math.round(gap) });
      }
      baseline = now;
    };
    const timerPulse = window.setInterval(pulse, 2000);
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("blur", reset);
    const tick = () => {
      const next = scientAnalyticsProductContext(environmentId);
      if (next !== context) {
        lastInput = -Infinity;
        counts = empty();
        context = next;
      }
      if (!context) return;
      counts.samples++;
      if (document.visibilityState === "visible") {
        counts.visible++;
        if (document.hasFocus()) {
          counts.focused++;
          const age = Date.now() - lastInput;
          if (age >= 0 && age < 60_000) counts.recent++;
        }
      }
      if (counts.samples === 20) {
        const batch = counts;
        counts = empty();
        if (!batch.visible) return;
        recordScientAnalyticsInContext(environmentId, context, {
          name: "work.observed",
          properties: { signal: "attention", ...batch },
        });
      }
    };
    const events = ["pointerdown", "keydown", "wheel"] as const;
    for (const name of events)
      window.addEventListener(name, input, { capture: true, passive: true });
    const timer = window.setInterval(tick, 15_000);
    return () => {
      for (const name of events) window.removeEventListener(name, input, true);
      window.clearInterval(timerPulse);
      window.removeEventListener("blur", reset);
      document.removeEventListener("visibilitychange", reset);
      window.clearInterval(timer);
    };
  }, [environmentId]);
}
