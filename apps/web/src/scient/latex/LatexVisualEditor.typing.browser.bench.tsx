// @effect-diagnostics console:off -- Qualification output records where the time of a key goes.
import "../../index.css";
import "./scient-latex.css";
import { mSource } from "gt-react";
import { Profiler, useState } from "react";
import type { Editor } from "@tiptap/core";
import type { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

import { act, render } from "../../../test/render";
import { ScientMarkdownEditorView } from "../markdownEditor/prosemirror/view";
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

const ONE_PAGE = String.raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}
\section{Results}
The estimator converges at the rate shown in \eqref{eq:rate}, and its variance sits in the text. We repeat the measurement with \textbf{bold}, \emph{italic} and $x^2 + y^2$ inline.
\subsection{Setup}
\begin{itemize}
\item First item with $\alpha$.
\item Second item.
\end{itemize}
\begin{equation}\label{eq:rate}
E = mc^2
\end{equation}
\begin{quote}
A quoted remark.
\end{quote}
\begin{tabular}{lll}
A & B & C \\
1 & 2 & 3 \\
\end{tabular}
Closing paragraph with a footnote\footnote{A note.} and more words to wrap the line.
\end{document}
`;
const ONE_PAGE_MARKDOWN = `# Results

The estimator converges at the rate shown in the equation, and its variance sits in the text. We repeat the measurement with **bold**, *italic* and $x^2 + y^2$ inline.

## Setup

- First item with $\\alpha$.
- Second item.

$$
E = mc^2
$$

> A quoted remark.

| A | B | C |
|---|---|---|
| 1 | 2 | 3 |

Closing paragraph with a footnote[^1] and more words to wrap the line.

