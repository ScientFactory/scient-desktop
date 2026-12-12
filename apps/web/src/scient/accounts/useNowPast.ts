import { useState } from "react";

import { useNowAfter } from "~/hooks/useDeadline";

/**
 * The time now, read again each time one of `ends` (epoch ms) passes: a status that a hold's end
 * changes, such as a university's "Ready", updates then and not only at the next snapshot.
 */
export function useNowPast(ends: ReadonlyArray<number>) {
  const [floor, setFloor] = useState(() => Date.now());
  const next = ends.reduce<number | null>(
    (soonest, end) => (end > floor && (soonest === null || end < soonest) ? end : soonest),
    null,
  );
  // A second past the end, so a timer that fires early still reads the hold as over.
  const nowMs = useNowAfter(next === null ? null : next + 1000);
  if (nowMs > floor) setFloor(nowMs);
  return Math.max(nowMs, floor);
}
