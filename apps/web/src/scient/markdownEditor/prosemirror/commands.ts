import { msg } from "gt-react";
import {
  chainCommands,
  exitCode,
  lift,
  setBlockType,
  toggleMark,
  wrapIn,
} from "prosemirror-commands";
import type { Attrs, MarkType, Node as ProseMirrorNode, NodeType } from "prosemirror-model";
import { liftListItem, wrapInList } from "prosemirror-schema-list";
import { scientMarkdownHistoryIntentKey } from "./historyIntent";
import { closeHistory, redo, undo } from "prosemirror-history";
import {
  NodeSelection,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
  type Transaction,
} from "prosemirror-state";
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  isInTable,
  selectedRect,
} from "prosemirror-tables";

import type { MessageResolver } from "~/i18n/messages";

import { CODE_FREE_MARKS, scientMarkdownSchema } from "./schema";
import { selectMarkdownTable } from "./tables";
import { nextScientMarkdownFootnoteLabel } from "../footnotes";
import { WRITING_COMMAND_LABELS } from "../../writing/commandNames";
import { type FontRun, steppedFontSize, steppedRuns, wordAround } from "../../writing/fontTarget";
import { catalogueFont, normalizeFontSize } from "@scientfactory/scient-markdown";
import {
  canWriteMarkdownDocumentFont,
  readMarkdownDocumentFont,
  writeMarkdownDocumentFont,
  type MarkdownDocumentFont,
} from "../documentFont";

export type ScientMarkdownCommand =
  | "add-column-after"
  | "add-column-before"
  | "add-row-after"
  | "add-row-before"
  | "align-column-center"
  | "align-column-default"
  | "align-column-left"
  | "align-column-right"
  | "blockquote"
  | "bold"
  | "bullet-list"
  | "code-block"
  | "delete-column"
  | "delete-row"
  | "delete-table"
  | "direction-auto"
  | "direction-ltr"
  | "direction-rtl"
  | "display-math"
  | "footnote"
  | `font-family-${string}`
  | `font-size-${number}`
  | "font-size-default"
  | "clear-formatting"
  | "hard-break"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "heading-4"
  | "heading-5"
  | "heading-6"
  | "horizontal-rule"
  | "image"
  | "inline-code"
  | "italic"
  | "list-none"
  | "merge-cells"
  | "ordered-list"
  | "paragraph"
  | "redo"
  | "result"
  | "select-table"
  | "split-cell"
  | "small-caps"
  | "strike"
  | "subscript"
  | "superscript"
  | "table"
  | "task-list"
  | "toggle-header-cell"
  | "underline"
  | "undo"
  | "wiki-link";

export interface ScientSlashCommandItem {
  readonly command: ScientMarkdownCommand;
  readonly keywords: string;
  /** A `msg()` string: resolve it where it shows. */
  readonly label: string;
}

export interface ScientMarkdownTableDimensions {
  readonly columns: number;
  readonly rows: number;
}

export const DEFAULT_SCIENT_MARKDOWN_TABLE_DIMENSIONS = {
  columns: 3,
  rows: 3,
} as const satisfies ScientMarkdownTableDimensions;

export const MAX_SCIENT_MARKDOWN_TABLE_INSERT_DIMENSION = 15;

