import * as scientMarkdown from "@scientfactory/scient-markdown";
import {
  createMarkdownSourceLedger,
  type MarkdownSourceLedger,
} from "@scientfactory/scient-markdown";
import { joinBackward, setBlockType, splitBlock } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createScientMarkdownProjection,
  createScientMarkdownProjectionFromLedger,
  parseScientMarkdownBlock,
  prepareScientMarkdownSource,
  projectScientMarkdownSource,
  refreshScientMarkdownReferences,
  sameScientMarkdownReferences,
  withProjectedDocument,
  type MarkdownParseEnvironment,
  type ScientMarkdownProjectedSource,
  type ScientMarkdownProjection,
} from "./projection";
import { scientMarkdownParser, scientMarkdownSchema } from "./schema";
import { ScientMarkdownWriteback } from "./writeback";
import {
  hasSameProjectedContent,
  hasSameWritebackContent,
  patchTextBlock,
  serializeNode,
  sourceCopyIdOf,
  sourceIdOf,
} from "./writebackBlocks";

/** Text an accepted reference refresh published for a node read from block `original`. */
interface KeptSource {
  readonly original: string | undefined;
  readonly source: string;
}

/**
 * The whole-document writeback as it was before it became incremental: every node, every
 * separator, every time. The incremental writeback must agree with it on every document.
 */
function legacyProjection(
  projection: ScientMarkdownProjection,
  document: ProseMirrorNode,
  kept?: WeakMap<ProseMirrorNode, ReadonlyArray<KeptSource>>,
) {
  const ledger: MarkdownSourceLedger = projection.ledger;
  const blockById = new Map(ledger.blocks.map((block) => [block.id, block]));
  const baselineById = new Map<string, ProseMirrorNode>();
  projection.baselineDocument.forEach((node) => {
    const id = sourceIdOf(node);
    if (id !== null && !baselineById.has(id)) baselineById.set(id, node);
  });
  const successor = new Map(
    ledger.blocks.map((block, i) => [block.id, ledger.blocks[i + 1]?.id ?? null]),
  );
  const consumed = new Set<string>();
  const nodes: ProseMirrorNode[] = [];
  document.forEach((node) => nodes.push(node));
  let output = ledger.prefix;
  const blockRanges: Array<{ from: number; to: number }> = [];
  nodes.forEach((node, index) => {
    const sourceId = sourceIdOf(node);
    const directOriginal =
      sourceId === null || consumed.has(sourceId) ? undefined : blockById.get(sourceId);
    const copyId = directOriginal ? null : sourceCopyIdOf(node);
    const original = directOriginal ?? (copyId === null ? undefined : blockById.get(copyId));
    const baselineId = directOriginal ? sourceId : copyId;
    const baseline = baselineId === null ? undefined : baselineById.get(baselineId);
    if (directOriginal && sourceId !== null) consumed.add(sourceId);
    const unchanged =
      directOriginal && baseline
        ? baseline.eq(node)
        : original && baseline
          ? hasSameProjectedContent(baseline, node)
          : false;
    const keep = kept?.get(node)?.find((entry) => entry.original === original?.id);
    const source = keep
      ? keep.source
      : unchanged && original
        ? original.source
        : (readingAlone(
            node,
            original && baseline
              ? (patchTextBlock(original, baseline, node, projection.parseEnvironment)?.source ??
                  null)
              : null,
            projection.parseEnvironment,
          ) ?? serializeNode(node, ledger.lineEnding));
    const insertingYaml = index === 0 && original === undefined && node.attrs.sourceKind === "yaml";
    if (insertingYaml) output = ledger.prefix.startsWith("\uFEFF") ? "\uFEFF" : "";
    const from = output.length;
    output += source;
    blockRanges.push({ from, to: from + source.length });
    const nextId = nodes[index + 1] ? sourceIdOf(nodes[index + 1]!) : null;
    if (insertingYaml && ledger.prefix.replace(/^\uFEFF/u, "")) {
      output += ledger.lineEnding + ledger.prefix.replace(/^\uFEFF/u, "");
      return;
    }
    output +=
      directOriginal !== undefined &&
      successor.get(directOriginal.id) === nextId &&
      (nextId === null) === (nodes[index + 1] === undefined)
        ? directOriginal.trailing
        : index < nodes.length - 1
          ? `${ledger.lineEnding}${ledger.lineEnding}`
          : ledger.hasFinalLineEnding
            ? ledger.lineEnding
            : "";
  });
  return { source: output, blockRanges };
}

/** `source` when a fresh parse reads it, alone, as one block that is `node`. */
function readingAlone(
  node: ProseMirrorNode,
  source: string | null,
  environment: MarkdownParseEnvironment,
): string | null {
  if (source === null) return null;
  const blocks = createMarkdownSourceLedger(source).blocks;
  return blocks.length === 1 &&
    hasSameWritebackContent(node, parseScientMarkdownBlock(blocks[0]!, environment))
    ? source
    : null;
}

/**
 * The check of `projected` that knows nothing of earlier edits: every node against a fresh parse
 * of the whole text. `ledger` is that parse, when the check got as far as reading the text.
 */
function checkWholeText(
  writeback: ScientMarkdownWriteback,
  document: ProseMirrorNode,
  projected: ScientMarkdownProjectedSource,
) {
  // Watches the real parser, for this check only, to hand its result on.
  using parses = vi.spyOn(scientMarkdown, "createMarkdownSourceLedger");
  const result = writeback.prepareUnrelated(document, projected);
  const last = parses.mock.results.at(-1);
  return { result, ledger: last?.type === "return" ? last.value : undefined };
}

