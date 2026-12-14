import { render as _fixtureRender } from "../../../test/render";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const draftKey = "browser-paragraphs";
let latest = "";
/** Replaces the file as another writer would. */
let outside: (source: string) => void = () => {};

async function mount(stack: AsyncDisposableStack, initial: string, width = 1200) {
  latest = initial;
  clearVisualDraft(draftKey);
  function Harness() {
    const [source, setSource] = useState(initial);
    const owner = useLatexVisualTestOwner(source);
    outside = (next) => {
      latest = next;
      setSource(next);
    };
    return (
      <LatexVisualEditor
        sourceSnapshot={owner.snapshot}
        draftKey={draftKey}
        fileRevision="r1"
        source={source}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(request) => {
          const result = owner.edit(request);
          if (result.accepted) {
            latest = result.snapshot.source;
            setSource(result.snapshot.source);
          }
          return result;
        }}
      />
    );
  }
  await page.viewport(1400, 900);
  const container = document.createElement("div");
  Object.assign(container.style, { width: `${width}px`, height: "900px" });
  document.body.append(container);
  stack.defer(() => {
    container.remove();
    clearVisualDraft(draftKey);
  });
  stack.use(await _fixtureRender(<Harness />, { container, router: false }));
  await expect
    .poll(
      () =>
        (
          container.querySelector(".scient-latex-visual-document") as
            | (HTMLElement & { editor?: Editor })
            | null
        )?.editor,
    )
    .toBeTruthy();
  const editor = (
    container.querySelector(".scient-latex-visual-document") as HTMLElement & { editor: Editor }
  ).editor;
  await expect
    .poll(() => editor.view.dom.hasAttribute("data-latex-loading"), { timeout: 15000 })
    .toBe(false);
  return { editor, container };
}

/** Puts the caret after the first occurrence of `before` in the document text. */
function caretAfter(editor: Editor, before: string) {
  let target = -1;
  editor.state.doc.descendants((node, position) => {
    if (target >= 0 || !node.isText) return target < 0;
    const at = node.text!.indexOf(before);
    if (at >= 0) target = position + at + before.length;
    return false;
  });
  expect(target, before).toBeGreaterThan(0);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, target)),
  );
  editor.view.focus();
}

/** Types `mark` at the document start and waits for that write: an earlier write would land first. */
async function settle(editor: Editor, mark: string) {
  const before = latest;
  editor.view.dispatch(editor.state.tr.insertText(mark, 1));
  await vi.waitFor(() => expect(latest).not.toBe(before));
  return latest;
}

const doc = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

describe("leaving a list keeps the closing line and the next block as written", () => {
  it.each([
    ["enumerate", "\n\n  After."],
    ["itemize", "\n\n  After."],
    ["enumerate", ""],
  ])("%s, followed by %j", async (kind, following) => {
    await using stack = new AsyncDisposableStack();
    const list = `\\begin{${kind}}\n\\item One\n\\end{${kind}} % end list`;
    const { editor } = await mount(stack, doc(`${list}${following}`));
    caretAfter(editor, "One");
    await userEvent.keyboard("{Enter}{Enter}X");
    await vi.waitFor(() => expect(latest).toBe(doc(`${list}\n\nX${following}`)));
  });
});

const AROUND = [
  ["an indented next paragraph", "First.\n\n  Second.", "First.\n\nMid\n\n  Second."],
  ["four line ends", "First.\n\n\n\nSecond.", "First.\n\nMid\n\n\n\nSecond."],
  ["a heading on the next line", "First.\n\\section{Next}", "First.\n\nMid\n\\section{Next}"],
  ["the end of the document", "First.", "First.\n\nMid"],
] as const;

