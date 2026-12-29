/** Session-local counts before transport. A later observation can expose loss of both run reports.
 * No run identifiers, content, timestamps or durable state. One counter per eligible result. */
export function runCheckpoint() {
  const totals = { completed: 0, failed: 0, cancelled: 0, interrupted: 0 };
  let pending = 0;
  return {
    count(properties: Readonly<Record<string, unknown>>) {
      if (properties.signal !== "terminal") return;
      const result = properties.result;
      if (
        result !== "failed" &&
        result !== "completed" &&
        result !== "cancelled" &&
        result !== "interrupted"
      )
        return;
      if (result !== "failed" && properties.started !== true) return;
      pending++;
      return ++totals[result];
    },
    snapshot(force = false) {
      if (!pending || (!force && pending < 25)) return;
      pending = 0;
      return { signal: "checkpoint", ...totals };
    },
  };
}
