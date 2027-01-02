import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { MathfieldElement } from "mathlive";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { act, render } from "../../../test/render";
import { latexFieldNavigation } from "./latexFieldNavigation";
import { LatexVisualEditor } from "./LatexVisualEditor";
import {
  ARROW_LEFT,
  press,
  batch,
  type CdpInput,
  click,
  composing,
  ENTER,
  ESCAPE,
  SHIFT_TAB,
  TAB,
  typing,
  UNDO,
} from "./latexCdpInput.testkit";
import {
  readMountedLatexVisualTestEditor,
  stubLatexReadingFonts,
  useLatexVisualTestOwner,
} from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import { clearTypingDraft } from "./visualTyping";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

const KEY = "activation";
const document_ = (preamble: string, body: string) => String.raw`\documentclass{article}
${preamble}\begin{document}
${body}
\end{document}
`;
const PLAIN = document_("", "Before text after.");
const TITLED = document_("\\title{Lines}\n", "\\maketitle\nBefore text after.");

async function mount(source: string) {
  // These commands start in the optional formatting row.
  if (!getClientSettings().formattingRowVisible)
    await updateClientSettings({ formattingRowVisible: true });
  // The editor's own size, so every tool and menu it shows is on screen.
  if (window.innerWidth !== 1000 || window.innerHeight !== 800) await page.viewport(1000, 800);
  const shown = { source };
  let finish: (() => boolean) | null = null;
  function Harness() {
    const [value, setValue] = useState(source);
    const owner = useLatexVisualTestOwner(value);
    return (
      <LatexVisualEditor
        draftKey={KEY}
        registerFinishEditing={(next) => {
          finish = next;
        }}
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
    );
  }
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:1000px;height:800px";
  document.body.append(container);
  await using stack = new AsyncDisposableStack();
  // Visual is mounted without the app shell.
  const screen = stack.use(await render(<Harness />, { container, router: false }));
  let editor: Editor | null = null;
  await vi.waitFor(
    () => {
      editor = readMountedLatexVisualTestEditor(screen.container);
      expect(editor?.view.dom).toBeDefined();
      expect(editor?.view.dom.dataset.latexLoading).toBeUndefined();
      // Without the app shell, the page controls share the footer row with the
      // object tools and appear once paging has a plan. Arriving later, they
      // move every tool about 100 px after a press was aimed at it.
      expect(screen.container.querySelector(".scient-pdf-page-control")).not.toBeNull();
    },
    { interval: 5 },
  );
  const mounted = stack.move();
  return {
    // The editor that is mounted now: a command may replace it.
    get editor() {
      return readMountedLatexVisualTestEditor(screen.container) ?? editor!;
    },
    shown,
    finish: () => finish?.(),
    [Symbol.asyncDispose]: async () => {
      await mounted.disposeAsync();
      clearVisualDraft(KEY);
      clearTypingDraft(KEY);
    },
  };
}

/** Where focus is, that place's text, and its caret. */
function state() {
  const active = document.activeElement as HTMLElement | null;
  const place = active?.closest("[aria-label]")?.getAttribute("aria-label") ?? active?.tagName;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
    return `${place}|${active.value}|${Array.from(active.value.slice(0, active.selectionStart ?? 0)).length}`;
  if (active?.tagName === "MATH-FIELD") {
    const math = active as MathfieldElement;
    return `${place}|${math.value}|${math.position}`;
  }
  const selection = document.getSelection();
  const node = selection?.anchorNode;
  // A gap cursor is a zero-width widget. Chromium can anchor the caret on
  // either side of it. Compare the live DOM caret in document coordinates.
  if (selection && node === active && active?.matches(".scient-latex-visual-document")) {
    const editor = (active as HTMLElement & { editor: Editor }).editor;
    return `${place}|${active.textContent}|doc:${editor.view.posAtDOM(active, selection.anchorOffset)}`;
  }
  const before =
    node?.nodeType === Node.TEXT_NODE
      ? (node.textContent ?? "").slice(0, selection!.anchorOffset)
      : null;
  return `${place}|${active?.isContentEditable ? active.textContent : ""}|${before === null ? selection?.anchorOffset : [...before].length}`;
}

/**
 * Where typing goes: a field the command opened, the page at its caret, a menu kept open
 * for the next toggle, or elsewhere.
 */
function placeKind(): "field" | "caret" | "menu" | "elsewhere" {
  const active = document.activeElement as HTMLElement | null;
  if (active?.matches(".scient-latex-visual-document")) return "caret";
  if (active?.closest("[role=menu]")) return "menu";
  const text =
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active?.tagName === "MATH-FIELD" ||
    !!active?.isContentEditable;
  return text ? "field" : "elsewhere";
}

/** Records the state after every key, as each keyup arrives. */
function recordKeys() {
  const states: string[] = [];
  const caretText: string[] = [];
  const record = () => {
    states.push(state());
    const selection = document.getSelection();
    const node = selection?.anchorNode;
    caretText.push(
      node?.nodeType === Node.TEXT_NODE
        ? (node.textContent ?? "").slice(0, selection!.anchorOffset).slice(-3)
        : "",
    );
  };
  window.addEventListener("keyup", record, true);
  return {
    states,
    caretText,
    [Symbol.dispose]: () => window.removeEventListener("keyup", record, true),
  };
}

/** Counts keyups of `key`, the end of each phase. */
function countKeyups(key: string) {
  const seen = { count: 0 };
  const record = (event: KeyboardEvent) => {
    if (event.key === key) seen.count += 1;
  };
  window.addEventListener("keyup", record, true);
  return Object.assign(seen, {
    [Symbol.dispose]: () => window.removeEventListener("keyup", record, true),
  });
}

/** Waits until focus, its text and its caret have stayed the same across several polls. */
async function settled(polls = 5) {
  let last = "";
  let same = 0;
  await expect
    .poll(
      () => {
        const now = state();
        same = now === last ? same + 1 : 0;
        last = now;
        return same >= polls;
      },
      { interval: 40 },
    )
    .toBe(true);
}

const atCaret = (editor: Editor) =>
  act(() => {
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, "Before".length + 1)),
    );
    editor.view.focus();
  });

/** Selects the first node of `type`, or the first block that is not a paragraph. */
const selectNode = (editor: Editor, type?: string) =>
  act(() => {
    let at = -1;
    editor.state.doc.descendants((node, position, parent) => {
      if (at >= 0) return false;
      if (
        type
          ? node.type.name === type
          : parent === editor.state.doc && node.type.name !== "paragraph"
      )
        at = position;
      return true;
    });
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)));
  });

/** An item's name as read aloud: its label, or its text without hidden shortcut hints. */
function nameOf(element: Element) {
  const label = element.getAttribute("aria-label");
  if (label) return label.trim();
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (!node.parentElement?.closest("[aria-hidden=true]")) text += node.textContent;
  return text.trim().replace(/\s+/gu, " ");
}