/**
 * Whether `source`, opened afresh, shows `document`: the same blocks, each reading as its node
 * (raw source islands only as one block; nodes writing only white space vanish). `parsed`: a
 * whole-text parse from `checkWholeText`, used instead of a second one when it read `source`.
 */
function reopensAs(
  document: ProseMirrorNode,
  source: string,
  ranges: ReadonlyArray<{ from: number; to: number }>,
  parsed?: MarkdownSourceLedger,
) {
  const ledger = parsed?.source === source ? parsed : createMarkdownSourceLedger(source);
  const reopened = createScientMarkdownProjectionFromLedger(ledger).document;
  const kept: ProseMirrorNode[] = [];
  document.forEach((node, _offset, index) => {
    const range = ranges[index]!;
    if (source.slice(range.from, range.to).trim() !== "") kept.push(node);
  });
  return (
    reopened.childCount === kept.length &&
    kept.every(
      (node, index) =>
        node.type.name === "raw_block" || hasSameWritebackContent(node, reopened.child(index)),
    )
  );
}

/** markdown-it's reading of a whole document's reference definitions. */
function wholeDocumentReferences(source: string): MarkdownParseEnvironment {
  const environment: MarkdownParseEnvironment = {};
  scientMarkdownParser.tokenizer.parse(source, environment);
  return environment;
}

function random(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

const WORDS = [
  "result",
  "תוצאה",
  "שלום",
  "*em*",
  "**bold**",
  "`code`",
  "$x^2$",
  "\\(y\\)",
  "😀",
  "e\u0301",
];
const INSERTS = [
  "a",
  "ב",
  " ",
  "[",
  "]",
  "*",
  "$",
  "\\",
  "#",
  "|",
  "`",
  "😀",
  "-",
  "1. ",
  "> ",
  "<",
];

function randomDocument(next: () => number): string {
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const eol = next() < 0.25 ? "\r\n" : "\n";
  const blocks: string[] = [];
  if (next() < 0.2) blocks.push(["---", `title: ${pick(WORDS)}`, "---"].join(eol));
  const count = 6 + Math.floor(next() * 14);
  for (let i = 0; i < count; i++) {
    const kind = next();
    if (kind < 0.35)
      blocks.push(
        `${pick(WORDS)} [link ${i}][r${i % 3}] and ${pick(WORDS)} [^n${i % 2}] text ${i}.`,
      );
    else if (kind < 0.45) blocks.push(`## ${pick(WORDS)} heading ${i}`);
    else if (kind < 0.55) blocks.push(`- item ${pick(WORDS)}${eol}- second [x][r1]`);
    else if (kind < 0.62)
      blocks.push(`| a | b |${eol}| --- | --- |${eol}| ${pick(WORDS)} | ${i} |`);
    else if (kind < 0.7) blocks.push(`$$${eol}\\frac{${i}}{2}${eol}$$`);
    else if (kind < 0.78) blocks.push(`<div>${eol}raw ${i} ${pick(WORDS)}${eol}</div>`);
    else if (kind < 0.86) blocks.push(`[r${i % 4}]: https://example.org/${i} "T${i}"`);
    else if (kind < 0.92) blocks.push(`[^n${i % 2}]: Note ${pick(WORDS)}.`);
    else blocks.push("```js" + eol + `let a = ${i};` + eol + "```");
  }
  const separator = () => (next() < 0.15 ? eol : eol + eol);
  let source = next() < 0.1 ? "\uFEFF" : "";
  blocks.forEach((block, index) => {
    source += block + (index < blocks.length - 1 ? separator() : next() < 0.8 ? eol : "");
  });
  return source;
}

function textPositions(doc: ProseMirrorNode): number[] {
  const positions: number[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) for (let i = 0; i <= node.content.size; i++) positions.push(pos + 1 + i);
    return true;
  });
  return positions;
}

function topLevelOffsets(doc: ProseMirrorNode): number[] {
  const offsets: number[] = [];
  doc.forEach((_, offset) => offsets.push(offset));
  return offsets;
}

/** One random edit a person could make in the rich view. */
function randomEdit(state: EditorState, next: () => number): Transaction | null {
  const doc = state.doc;
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const positions = textPositions(doc);
  const choice = next();
  const withCursor = (pos: number) =>
    state.apply(state.tr.setSelection(TextSelection.create(doc, pos)));
  let result: Transaction | null = null;
  const capture = (tr: Transaction) => {
    result = tr;
  };
  if (choice < 0.4 && positions.length) {
    const pos = pick(positions);
    return state.tr.insertText(pick(INSERTS), pos);
  }
  if (choice < 0.5 && positions.length) {
    const pos = pick(positions);
    const $pos = doc.resolve(pos);
    if ($pos.parentOffset > 0) return state.tr.delete(pos - 1, pos);
    return null;
  }
  if (choice < 0.58 && positions.length) {
    splitBlock(withCursor(pick(positions)), capture);
    return result;
  }
  if (choice < 0.64 && positions.length) {
    const pos = pick(positions);
    const start = doc.resolve(pos).start();
    joinBackward(withCursor(start), capture);
    return result;
  }
  const offsets = topLevelOffsets(doc);
  const index = Math.floor(next() * offsets.length);
  const node = doc.child(index);
  const offset = offsets[index]!;
  if (choice < 0.72 && node.type.name === "raw_block") {
    const source = String(node.attrs.source);
    const at = Math.floor(next() * (source.length + 1));
    const replacement = pick(["x", "[", "]: https://changed.org", "\n", "```", "\n\n", "<!--", ""]);
    const edited = source.slice(0, at) + replacement + source.slice(at + (replacement ? 0 : 1));
    return state.tr.setNodeMarkup(offset, undefined, { ...node.attrs, source: edited });
  }
  if (choice < 0.78) {
    // Copy a top-level node elsewhere: two nodes then share a source id.
    const target = offsets[Math.floor(next() * offsets.length)]!;
    return state.tr.insert(target, node);
  }
  if (choice < 0.84 && doc.childCount > 1) return state.tr.delete(offset, offset + node.nodeSize);
  if (choice < 0.88 && doc.childCount > 2) {
    // Move a node: delete and insert in one transaction.
    const tr = state.tr.delete(offset, offset + node.nodeSize);
    const targets = topLevelOffsets(tr.doc);
    return tr.insert(targets[Math.floor(next() * targets.length)]!, node);
  }
  if (choice < 0.92 && positions.length) {
    const heading = scientMarkdownSchema.nodes.heading!;
    setBlockType(heading, { level: 2 })(withCursor(pick(positions)), capture);
    return result;
  }
  if (choice < 0.96) {
    undo(state, capture);
    return result;
  }
  redo(state, capture);
  return result;
}