describe("a new empty paragraph is written only once it has content", () => {
  it.each(AROUND)(
    "Enter then Backspace after %s leaves the file as it was",
    async (_case, body) => {
      await using stack = new AsyncDisposableStack();
      const original = doc(body);
      const { editor } = await mount(stack, original);
      const blocks = editor.state.doc.childCount;
      caretAfter(editor, "First.");
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() => expect(editor.state.doc.childCount).toBe(blocks + 1));
      expect(await settle(editor, "z")).toBe(original.replace("First.", "zFirst."));
      await userEvent.keyboard("{Backspace}");
      await vi.waitFor(() => expect(editor.state.doc.childCount).toBe(blocks));
      expect(await settle(editor, "y")).toBe(original.replace("First.", "yzFirst."));
    },
  );

  it.each(AROUND)(
    "typing in it after %s inserts only the separator and the text",
    async (_case, body, typed) => {
      await using stack = new AsyncDisposableStack();
      const original = doc(body);
      const { editor } = await mount(stack, original);
      const blocks = editor.state.doc.childCount;
      caretAfter(editor, "First.");
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() => expect(editor.state.doc.childCount).toBe(blocks + 1));
      await userEvent.keyboard("Mid");
      await vi.waitFor(() => expect(latest).toBe(doc(typed)));
      // A pause over half a second between keys starts a new undo step, as in ProseMirror.
      for (let step = 0; step < 3 && latest.includes("M"); step++) {
        const before = latest;
        await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
        await vi.waitFor(() => expect(latest).not.toBe(before));
      }
      expect(latest).toBe(original);
    },
  );

  it.each(AROUND)(
    "a save between the letters typed after %s keeps them one undo step",
    async (_case, body, typed) => {
      await using stack = new AsyncDisposableStack();
      const original = doc(body);
      const { editor } = await mount(stack, original);
      caretAfter(editor, "First.");
      await userEvent.keyboard("{Enter}");
      // Each letter comes 10 ms after the last however long its save takes: one undo step.
      const start = editor.state.tr.time;
      for (const [index, key] of ["M", "i", "d"].entries()) {
        editor.view.dispatch(editor.state.tr.insertText(key).setTime(start + index * 10));
        await vi.waitFor(() => expect(latest).toContain("Mid".slice(0, index + 1)));
      }
      await vi.waitFor(() => expect(latest).toBe(doc(typed)));
      await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
      await vi.waitFor(() => expect(latest).toBe(original));
    },
  );

  it("keeps an authored \\par", async () => {
    await using stack = new AsyncDisposableStack();
    const original = doc("First.\n\n\\par\n\nSecond.");
    const { editor } = await mount(stack, original);
    caretAfter(editor, "Second.");
    await userEvent.keyboard("!");
    await vi.waitFor(() => expect(latest).toBe(doc("First.\n\n\\par\n\nSecond.!")));
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}{Backspace}");
    expect(await settle(editor, "z")).toBe(doc("zFirst.\n\n\\par\n\nSecond.!"));
  });
});

describe("a paragraph the user empties is a deletion, and its place stays editable", () => {
  it.each([
    ["Backspace over the only paragraph", "X", false],
    // Selected from its end back to its start, as Shift+Home does on Linux and Windows.
    ["clearing a selected sentence", "One sentence here.", true],
  ])("%s, then typing", async (_case, body, selected) => {
    await using stack = new AsyncDisposableStack();
    const original = doc(body);
    const { editor } = await mount(stack, original);
    caretAfter(editor, body);
    const end = editor.state.selection.from;
    if (selected)
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, end, end - body.length),
        ),
      );
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => expect(latest).not.toBe(original));
    expect(latest).not.toContain(body);
    await userEvent.keyboard("Hello");
    await vi.waitFor(() => expect(latest).toBe(doc("Hello")));
    expect(editor.isEditable).toBe(true);
  });
});

describe("a new empty paragraph keeps its place", () => {
  it.each([
    ["a quote", "\\begin{quote}\nFirst.\n\n  Second.\n\\end{quote}"],
    ["a theorem", "\\begin{theorem}\nFirst.\n\n  Second.\n\\end{theorem}"],
  ])("inside %s, as at the top level", async (_case, body) => {
    await using stack = new AsyncDisposableStack();
    const original = doc(`Lead.\n\n${body}`, "\\newtheorem{theorem}{Theorem}\n");
    const { editor } = await mount(stack, original);
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}");
    expect(await settle(editor, "z")).toBe(original.replace("Lead.", "zLead."));
    await userEvent.keyboard("{Backspace}");
    expect(await settle(editor, "y")).toBe(original.replace("Lead.", "yzLead."));
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}Hi");
    await vi.waitFor(() =>
      expect(latest).toBe(original.replace("Lead.", "yzLead.").replace("First.", "First.\n\nHi")),
    );
  });

  it.each([
    [
      "its paragraph changes",
      "First.\n\n  Second.",
      "First!\n\n  Second.",
      "First!\n\nHere\n\n  Second.",
    ],
    [
      "a paragraph with the same text follows",
      "First.\n\nOther.\n\nFirst.\n\n  Second.",
      "First!\n\nOther.\n\nFirst.\n\n  Second.",
      "First!\n\nHere\n\nOther.\n\nFirst.\n\n  Second.",
    ],
    [
      "a paragraph is added above",
      "First.\n\n  Second.",
      "Top.\n\nFirst.\n\n  Second.",
      "Top.\n\nFirst.\n\nHere\n\n  Second.",
    ],
  ])("when another writer changes the file and %s", async (_case, body, changed, typed) => {
    await using stack = new AsyncDisposableStack();
    const { editor } = await mount(stack, doc(body));
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}");
    outside(doc(changed));
    const shown = changed.replace(/\s/gu, "");
    await vi.waitFor(() => expect(editor.state.doc.textContent.replace(/\s/gu, "")).toBe(shown));
    await userEvent.keyboard("Here");
    await vi.waitFor(() => expect(latest).toBe(doc(typed)));
  });
});