const openMenus = () => [
  ...document.querySelectorAll<HTMLElement>("[role=menu]:not([data-closed])"),
];
const itemsOf = (menu: HTMLElement) =>
  [...menu.querySelectorAll<HTMLElement>("[role^=menuitem]")].filter(
    (item) => item.closest("[role=menu]") === menu,
  );

/** The pointer opens a menu on itself, and a key opens a submenu on one of its items. */
const hasOpeningFocus = (menu: HTMLElement | undefined, onItem: boolean) =>
  menu?.contains(document.activeElement) === true && !(onItem && document.activeElement === menu);

/** A pointer action that fails its case instead of waiting out the test. */
const ACTION = { timeout: 5_000 };

/** A command reached by a path of menu items, or a button of an object's tools. */
type Command = { readonly path: readonly string[] };

/**
 * Walks a menu's items: every enabled leaf, one per family of sized items (tables, matrices)
 * and one per radio group.
 */
async function walkMenu(
  trigger: string,
  open = () => userEvent.click(page.getByRole("button", { name: trigger, exact: true }), ACTION),
): Promise<Command[]> {
  const found: Command[] = [];
  const families = new Set<string>();
  const walk = async (path: string[]) => {
    const menu = openMenus()[path.length - 1];
    if (!menu) throw new Error("Missing menu " + path.join(" › "));
    for (const item of itemsOf(menu)) {
      if (item.getAttribute("aria-disabled") === "true") continue;
      const name = nameOf(item);

      if (item.getAttribute("aria-haspopup") === "menu") {
        const previous = openMenus()[path.length];
        item.focus();
        await userEvent.keyboard("{ArrowRight}");
        await vi.waitFor(() => {
          const submenu = openMenus()[path.length];
          expect(submenu).toBeDefined();
          expect(submenu).not.toBe(previous);
          // One without items, such as Document settings, leaves the focus where it was.
          if (itemsOf(submenu!).length) expect(hasOpeningFocus(submenu, true)).toBe(true);
        });
        await walk([...path, name]);
        await userEvent.keyboard("{Escape}");
        await vi.waitFor(() => {
          expect(openMenus().length).toBe(path.length);
          // Closing returns the focus to the item that opened it.
          expect(document.activeElement).toBe(item);
        });
        continue;
      }
      // The items of a radio group choose one value for one command: one stands for all.
      const group =
        trigger !== "Math" && item.getAttribute("role") === "menuitemradio"
          ? item.closest("[role=group]")
          : null;
      const family = [
        ...path,
        group
          ? `radio ${[...menu.querySelectorAll("[role=group]")].indexOf(group)}`
          : name.replace(/\d+ (\p{L}+?)s?\b/gu, "# $1"),
      ].join(" › ");
      if (families.has(family)) continue;
      families.add(family);
      found.push({ path: [...path, name] });
    }
  };
  await open();
  await vi.waitFor(() => expect(openMenus().length).toBeGreaterThan(0));
  await walk([trigger]);
  await closeMenus();
  return found;
}

async function closeMenus() {
  for (let tries = 0; tries < 5 && openMenus().length; tries += 1)
    await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(openMenus().length).toBe(0));
}

const ARROW_RIGHT = press("ArrowRight", "ArrowRight", 39);

/** Use the same native pointer events as the outside-click tests for repeated setup. */
async function clickButton(button: Element) {
  const box = button.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const under = document.elementFromPoint(x, y);
  // A button can also be off the page, so say where everything was.
  const place = (element: Element | null) => {
    if (!element) return "nothing";
    const { left, top, width, height } = element.getBoundingClientRect();
    const name = `${element.tagName}.${element.getAttribute("class") ?? ""}`.slice(0, 80);
    return `${name} [${[left, top, width, height].map(Math.round).join(" ")}]`;
  };
  expect(
    button.contains(under),
    `${nameOf(button)} ${place(button)} is under ${place(under)} in ${innerWidth} x ${innerHeight}, body: ${[...document.body.children].map(place).join(", ")}`,
  ).toBe(true);
  // The press is hit-tested again when it arrives. Name what it reached if the
  // layout moved in between, rather than waiting for a menu that cannot open.
  let pressed: EventTarget | null = null;
  const press = (event: PointerEvent) => {
    pressed ??= event.target;
  };
  window.addEventListener("pointerdown", press, true);
  try {
    await batch(click(x, y));
    await expect.poll(() => pressed, { interval: 5 }).not.toBeNull();
  } finally {
    window.removeEventListener("pointerdown", press, true);
  }
  const reached = pressed as Element | null;
  const target = reached?.closest("button") ?? reached;
  expect(button.contains(reached), `pressed ${target && nameOf(target)}`).toBe(true);
}

/** Opens the path's menus and highlights its item, so Enter chooses it. */
async function reachMenuItem(
  path: readonly string[],
  open = () => clickButton(page.getByRole("button", { name: path[0]!, exact: true }).element()),
) {
  await open();
  const steps = path.slice(1);
  for (const [index, name] of steps.entries()) {
    // A menu takes the focus once it is open, and a size picker sends that focus on to its default.
    await vi.waitFor(() => expect(hasOpeningFocus(openMenus()[index], index > 0)).toBe(true), {
      interval: 5,
    });
    const item = itemsOf(openMenus()[index]!).find((candidate) => nameOf(candidate) === name)!;
    item.focus();
    if (index + 1 < steps.length) await batch(ARROW_RIGHT);
    else expect(document.activeElement).toBe(item);
  }
}

