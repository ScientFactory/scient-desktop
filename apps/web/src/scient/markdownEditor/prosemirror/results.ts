import {
  isResultTableOutput,
  parseResultTarget,
  RESULT_PROTOCOL,
  type ResultReferenceState,
  type ResultTarget,
} from "@t3tools/shared/computeResults";
import { Fragment, type Mark, type Node as ProseMirrorNode, Slice } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { closeHistory } from "prosemirror-history";
import { Decoration, DecorationSet } from "prosemirror-view";

import { changedTopLevelBlocksOf } from "./changedBlocks";
import { scientMarkdownSchema } from "./schema";

/** One linked result in the document, as the editor holds it now. */
export type EditorResultReference = ResultTarget & {
  readonly href: string;
  readonly position: number;
} & (
    | { readonly kind: "value"; readonly text: string }
    | { readonly kind: "figure"; readonly src: string; readonly alt: string }
    /**
     * A table linked from the caption paragraph right after it. `position` is the table's;
     * `captionPosition` the caption paragraph's.
     */
    | {
        readonly kind: "table";
        readonly rows: ReadonlyArray<ReadonlyArray<string>>;
        readonly caption: string;
        readonly captionPosition: number;
        /** The caption's result atom, which is what a click lands on. */
        readonly atomPosition: number;
      }
  );

/** The one mark a result shows; current shows none. */
export type ResultMarkState = ResultReferenceState;

const resultLink = (marks: ReadonlyArray<Mark>) =>
  marks.find(
    (mark) =>
      mark.type === scientMarkdownSchema.marks.link &&
      String(mark.attrs.href).startsWith(RESULT_PROTOCOL),
  );

const isTableTarget = (href: string) => {
  const target = parseResultTarget(href);
  return target !== null && target.pointer === null && isResultTableOutput(target.output);
};

/**
 * The caption's link to a CSV table: a paragraph that is `Table: ` (or Pandoc's bare `: `) and one
 * result atom, which is how Markdown reads `Table: [Table 1](scient-result:…)`. A sentence that
 * merely cites a table's file is not its caption.
 */
function tableCaptionLink(paragraph: ProseMirrorNode) {
  let prefix = "";
  let found: { href: string; caption: string; offset: number } | null = null;
  let valid = true;
  paragraph.forEach((child, offset) => {
    if (!valid) return;
    if (found === null && child.isText) prefix += child.text ?? "";
    else if (found === null && child.type === scientMarkdownSchema.nodes.result_value) {
      const href = String(child.attrs.target);
      if (isTableTarget(href) && /^\s*(?:Table)?:\s*$/u.test(prefix))
        found = { href, caption: String(child.attrs.text), offset };
      else valid = false;
    } else if (!(child.isText && (child.text ?? "").trim() === "")) valid = false;
  });
  return valid ? (found as { href: string; caption: string; offset: number } | null) : null;
}

const tableRows = (table: ProseMirrorNode): ReadonlyArray<ReadonlyArray<string>> => {
  const rows: string[][] = [];
  table.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => cells.push(cell.textContent));
    rows.push(cells);
  });
  return rows;
};

