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
      window.clearInterval(timer);
    };
  }, [environmentId]);
}