const toolSlot = () => document.querySelector<HTMLElement>(".scient-latex-context-tools-slot");
// The tools come a render before the panel around them stops being inert: until then none
// takes focus, and a key sent to one would reach the page.
const toolButtons = () =>
  [...(toolSlot()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].filter(
    (button) =>
      !button.disabled && !button.closest("[inert]") && button.getClientRects().length > 0,
  );
/** The selected object's tool named `name`, once its tools are shown. */
async function toolButton(name: string) {
  await vi.waitFor(
    () => expect(toolButtons().some((button) => nameOf(button) === name)).toBe(true),
    { interval: 5 },
  );
  return toolButtons().find((button) => nameOf(button) === name)!;
}
/** Reaches an object tool: shows its button, or highlights the item of the menu it opens. */
async function reachTool(command: Command) {
  const button = await toolButton(command.path[0]!);
  if (command.path.length > 1) await reachMenuItem(command.path, () => clickButton(button));
  else button.focus();
}

/** First inputs: a key with a letter, a non-BMP character, a composition. */
const FIRST: readonly {
  readonly name: string;
  readonly text: string;
  readonly input: CdpInput[];
}[] = [
  { name: "letter", text: "q", input: typing("q") },
  { name: "non-BMP", text: "𝛼", input: typing("𝛼") },
  { name: "composition", text: "漢", input: composing("漢") },
];
const MID = typing("Mid");

type Fixture = {
  source: string;
  prepare: (editor: Editor) => Promise<unknown>;
  reach?: (command: Command) => Promise<unknown>;
};

/** A character must arrive before any subsequent command, including Undo. */
async function activate(
  fixture: Fixture,
  command: Command,
  first: (typeof FIRST)[number],
  together: boolean,
  key = ENTER,
) {
  using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
  await using mounted = await mount(fixture.source);
  await fixture.prepare(mounted.editor);
  await fixture.reach?.(command);
  using keys = recordKeys();
  // Keep the original arrow and astral character in the activation burst.
  const edit = first.name === "letter" ? [...ARROW_LEFT, ...typing("𝛼")] : [];
  const input = [...first.input, ...MID, ...edit];
  if (together) await batch([...key, ...input]);
  else {
    await batch(key);
    // This control only needs focus and selection to agree on consecutive
    // observations. Undo and dismissal separately exercise longer pauses.
    await settled(1);
    await batch(input);
  }
  const kind = placeKind();
  const count = first.name === "composition" ? 4 : 5;
  expect(keys.states).toHaveLength(count + edit.length / 2);
  const opened = keys.states[count - 1]!;
  const expectedField = FIELD_INPUTS.get(command.path.join(" › "));
  if (expectedField) expect(opened.split("|", 1)[0]).toBe(expectedField);
  const math = document.activeElement?.tagName === "MATH-FIELD";
  expect(["caret", "field"], opened).toContain(kind);
  expect(opened).toContain(first.text + "Mid");
  expect(opened).not.toContain(first.text.repeat(2) + "Mid");
  if (kind === "caret") expect(keys.caretText[count - 1], opened).toBe("Mid");
  if (math) expect(document.querySelector("[data-math-editor-admission=pending]")).toBeNull();
  if (edit.length && !math) expect(keys.states.at(-1)).toContain("qMi𝛼d");
  if (together) await batch([...ESCAPE, ...MID]);
  else {
    await batch(ESCAPE);
    await settled(1);
    await batch(MID);
  }
  expect(keys.states).toHaveLength(count + edit.length / 2 + 4);
  const left = keys.states.at(-1)!;
  // The caption returns to its listing.
  // All other exits return to the editor, even at the document boundary.
  const destination =
    command.path[0] === "Add code caption" ? "Code listing" : "Visual LaTeX document editor";
  expect(left.split("|")[0], left).toBe(destination);
  expect(left).toContain("Mid");
  if (destination === "Visual LaTeX document editor") {
    expect(placeKind()).toBe("caret");
    expect(keys.caretText.at(-1), left).toBe("Mid");
  }
  await act(() => {
    mounted.finish();
  });
  const source = mounted.shown.source;
  // Compare the published bytes as well as the live input. A correct field can
  // still publish to the wrong object, or have its edit refused.
  const text = first.name === "letter" ? "qMi𝛼d" : first.text + "Mid";
  const path = command.path.join(" › ");
  if (path === "Document › Title & authors › Add a title")
    expect(source).toContain(`\\title{${text}}`);
  if (path === "description list › Description item 1 body › Enter")
    expect(source).toContain(`\\item[${text}]`);
  if (path === "bibliography › a › Tab") expect(source).toContain(`Second.${text}`);
  if (path === "Insert › References › Footnote") expect(source).toContain(`\\footnote{${text}}Mid`);
  if (path === "Insert › Code block" || path === "Insert › Literal text") {
    const environment = path.endsWith("Code block") ? "lstlisting" : "verbatim";
    expect(source.split(`\\begin{${environment}}`)[1]?.split(`\\end{${environment}}`)[0]).toContain(
      text,
    );
  }
  if (path === "Add figure caption") expect(source).toContain(`\\caption{${text}}`);
  if (math && opened.startsWith("Display equation|\\begin{")) {
    expect(source).toContain("amsmath");
    // The field edits an aligned body inside the document's align* environment.
    const environment =
      path === "Math › Aligned equations" ? "align*" : opened.split("{")[1]!.split("}")[0]!;
    const body = source.split(`\\begin{${environment}}`)[1]?.split(`\\end{${environment}}`)[0];
    expect(body).toContain(first.name === "letter" ? "qMi" : "Mid");
  }
  return { kind, opened, left, source, states: keys.states };
}

// Every writing input gets the letter burst, including an arrow, astral edit and
// Escape. Also start with an astral key and an IME commit on each input path.
// Keep the source-specific checks in activate and the distinct exit targets.
const MENU_INPUTS = new Set([
  // Document caret, gap cursor, structured text, nested editor and dialogs.
  "Insert › Figure",
  "Insert › Theorems & proofs › Theorem",
  "Insert › Page break",
  "Insert › Table › Insert table with 1 column × 1 row",
  "Insert › Code block",
  "Insert › Literal text",
  "Insert › References › Citation",
  "Insert › References › Link",
  "Insert › References › Footnote",
  "Insert › Document blocks › Bibliography",
  "Insert › Document blocks › Verse",
  "Insert › Part",
  "Document › Title & authors › Add a title",
  "Document › Title & authors › Edit authors",
  "Document › References",
  "Document › Find & Replace",
  "Math › Inline math",
  "Math › Display math",
  "Math › Aligned equations",
  "Math › Matrix › Insert matrix with 1 column × 1 row",
  "Math › Brackets › Insert",
  "Math › Cases",
  "Math › Symbols & structures",
]);

const TOOL_INPUTS = new Set([
  // Tool commands restore the page, replace the table, or open a field.
  "Figure appearance › Alignment › Left",
  "Rows & columns › Delete table",
  "Appearance › Header row",
  "Rows & columns › Rows › Insert below",
  "Rows & columns › Columns › Move right",
  "Add figure caption",
  "Edit table caption",
  "Add algorithm caption",
  "Add code caption",
  "Edit text",
]);

const FIELD_INPUTS = new Map([
  // Existing neighbour, wrap in both directions, leave, append and single column.
  ["table › Table row 1 column 1 › Tab", "Table row 1 column 2"],
  ["table › Table row 1 column 1 › ArrowRight", "Table row 1 column 2"],
  ["table › Table row 1 column 1 › Shift+Tab", "Visual LaTeX document editor"],
  ["table › Table row 1 column 2 › Tab", "Table row 2 column 1"],
  ["table › Table row 2 column 1 › ArrowLeft", "Table row 1 column 2"],
  ["table › Table row 2 column 2 › Enter", "Table row 3 column 1"],
  ["one-column table › Table row 1 column 1 › Tab", "Table row 2 column 1"],
  ["description list › Description item 1 label › Enter", "Description item 1 body"],
  ["description list › Description item 1 body › Enter", "Description item 2 label"],
  ["bibliography › a › Tab", "b"],
  ["bibliography › a › Shift+Tab", "Visual LaTeX document editor"],
  ["bibliography › b › Tab", "Visual LaTeX document editor"],
  ["title › Document title › Tab", "Document author"],
  ["title › Document title › Shift+Tab", "Visual LaTeX document editor"],
  ["title › Document author › Enter", "Visual LaTeX document editor"],
]);

// The other moves: where the next text goes, and the source with "qMid" typed there.
const EDITOR = "Visual LaTeX document editor";
const TO_ROW_2 = "Table row 2 column 2";
const MOVES: Readonly<Record<string, readonly [place: string, from: string, to: string]>> = {
  "table › Table row 1 column 2 › ArrowLeft": ["Table row 1 column 1", "a &", "aqMid &"],
  "table › Table row 2 column 1 › ArrowRight": [TO_ROW_2, "& d", "& dqMid"],
  "table › Table row 2 column 1 › Tab": [TO_ROW_2, "& d", "& dqMid"],
  "table › Table row 2 column 2 › Shift+Tab": ["Table row 2 column 1", "c &", "cqMid &"],
  "one-column table › Table row 1 column 1 › Shift+Tab": [
    EDITOR,
    "\\begin{tabular}",
    "qMid\n\n\\begin{tabular}",
  ],
  "one-column table › Table row 1 column 1 › ArrowLeft": [
    EDITOR,
    "\\begin{tabular}",
    "qMid\n\n\\begin{tabular}",
  ],
  "one-column table › Table row 1 column 1 › ArrowRight": [
    "Table row 2 column 1",
    "a\n",
    "a\\\\\nqMid\\\\\n",
  ],
  "bibliography › a › ArrowLeft": [EDITOR, "Text.", "Text.qMid"],
  "bibliography › b › ArrowRight": [
    EDITOR,
    "\\end{thebibliography}",
    "\\end{thebibliography}\n\nqMid",
  ],
  "bibliography › b › Shift+Tab": ["a", "First.", "First.qMid"],
};

/** `source` with `text` typed below its last object. */
const atEnd = (source: string, text: string) =>
  source.replace("\n\\end{document}", `\n\n${text}\n\\end{document}`);

// Each command gets the normal test budget. Discover enabled actions on the real menus
// during collection, so a new item also has to place the very next input.
function check(
  fixture: Fixture,
  command: Command,
  name: string,
  expected: string | undefined,
  checkFirstInputs: boolean,
  key = ENTER,
) {
  it(name, async () => {
    const focused = await activate(fixture, command, FIRST[0]!, false, key);
    if (expected) expect(focused.kind).toBe(expected);
    const move = MOVES[name];
    if (move) {
      const [place, from, to] = move;
      expect(focused.opened.split("|")[0]).toBe(place);
      // "Mid" follows the astral edit in the document, or goes below the object it left.
      expect(focused.source).toBe(
        place === EDITOR
          ? fixture.source.replace(from, to.replace("qMid", "qMi𝛼Midd"))
          : atEnd(fixture.source.replace(from, to.replace("qMid", "qMi𝛼d")), "Mid"),
      );
    }
    expect(await activate(fixture, command, FIRST[0]!, true, key)).toEqual(focused);
    if (checkFirstInputs) {
      for (const first of FIRST.slice(1)) {
        const together = await activate(fixture, command, first, true, key);
        expect(together.kind).toBe(focused.kind);
      }
    }
  });
}

const NO_FIELD = new Set([
  "Insert › Document blocks › Abstract",
  "Insert › Document blocks › Table of contents",
  "Insert › Figure",
  "Insert › Left-aligned text",
  "Insert › Page break",
  "Insert › Right-aligned text",
  ...[
    "Claim",
    "Corollary",
    "Definition",
    "Example",
    "Lemma",
    "Proof",
    "Proposition",
    "Remark",
    "Theorem",
  ].map((name) => "Insert › Theorems & proofs › " + name),
]);

// One menu entry maps each of these to the same command as Theorem, with its environment's name.
// Proof draws its title in another place, so it keeps its own case.
const LIKE_THEOREM = new Set(
  ["Claim", "Corollary", "Definition", "Example", "Lemma", "Proposition", "Remark"].map(
    (name) => "Insert › Theorems & proofs › " + name,
  ),
);

describe("writing menu commands", async () => {
  const seen = new Set<string>();
  for (const [source, menus] of [
    [PLAIN, ["Insert", "Math", "Document"]],
    [TITLED, ["Document"]],
  ] as const) {
    for (const menu of menus) {
      using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
      await using mounted = await mount(source);
      await atCaret(mounted.editor);
      const commands = await walkMenu(menu);
      expect(commands.length).toBeGreaterThan(0);
      for (const command of commands) {
        const name = command.path.join(" › ");
        if (seen.has(name)) continue;
        seen.add(name);
        if (LIKE_THEOREM.has(name)) continue;
        check(
          { source, prepare: atCaret, reach: (found) => reachMenuItem(found.path) },
          command,
          name,
          NO_FIELD.has(name) ? "caret" : "field",
          MENU_INPUTS.has(name),
        );
      }
    }
  }
  expect([...NO_FIELD, ...MENU_INPUTS].filter((name) => !seen.has(name))).toEqual([]);
});

/** Selects the object the tools belong to. */
const selecting = (type?: string) => (editor: Editor) => selectNode(editor, type);

const TOOL_FIXTURES = [
  {
    object: "figure",
    source: document_(
      "\\usepackage{graphicx}\n",
      "Before.\n\n\\begin{figure}\\includegraphics{f}\\caption{Cap}\\end{figure}",
    ),
    prepare: selecting(),
  },
  {
    object: "figure without a caption",
    source: document_(
      "\\usepackage{graphicx}\n",
      "Before.\n\n\\begin{figure}\\includegraphics{f}\\end{figure}",
    ),
    prepare: selecting(),
  },
  {
    object: "table",
    source: document_(
      "",
      "Before.\n\n\\begin{table}\\centering\n\\begin{tabular}{ll}\na & b \\\\\nc & d\n\\end{tabular}\n\\caption{T}\n\\end{table}",
    ),
    prepare: selecting(),
  },
  {
    object: "code listing",
    source: document_(
      "\\usepackage{listings}\n",
      "Before.\n\n\\begin{lstlisting}\nx = 1\n\\end{lstlisting}",
    ),
    prepare: selecting(),
  },
  {
    object: "table without a caption",
    source: document_(
      "",
      "Before.\n\n\\begin{table}\\begin{tabular}{l}a\\end{tabular}\\end{table}",
    ),
    prepare: selecting(),
  },
  {
    object: "algorithm",
    source: document_(
      "\\usepackage{algorithm}\n\\usepackage{algpseudocode}\n",
      "Before.\n\n\\begin{algorithm}\n\\begin{algorithmic}\n\\State x\n\\end{algorithmic}\n\\end{algorithm}",
    ),
    prepare: selecting(),
  },
  {
    object: "footnote",
    source: document_("", "Before\\footnote{note} text."),
    prepare: selecting("latexInlineCommand"),
  },
];

/** Every enabled tool of the selected object, and every item of the menus its tools open. */
async function walkTools(menus: boolean): Promise<Command[]> {
  const found: Command[] = [];
  await vi.waitFor(() => expect(toolButtons().length).toBeGreaterThan(0));
  for (const name of toolButtons().map(nameOf)) {
    const button = await toolButton(name);
    if (button.getAttribute("aria-haspopup") === "menu") {
      if (menus)
        found.push(
          ...(await walkMenu(name, () => userEvent.click(page.elementLocator(button), ACTION))),
        );
    } else found.push({ path: [name] });
  }
  return found;
}

const TOOL_CARET = new Set([
  "Figure appearance › Width › Apply",
  "Figure appearance › Alignment › Left",
  "Figure appearance › Caption position › Above",
  "Figure appearance › Placement › Automatic",
  "Figure appearance › Delete figure",
  "Rows & columns › Delete table",
  "Appearance › Rules › Simple",
  "Appearance › Width › Fit content",
  "Appearance › Header row",
  "Appearance › Column › Apply",
  "Appearance › Borders › Add above",
  "Appearance › Borders › Add below",
  "Appearance › Borders › Remove above",
  "Appearance › Borders › Remove below",
  "Appearance › Layout › Caption position › Above",
  "Appearance › Layout › Caption position › Below",
  "Appearance › Layout › Placement › Automatic",
  "Appearance › Layout › Multipage",
]);

describe("object tools", async () => {
  const seen = new Set<string>();
  for (const { object, source, prepare } of TOOL_FIXTURES) {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(source);
    await prepare(mounted.editor);
    const commands = await walkTools(object === "figure" || object === "table");
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      const path = command.path.join(" › ");
      if (seen.has(path)) continue;
      seen.add(path);
      const noField = TOOL_CARET.has(path);
      check(
        { source, prepare, reach: reachTool },
        command,
        object + " › " + path,
        noField ? "caret" : "field",
        TOOL_INPUTS.has(path),
      );
    }
  }
  expect([...TOOL_CARET, ...TOOL_INPUTS].filter((name) => !seen.has(name))).toEqual([]);
});

