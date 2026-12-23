import {
  createMarkdownSourceLedger,
  updateMarkdownSourceLedger,
  type MarkdownLedgerUpdate,
  type MarkdownSourceBlock,
  type MarkdownSourceLedger,
} from "@scientfactory/scient-markdown";
import type { Node as ProseMirrorNode } from "prosemirror-model";

import type {
  MarkdownParseEnvironment,
  ScientMarkdownProjectedSource,
  ScientMarkdownProjection,
  ScientMarkdownWritebackResult,
} from "./projection";
import { scientMarkdownReferenceDefinitions } from "./referenceLinks";
import { scientMarkdownParser } from "./schema";
import {
  hasSameProjectedContent,
  hasSameWritebackContent,
  parseWithContext,
  patchTextBlock,
  serializeNode,
  sourceCopyIdOf,
  sourceIdOf,
} from "./writebackBlocks";
import {
  isInlineEdit,
  isInlineTextEdit,
  readsAsPipeTable,
  tableBodyStartOf,
} from "./writebackInline";

/**
 * Incremental rich → source writeback. A new document differs from the last one written in a
 * window of top-level nodes: only it and its neighbours are written again, and only what the
 * edit can affect is checked again, in place for in-line typing, else against a whole ledger.
 */

type ParseScientMarkdownBlock = (
  block: MarkdownSourceBlock,
  environment: MarkdownParseEnvironment,
) => ProseMirrorNode;

const BOUNDARY_MESSAGE =
  "This edit changes the boundary of neighbouring content. Your input is kept; finish the source or undo the change.";
const SPLIT_BLOCK_MESSAGE =
  "This edit cannot be represented faithfully in Markdown. Your input is kept; correct it or undo the change.";
const READ_BACK_MESSAGE =
  "This edit would read back differently from what you entered. Your input is kept; correct it or undo the change.";
const SURROGATE_MESSAGE =
  "This edit splits a Unicode character. Your input is kept; undo the change and select the complete character.";

const BYTE_ORDER_MARK = "\uFEFF";
/** A blank line: no block's lines (a definition's title, a lazy or setext line) run across one. */
const BLANK_LINE = /(?:\r\n|\r|\n)[ \t]*(?:\r\n|\r|\n)/u;

/** A ledger of `source`, or null when the parser cannot read it: the edit is then refused. */
function readLedger(source: string): MarkdownSourceLedger | null {
  try {
    return createMarkdownSourceLedger(source);
  } catch {
    return null;
  }
}