const SCIENT_MARKDOWN_SLASH_COMMANDS: ReadonlyArray<ScientSlashCommandItem> = [
  { command: "paragraph", label: WRITING_COMMAND_LABELS.text, keywords: "paragraph body" },
  { command: "heading-1", label: msg("Heading 1"), keywords: "title h1" },
  { command: "heading-2", label: msg("Heading 2"), keywords: "section h2" },
  { command: "heading-3", label: msg("Heading 3"), keywords: "subsection h3" },
  {
    command: "bullet-list",
    label: WRITING_COMMAND_LABELS.bulletList,
    keywords: "unordered bullets bulleted",
  },
  {
    command: "ordered-list",
    label: WRITING_COMMAND_LABELS.numberedList,
    keywords: "ordered numbers",
  },
  { command: "task-list", label: msg("Task list"), keywords: "todo checkbox check" },
  { command: "blockquote", label: WRITING_COMMAND_LABELS.quote, keywords: "blockquote citation" },
  { command: "code-block", label: msg("Code block"), keywords: "fence programming" },
  { command: "display-math", label: msg("Equation"), keywords: "math tex latex formula" },
  { command: "footnote", label: msg("Footnote"), keywords: "note reference source" },
  { command: "table", label: msg("Table"), keywords: "grid cells data" },
  { command: "image", label: msg("Image"), keywords: "figure photo asset media" },
  {
    command: "result",
    label: msg("Result"),
    keywords: "linked value number figure analysis compute run",
  },
  { command: "wiki-link", label: msg("Wiki link"), keywords: "note internal link" },
  { command: "horizontal-rule", label: msg("Divider"), keywords: "rule separator" },
];

function requiredNodeType(name: string): NodeType {
  const type = scientMarkdownSchema.nodes[name];
  if (!type) throw new Error(`Scient Markdown schema is missing '${name}'.`);
  return type;
}

function requiredMarkType(name: string): MarkType {
  const type = scientMarkdownSchema.marks[name];
  if (!type) throw new Error(`Scient Markdown schema is missing '${name}'.`);
  return type;
}

function insertNode(node: ProseMirrorNode): Command {
  return (state, dispatch) => {
    // A block cannot be represented inside an inline-only GFM table cell.
    // Refuse the command instead of letting replaceSelectionWith split the
    // table and move the block outside it.
    if (node.isBlock && isInTable(state)) return false;
    if (dispatch) dispatch(state.tr.replaceSelectionWith(node).scrollIntoView());
    return true;
  };
}

function insertFootnote(): Command {
  return (state, dispatch) => {
    const { selection } = state;
    if (!selection.$to.parent.inlineContent) return false;

    const label = nextScientMarkdownFootnoteLabel(state.doc);
    const reference = requiredNodeType("footnote_reference").create({ label });
    const definition = requiredNodeType("footnote_definition").create({
      label,
      source: `[^${label}]: `,
    });
    if (!reference || !definition) return false;

    if (dispatch) {
      let transaction = state.tr.setSelection(TextSelection.create(state.doc, selection.to));
      transaction = transaction.replaceSelectionWith(reference);
      const definitionPosition = transaction.doc.content.size;
      transaction = transaction
        .insert(definitionPosition, definition)
        .setSelection(NodeSelection.create(transaction.doc, definitionPosition))
        .scrollIntoView();
      dispatch(transaction);
    }
    return true;
  };
}

const insertMarkdownHardBreak = chainCommands(
  exitCode,
  insertNode(requiredNodeType("hard_break").create()),
);

function validTableInsertDimension(value: number): boolean {
  return (
    Number.isInteger(value) && value >= 1 && value <= MAX_SCIENT_MARKDOWN_TABLE_INSERT_DIMENSION
  );
}

function createTable(dimensions: ScientMarkdownTableDimensions): ProseMirrorNode | null {
  if (
    !validTableInsertDimension(dimensions.rows) ||
    !validTableInsertDimension(dimensions.columns)
  ) {
    return null;
  }
  const rowType = requiredNodeType("table_row");
  const headerType = requiredNodeType("table_header");
  const cellType = requiredNodeType("table_cell");
  const rows = Array.from({ length: dimensions.rows }, (_row, rowIndex) =>
    rowType.create(
      null,
      Array.from({ length: dimensions.columns }, () =>
        (rowIndex === 0 ? headerType : cellType).create(null),
      ),
    ),
  );
  return requiredNodeType("table").create(null, rows);
}

function insertTable(dimensions: ScientMarkdownTableDimensions): Command {
  return (state, dispatch) => {
    const table = createTable(dimensions);
    return table ? insertNode(table)(state, dispatch) : false;
  };
}