/** The text fields of the page's objects, in document order. */
const objectFields = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      ".scient-latex-visual-document :is(textarea, input, math-field, [contenteditable=true])",
    ),
  ].filter(
    (field) =>
      !field.matches(".scient-latex-visual-document") &&
      !(field as HTMLInputElement).disabled &&
      !field.parentElement?.closest("[contenteditable=true]:not(.scient-latex-visual-document)") &&
      field.getClientRects().length > 0,
  );

/** Puts the caret on the requested edge of the object field at `index`. */
async function caretAtEnd(editor: Editor, index: number, start = false) {
  const field = objectFields()[index] as HTMLElement & { editor?: Editor };
  await act(() => {
    if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    } else if (field.editor) {
      field.editor.commands.setTextSelection(start ? 1 : field.editor.state.doc.content.size - 1);
      field.editor.view.focus();
    } else field.focus();
  });
}

const FIELD_KEYS: Record<string, CdpInput[]> = {
  Tab: TAB,
  "Shift+Tab": SHIFT_TAB,
  Enter: ENTER,
  ArrowLeft: ARROW_LEFT,
  ArrowRight: ARROW_RIGHT,
};

const KEY_FIXTURES = [
  {
    object: "table",
    source: document_("", "\\begin{tabular}{ll}\na & b \\\\\nc & d\n\\end{tabular}"),
  },
  {
    object: "one-column table",
    source: document_("", "\\begin{tabular}{l}\na\n\\end{tabular}"),
  },
  {
    object: "description list",
    source: document_("", "\\begin{description}\n\\item[Term] Body\n\\end{description}"),
  },
  {
    object: "bibliography",
    source: document_(
      "",
      "Text.\n\n\\begin{thebibliography}{9}\n\\bibitem{a} First.\n\\bibitem{b} Second.\n\\end{thebibliography}",
    ),
  },
  {
    object: "title",
    source: document_("\\title{Lines}\n\\author{Ada}\n", "\\maketitle\nBefore text after."),
  },
];