function isIsland(node: ProseMirrorNode): boolean {
  return node.type.name === "raw_block" || node.type.name === "footnote_definition";
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/** Whether `text` has an unpaired surrogate at an index in `[from, to)`. */
function hasLoneSurrogate(text: string, from: number, to: number): boolean {
  for (let index = Math.max(0, from); index < Math.min(text.length, to); index += 1) {
    const code = text.charCodeAt(index);
    if (isHighSurrogate(code)) {
      if (!isLowSurrogate(text.charCodeAt(index + 1))) return true;
      index += 1;
    } else if (isLowSurrogate(code) && !isHighSurrogate(text.charCodeAt(index - 1))) return true;
  }
  return false;
}

function refusal(
  projected: ScientMarkdownProjectedSource,
  reason: string,
): ScientMarkdownWritebackResult {
  return { status: "refused", reason, proposedSource: projected.source };
}

/** The union of two ascending index lists, ascending. */
function mergeIndexes(left: readonly number[], right: readonly number[]): readonly number[] {
  if (right.length === 0) return left;
  if (left.length === 0) return right;
  const merged: number[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    const next =
      j >= right.length || (i < left.length && left[i]! <= right[j]!) ? left[i++]! : right[j++]!;
    if (merged.at(-1) !== next) merged.push(next);
  }
  return merged;
}

/** `[oldStart, oldEnd)` of an earlier text became `[newStart, newEnd)` of a later one. */
interface ChangedRegion {
  readonly oldStart: number;
  readonly oldEnd: number;
  readonly newStart: number;
  readonly newEnd: number;
}

/**
 * A ledger of an earlier text and the regions, ascending and apart, where a snapshot's text
 * differs from it (none: the texts are equal). Separate regions keep a later ledger update to
 * a few small windows after edits far apart.
 */
interface LedgerAnchor {
  readonly ledger: MarkdownSourceLedger;
  readonly regions: readonly ChangedRegion[];
}

/** Regions an anchor keeps apart; past it, the two closest merge. */
const ANCHOR_REGIONS = 8;

function growth(region: ChangedRegion): number {
  return region.newEnd - region.newStart - (region.oldEnd - region.oldStart);
}

/**
 * `anchor` after the text it describes had `[from, beforeEnd)` replaced, the new text ending
 * at `afterEnd`. Regions the edit overlaps or touches merge with it; later ones move.
 */
function anchorAfterEdit(
  anchor: LedgerAnchor,
  from: number,
  beforeEnd: number,
  afterEnd: number,
): LedgerAnchor {
  const shift = afterEnd - beforeEnd;
  const regions = anchor.regions;
  const next: ChangedRegion[] = [];
  let index = 0;
  // Growth of the regions before a point maps it back to the earlier text.
  let grown = 0;
  for (; index < regions.length && regions[index]!.newEnd < from; index += 1) {
    next.push(regions[index]!);
    grown += growth(regions[index]!);
  }
  let newStart = from;
  let oldStart = from - grown;
  let end = beforeEnd;
  for (; index < regions.length && regions[index]!.newStart <= beforeEnd; index += 1) {
    const region = regions[index]!;
    if (region.newStart < newStart) {
      newStart = region.newStart;
      oldStart = region.oldStart;
    }
    end = Math.max(end, region.newEnd);
    grown += growth(region);
  }
  next.push({ oldStart, oldEnd: end - grown, newStart, newEnd: end + shift });
  for (; index < regions.length; index += 1) {
    const region = regions[index]!;
    next.push({ ...region, newStart: region.newStart + shift, newEnd: region.newEnd + shift });
  }
  while (next.length > ANCHOR_REGIONS) {
    let closest = 0;
    for (let at = 1; at < next.length - 1; at += 1) {
      if (
        next[at + 1]!.newStart - next[at]!.newEnd <
        next[closest + 1]!.newStart - next[closest]!.newEnd
      ) {
        closest = at;
      }
    }
    const [left, right] = [next[closest]!, next[closest + 1]!];
    next.splice(closest, 2, {
      oldStart: left.oldStart,
      oldEnd: right.oldEnd,
      newStart: left.newStart,
      newEnd: right.newEnd,
    });
  }
  return { ledger: anchor.ledger, regions: next };
}

/** A ledger of a snapshot's whole text and the ranges of it whose blocks were read again. */
interface ContextLedger {
  readonly ledger: MarkdownSourceLedger;
  /** Null: every block. */
  readonly reread: readonly SourceRange[] | null;
}

/** The text a range of a snapshot's source replaced in the source it was derived from. */
export interface ScientMarkdownSourceChange {
  /** The source this change applies to. */
  readonly basedOn: string;
  /** Every difference lies in `basedOn[from, beforeEnd)` → `source[from, afterEnd)`. */
  readonly from: number;
  readonly beforeEnd: number;
  readonly afterEnd: number;
}

type SourceRange = { readonly from: number; readonly to: number };

/** Range objects of an earlier snapshot that a new one may share where they did not move. */
interface InheritedRanges {
  readonly ranges: ReadonlyArray<SourceRange>;
  readonly reusable: (index: number) => boolean;
  readonly baseIndex: (index: number) => number;
}

class WritebackSnapshot {
  /** Node indexes, ascending, that must still be shown to read back as written. */
  pending: readonly number[];
  /** The source's blocks, as a fresh parse reads them, are one per node and in its range. */
  boundaryProven: boolean;
  /** The source's reference definitions are the projection's. */
  referencesConfirmed: boolean;
  /** Whether the source has an unpaired surrogate; null until known. */
  loneSurrogate: boolean | null;
  anchor: LedgerAnchor | null;
  private ranges: ReadonlyArray<SourceRange> | null = null;
  private inherited: InheritedRanges | null;
  readonly projected: ScientMarkdownProjectedSource;

  constructor(
    readonly writeback: ScientMarkdownWriteback,
    readonly document: ProseMirrorNode,
    readonly nodes: readonly ProseMirrorNode[],
    readonly direct: readonly boolean[],
    readonly originals: ReadonlyArray<MarkdownSourceBlock | undefined>,
    readonly sources: readonly string[],
    readonly separators: readonly string[],
    readonly starts: readonly number[],
    readonly source: string,
    /** Indexes of raw blocks and footnote definitions, ascending. */
    readonly islands: readonly number[],
    checks: {
      readonly pending: readonly number[];
      readonly boundaryProven: boolean;
      readonly referencesConfirmed: boolean;
      readonly loneSurrogate: boolean | null;
      readonly anchor: LedgerAnchor | null;
    },
    change: ScientMarkdownSourceChange | null,
    inherited: InheritedRanges | null = null,
  ) {
    this.pending = checks.pending;
    this.boundaryProven = checks.boundaryProven;
    this.referencesConfirmed = checks.referencesConfirmed;
    this.loneSurrogate = checks.loneSurrogate;
    this.anchor = checks.anchor;
    this.inherited = inherited;
    const snapshot = this;
    this.projected = {
      source,
      // Built on first read: most callers keep only the text.
      get blockRanges() {
        return snapshot.blockRanges();
      },
      change,
    };
    snapshots.set(this.projected, this);
  }

  /** One `{ from, to }` per node: where its own source is (its separator excluded). */
  blockRanges(): ReadonlyArray<SourceRange> {
    if (this.ranges) return this.ranges;
    const inherited = this.inherited;
    const ranges = this.nodes.map((_, index) =>
      inherited?.reusable(index)
        ? inherited.ranges[inherited.baseIndex(index)]!
        : { from: this.rangeFrom(index), to: this.rangeTo(index) },
    );
    this.ranges = ranges;
    this.inherited = null;
    return ranges;
  }

  /** The ranges if they were already built. */
  materializedRanges(): ReadonlyArray<SourceRange> | null {
    return this.ranges;
  }

  rangeFrom(index: number): number {
    return this.starts[index]!;
  }

  rangeTo(index: number): number {
    return this.starts[index]! + this.sources[index]!.length;
  }

  /** The first node whose source or separator reaches past `offset`. */
  nodeAt(offset: number): number {
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  }
}

/**
 * Share range objects of nodes before `from`, and after `to` when the text there did not move.
 * Built here so the closures hold numbers only, never the earlier snapshot.
 */
function inheritRanges(
  ranges: ReadonlyArray<SourceRange> | null,
  from: number,
  to: number,
  shift: number,
  delta: number,
): InheritedRanges | null {
  if (!ranges) return null;
  return {
    ranges,
    reusable: (index) => index < from || (index >= to && shift === 0),
    baseIndex: (index) => (index < from ? index : index - delta),
  };
}

/** The projection's ledger as the anchor of `source`: they differ only between the affixes. */
function anchorTo(ledger: MarkdownSourceLedger, source: string): LedgerAnchor {
  const before = ledger.source;
  if (before === source) return { ledger, regions: [] };
  const shortest = Math.min(before.length, source.length);
  let prefix = 0;
  while (prefix < shortest && before.charCodeAt(prefix) === source.charCodeAt(prefix)) prefix += 1;
  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    before.charCodeAt(before.length - 1 - suffix) === source.charCodeAt(source.length - 1 - suffix)
  )
    suffix += 1;
  return {
    ledger,
    regions: [
      {
        oldStart: prefix,
        oldEnd: before.length - suffix,
        newStart: prefix,
        newEnd: source.length - suffix,
      },
    ],
  };
}

/** `base` with `[from, oldTo)` replaced by `middle`. */
function splice<T>(base: readonly T[], from: number, oldTo: number, middle: readonly T[]): T[] {
  return [...base.slice(0, from), ...middle, ...base.slice(oldTo)];
}

/** The snapshot each `projectScientMarkdownSource` result was read from. */
const snapshots = new WeakMap<ScientMarkdownProjectedSource, WritebackSnapshot>();

function normalizedReferenceText(text: string): string {
  return scientMarkdownParser.tokenizer.utils.normalizeReference(text);
}

/** Labels whose definition differs between two environments. */
function changedReferenceLabels(
  before: MarkdownParseEnvironment,
  after: MarkdownParseEnvironment,
): Set<string> {
  const a = before.references ?? {};
  const b = after.references ?? {};
  const labels = new Set([...Object.keys(a), ...Object.keys(b)]);
  return new Set(
    [...labels].filter(
      (label) => a[label]?.href !== b[label]?.href || a[label]?.title !== b[label]?.title,
    ),
  );
}

/**
 * Text markdown-it may read as another label: a line break drops quote and list prefixes, and
 * a table cell unescapes `\|`.
 */