function setSelectedTableColumnAlignment(alignment: string | null): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    if (!dispatch) return true;

    const rect = selectedRect(state);
    const cellOffsets = new Set<number>();
    for (let row = 0; row < rect.map.height; row += 1) {
      for (let column = rect.left; column < rect.right; column += 1) {
        const offset = rect.map.map[row * rect.map.width + column];
        if (offset !== undefined) cellOffsets.add(offset);
      }
    }

    let transaction = state.tr;
    for (const offset of cellOffsets) {
      const cell = rect.table.nodeAt(offset);
      if (!cell || cell.attrs.alignment === alignment) continue;
      transaction = transaction.setNodeMarkup(rect.tableStart + offset, undefined, {
        ...cell.attrs,
        alignment,
      });
    }
    if (transaction.docChanged) dispatch(transaction);
    return true;
  };
}

export type ScientMarkdownListKind = "bullet" | "ordered" | "task";

interface SelectedList {
  readonly kind: ScientMarkdownListKind;
  readonly node: ProseMirrorNode;
  readonly position: number;
}

function selectedList(state: EditorState): SelectedList | null {
  const { $from, $to } = state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name !== "bullet_list" && node.type.name !== "ordered_list") continue;
    if ($to.depth < depth || $to.node(depth) !== node) return null;
    const firstItem = node.firstChild;
    return {
      kind:
        node.type.name === "ordered_list"
          ? "ordered"
          : firstItem?.type.name === "list_item" && firstItem.attrs.taskChecked !== null
            ? "task"
            : "bullet",
      node,
      position: $from.before(depth),
    };
  }
  return null;
}

/** The list kind containing the selection, or null when outside any list. */
export function listKindAt(state: EditorState): ScientMarkdownListKind | null {
  return selectedList(state)?.kind ?? null;
}

function insideNodeOfType(state: EditorState, typeName: string): boolean {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === typeName) return true;
  }
  return false;
}

function listAttrs(type: NodeType, source: ProseMirrorNode): Attrs {
  const attrs: Record<string, unknown> = {};
  for (const name of Object.keys(type.spec.attrs ?? {})) {
    if (Object.hasOwn(source.attrs, name)) attrs[name] = source.attrs[name];
  }
  if (type.name === "ordered_list") attrs.order = 1;
  else attrs.bullet = "-";
  attrs.tight = true;
  return attrs;
}

function normalizeDirectListItems(
  transaction: Transaction,
  listPosition: number,
  list: ProseMirrorNode,
  kind: ScientMarkdownListKind,
): void {
  let position = listPosition + 1;
  list.forEach((item) => {
    const current = item.attrs.taskChecked;
    const taskChecked = kind === "task" ? (typeof current === "boolean" ? current : false) : null;
    if (item.type.name === "list_item" && current !== taskChecked) {
      transaction.setNodeMarkup(position, undefined, { ...item.attrs, taskChecked });
    }
    position += item.nodeSize;
  });
}

/** Set the selected list kind; `list-none` is the explicit way to remove it. */
function setMarkdownList(kind: ScientMarkdownListKind): Command {
  return (state, dispatch) => {
    const current = selectedList(state);
    if (current) {
      const type = requiredNodeType(kind === "ordered" ? "ordered_list" : "bullet_list");
      let transaction = state.tr;
      if (current.node.type !== type) {
        transaction = transaction.setNodeMarkup(
          current.position,
          type,
          listAttrs(type, current.node),
        );
      }
      normalizeDirectListItems(transaction, current.position, current.node, kind);
      if (dispatch && transaction.docChanged) dispatch(transaction.scrollIntoView());
      return true;
    }
    // Match the tight "-" convention of hand-written Markdown lists.
    const wrapAttrs = { tight: true, bullet: "-" };
    if (kind !== "task") {
      const listType = requiredNodeType(kind === "ordered" ? "ordered_list" : "bullet_list");
      return wrapInList(listType, wrapAttrs)(state, dispatch);
    }
    // Task list: wrap in a bullet list and mark the wrapped items incomplete in
    // one transaction, so Enter-continuation inherits the checkbox.
    let wrapped: Transaction | null = null;
    const ok = wrapInList(requiredNodeType("bullet_list"), wrapAttrs)(state, (transaction) => {
      wrapped = transaction;
    });
    if (!ok || wrapped === null) return false;
    if (dispatch && wrapped) {
      const transaction: Transaction = wrapped;
      const { from, to } = transaction.selection;
      transaction.doc.nodesBetween(from, to, (node, pos) => {
        if (node.type.name === "list_item" && node.attrs.taskChecked === null) {
          transaction.setNodeMarkup(pos, undefined, { ...node.attrs, taskChecked: false });
        }
        return true;
      });
      dispatch(transaction);
    }
    return true;
  };
}

