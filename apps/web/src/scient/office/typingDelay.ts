/**
 * From a key that writes something to the next frame, measured by the browser (Event Timing), so a
 * key costs one number to remember. The browser reports steps of 8 ms and leaves out frames within
 * 16 ms, which count as 16 here.
 */
const FASTEST_MS = 16;
/** The browser reports a key within a few frames; older ones will not come any more. */
const MOST_WAITING = 256;

/** Two readings of one event's time can differ in their last digits. */
const nameOf = (time: number) => Math.round(time * 10);
/** In the document, and not in Find, a dialog or the toolbar. The editor plays some keys again. */
const writes = (event: KeyboardEvent) =>
  event.isTrusted &&
  !(event.target as Element).closest(
    'input, [role="search"], [role="dialog"], [role="toolbar"], [role="menu"]',
  ) &&
  !event.ctrlKey &&
  !event.metaKey &&
  (event.key.length === 1 || ["Enter", "Backspace", "Delete"].includes(event.key));

/** The value that `share` of all are at or under, where those not in `slow` took `FASTEST_MS`. */
export function delayAt(share: number, typed: number, slow: ReadonlyMap<number, number>): number {
  let left = typed - Math.ceil(typed * share);
  for (const [ms, count] of [...slow].toSorted(([a], [b]) => b - a)) {
    if (left < count) return Math.max(ms, FASTEST_MS);
    left -= count;
  }
  return FASTEST_MS;
}

export function typingDelay() {
  let typed = 0;
  let observer: PerformanceObserver | undefined;
  const waiting = new Set<number>();
  let slow = new Map<number, number>();
  const read = (entries: PerformanceEntryList) => {
    for (const { startTime, duration } of entries)
      if (waiting.delete(nameOf(startTime))) {
        const ms = Math.round(duration);
        slow.set(ms, (slow.get(ms) ?? 0) + 1);
      }
  };
  return {
    watch(): () => void {
      if (
        typeof PerformanceObserver === "undefined" ||
        !PerformanceObserver.supportedEntryTypes.includes("event")
      )
        return () => {};
      const own = new PerformanceObserver((list) => read(list.getEntries()));
      own.observe({ type: "event", durationThreshold: FASTEST_MS } as PerformanceObserverInit);
      observer = own;
      return () => {
        own.disconnect();
        if (observer === own) observer = undefined;
      };
    },
    key(event: KeyboardEvent) {
      if (observer === undefined || !writes(event)) return;
      typed += 1;
      waiting.add(nameOf(event.timeStamp));
      if (waiting.size > MOST_WAITING) waiting.delete(waiting.values().next().value!);
    },
    /** What was measured since the last time. */
    take() {
      if (observer) read(observer.takeRecords());
      const [count, all] = [typed, slow];
      typed = 0;
      slow = new Map();
      waiting.clear();
      return count === 0
        ? {}
        : {
            typedKeys: count,
            typingP50Ms: delayAt(0.5, count, all),
            typingP95Ms: delayAt(0.95, count, all),
          };
    },
  };
}
