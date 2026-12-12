import { render as _fixtureRender, type Screen } from "../../../test/render";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { useState, type ReactNode } from "react";

import type { Editor } from "@tiptap/core";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";
vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
import { LatexVisualEditor } from "./LatexVisualEditor";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

let source = "";
const draftKey = "hebrew-babel-review";
async function _cleanupFixture0(_fixture: _Fixture) {
  await _fixture.root0?.unmount();
  _fixture.host?.remove();
  clearVisualDraft(draftKey);
}
async function mount(_fixture: _Fixture, input: string) {
  await page.viewport(1300, 900);
  source = input;
  clearVisualDraft(draftKey);
  _fixture.host = document.createElement("div");
  _fixture.host.style.cssText = "width:1100px;height:850px";
  document.body.append(_fixture.host);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.host, router: false }),
  );
  function Harness() {
    const [text, setText] = useState(input);
    const owner = useLatexVisualTestOwner(text);
    return (
      <LatexVisualEditor
        sourceSnapshot={owner.snapshot}
        source={text}
        draftKey={draftKey}
        fileRevision="r1"
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(request) => {
          const result = owner.edit(request);
          if (result.accepted) {
            source = result.snapshot.source;
            setText(source);
          }
          return result;
        }}
      />
    );
  }
  await _fixture.root0.rerender(<Harness />);
  await expect
    .poll(
      () =>
        _fixture.host.querySelector<HTMLElement & { editor: Editor }>(
          ".scient-latex-visual-document",
        )?.editor,
    )
    .toBeTruthy();
  const editor = _fixture.host.querySelector<HTMLElement & { editor: Editor }>(
    ".scient-latex-visual-document",
  )!.editor;
  await expect
    .poll(() => editor.view.dom.hasAttribute("data-latex-loading"), { timeout: 15000 })
    .toBe(false);
  return editor;
}
const preamble = String.raw`\documentclass{article}
\usepackage{amsmath,fontspec}
\usepackage[english,bidi=basic,layout=lists.tabular]{babel}
\babelprovide[main]{hebrew}
\babelprovide{english}
\babelfont{rm}{Latin Modern Roman}
\babelfont[hebrew]{rm}{Arial}
\begin{document}`;

it("copies and pastes mixed prose in logical order, undoes it and reopens preserved source", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const original =
    preamble +
    String.raw`שלום \textenglish{English 123} עולם.

סוף.` +
    "\n\\end{document}";
  const editor = await mount(_fixture, original);
  const first = editor.state.doc.firstChild!;
  editor.commands.setTextSelection({ from: 1, to: first.nodeSize - 1 });
  const transfer = new DataTransfer();
  editor.view.dom.dispatchEvent(
    new ClipboardEvent("copy", { clipboardData: transfer, bubbles: true, cancelable: true }),
  );
  expect(transfer.getData("text/plain")).toContain("שלום");
  expect(transfer.getData("text/plain").indexOf("English 123")).toBeGreaterThan(
    transfer.getData("text/plain").indexOf("שלום"),
  );
  editor.commands.focus();
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  editor.view.dom.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
  );
  await expect.poll(() => source).not.toBe(original);
  expect(source.match(/\\textenglish\{English 123\}/gu)?.length).toBe(2);
  editor.commands.undo();
  await expect.poll(() => source).toBe(original);
  await _fixture.root0.unmount();
  _fixture.host.remove();
  const reopened = await mount(_fixture, source);
  expect(reopened.state.doc.textContent).toContain("שלום English 123 עולם.");
  expect(_fixture.host.querySelector('[data-latex-direction-mark="latexEnglish"]')).toBeTruthy();
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    host: undefined! as HTMLDivElement,
    stack,
    cleanup,
    root0: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
