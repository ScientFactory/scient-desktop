import { fakeTimers } from "../../../test/render";
import { expect, it, vi } from "vite-plus/test";
import { observeMathFieldReadiness } from "./mathFieldReadiness";

it.each([true, false])(
  "allows a full geometry check after a stalled first frame (ink %s)",
  (visible) => {
    const field = document.createElement("span");
    const root = field.attachShadow({ mode: "open" });
    if (visible)
      root.innerHTML =
        '<span class="ML__latex" style="display:inline-block;width:20px;height:20px">x</span>';
    document.body.append(field);
    using _timers = fakeTimers();
    const cancel = observeMathFieldReadiness(field, field, false, 0);
    try {
      vi.advanceTimersToNextFrame();
      expect(field.dataset.scientMathReady).toBeUndefined();
      vi.advanceTimersToNextFrame();
      vi.advanceTimersToNextFrame();
      expect(field.dataset.scientMathReady).toBe(visible ? "true" : "failed");
    } finally {
      cancel();
      field.remove();
    }
  },
);

it.each(["same", "different text", "different width", "no reader", "empty"])(
  "uses a first-frame ink witness only when the staged preview matches (%s)",
  async (kind) => {
    const host = document.createElement("div");
    host.innerHTML =
      '<div data-node-view-wrapper><span class="scient-latex-math-preview"></span></div><div data-math-editor-staging="reading"><span></span></div>';
    const stage = host.lastElementChild as HTMLElement;
    const field = stage.firstElementChild as HTMLElement;
    const reader = host.querySelector(".scient-latex-math-preview")!;
    const ink = (node: Element, text: string, width: number) => {
      const span = document.createElement("span");
      span.className = "ML__latex";
      span.style.cssText = `display:inline-block;width:${width}px;height:20px`;
      span.textContent = text;
      node.attachShadow({ mode: "open" }).append(span);
    };
    if (kind !== "no reader")
      ink(reader, kind === "different text" ? "y" : "x", kind === "different width" ? 25 : 20);
    ink(field, "x", 20);
    document.body.append(host);
    await document.fonts.ready;
    let signals = 0;
    stage.addEventListener("scient-latex-math-ready", () => signals++);
    using _timers = fakeTimers();
    const cancel = observeMathFieldReadiness(field, stage, kind === "empty");
    try {
      vi.advanceTimersToNextFrame();
      expect(signals).toBe(kind === "same" ? 1 : 0);
      vi.advanceTimersToNextFrame();
      vi.advanceTimersToNextFrame();
      expect(signals).toBe(1);
      expect(field.dataset.scientMathReady).toBe("true");
    } finally {
      cancel();
      host.remove();
    }
  },
);