[^1]: A note.
`;
const TYPED = " quick brown fox jumps over the lazy dog";
const KEY = "typing-speed";

type Sample = {
  dispatch: number;
  render: number;
  firstFrame: number;
  settled: number;
  secondFrame: number;
};
type Stages = {
  keys: number;
  dispatch: number;
  render: number;
  firstFrame: number;
  settled: number;
  secondFrame: number;
  renders: number;
  longFrames: number;
  longestFrame: number;
};

const median = (values: readonly number[]) =>
  values.length ? values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]! : 0;
const round = (value: number) => Math.round(value * 10) / 10;

/** Types one key at a time at a human pace; records where each key's time goes. */
async function typeAndMeasure(view: EditorView, renders: { ms: number; count: number }) {
  const samples: Sample[] = [];
  const frames: { start: number; duration: number }[] = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      frames.push({ start: entry.startTime, duration: entry.duration });
  });
  observer.observe({ type: "long-animation-frame" });
  const dispatch = view.dispatch.bind(view);
  let dispatchMs = 0;
  view.dispatch = (transaction) => {
    const start = performance.now();
    dispatch(transaction);
    dispatchMs += performance.now() - start;
  };
  const start = performance.now();
  for (const character of TYPED) {
    dispatchMs = 0;
    const rendered = renders.ms;
    const { promise, resolve } = Promise.withResolvers<Sample>();
    const onKey = () => {
      const pressed = performance.now();
      requestAnimationFrame(() => {
        const first = performance.now();
        // Work the editor queued after its paint runs before this task.
        let settled = 0;
        setTimeout(() => {
          settled = performance.now();
        }, 0);
        requestAnimationFrame(() => {
          const second = performance.now();
          resolve({
            dispatch: dispatchMs,
            render: renders.ms - rendered,
            firstFrame: first - pressed,
            settled: (settled || second) - pressed,
            secondFrame: second - pressed,
          });
        });
      });
    };
    document.addEventListener("keydown", onKey, { capture: true, once: true });
    await userEvent.keyboard(character === " " ? " " : character);
    samples.push(await promise);
    await new Promise((settle) => setTimeout(settle, 60));
  }
  // Let deferred publication finish inside the measured window.
  await new Promise((settle) => setTimeout(settle, 1500));
  observer.disconnect();
  Reflect.deleteProperty(view, "dispatch");
  const long = frames.filter((frame) => frame.start >= start);
  return {
    keys: samples.length,
    dispatch: round(median(samples.map((sample) => sample.dispatch))),
    render: round(median(samples.map((sample) => sample.render))),
    firstFrame: round(median(samples.map((sample) => sample.firstFrame))),
    settled: round(median(samples.map((sample) => sample.settled))),
    secondFrame: round(median(samples.map((sample) => sample.secondFrame))),
    renders: renders.count,
    longFrames: long.length,
    longestFrame: round(Math.max(0, ...long.map((frame) => frame.duration))),
  } satisfies Stages;
}

/** After the given text, or, for null, at the end of the top-level paragraph in the middle. */
function findCaret(view: EditorView, text: string | null) {
  const paragraphs: { position: number; end: number }[] = [];
  let caret = -1;
  view.state.doc.descendants((node, position, parent) => {
    if (caret >= 0) return false;
    if (!node.isTextblock) return true;
    if (text !== null && node.textContent.includes(text))
      node.forEach((child, offset) => {
        if (caret < 0 && child.isText && child.text!.includes(text))
          caret = position + 1 + offset + child.text!.indexOf(text) + text.length;
      });
    else if (
      parent === view.state.doc &&
      node.type.name === "paragraph" &&
      node.textContent.length > 100
    )
      paragraphs.push({ position, end: position + node.nodeSize - 1 });
    return false;
  });
  if (text === null) caret = paragraphs[Math.floor(paragraphs.length / 2)]?.end ?? -1;
  expect(caret).toBeGreaterThan(0);
  return caret;
}

async function measureLatex(source: string, paragraphText: string | null) {
  const restoreFonts = stubLatexReadingFonts();
  const renders = { ms: 0, count: 0 };
  let published = source;
  function Harness() {
    const [value, setValue] = useState(source);
    const owner = useLatexVisualTestOwner(value);
    return (
      <Profiler
        id="visual"
        onRender={(_id, _phase, actual) => {
          renders.ms += actual;
          renders.count++;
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
    .poll(
      () => {
        editor = readMountedLatexVisualTestEditor(screen.container);
        return !!editor && editor.view.dom.dataset.latexLoading === undefined;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  const view = editor!.view;
  const caret = findCaret(view, paragraphText);
  await act(() => {
    editor!.commands.setTextSelection(caret);
    view.focus();
  });
  await new Promise((settle) => setTimeout(settle, 1500));
  renders.count = 0;
  renders.ms = 0;
  const stages = await typeAndMeasure(view, renders);
  await expect.poll(() => published).toContain(`${paragraphText ?? ""}${TYPED}`);
  clearVisualDraft(KEY);
  clearTypingDraft(KEY);
  restoreFonts();
  return stages;
}

async function measureMarkdown(source: string, paragraphText: string) {
  const host = document.createElement("div");
  host.style.cssText = "width:1000px;height:800px;overflow:auto";
  document.body.append(host);
  const controller = new ScientMarkdownEditorView({
    source,
    revision: "sha256:typing-speed",
    mode: "write",
    ariaLabel: "Typing speed document",
    messages: () => mSource,
  });
  const view = controller.mount(host);
  const caret = findCaret(view, paragraphText);
  view.focus();
  const { TextSelection } = await import("prosemirror-state");
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, caret)));
  await new Promise((settle) => setTimeout(settle, 500));
  const stages = await typeAndMeasure(view, { ms: 0, count: 0 });
  controller.destroy();
  host.remove();
  return stages;
}

// From apps/web: vp test bench --run --project browser --maxWorkers=1 --reporter=verbose
// --silent=false <this file>. Prints median ms per stage of a key (transaction, React render,
// first frame, main thread settled, second frame) for Markdown and Visual on 1 and 30 pages.
describe("LaTeX Visual typing speed", () => {
  it("types without rendering the editor, on one page as on a long document", async () => {
    const markdown = await measureMarkdown(ONE_PAGE_MARKDOWN, "sits in the text.");
    const onePage = await measureLatex(ONE_PAGE, "sits in the text.");
    const longDocument = await measureLatex(latexBenchmarkDocument({ pages: 30 }), null);
    console.info(
      "SCIENT_LATEX_TYPING_STAGES",
      JSON.stringify({ markdown, onePage, longDocument }, null, 1),
    );
    // Publication renders the editor about once a second; a key never should.
    // Before the page plan's revision left React, each key rendered it twice.
    for (const stages of [onePage, longDocument]) {
      expect(stages.render).toBe(0);
      expect(stages.renders).toBeLessThan(stages.keys / 2);
    }
    // Generous: shared machines and CI are noisy; a whole-editor render per key is far above.
    expect(onePage.settled).toBeLessThan(Math.max(4 * markdown.settled, 60));
  }, 120_000);
});
