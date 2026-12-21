import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

import {
  countStrongScripts,
  countTableStrongScripts,
  findRtlFlowArrowSpans,
  resolveDominantDirectionFromCounts,
  resolveHeadingSectionDirectionFromCounts,
  resolveProseBlockDirectionFromCounts,
  resolveStructuredDirectionFromCounts,
  resolveTableCellDirectionFromCounts,
  resolveTableColumnDirectionFromCounts,
  type FixedContentDirection,
  type StrongScriptCounts,
} from "../../bidi/contentDirection";
import { currentInterfaceDirection } from "../../bidi/interfaceDirection";
import { changedTopLevelBlocksOf } from "./changedBlocks";

/** Resolved section directions of top-level headings, by the heading's position. */
type HeadingDirections = ReadonlyMap<number, FixedContentDirection>;

interface DirectionPresentationState {
  readonly direction: FixedContentDirection;
  readonly decorations: DecorationSet;
  readonly headingDirections: HeadingDirections;
}

interface DirectionContext {
  readonly domDirection: FixedContentDirection;
  readonly inheritedDirection?: FixedContentDirection;
  readonly tableContentDirection?: FixedContentDirection;
}

interface TableColumnCounts {
  readonly prose: ReadonlyArray<StrongScriptCounts>;
  readonly raw: ReadonlyArray<StrongScriptCounts>;
}

const directionPresentationKey = new PluginKey<DirectionPresentationState>(
  "scientMarkdownDirectionPresentation",
);

const TECHNICAL_NODE_NAMES = new Set([
  "citation",
  "code_block",
  "display_math",
  "footnote_definition",
  "footnote_reference",
  "inline_math",
  "raw_block",
]);

const ZERO_COUNTS: StrongScriptCounts = { ltr: 0, rtl: 0 };
const proseCountCache = new WeakMap<ProseMirrorNode, StrongScriptCounts>();
const tableCountCache = new WeakMap<ProseMirrorNode, StrongScriptCounts>();
const tableRowColumnCountCache = new WeakMap<ProseMirrorNode, TableColumnCounts>();

function addRtlFlowArrowDecorations(
  node: ProseMirrorNode,
  position: number,
  decorations: Decoration[],
): void {
  node.forEach((child, offset) => {
    if (
      !child.isText ||
      child.marks.some((mark) => mark.type.name === "code" || mark.type.name === "link")
    ) {
      return;
    }
    for (const span of findRtlFlowArrowSpans(child.text ?? "")) {
      const classes = ["scient-markdown-rtl-flow-arrow"];
      if (span.replacement !== "←") classes.push("is-weighted");
      if (span.replacement === "⟵") classes.push("is-long");
      decorations.push(
        Decoration.inline(
          position + 1 + offset + span.start,
          position + 1 + offset + span.end,
          {
            class: classes.join(" "),
          },
          { inclusiveEnd: false, inclusiveStart: false },
        ),
      );
    }
  });
}

function explicitDirection(node: ProseMirrorNode): FixedContentDirection | null {
  return node.attrs.dir === "rtl" ? "rtl" : node.attrs.dir === "ltr" ? "ltr" : null;
}

function addCounts(left: StrongScriptCounts, right: StrongScriptCounts): StrongScriptCounts {
  return { ltr: left.ltr + right.ltr, rtl: left.rtl + right.rtl };
}

/**
 * A cached count of a node's strong scripts. Code, equations, exact source and
 * reference syntax do not steer layout; `countAtoms` adds image alt text and
 * wiki-link labels.
 */
function scriptCounter(
  cache: WeakMap<ProseMirrorNode, StrongScriptCounts>,
  countText: (text: string) => StrongScriptCounts,
  countAtoms: boolean,
): (node: ProseMirrorNode) => StrongScriptCounts {
  const count = (node: ProseMirrorNode): StrongScriptCounts => {
    const cached = cache.get(node);
    if (cached) return cached;

    let counts = ZERO_COUNTS;
    if (!TECHNICAL_NODE_NAMES.has(node.type.name)) {
      if (node.isText) {
        counts = node.marks.some((mark) => mark.type.name === "code")
          ? ZERO_COUNTS
          : countText(node.text ?? "");
      } else if (countAtoms && node.type.name === "image") {
        counts = countText(String(node.attrs.alt ?? ""));
      } else if (countAtoms && node.type.name === "wiki_link") {
        counts = countText(String(node.attrs.label ?? node.attrs.target ?? ""));
      } else if (!node.isLeaf) {
        node.forEach((child) => {
          counts = addCounts(counts, count(child));
        });
      }
    }
    cache.set(node, counts);
    return counts;
  };
  return count;
}