const TABLE_PREFIXES = [
  "",
  "שלום $x+y$\n\n",
  "\\$ open\n\n",
  "$$\nx\n$$\n\n",
  "a $b\nc$ d\n\n",
  "[l](u) $x$ and $y$\n\n",
  "a `$` b $\n\nx\n\n",
];
const CELLS = [
  "sample",
  "בדיקה",
  "**2.40**",
  "$y$",
  "a \\| b",
  "<b>x</b>",
  "[r](u)",
  "`c`",
  "😀",
  "$",
];
const TABLE_INSERTS = ["x", "x", "x", "ב", " ", "$", "|", "<", "\\", "*", "`", "[", "😀", "1. "];

/** Starts of a row not led by `|` that other blocks could read as theirs. */
const ROW_STARTS = ["", "", "2. ", "- ", "> ", "1) ", "```"];
/** Text after the table: some of it reads differently while a `$` lookahead is pending. */
const TABLE_AFTER = [
  "",
  "\nafter $z$ text\n",
  "2. item\n",
  "> quote\n",
  "\n```\n1. a\n```\n",
  "\n<!--\nc\n> q\n",
];

/**
 * A table with uneven cell padding, inline syntax in cells, `$` runs before it, rows not led by
 * `|`, and text after it that a pending `$` reads differently.
 */
function randomTable(next: () => number): string {
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const eol = next() < 0.2 ? "\r\n" : "\n";
  const pad = () => " ".repeat(1 + Math.floor(next() * 3));
  const bare = next() < 0.3;
  const row = (cells: readonly string[]) =>
    bare && next() < 0.5
      ? `${pick(ROW_STARTS)}${cells.join(" | ")}`
      : `|${cells.map((cell) => pad() + cell + pad()).join("|")}|`;
  const rows = Array.from({ length: 3 + Math.floor(next() * 20) }, (_, i) =>
    row([`${pick(CELLS)} ${i}`, `${pick(CELLS)} text ${pick(CELLS)}`]),
  );
  const after = (next() < 0.5 ? pick(TABLE_AFTER) : "").replace(/\n/gu, eol);
  return (
    pick(TABLE_PREFIXES).replace(/\n/gu, eol) +
    [`|${pad()}A${pad()}|${pad()}B${pad()}|`, "| --- | :-: |", ...rows].join(eol) +
    eol +
    after
  );
}

/** Typing and deleting in a table's cells, mostly plain letters, at any offset of a cell. */
function tableEdit(state: EditorState, next: () => number): Transaction | null {
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const all = textPositions(state.doc);
  const inTable = all.filter((pos) => state.doc.resolve(pos).node(1).type.name === "table");
  const positions = inTable.length > 0 && next() < 0.9 ? inTable : all;
  const choice = next();
  let result: Transaction | null = null;
  const capture = (tr: Transaction) => {
    result = tr;
  };
  if (choice < 0.8 && positions.length)
    return state.tr.insertText(pick(TABLE_INSERTS), pick(positions));
  if (choice < 0.92 && positions.length) {
    const pos = pick(positions);
    return state.doc.resolve(pos).parentOffset > 0 ? state.tr.delete(pos - 1, pos) : null;
  }
  (choice < 0.96 ? undo : redo)(state, capture);
  return result;
}

/** Mostly plain cells: typing in their rows is in-line. */
const PLAIN_CELLS = ["sample", "בדיקה", "**2.40**", "😀", "שלום עולם", "text"];
const PENDING_OPENERS = ["\\$ open\n\n", "a `$` b $\n\n", "", ""];

/**
 * A `|`-led table, mostly plain, that a `$` before it or in one of its rows looks ahead into;
 * some rows not led by `|`, and text after it that the lookahead reads differently.
 */
function pendingTable(next: () => number): string {
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const eol = next() < 0.2 ? "\r\n" : "\n";
  const opener = pick(PENDING_OPENERS);
  const count = 5 + Math.floor(next() * 30);
  const dollarRow = opener === "" ? Math.floor(next() * count) : -1;
  const rows = Array.from({ length: count }, (_, i) => {
    const cells = [
      `${pick(PLAIN_CELLS)} ${i}${i === dollarRow ? " $" : ""}`,
      next() < 0.1 ? pick(CELLS) : next() < 0.1 ? "" : pick(PLAIN_CELLS),
    ];
    return next() < 0.15 ? `${pick(ROW_STARTS)}${cells.join(" | ")}` : `| ${cells.join(" |  ")} |`;
  });
  const after = (next() < 0.5 ? pick(TABLE_AFTER) : "").replace(/\n/gu, eol);
  return (
    opener.replace(/\n/gu, eol) + ["| A | B |", "| --- | --- |", ...rows].join(eol) + eol + after
  );
}