const LABEL_READ_OTHERWISE = /[\r\n|]/u;

/**
 * The labels a block's text can look a reference up by, normalized like markdown-it: the text
 * of every innermost `[…]` (escaped brackets kept), which holds every link label, collapsed and
 * shortcut reference included. `null` stands for text it may read as any label.
 */
function referenceLabelsOf(source: string): Array<string | null> {
  const labels: Array<string | null> = [];
  let open = -1;
  for (let index = 0; index < source.length; index += 1) {
    const char = source.charCodeAt(index);
    if (char === 0x5c) index += 1;
    else if (char === 0x5b) open = index;
    else if (char === 0x5d && open >= 0) {
      const text = source.slice(open + 1, index);
      labels.push(LABEL_READ_OTHERWISE.test(text) ? null : normalizedReferenceText(text));
      open = -1;
    }
  }
  return labels;
}

/** Whether a block can read a reference with one of `labels`; otherwise it parses the same. */
function mayUseReference(source: string, labels: ReadonlySet<string>): boolean {
  return (
    labels.size > 0 &&
    source.includes("[") &&
    referenceLabelsOf(source).some((label) => label === null || labels.has(label))
  );
}

interface WrittenSource {
  readonly original: MarkdownSourceBlock | undefined;
  readonly source: string;
}

/** A narrow patch of `original`, proven to read back alone as the node that writes it. */
interface NarrowSource {
  readonly original: MarkdownSourceBlock;
  readonly source: string;
}

/** The rich → source writeback of one projection. */
export class ScientMarkdownWriteback {
  private blockIndexes: Map<string, number> | null = null;
  private baselineNodes: ReadonlyMap<string, ProseMirrorNode> | null = null;
  /**
   * The source each node writes for the block it was read from. Pure, so an entry may be
   * replaced when the same node object also appears as a copy of another block.
   */
  private readonly sourceOfNode = new WeakMap<ProseMirrorNode, WrittenSource>();
  /**
   * Text already published for a node by an adopted snapshot, for each block it was read from
   * (one node object can stand in several places). Not derivable from the node, so it is kept
   * apart from `sourceOfNode` and never replaced by a recomputation.
   */
  private readonly published = new WeakMap<ProseMirrorNode, WrittenSource[]>();
  /**
   * The narrow patch a node writes, proven to read back alone as the node: evidence for edits
   * inside one line (`isInlineEdit`), and the base of the node's next edit. Every other check
   * reads the block a fresh parse of the whole text gives the node.
   */
  private readonly narrow = new WeakMap<ProseMirrorNode, NarrowSource>();
  /** The last snapshot written; the base of the next one. Owns `idCounts`. */
  private latest: WritebackSnapshot | null = null;
  /** How many top-level nodes of `latest` carry each source id. */
  private idCounts = new Map<string, number>();

  constructor(
    readonly projection: ScientMarkdownProjection,
    private readonly parseBlock: ParseScientMarkdownBlock,
  ) {}

  private get ledger(): MarkdownSourceLedger {
    return this.projection.ledger;
  }

  private blockIndex(id: string | null): number | undefined {
    if (id === null) return undefined;
    if (!this.blockIndexes) {
      this.blockIndexes = new Map(this.ledger.blocks.map((block, index) => [block.id, index]));
    }
    return this.blockIndexes.get(id);
  }

  private block(id: string | null): MarkdownSourceBlock | undefined {
    const index = this.blockIndex(id);
    return index === undefined ? undefined : this.ledger.blocks[index];
  }

  /** The first top-level node of the baseline document with this source id. */
  private baseline(id: string | null): ProseMirrorNode | undefined {
    if (id === null) return undefined;
    const baseline = this.projection.baselineDocument;
    const index = this.blockIndex(id);
    // A projection's baseline has one node per ledger block; check before trusting the index.
    if (index !== undefined && index < baseline.childCount) {
      const node = baseline.child(index);
      if (sourceIdOf(node) === id && this.firstBaselineIndexIs(id, index)) return node;
    }
    if (!this.baselineNodes) {
      const nodes = new Map<string, ProseMirrorNode>();
      baseline.forEach((node) => {
        const sourceId = sourceIdOf(node);
        if (sourceId !== null && !nodes.has(sourceId)) nodes.set(sourceId, node);
      });
      this.baselineNodes = nodes;
    }
    return this.baselineNodes.get(id);
  }

  private baselineIdsUnique: boolean | null = null;

  private firstBaselineIndexIs(id: string, index: number): boolean {
    if (this.baselineIdsUnique === null) {
      // Ledger ids are unique, and so are the baseline's when it is aligned with the ledger.
      const baseline = this.projection.baselineDocument;
      const blocks = this.ledger.blocks;
      let aligned = baseline.childCount === blocks.length;
      for (let i = 0; aligned && i < blocks.length; i += 1) {
        aligned = sourceIdOf(baseline.child(i)) === blocks[i]!.id;
      }
      this.baselineIdsUnique = aligned;
    }
    return (
      this.baselineIdsUnique && sourceIdOf(this.projection.baselineDocument.child(index)) === id
    );
  }

  /**
   * The source one node writes. Pure in (node, the block it was read from); a `previous`
   * version of the node with a proven patch spares proving what they share again.
   */
  private nodeSource(
    node: ProseMirrorNode,
    original: MarkdownSourceBlock | undefined,
    direct: boolean,
    previous?: ProseMirrorNode,
  ): string {
    const kept = this.published.get(node)?.find((written) => written.original === original);
    if (kept !== undefined) return kept.source;
    const cached = this.sourceOfNode.get(node);
    if (cached !== undefined && cached.original === original) return cached.source;
    const baseline = original ? this.baseline(original.id) : undefined;
    let source: string;
    if (
      original &&
      baseline &&
      (direct ? baseline.eq(node) : hasSameProjectedContent(baseline, node))
    ) {
      source = original.source;
    } else {
      const narrow = original && baseline && this.narrowPatch(node, original, baseline, previous);
      source = narrow ? narrow.source : serializeNode(node, this.ledger.lineEnding);
      if (narrow) this.narrow.set(node, narrow);
    }
    this.sourceOfNode.set(node, { original, source });
    return source;
  }

