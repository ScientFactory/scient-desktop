import { fakeTimers } from "../../../test/render";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { expect, it, vi } from "vite-plus/test";
import { latexOpeningPlan, loadLatexVisualDocument } from "./latexProgressiveLoading";

it("yields to adjacent input but completes once before editing and releases its listeners", () => {
  const previous = localStorage.getItem("scient.live");
  const plan = latexOpeningPlan({
    type: "doc",
    content: Array.from({ length: 250 }, (_, i) => ({
      type: "paragraph",
      content: [{ type: "text", text: "Line " + i }],
    })),
  });
  const editor = new Editor({ extensions: [StarterKit], content: plan.content });
  const done = vi.fn();
  try {
    localStorage.setItem("scient.live", "on");
    using _timers = fakeTimers();
    using listen = vi.spyOn(document, "addEventListener");
    const loader = loadLatexVisualDocument(editor, plan, { onDone: done });
    const options = listen.mock.calls.find(([name]) => name === "beforeinput")?.[2];
    const signal = typeof options === "object" ? options.signal : undefined;
    expect(signal?.aborted).toBe(false);
    const adjacent = () =>
      document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "x" }));
    for (let i = 0; i < 12; i++) {
      adjacent();
      vi.advanceTimersByTime(80);
      expect(editor.state.doc.childCount).toBe(plan.end);
    }
    adjacent();
    vi.advanceTimersByTime(60);
    expect(editor.state.doc.childCount).toBe(plan.end + 1);
    expect(loader.complete()).not.toBeNull();
    expect(signal?.aborted).toBe(true);
    expect(editor.state.doc.eq(editor.schema.nodeFromJSON(plan.document))).toBe(true);
    expect(loader.complete()).toBeNull();
    vi.advanceTimersByTime(500);
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
  } finally {
    if (previous === null) localStorage.removeItem("scient.live");
    else localStorage.setItem("scient.live", previous);
    editor.destroy();
  }
});