/** Mostly plain keys in the table's cells; otherwise any table edit. */
function pendingEdit(state: EditorState, next: () => number): Transaction | null {
  const inTable = textPositions(state.doc).filter(
    (pos) => state.doc.resolve(pos).node(1).type.name === "table",
  );
  if (inTable.length === 0 || next() >= 0.7) return tableEdit(state, next);
  const text = PLAIN_CELLS[Math.floor(next() * 4)]!.slice(0, 1);
  return state.tr.insertText(text, inTable[Math.floor(next() * inTable.length)]!);
}

interface Run {
  projection: ScientMarkdownProjection;
  state: EditorState;
  accepted: EditorState;
  /**
   * After a reference refresh, nodes keep the text that was checked and published for them
   * (a later key in another block does not rewrite them): the legacy writeback with that text.
   */
  kept?: WeakMap<ProseMirrorNode, ReadonlyArray<KeptSource>>;
}

/**
 * Apply one edit the way the session does: write back, refresh references, check, then keep
 * or refuse. Every step is compared with a fresh whole-document writeback.
 */
function step(run: Run, tr: Transaction, next: () => number) {
  const previous = run.projection;
  const nextState = run.state.apply(tr);
  const projected = projectScientMarkdownSource(previous, nextState.doc);

  const legacy = legacyProjection(previous, nextState.doc, run.kept);
  expect(projected.source).toBe(legacy.source);
  expect(projected.blockRanges).toEqual(legacy.blockRanges);
  if (!run.kept) {
    const fresh = new ScientMarkdownWriteback(previous, parseScientMarkdownBlock).project(
      nextState.doc,
    );
    expect(fresh.source).toBe(projected.source);
  }
  const change = projected.change;
  if (change) {
    const before = change.basedOn;
    expect(before.slice(0, change.from)).toBe(projected.source.slice(0, change.from));
    expect(before.slice(change.beforeEnd)).toBe(projected.source.slice(change.afterEnd));
  }

  let projection = withProjectedDocument(previous, nextState.doc);
  let doc = nextState.doc;
  let state = nextState;
  const references = refreshScientMarkdownReferences(projection, projected);
  const expected = wholeDocumentReferences(projected.source);
  expect(
    sameScientMarkdownReferences(
      references?.projection.parseEnvironment ?? previous.parseEnvironment,
      expected,
    ),
  ).toBe(true);
  if (references) {
    const refresh = state.tr.setMeta("addToHistory", false);
    for (const replacement of references.replacements) {
      refresh.replaceWith(
        refresh.mapping.map(replacement.from),
        refresh.mapping.map(replacement.to),
        replacement.node,
      );
    }
    state = state.apply(refresh);
    doc = state.doc;
    projection = withProjectedDocument(references.projection, doc);
  }
  const prepared = prepareScientMarkdownSource(projection, doc, projected);
  const { result: full, ledger } = checkWholeText(
    new ScientMarkdownWriteback(projection, parseScientMarkdownBlock),
    doc,
    projected,
  );
  expect({
    status: prepared.status,
    reason: prepared.status === "refused" ? prepared.reason : "",
  }).toEqual({
    status: full.status,
    reason: full.status === "refused" ? full.reason : "",
  });
  if (prepared.status === "accepted") {
    // Accepted text opens again as the document on screen.
    expect(reopensAs(doc, projected.source, projected.blockRanges, ledger)).toBe(true);
    if (references) {
      const kept = new WeakMap<ProseMirrorNode, KeptSource[]>();
      const ids = new Set<string>();
      doc.forEach((node, _offset, index) => {
        const id = sourceIdOf(node);
        const direct =
          id !== null && !ids.has(id) && projection.ledger.blocks.some((b) => b.id === id);
        if (direct) ids.add(id);
        const range = projected.blockRanges[index]!;
        // One node object can stand in several places, read from different blocks.
        const original = direct ? id : (sourceCopyIdOf(node) ?? undefined);
        const entries = kept.get(node) ?? [];
        if (!entries.some((entry) => entry.original === original)) {
          entries.push({ original, source: projected.source.slice(range.from, range.to) });
        }
        kept.set(node, entries);
      });
      run.kept = kept;
    }
    run.projection = projection;
    run.state = state;
    run.accepted = state;
  } else if (next() < 0.5) {
    // Keep the refused edit on screen, as the session does, and go on editing.
    run.projection = withProjectedDocument(previous, nextState.doc);
    run.state = nextState;
  } else {
    // Take it back (revertRefusedEdit).
    run.state = run.accepted;
    run.projection = withProjectedDocument(previous, run.accepted.doc);
  }
}

function start(source: string): Run {
  const projection = createScientMarkdownProjection(source);
  const state = EditorState.create({ doc: projection.document, plugins: [history()] });
  return { projection, state, accepted: state };
}

/** Apply `tr` to the run's document and check the result as the session would. */
function typed(run: Run, tr: Transaction) {
  const state = run.state.apply(tr);
  const projected = projectScientMarkdownSource(run.projection, state.doc);
  const result = prepareScientMarkdownSource(
    withProjectedDocument(run.projection, state.doc),
    state.doc,
    projected,
  );
  const fresh = new ScientMarkdownWriteback(
    withProjectedDocument(run.projection, state.doc),
    parseScientMarkdownBlock,
  ).prepareUnrelated(state.doc, projected);
  expect(result.status).toBe(fresh.status);
  return { state, projected, result };
}