/** Remove the list around the selection when one is present. */
function removeMarkdownList(): Command {
  return (state, dispatch) => {
    if (listKindAt(state) === null) return false;
    return liftListItem(requiredNodeType("list_item"))(state, dispatch);
  };
}

/**
 * Run structural commands as one editor transaction. Each command sees the
 * document and mapped selection produced by the previous command, while the
 * user still gets one undo step and one selection update.
 */
function sequenceMarkdownCommands(commands: readonly Command[]): Command {
  return (state, dispatch) => {
    let currentState = state;
    const transactions: Transaction[] = [];
    let handled = false;

    for (const command of commands) {
      let nextTransaction: Transaction | null = null;
      const commandHandled = command(currentState, (transaction) => {
        nextTransaction = transaction;
      });
      if (!commandHandled) continue;
      handled = true;
      if (nextTransaction === null) continue;
      transactions.push(nextTransaction);
      currentState = currentState.apply(nextTransaction);
    }

    if (!handled) return false;
    if (dispatch && transactions.length > 0) {
      const combined = state.tr;
      for (const transaction of transactions) {
        for (const step of transaction.steps) combined.step(step);
      }
      combined.setSelection(Selection.fromJSON(combined.doc, currentState.selection.toJSON()));
      combined.setStoredMarks(currentState.storedMarks);
      dispatch(combined.scrollIntoView());
    }
    return true;
  };
}

/** Set all selected text blocks while retaining attributes shared by the new type. */
function setMarkdownTextBlock(type: NodeType, attrs: Attrs = {}): Command {
  return (state, dispatch) => {
    const { from, to } = state.selection;
    const transaction = state.tr.setBlockType(from, to, type, (node) => {
      const retained: Record<string, unknown> = {};
      for (const name of Object.keys(type.spec.attrs ?? {})) {
        if (Object.hasOwn(node.attrs, name)) retained[name] = node.attrs[name];
      }
      return { ...retained, ...attrs };
    });
    if (dispatch && transaction.docChanged) dispatch(transaction);
    if (!transaction.docChanged) {
      const parent = state.selection.$from.parent;
      if (
        parent.type !== type ||
        Object.entries(attrs).some(([name, value]) => parent.attrs[name] !== value)
      ) {
        return false;
      }
    }
    // A style setter is still handled when the selected blocks already have
    // that style; callers should restore focus and let the user keep typing.
    return true;
  };
}

/**
 * Apply one explicit block style. The Style menu is a radio group, so these
 * commands set a style rather than toggling it. Paragraphs and headings leave
 * a surrounding quote before changing type; Quote normalizes the selected
 * text blocks to paragraphs and wraps them only when needed.
 */