/** Reads the references `node` holds; false where its children need no reading. */
function readResultReferences(
  node: ProseMirrorNode,
  position: number,
  parent: ProseMirrorNode,
  index: number,
  references: EditorResultReference[],
): boolean {
  {
    if (node.type === scientMarkdownSchema.nodes.paragraph && parent !== null && index > 0) {
      const table = parent.child(index - 1);
      const link = table.type === scientMarkdownSchema.nodes.table ? tableCaptionLink(node) : null;
      const target = link === null ? null : parseResultTarget(link.href);
      if (link !== null && target !== null)
        references.push({
          ...target,
          href: link.href,
          position: position - table.nodeSize,
          kind: "table",
          rows: tableRows(table),
          caption: link.caption,
          captionPosition: position,
          atomPosition: position + 1 + link.offset,
        });
      // Values can sit in a caption too, so its children are still read.
    }
    if (node.type === scientMarkdownSchema.nodes.result_value) {
      const href = String(node.attrs.target);
      const target = parseResultTarget(href);
      // A table's caption atom stands for the table, found with its caption paragraph.
      if (target !== null && !isTableTarget(href))
        references.push({
          ...target,
          href,
          position,
          kind: "value",
          text: String(node.attrs.text),
        });
      return false;
    }
    if (node.type === scientMarkdownSchema.nodes.image) {
      const link = resultLink(node.marks);
      const href = link === undefined ? null : String(link.attrs.href);
      const target = href === null ? null : parseResultTarget(href);
      if (href !== null && target !== null)
        references.push({
          ...target,
          href,
          position,
          kind: "figure",
          src: String(node.attrs.src),
          alt: String(node.attrs.alt ?? ""),
        });
      return false;
    }
    return true;
  }
}

function collectResultReferences(
  node: ProseMirrorNode,
  position: number,
  parent: ProseMirrorNode,
  index: number,
  references: EditorResultReference[],
): void {
  if (!readResultReferences(node, position, parent, index, references)) return;
  node.forEach((child, offset, childIndex) =>
    collectResultReferences(child, position + 1 + offset, node, childIndex, references),
  );
}

export function editorResultReferences(doc: ProseMirrorNode): ReadonlyArray<EditorResultReference> {
  const references: EditorResultReference[] = [];
  doc.forEach((child, offset, index) =>
    collectResultReferences(child, offset, doc, index, references),
  );
  return references;
}

/** Where the reference was read: a table's caption paragraph, otherwise the node itself. */
function readPosition(reference: EditorResultReference): number {
  return reference.kind === "table" ? reference.captionPosition : reference.position;
}

function mapReference(
  reference: EditorResultReference,
  transaction: Transaction,
): EditorResultReference | null {
  const position = transaction.mapping.mapResult(reference.position, 1);
  if (position.deleted) return null;
  if (reference.kind !== "table")
    return position.pos === reference.position
      ? reference
      : { ...reference, position: position.pos };
  const caption = transaction.mapping.mapResult(reference.captionPosition, 1);
  const atom = transaction.mapping.mapResult(reference.atomPosition, 1);
  if (caption.deleted || atom.deleted) return null;
  if (
    position.pos === reference.position &&
    caption.pos === reference.captionPosition &&
    atom.pos === reference.atomPosition
  )
    return reference;
  return {
    ...reference,
    position: position.pos,
    captionPosition: caption.pos,
    atomPosition: atom.pos,
  };
}

interface ResultReferencesUpdate {
  readonly references: ReadonlyArray<EditorResultReference>;
  /**
   * What changed besides moving: references no longer read where they were (at their mapped
   * positions) and the ones read afresh. Null when the whole document was read again.
   */
  readonly delta: {
    readonly removed: ReadonlyArray<EditorResultReference>;
    readonly added: ReadonlyArray<EditorResultReference>;
  } | null;
}

/**
 * Reads references again only in the top-level blocks a transaction touched and the block after
 * each (a table's caption follows it), and maps the rest. Null when the references did not change.
 */