describe("moving between fields", async () => {
  const seen = new Set<string>();
  for (const { object, source } of KEY_FIXTURES) {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using _mounted = await mount(source);
    const fields = objectFields();
    expect(fields.length).toBeGreaterThan(0);
    for (const [index, field] of fields.entries()) {
      const bindings =
        object === "description list" ? "description" : object === "title" ? "title" : "inline";
      const names = Object.keys(latexFieldNavigation[bindings]);
      for (const name of names) {
        expect(FIELD_KEYS[name], name).toBeDefined();
        const command = { path: [object, field.getAttribute("aria-label") ?? String(index), name] };
        const path = command.path.join(" › ");
        // One branch of an inline field moves for Enter as for Tab, which runs in every field;
        // Enter's own run is where FIELD_INPUTS pins it. An arrow that is not handled moves as
        // the browser does, which differs by place, so arrows run in every field too.
        if (bindings === "inline" && name === "Enter" && !FIELD_INPUTS.has(path)) continue;
        seen.add(path);
        check(
          { source, prepare: (editor) => caretAtEnd(editor, index, name === "ArrowLeft") },
          command,
          path,
          undefined,
          FIELD_INPUTS.has(path),
          FIELD_KEYS[name]!,
        );
      }
    }
  }
  const named = [...FIELD_INPUTS.keys(), ...Object.keys(MOVES)];
  expect(named.filter((path) => !seen.has(path))).toEqual([]);
});

