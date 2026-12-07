import { describe, expect, it } from "vite-plus/test";

import { SessionControl } from "./SessionControl.ts";

describe("SessionControl (Scient)", () => {
  // regression: df7bb1656dc an expired browser request answers without queueing.
  it("rejects an expired action without waiting behind tracked navigation", async () => {
    const control = new SessionControl("agent");
    const committed = Promise.withResolvers<void>();
    const events: string[] = [];
    control.track(committed.promise);
    const queued = control.system(async () => events.push("queued"));
    // Deadlines are performance.now() readings; zero has passed whatever the clock says.
    await expect(
      control.agent("agent", async () => events.push("expired"), 0),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    committed.resolve();
    await queued;
    expect(events).toEqual(["queued"]);
  });
});