function updateResultReferences(
  transaction: Transaction,
  previous: ReadonlyArray<EditorResultReference>,
): ResultReferencesUpdate | null {
  const doc = transaction.doc;
  const changed = changedTopLevelBlocksOf(transaction);
  if (changed === null) {
    const rebuilt = editorResultReferences(doc);
    return sameReferences(rebuilt, previous) ? null : { references: rebuilt, delta: null };
  }
  const reread: Array<{ index: number; position: number; node: ProseMirrorNode }> = [];
  for (const block of changed) {
    if (reread.at(-1)?.index !== block.index) reread.push(block);
    const nextIndex = block.index + 1;
    if (nextIndex < doc.childCount && !changed.some((other) => other.index === nextIndex))
      reread.push({
        index: nextIndex,
        position: block.position + block.node.nodeSize,
        node: doc.child(nextIndex),
      });
  }
  reread.sort((left, right) => left.position - right.position);
  const within = (position: number) =>
    reread.some(
      (block) => position >= block.position && position < block.position + block.node.nodeSize,
    );
  const kept: EditorResultReference[] = [];
  const removed: EditorResultReference[] = [];
  for (const reference of previous) {
    const mapped = mapReference(reference, transaction);
    if (mapped === null) {
      // A table whose caption or link went keeps its node, and so its decoration.
      const node = transaction.mapping.mapResult(reference.position, 1);
      if (!node.deleted) removed.push({ ...reference, position: node.pos });
      continue;
    }
    if (within(readPosition(mapped))) removed.push(mapped);
    else kept.push(mapped);
  }
  const fresh: EditorResultReference[] = [];
  for (const block of reread)
    collectResultReferences(block.node, block.position, doc, block.index, fresh);
  const delta = { removed, added: fresh };
  if (fresh.length === 0 && kept.length === previous.length) {
    return kept.every((reference, index) => reference === previous[index])
      ? null
      : { references: kept, delta };
  }
  // Both lists are in reading order; merge them by where each reference was read.
  const merged: EditorResultReference[] = [];
  let freshIndex = 0;
  for (const reference of kept) {
    while (freshIndex < fresh.length && readPosition(fresh[freshIndex]!) < readPosition(reference))
      merged.push(fresh[freshIndex++]!);
    merged.push(reference);
  }
  while (freshIndex < fresh.length) merged.push(fresh[freshIndex++]!);
  return { references: merged, delta };
}

function sameReferences(
  left: ReadonlyArray<EditorResultReference>,
  right: ReadonlyArray<EditorResultReference>,
): boolean {
  return (
    left.length === right.length &&
    left.every((reference, index) => {
      const other = right[index]!;
      return (
        reference.kind === other.kind &&
        reference.position === other.position &&
        resultMarkKey(reference) === resultMarkKey(other) &&
        readPosition(reference) === readPosition(other)
      );
    })
  );
}

const resultsKey = new PluginKey<ResultsPluginState>("scient-markdown-results");

interface ResultsPluginState {
  readonly states: ReadonlyMap<string, ResultMarkState>;
  readonly decorations: DecorationSet;
  readonly references: ReadonlyArray<EditorResultReference>;
}

/** Keyed by the reference's href and, for a value, its shown text. */
export const resultMarkKey = (reference: EditorResultReference) =>
  reference.kind === "value"
    ? `${reference.href}\u0000${reference.text}`
    : reference.kind === "table"
      ? `${reference.href}\u0000${JSON.stringify(reference.rows)}`
      : reference.href;

function resultDecoration(
  reference: EditorResultReference,
  node: ProseMirrorNode | null,
  states: ReadonlyMap<string, ResultMarkState>,
): Decoration[] {
  if (node === null) return [];
  const state = states.get(resultMarkKey(reference));
  return [
    Decoration.node(reference.position, reference.position + node.nodeSize, {
      class: "scient-result",
      "data-result-href": reference.href,
      ...(state === undefined || state === "current" ? {} : { "data-result-state": state }),
    }),
  ];
}

/**
 * Finds nodes by position with one pass over the top-level blocks: `doc.nodeAt` walks them from
 * the start each time, which costs the document's length per reference.
 */
function nodeLocator(doc: ProseMirrorNode): (position: number) => ProseMirrorNode | null {
  const starts: number[] = [];
  doc.forEach((_child, offset) => starts.push(offset));
  return (position) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle]! <= position) low = middle;
      else high = middle - 1;
    }
    if (starts.length === 0 || starts[low]! > position) return null;
    const block = doc.child(low);
    const offset = position - starts[low]!;
    return offset === 0 ? block : block.nodeAt(offset - 1);
  };
}

