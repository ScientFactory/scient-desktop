import "../../../index.css";
import "../scient-markdown-editor.css";

import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";

import { scientMarkdownListGutterPlugin } from "./listGutters";
import { scientMarkdownParser } from "./schema";

/** An editor with only the gutter plugin, in `fontFamily`. */
function mountEditor(stack: DisposableStack, markdown: string, fontFamily: string) {
  const host = document.createElement("div");
  host.style.cssText = `width:600px;font-family:${fontFamily};`;
  document.body.append(host);
  stack.defer(() => host.remove());
  const view = new EditorView(host, {
    state: EditorState.create({
      doc: scientMarkdownParser.parse(markdown),
      plugins: [scientMarkdownListGutterPlugin()],
    }),
  });
  stack.defer(() => view.destroy());
  return { host, view };
}

function gutterOf(view: EditorView): string {
  return view.dom.querySelector<HTMLElement>("ol")?.style.getPropertyValue("--list-gutter") ?? "";
}

/** Lets a style change reach the plugin's observer and the measurement it schedules. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
}

function typeInLastParagraph(view: EditorView, text: string) {
  for (const character of text) {
    const end = view.state.doc.content.size - 1;
    view.dispatch(view.state.tr.insertText(character, end));
  }
}

describe("ordered list gutters in the editor's font", () => {
  it("reads the font again only when something that can change it does", async () => {
    using stack = new DisposableStack();
    const { host, view } = mountEditor(stack, "1. one\n2. two\n\ntext\n", "monospace");
    await expect.poll(() => gutterOf(view)).toBe("3ch");
    const styleReads = vi.spyOn(window, "getComputedStyle");
    stack.defer(() => styleReads.mockRestore());

    typeInLastParagraph(view, "typing never reads the page's style");
    await settle();
    expect(styleReads).not.toHaveBeenCalled();

    // A serif font's ". " is narrower than two zeros: the gutter follows it.
    host.style.fontFamily = "serif";
    const serif = mountEditor(stack, "1. one\n", "serif").view;
    await expect.poll(() => gutterOf(serif)).not.toBe("");
    await expect.poll(() => gutterOf(view)).toBe(gutterOf(serif));
    expect(gutterOf(view)).not.toBe("3ch");
    expect(styleReads).toHaveBeenCalled();
  });

  it("reads nothing while there is no ordered list, and measures for the first one", async () => {
    using stack = new DisposableStack();
    const { host, view } = mountEditor(stack, "text\n", "monospace");
    // The first measurement, with no list yet: wait until it has run.
    await settle();
    const styleReads = vi.spyOn(window, "getComputedStyle");
    stack.defer(() => styleReads.mockRestore());

    typeInLastParagraph(view, "more");
    host.style.fontFamily = "serif";
    await settle();
    expect(styleReads).not.toHaveBeenCalled();

    const list = scientMarkdownParser.parse("1. one\n2. two\n");
    view.dispatch(view.state.tr.insert(0, list.content));
    const serif = mountEditor(stack, "1. one\n", "serif").view;
    await expect.poll(() => gutterOf(serif)).not.toBe("");
    await expect.poll(() => gutterOf(view)).toBe(gutterOf(serif));
    expect(styleReads).toHaveBeenCalled();
  });
});