/** Visible prose only, with image alt text and wiki-link labels. */
const proseCounts = scriptCounter(proseCountCache, countStrongScripts, true);
const tableDirectionCounts = scriptCounter(tableCountCache, countTableStrongScripts, false);

function tableRowColumnCounts(row: ProseMirrorNode): TableColumnCounts {
  const cached = tableRowColumnCountCache.get(row);
  if (cached) return cached;
  const prose: StrongScriptCounts[] = [];
  const raw: StrongScriptCounts[] = [];
  row.forEach((cell, _offset, column) => {
    prose[column] = tableDirectionCounts(cell);
    raw[column] = proseCounts(cell);
  });
  const counts = { prose, raw };
  tableRowColumnCountCache.set(row, counts);
  return counts;
}

export function resolveProseMirrorTableColumnDirections(
  table: ProseMirrorNode,
  tableDirection: FixedContentDirection,
): ReadonlyArray<FixedContentDirection> {
  const proseLtr: number[] = [];
  const proseRtl: number[] = [];
  const rawLtr: number[] = [];
  const rawRtl: number[] = [];
  let width = 0;
  table.forEach((row) => {
    const counts = tableRowColumnCounts(row);
    width = Math.max(width, counts.prose.length, counts.raw.length);
    for (let column = 0; column < counts.prose.length; column += 1) {
      const prose = counts.prose[column] ?? ZERO_COUNTS;
      const raw = counts.raw[column] ?? ZERO_COUNTS;
      proseLtr[column] = (proseLtr[column] ?? 0) + prose.ltr;
      proseRtl[column] = (proseRtl[column] ?? 0) + prose.rtl;
      rawLtr[column] = (rawLtr[column] ?? 0) + raw.ltr;
      rawRtl[column] = (rawRtl[column] ?? 0) + raw.rtl;
    }
  });
  return Array.from({ length: width }, (_, column) =>
    resolveTableColumnDirectionFromCounts(
      { ltr: proseLtr[column] ?? 0, rtl: proseRtl[column] ?? 0 },
      { ltr: rawLtr[column] ?? 0, rtl: rawRtl[column] ?? 0 },
      tableDirection,
    ),
  );
}

function blockCounts(node: ProseMirrorNode): StrongScriptCounts {
  return node.type.name === "table" ? tableDirectionCounts(node) : proseCounts(node);
}

/** The document's direction from its blocks' cached counts, summed without allocating. */
function documentDirection(document: ProseMirrorNode): FixedContentDirection {
  const blocks: StrongScriptCounts[] = [];
  let ltr = 0;
  let rtl = 0;
  document.forEach((node) => {
    const counts = blockCounts(node);
    blocks.push(counts);
    ltr += counts.ltr;
    rtl += counts.rtl;
  });
  // A document with no letters yet starts on the interface's reading side.
  return resolveStructuredDirectionFromCounts(blocks, { ltr, rtl }, currentInterfaceDirection());
}

export function resolveScientMarkdownDocumentDirection(
  document: ProseMirrorNode,
): FixedContentDirection {
  return documentDirection(document);
}

export function resolveProseMirrorTableDirection(
  table: ProseMirrorNode,
  fallbackDirection: FixedContentDirection,
): FixedContentDirection {
  return resolveDominantDirectionFromCounts(tableDirectionCounts(table), fallbackDirection);
}

interface HeadingSection {
  readonly heading: ProseMirrorNode;
  readonly level: number;
  readonly position: number;
  /** Running totals of the non-heading blocks before the section starts. */
  readonly ltr: number;
  readonly rtl: number;
}

