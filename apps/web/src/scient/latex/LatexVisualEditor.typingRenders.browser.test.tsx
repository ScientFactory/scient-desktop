import "../../index.css";
import "./scient-latex.css";
import { Profiler, useState } from "react";
import type { Editor } from "@tiptap/core";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { act, render } from "../../../test/render";
import { LatexVisualEditor } from "./LatexVisualEditor";
import { latexPagedKey } from "./latexPagedGeometry";
import {
  readMountedLatexVisualTestEditor,
  stubLatexReadingFonts,
  useLatexVisualTestOwner,
} from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import { clearTypingDraft } from "./visualTyping";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

const KEY = "typing-renders";
const TYPED = " quick brown fox jumps over the lazy dog";
const document_ = (body: string) => String.raw`\documentclass{article}
\usepackage{amsmath}
\newtheorem{theorem}{Theorem}
\begin{document}
${body}
\end{document}
`;

/** Mounts Visual on `source` with the caret after `anchor`; counts React commits under it. */
async function mountAt(source: string, anchor: string) {
  const renders = { count: 0 };
  const shown = { source };
  function Harness() {
    const [value, setValue] = useState(source);
    const owner = useLatexVisualTestOwner(value);
    return (
      <Profiler
        id="visual"
        onRender={() => {
          renders.count += 1;
        }}
      >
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
      </Profiler>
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
      return !!editor && editor.view.dom.dataset.latexLoading === undefined;
    })
    .toBe(true);
  let caret = -1;
  editor!.state.doc.descendants((node, position) => {
    if (caret < 0 && node.isText && node.text!.includes(anchor))
      caret = position + node.text!.indexOf(anchor) + anchor.length;
    return caret < 0;
  });
  expect(caret).toBeGreaterThan(0);
  await act(() => {
    editor!.commands.setTextSelection(caret);
    editor!.view.focus();
  });
  renders.count = 0;
  return {
    editor: editor!,
    renders,
    shown,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      clearVisualDraft(KEY);
      clearTypingDraft(KEY);
    },
  };
}

// A key changes one paragraph and ProseMirror draws it. React work per key (a
// toolbar or a whole-editor render) is what made Visual lag behind Markdown.
describe("typing in LaTeX Visual", () => {
  it("renders nothing for a key or its page plan; only publication renders", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const anchor = "sits in the text.";
    await using mounted = await mountAt(
      document_(String.raw`\section{Results}
The estimator converges at the rate in \eqref{eq:rate}; its variance sits in the text.
\begin{equation}\label{eq:rate}
E = mc^2
\end{equation}
Closing paragraph with $x^2$ inline.`),
      anchor,
    );
    // Where typing moves the layout, the page planner publishes a new plan
    // after each key. Publish one per key here, whatever this page's layout.
    const publishPlan = () => {
      const view = mounted.editor.view;
      const plan = latexPagedKey.getState(view.state)!;
      view.dispatch(
        view.state.tr
          .setMeta(latexPagedKey, { ...plan, revision: plan.revision + 1 })
          .setMeta("addToHistory", false),
      );
    };
    for (const character of TYPED) {
      await userEvent.keyboard(character);
      await act(publishPlan);
    }
    await expect.poll(() => mounted.shown.source).toContain(`${anchor}${TYPED}`);

    // Before: the plan's revision was editor state, so each key rendered the
    // whole editor (here at least once per key).
    expect(mounted.renders.count).toBeLessThan(TYPED.length / 2);
  });

  it("does not render a theorem's heading and toolbar for typing in its body", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const anchor = "holds for every n.";
    await using mounted = await mountAt(
      document_(String.raw`\begin{theorem}[Bound]\label{thm:bound}
The bound holds for every n.
\end{theorem}`),
      anchor,
    );
    for (const character of TYPED) await userEvent.keyboard(character);
    await expect.poll(() => mounted.shown.source).toContain(`${anchor}${TYPED}`);
    // Before: each key re-rendered the statement view, its toolbar and every
    // node view portal of the document.
    expect(mounted.renders.count).toBeLessThan(TYPED.length / 2);
    // The statement still shows its label.
    await expect.element(page.getByRole("button", { name: "Edit label" })).toBeInTheDocument();
    expect(mounted.shown.source).toContain("\\label{thm:bound}\nThe bound holds for every n.");
  });
});