// What commands that only land like another one save: a wrong argument to a shared handler
// would still place the next text as the cases above ask.
describe("what a command saves", () => {
  /** Types "qMid" at once after the command, then Escape and "Mid". */
  async function once(source: string, reach: (editor: Editor) => Promise<unknown>) {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(source);
    await reach(mounted.editor);
    using keys = recordKeys();
    await batch([...ENTER, ...typing("q"), ...MID]);
    const typed = keys.states.at(-1)!;
    expect(typed.split("qMid"), typed).toHaveLength(2);
    const kind = placeKind();
    if (kind === "caret") expect(keys.caretText.at(-1), typed).toBe("Mid");
    await batch([...ESCAPE, ...MID]);
    const left = keys.states.at(-1)!;
    expect(left.split("|")[0], left).toBe(EDITOR);
    expect(placeKind()).toBe("caret");
    expect(keys.caretText.at(-1), left).toBe("Mid");
    await act(() => {
      mounted.finish();
    });
    return { kind, place: typed.split("|")[0]!, source: mounted.shown.source };
  }

  const FIGURE = document_(
    "\\usepackage{graphicx}\n",
    "Before.\n\n\\begin{figure}[t]\n\\centering\n\\includegraphics[width=0.5\\linewidth]{f}\n\\caption{Cap}\n\\end{figure}",
  );
  const TABLE = document_(
    "",
    "Before.\n\n\\begin{table}[t]\\centering\n\\caption{T}\n\\begin{tabular}{ll}\n\\hline\na & b \\\\\nc & d\n\\end{tabular}\n\\end{table}",
  );
  // Each tool's change to its source, and the place the next text goes to when it is a field.
  const TOOLS: Readonly<
    Record<string, readonly [source: string, from: string, to: string, place?: string]>
  > = {
    "Figure appearance › Caption position › Above": [
      FIGURE,
      "\\includegraphics[width=0.5\\linewidth]{f}\n\\caption{Cap}",
      "\\caption{Cap}\n\\includegraphics[width=0.5\\linewidth]{f}",
    ],
    "Figure appearance › Placement › Automatic": [FIGURE, "{figure}[t]", "{figure}"],
    "Rows & columns › Rows › Insert above": [
      TABLE,
      "a & b",
      " qMid& \\\\\na & b",
      "Table row 1 column 1",
    ],
    "Rows & columns › Columns › Insert left": [
      TABLE,
      "{ll}\n\\hline\na & b \\\\\nc & d",
      "{lll}\n\\hline\nqMid& a & b \\\\\n& c & d",
      "Table row 1 column 1",
    ],
    "Appearance › Borders › Add above": [
      TABLE.replace("\\hline\n", ""),
      "{ll}\n",
      "{ll}\n\\cline{1-1}\n",
    ],
    "Appearance › Borders › Add below": [TABLE, "b \\\\\n", "b \\\\\n\\cline{1-1}\n"],
    "Appearance › Borders › Remove above": [TABLE, "\\hline", "\\cline{2-2}"],
    "Appearance › Layout › Caption position › Below": [
      TABLE,
      TABLE.slice(TABLE.indexOf("\\caption"), TABLE.indexOf("\\end{table}")),
      "\n\\begin{tabular}{ll}\n\\hline\na & b \\\\\nc & d\n\\end{tabular}\n\\caption{T}\n\n",
    ],
    "Appearance › Layout › Placement › Automatic": [TABLE, "{table}[t]", "{table}[htbp]"],
  };
  it.for(Object.entries(TOOLS))("%s", async ([name, [source, from, to, place]]) => {
    const path = name.split(" › ");
    const result = await once(source, async (editor) => {
      await selectNode(editor);
      await reachTool({ path });
    });
    expect(result).toEqual({
      kind: place ? "field" : "caret",
      place: place ?? EDITOR,
      source: atEnd(source.replace(from, to), place ? "Mid" : "qMidMid"),
    });
  });
  it("Insert › Right-aligned text", async () => {
    const result = await once(PLAIN, async (editor) => {
      await atCaret(editor);
      await reachMenuItem(["Insert", "Right-aligned text"]);
    });
    expect(result).toEqual({
      kind: "caret",
      place: EDITOR,
      source: PLAIN.replace(
        " text",
        "\n\n\\begin{flushright}\n\nqMidMid\\end{flushright}\n\n text",
      ),
    });
  });
});

describe("an object selected from the keyboard", () => {
  const FIGURE = "\\begin{figure}[t]\n\\includegraphics{f}\n\\caption{Cap}\n\\end{figure}";
  const TABLE =
    "\\begin{table}[t]\n\\caption{T}\n\\begin{tabular}{ll}\na & b\n\\end{tabular}\n\\end{table}";
  const select = async (editor: Editor) => {
    await atCaret(editor);
    await batch(press("ArrowDown", "ArrowDown", 40));
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  };
  const place = async (path: readonly string[]) => {
    const button = await toolButton(path[0]!);
    await reachMenuItem(path, async () => {
      button.focus();
      await batch(ENTER);
    });
    await batch(ENTER);
  };
  it.each([
    ["figure", FIGURE, ["Figure appearance", "Placement"], "After.", "qAfter."],
    ["table", TABLE, ["Appearance", "Layout", "Placement"], "After.", "qAfter."],
    ["figure before a table", FIGURE, ["Figure appearance", "Placement"], TABLE, `q\n\n${TABLE}`],
  ])("is kept by a letter typed after its tool (%s)", async (_name, block, path, next, typed) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const source = document_(
      "\\usepackage{graphicx}\n",
      `Before.\n\n${block}\n\n${next}${next === "After." ? "" : "\n\nAfter."}`,
    );
    await using mounted = await mount(source);
    await select(mounted.editor);
    await place([...path, "Bottom"]);
    const placed = source.replace(block, block.replace("[t]", "[b]"));
    await expect.poll(() => mounted.shown.source).toBe(placed);
    expect(placeKind()).toBe("caret");
    await batch(typing("q"));
    await expect.poll(() => mounted.shown.source).not.toBe(placed);
    expect(mounted.shown.source).toBe(
      placed
        .replace(`\\end{figure}\n\n${next}`, `\\end{figure}\n\n${typed}`)
        .replace(
          `\\end{table}\n\nAfter.`,
          block === TABLE ? `\\end{table}\n\n${typed}` : "\\end{table}\n\nAfter.",
        ),
    );
    await batch(UNDO);
    await expect.poll(() => mounted.shown.source).toBe(placed);
    // One arrow selects the object again for its next tool, and each tool is one undo step.
    await batch(ARROW_LEFT);
    expect(mounted.editor.state.selection).toBeInstanceOf(NodeSelection);
    await place([...path, "Automatic"]);
    await expect.poll(() => mounted.shown.source).not.toBe(placed);
    await batch(UNDO);
    await expect.poll(() => mounted.shown.source).toBe(placed);
    await batch(UNDO);
    await expect.poll(() => mounted.shown.source).toBe(source);
  });

  it("leaves the next object selected when its tool deletes it", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const source = document_(
      "\\usepackage{graphicx}\n",
      `Before.\n\n${FIGURE}\n\n${TABLE}\n\nAfter.`,
    );
    await using mounted = await mount(source);
    await select(mounted.editor);
    const { from } = mounted.editor.state.selection;
    await place(["Figure appearance", "Delete figure"]);
    await expect.poll(() => mounted.shown.source).not.toContain("figure}");
    await settled();
    expect(mounted.shown.source).toContain(TABLE);
    expect(mounted.editor.state.selection).toBeInstanceOf(NodeSelection);
    expect(mounted.editor.state.selection.from).toBe(from);
  });

  it.each([
    ["Abstract", "\\begin{abstract}\nShort.\n\\end{abstract}"],
    ["Table of contents", "\\tableofcontents"],
    ["Bibliography", "\\begin{thebibliography}{9}\n\\bibitem{a} First.\n\\end{thebibliography}"],
  ])("stays selected when Insert only visits it (%s)", async (item, block) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const source = document_("", `Before.\n\n${block}\n\nAfter.`);
    await using mounted = await mount(source);
    await atCaret(mounted.editor);
    // The second visit starts with the block selected.
    for (const visit of ["first", "second"]) {
      await reachMenuItem(["Insert", "Document blocks", item]);
      await batch(ENTER);
      await settled();
      const { selection } = mounted.editor.state;
      expect(selection, visit).toBeInstanceOf(NodeSelection);
      expect(selection.from, visit).toBe("Before.".length + 2);
    }
    expect(mounted.shown.source).toBe(source);
  });
});

