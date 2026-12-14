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
let surface: HTMLElement | null = null;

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
  surface = container;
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

/** Each item in `source`'s body: its opener, and its text up to the next opener or list end. */
function itemsIn(source: string) {
  const body = source.slice(Math.max(source.indexOf("\\begin{document}"), 0));
  const openers = [
    ...body.matchAll(
      /\\(?:item|choice|CorrectChoice|question|part)(?:\[[^\]\n]*\])?(?![A-Za-z])/gu,
    ),
  ];
  return openers.map((opener, index) => {
    const start = opener.index + opener[0].length;
    const next = openers[index + 1]?.index ?? body.length;
    const end = Math.min(next, body.indexOf("\\end{", start));
    return { opener: opener[0], text: body.slice(start, end).trim() };
  });
}

const PLAIN = new Set(["\\item", "\\choice", "\\question", "\\part"]);

/**
 * What broke the opener invariant: an item not moved lost its opener or text, or an item holds
 * an opener of its own that no item it continues, receives text in, or was carried whole had.
 */
function openerProblems(
  original: string,
  result: string,
  touched: readonly string[],
  carried: readonly string[],
): string[] {
  const after = itemsIn(result);
  const left = [...after];
  const pool = carried.flatMap(itemsIn);
  const problems: string[] = [];
  for (const item of itemsIn(original)) {
    if (touched.includes(item.text)) {
      pool.push(item);
      continue;
    }
    const at = left.findIndex((other) => other.opener === item.opener && other.text === item.text);
    if (at >= 0) left.splice(at, 1);
    // Two plain items of one list join as text does.
    else if (
      !PLAIN.has(item.opener) ||
      !after.some((other) => PLAIN.has(other.opener) && other.text.includes(item.text))
    )
      problems.push(`lost ${item.opener} ${item.text}`);
  }
  for (const item of left.filter((other) => !PLAIN.has(other.opener))) {
    const at = pool.findIndex(
      (other) =>
        other.opener === item.opener &&
        (item.text.includes(other.text) ||
          other.text.endsWith(item.text) ||
          item.text.startsWith(other.text.slice(0, 1))),
    );
    if (at < 0) problems.push(`gained ${item.opener} ${item.text}`);
    else pool.splice(at, 1);
  }
  return problems;
}

const OPENER_LAYOUTS = [
  {
    kind: "correct choices",
    source: exam(
      "Prose above.\n\n\\begin{questions}\n\\question Pick\n\\begin{choices}\n\\choice Alpha\n" +
        "\\CorrectChoice Beta words\n\\CorrectChoice Gamma words\n\\choice Delta\n\\end{choices}\n" +
        "\\question Again\n\\begin{choices}\n\\CorrectChoice Other\n\\end{choices}\n" +
        "\\question Parts\n\\begin{parts}\n\\part Foreign\n\\end{parts}\n\\end{questions}\n\nProse below.",
    ),
  },
  {
    kind: "scored questions",
    source: exam(
      "Prose above.\n\n\\begin{questions}\n\\question Alpha\n\\question[5] Beta words\n" +
        "\\question[6] Gamma words\n\\question Delta\n\\end{questions}\n\n" +
        "\\begin{questions}\n\\question[2] Other\n\\end{questions}\n\n" +
        "\\begin{itemize}\n\\item Foreign\n\\end{itemize}\n\nProse below.",
    ),
  },
  {
    kind: "labelled items",
    source: exam(
      "Prose above.\n\n\\begin{itemize}\n\\item Alpha\n\\item[x] Beta words\n\\item Gamma words\n" +
        "\\item Delta\n\\end{itemize}\n\n\\begin{itemize}\n\\item[y] Other\n\\end{itemize}\n\n" +
        "\\begin{questions}\n\\question Foreign\n\\end{questions}\n\nProse below.",
    ),
  },
];
const STARTS = [
  { start: "the item's start", offset: 0 },
  { start: "one letter in", offset: 1 },
  { start: "mid-word", offset: 7 },
];
const ENDS = [
  { end: "mid-item", place: (e: Editor) => at(e, "Gamma") + 3, takes: true, whole: false },
  { end: "the next item's start", place: (e: Editor) => at(e, "Gamma"), takes: false, whole: true },
  {
    end: "the last item's end",
    place: (e: Editor) => at(e, "Gamma", 0, true),
    takes: true,
    whole: true,
  },
];
const DESTINATIONS = [
  { name: "before the first", caret: (e: Editor) => at(e, "Alpha"), item: "Alpha" },
  { name: "between", caret: (e: Editor) => at(e, "Delta"), item: "Delta" },
  { name: "after the last", caret: (e: Editor) => at(e, "Delta", 0, true), item: "Delta" },
  { name: "a list of its kind", caret: (e: Editor) => at(e, "Other"), item: "Other" },
  { name: "a list of another kind", caret: (e: Editor) => at(e, "Foreign"), item: "Foreign" },
  { name: "prose above", caret: (e: Editor) => at(e, "Prose above", 0, true), item: null },
  { name: "prose below", caret: (e: Editor) => at(e, "Prose below"), item: null },
];