describe("an edit undone by hand writes back the bytes that were there", () => {
  const typeThenErase = async (editor: Editor, original: string) => {
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}Hi");
    await vi.waitFor(() => expect(latest).toContain("Hi"));
    await userEvent.keyboard("{Backspace}{Backspace}");
    await vi.waitFor(() => expect(latest).not.toContain("H"));
    expect(await settle(editor, "z")).toBe(original.replace("Lead.", "zLead."));
  };
  const splitThenJoin = async (editor: Editor, original: string, at: string) => {
    caretAfter(editor, at);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(latest).not.toBe(original));
    await userEvent.keyboard("{Backspace}");
    expect(await settle(editor, "z")).toBe(original.replace("Lead.", "zLead."));
  };

  it.each([
    ["at the top level", "First.\n\n  Second."],
    ["inside a quote", "\\begin{quote}\nFirst.\n\n  Second.\n\\end{quote}"],
  ])("typing a new paragraph then erasing it, %s", async (_case, body) => {
    await using stack = new AsyncDisposableStack();
    const original = doc(`Lead.\n\n${body}`);
    const { editor } = await mount(stack, original);
    await typeThenErase(editor, original);
  });

  it.each([
    ["a formatting group", "A \\textbf{bright} day."],
    ["a group inside a quote", "\\begin{quote}\nA \\textbf{bright} day.\n\\end{quote}"],
    ["two authored groups side by side", "A \\textbf{bri}\\textbf{ght} day."],
  ])("splitting %s then joining it", async (_case, body) => {
    await using stack = new AsyncDisposableStack();
    const original = doc(`Lead.\n\n${body}`);
    const { editor } = await mount(stack, original);
    await splitThenJoin(editor, original, "bri");
  });

  it("two authored groups side by side stay two when the paragraph changes", async () => {
    await using stack = new AsyncDisposableStack();
    const { editor } = await mount(stack, doc("A \\textbf{bri}\\textbf{ght} day."));
    caretAfter(editor, "day");
    await userEvent.keyboard("s");
    await vi.waitFor(() => expect(latest).toBe(doc("A \\textbf{bri}\\textbf{ght} days.")));
  });
});

describe("a new paragraph is written as a separator and its text at the boundary", () => {
  it.each([
    ["a paragraph", "First.\n\n  Second.", "First.\n\nHi\n\n  Second."],
    ["a display", "First.\n\\[x\\]", "First.\n\nHi\n\\[x\\]"],
    [
      "an equation environment",
      "First.\n\\begin{equation}\nx\n\\end{equation}",
      "First.\n\nHi\n\\begin{equation}\nx\n\\end{equation}",
    ],
    ["a heading", "First.\n\\section{Next}", "First.\n\nHi\n\\section{Next}"],
    [
      "a list",
      "First.\n\\begin{itemize}\n\\item One\n\\end{itemize}",
      "First.\n\nHi\n\\begin{itemize}\n\\item One\n\\end{itemize}",
    ],
    [
      "an environment box",
      "First.\n\\begin{center}\nBox\n\\end{center}",
      "First.\n\nHi\n\\begin{center}\nBox\n\\end{center}",
    ],
    [
      "a figure",
      "First.\n\\begin{figure}\n\\caption{Cap}\n\\end{figure}",
      "First.\n\nHi\n\\begin{figure}\n\\caption{Cap}\n\\end{figure}",
    ],
    ["the end of the body", "First.", "First.\n\nHi"],
  ])("before %s", async (_case, body, typed) => {
    await using stack = new AsyncDisposableStack();
    const { editor } = await mount(stack, doc(body));
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("Hi");
    await vi.waitFor(() => expect(latest).toBe(doc(typed)));
  });

  it.each([
    ["before its space", "First."],
    ["after its space", "First. "],
  ])("after a line with a trailing comment, the caret %s", async (_case, at) => {
    await using stack = new AsyncDisposableStack();
    const { editor } = await mount(stack, doc("First. % kept\n\nSecond."));
    caretAfter(editor, at);
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("Hi");
    await vi.waitFor(() => expect(latest).toBe(doc("First. % kept\n\nHi\n\nSecond.")));
  });

  it("at the start of the body", async () => {
    await using stack = new AsyncDisposableStack();
    const { editor } = await mount(stack, doc("First.\n\n  Second."));
    caretAfter(editor, "");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)));
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(editor.state.doc.firstChild?.content.size).toBe(0));
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)));
    await userEvent.keyboard("Hi");
    await vi.waitFor(() => expect(latest).toBe(doc("Hi\n\nFirst.\n\n  Second.")));
  });
});