/**
 * A section counts every non-heading block until the next heading of its level or higher.
 * Running totals give each section's counts as a difference, so the pass is linear in the
 * number of blocks whatever the heading depth.
 */
function resolveHeadingDirections(
  document: ProseMirrorNode,
  fallbackDirection: FixedContentDirection,
): HeadingDirections {
  const directions = new Map<number, FixedContentDirection>();
  const activeSections: HeadingSection[] = [];
  let ltr = 0;
  let rtl = 0;
  const finish = (section: HeadingSection) => {
    directions.set(
      section.position,
      resolveHeadingSectionDirectionFromCounts(
        proseCounts(section.heading),
        { ltr: ltr - section.ltr, rtl: rtl - section.rtl },
        fallbackDirection,
      ),
    );
  };

  document.forEach((node, position) => {
    if (node.type.name === "heading") {
      const level = Number(node.attrs.level ?? 1);
      while (
        activeSections.length > 0 &&
        activeSections[activeSections.length - 1]!.level >= level
      ) {
        finish(activeSections.pop()!);
      }
      activeSections.push({ heading: node, level, ltr, position, rtl });
      return;
    }
    if (activeSections.length === 0) return;
    const counts = blockCounts(node);
    ltr += counts.ltr;
    rtl += counts.rtl;
  });
  while (activeSections.length > 0) finish(activeSections.pop()!);
  return directions;
}

function addNodeDecorations(
  node: ProseMirrorNode,
  position: number,
  context: DirectionContext,
  direction: FixedContentDirection,
  /** The section direction when `node` is a top-level heading. */
  headingDirection: FixedContentDirection | undefined,
  decorations: Decoration[],
): void {
  const nodeName = node.type.name;
  const tableRole = node.type.spec.tableRole;
  const authoredDirection = explicitDirection(node);
  let resolved: FixedContentDirection | null = null;
  let childContext = context;

  if (nodeName === "table") {
    const tableContentDirection = resolveProseMirrorTableDirection(node, direction);
    resolved = authoredDirection ?? tableContentDirection;
    childContext = {
      domDirection: resolved,
      tableContentDirection,
    };
  } else if (nodeName === "bullet_list" || nodeName === "ordered_list") {
    resolved =
      context.inheritedDirection ??
      context.tableContentDirection ??
      resolveProseBlockDirectionFromCounts(proseCounts(node), direction);
    childContext = { ...context, domDirection: resolved, inheritedDirection: resolved };
  } else if (tableRole === "cell" || tableRole === "header_cell") {
    resolved = resolveTableCellDirectionFromCounts(
      proseCounts(node),
      context.tableContentDirection ?? context.inheritedDirection ?? direction,
    );
    childContext = { ...context, domDirection: resolved, inheritedDirection: resolved };
  } else if (nodeName === "heading") {
    resolved =
      authoredDirection ??
      context.inheritedDirection ??
      context.tableContentDirection ??
      headingDirection ??
      resolveProseBlockDirectionFromCounts(proseCounts(node), direction);
  } else if (nodeName === "paragraph") {
    resolved =
      authoredDirection ??
      context.inheritedDirection ??
      context.tableContentDirection ??
      resolveProseBlockDirectionFromCounts(proseCounts(node), direction);
  } else if (nodeName === "blockquote") {
    resolved =
      context.inheritedDirection ??
      context.tableContentDirection ??
      resolveProseBlockDirectionFromCounts(proseCounts(node), direction);
  }

  if (authoredDirection === null && resolved !== null && resolved !== context.domDirection) {
    decorations.push(
      Decoration.node(position, position + node.nodeSize, {
        dir: resolved,
      }),
    );
  }

  if (node.inlineContent && resolved === "rtl") {
    addRtlFlowArrowDecorations(node, position, decorations);
  }

  if (node.isLeaf || node.inlineContent) return;
  if (resolved !== null && nodeName === "blockquote") {
    childContext = { ...childContext, domDirection: resolved };
  }
  node.forEach((child, offset) => {
    addNodeDecorations(
      child,
      position + 1 + offset,
      childContext,
      direction,
      undefined,
      decorations,
    );
  });
}