/** A writeback that records the length of every block it reads again. */
function countingWriteback(projection: ScientMarkdownProjection) {
  const reads: number[] = [];
  const writeback = new ScientMarkdownWriteback(projection, (block, environment) => {
    reads.push(block.source.length);
    return parseScientMarkdownBlock(block, environment);
  });
  return { writeback, reads };
}

/** The position just inside the first top-level node of `type`. */
function insideFirst(doc: ProseMirrorNode, type: string): number {
  let inside = -1;
  doc.forEach((node, offset) => {
    if (inside < 0 && node.type.name === type) inside = offset + 1;
  });
  return inside;
}

/** `[1, count]`. */
const seedsUpTo = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

/** One test per seed: a random document of its own, then `edits` random edits to it. */
const RANDOM_RUNS = {
  "agrees with a whole-document writeback, check and reference read on random edit runs": {
    seeds: seedsUpTo(60),
    scale: 7919,
    edits: 40,
    createSource: randomDocument,
    createEdit: randomEdit,
  },
  // Duplicated node objects, refreshes, `$` lookahead, separators and raw HTML.
  "keeps agreeing on runs that once found disagreements": {
    seeds: [1007, 1063, 1074, 1111, 1442, 1450, 2107],
    scale: 7919,
    edits: 80,
    createSource: randomDocument,
    createEdit: randomEdit,
  },
  "agrees on random typing across table rows, cell ends and `$` runs before the table": {
    seeds: seedsUpTo(40),
    scale: 104_729,
    edits: 50,
    createSource: randomTable,
    createEdit: tableEdit,
  },
  "agrees on random typing in tables a `$` looks ahead into": {
    seeds: seedsUpTo(30),
    scale: 15_485_863,
    edits: 60,
    createSource: pendingTable,
    createEdit: pendingEdit,
  },
};