it("keeps the same first author and its caret across publication", async () => {
  using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
  await using mounted = await mount(TITLED);
  await reachMenuItem(["Document", "Title & authors", "Edit authors"]);
  await batch([...ENTER, ...typing("q")]);
  const author = document.activeElement;
  expect(author?.getAttribute("aria-label")).toBe("Document author");
  await expect.poll(() => mounted.shown.source).toContain("\\author{q}");
  expect(document.activeElement).toBe(author);
  await batch(MID);
  await expect.poll(() => mounted.shown.source).toContain("\\author{qMid}");
  expect(document.activeElement).toBe(author);
});

// A command is one undo step and the typing after it another, however soon the typing came.
describe("Undo after a command and typing", () => {
  const COMMANDS = [
    ["Insert", "References", "Footnote"],
    ["Insert", "Theorems & proofs", "Theorem"],
    ["Insert", "Table", "Insert table with 1 column × 1 row"],
    ["Math", "Matrix", "Insert matrix with 1 column × 1 row"],
    ["Insert", "Code block"],
  ];

  async function undoSteps(path: readonly string[], paused: boolean) {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(PLAIN);
    await atCaret(mounted.editor);
    await reachMenuItem(path);
    using zs = countKeyups("z");
    let command: string | null = null;
    if (paused) {
      await batch(ENTER);
      await settled();
      await expect.poll(() => mounted.shown.source).not.toBe(PLAIN);
      command = mounted.shown.source;
      await batch(typing("qMid"));
      await expect.poll(() => mounted.shown.source).toMatch(/qMid/u);

      await batch(UNDO);
    } else await batch([...ENTER, ...typing("qMid"), ...UNDO]);
    await expect.poll(() => zs.count).toBe(1);
    await settled();
    await expect.poll(() => mounted.shown.source).not.toMatch(/qMid/u);
    const once = mounted.shown.source;
    await batch(UNDO);
    await expect.poll(() => zs.count).toBe(2);
    await expect.poll(() => mounted.shown.source).toBe(PLAIN);
    return { command, once };
  }

  it.for(COMMANDS.map((path) => ({ path, name: path.join(" › ") })))(
    "undoes the typing, then the command ($name)",
    async ({ path }) => {
      const paused = await undoSteps(path, true);
      expect(paused.once).toBe(paused.command);
      const together = await undoSteps(path, false);
      expect(together.once).toBe(paused.command);
    },
  );
});

// A dialog left by a press on another control leaves focus, and the next keys, there; the
// insertion point the dialog saved is not restored.
describe("a dialog left by a press elsewhere", () => {
  const DIALOGS = [
    ["Insert", "References", "Citation"],
    ["Insert", "References", "Cross-reference"],
    ["Insert", "References", "Link"],
    ["Insert", "Document blocks", "Bibliography"],
    ["Document", "Keyboard shortcuts"],
  ];
  it.for(DIALOGS.map((path) => ({ path, name: path.join(" › ") })))(
    "keeps focus where the press went ($name)",
    async ({ path }) => {
      using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
      await using mounted = await mount(PLAIN);
      await atCaret(mounted.editor);
      await reachMenuItem(path);
      await batch(ENTER);
      await settled();
      expect(placeKind()).toBe("field");
      const outside = document.createElement("input");
      outside.setAttribute("aria-label", "Outside");
      outside.style.cssText = "position:fixed;left:4px;bottom:4px;width:120px;z-index:2147483647";
      document.body.append(outside);
      try {
        const box = outside.getBoundingClientRect();
        await batch([...click(box.left + 10, box.top + box.height / 2), ...typing("Mid")]);
        await expect.poll(() => outside.value).toBe("Mid");
        await settled();
        expect(document.activeElement).toBe(outside);
        expect(mounted.shown.source).toBe(PLAIN);
      } finally {
        outside.remove();
      }
    },
  );
});

describe("Enter and Tab in a table cell", () => {
  const TABLE = document_("", "\\begin{tabular}{ll}\na & b \\\\\nc & d\n\\end{tabular}");
  const MOVES = [ENTER, typing("x"), TAB, typing("y"), TAB, typing("z")];

  async function move(together: boolean) {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(TABLE);
    await act(() => {
      const field = document.querySelector<HTMLElement & { editor?: Editor }>(
        '[data-table-cell="0-1"]',
      )!.editor!;
      field.commands.setTextSelection(field.state.doc.content.size - 1);
      field.view.focus();
    });
    using keys = recordKeys();
    if (together) await batch(MOVES.flat());
    else
      for (const [index, key] of MOVES.entries()) {
        await batch(key);
        await expect.poll(() => keys.states.length).toBe(index + 1);
      }
    await expect.poll(() => mounted.shown.source).toMatch(/z/u);
    return { states: [...keys.states], source: mounted.shown.source };
  }

  it("keep the block typing goes to rendered, the cell's and not the caret's", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(
      document_("", "Before.\n\n\\begin{tabular}{l}\na\n\\end{tabular}"),
    );
    const marked = () => document.querySelector("[data-latex-caret]");
    await act(() => {
      mounted.editor.commands.setTextSelection(2);
      mounted.editor.view.focus();
    });
    expect(marked()?.textContent).toBe("Before.");
    const cell = document.querySelector<HTMLElement & { editor?: Editor }>(
      '[data-table-cell="0-0"]',
    )!;
    await act(() => cell.editor!.view.focus());
    expect(marked()?.contains(cell)).toBe(true);
    await act(() => mounted.editor.view.focus());
    expect(marked()?.textContent).toBe("Before.");
  });

  it("adds a row from the last cell of a one-column table without a final row break", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(document_("", "\\begin{tabular}{l}\na\n\\end{tabular}"));
    await caretAtEnd(mounted.editor, 0);
    await batch([...TAB, ...MID]);
    await expect.poll(() => mounted.shown.source).toMatch(/\{l\}\na\\\\\nMid\\\\\n\\end/u);
  });

  it("reach the next cell, and a new row's, in the task of the key", async () => {
    const typed = await move(false);
    const together = await move(true);
    expect(typed.source).toMatch(/a & b \\\\\s*cx & dy\s*\\\\\s*z/u);
    expect(together.states).toEqual(typed.states);
    expect(together.source).toBe(typed.source);
  });
});

