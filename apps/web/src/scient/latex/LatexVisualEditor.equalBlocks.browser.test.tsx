import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { mountVisual } from "./latexVisualBrowser.testkit";
import "./scient-latex.css";

const mount = (source: string) =>
  mountVisual("browser-equal-blocks", source, { readiness: "waitFor" });

const containers = {
  "the top level": (body: string) =>
    `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`,
  "a quote": (body: string) =>
    `\\documentclass{article}\n\\begin{document}\n\\begin{quote}\n${body}\n\\end{quote}\n\\end{document}\n`,
  "a theorem": (body: string) =>
    `\\documentclass{article}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}\n\\begin{theorem}\n${body}\n\\end{theorem}\n\\end{document}\n`,
  "a frame": (body: string) =>
    `\\documentclass{beamer}\n\\begin{document}\n\\begin{frame}\n${body}\n\\end{frame}\n\\end{document}\n`,
  "a list item": (body: string) =>
    `\\documentclass{article}\n\\begin{document}\n\\begin{itemize}\n\\item ${body}\n\\end{itemize}\n\\end{document}\n`,
};

// Two paragraphs that read the same and differ only in their source's spacing.
const COPIES = ["Old    text.", "Old text."] as const;
const body = (copies: readonly string[]) => ["First.", ...copies, "Tail."].join("\n\n");
// LaTeX from elsewhere: Visual's paste reads its command, where ProseMirror's would type it.
const PASTED = String.raw`\emph{Pasted} in.`;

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

// Each operation, the copies it leaves, and where it runs. A writer that matched by text would
// lose the first copy's spacing; a join takes the second. Every container has its own writer but
// gets the same change, so one removal checks each; a list item also splits by its own rule.
const operations: readonly [
  name: string,
  act: (editor: Editor, which: number) => Promise<string | void>,
  leaves: (copy: string) => readonly string[],
  runs: readonly (readonly [container: keyof typeof containers, which: number])[],
][] = [
  [
    "clear",
    async (editor, which) => {
      const { from, to } = copyAt(editor, which);
      select(editor, from, to);
      await userEvent.keyboard("{Backspace}");
    },
    () => [],
    [
      ["the top level", 0],
      ["the top level", 1],
      ["a quote", 0],
      ["a theorem", 0],
      ["a frame", 0],
      ["a list item", 0],
    ],
  ],
  [
    "type",
    async (editor, which) => {
      const { from, to } = copyAt(editor, which);
      select(editor, from, to);
      await userEvent.keyboard("X");
    },
    () => ["X"],
    [["the top level", 0]],
  ],
  [
    "paste",
    async (editor, which) => {
      const { from, to } = copyAt(editor, which);
      select(editor, from, to);
      const data = new DataTransfer();
      data.setData("text/plain", PASTED);
      editor.view.dom.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    },
    () => [PASTED],
    [["the top level", 0]],
  ],
  [
    "cut",
    async (editor, which) => {
      const { from, to } = copyAt(editor, which);
      select(editor, from, to);
      // The clipboard is readable only while the event is dispatched.
      let copied = "";
      const read = (event: ClipboardEvent) => {
        copied = event.clipboardData?.getData("text/plain") ?? "";
      };
      document.addEventListener("cut", read);
      try {
        await userEvent.keyboard("{ControlOrMeta>}x{/ControlOrMeta}");
      } finally {
        document.removeEventListener("cut", read);
      }
      return copied;
    },
    () => [],
    [["the top level", 0]],
  ],
  [
    "Enter",
    async (editor, which) => {
      select(editor, copyAt(editor, which).to);
      await userEvent.keyboard("{Enter}New");
    },
    (copy) => [copy, "New"],
    [
      ["the top level", 0],
      ["a list item", 0],
    ],
  ],
  [
    "join",
    async (editor, which) => {
      select(editor, copyAt(editor, which).from);
      await userEvent.keyboard("{Backspace}");
    },
    (copy) => [`JOIN${copy}`],
    [["the top level", 1]],
  ],
];

it.each(
  operations.flatMap(([operation, act, leaves, runs]) =>
    runs.map(([container, which]) => ({
      name: `${operation} the ${which ? "second" : "first"} copy in ${container}`,
      container,
      act,
      leaves,
      which,
    })),
  ),
)("$name keeps the other copy's bytes", async ({ container, act, leaves, which }) => {
  const wrap = containers[container];
  await using visual = await mount(wrap(body(COPIES)));
  const { editor } = visual;
  const copied = await act(editor, which);
  // A whole top-level block copies its own source.
  if (copied !== undefined) expect(copied).toBe(COPIES[which]);
  const copies = COPIES.flatMap((copy, index) => (index === which ? leaves(copy) : [copy]));
  // A join puts the copy's text after the block above it, with nothing between; Enter in a
  // list item starts the next item.
  let written = body(copies).replace(/(\S)\n\nJOIN/u, "$1");
  if (container === "a list item") written = written.replace("\n\nNew", "\n\\item New");
  await vi.waitFor(() => expect(visual.source).toBe(wrap(written)));
});
