import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveViewedImageAsset,
  resolveWorkEntryToolPresentation,
  viewedImageKey,
  workEntriesViewedImages,
} from "./presentation.js";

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

describe("workEntriesViewedImages with kept copies", () => {
  const look = (chatImageId?: string, toolLifecycleStatus = "completed") =>
    ({
      label: "Viewed image",
      toolLifecycleStatus,
      viewedImagePath: "/tmp/shot.png",
      structuredPayload: {
        type: "dynamic_tool",
        viewedImagePath: "/tmp/shot.png",
        ...(chatImageId === undefined ? {} : { chatImageId }),
      },
    }) as never;

  it("shows both looks at a file that was overwritten in between, in order", () => {
    const images = workEntriesViewedImages([look("first.png"), look("second.png")]);
    expect(images.map((image) => image.chatImageId)).toEqual(["first.png", "second.png"]);
    expect(new Set(images.map(viewedImageKey)).size).toBe(2);
  });

  it("shows one image for repeated looks at unchanged bytes", () => {
    expect(workEntriesViewedImages([look("same.png"), look("same.png")])).toHaveLength(1);
  });

  it("adds no second image for a look that has no copy", () => {
    expect(
      workEntriesViewedImages([look(), look("kept.png"), look(undefined, "inProgress")]),
    ).toEqual([{ path: "/tmp/shot.png", pending: false, chatImageId: "kept.png" }]);
  });

  it("asks the server for the copy only when the entry has one", () => {
    const threadId = ThreadId.make("thread");
    const resource = (chatImageId?: string) =>
      resolveViewedImageAsset("/tmp/shot.png", { threadId, chatImageId })?.resource;
    expect(resource("kept.png")).toMatchObject({ path: "/tmp/shot.png", chatImageId: "kept.png" });
    expect(resource()).not.toHaveProperty("chatImageId");
  });
});
