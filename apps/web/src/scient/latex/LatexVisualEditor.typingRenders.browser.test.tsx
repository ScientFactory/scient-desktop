import "../../index.css";
import "./scient-latex.css";
import { Profiler, useState } from "react";
import type { Editor } from "@tiptap/core";
import { closeHistory, undoDepth } from "@tiptap/pm/history";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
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
import { waitForLatexVisualTestReadiness } from "./latexVisualTestReadiness";
import { clearVisualDraft } from "./visualDrafts";
import { clearTypingDraft } from "./visualTyping";
import {
  indexedDbDocumentInputs,
  visualInputKey,
} from "../markdownEditor/persistence/documentInputCheckpoint";
import { prepareVisualTypingRecovery } from "./visualTypingJournal";
import { readStoredRecovery } from "./visualRecovery";
import { isMacKeyboard } from "../keyboard/keys";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

// Refuse a particular intermediate document, even when the final one could be written.
vi.mock("./latexVisualDocument", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./latexVisualDocument")>();
  return {
    ...actual,
    applyLatexVisualDocumentChange: (
      ...args: Parameters<typeof actual.applyLatexVisualDocumentChange>
    ) =>
      args[2].content?.[0]?.content?.[0]?.text === "AlphaxQ."
        ? null
        : actual.applyLatexVisualDocumentChange(...args),
  };
});

// Publication renders the editor with the new source. How often it runs while
// keys arrive depends on the machine's speed, so it waits until typing ends.
const publication = vi.hoisted(() => ({ held: false, waiting: new Set<() => void>() }));
vi.mock("./editorBackgroundTask", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./editorBackgroundTask")>();
  return {
    createEditorBackgroundTask: (quietMs?: number, maximumWaitMs?: number) => {
      const task = actual.createEditorBackgroundTask(quietMs, maximumWaitMs);
      let held: (() => void) | undefined;
      const release = () => {
        const callback = held;
        held = undefined;
        if (callback) task.schedule(callback);
      };
      return {
        schedule: (callback: () => void) => {
          if (!publication.held) return task.schedule(callback);
          held = callback;
          publication.waiting.add(release);
        },
        cancel: () => {
          held = undefined;
          task.cancel();
        },
      };
    },
  };
});

function releasePublication() {
  publication.held = false;
  for (const release of publication.waiting) release();
  publication.waiting.clear();
}

/** Types `keys` with publication held; returns the React commits the keys caused. */
async function typeCounting(renders: { count: number }, keys: string, afterKey = () => {}) {
  renders.count = 0;
  publication.held = true;
  try {
    for (const key of keys) {
      await userEvent.keyboard(key);
      await act(afterKey);
    }
    return renders.count;
  } finally {
    releasePublication();
  }
}

const KEY = "typing-renders";
const TYPED = " quick brown fox jumps over the lazy dog";
const document_ = (body: string) => String.raw`\documentclass{article}
\usepackage{amsmath}
\newtheorem{theorem}{Theorem}
\begin{document}
${body}
\end{document}
`;
const colored = (body: string) => String.raw`\documentclass{article}
\usepackage{xcolor}
\begin{document}
${body}
\end{document}
`;