function decorate(
  doc: ProseMirrorNode,
  states: ReadonlyMap<string, ResultMarkState>,
  references: ReadonlyArray<EditorResultReference>,
) {
  const nodeAt = nodeLocator(doc);
  return DecorationSet.create(
    doc,
    references.flatMap((reference) =>
      resultDecoration(reference, nodeAt(reference.position), states),
    ),
  );
}

/** Moves the decorations with the edit and redoes only those of the references read again. */
function redecorate(
  previous: DecorationSet,
  transaction: Transaction,
  states: ReadonlyMap<string, ResultMarkState>,
  delta: NonNullable<ResultReferencesUpdate["delta"]>,
): DecorationSet {
  const doc = transaction.doc;
  let decorations = previous.map(transaction.mapping, doc);
  const stale = delta.removed.flatMap((reference) =>
    decorations
      .find(reference.position, reference.position)
      .filter((decoration) => decoration.from === reference.position),
  );
  if (stale.length > 0) decorations = decorations.remove(stale);
  if (delta.added.length > 0)
    decorations = decorations.add(
      doc,
      delta.added.flatMap((reference) =>
        resultDecoration(reference, doc.nodeAt(reference.position), states),
      ),
    );
  return decorations;
}

export function scientMarkdownResultsPlugin(): Plugin<ResultsPluginState> {
  return new Plugin<ResultsPluginState>({
    key: resultsKey,
    state: {
      init: (_config, state) => {
        const references = editorResultReferences(state.doc);
        return {
          states: new Map(),
          decorations: decorate(state.doc, new Map(), references),
          references,
        };
      },
      apply: (transaction, previous) => {
        const states: ReadonlyMap<string, ResultMarkState> | undefined =
          transaction.getMeta(resultsKey);
        const update = transaction.docChanged
          ? updateResultReferences(transaction, previous.references)
          : null;
        const references = update?.references ?? previous.references;
        if (states !== undefined)
          return { states, decorations: decorate(transaction.doc, states, references), references };
        if (!transaction.docChanged) return previous;
        // Unchanged references: the decorations move with the mapping, without reading the document.
        if (update === null)
          return {
            ...previous,
            decorations: previous.decorations.map(transaction.mapping, transaction.doc),
          };
        return {
          states: previous.states,
          decorations:
            update.delta === null
              ? decorate(transaction.doc, previous.states, references)
              : redecorate(previous.decorations, transaction, previous.states, update.delta),
          references,
        };
      },
    },
    props: { decorations: (state) => resultsKey.getState(state)?.decorations ?? null },
  });
}

/** The editor's linked results in reading order, kept up to date with each transaction. */
export function scientMarkdownResultReferences(
  state: EditorState,
): ReadonlyArray<EditorResultReference> {
  return resultsKey.getState(state)?.references ?? editorResultReferences(state.doc);
}

export function setResultMarks(
  state: EditorState,
  states: ReadonlyMap<string, ResultMarkState>,
): Transaction {
  return state.tr.setMeta(resultsKey, states).setMeta("addToHistory", false);
}

export type ResultUpdate =
  | {
      readonly kind: "value";
      readonly position: number;
      readonly href: string;
      readonly text: string;
    }
  | {
      readonly kind: "figure";
      readonly position: number;
      readonly href: string;
      readonly src: string;
    }
  | {
      readonly kind: "table";
      readonly position: number;
      readonly captionPosition: number;
      readonly previousHref: string;
      readonly href: string;
      readonly rows: ReadonlyArray<ReadonlyArray<string>>;
    };