const OPENER_ROWS = OPENER_LAYOUTS.flatMap((layout) =>
  STARTS.flatMap((start) => ENDS.map((end) => ({ ...layout, ...start, ...end }))),
);

/** Waits until an edit saved or a notice refused it, then dismisses the notice. */
async function settled(before: string) {
  const notice = () => surface?.querySelector(".scient-latex-visual-notice");
  await vi
    .waitFor(() => expect(latest !== before || !!notice()).toBe(true), { timeout: 1500 })
    .catch(() => {});
  const dismiss = [...(notice()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Dismiss",
  );
  dismiss?.click();
  await expect.poll(() => !!notice()).toBe(false);
}

it.each(OPENER_ROWS)(
  "moves an opener only with its whole item: $kind, from $start to $end",
  async ({ source, offset, place, takes, whole: ends }) => {
    const problems: string[] = [];
    const whole = offset === 0 && ends;
    const words = itemsIn(source).filter((item) => /^(?:Beta|Gamma) words$/u.test(item.text));
    const selected = words.slice(0, takes ? 2 : 1);
    for (const operation of ["cut", "copy", "drag"] as const)
      for (const destination of DESTINATIONS) {
        await using stack = new AsyncDisposableStack();
        const editor = await mount(stack, source);
        const select = () =>
          editor.view.dispatch(
            editor.state.tr.setSelection(
              TextSelection.create(editor.state.doc, at(editor, "Beta") + offset, place(editor)),
            ),
          );
        select();
        if (operation === "drag") {
          drag(editor, destination.caret(editor));
          await settled(source);
        } else {
          const data = clipboard(editor, operation);
          await settled(source);
          const before = latest;
          editor.commands.setTextSelection(destination.caret(editor));
          clipboard(editor, "paste", data);
          await settled(before);
          // Text pastes wherever text goes.
          if (operation === "copy" && !whole && latest === source)
            problems.push(`copy, paste ${destination.name}: refused`);
        }
        const touched = [
          ...(operation === "copy" ? [] : ["Beta words", ...(takes ? ["Gamma words"] : [])]),
          ...(destination.item ? [destination.item] : []),
        ];
        const carried =
          operation === "copy" && whole
            ? [selected.map((item) => `${item.opener} ${item.text}`).join("\n")]
            : [];
        for (const problem of openerProblems(source, latest, touched, carried))
          problems.push(
            `${operation} ${destination.name}: ${problem}\n  ${JSON.stringify(latest)}`,
          );
      }
    expect(problems.join("\n")).toBe("");
  },
);

it("gives no item an opener from another editor's list", async () => {
  await using stack = new AsyncDisposableStack();
  const source = OPENER_LAYOUTS[0]!.source;
  const editor = await mount(stack, source);
  editor.commands.setTextSelection(at(editor, "Delta", 0, true));
  const data = new DataTransfer();
  data.setData(
    "text/html",
    '<ol><li><p>Xeno</p></li><li data-latex-exam-opening="\\CorrectChoice" data-latex-exam-correct=""><p>Yeti</p></li></ol>',
  );
  clipboard(editor, "paste", data);
  await vi.waitFor(() => expect(latest).toContain("Yeti"));
  expect(openerProblems(source, latest, ["Delta"], [])).toEqual([]);
});
