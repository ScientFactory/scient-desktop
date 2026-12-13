import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import type { Editor } from "@tiptap/core";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

import { act, render } from "../../../test/render";
import { LatexVisualEditor } from "./LatexVisualEditor";
import {
  readMountedLatexVisualTestEditor,
  stubLatexReadingFonts,
  useLatexVisualTestOwner,
} from "./latexVisualTestOwner";
import { latexBenchmarkDocument } from "./visualBenchmark/latexBenchmarkDocument";
import { clearVisualDraft } from "./visualDrafts";
import { clearTypingDraft } from "./visualTyping";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

const KEY = "opening-typing";

/** Mounts Visual on a long document and returns once its first blocks show, still loading. */
async function mountLoading() {
  const source = latexBenchmarkDocument({ pages: 120 });
  const shown = { source };
  function Harness() {
    const [value, setValue] = useState(source);
    const owner = useLatexVisualTestOwner(value);
    return (
      <LatexVisualEditor
        draftKey={KEY}
        fileRevision="r1"
        source={value}
        sourceSnapshot={owner.snapshot}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(request) => {
          const outcome = owner.edit(request);
          if (outcome.accepted) {
            shown.source = outcome.snapshot.source;
            setValue(outcome.snapshot.source);
          }
          return outcome;
        }}
      />
    );
  }
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:1000px;height:800px";
  document.body.append(container);
  const screen = await render(<Harness />, { container, router: false });
  let editor: Editor | null = null;
  await expect
    .poll(() => {
      editor = readMountedLatexVisualTestEditor(screen.container);
      return editor?.view.dom.querySelector(":scope > p") ?? null;
    })
    .not.toBeNull();
  expect(editor!.view.dom.hasAttribute("data-latex-loading")).toBe(true);
  return {
    editor: editor!,
    shown,
    container: screen.container,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      clearVisualDraft(KEY);
      clearTypingDraft(KEY);
    },
  };
}

// A long document shows its first pages at once and loads the rest a slice per
// frame. Before, keys typed meanwhile were dropped, and a nested field entered
// meanwhile lost focus, so the chat's type-to-focus could take the next keys.
describe("typing while a long document loads", () => {
  it("keeps keys typed into the shown pages", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountLoading();
    const view = mounted.editor.view;
    const paragraph = view.dom.querySelector<HTMLElement>(":scope > p")!;
    const words = paragraph.textContent!.trim().split(/\s+/).slice(0, 3).join(" ");
    await userEvent.click(paragraph, { position: { x: 2, y: 4 } });
    await userEvent.keyboard("Typed early ");

    await expect.poll(() => mounted.shown.source).toContain(`Typed early ${words}`);
    expect(view.dom.hasAttribute("data-latex-loading")).toBe(false);
    expect(mounted.editor.state.doc.childCount).toBeGreaterThan(1000);
  });

  it("keeps focus and keys in a nested field entered meanwhile", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountLoading();
    const title = mounted.container.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Document title']",
    )!;
    // As Tab does; a click waits for the layout to settle, which loading moves.
    await act(() => title.focus());
    expect(document.activeElement).toBe(title);
    await userEvent.keyboard(" revised");
    await userEvent.click(mounted.editor.view.dom.querySelector<HTMLElement>(":scope > p")!);
    await expect.poll(() => mounted.shown.source).toMatch(/\\title\{[^}]* revised/);
  });
});
