import { describe, expect, it } from "vite-plus/test";

import { resolveWorkEntryToolPresentation } from "./presentation.js";

describe("resolveWorkEntryToolPresentation", () => {
  // regression: a892edfa6b fix: brand owned agent tools as Scient
  it.each(["inProgress", "completed", "failed", "declined", "stopped"] as const)(
    "preserves historical tool identity and lifecycle after the Scient cutover: %s",
    (toolLifecycleStatus) => {
      const entry = { label: "scient_thread_read", toolLifecycleStatus };
      const canonical = resolveWorkEntryToolPresentation(entry);
      expect(canonical?.icon).toBe("scient");
      for (const label of [
        "mcp__scient__scient_thread_read",
        "scient.scient_thread_read",
        "scient · scient_thread_read",
        "t3_thread_read",
        "mcp__t3-code__t3_thread_read",
        "t3_code/t3_thread_read",
      ]) {
        expect(resolveWorkEntryToolPresentation({ ...entry, label })).toEqual(canonical);
      }
    },
  );
});