describe("Up and Down in a table cell", () => {
  const DOWN = press("ArrowDown", "ArrowDown", 40);
  const UP = press("ArrowUp", "ArrowUp", 38);
  const END = press("End", "End", 35);
  const cell = (at: string) =>
    document.querySelector<HTMLElement & { editor?: Editor }>(`[data-table-cell="${at}"]`)!;
  async function caretIn(at: string, end = false) {
    const field = cell(at).editor!;
    await act(() => {
      field.commands.setTextSelection(end ? field.state.doc.content.size - 1 : 1);
      field.view.focus();
    });
  }
  /** Sends `keys` at once, as a fast typist's reach the page: where each keyup found the caret. */
  async function rapidly(keys: readonly CdpInput[][]) {
    using recorded = recordKeys();
    await batch(keys.flat());
    await expect.poll(() => recorded.states.length).toBe(keys.length);
    await settled();
    return [...recorded.states];
  }

  it("keep the column past merged, covered and locked cells, and leave at the edges", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const SOURCE = document_(
      "\\usepackage{multirow}\n",
      "Before.\n\n\\begin{tabular}{lll}\n\\multicolumn{2}{l}{wide} & c \\\\\n\\multirow{2}{*}{m} & e & \\unsupported{x} \\\\\n & h & i \\\\\nj & k & l\n\\end{tabular}\n\nAfter.",
    );
    await using mounted = await mount(SOURCE);
    await caretIn("0-2");
    // Past the locked cell below "c", then out below the table. "Y" follows the caret's x.
    expect(await rapidly([DOWN, typing("X"), DOWN, typing("Y"), DOWN, typing("Z")])).toEqual([
      "Table row 3 column 3|i|0",
      "Table row 3 column 3|Xi|1",
      "Table row 4 column 3|l|1",
      "Table row 4 column 3|lY|2",
      "Visual LaTeX document editor|Before.widecme\\unsupported{x}hXijklYAfter.|0",
      "Visual LaTeX document editor|Before.widecme\\unsupported{x}hXijklYZAfter.|1",
    ]);
    await caretIn("3-0");
    // Past the row the multirow cell covers into its owner, then the multicolumn cell's owner.
    expect(await rapidly([UP, UP, typing("Q"), UP, typing("R")])).toEqual([
      "Table row 2 column 1|m|0",
      "Table row 1 column 1|wide|0",
      "Table row 1 column 1|Qwide|1",
      "Visual LaTeX document editor|Before.Qwidecme\\unsupported{x}hXijklYZAfter.|7",
      "Visual LaTeX document editor|Before.RQwidecme\\unsupported{x}hXijklYZAfter.|8",
    ]);
    expect(mounted.shown.source).toBe(
      SOURCE.replace("Before.", "Before.R")
        .replace("{wide}", "{Qwide}")
        .replace("& i \\\\", "& Xi \\\\")
        .replace("& l\n", "& lY\n")
        .replace("After.", "ZAfter."),
    );
    // History groups typing by time: five one-letter edits are at most five steps.
    await batch(Array.from({ length: 10 }, () => UNDO).flat());
    await expect.poll(() => mounted.shown.source).toBe(SOURCE);
    // Text an input method commits is the cell's before Down leaves it.
    await caretIn("1-1", true);
    using recorded = recordKeys();
    await batch([...composing("ü"), ...DOWN, ...typing("V")]);
    await expect
      .poll(() => recorded.states)
      .toEqual(["Table row 3 column 2|h|1", "Table row 3 column 2|hV|2"]);
    await expect
      .poll(() => mounted.shown.source)
      .toBe(SOURCE.replace("& e &", "& eü &").replace("& h &", "& hV &"));
  });

  it("move line by line inside a wrapped cell and leave it only from its first or last line", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const SOURCE = document_(
      "",
      "\\begin{tabular}{p{1.5cm}l}\ntop & r \\\\\none two three four five six & s \\\\\nbottom & t\n\\end{tabular}",
    );
    await using mounted = await mount(SOURCE);
    const text = cell("1-0").querySelector("p")!.firstChild!;
    const range = document.createRange();
    const tops = Array.from(text.textContent!, (_, at) => {
      range.setStart(text, at);
      range.setEnd(text, at + 1);
      return range.getBoundingClientRect().top;
    });
    const starts = tops.flatMap((top, at) => (at === 0 || top > tops[at - 1]! + 1 ? [at] : []));
    expect(starts.length).toBeGreaterThan(2);
    const lineOf = (at: number) => starts.findLastIndex((start) => start <= at);
    const shown = (state: string) => {
      const [place, content, at] = state.split("|");
      return place === "Table row 2 column 1" && content === "one two three four five six"
        ? `line ${lineOf(Number(at))}`
        : `${place}|${content}`;
    };
    // A second column: the browser's own Down reaches the cell to the right.
    // From the end of "top", so no key puts the caret at a field's start, where ProseMirror
    // takes a caret in the first 200 ms after focus for the browser's reset and puts it back.
    await caretIn("0-0", true);
    const lines = starts.map((_, line) => `line ${line}`);
    const ups = starts.map(() => UP);
    const states = await rapidly([...starts.map(() => DOWN), DOWN, UP, ...ups, END, typing("C")]);
    expect(states.map(shown)).toEqual([
      ...lines,
      "Table row 3 column 1|bottom",
      ...[...lines].reverse(),
      "Table row 1 column 1|top",
      "Table row 1 column 1|top",
      "Table row 1 column 1|topC",
    ]);
    expect(mounted.shown.source).toBe(SOURCE.replace("top &", "topC &"));
  });
});

describe("a command whose field cannot open", () => {
  it("is not offered: a caption kept as source, a note across paragraphs", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(
      document_(
        "\\usepackage{graphicx}\n",
        "One.\n\nTwo.\n\n\\begin{figure}\\includegraphics{f}\\caption{Beta% kept\nnext}\\end{figure}",
      ),
    );
    await selectNode(mounted.editor);
    await expect
      .element(page.getByRole("button", { name: "Edit figure caption", exact: true }))
      .toBeDisabled();
    await act(() => {
      mounted.editor.commands.setTextSelection({ from: 2, to: 8 });
      mounted.editor.view.focus();
    });
    await userEvent.click(page.getByRole("button", { name: "Insert", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "References" }));
    await expect
      .element(page.getByRole("menuitem", { name: /^Footnote/u }))
      .toHaveAttribute("aria-disabled", "true");
  });
});
