import { createContext, use, useLayoutEffect } from "react";
export const PowerPointRevision = createContext<{
  hold: (active: boolean) => void;
  url: string | null;
  changed: string | null;
} | null>(null);

export function usePowerPointRevision() {
  const state = use(PowerPointRevision);
  const hold = state?.hold;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The mounted editor owns the file until Done or leaving its keyed file panel.
  useLayoutEffect(() => {
    if (!hold) return;
    hold(true);
    return () => hold(false);
  }, [hold]);
  return state;
}
