import { render as _fixtureRender } from "../../../test/render";
import type { Editor } from "@tiptap/core";
import { undoDepth } from "@tiptap/pm/history";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { projectLatexVisualDocument } from "./latexVisualDocument";
import { LatexVisualEditor } from "./LatexVisualEditor";
import { readMountedLatexVisualTestEditor, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const draftKey = "browser-carried-items";

async function mount(stack: AsyncDisposableStack, initial: string) {
  let ready = false;
  let latest = initial;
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
        onOpenResult={() => {
          ready = true;
        }}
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
  // The standalone editor does not navigate.
  stack.use(await _fixtureRender(<Harness />, { container, router: false }));
  // The DOM appears before the owner has installed its source edit callbacks.
  const mounted = () => ready && readMountedLatexVisualTestEditor(container);
  await expect.poll(mounted, { timeout: 15000, interval: 1 }).toBeTruthy();
  const editor = readMountedLatexVisualTestEditor(container)!;
  expect(editor.view.dom.hasAttribute("data-latex-loading")).toBe(false);
  // Reuse one mounted owner per row. Undo must restore the original bytes and document,
  // including the item metadata used by the next selection.
  const original = editor.schema.nodeFromJSON(projectLatexVisualDocument(initial).content);
  const check = (source: string, label: string) => {
    expect(latest, label).toBe(source);
    const doc =
      source === initial
        ? original
        : editor.schema.nodeFromJSON(projectLatexVisualDocument(source).content);
    expect(editor.state.doc.eq(doc), label).toBe(true);
    // Only a cut awaiting its own Undo can remain in the history.
    expect(undoDepth(editor.state), label).toBe(source === initial ? 0 : 1);
  };
  return {
    editor,
    check,
    get latest() {
      return latest;
    },
    undo(source: string, label: string) {
      expect(editor.commands.undo(), label).toBe(true);
      check(source, label);
    },
    async refused(source: string, label: string) {
      expect(latest, label).toBe(source);
      const notice = () => container.querySelector(".scient-latex-visual-notice");
      await expect.poll(notice, { message: label, interval: 1 }).toBeTruthy();
      check(source, label);
      const dismiss = [...notice()!.querySelectorAll("button")].find(
        (button) => button.textContent === "Dismiss",
      );
      dismiss!.click();
      await expect.poll(notice, { message: label, interval: 1 }).toBeNull();
    },
  };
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

const operations = ["cut", "copy", "drag"] as const;
interface Destination {
  readonly name: string;
  readonly text: string;
  /** Its item's place in the opener layouts; null outside every list. */
  readonly item: number | null;
  readonly end: boolean;
}
const FIRST: Destination = { name: "before the first", text: "Alpha", item: 0, end: false };
const BETWEEN: Destination = { name: "between", text: "Delta", item: 3, end: false };
const LAST: Destination = { name: "after the last", text: "Delta", item: 3, end: true };
const SIBLING: Destination = { name: "a list of its kind", text: "Other", item: 4, end: false };
const FOREIGN: Destination = {
  name: "a list of another kind",
  text: "Foreign",
  item: 5,
  end: false,
};
const PROSE: Destination = { name: "prose", text: "Prose above", item: null, end: true };

async function carryWhole(
  fixture: Awaited<ReturnType<typeof mount>>,
  operation: (typeof operations)[number],
  dest: Destination,
  source: string,
  from: number,
  to: number,
  selected = "the item",
) {
  const { editor } = fixture;
  const label = `${selected}: ${operation} ${dest.name}`;
  const bytes = source.slice(from, to);
  const without = source.slice(0, from) + source.slice(to);
  const beforePaste = operation === "cut" ? without : source;
  const caret = () => at(editor, dest.text, 0, dest.end);
  if (operation === "drag") {
    drag(editor, caret());
  } else {
    const data = clipboard(editor, operation);
    expect(data.getData("text/plain"), label).toBe(bytes);
    expect(data.getData("application/x-latex"), label).toBe(bytes);
    expect(fixture.latest, label).toBe(beforePaste);
    editor.commands.setTextSelection(caret());
    clipboard(editor, "paste", data);
  }
  if (dest === PROSE || dest === FOREIGN) {
    await fixture.refused(beforePaste, label);
  } else {
    // Each destination is on a line of its own. Locate it after removal for moves.
    const base = operation === "copy" ? source : without;
    const body = base.indexOf(dest.text);
    const insert = dest.end ? base.indexOf("\n", body) + 1 : base.lastIndexOf("\n", body) + 1;
    const expected = base.slice(0, insert) + bytes + base.slice(insert);
    expect(fixture.latest, label).toBe(expected);
    // Dropping both items immediately before Delta leaves them in place.
    if (operation === "drag" && insert === from) fixture.check(source, label);
    else fixture.undo(beforePaste, label);
  }
  if (operation === "cut") fixture.undo(source, label);
}

const exam = (body: string) =>
  `\\documentclass{exam}\n\\begin{document}\n${body}\n\\end{document}\n`;

interface Case {
  readonly name: string;
  /** The moved item's bytes, from its opener to the next item's. */
  readonly item: string;
  /** Its successor. Items are told apart by place, so one per case: same text, marked or plain. */
  readonly neighbour: string;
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
    neighbour: "\\item[*] Gamma\n",
    layout: itemize("%ITEMS%"),
  },
  {
    name: "labelled item",
    item: "\\item[x] Beta\n",
    neighbour: "\\item Beta\n",
    layout: itemize("%ITEMS%"),
  },
  {
    name: "scored question",
    item: "\\question[5] Beta\n",
    neighbour: "\\question[5] Beta\n",
    layout: questions("%ITEMS%"),
  },
  {
    name: "titled question",
    item: "\\titledquestion{Proof}[4] Beta\n",
    neighbour: "\\titledquestion{Lemma} Gamma\n",
    layout: questions("%ITEMS%"),
  },
  {
    name: "bonus question",
    item: "\\bonusquestion[2] Beta % extra\n",
    neighbour: "\\question Gamma\n",
    layout: questions("%ITEMS%"),
  },
  {
    name: "correct choice",
    item: "\\CorrectChoice Beta\n",
    neighbour: "\\CorrectChoice Gamma\n",
    layout: choices("%ITEMS%"),
  },
  {
    name: "question with parts",
    item: "\\question[5] Beta\n\\begin{parts}\n\\part One\n\\part[2] Two\n\\end{parts}\n",
    neighbour: "\\question Beta\n",
    layout: questions("%ITEMS%"),
  },
];

it.each(cases)(
  "carries a whole $name before $neighbour with its opener: cut, copy and drag",
  async ({ item, neighbour, layout }) => {
    const original = exam(layout.replace("%ITEMS%", item + neighbour));
    const start = original.indexOf(item);
    await using stack = new AsyncDisposableStack();
    const fixture = await mount(stack, original);
    const { editor } = fixture;
    const selectItem = () => {
      const second = neighbour.slice(neighbour.indexOf(" ") + 1).startsWith("Beta") ? 1 : 0;
      const next = neighbour.includes("Beta") ? "Beta" : "Gamma";
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, at(editor, "Beta"), at(editor, next, second)),
        ),
      );
    };
    // The opener rows below carry items to the other places.
    for (const dest of [FIRST, LAST, FOREIGN]) {
      for (const operation of operations) {
        selectItem();
        await carryWhole(fixture, operation, dest, original, start, start + item.length);
      }
    }
  },
);