function setMarkdownBlockStyle(
  style: "paragraph" | "blockquote" | { readonly headingLevel: number },
): Command {
  return (state, dispatch) => {
    const inBlockquote = insideNodeOfType(state, "blockquote");
    const commands: Command[] = [];

    if (style !== "blockquote" && inBlockquote) commands.push(lift);

    if (typeof style === "object") {
      commands.push(
        setMarkdownTextBlock(requiredNodeType("heading"), { level: style.headingLevel }),
      );
    } else {
      commands.push(setMarkdownTextBlock(requiredNodeType("paragraph")));
    }

    if (style === "blockquote" && !inBlockquote) {
      commands.push(wrapIn(requiredNodeType("blockquote")));
    }

    return sequenceMarkdownCommands(commands)(state, dispatch);
  };
}

/**
 * Strip every character mark but links in the selection (or stored marks at the caret). A link
 * is content, not formatting, as in LaTeX Visual.
 */
function clearMarkdownFormatting(): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const { from, to, empty } = state.selection;
    const link = state.schema.marks.link;
    if (empty) {
      const kept = (state.storedMarks ?? state.selection.$from.marks()).filter(
        (mark) => mark.type === link,
      );
      dispatch(state.tr.setStoredMarks(kept));
      return true;
    }
    let transaction = state.tr;
    for (const markType of Object.values(state.schema.marks)) {
      if (markType !== link) transaction = transaction.removeMark(from, to, markType);
    }
    if (transaction.docChanged || transaction.storedMarks !== state.storedMarks) {
      dispatch(transaction);
    }
    return true;
  };
}

/** The word around a caret inside its text block, or null (see `wordAround`). */
function wordAroundCaret(state: EditorState): { from: number; to: number } | null {
  const { $from } = state.selection;
  if (!$from.parent.isTextblock) return null;
  const text = $from.parent.textBetween(0, $from.parent.content.size, undefined, "\ufffc");
  const word = wordAround(text, $from.parentOffset);
  return word === null ? null : { from: $from.start() + word.start, to: $from.start() + word.end };
}

/** A range without the whitespace at its ends: like toggleMark, a written span cannot keep it. */
function trimmedRange(doc: ProseMirrorNode, from: number, to: number) {
  const isSpace = (at: number) => /^\s$/u.test(doc.textBetween(at, at + 1));
  let start = from;
  let end = to;
  while (start < end && isSpace(start)) start += 1;
  while (end > start && isSpace(end - 1)) end -= 1;
  return { start, end };
}

/**
 * Set one font mark on the selection; `null` removes it. At a caret it applies to the word
 * around it (as Word does), or, between words, to the typing marks. Every selected range gets
 * it, so a selection across table cells reaches all of them. Inline code is skipped: the file
 * cannot hold a font span around code, so code keeps its own look.
 */
function setMarkdownFontMark(markName: string, attrs: Attrs | null): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const type = requiredMarkType(markName);
    const code = requiredMarkType("code");
    const { empty, $from } = state.selection;
    const word = empty ? wordAroundCaret(state) : null;
    if (empty && word === null) {
      const kept = (state.storedMarks ?? $from.marks()).filter((mark) => mark.type !== type);
      if (kept.some((mark) => mark.type === code)) return true;
      dispatch(state.tr.setStoredMarks(attrs ? type.create(attrs).addToSet(kept) : kept));
      return true;
    }
    let transaction = state.tr;
    const ranges = word
      ? [word]
      : state.selection.ranges.map((range) => ({ from: range.$from.pos, to: range.$to.pos }));
    for (const { from, to } of ranges) {
      transaction = transaction.removeMark(from, to, type);
      if (!attrs) continue;
      const { start, end } = trimmedRange(state.doc, from, to);
      state.doc.nodesBetween(start, end, (node, position) => {
        if (!node.isInline || node.marks.some((mark) => mark.type === code)) return;
        transaction = transaction.addMark(
          Math.max(start, position),
          Math.min(end, position + node.nodeSize),
          type.create(attrs),
        );
      });
    }
    dispatch(transaction);
    return true;
  };
}

/**
 * Move the size of every run of the selection (or of the word at the caret) by `steps` steps;
 * each run keeps its difference with the others. Text without a size starts from the size it is
 * drawn at (`drawnPoints`), so a heading word grows from the heading's size.
 */