/** Mounts Visual on `source` with the caret after `anchor`; counts React commits and edits. */
async function mountAt(source: string, anchor: string) {
  const renders = { count: 0 };
  const shown = { source, edits: 0 };
  let finish: ((reason?: "save") => boolean) | null = null;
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
          registerFinishEditing={(handler) => {
            finish = handler;
          }}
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
              shown.edits += 1;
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
    container,
    editor: editor!,
    save: () => finish!("save"),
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
  it("keeps prose focused across Save and the following build preparation", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountAt(document_("Before."), "Before");
    const { view } = mounted.editor;
    await userEvent.keyboard("x");
    const caret = view.state.selection.head;
    await act(() => {
      expect(mounted.save()).toBe(true);
      expect(mounted.save()).toBe(true);
    });
    expect(mounted.shown.source).toBe(document_("Beforex."));
    expect(view.hasFocus()).toBe(true);
    expect(view.state.selection.head).toBe(caret);
    await userEvent.keyboard("{Enter}");
    expect(view.state.doc.childCount).toBe(2);
    await userEvent.keyboard("{Backspace}");
    expect(view.state.doc.childCount).toBe(1);
    expect(view.state.selection.head).toBe(caret);
  });

  it("saves a wrapper emptied by deletion without its empty command, and stays clean", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountAt(colored(String.raw`A \textcolor{red}{ab} z.`), "ab");
    const { view } = mounted.editor;
    expect(undoDepth(view.state)).toBe(0);
    await userEvent.keyboard("{Backspace}{Backspace}");
    // The two keys are one undo step only when they come within half a second of each other.
    const deletionSteps = undoDepth(view.state);
    // The caret stands after the empty piece; it keeps its place in the text.
    const caret = view.state.selection.head - 1;
    await act(() => {
      expect(mounted.save()).toBe(true);
    });
    const saved = mounted.shown.source;
    expect(saved).toBe(colored("A  z."));
    expect(view.hasFocus()).toBe(true);
    expect(view.state.selection.head).toBe(caret);
    // Moving the caret afterwards changes nothing that was saved.
    const edits = mounted.shown.edits;
    await userEvent.keyboard("{ArrowRight}");
    await act(() => {
      expect(mounted.save()).toBe(true);
    });
    expect(mounted.shown.source).toBe(saved);
    expect(mounted.shown.edits).toBe(edits);
    // Saving adds no undo step, and undo takes the deletion back with its wrapper.
    expect(undoDepth(view.state)).toBe(deletionSteps);
    await act(() => {
      for (let step = 0; step < deletionSteps; step++)
        expect(mounted.editor.commands.undo()).toBe(true);
      expect(mounted.save()).toBe(true);
    });
    expect(mounted.shown.source).toBe(colored(String.raw`A \textcolor{red}{ab} z.`));
  });

  it("keeps typing and Undo at the new caret when a click leaves coloured text", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountAt(colored(String.raw`A \textcolor{red}{ab} z.`), "ab");
    const { editor } = mounted;
    const { view } = editor;
    const end = view.state.selection.head;
    editor.commands.setTextSelection(view.state.doc.content.size - 1);
    editor.commands.splitBlock();
    const original = view.state.doc;
    for (const empty of [false, true]) {
      editor.commands.setTextSelection({ from: end - 2, to: end });
      view.dispatch(closeHistory(view.state.tr));
      // Move only the native caret just before insertion, ahead of selectionchange.
      const target = empty ? view.dom.lastElementChild! : view.dom.firstElementChild!.lastChild!;
      const offset = empty ? 0 : 2;
      const caret = view.posAtDOM(target, offset);
      view.dom.addEventListener(
        "keydown",
        () => document.getSelection()!.collapse(target, offset),
        { capture: true, once: true },
      );
      await userEvent.keyboard("Z");
      expect(view.state.doc.textContent).toBe(empty ? "A ab z.Z" : "A ab zZ.");
      expect(editor.commands.undo()).toBe(true);
      expect(view.state.doc.toString()).toBe(original.toString());
      expect(view.state.selection.head).toBe(caret);
    }
    await userEvent.keyboard("Q");
    expect(view.state.doc.firstChild?.toString()).toBe(original.firstChild?.toString());
    expect(view.state.doc.lastChild?.textContent).toBe("Q");
  });

  it("keeps typing in a wrapper emptied by deletion until Save", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountAt(colored(String.raw`A \textcolor{red}{ab} z.`), "ab");
    await userEvent.keyboard("{Backspace}{Backspace}c");
    await act(() => {
      expect(mounted.save()).toBe(true);
    });
    expect(mounted.shown.source).toBe(colored(String.raw`A \textcolor{red}{c} z.`));
  });

  it("keeps the paper still while a warning appears, changes and closes at the end", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const paragraphs = Array.from(
      { length: 40 },
      (_, index) => `Paragraph ${index} keeps going with ordinary words, end${index}.`,
    );
    await using mounted = await mountAt(document_(paragraphs.join("\n\n")), "end39");
    await waitForLatexVisualTestReadiness(mounted.container, context, "before the warning");
    const { view } = mounted.editor;
    const host = view.dom.closest(".scient-latex-visual-workspace")!;
    const scroll = host.querySelector<HTMLElement>(".scient-latex-visual-scroll")!;
    const end = () => scroll.scrollHeight - scroll.clientHeight;
    const last = end();
    await act(() => {
      window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: KEY }));
    });
    // The warning's one row comes out of the space under the paper, so the end stays put.
    await expect.poll(end).toBe(last);
    scroll.scrollTop = scroll.scrollHeight;
    const paper = () => [scroll.scrollTop, view.dom.getBoundingClientRect().top];
    const origin = paper();
    expect(scroll.scrollTop).toBeGreaterThan(0);
    const warning = host.querySelector(".scient-latex-visual-notice")!;
    expect(warning.textContent).toContain("Recovery copy unavailable");
    // A shorter message takes the same row.
    const files = new DataTransfer();
    files.items.add(new File(["x"], "notes.txt", { type: "text/plain" }));
    const page = view.dom.closest("[data-document-class]")!;
    await act(() => {
      page.dispatchEvent(
        new DragEvent("drop", { dataTransfer: files, bubbles: true, cancelable: true }),
      );
    });
    expect(warning.textContent).toContain("Drop a PNG or JPEG image");
    expect(paper()).toEqual(origin);
    const dismiss = [...warning.querySelectorAll("button")].find(
      (button) => button.textContent === "Dismiss",
    )!;
    await act(() => dismiss.click());
    expect(host.querySelector(".scient-latex-visual-notice")).toBeNull();
    expect(paper()).toEqual(origin);
  });

  it.each(["pause", "Save", "close"])(
    "publishes queued typing in undo order on %s",
    async (finish) => {
      using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
      const original = document_("Alpha.");
      const saved = { source: document_("Alphaxyz."), edits: 3 };
      const mounted = await mountAt(original, "Alpha");
      const {
        editor: { view },
        shown,
      } = mounted;
      publication.held = true;
      try {
        await using _editor = mounted;
        await userEvent.keyboard("x");
        // Simulate queued keys arriving more than one undo interval apart without sleeping.
        for (const key of ["y", "z"]) {
          await act(() => view.dispatch(closeHistory(view.state.tr)));
          await userEvent.keyboard(key);
        }
        expect(shown).toEqual({ source: original, edits: 0 });
        if (finish !== "close") {
          if (finish === "Save") await act(() => expect(mounted.save()).toBe(true));
          releasePublication();
          if (finish === "pause") await expect.poll(() => shown).toEqual(saved);
          else expect(shown).toEqual(saved);
          for (const suffix of ["xy", "x", ""]) {
            await userEvent.keyboard(isMacKeyboard() ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}");
            await expect.poll(() => shown.source).toBe(document_(`Alpha${suffix}.`));
          }
        }
      } finally {
        releasePublication();
      }
      if (finish === "close") expect(shown).toEqual(saved);
    },
  );

  it.each(["available", "full", "discard"])(
    "keeps later keys after a refused undo step with storage %s",
    async (storage) => {
      using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
      const read = () => indexedDbDocumentInputs.read(visualInputKey(KEY));
      const parked = `scient:latex-visual-draft:recovered:${KEY}`;
      const write = Storage.prototype.setItem;
      using _storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
        this: Storage,
        key,
        value,
      ) {
        if (storage !== "available" && key === parked)
          throw new DOMException("Full", "QuotaExceededError");
        write.call(this, key, value);
      });
      try {
        {
          await using mounted = await mountAt(document_("Alpha."), "Alpha");
          const { view } = mounted.editor;
          publication.held = true;
          for (const key of ["x", "Q", "zz"]) {
            await act(() => view.dispatch(closeHistory(view.state.tr)));
            await userEvent.keyboard(key);
          }
          await act(() => expect(mounted.save()).toBe(false));
          expect(mounted.shown).toEqual({ source: document_("Alphax."), edits: 1 });
          const button = document.querySelector<HTMLButtonElement>(
            '.scient-latex-visual-recovery [data-closed-label="View"]',
          );
          expect(button).not.toBeNull();
          await act(() => button!.click());
          expect(document.querySelector('[aria-label="Recovered writing"]')?.textContent).toBe(
            "AlphaxQzz.",
          );
          if (storage === "available") expect(localStorage.getItem(parked)).toContain("AlphaxQzz.");
          else {
            expect(mounted.editor.isEditable).toBe(false);
            await expect.poll(async () => (await read())?.snapshot).toContain("AlphaxQzz.");
            if (storage === "discard") {
              const discard = [
                ...document.querySelectorAll<HTMLButtonElement>(
                  ".scient-latex-visual-recovery button",
                ),
              ].find((b) => b.textContent === "Discard");
              await act(() => discard!.click());
              await expect.poll(read).toBeUndefined();
            }
          }
        }
        if (storage === "full") {
          // Opening again while storage is full still offers the refused writing for copying.
          const offer = await prepareVisualTypingRecovery(KEY);
          expect(offer?.recovery.text).toBe("AlphaxQzz.");
          _storage.mockRestore();
          expect(await prepareVisualTypingRecovery(KEY)).toBeUndefined();
          expect(readStoredRecovery(KEY)).toMatchObject({ text: "AlphaxQzz.", source: null });
          expect(await read()).toBeUndefined();
        }
      } finally {
        releasePublication();
        localStorage.removeItem(parked);
      }
    },
  );

  it("renders nothing for a key or its page plan", async () => {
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
    const renders = await typeCounting(mounted.renders, TYPED, publishPlan);
    await expect.poll(() => mounted.shown.source).toContain(`${anchor}${TYPED}`);

    // Before: the plan's revision was editor state, so each key rendered the
    // whole editor (here at least once per key). Starting to type renders a few times.
    expect(renders).toBeLessThan(10);
  });

  it.each([
    {
      place: "a theorem body",
      body: String.raw`\begin{theorem}[Bound]\label{thm:bound}
The bound holds for every n.
\end{theorem}`,
      anchor: "holds for every n.",
    },
    {
      place: "a numbered list item",
      body: String.raw`\begin{enumerate}
\item The first step holds for every n.
\end{enumerate}`,
      anchor: "holds for every n.",
    },
  ])("does not render the view or toolbar around $place for typing in it", async (place) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountAt(document_(place.body), place.anchor);
    // The page planner styles each top-level block; ProseMirror then hands
    // the edited block's view a new decoration array on every key.
    await act(() => {
      const view = mounted.editor.view;
      const blocks: Decoration[] = [];
      view.state.doc.forEach((node, offset) =>
        blocks.push(Decoration.node(offset, offset + node.nodeSize, { "data-paged-test": "" })),
      );
      const plan = latexPagedKey.getState(view.state)!;
      view.dispatch(
        view.state.tr
          .setMeta(latexPagedKey, {
            ...plan,
            decorations: DecorationSet.create(view.state.doc, blocks),
            revision: plan.revision + 1,
          })
          .setMeta("addToHistory", false),
      );
    });
    const renders = await typeCounting(mounted.renders, TYPED);
    await expect.poll(() => mounted.shown.source).toContain(`${place.anchor}${TYPED}`);
    // Before: each key re-rendered the statement view or list controls, and
    // a node view's render also re-rendered every node view portal.
    expect(renders).toBeLessThan(10);
  });
});