it("carries an item selected as a node, and deletes whole items with their openers", async () => {
  await using stack = new AsyncDisposableStack();
  const original = exam(questions("\\question[5] Beta\n\\question[3] Gamma\n"));
  const fixture = await mount(stack, original);
  const { editor } = fixture;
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
  await vi.waitFor(() => expect(fixture.latest).toBe(exam(questions(""))));
});

/** Independent byte ranges in these fixtures, in source order. Each item is one line. */
function itemLines(source: string) {
  return [
    ...source.matchAll(
      /^\\(?:item|choice|CorrectChoice|question|part)(?:\[[^\]\n]*\])? [^\n]*\n/gmu,
    ),
  ].map((match) => ({
    from: match.index,
    body: match.index + match[0].indexOf(" ") + 1,
    to: match.index + match[0].length,
  }));
}

const OPENER_LAYOUTS = [
  {
    kind: "correct choices",
    indices: [1, 2, 3, 4, 6, 8] as const,
    source: exam(
      "Prose above.\n\n\\begin{questions}\n\\question Pick\n\\begin{choices}\n\\choice Alpha\n" +
        "\\CorrectChoice Beta words\n\\CorrectChoice Gamma words\n\\choice Delta\n\\end{choices}\n" +
        "\\question Again\n\\begin{choices}\n\\CorrectChoice Other\n\\end{choices}\n" +
        "\\question Parts\n\\begin{parts}\n\\part Foreign\n\\end{parts}\n\\end{questions}\n\nProse below.",
    ),
  },
  {
    kind: "scored questions",
    indices: [0, 1, 2, 3, 4, 5] as const,
    source: exam(
      "Prose above.\n\n\\begin{questions}\n\\question Alpha\n\\question[5] Beta words\n" +
        "\\question[6] Gamma words\n\\question Delta\n\\end{questions}\n\n" +
        "\\begin{questions}\n\\question[2] Other\n\\end{questions}\n\n" +
        "\\begin{itemize}\n\\item Foreign\n\\end{itemize}\n\nProse below.",
    ),
  },
  {
    kind: "labelled items",
    indices: [0, 1, 2, 3, 4, 5] as const,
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
const SELECTIONS = STARTS.flatMap((start) => ENDS.map((end) => ({ ...start, ...end })));

// One mounted editor per kind of opener: every step below ends on the original source,
// document and history, which `check` proves before the next one starts.
it.each(OPENER_LAYOUTS)(
  "moves an opener only with its whole item: $kind",
  async ({ source, indices }) => {
    const lines = itemLines(source);
    const line = (index: number) => lines[indices[index]!]!;
    const from = line(1).from;
    await using stack = new AsyncDisposableStack();
    const fixture = await mount(stack, source);
    const { editor } = fixture;
    for (const { start, end: stop, offset, place, takes, whole: ends } of SELECTIONS) {
      const to = takes ? line(2).to : line(2).from;
      const selected = `from ${start} to ${stop}`;
      const select = () =>
        editor.view.dispatch(
          editor.state.tr.setSelection(
            TextSelection.create(editor.state.doc, at(editor, "Beta") + offset, place(editor)),
          ),
        );
      if (offset === 0 && ends) {
        for (const operation of operations)
          for (const dest of [BETWEEN, SIBLING, PROSE]) {
            select();
            await carryWhole(fixture, operation, dest, source, from, to, selected);
          }
        continue;
      }
      // The removal is refused before the place is read.
      select();
      drag(editor, at(editor, FIRST.text));
      await fixture.refused(source, `${selected}: drag`);
      select();
      const cut = clipboard(editor, "cut");
      expect(cut.getData("application/x-scient-latex-items"), selected).toBe("");
      await fixture.refused(source, `${selected}: cut`);
      for (const dest of [FIRST, LAST, SIBLING, PROSE]) {
        select();
        const label = `${selected}: copy ${dest.name}`;
        const data = clipboard(editor, "copy");
        expect(data.getData("application/x-scient-latex-items"), label).toBe("");
        expect(data.getData("text/plain"), label).toBe(cut.getData("text/plain"));
        expect(fixture.latest, label).toBe(source);
        editor.commands.setTextSelection(at(editor, dest.text, 0, dest.end));
        clipboard(editor, "paste", data);
        const target = dest.item === null ? null : line(dest.item);
        const end = dest.end;
        const pos = target
          ? end
            ? target.to - 1
            : target.body
          : source.indexOf("Prose above.") + 12;
        // Only text may be inserted at the destination. Both untouched ranges,
        // including the destination's opener and its original text, are exact.
        await expect.poll(() => fixture.latest, { message: label, interval: 1 }).not.toBe(source);
        const extra = fixture.latest.length - source.length;
        expect(extra, label).toBeGreaterThan(0);
        expect(fixture.latest.slice(0, pos) + fixture.latest.slice(pos + extra), label).toBe(
          source,
        );
        const words =
          source.slice(line(1).body + offset, line(1).to - 1) +
          (takes
            ? "\n\n" + source.slice(line(2).body, ends ? line(2).to - 1 : line(2).body + 3)
            : "");
        expect(fixture.latest.slice(pos, pos + extra).trim(), label).toBe(
          !takes && end && target ? words + "\n\n\\par" : words,
        );
        fixture.undo(source, label);
      }
    }
  },
);

it.each(OPENER_LAYOUTS)(
  "checks the selected source range on Delete, Backspace and typing: $kind",
  async ({ source, indices }) => {
    const lines = itemLines(source);
    const from = lines[indices[1]]!.from;
    await using stack = new AsyncDisposableStack();
    const fixture = await mount(stack, source);
    const { editor } = fixture;
    for (const { start, end, offset, place, takes, whole: ends } of SELECTIONS) {
      const to = lines[indices[takes ? 2 : 1]]!.to;
      for (const action of ["{Delete}", "{Backspace}", "x"]) {
        const label = `${action} from ${start} to ${end}`;
        editor.commands.setTextSelection({ from: at(editor, "Beta") + offset, to: place(editor) });
        editor.view.focus();
        await userEvent.keyboard(action);
        if (offset === 0 && ends && action !== "x") {
          expect(fixture.latest, label).toBe(source.slice(0, from) + source.slice(to));
          fixture.undo(source, label);
        } else await fixture.refused(source, label);
      }
    }
  },
);

it("gives no item an opener from another editor's list", async () => {
  await using stack = new AsyncDisposableStack();
  const source = OPENER_LAYOUTS[0]!.source;
  const fixture = await mount(stack, source);
  const { editor } = fixture;
  editor.commands.setTextSelection(at(editor, "Delta", 0, true));
  const data = new DataTransfer();
  data.setData(
    "text/html",
    '<ol><li><p>Xeno</p></li><li data-latex-exam-opening="\\CorrectChoice" data-latex-exam-correct=""><p>Yeti</p></li></ol>',
  );
  clipboard(editor, "paste", data);
  await vi.waitFor(() => expect(fixture.latest).toContain("Yeti"));
  const pos = itemLines(source)[4]!.to - 1;
  const end = pos + fixture.latest.length - source.length;
  expect(fixture.latest.slice(0, pos) + fixture.latest.slice(end)).toBe(source);
  expect(fixture.latest.slice(pos, end)).not.toMatch(
    /\\(?:CorrectChoice|question|part|item)|\\choice\s*\[/u,
  );
});