function stepMarkdownFontSize(
  steps: number,
  drawnPoints: (position: number) => number | null,
): Command {
  return (state, dispatch) => {
    const type = requiredMarkType("font_size");
    const code = requiredMarkType("code");
    const { empty, from } = state.selection;
    const word = empty ? wordAroundCaret(state) : null;
    if (empty && word === null) {
      const typing = (state.storedMarks ?? state.selection.$from.marks()).find(
        (mark) => mark.type === type,
      );
      const current = typing?.attrs.size ?? drawnPoints(from);
      return typeof current === "number"
        ? setMarkdownFontMark("font_size", { size: steppedFontSize(current, steps) })(
            state,
            dispatch,
          )
        : false;
    }
    if (!dispatch) return true;
    const transaction = state.tr;
    const ranges = word
      ? [word]
      : state.selection.ranges.map((range) => ({ from: range.$from.pos, to: range.$to.pos }));
    for (const range of ranges) {
      const runs: FontRun[] = [];
      state.doc.nodesBetween(range.from, range.to, (node, position) => {
        if (!node.isText) return;
        const from = Math.max(range.from, position);
        const own = type.isInSet(node.marks)?.attrs.size;
        runs.push({
          text: (node.text ?? "").slice(
            from - position,
            Math.min(range.to, position + node.nodeSize) - position,
          ),
          from,
          isCode: code.isInSet(node.marks) !== undefined,
          size: typeof own === "number" ? own : null,
        });
      });
      for (const change of steppedRuns(runs, steps, drawnPoints))
        transaction.addMark(change.from, change.to, type.create({ size: change.size }));
    }
    dispatch(transaction);
    return true;
  };
}

/**
 * Toggle a mark written as an HTML tag. At a caret it changes the typing marks, like bold; on a
 * selection it is added where any text lacks it and removed otherwise. Inline code excludes these
 * marks in the schema, so code text is skipped and never counts as lacking the mark.
 */
function toggleCodeFreeMark(markName: (typeof CODE_FREE_MARKS)[number]): Command {
  return (state, dispatch) => {
    const type = requiredMarkType(markName);
    const code = requiredMarkType("code");
    if (state.selection.empty) return toggleMark(type)(state, dispatch);
    // Only the selected part of each text node counts, and spaces never do: they carry no style.
    let missing = false;
    for (const { $from: start, $to: end } of state.selection.ranges) {
      state.doc.nodesBetween(start.pos, end.pos, (node, position) => {
        if (!node.isText || node.marks.some((mark) => mark.type === code)) return;
        const text = (node.text ?? "").slice(Math.max(0, start.pos - position), end.pos - position);
        if (/\S/u.test(text) && !type.isInSet(node.marks)) missing = true;
      });
    }
    return setMarkdownFontMark(markName, missing ? {} : null)(state, dispatch);
  };
}

/** Parses `font-size-12`, `font-size-default`, `font-family-Arial`, `font-family-default`. */
function fontCommand(command: string): Command {
  const [, kind, value = ""] = /^font-(size|family)-(.+)$/u.exec(command) ?? [];
  if (kind === undefined) return () => false;
  const markName = kind === "size" ? "font_size" : "font_family";
  if (value === "default") return setMarkdownFontMark(markName, null);
  if (kind === "size") {
    const size = normalizeFontSize(Number(value));
    return size === null ? () => false : setMarkdownFontMark(markName, { size });
  }
  return catalogueFont(value) === null
    ? () => false
    : setMarkdownFontMark(markName, { family: value });
}

/** The leading YAML or TOML front matter block, if the document starts with one. */
function leadingFrontMatter(doc: ProseMirrorNode): ProseMirrorNode | null {
  const first = doc.firstChild;
  const kind = first?.attrs.sourceKind;
  return first?.type.name === "raw_block" && (kind === "yaml" || kind === "toml") ? first : null;
}

