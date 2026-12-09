// The chat canvas in a right-to-left interface: the chat lane's insets are applied by the
// reading direction, so the floating preview, placed in screen pixels, mirrors with them.
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { resolveChatCanvasModel, type ChatCanvasMeasurements } from "./canvasStore";
import type { ChatCanvasPreview } from "./chatCanvasLayout";

const threadRef = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
};
const measurements: ChatCanvasMeasurements = {
  width: 1100,
  height: 900,
  padding: 48,
  maxChatWidth: 768,
  maxHtmlPreviewWidth: 768,
  minChatWidth: 640,
  detailsCardWidth: 280,
  composerHeight: 180,
  timelineGutter: 0,
  findBar: null,
};
const preview: ChatCanvasPreview = {
  key: "browser:one",
  width: 320,
  position: null,
  source: { width: 1600, height: 1000 },
};

const layout = (
  direction: "ltr" | "rtl",
  position: ChatCanvasPreview["position"],
  findBar: ChatCanvasMeasurements["findBar"] = null,
) =>
  resolveChatCanvasModel({
    measurements: { ...measurements, findBar },
    detailsCardMeasurement: null,
    threadRef,
    preview: position ? { ...preview, position } : preview,
    detailsCardInlineOpen: false,
    direction,
  }).layout;

it.each([
  ["where it opens", null, null],
  ["where it was dragged", { x: 700, y: 400 }, { x: 1100 - 700 - 320, y: 400 }],
])(
  "mirrors the floating preview with the chat lane in a right-to-left interface (%s)",
  (_, leftToRight, rightToLeft) => {
    const english = layout("ltr", leftToRight);
    const hebrew = layout("rtl", rightToLeft);
    // The lane keeps the same insets, which the page applies from the other side...
    expect(hebrew.chat).toEqual(english.chat);
    // ...so the preview sits at the mirrored spot on screen.
    expect(hebrew.frame).toEqual({
      ...english.frame,
      x: measurements.width - english.frame!.x - english.frame!.width,
    });
  },
);

it("keeps the floating preview clear of the find bar in a right-to-left interface", () => {
  // The find bar sits at the reading end: the right in English, the left in Hebrew. The
  // preview is dragged up under it.
  const english = layout("ltr", { x: 760, y: 20 }, { left: 768, right: 1088, bottom: 60 });
  const hebrew = layout("rtl", { x: 20, y: 20 }, { left: 12, right: 332, bottom: 60 });
  expect(english.frame!.y).toBeGreaterThan(60);
  expect(hebrew.chat).toEqual(english.chat);
  expect(hebrew.frame).toEqual({
    ...english.frame,
    x: measurements.width - english.frame!.x - english.frame!.width,
  });
});
