/**
 * A lane per key: each run starts once the key's previous run settles, whatever its outcome,
 * and a key is forgotten when its lane is idle.
 */
export function makeKeyedLane(): <A>(key: string, run: () => Promise<A>) => Promise<A> {
  const lanes = new Map<string, Promise<unknown>>();
  return <A>(key: string, run: () => Promise<A>): Promise<A> => {
    const next = (lanes.get(key) ?? Promise.resolve()).catch(() => undefined).then(run);
    lanes.set(key, next);
    void next
      .finally(() => {
        if (lanes.get(key) === next) lanes.delete(key);
      })
      .catch(() => undefined);
    return next;
  };
}

/**
 * One background pass per key at a time. A call while a pass runs gets the running promise and
 * has the running `pass` repeated once after it; the call's own `pass` is not used.
 */
export function makeCoalescingPass(): (key: string, pass: () => Promise<void>) => Promise<void> {
  const running = new Map<string, Promise<void>>();
  const requested = new Set<string>();
  return (key, pass) => {
    const current = running.get(key);
    if (current) {
      requested.add(key);
      return current;
    }
    const passes = (async () => {
      do {
        requested.delete(key);
        await pass();
      } while (requested.has(key));
    })().finally(() => running.delete(key));
    running.set(key, passes);
    return passes;
  };
}