export function documentFontOf(doc: ProseMirrorNode): MarkdownDocumentFont {
  return readMarkdownDocumentFont(leadingFrontMatter(doc)?.attrs.source ?? null);
}

/** Whether the document's front matter can carry font keys (none yet, or YAML). */
export function documentFontEditable(doc: ProseMirrorNode): boolean {
  const front = leadingFrontMatter(doc);
  if (front === null) return true;
  return (
    front.attrs.sourceKind === "yaml" && canWriteMarkdownDocumentFont(String(front.attrs.source))
  );
}

/** Write the whole-document font keys into the front matter, creating or removing the block. */
export function runScientMarkdownDocumentFont(
  font: MarkdownDocumentFont,
  state: EditorState,
  dispatch?: (transaction: Transaction) => void,
): boolean {
  const front = leadingFrontMatter(state.doc);
  const next = writeMarkdownDocumentFont(front ? String(front.attrs.source) : null, font);
  if (next === undefined) return false;
  if (!dispatch) return true;
  let transaction = state.tr;
  if (next === null) {
    if (front) transaction = transaction.delete(0, front.nodeSize);
  } else if (front) {
    transaction = transaction.setNodeMarkup(0, undefined, { ...front.attrs, source: next });
  } else {
    transaction = transaction.insert(
      0,
      requiredNodeType("raw_block").create({ source: next, sourceKind: "yaml" }),
    );
  }
  dispatch(closeHistory(transaction));
  return true;
}

/** Set block direction across the selection; a table is one directional block. */
function setMarkdownTextDirection(direction: "ltr" | "rtl" | null): Command {
  return (state, dispatch) => {
    const { from, to } = state.selection;
    let transaction: Transaction | null = null;
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (
        (node.type.name === "paragraph" ||
          node.type.name === "heading" ||
          node.type.name === "table") &&
        node.attrs.dir !== direction
      ) {
        transaction = (transaction ?? state.tr).setNodeMarkup(pos, undefined, {
          ...node.attrs,
          dir: direction,
        });
        return false;
      }
      return true;
    });
    if (transaction && dispatch) dispatch(transaction);
    return true;
  };
}

function commandFor(command: ScientMarkdownCommand): Command {
  switch (command) {
    case "bold":
      return toggleMark(requiredMarkType("strong"));
    case "italic":
      return toggleMark(requiredMarkType("em"));
    case "strike":
      return toggleMark(requiredMarkType("strike"));
    case "underline":
      return toggleCodeFreeMark("underline");
    case "subscript":
      return toggleCodeFreeMark("subscript");
    case "superscript":
      return toggleCodeFreeMark("superscript");
    case "small-caps":
      return toggleCodeFreeMark("small_caps");
    case "inline-code":
      // Code excludes the HTML-tag marks in the schema, so turning it on drops them.
      return toggleMark(requiredMarkType("code"));
    case "undo":
      return undo;
    case "redo":
      return redo;
    case "select-table":
      return selectMarkdownTable;
    case "paragraph":
      return setMarkdownBlockStyle("paragraph");
    case "heading-1":
    case "heading-2":
    case "heading-3":
    case "heading-4":
    case "heading-5":
    case "heading-6":
      return setMarkdownBlockStyle({ headingLevel: Number(command.at(-1)) });
    case "clear-formatting":
      return clearMarkdownFormatting();
    case "hard-break":
      return insertMarkdownHardBreak;
    case "direction-auto":
      return setMarkdownTextDirection(null);
    case "direction-ltr":
      return setMarkdownTextDirection("ltr");
    case "direction-rtl":
      return setMarkdownTextDirection("rtl");
    case "blockquote":
      return setMarkdownBlockStyle("blockquote");
    case "bullet-list":
      return setMarkdownList("bullet");
    case "task-list":
      return setMarkdownList("task");
    case "ordered-list":
      return setMarkdownList("ordered");
    case "list-none":
      return removeMarkdownList();
    case "code-block":
      return setBlockType(requiredNodeType("code_block"), { params: "" });
    case "horizontal-rule":
      return insertNode(requiredNodeType("horizontal_rule").create());
    case "image":
      return insertNode(requiredNodeType("image").create({ alt: "", src: "", title: null }));
    // The host's result picker inserts it; with no host there is nothing to pick from.
    case "result":
      return () => false;
    case "display-math":
      return insertNode(requiredNodeType("display_math").create({ tex: "", delimiter: "$$" }));
    case "footnote":
      return insertFootnote();
    case "wiki-link":
      return insertNode(requiredNodeType("wiki_link").create({ target: "Untitled", label: null }));
    case "table":
      return insertTable(DEFAULT_SCIENT_MARKDOWN_TABLE_DIMENSIONS);
    case "align-column-default":
      return setSelectedTableColumnAlignment(null);
    case "align-column-left":
      return setSelectedTableColumnAlignment("left");
    case "align-column-center":
      return setSelectedTableColumnAlignment("center");
    case "align-column-right":
      return setSelectedTableColumnAlignment("right");
    case "add-column-after":
      return addColumnAfter;
    case "add-column-before":
      return addColumnBefore;
    case "add-row-after":
      return addRowAfter;
    case "add-row-before":
      return addRowBefore;
    case "delete-column":
      return deleteColumn;
    case "delete-row":
      return deleteRow;
    case "delete-table":
      return deleteTable;
    case "merge-cells":
    case "split-cell":
    case "toggle-header-cell":
      // GFM cannot encode spans or arbitrary header cells. Keep the command
      // boundary honest as well as the menu, including keyboard/API callers.
      return () => false;
    default:
      return fontCommand(command);
  }
}