  /**
   * A narrow patch of `original` reading back alone as `node`; what it shares with `previous`'s
   * proven patch is not proven again. An edit outside `isInlineEdit` (syntax the ledger reads
   * its own way) is read back as a fresh parse would, alone, unless the table is one the ledger
   * reads row by row as markdown-it does (`readsAsPipeTable`), each row already proven.
   */
  private narrowPatch(
    node: ProseMirrorNode,
    original: MarkdownSourceBlock,
    baseline: ProseMirrorNode,
    previous: ProseMirrorNode | undefined,
  ): NarrowSource | null {
    const proven = previous && this.narrow.get(previous)?.original === original;
    const patch = patchTextBlock(
      original,
      baseline,
      node,
      this.projection.parseEnvironment,
      proven ? previous : undefined,
    );
    if (!patch) return null;
    const table = node.type.name === "table";
    const body = table ? tableBodyStartOf(patch.source, 0) : -1;
    if (!(
      patch.edits.every((edit) =>
        isInlineEdit(patch.source, edit.start, edit.end, edit.removed, body),
      ) ||
      (table && readsAsPipeTable(patch.source, patch.edits)) ||
      this.readsBackAlone(node, patch.source)
    ))
      return null;
    return { original, source: patch.source };
  }

  /** Whether `source`, parsed alone as a fresh parse reads it, is one block that is `node`. */
  private readsBackAlone(node: ProseMirrorNode, source: string): boolean {
    const local = readLedger(source);
    return (
      local !== null &&
      local.blocks.length === 1 &&
      hasSameWritebackContent(
        node,
        this.parseBlock(local.blocks[0]!, this.projection.parseEnvironment),
      )
    );
  }

  private originalOf(node: ProseMirrorNode, direct: boolean): MarkdownSourceBlock | undefined {
    return direct ? this.block(sourceIdOf(node)) : this.block(sourceCopyIdOf(node));
  }

  /** A front matter node inserted at the top: the document's leading trivia moves after it. */
  private insertsFrontMatter(nodes: readonly ProseMirrorNode[], originals: readonly unknown[]) {
    return nodes[0]?.attrs.sourceKind === "yaml" && originals[0] === undefined;
  }

  private leadingText(insertsFrontMatter: boolean): string {
    const prefix = this.ledger.prefix;
    if (!insertsFrontMatter) return prefix;
    return prefix.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK : "";
  }

  private separator(
    index: number,
    nodes: readonly ProseMirrorNode[],
    direct: readonly boolean[],
    originals: ReadonlyArray<MarkdownSourceBlock | undefined>,
    insertsFrontMatter: boolean,
  ): string {
    const ledger = this.ledger;
    if (index === 0 && insertsFrontMatter) {
      const trivia = ledger.prefix.replace(/^\uFEFF/u, "");
      if (trivia) return ledger.lineEnding + trivia;
    }
    const original = originals[index];
    const next = nodes[index + 1];
    const nextId = next ? sourceIdOf(next) : null;
    if (direct[index] && original) {
      const successor = this.ledger.blocks[this.blockIndex(original.id)! + 1]?.id ?? null;
      // Its own trailing text when its original successor follows (or, for the last block,
      // nothing does): a block that was last has no separator to offer a new node after it.
      if (successor === nextId && (successor === null) === (next === undefined)) {
        return original.trailing;
      }
    }
    if (index < nodes.length - 1) return `${ledger.lineEnding}${ledger.lineEnding}`;
    return ledger.hasFinalLineEnding ? ledger.lineEnding : "";
  }

  /** The source of `document`. Same document, same result object. */
  project(document: ProseMirrorNode): WritebackSnapshot {
    // The first edit derives from the opened document when its text is the ledger's.
    const base = this.latest ?? this.baselineBase();
    if (base?.document === document) return base;
    const next = base ? this.derive(base, document) : this.build(document);
    this.latest = next;
    return next;
  }

  /** The snapshot of the opened document, when it writes the ledger's text as it stands. */
  private baselineBase(): WritebackSnapshot | null {
    const document = this.projection.baselineDocument;
    const nodes: ProseMirrorNode[] = [];
    document.forEach((node) => nodes.push(node));
    const snapshot = this.baselineSnapshot(document, nodes);
    if (snapshot) this.countIds(nodes);
    return snapshot;
  }

  private countIds(nodes: readonly ProseMirrorNode[]): void {
    this.idCounts = new Map();
    for (const node of nodes) {
      const id = sourceIdOf(node);
      if (id !== null) this.idCounts.set(id, (this.idCounts.get(id) ?? 0) + 1);
    }
  }

  /** Every node from scratch (no earlier snapshot of this projection). */
  private build(document: ProseMirrorNode): WritebackSnapshot {
    const nodes: ProseMirrorNode[] = [];
    document.forEach((node) => nodes.push(node));
    this.countIds(nodes);
    const fast = this.baselineSnapshot(document, nodes);
    if (fast) return fast;
    const seen = new Set<string>();
    const direct = nodes.map((node) => {
      const id = sourceIdOf(node);
      if (id === null || seen.has(id) || this.blockIndex(id) === undefined) return false;
      seen.add(id);
      return true;
    });
    const originals = nodes.map((node, index) => this.originalOf(node, direct[index]!));
    const sources = nodes.map((node, index) =>
      this.nodeSource(node, originals[index], direct[index]!),
    );
    const insertsFrontMatter = this.insertsFrontMatter(nodes, originals);
    const separators = nodes.map((_, index) =>
      this.separator(index, nodes, direct, originals, insertsFrontMatter),
    );
    const starts: number[] = [];
    const parts: string[] = [this.leadingText(insertsFrontMatter)];
    let offset = parts[0]!.length;
    for (let index = 0; index < nodes.length; index += 1) {
      starts.push(offset);
      parts.push(sources[index]!, separators[index]!);
      offset += sources[index]!.length + separators[index]!.length;
    }
    const source = parts.join("");
    const islands = nodes.flatMap((node, index) => (isIsland(node) ? [index] : []));
    return new WritebackSnapshot(
      this,
      document,
      nodes,
      direct,
      originals,
      sources,
      separators,
      starts,
      source,
      islands,
      {
        pending: nodes.map((_, index) => index),
        boundaryProven: false,
        referencesConfirmed: false,
        loneSurrogate: null,
        anchor: anchorTo(this.ledger, source),
      },
      null,
    );
  }

