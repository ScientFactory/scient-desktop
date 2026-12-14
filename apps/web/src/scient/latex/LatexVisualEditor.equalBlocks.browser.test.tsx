import { render as _fixtureRender } from "../../../test/render";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const draftKey = "browser-equal-blocks";
let latest = "";

async function mount(stack: AsyncDisposableStack, initial: string) {
  latest = initial;
  clearVisualDraft(draftKey);
  function Harness() {
    const [source, setSource] = useState(initial);
    const owner = useLatexVisualTestOwner(source);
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
  Object.assign(container.style, { width: "1200px", height: "900px" });
  document.body.append(container);
  stack.defer(() => {
    container.remove();
    clearVisualDraft(draftKey);
  });
  stack.use(await _fixtureRender(<Harness />, { container, router: false }));
  const editor = await vi.waitFor(() => {
    const found = (
      container.querySelector(".scient-latex-visual-document") as
        | (HTMLElement & { editor?: Editor })
        | null
    )?.editor;
    expect(found).toBeTruthy();
    return found!;
  });
  await expect
    .poll(() => editor.view.dom.hasAttribute("data-latex-loading"), { timeout: 15000 })
    .toBe(false);
  return editor;
}

const containers: readonly [string, (body: string) => string][] = [
  [
    "the top level",
    (body) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`,
  ],
  [
    "a quote",
    (body) =>
      `\\documentclass{article}\n\\begin{document}\n\\begin{quote}\n${body}\n\\end{quote}\n\\end{document}\n`,
  ],
  [
    "a theorem",
    (body) =>
      `\\documentclass{article}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}\n\\begin{theorem}\n${body}\n\\end{theorem}\n\\end{document}\n`,
  ],
  [
    "a frame",
    (body) =>
      `\\documentclass{beamer}\n\\begin{document}\n\\begin{frame}\n${body}\n\\end{frame}\n\\end{document}\n`,
  ],
  [
    "a list item",
    (body) =>
      `\\documentclass{article}\n\\begin{document}\n\\begin{itemize}\n\\item ${body}\n\\end{itemize}\n\\end{document}\n`,
  ],
];

// Two paragraphs that read the same and differ only in their source's spacing.
const COPIES = ["Old    text.", "Old text."] as const;
const body = (copies: readonly string[]) => ["First.", ...copies, "Tail."].join("\n\n");

/** The text positions of the `which`th paragraph that reads `Old text.`. */
function copyAt(editor: Editor, which: number): { from: number; to: number } {
  const found: { from: number; to: number }[] = [];
  editor.state.doc.descendants((node, position) => {
    if (!node.isTextblock) return true;
    if (node.textContent === "Old text.")
      found.push({ from: position + 1, to: position + 1 + node.content.size });
    return false;
  });
  expect(found).toHaveLength(2);
  return found[which]!;
}

const select = (editor: Editor, from: number, to = from) => {
  editor.view.focus();
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
};

/** Each operation on the `which`th copy, and the copies as it leaves them. */
const operations: readonly [
  string,
  (editor: Editor, which: number) => Promise<void>,
  (copy: string) => readonly string[],
][] = [
  [
    "clear",
    async (editor, which) => {
      const { from, to } = copyAt(editor, which);
      select(editor, from, to);
      await userEvent.keyboard("{Backspace}");
    },
    () => [],
  ],
  [
    "type",
    async (editor, which) => {
      const { from, to } = copyAt(editor, which);
      select(editor, from, to);
      await userEvent.keyboard("X");
    },
    () => ["X"],
  ],
  [
    "paste",
    async (editor, which) => {
      const { from, to } = copyAt(editor, which);
      select(editor, from, to);
      editor.view.pasteText("Pasted");
    },
    () => ["Pasted"],
  ],
  [
    "cut",
    async (editor, which) => {
      const { from, to } = copyAt(editor, which);
      select(editor, from, to);
      await userEvent.keyboard("{ControlOrMeta>}x{/ControlOrMeta}");
    },
    () => [],
  ],
  [
    "Enter",
    async (editor, which) => {
      select(editor, copyAt(editor, which).to);
      await userEvent.keyboard("{Enter}New");
    },
    (copy) => [copy, "New"],
  ],
  [
    "join",
    async (editor, which) => {
      select(editor, copyAt(editor, which).from);
      await userEvent.keyboard("{Backspace}");
    },
    (copy) => [`JOIN${copy}`],
  ],
];

it.each(
  containers.flatMap(([container, wrap]) =>
    operations.flatMap(([operation, act, leaves]) =>
      [0, 1].map((which) => ({
        name: `${operation} the ${which ? "second" : "first"} copy in ${container}`,
        wrap,
        act,
        leaves,
        which,
      })),
    ),
  ),
)("$name keeps the other copy's bytes", async ({ wrap, act, leaves, which }) => {
  await using stack = new AsyncDisposableStack();
  const editor = await mount(stack, wrap(body(COPIES)));
  await act(editor, which);
  const copies = COPIES.flatMap((copy, index) => (index === which ? leaves(copy) : [copy]));
  // A join puts the copy's text after the block above it, with nothing between; Enter in a
  // list item starts the next item.
  let written = body(copies).replace(/(\S)\n\nJOIN/u, "$1");
  if (wrap === containers.at(-1)![1]) written = written.replace("\n\nNew", "\n\\item New");
  await vi.waitFor(() => expect(latest).toBe(wrap(written)));
});