function runExplicitScientMarkdownCommand(
  command: Command,
  state: EditorState,
  dispatch?: (transaction: Transaction) => void,
  separateHistory = true,
): boolean {
  return command(
    state,
    dispatch &&
      ((transaction) => {
        if (transaction.docChanged && separateHistory)
          transaction.setMeta(scientMarkdownHistoryIntentKey, { group: "command", close: true });
        dispatch(
          transaction.docChanged && separateHistory ? closeHistory(transaction) : transaction,
        );
      }),
  );
}

export function runScientMarkdownCommand(
  command: ScientMarkdownCommand,
  state: EditorState,
  dispatch?: (transaction: Transaction) => void,
): boolean {
  return runExplicitScientMarkdownCommand(
    commandFor(command),
    state,
    dispatch,
    command !== "undo" && command !== "redo",
  );
}

/** Move the selection's sizes by `steps` steps through the same history path as dock commands. */
export function runScientMarkdownFontStep(
  steps: number,
  drawnPoints: (position: number) => number | null,
  state: EditorState,
  dispatch?: (transaction: Transaction) => void,
): boolean {
  return runExplicitScientMarkdownCommand(
    stepMarkdownFontSize(steps, drawnPoints),
    state,
    dispatch,
  );
}

/** Insert one bounded GFM table through the same transaction/history path as dock commands. */
export function runScientMarkdownTableInsert(
  dimensions: ScientMarkdownTableDimensions,
  state: EditorState,
  dispatch?: (transaction: Transaction) => void,
): boolean {
  return runExplicitScientMarkdownCommand(insertTable(dimensions), state, dispatch);
}

/**
 * `results` is false where the editor has no project whose results it could insert. A query
 * matches the label in the UI language, its English, or the English keywords.
 */
export function filterScientMarkdownSlashCommands(
  query: string,
  results: boolean,
  resolve: MessageResolver,
): ReadonlyArray<ScientSlashCommandItem> {
  const normalized = query.trim().toLocaleLowerCase();
  return SCIENT_MARKDOWN_SLASH_COMMANDS.filter(
    (item) =>
      (results || item.command !== "result") &&
      `${resolve(item.label)} ${item.label} ${item.keywords}`
        .toLocaleLowerCase()
        .includes(normalized),
  );
}