  /**
   * The baseline document writes back its ledger text unchanged: one node per ledger block,
   * each followed by its own trivia. Proven from offsets alone, without building the text.
   */
  private baselineSnapshot(
    document: ProseMirrorNode,
    nodes: readonly ProseMirrorNode[],
  ): WritebackSnapshot | null {
    const ledger = this.ledger;
    const blocks = ledger.blocks;
    if (document !== this.projection.baselineDocument || blocks.length !== nodes.length) {
      return null;
    }
    if (blocks.length === 0 || ledger.prefix.length !== blocks[0]!.start) return null;
    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index]!;
      const end = blocks[index + 1]?.start ?? ledger.source.length;
      if (
        sourceIdOf(nodes[index]!) !== block.id ||
        block.start + block.source.length + block.trailing.length !== end ||
        this.baseline(block.id) !== nodes[index]
      )
        return null;
    }
    // Ledger ids are unique, so each node is its block's first, direct reader.
    return new WritebackSnapshot(
      this,
      document,
      nodes,
      nodes.map(() => true),
      blocks,
      blocks.map((block) => block.source),
      blocks.map((block) => block.trailing),
      blocks.map((block) => block.start),
      ledger.source,
      nodes.flatMap((node, index) => (isIsland(node) ? [index] : [])),
      {
        pending: [],
        boundaryProven: true,
        referencesConfirmed: false,
        loneSurrogate: null,
        anchor: { ledger, regions: [] },
      },
      null,
    );
  }

  /**
   * The snapshot of `document` from `base`: only the window of top-level nodes that are not the
   * same objects, their neighbours and nodes whose duplicated source id changes owner are
   * recomputed (all of them when the documents share no node at either end).
   */
  private derive(base: WritebackSnapshot, document: ProseMirrorNode): WritebackSnapshot {
    const oldNodes = base.nodes;
    const oldCount = oldNodes.length;
    const newCount = document.childCount;
    const shortest = Math.min(oldCount, newCount);
    let start = 0;
    while (start < shortest && oldNodes[start] === document.child(start)) start += 1;
    let kept = 0;
    while (
      kept < shortest - start &&
      oldNodes[oldCount - 1 - kept] === document.child(newCount - 1 - kept)
    )
      kept += 1;
    const oldEnd = oldCount - kept;
    const newEnd = newCount - kept;
    const delta = newCount - oldCount;
    const windowNodes: ProseMirrorNode[] = [];
    for (let index = start; index < newEnd; index += 1) windowNodes.push(document.child(index));
    const nodes = [...oldNodes.slice(0, start), ...windowNodes, ...oldNodes.slice(oldEnd)];
    const readers = this.firstReaders(base, nodes, start, oldEnd, newEnd);

    // Recompute the window, the node before it (its separator reads the next node), the node
    // after it (it may become first or last) and nodes that became or stopped being first.
    const from = Math.max(0, start - 1);
    const to = Math.max(Math.min(newCount, newEnd + 1), ...readers.moved.map((index) => index + 1));
    const oldTo = to - delta;
    const range = Array.from({ length: to - from }, (_, offset) => from + offset);
    const direct = splice(
      base.direct,
      from,
      oldTo,
      range.map((index) => {
        // Nodes before the window keep their status: no first node can move before them.
        if (index < start) return base.direct[index]!;
        const id = sourceIdOf(nodes[index]!);
        if (id === null || this.blockIndex(id) === undefined) return false;
        const first = readers.first.get(id);
        if (first !== undefined) return first === index;
        return index < newEnd || base.direct[index - delta]!;
      }),
    );
    const originals = splice(
      base.originals,
      from,
      oldTo,
      range.map((index) => this.originalOf(nodes[index]!, direct[index]!)),
    );
    const sources = splice(
      base.sources,
      from,
      oldTo,
      range.map((index) =>
        this.nodeSource(
          nodes[index]!,
          originals[index],
          direct[index]!,
          delta === 0 ? base.nodes[index] : undefined,
        ),
      ),
    );
    const insertsFrontMatter = this.insertsFrontMatter(nodes, originals);
    const separators = splice(
      base.separators,
      from,
      oldTo,
      range.map((index) => this.separator(index, nodes, direct, originals, insertsFrontMatter)),
    );

    const textFrom = from === 0 ? 0 : base.starts[from]!;
    const textOldTo = oldTo >= oldCount ? base.source.length : base.starts[oldTo]!;
    const parts: string[] = from === 0 ? [this.leadingText(insertsFrontMatter)] : [];
    const middleStarts: number[] = [];
    let offset = textFrom + (parts[0]?.length ?? 0);
    for (const index of range) {
      middleStarts.push(offset);
      parts.push(sources[index]!, separators[index]!);
      offset += sources[index]!.length + separators[index]!.length;
    }
    const middle = parts.join("");
    const textNewTo = textFrom + middle.length;
    const shift = textNewTo - textOldTo;
    const starts = [
      ...base.starts.slice(0, from),
      ...middleStarts,
      ...(shift === 0
        ? base.starts.slice(oldTo)
        : base.starts.slice(oldTo).map((value) => value + shift)),
    ];
    const source = base.source.slice(0, textFrom) + middle + base.source.slice(textOldTo);

    const islands = [
      ...base.islands.filter((index) => index < from),
      ...range.filter((index) => isIsland(nodes[index]!)),
      ...base.islands.filter((index) => index >= oldTo).map((index) => index + delta),
    ];
    // In-line typing in one node that reads back alone is proven in place. Anything else is
    // proven against the whole text's ledger: blocks can merge (lists, lazy lines), raw HTML or
    // a fence can swallow what follows, and a `$` can regroup blocks far from it.
    const inline =
      base.boundaryProven &&
      delta === 0 &&
      newEnd - start === 1 &&
      this.isProvenInlineEdit(base, start, nodes, direct, sources, separators, source, from, to);
    const boundaryProven = base.boundaryProven && (source === base.source || inline);
    // Definitions change how every reference reads. An in-line edit leaves every block, its
    // own reading included, as it was. After any other change markdown-it may read them anew
    // anywhere (a moved blank line turns a line into a definition): they are read again.
    const definitionsMayChange = source !== base.source && !inline;
    const anchor = base.anchor && anchorAfterEdit(base.anchor, textFrom, textOldTo, textNewTo);
    return new WritebackSnapshot(
      this,
      document,
      nodes,
      direct,
      originals,
      sources,
      separators,
      starts,
      source,
      islands,
      {
        pending: inline
          ? base.pending
          : [
              ...base.pending.filter((index) => index < from),
              ...range,
              ...base.pending.filter((index) => index >= oldTo).map((index) => index + delta),
            ],
        boundaryProven,
        referencesConfirmed: base.referencesConfirmed && !definitionsMayChange,
        loneSurrogate:
          base.loneSurrogate === false
            ? hasLoneSurrogate(source, textFrom - 1, textNewTo + 1)
            : null,
        anchor,
      },
      { basedOn: base.source, from: textFrom, beforeEnd: textOldTo, afterEnd: textNewTo },
      inheritRanges(base.materializedRanges(), from, to, shift, delta),
    );
  }

  /**
   * The window is the one node at `index`, of the same kind and source block as before; every
   * other recomputed node writes the same text and separator; and its new text is a proven
   * narrow patch differing from the old by an in-line edit (`isInlineTextEdit`).
   */
  private isProvenInlineEdit(
    base: WritebackSnapshot,
    index: number,
    nodes: readonly ProseMirrorNode[],
    direct: readonly boolean[],
    sources: readonly string[],
    separators: readonly string[],
    source: string,
    from: number,
    to: number,
  ): boolean {
    const node = nodes[index]!;
    const before = base.nodes[index]!;
    if (
      node.type !== before.type ||
      isIsland(node) ||
      direct[index] !== base.direct[index] ||
      this.narrow.get(node)?.source !== sources[index]
    )
      return false;
    // Blank lines part it from its neighbours, so no line of theirs can read it as theirs.
    if (index > 0 && !BLANK_LINE.test(separators[index - 1]!)) return false;
    if (index < nodes.length - 1 && !BLANK_LINE.test(separators[index]!)) return false;
    for (let other = from; other < to; other += 1) {
      if (separators[other] !== base.separators[other]) return false;
      if (other !== index && sources[other] !== base.sources[other]) return false;
    }
    // Nothing before the node changed, so it starts where it did.
    const start = base.starts[index]!;
    const body = node.type.name === "table" ? tableBodyStartOf(source, start) : -1;
    return isInlineTextEdit(base.sources[index]!, sources[index]!, source, start, body);
  }

  /**
   * Update id counts for the window and find where each duplicated id's first (direct) reader
   * now is, scanning the document only when a first copy left the window or a copy entered it.
   * `first`: new first index per id (-1: before the window); `moved`: later indexes to rewrite.
   */
  private firstReaders(
    base: WritebackSnapshot,
    nodes: readonly ProseMirrorNode[],
    start: number,
    oldEnd: number,
    newEnd: number,
  ): { readonly first: ReadonlyMap<string, number>; readonly moved: readonly number[] } {
    // For each id in the old window: whether its first node was there.
    const leaving = new Map<string, { count: number; first: boolean }>();
    for (let index = start; index < oldEnd; index += 1) {
      const id = sourceIdOf(base.nodes[index]!);
      if (id === null) continue;
      const entry = leaving.get(id) ?? { count: 0, first: false };
      entry.count += 1;
      entry.first ||= base.direct[index]!;
      leaving.set(id, entry);
    }
    // For each id in the new window: its first index there.
    const entering = new Map<string, { count: number; index: number }>();
    for (let index = start; index < newEnd; index += 1) {
      const id = sourceIdOf(nodes[index]!);
      if (id === null) continue;
      const entry = entering.get(id);
      if (entry) entry.count += 1;
      else entering.set(id, { count: 1, index });
    }
    const counts = this.idCounts;
    const first = new Map<string, number>();
    const moved: number[] = [];
    const findAfterWindow = (id: string) => {
      for (let index = newEnd; index < nodes.length; index += 1) {
        if (sourceIdOf(nodes[index]!) === id) return index;
      }
      return -1;
    };
    for (const id of new Set([...leaving.keys(), ...entering.keys()])) {
      const before = counts.get(id) ?? 0;
      const left = leaving.get(id);
      const entered = entering.get(id);
      const after = before - (left?.count ?? 0) + (entered?.count ?? 0);
      if (after === 0) counts.delete(id);
      else counts.set(id, after);
      if ((before <= 1 && after <= 1) || this.blockIndex(id) === undefined) continue;
      let firstBeforeWindow: boolean;
      let oldFirstAfterWindow = -1;
      if (left) firstBeforeWindow = !left.first;
      else {
        firstBeforeWindow = false;
        for (let index = 0; index < start && !firstBeforeWindow; index += 1) {
          firstBeforeWindow = sourceIdOf(nodes[index]!) === id;
        }
        // Not before the window and not in it: its first node was after the window.
        if (!firstBeforeWindow) oldFirstAfterWindow = findAfterWindow(id);
      }
      if (firstBeforeWindow) {
        first.set(id, -1);
        continue;
      }
      const index = entered ? entered.index : findAfterWindow(id);
      first.set(id, index);
      if (index >= newEnd) moved.push(index);
      if (oldFirstAfterWindow >= 0) moved.push(oldFirstAfterWindow);
    }
    return { first, moved };
  }

  /**
   * A ledger of the snapshot's source, updated from the nearest earlier one when it can be, and
   * the source range whose blocks it read again (null: all of them).
   */
  private contextLedger(snapshot: WritebackSnapshot): ContextLedger | null {
    let context = this.updatedLedger(snapshot);
    if (!context) {
      const ledger = readLedger(snapshot.source);
      if (!ledger) return null;
      context = { ledger, reread: null };
    }
    snapshot.anchor = { ledger: context.ledger, regions: [] };
    return context;
  }

  /** The anchor's ledger updated region by region, while each update stays local. */
  private updatedLedger(snapshot: WritebackSnapshot): ContextLedger | null {
    const anchor = snapshot.anchor;
    if (!anchor) return null;
    const regions = anchor.regions;
    const earlier = anchor.ledger.source;
    const source = snapshot.source;
    let ledger = anchor.ledger;
    const reread: SourceRange[] = [];
    for (const [index, region] of regions.entries()) {
      // Regions before this one are applied: their text is the new one.
      let update: MarkdownLedgerUpdate;
      try {
        update = updateMarkdownSourceLedger(
          ledger,
          [
            {
              start: region.newStart,
              end: region.newStart + region.oldEnd - region.oldStart,
              replacement: source.slice(region.newStart, region.newEnd),
            },
          ],
          source.slice(0, region.newEnd) + earlier.slice(region.oldEnd),
        );
      } catch {
        return null;
      }
      if (update.status !== "incremental") return null;
      ledger = update.ledger;
      const blocks = ledger.blocks;
      const { from, inserted } = update.change;
      // Blocks outside the change are the earlier ones, moved; the text between them and the
      // changed blocks is read again too. Later regions move text after their start only.
      const later = regions.slice(index + 1);
      let to =
        from + inserted < blocks.length ? blocks[from + inserted]!.start : ledger.source.length;
      if (later.length > 0 && to > later[0]!.newStart) {
        to += later.reduce((sum, next) => sum + Math.max(0, growth(next)), 0);
      }
      reread.push({
        from: from === 0 ? 0 : blocks[from - 1]!.contentEnd,
        to: Math.min(to, source.length),
      });
    }
    return ledger.source === source ? { ledger, reread } : null;
  }

  /**
   * Pair nodes with the blocks a fresh parse of the whole text reads: each node writes exactly
   * one block (none when it writes only white space) and no block lies outside the nodes. The
   * first node where that fails, and why (-1: none), and each node's block.
   */
  private readBlocks(
    ledger: MarkdownSourceLedger,
    nodes: readonly ProseMirrorNode[],
    sourceOf: (index: number) => string,
    rangeFrom: (index: number) => number,
    rangeTo: (index: number) => number,
  ): {
    readonly failure: number;
    readonly reason: string;
    readonly blocks: ReadonlyArray<MarkdownSourceBlock | undefined>;
  } {
    const blocks = ledger.blocks;
    const paired: Array<MarkdownSourceBlock | undefined> = [];
    let next = 0;
    for (let index = 0; index < nodes.length; index += 1) {
      const from = rangeFrom(index);
      const to = rangeTo(index);
      // A block starting before the node either crosses into it or lies between nodes.
      if (next < blocks.length && blocks[next]!.start < from) {
        return { failure: index, reason: BOUNDARY_MESSAGE, blocks: paired };
      }
      let read = 0;
      for (; next < blocks.length && blocks[next]!.start < to; next += 1, read += 1) {
        if (blocks[next]!.contentEnd > to) {
          return { failure: index, reason: BOUNDARY_MESSAGE, blocks: paired };
        }
        if (read === 0) paired.push(blocks[next]);
      }
      if (read === 0) paired.push(undefined);
      if (read !== (sourceOf(index).trim() === "" ? 0 : 1)) {
        // A source island read as two blocks moved a boundary; another node splits itself.
        const island = read > 1 && nodes[index]!.type.name === "raw_block";
        return {
          failure: index,
          reason: island ? BOUNDARY_MESSAGE : SPLIT_BLOCK_MESSAGE,
          blocks: paired,
        };
      }
    }
    return next < blocks.length
      ? { failure: nodes.length, reason: BOUNDARY_MESSAGE, blocks: paired }
      : { failure: -1, reason: "", blocks: paired };
  }

  /**
   * Null when a fresh parse reads `block` (the block of the whole text `node` writes; none when
   * it writes only white space) back as `node`; otherwise why not. Source islands are kept as
   * written whatever they read as.
   */
  private verifyNode(
    node: ProseMirrorNode,
    source: string,
    block: MarkdownSourceBlock | undefined,
  ): string | null {
    if (node.type.name === "raw_block") return null;
    if (block === undefined) {
      return node.type.name === "paragraph" &&
        node.textContent.trim() === "" &&
        node.childCount <= 1 &&
        (!node.firstChild || node.firstChild.isText) &&
        source.trim() === ""
        ? null
        : SPLIT_BLOCK_MESSAGE;
    }
    const reopened = this.parseBlock(block, this.projection.parseEnvironment);
    return hasSameWritebackContent(node, reopened) ? null : READ_BACK_MESSAGE;
  }

  /**
   * Check nodes against the blocks of a ledger of the whole text, in document order, before the
   * first node whose blocks fail. `pending` lists the nodes to read back; on refusal, the result
   * lists those still unchecked.
   */
  private check(
    ledger: MarkdownSourceLedger,
    nodes: readonly ProseMirrorNode[],
    pending: readonly number[],
    sourceOf: (index: number) => string,
    rangeFrom: (index: number) => number,
    rangeTo: (index: number) => number,
  ): { readonly reason: string | null; readonly pending: readonly number[] } {
    const read = this.readBlocks(ledger, nodes, sourceOf, rangeFrom, rangeTo);
    for (let position = 0; position < pending.length; position += 1) {
      const index = pending[position]!;
      if (read.failure >= 0 && index >= read.failure) break;
      const reason = this.verifyNode(nodes[index]!, sourceOf(index), read.blocks[index]);
      if (reason) return { reason, pending: pending.slice(position) };
    }
    if (read.failure >= 0) {
      return { reason: read.reason, pending: pending.filter((index) => index >= read.failure) };
    }
    return { reason: null, pending: [] };
  }

  private alreadyBaseline(source: string, document: ProseMirrorNode): boolean {
    return source === this.ledger.source && document.eq(this.projection.baselineDocument);
  }

  /** Check a snapshot of this writeback before its source is published. */
  prepare(snapshot: WritebackSnapshot): ScientMarkdownWritebackResult {
    const projected = snapshot.projected;
    if (this.alreadyBaseline(snapshot.source, snapshot.document)) {
      return { status: "accepted", projected };
    }
    snapshot.loneSurrogate ??= /[\uD800-\uDFFF]/u.test(snapshot.source);
    if (snapshot.loneSurrogate) return refusal(projected, SURROGATE_MESSAGE);
    if (snapshot.boundaryProven && snapshot.pending.length === 0) {
      return { status: "accepted", projected };
    }
    const context = this.contextLedger(snapshot);
    if (!context) return refusal(projected, SPLIT_BLOCK_MESSAGE);
    const { ledger, reread } = context;
    // Nodes whose blocks the ledger read again may read differently though they did not
    // change (a `$` regroups later blocks): they are checked as if edited.
    const count = snapshot.nodes.length;
    let pending = snapshot.pending;
    if (reread === null) pending = Array.from({ length: count }, (_, index) => index);
    else {
      for (const range of reread) {
        if (range.to <= range.from) continue;
        const touched: number[] = [];
        for (let index = snapshot.nodeAt(range.from); index < count; index += 1) {
          if (snapshot.rangeFrom(index) >= range.to) break;
          touched.push(index);
        }
        pending = mergeIndexes(pending, touched);
      }
    }
    const result = this.check(
      ledger,
      snapshot.nodes,
      pending,
      (index) => snapshot.sources[index]!,
      (index) => snapshot.rangeFrom(index),
      (index) => snapshot.rangeTo(index),
    );
    snapshot.pending = result.pending;
    snapshot.boundaryProven = result.reason === null;
    return result.reason === null
      ? { status: "accepted", projected }
      : refusal(projected, result.reason);
  }

  /**
   * Check a source this writeback did not produce for `document` (another projection's, or a
   * document changed since): every node and every boundary.
   */
  prepareUnrelated(
    document: ProseMirrorNode,
    projected: ScientMarkdownProjectedSource,
  ): ScientMarkdownWritebackResult {
    if (this.alreadyBaseline(projected.source, document)) return { status: "accepted", projected };
    if (/[\uD800-\uDFFF]/u.test(projected.source)) return refusal(projected, SURROGATE_MESSAGE);
    const ranges = projected.blockRanges;
    const ledger = readLedger(projected.source);
    if (!ledger) return refusal(projected, SPLIT_BLOCK_MESSAGE);
    const nodes = Array.from({ length: document.childCount }, (_, index) => document.child(index));
    const { reason } = this.check(
      ledger,
      nodes,
      nodes.map((_, index) => index),
      (index) => projected.source.slice(ranges[index]!.from, ranges[index]!.to),
      (index) => ranges[index]!.from,
      (index) => ranges[index]!.to,
    );
    return reason === null ? { status: "accepted", projected } : refusal(projected, reason);
  }

  /**
   * Adopt a snapshot of another writeback of the same ledger whose document was then changed by
   * node-for-node replacements (a reference refresh rebinding marks): the published text stays,
   * and the replaced nodes join the checks.
   */
  adopt(snapshot: WritebackSnapshot, document: ProseMirrorNode): WritebackSnapshot | null {
    if (
      snapshot.writeback.ledger !== this.ledger ||
      document.childCount !== snapshot.nodes.length
    ) {
      return null;
    }
    const nodes: ProseMirrorNode[] = [];
    const replaced: number[] = [];
    for (let index = 0; index < document.childCount; index += 1) {
      const node = document.child(index);
      nodes.push(node);
      if (node !== snapshot.nodes[index]) {
        if (
          isIsland(node) ||
          isIsland(snapshot.nodes[index]!) ||
          sourceIdOf(node) !== sourceIdOf(snapshot.nodes[index]!) ||
          sourceCopyIdOf(node) !== sourceCopyIdOf(snapshot.nodes[index]!)
        )
          return null;
        replaced.push(index);
      }
    }
    for (const [index, node] of nodes.entries()) {
      // The published text is what these nodes write from now on.
      const original = snapshot.originals[index];
      const written = this.published.get(node) ?? [];
      if (!written.some((entry) => entry.original === original)) {
        written.push({ original, source: snapshot.sources[index]! });
      }
      this.published.set(node, written);
    }
    this.countIds(nodes);
    // A node whose text can read a changed label may now mean something else: check it again,
    // as a fresh check of the whole document would.
    const labels = changedReferenceLabels(
      snapshot.writeback.projection.parseEnvironment,
      this.projection.parseEnvironment,
    );
    const rebound = nodes.flatMap((_, index) =>
      mayUseReference(snapshot.sources[index]!, labels) ? [index] : [],
    );
    const pending = [...new Set([...snapshot.pending, ...replaced, ...rebound])].sort(
      (a, b) => a - b,
    );
    const adopted = new WritebackSnapshot(
      this,
      document,
      nodes,
      snapshot.direct,
      snapshot.originals,
      snapshot.sources,
      snapshot.separators,
      snapshot.starts,
      snapshot.source,
      snapshot.islands,
      {
        pending,
        boundaryProven: snapshot.boundaryProven,
        referencesConfirmed: false,
        loneSurrogate: snapshot.loneSurrogate,
        anchor: snapshot.anchor,
      },
      snapshot.projected.change ?? null,
      inheritRanges(snapshot.materializedRanges(), document.childCount, 0, 0, 0),
    );
    this.latest = adopted;
    return adopted;
  }

  /**
   * The reference definitions of the snapshot's source, when they differ from the projection's.
   * Read from the whole text (markdown-it's block pass) only when the snapshot may have changed
   * them; the answer is kept on the snapshot.
   */
  changedReferences(snapshot: WritebackSnapshot): MarkdownParseEnvironment | null {
    if (snapshot.referencesConfirmed) return null;
    const projection = this.projection;
    const definitionFree =
      !this.ledger.hasReferenceDefinitions &&
      !projection.parseEnvironment.references &&
      !snapshot.islands.some((index) => snapshot.nodes[index]!.type.name === "raw_block");
    const environment = definitionFree ? {} : scientMarkdownReferenceDefinitions(snapshot.source);
    if (changedReferenceLabels(projection.parseEnvironment, environment).size === 0) {
      snapshot.referencesConfirmed = true;
      return null;
    }
    return environment;
  }

  /**
   * Rebind the derived reference marks of `snapshot`'s document to `environment`. Only nodes that
   * can read a changed label are reparsed; the rest of the document and baseline is reused.
   */
  rebindReferences(snapshot: WritebackSnapshot, environment: MarkdownParseEnvironment) {
    const labels = changedReferenceLabels(this.projection.parseEnvironment, environment);
    const replacements: Array<{
      readonly from: number;
      readonly to: number;
      readonly node: ProseMirrorNode;
    }> = [];
    let position = 0;
    snapshot.nodes.forEach((node, index) => {
      const offset = position;
      position += node.nodeSize;
      // Source islands remain editable source, even while temporarily incomplete.
      if (isIsland(node)) return;
      const source = snapshot.sources[index]!;
      if (!mayUseReference(source, labels)) return;
      const oldParsed = parseWithContext(source, this.projection.parseEnvironment);
      const nextParsed = parseWithContext(source, environment);
      if (
        oldParsed.childCount !== 1 ||
        nextParsed.childCount !== 1 ||
        !hasSameProjectedContent(oldParsed.child(0), node) ||
        hasSameProjectedContent(nextParsed.child(0), node)
      )
        return;
      const next = nextParsed.child(0);
      replacements.push({
        from: offset,
        to: offset + node.nodeSize,
        node: next.type.create(
          { ...next.attrs, sourceId: node.attrs.sourceId, sourceCopyId: node.attrs.sourceCopyId },
          next.content,
          next.marks,
        ),
      });
    });
    // The same unchanged reference source now projects to a different href. Rebind
    // its baseline too, so a subsequent save still preserves the original syntax.
    const baseline = this.projection.baselineDocument;
    const blocks = this.ledger.blocks;
    const aligned = baseline.childCount === blocks.length;
    const baselineDocument = baseline.type.create(
      null,
      blocks.map((block, index) =>
        aligned && !mayUseReference(block.source, labels)
          ? baseline.child(index)
          : this.parseBlock(block, environment),
      ),
    );
    return {
      projection: { ...this.projection, parseEnvironment: environment, baselineDocument },
      replacements,
    };
  }
}

/** The snapshot a `projectScientMarkdownSource` result was read from, if any. */
export function writebackSnapshotOf(
  projected: ScientMarkdownProjectedSource,
): WritebackSnapshot | undefined {
  return snapshots.get(projected);
}
