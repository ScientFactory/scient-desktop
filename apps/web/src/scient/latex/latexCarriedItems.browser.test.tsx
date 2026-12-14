import { render as _fixtureRender } from "../../../test/render";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const draftKey = "browser-carried-items";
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
  const host = () =>
    container.querySelector(".scient-latex-visual-document") as
      | (HTMLElement & { editor?: Editor })
      | null;
  await expect.poll(() => host()?.editor).toBeTruthy();
  const editor = host()!.editor!;
  await expect
    .poll(() => editor.view.dom.hasAttribute("data-latex-loading"), { timeout: 15000 })
    .toBe(false);
  return editor;
}

/** The position where the `nth` text block starting with `text` starts, or ends with `end`. */
function at(editor: Editor, text: string, nth = 0, end = false): number {
  const found: number[] = [];
  editor.state.doc.descendants((node, position) => {
    if (node.isTextblock && node.textContent.startsWith(text))
      found.push(position + 1 + (end ? node.content.size : 0));
  });
  expect(found.length, text).toBeGreaterThan(nth);
  return found[nth]!;
}

function clipboard(editor: Editor, type: "copy" | "cut" | "paste", data = new DataTransfer()) {
  editor.view.dom.dispatchEvent(
    new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }),
  );
  return data;
}

function drag(editor: Editor, to: number) {
  const { view } = editor;
  const transfer = new DataTransfer();
  const event = (type: string, position: number, offset: number) => {
    const box = view.coordsAtPos(position);
    view.dom.dispatchEvent(
      new DragEvent(type, {
        dataTransfer: transfer,
        bubbles: true,
        cancelable: true,
        clientX: box.left + offset,
        clientY: (box.top + box.bottom) / 2,
      }),
    );
  };
  event("dragstart", view.state.selection.from, 2);
  event("drop", to, 1);
  event("dragend", to, 1);
}

const exam = (body: string) =>
  `\\documentclass{exam}\n\\begin{document}\n${body}\n\\end{document}\n`;

interface Case {
  readonly name: string;
  /** The moved item's bytes, from its opener to the next item's. */
  readonly item: string;
  /** Its successor: same text, marked, plain. */
  readonly neighbours: readonly string[];
  /** The document around them: `%ITEMS%` stands for the item and its successor. */
  readonly layout: string;
}

const questions = (items: string) =>
  `\\begin{questions}\n\\question Alpha\n${items}\\question Delta\n\\end{questions}\n\n` +
  `\\begin{questions}\n\\question Other\n\\end{questions}\n\n` +
  `\\begin{itemize}\n\\item Foreign\n\\end{itemize}`;
const itemize = (items: string) =>
  `\\begin{itemize}\n\\item Alpha\n${items}\\item Delta\n\\end{itemize}\n\n` +
  `\\begin{itemize}\n\\item Other\n\\end{itemize}\n\n` +
  `\\begin{questions}\n\\question Foreign\n\\end{questions}`;
const choices = (items: string) =>
  `\\begin{questions}\n\\question Pick\n\\begin{choices}\n\\choice Alpha\n${items}\\choice Delta\n\\end{choices}\n` +
  `\\question Again\n\\begin{choices}\n\\choice Other\n\\end{choices}\n` +
  `\\question Parts\n\\begin{parts}\n\\part Foreign\n\\end{parts}\n\\end{questions}`;

const cases: Case[] = [
  {
    name: "plain item",
    item: "\\item Beta\n",
    neighbours: ["\\item Beta\n", "\\item[*] Gamma\n", "\\item Gamma\n"],
    layout: itemize("%ITEMS%"),
  },
  {
    name: "labelled item",
    item: "\\item[x] Beta\n",
    neighbours: ["\\item Beta\n", "\\item[*] Gamma\n", "\\item Gamma\n"],
    layout: itemize("%ITEMS%"),
  },
  {
    name: "scored question",
    item: "\\question[5] Beta\n",
    neighbours: ["\\question[5] Beta\n", "\\question[3] Gamma\n", "\\question Gamma\n"],
    layout: questions("%ITEMS%"),
  },
  {
    name: "titled question",
    item: "\\titledquestion{Proof}[4] Beta\n",
    neighbours: ["\\question Beta\n", "\\titledquestion{Lemma} Gamma\n", "\\question Gamma\n"],
    layout: questions("%ITEMS%"),
  },
  {
    name: "bonus question",
    item: "\\bonusquestion[2] Beta % extra\n",
    neighbours: ["\\question Beta\n", "\\bonusquestion Gamma\n", "\\question Gamma\n"],
    layout: questions("%ITEMS%"),
  },
  {
    name: "correct choice",
    item: "\\CorrectChoice Beta\n",
    neighbours: ["\\choice Beta\n", "\\CorrectChoice Gamma\n", "\\choice Gamma\n"],
    layout: choices("%ITEMS%"),
  },
  {
    name: "question with parts",
    item: "\\question[5] Beta\n\\begin{parts}\n\\part One\n\\part[2] Two\n\\end{parts}\n",
    neighbours: ["\\question Beta\n", "\\question[3] Gamma\n", "\\question Gamma\n"],
    layout: questions("%ITEMS%"),
  },
];

