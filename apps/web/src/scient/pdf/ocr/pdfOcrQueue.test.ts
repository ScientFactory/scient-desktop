import { describe, expect, it } from "vite-plus/test";

import { createPdfOcrQueue } from "./pdfOcrQueue";

describe("recognition queue", () => {
  it("runs the highest priority first, in arrival order, and drops cancelled work", async () => {
    const queue = createPdfOcrQueue(1);
    const ran: string[] = [];
    const started = Promise.withResolvers<void>();
    const blocker = Promise.withResolvers<void>();
    queue.add(1, async () => {
      ran.push("first");
      started.resolve();
      await blocker.promise;
    });
    await started.promise;
    const job = (name: string, priority: number) => {
      const done = Promise.withResolvers<void>();
      const handle = queue.add(priority, async () => {
        ran.push(name);
        done.resolve();
      });
      return { handle, finished: done.promise };
    };
    const search = job("search-a", 1);
    const late = job("search-b", 1);
    const visible = job("visible", 2);
    const dropped = job("left-view", 2);
    expect(dropped.handle.cancel()).toBe(true);
    late.handle.setPriority(3);
    blocker.resolve();
    await Promise.all([search.finished, late.finished, visible.finished]);
    expect(ran).toEqual(["first", "search-b", "visible", "search-a"]);
    // Work that has run can no longer be cancelled.
    expect(late.handle.cancel()).toBe(false);
  });
});
