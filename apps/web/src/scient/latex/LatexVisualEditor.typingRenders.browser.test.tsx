import "../../index.css";
import "./scient-latex.css";
import { Profiler, useState } from "react";
import type { Editor } from "@tiptap/core";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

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
const SOURCE = String.raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}
\section{Results}
The estimator converges at the rate in \eqref{eq:rate}; its variance sits in the text.
\begin{equation}\label{eq:rate}
E = mc^2
\end{equation}
Closing paragraph with $x^2$ inline.
\end{document}
`;

// A key changes one paragraph; ProseMirror draws it. React work per key (a
// toolbar or a whole-editor render) is what made Visual lag behind Markdown.
describe("typing in LaTeX Visual", () => {
  it("renders nothing for a key; only publication renders", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    using _drafts = {
      [Symbol.dispose]: () => {
        clearVisualDraft(KEY);
        clearTypingDraft(KEY);
      },
    };
    const renders = { count: 0 };
    let published = SOURCE;
    function Harness() {
      const [value, setValue] = useState(SOURCE);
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
                published = outcome.snapshot.source;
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
    await using screen = await render(<Harness />, { container, router: false });
    let editor: Editor | null = null;
    await expect
      .poll(() => {
        editor = readMountedLatexVisualTestEditor(screen.container);
        return !!editor && editor.view.dom.dataset.latexLoading === undefined;
      })
      .toBe(true);
    const anchor = "sits in the text.";
    let caret = -1;
    editor!.state.doc.descendants((node, position) => {
      if (caret < 0 && node.isText && node.text!.includes(anchor))
        caret = position + node.text!.indexOf(anchor) + anchor.length;
      return caret < 0;
    });
    await act(() => {
      editor!.commands.setTextSelection(caret);
      editor!.view.focus();
    });
    renders.count = 0;

    // Where typing moves the layout, the page planner publishes a new plan
    // after each key. Publish one per key here, whatever this page's layout.
    const publishPlan = () => {
      const view = editor!.view;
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
    await expect.poll(() => published).toContain(`${anchor}${TYPED}`);

    // Before: the plan's revision was editor state, so each key rendered the
    // whole editor (here at least once per key).
    expect(renders.count).toBeLessThan(TYPED.length / 2);
  });
});