/** Moves results to new revisions in one transaction, so one undo reverts the whole update. */
export function updateResults(
  state: EditorState,
  updates: ReadonlyArray<ResultUpdate>,
): Transaction | null {
  const link = scientMarkdownSchema.marks.link;
  const valueType = scientMarkdownSchema.nodes.result_value;
  if (!link || !valueType) return null;
  let transaction = state.tr;
  for (const update of updates.toSorted((left, right) => right.position - left.position)) {
    const node = transaction.doc.nodeAt(update.position);
    if (node === null) continue;
    if (update.kind === "table") {
      // The caption comes after the table, so it is relinked first and the table's position holds.
      const caption = transaction.doc.nodeAt(update.captionPosition);
      const table = resultTableNode(update.rows);
      if (caption === null || node.type !== scientMarkdownSchema.nodes.table || table === null)
        continue;
      caption.forEach((child, offset) => {
        if (child.type !== valueType || child.attrs.target !== update.previousHref) return;
        const from = update.captionPosition + 1 + offset;
        transaction = transaction.replaceWith(
          from,
          from + child.nodeSize,
          valueType.create({ ...child.attrs, target: update.href }, null, child.marks),
        );
      });
      transaction = transaction.replaceWith(
        update.position,
        update.position + node.nodeSize,
        table,
      );
      continue;
    }
    if (update.kind === "value" && node.type === valueType) {
      transaction = transaction.replaceWith(
        update.position,
        update.position + node.nodeSize,
        valueType.create({ target: update.href, text: update.text }, null, node.marks),
      );
    } else if (update.kind === "figure" && node.type === scientMarkdownSchema.nodes.image) {
      const previous = resultLink(node.marks);
      const marks = node.marks.map((mark) =>
        mark === previous ? link.create({ ...mark.attrs, href: update.href }) : mark,
      );
      transaction = transaction.replaceWith(
        update.position,
        update.position + node.nodeSize,
        node.type.create({ ...node.attrs, src: update.src }, null, marks),
      );
    }
  }
  // Its own undo step, never merged with the typing before it.
  return transaction.docChanged ? closeHistory(transaction) : null;
}

const NUMBER_CELL = /^\s*[+\-\u2212]?(?:\d[\d,]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*%?\s*$/u;

/** A table of a CSV's cells as written, header first, numeric columns right-aligned. */
function resultTableNode(rows: ReadonlyArray<ReadonlyArray<string>>) {
  const {
    table,
    table_row: row,
    table_header: header,
    table_cell: cell,
  } = scientMarkdownSchema.nodes;
  if (!table || !row || !header || !cell || rows.length === 0) return null;
  const body = rows.slice(1);
  const alignments = rows[0]!.map((_, column) =>
    body.length > 0 &&
    body.every(
      (values) => (values[column] ?? "").trim() === "" || NUMBER_CELL.test(values[column]!),
    )
      ? "right"
      : null,
  );
  return table.create(
    null,
    rows.map((values, index) =>
      row.create(
        null,
        values.map((value, column) =>
          (index === 0 ? header : cell).create(
            { alignment: alignments[column] },
            value.trim() === "" ? null : scientMarkdownSchema.text(value.trim()),
          ),
        ),
      ),
    ),
  );
}

/** A table and its caption, `Table: <linked caption>`, as two blocks for one insertion. */
export function resultTableSlice(input: {
  readonly href: string;
  readonly caption: string;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
}) {
  const table = resultTableNode(input.rows);
  const paragraph = scientMarkdownSchema.nodes.paragraph;
  const value = resultValueNode(input.href, input.caption || "Table");
  if (table === null || !paragraph || value === null) return null;
  const caption = paragraph.create(null, [scientMarkdownSchema.text("Table: "), value]);
  return new Slice(Fragment.from([table, caption]), 0, 0);
}

export function resultValueNode(href: string, text: string) {
  return scientMarkdownSchema.nodes.result_value?.create({ target: href, text }) ?? null;
}

export function resultFigureNode(input: {
  readonly href: string;
  readonly src: string;
  readonly alt: string;
}) {
  const image = scientMarkdownSchema.nodes.image;
  const link = scientMarkdownSchema.marks.link;
  if (!image || !link) return null;
  return image.create({ src: input.src, alt: input.alt, title: null }, null, [
    link.create({ href: input.href, title: null }),
  ]);
}