let fullBuilds = 0;

/** How many whole-document builds ran; tests use it to show an edit stayed incremental. */
export function scientMarkdownDirectionFullBuilds(): number {
  return fullBuilds;
}

function buildDirectionPresentation(document: ProseMirrorNode): DirectionPresentationState {
  fullBuilds += 1;
  const direction = documentDirection(document);
  const headingDirections = resolveHeadingDirections(document, direction);
  const decorations: Decoration[] = [];

  document.forEach((child, offset) => {
    addNodeDecorations(
      child,
      offset,
      { domDirection: direction },
      direction,
      headingDirections.get(offset),
      decorations,
    );
  });
  return {
    direction,
    decorations: DecorationSet.create(document, decorations),
    headingDirections,
  };
}

/**
 * Updates only the top-level blocks the transaction touched, plus headings whose section
 * direction changed. Heading results are compared by mapped position: retyping a heading
 * replaces its node, which must not count as a direction change. A change of the document's own
 * direction changes every block's context, so it rebuilds.
 */
function updateDirectionPresentation(
  transaction: Transaction,
  current: DirectionPresentationState,
  document: ProseMirrorNode,
): DirectionPresentationState {
  if (!transaction.docChanged) return current;
  const direction = documentDirection(document);
  if (direction !== current.direction) return buildDirectionPresentation(document);
  const changed = changedTopLevelBlocksOf(transaction);
  if (changed === null) return buildDirectionPresentation(document);
  const headingDirections = resolveHeadingDirections(document, direction);

  const rebuild = new Map<number, ProseMirrorNode>();
  for (const block of changed) rebuild.set(block.position, block.node);
  const previousHeadings = new Map<number, FixedContentDirection>();
  for (const [position, headingDirection] of current.headingDirections) {
    const mapped = transaction.mapping.mapResult(position, 1);
    if (!mapped.deleted) previousHeadings.set(mapped.pos, headingDirection);
  }
  for (const [position, headingDirection] of headingDirections) {
    if (rebuild.has(position) || previousHeadings.get(position) === headingDirection) continue;
    const node = document.nodeAt(position);
    if (node) rebuild.set(position, node);
  }

  let decorations = current.decorations.map(transaction.mapping, document);
  if (rebuild.size === 0) return { decorations, direction, headingDirections };
  const removed: Decoration[] = [];
  const added: Decoration[] = [];
  for (const [position, node] of rebuild) {
    const end = position + node.nodeSize;
    // `find` also returns the decorations of the blocks this one touches.
    for (const found of decorations.find(position, end)) {
      if (found.from >= position && found.to <= end) removed.push(found);
    }
    addNodeDecorations(
      node,
      position,
      { domDirection: direction },
      direction,
      headingDirections.get(position),
      added,
    );
  }
  decorations = decorations.remove(removed).add(document, added);
  return { decorations, direction, headingDirections };
}

/** The decorations a fresh build gives `document`; tests compare the incremental result to it. */
export function buildScientMarkdownDirectionDecorations(document: ProseMirrorNode): DecorationSet {
  return buildDirectionPresentation(document).decorations;
}

export function scientMarkdownDirectionDecorations(state: EditorState): DecorationSet {
  return directionPresentationKey.getState(state)?.decorations ?? DecorationSet.empty;
}

/** Semantic `dir` is presentation state: it never enters transactions or Markdown source. */
export function scientMarkdownDirectionPresentationPlugin(): Plugin<DirectionPresentationState> {
  return new Plugin<DirectionPresentationState>({
    key: directionPresentationKey,
    state: {
      init: (_config, state) => buildDirectionPresentation(state.doc),
      apply: (transaction, current, _oldState, newState) =>
        updateDirectionPresentation(transaction, current, newState.doc),
    },
    props: {
      attributes: (state) => ({
        dir: directionPresentationKey.getState(state)?.direction ?? "ltr",
      }),
      decorations: (state) =>
        directionPresentationKey.getState(state)?.decorations ?? DecorationSet.empty,
    },
  });
}
