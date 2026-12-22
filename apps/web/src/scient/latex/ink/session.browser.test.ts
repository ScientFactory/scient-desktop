import { expect, it } from "vite-plus/test";
import { createLatexEditorSourceSnapshot } from "../latexSourceEditPlan";
import { startInkSession } from "./session";

it("projects the physical file, publishes a digit, undoes, and refuses changed ownership", async () => {
  const viewport = document.createElement("div"),
    host = document.createElement("div");
  viewport.style.cssText = "width:800px;height:500px;overflow:auto";
  viewport.append(host);
  document.body.append(viewport);
  const original = "Term $\\frac{x}{23}$ and text.";
  let snapshot = createLatexEditorSourceSnapshot(original);
  const signal = new AbortController();
  let message: string | null = null;
  let submissions = 0;
  try {
    const active = await startInkSession(
      host,
      viewport,
      snapshot,
      signal.signal,
      () => snapshot,
      (request) => {
        submissions++;
        expect(request.snapshot.id).toBe(snapshot.id);
        const patch = request.edit.patches[0]!;
        expect(snapshot.source.slice(patch.start, patch.end)).toBe(patch.expected);
        const next =
          snapshot.source.slice(0, patch.start) +
          patch.replacement +
          snapshot.source.slice(patch.end);
        snapshot = createLatexEditorSourceSnapshot(next);
        return { accepted: true, snapshot, inverseEdit: { source: next, patches: [] } };
      },
      (reason) => {
        message = reason;
      },
    );
    expect(active).not.toBeNull();
    const { editor } = active!;
    const key = (key: string) => host.dispatchEvent(new KeyboardEvent("keydown", { key }));
    const slot = editor
      .paragraph(0)
      .stops.findIndex((s) => s.offset === original.indexOf("23") + 2);
    expect(slot).toBeGreaterThan(0);
    for (let j = 0; j < slot; j++) key("ArrowRight");
    key("7");
    expect(message).toBeNull();
    expect(snapshot.source).toBe(original.replace("23", "237"));
    editor.undo();
    expect(snapshot.source).toBe(original);
    snapshot = createLatexEditorSourceSnapshot(original);
    key("9");
    expect(message).toContain("changed");
    expect(editor.source()).toBe(original);
    expect(submissions).toBe(2);
    editor.destroy();
  } finally {
    signal.abort();
    viewport.remove();
  }
});

it("renders joined content while leaving linked writes to the project editor", async () => {
  const viewport = document.createElement("div");
  const host = document.createElement("div");
  viewport.append(host);
  document.body.append(viewport);
  const joined = "Heading.\nChapter $x=2$.";
  const snapshot = createLatexEditorSourceSnapshot(joined, "Heading.\n\\input{part}");
  const controller = new AbortController();
  let message: string | null = null;
  let calls = 0;
  const session = await startInkSession(
    host,
    viewport,
    snapshot,
    controller.signal,
    () => snapshot,
    () => {
      calls++;
      return { accepted: false, reason: "unexpected write" };
    },
    (reason) => {
      message = reason;
    },
    true,
  );
  try {
    expect(session?.editor.source()).toBe(joined);
    expect(session?.editor.paragraph(1).glyphs.length).toBeGreaterThan(0);
    host.dispatchEvent(new KeyboardEvent("keydown", { key: "7" }));
    expect(message).toContain("Standard Visual");
    expect(calls).toBe(0);
    expect(session?.editor.source()).toBe(joined);
  } finally {
    controller.abort();
    session?.editor.destroy();
    viewport.remove();
  }
});