const ITEM_CASES = cases.flatMap(({ name, item, neighbours, layout }) =>
  neighbours.map((neighbour) => ({ name, item, neighbour, layout })),
);

it.each(ITEM_CASES)(
  "carries a whole $name before $neighbour with its opener: cut, copy and drag, to every place",
  async ({ name, item, neighbour, layout }) => {
    const failures: string[] = [];
    {
      const original = exam(layout.replace("%ITEMS%", item + neighbour));
      const start = original.indexOf(item);
      const withoutItem = original.slice(0, start) + original.slice(start + item.length);
      // Where the item goes in the source without it: before the first item, between two,
      // after the last, into another list of its kind. A list of another kind takes nothing.
      const firstOpener = (text: string) => {
        const index = withoutItem.indexOf(text);
        return withoutItem.lastIndexOf("\\", index);
      };
      const places = [
        {
          name: "before first",
          caret: (e: Editor) => at(e, "Alpha"),
          offset: firstOpener("Alpha"),
        },
        { name: "between", caret: (e: Editor) => at(e, "Delta"), offset: firstOpener("Delta") },
        {
          name: "after last",
          caret: (e: Editor) => at(e, "Delta", 0, true),
          offset: withoutItem.indexOf("\\end{", firstOpener("Delta")),
        },
        { name: "other list", caret: (e: Editor) => at(e, "Other"), offset: firstOpener("Other") },
        { name: "another kind", caret: (e: Editor) => at(e, "Foreign"), offset: null },
      ];
      const moved = (offset: number | null) =>
        offset === null ? null : withoutItem.slice(0, offset) + item + withoutItem.slice(offset);
      const copied = (offset: number | null) => {
        if (offset === null) return null;
        const inOriginal = offset >= start ? offset + item.length : offset;
        return original.slice(0, inOriginal) + item + original.slice(inOriginal);
      };
      const settle = async (cell: string, expected: string) => {
        const ok = await vi
          .waitFor(() => expect(latest).toBe(expected), { timeout: 2000 })
          .then(() => true)
          .catch(() => false);
        if (!ok)
          failures.push(
            `${cell}\n  expected ${JSON.stringify(expected)}\n  saved    ${JSON.stringify(latest)}`,
          );
        return ok;
      };
      const selectItem = (editor: Editor) => {
        const second = neighbour.slice(neighbour.indexOf(" ") + 1).startsWith("Beta") ? 1 : 0;
        const next = neighbour.includes("Beta") ? "Beta" : "Gamma";
        editor.view.dispatch(
          editor.state.tr.setSelection(
            TextSelection.create(editor.state.doc, at(editor, "Beta"), at(editor, next, second)),
          ),
        );
      };
      const label = (operation: string, place: string) =>
        `${name} | ${JSON.stringify(neighbour)} | ${operation} | ${place}`;
      for (const place of places) {
        // Cut, then paste at the place; undo both.
        await using stack = new AsyncDisposableStack();
        const editor = await mount(stack, original);
        selectItem(editor);
        const cut = clipboard(editor, "cut");
        if (await settle(label("cut", place.name), withoutItem)) {
          editor.commands.setTextSelection(place.caret(editor));
          clipboard(editor, "paste", cut);
          const expected = moved(place.offset) ?? withoutItem;
          if ((await settle(label("cut, paste", place.name), expected)) && place.offset !== null) {
            editor.commands.undo();
            await settle(label("cut, paste, undo", place.name), withoutItem);
          }
          editor.commands.undo();
          await settle(label("cut, undo", place.name), original);
        }
        // Copy, then paste at the place; undo.
        selectItem(editor);
        const copy = clipboard(editor, "copy");
        expect(copy.getData("text/plain")).toBe(item);
        editor.commands.setTextSelection(place.caret(editor));
        clipboard(editor, "paste", copy);
        if (await settle(label("copy, paste", place.name), copied(place.offset) ?? original)) {
          editor.commands.undo();
          await settle(label("copy, paste, undo", place.name), original);
        }
      }
      for (const place of places) {
        await using stack = new AsyncDisposableStack();
        const editor = await mount(stack, original);
        selectItem(editor);
        drag(editor, place.caret(editor));
        if (await settle(label("drag", place.name), moved(place.offset) ?? original)) {
          editor.commands.undo();
          await settle(label("drag, undo", place.name), original);
        }
      }
    }
    expect(failures.join("\n")).toBe("");
  },
);

it("carries an item selected as a node, and deletes whole items with their openers", async () => {
  await using stack = new AsyncDisposableStack();
  const original = exam(questions("\\question[5] Beta\n\\question[3] Gamma\n"));
  const editor = await mount(stack, original);
  let item = -1;
  editor.state.doc.descendants((node, position) => {
    if (item < 0 && node.type.name === "listItem" && node.textContent.startsWith("Beta"))
      item = position;
  });
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, item)));
  const copy = clipboard(editor, "copy");
  expect(copy.getData("text/plain")).toBe("\\question[5] Beta\n");
  editor.view.dispatch(
    editor.state.tr.setSelection(
      TextSelection.create(editor.state.doc, at(editor, "Beta"), at(editor, "Delta")),
    ),
  );
  editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
  await vi.waitFor(() => expect(latest).toBe(exam(questions(""))));
});