describe("incremental rich → source writeback", () => {
  describe.each(Object.entries(RANDOM_RUNS))(
    "%s",
    (_name, { seeds, scale, edits, createSource, createEdit }) => {
      it.each(seeds)("seed %i", (seed) => {
        const next = random(seed * scale);
        const run = start(createSource(next));
        for (let edit = 0; edit < edits; edit++) {
          const tr = createEdit(run.state, next);
          if (!tr || !tr.docChanged) continue;
          try {
            step(run, tr, next);
          } catch (error) {
            throw new Error(`seed ${seed}, edit ${edit}: ${String(error)}`, { cause: error });
          }
        }
      });
    },
  );

  it("types at cell ends and starts across rows in place, reading no more than a row", () => {
    const tail = "|  בדיקה stable **2.40** and text |";
    for (const prefix of ["", "שלום $x+y$\n\n", "$$\nx\n$$\n\n"]) {
      const cells = Array.from({ length: 300 }, (_, i) => `sample ${i}`);
      const text = () =>
        `${prefix}| A | B |\n| --- | --- |\n${cells.map((cell) => `| ${cell} ${tail}`).join("\n")}\n`;
      const run = start(text());
      const { writeback, reads } = countingWriteback(run.projection);
      let state = run.state;
      for (const [row, at] of [
        [1, "end"],
        [1, "end"],
        [250, "end"],
        [250, "start"],
        [7, "middle"],
      ] as const) {
        let position = -1;
        state.doc.descendants((node, offset) => {
          if (node.isText && node.text === cells[row]) {
            position = at === "start" ? offset : at === "end" ? offset + node.nodeSize : offset + 3;
          }
        });
        const cell = cells[row]!;
        const split = at === "start" ? 0 : at === "end" ? cell.length : 3;
        cells[row] = `${cell.slice(0, split)}x${cell.slice(split)}`;
        state = state.apply(state.tr.insertText("x", position));
        reads.length = 0;
        const snapshot = writeback.project(state.doc);
        expect(snapshot.source).toBe(text());
        expect(writeback.prepare(snapshot).status).toBe("accepted");
        // Neither the table nor the text around it was read again.
        expect(reads.filter((length) => length > tail.length * 2)).toEqual([]);
      }
    }
  });

  it("types in `|`-led rows in place while a `$` looks ahead into them", () => {
    const tail = "|  בדיקה stable **2.40** and text |";
    for (const [prefix, opener] of [
      ["\\$ open\n\n", ""],
      ["", "| $ |  open |\n"],
      ["a `$` b $\n\n", "| x $ |  y |\n"],
    ] as const) {
      const cells = Array.from({ length: 300 }, (_, i) => `sample ${i}`);
      const text = () =>
        `${prefix}| A | B |\n| --- | --- |\n${opener}${cells.map((cell) => `| ${cell} ${tail}`).join("\n")}\n`;
      const run = start(text());
      const { writeback, reads } = countingWriteback(run.projection);
      let state = run.state;
      for (const [row, at, typed] of [
        [10, "end", "x"],
        [10, "end", "ש"],
        [250, "start", "x"],
        [7, "middle", "ל"],
      ] as const) {
        let position = -1;
        state.doc.descendants((node, offset) => {
          if (node.isText && node.text === cells[row]) {
            position = at === "start" ? offset : at === "end" ? offset + node.nodeSize : offset + 3;
          }
        });
        const cell = cells[row]!;
        const split = at === "start" ? 0 : at === "end" ? cell.length : 3;
        cells[row] = `${cell.slice(0, split)}${typed}${cell.slice(split)}`;
        state = state.apply(state.tr.insertText(typed, position));
        reads.length = 0;
        const snapshot = writeback.project(state.doc);
        expect(snapshot.source).toBe(text());
        expect(writeback.prepare(snapshot).status).toBe("accepted");
        expect(reads.filter((length) => length > tail.length * 2)).toEqual([]);
        // A fresh check of the whole text agrees, and the text opens again as the document.
        const fresh = new ScientMarkdownWriteback(
          withProjectedDocument(run.projection, state.doc),
          parseScientMarkdownBlock,
        );
        const whole = checkWholeText(fresh, state.doc, fresh.project(state.doc).projected);
        expect(whole.result.status).toBe("accepted");
        expect(
          reopensAs(state.doc, snapshot.source, snapshot.projected.blockRanges, whole.ledger),
        ).toBe(true);
      }
    }
  });

  it.each([
    ["a row not led by `|`", "\\$ open\n\n| A | B |\n| --- | --- |\none | two |\n", "one"],
    ["the header row", "\\$ open\n\n| A | one |\n| --- | --- |\n| a | b |\n", "one"],
  ])(
    "checks typing in %s against the whole text while a `$` looks ahead into it",
    (_n, source, cell) => {
      const run = start(source);
      const { writeback, reads } = countingWriteback(run.projection);
      let position = -1;
      run.state.doc.descendants((node, offset) => {
        if (node.isText && node.text === cell) position = offset + node.nodeSize;
      });
      const state = run.state.apply(run.state.tr.insertText("x", position));
      const snapshot = writeback.project(state.doc);
      const edited = source.replace(cell, `${cell}x`);
      expect(snapshot.source).toBe(edited);
      expect(writeback.prepare(snapshot).status).toBe("accepted");
      // The table was read again from the whole text.
      expect(reads).toContain(edited.slice(edited.indexOf("| A")).trimEnd().length);
    },
  );

  it("reads a `|`-led table once, in context, for a key that adds syntax", () => {
    const rows = Array.from({ length: 40 }, (_, i) => `| cell ${i} | שלום ${i} |`);
    for (const [led, inserted] of [
      [true, "$"],
      [true, "["],
      [true, "\\"],
      [false, "$"],
    ] as const) {
      const lines = led ? rows : rows.map((row) => row.slice(2, -2));
      const source = `Intro.\n\n| A | B |\n| --- | --- |\n${lines.join("\n")}\n\nAfter.\n`;
      const run = start(source);
      const { writeback, reads } = countingWriteback(run.projection);
      let position = -1;
      run.state.doc.descendants((node, offset) => {
        if (node.isText && node.text === "cell 20") position = offset + 5;
      });
      const state = run.state.apply(run.state.tr.insertText(inserted, position));
      const snapshot = writeback.project(state.doc);
      expect(snapshot.source).toBe(source.replace("cell 20", `cell ${inserted}20`));
      expect(writeback.prepare(snapshot).status).toBe("accepted");
      const table = snapshot.source.slice(
        snapshot.source.indexOf("| A"),
        snapshot.source.indexOf("\n\nAfter"),
      );
      // Read alone (rows not led by `|` only) and in context.
      expect(reads.filter((length) => length === table.length)).toHaveLength(led ? 1 : 2);
      expect(reopensAs(state.doc, snapshot.source, snapshot.projected.blockRanges)).toBe(true);
    }
  });

  it("reads a header edit alone: a `$` pair across its `|` makes the ledger miscount its cells", () => {
    const source = "Intro.\n\n| A | $B |\n| --- | --- |\n| a | b |\n";
    const run = start(source);
    let position = -1;
    run.state.doc.descendants((node, offset) => {
      if (node.isText && node.text === "A") position = offset + 1;
    });
    const tr = run.state.tr.insertText("$", position);
    const projected = projectScientMarkdownSource(run.projection, run.state.apply(tr).doc);
    // Kept raw, `A$ | $B` would be one math cell to the ledger, against two delimiter cells.
    expect(projected.source).not.toContain("| A$ | $B |");
    step(run, tr, () => 0.9);
  });

  it("checks typing next to a definition against the whole text: the line may be its title", () => {
    for (const title of ['"Hello"', "'Hello'", "(Hello)"]) {
      const run = start(`Use [a] here.\n\n[a]: https://a.org\n${title} more\n`);
      let state = run.state;
      let refused = false;
      for (let deleted = 0; deleted < " more".length && !refused; deleted++) {
        const paragraph = state.doc.lastChild!;
        const at = state.doc.content.size - paragraph.nodeSize + 1 + title.length;
        const next = typed({ ...run, state }, state.tr.delete(at, at + 1));
        refused = next.result.status === "refused";
        if (!refused) {
          expect(reopensAs(next.state.doc, next.projected.source, next.projected.blockRanges)).toBe(
            true,
          );
        }
        state = next.state;
      }
      // Alone on its line, the text would be the definition's title, not a paragraph.
      expect(refused).toBe(true);
    }
  });

  it("writes math as `\\(…\\)` when a letter typed before its `$` would end it", () => {
    for (const [source, written] of [
      ["Text $z$ end\n", "Text a\\(z\\) end\n"],
      ["| x | y |\n|---|---|\n| q | b $z$ |\n", "| x | y |\n|---|---|\n| q | b a\\(z\\) |\n"],
    ]) {
      const run = start(source!);
      let position = -1;
      run.state.doc.descendants((node, offset) => {
        if (node.type.name === "inline_math") position = offset;
      });
      const { projected, result, state } = typed(run, run.state.tr.insertText("a", position));
      expect(result.status).toBe("accepted");
      expect(projected.source).toBe(written);
      expect(reopensAs(state.doc, projected.source, projected.blockRanges)).toBe(true);
    }
  });

  it.each([
    ["before math starting a cell", "| q | $z$ |", "| q | a\\(z\\) |", "before-math"],
    ["after math ending a cell", "| q | $z$ |", "| q | $z$ b |", "after-math"],
    ["into an empty cell", "| q |  |", "| q | a |", "empty"],
    ["away from a cell's start", "| q | b $z$ |", "| q | $z$ |", "remove"],
    ["from the end of a cell after math", "| q | $z$ b |", "| q | $z$ |", "remove-end"],
    ["into a header cell before math", "HEADER", "", "header"],
  ])("writes text added or removed %s in place", (_name, row, written, how) => {
    const header = how === "header" ? "| x | $h$ |" : "| x | y |";
    const source = `Intro.\n\n${header}\n|---|:-:|\n${how === "header" ? "| q | r |" : row}\n|  s |t|\n`;
    const expected =
      how === "header"
        ? source.replace("| x | $h$ |", "| x | a\\(h\\) |")
        : source.replace(row, written);
    const run = start(source);
    let tr: Transaction | null = null;
    run.state.doc.descendants((node, offset) => {
      if (tr) return false;
      if (node.type.name === "inline_math" && (how === "before-math" || how === "header")) {
        tr = run.state.tr.insertText("a", offset);
      } else if (node.type.name === "inline_math" && how === "after-math") {
        tr = run.state.tr.insertText(" b", offset + node.nodeSize);
      } else if (node.type.name === "table_cell" && node.content.size === 0 && how === "empty") {
        tr = run.state.tr.insertText("a", offset + 1);
      } else if (
        node.isText &&
        ((node.text === "b " && how === "remove") || (node.text === " b" && how === "remove-end"))
      ) {
        tr = run.state.tr.delete(offset, offset + 2);
      }
      return true;
    });
    const { projected, result, state } = typed(run, tr!);
    expect(result.status).toBe("accepted");
    // Only the cell changed: the other rows keep their padding and the delimiter row its form.
    expect(projected.source).toBe(expected);
    expect(reopensAs(state.doc, projected.source, projected.blockRanges)).toBe(true);
  });

  it("refuses an edit the parser cannot read instead of failing", () => {
    const run = start("[a]: https://a.org\n\nSetext\n===\n");
    const raw = run.state.doc.child(0);
    const { result } = typed(
      run,
      run.state.tr.setNodeMarkup(0, undefined, {
        ...raw.attrs,
        source: `${String(raw.attrs.source)}\nSetext\n===`,
      }),
    );
    expect(result.status).toBe("refused");
  });

  it("refuses a `$` that makes a later raw island read as two blocks", () => {
    // The ledger's `$` lookahead ends the HTML comment before the quote once a `$` precedes it.
    const run = start("a b\n\n<!--\nc\n> q\n");
    const { projected, result } = typed(run, run.state.tr.insertText("$", 3));
    expect(projected.source).toBe("a $b\n\n<!--\nc\n> q\n");
    expect(result).toMatchObject({ status: "refused" });
  });

  it("refuses typing in a fence that a `$` elsewhere makes the ledger read as a list", () => {
    const run = start("\\$\n\n```\na\n```\n");
    const inside = insideFirst(run.state.doc, "code_block");
    const { result } = typed(run, run.state.tr.insertText("1. ", inside));
    expect(result).toMatchObject({ status: "refused" });
    // The same typing without the `$` keeps its meaning and is written in place.
    const plain = start("b\n\n```\na\n```\n");
    const fine = typed(
      plain,
      plain.state.tr.insertText("1. ", insideFirst(plain.state.doc, "code_block")),
    );
    expect(fine.result.status).toBe("accepted");
    expect(fine.projected.source).toBe("b\n\n```\n1. a\n```\n");
  });

  it("escapes typed raw HTML that a minimal patch would leave as a tag", () => {
    const run = start("- item **bold**\n- second\n");
    let state = run.state;
    let projected = projectScientMarkdownSource(run.projection, state.doc);
    const at = textPositions(state.doc).at(-1)! - 3;
    for (const [offset, letter] of [..."<eco>"].entries()) {
      const next = typed({ ...run, state }, state.tr.insertText(letter, at + offset));
      expect(next.result.status).toBe("accepted");
      state = next.state;
      projected = next.projected;
    }
    expect(projected.source).toContain("\\<eco>");
    expect(reopensAs(state.doc, projected.source, projected.blockRanges)).toBe(true);
  });

  it("separates a new block after one that ended the file", () => {
    const run = start("Para\n\n```\nx\n```");
    const paragraph = scientMarkdownSchema.nodes.paragraph!.create(
      null,
      scientMarkdownSchema.text("new"),
    );
    const { projected, result } = typed(
      run,
      run.state.tr.insert(run.state.doc.content.size, paragraph),
    );
    expect(projected.source).toBe("Para\n\n```\nx\n```\n\nnew");
    expect(result.status).toBe("accepted");
  });

  it("writes only the edited window and says where the text changed", () => {
    const blocks = Array.from({ length: 200 }, (_, i) => `Paragraph ${i} שלום [ref][r] text.`);
    const source = `${blocks.join("\n\n")}\n\n[r]: https://example.org\n`;
    const run = start(source);
    const before = projectScientMarkdownSource(run.projection, run.state.doc);
    const position = textPositions(run.state.doc)[5_000]!;
    const state = run.state.apply(run.state.tr.insertText("Z", position));
    const projected = projectScientMarkdownSource(run.projection, state.doc);
    expect(before.source).toBe(source);
    expect(projected.change?.basedOn).toBe(source);
    expect(projected.change!.afterEnd - projected.change!.from).toBeLessThan(120);
    expect(projected.source).toBe(legacyProjection(run.projection, state.doc).source);
    // No definition changed: no whole-document reference read, no refresh.
    expect(
      refreshScientMarkdownReferences(withProjectedDocument(run.projection, state.doc), projected),
    ).toBeNull();
  });

  it("keeps a refused edit's open checks for the next edit, and drops them on undo", () => {
    const source = "Intro.\n\n<div>\nraw\n</div>\n\nAfter.\n";
    const run = start(source);
    let rawOffset = 0;
    run.state.doc.forEach((node, offset) => {
      if (node.type.name === "raw_block") rawOffset = offset;
    });
    const raw = run.state.doc.nodeAt(rawOffset)!;
    // An unclosed fence swallows the paragraph after it.
    const broken = run.state.apply(
      run.state.tr.setNodeMarkup(rawOffset, undefined, { ...raw.attrs, source: "```\nraw" }),
    );
    const projected = projectScientMarkdownSource(run.projection, broken.doc);
    const refused = prepareScientMarkdownSource(
      withProjectedDocument(run.projection, broken.doc),
      broken.doc,
      projected,
    );
    expect(refused.status).toBe("refused");
    // A later edit far from the island must not hide the broken boundary.
    const typed = broken.apply(broken.tr.insertText("!", 3));
    const again = prepareScientMarkdownSource(
      withProjectedDocument(run.projection, typed.doc),
      typed.doc,
      projectScientMarkdownSource(run.projection, typed.doc),
    );
    expect(again.status).toBe("refused");
    // Back to the accepted document: accepted again, without the earlier refusal's state.
    const back = prepareScientMarkdownSource(
      run.projection,
      run.state.doc,
      projectScientMarkdownSource(run.projection, run.state.doc),
    );
    expect(back).toMatchObject({ status: "accepted", projected: { source } });
  });

  it("moves a block's trivia to its next copy when the first copy is deleted", () => {
    const source = "# Title\nBody line.\n\nSecond.\n";
    const run = start(source);
    const heading = run.state.doc.child(0);
    // Paste a copy of the heading at the end, then delete the original.
    const pasted = run.state.apply(run.state.tr.insert(run.state.doc.content.size, heading));
    const first = projectScientMarkdownSource(run.projection, pasted.doc);
    expect(first.source).toBe(legacyProjection(run.projection, pasted.doc).source);
    const deleted = pasted.apply(pasted.tr.delete(0, heading.nodeSize));
    const second = projectScientMarkdownSource(run.projection, deleted.doc);
    expect(second.source).toBe(legacyProjection(run.projection, deleted.doc).source);
  });

  it.each([
    ["> See [x][a\n> b].", "[a b]"],
    ["> [a\n> b]", "[a b]"],
    ["- [x][a\n  b]", "[a b]"],
    ["> > [x][a\n> > b]", "[a b]"],
    ["[a\nb]", "[a b]"],
    ["[x][a b]", "[a b]"],
    ["| h |\n|---|\n| [x][a \\| b] |", "[a | b]"],
  ])("rebinds %j far from its changed definition as it reopens", (first, label) => {
    const spacers = "Other paragraph.\n\n".repeat(24);
    const source = `${first}\n\n${spacers}${label}: https://one.org\n`;
    const run = start(source);
    const hrefs = (doc: ProseMirrorNode) => {
      const found: string[] = [];
      doc.descendants((node) => {
        for (const mark of node.marks) if (mark.type.name === "link") found.push(mark.attrs.href);
      });
      return found;
    };
    expect(hrefs(run.state.doc)).toEqual(["https://one.org"]);
    const offset = run.state.doc.content.size - run.state.doc.lastChild!.nodeSize;
    const definition = run.state.doc.lastChild!;
    step(
      run,
      run.state.tr.setNodeMarkup(offset, undefined, {
        ...definition.attrs,
        source: String(definition.attrs.source).replace("one.org", "two.org"),
      }),
      () => 0,
    );
    const published = projectScientMarkdownSource(run.projection, run.accepted.doc).source;
    expect(published).toBe(source.replace("one.org", "two.org"));
    expect(hrefs(run.accepted.doc)).toEqual(["https://two.org"]);
    expect(hrefs(createScientMarkdownProjection(published).document)).toEqual(["https://two.org"]);
  });

  it("refreshes references from a changed definition without reading the whole document", () => {
    const body = Array.from({ length: 50 }, (_, i) => `Use [one][a] and [two][b] ${i}.`);
    const source = `${body.join("\n\n")}\n\n[a]: https://a.org\n\n[b]: https://b.org\n`;
    const run = start(source);
    let offset = -1;
    run.state.doc.forEach((node, pos) => {
      if (node.type.name === "raw_block" && String(node.attrs.source).startsWith("[a]:"))
        offset = pos;
    });
    const definition = run.state.doc.nodeAt(offset)!;
    const state = run.state.apply(
      run.state.tr.setNodeMarkup(offset, undefined, {
        ...definition.attrs,
        source: "[a]: https://changed.org",
      }),
    );
    const projected = projectScientMarkdownSource(run.projection, state.doc);
    const refreshed = refreshScientMarkdownReferences(
      withProjectedDocument(run.projection, state.doc),
      projected,
    )!;
    expect(refreshed.projection.parseEnvironment.references?.A?.href).toBe("https://changed.org");
    expect(refreshed.replacements).toHaveLength(50);
    expect(
      sameScientMarkdownReferences(
        refreshed.projection.parseEnvironment,
        wholeDocumentReferences(projected.source),
      ),
    ).toBe(true);
    // Blocks that do not use the changed label keep their baseline nodes.
    expect(refreshed.projection.baselineDocument.lastChild).toBe(
      run.projection.baselineDocument.lastChild,
    );
  });
});
