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
import { changedTopLevelBlocksOf, type ChangedTopLevelBlock } from "./changedBlocks";

interface DocumentCounts {
  readonly blocks: ReadonlyArray<StrongScriptCounts>;
  readonly total: StrongScriptCounts;
}

interface Section {
  readonly endIndex: number;
  readonly body: StrongScriptCounts;
  readonly direction: FixedContentDirection;
}

interface DirectionPresentationState {
  readonly direction: FixedContentDirection;
  readonly decorations: DecorationSet;
  readonly counts: DocumentCounts;
  /** Indexed by block, so typing above a heading never moves its entry. */
  readonly sections: ReadonlyArray<Section | undefined>;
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

function documentCounts(document: ProseMirrorNode): DocumentCounts {
  const blocks: StrongScriptCounts[] = [];
  let ltr = 0;
  let rtl = 0;
  document.forEach((node) => {
    const counts = blockCounts(node);
    blocks.push(counts);
    ltr += counts.ltr;
    rtl += counts.rtl;
  });
  return { blocks, total: { ltr, rtl } };
}

function documentDirection({ blocks, total }: DocumentCounts): FixedContentDirection {
  return resolveStructuredDirectionFromCounts(blocks, total, currentInterfaceDirection());
}

export function resolveScientMarkdownDocumentDirection(
  document: ProseMirrorNode,
): FixedContentDirection {
  return documentDirection(documentCounts(document));
}

export function resolveProseMirrorTableDirection(
  table: ProseMirrorNode,
  fallbackDirection: FixedContentDirection,
): FixedContentDirection {
  return resolveDominantDirectionFromCounts(tableDirectionCounts(table), fallbackDirection);
}

function headingLevel(node: ProseMirrorNode): number | null {
  return node.type.name === "heading" ? Number(node.attrs.level ?? 1) : null;
}

/** A section counts non-heading blocks up to the next heading of its level or higher. */
function resolveSections(
  document: ProseMirrorNode,
  counts: DocumentCounts,
  direction: FixedContentDirection,
): ReadonlyArray<Section | undefined> {
  const sections: Array<Section | undefined> = [];
  const active: Array<{ index: number; level: number; ltr: number; rtl: number }> = [];
  let ltr = 0;
  let rtl = 0;
  const finish = (endIndex: number) => {
    const start = active.pop()!;
    const body = { ltr: ltr - start.ltr, rtl: rtl - start.rtl };
    sections[start.index] = {
      endIndex,
      body,
      direction: resolveHeadingSectionDirectionFromCounts(
        counts.blocks[start.index]!,
        body,
        direction,
      ),
    };
  };
  document.forEach((node, _position, index) => {
    const level = headingLevel(node);
    if (level !== null) {
      while (active.length && active[active.length - 1]!.level >= level) finish(index);
      active.push({ index, level, ltr, rtl });
    } else {
      const block = counts.blocks[index]!;
      ltr += block.ltr;
      rtl += block.rtl;
    }
  });
  while (active.length) finish(document.childCount);
  return sections;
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
  const counts = documentCounts(document);
  const direction = documentDirection(counts);
  const sections = resolveSections(document, counts, direction);
  const decorations: Decoration[] = [];

  document.forEach((child, offset, index) => {
    addNodeDecorations(
      child,
      offset,
      { domDirection: direction },
      direction,
      sections[index]?.direction,
      decorations,
    );
  });
  return {
    direction,
    decorations: DecorationSet.create(document, decorations),
    counts,
    sections,
  };
}

/** Ordinary typing changes the document total and only the sections containing the edit.
 * A heading's own words never contribute to the body of an enclosing section. */
function updateBlock(
  current: DirectionPresentationState,
  document: ProseMirrorNode,
  block: ChangedTopLevelBlock,
  rebuild: ChangedTopLevelBlock[],
) {
  const { index, node } = block;
  const before = current.counts.blocks[index]!;
  const after = blockCounts(node);
  const delta = { ltr: after.ltr - before.ltr, rtl: after.rtl - before.rtl };
  if (delta.ltr === 0 && delta.rtl === 0) return current;
  const blocks = current.counts.blocks.slice();
  blocks[index] = after;
  const counts = { blocks, total: addCounts(current.counts.total, delta) };
  const sections = current.sections.slice();
  const heading = sections[index];
  for (let i = Math.min(index, sections.length - 1); i >= 0; i--) {
    const section = sections[i];
    if (!section || section.endIndex <= index) continue;
    const body = heading ? section.body : addCounts(section.body, delta);
    const direction = resolveHeadingSectionDirectionFromCounts(blocks[i]!, body, current.direction);
    sections[i] = { ...section, direction, body };
    if (heading) break;
    if (direction !== section.direction)
      rebuild.push({
        index: i,
        node: document.child(i),
        position: document.resolve(0).posAtIndex(i),
      });
  }
  return { counts, sections };
}

function updateDirectionPresentation(
  transaction: Transaction,
  current: DirectionPresentationState,
  document: ProseMirrorNode,
): DirectionPresentationState {
  if (!transaction.docChanged) return current;
  const changed = changedTopLevelBlocksOf(transaction);
  if (changed === null) return buildDirectionPresentation(document);
  const rebuild = [...changed];
  const before = transaction.before;
  const block = changed.length === 1 ? changed[0] : undefined;
  let counts: DocumentCounts;
  let sections: DirectionPresentationState["sections"];
  if (
    block &&
    before.childCount === document.childCount &&
    headingLevel(before.child(block.index)) === headingLevel(block.node)
  ) {
    ({ counts, sections } = updateBlock(current, document, block, rebuild));
  } else {
    // Structural edits can move section boundaries. Compare headings at their
    // mapped positions so distant edits do not invalidate every heading between them.
    counts = documentCounts(document);
    sections = resolveSections(document, counts, current.direction);
    const previous = new Map<number, FixedContentDirection>();
    before.forEach((_node, position, index) => {
      const section = current.sections[index];
      if (!section) return;
      const mapped = transaction.mapping.mapResult(position, 1);
      if (!mapped.deleted) previous.set(mapped.pos, section.direction);
    });
    const touched = new Set(changed.map(({ index }) => index));
    document.forEach((node, position, index) => {
      const section = sections[index];
      if (section && !touched.has(index) && section.direction !== previous.get(position))
        rebuild.push({ index, node, position });
    });
  }
  const direction = documentDirection(counts);
  if (direction !== current.direction) return buildDirectionPresentation(document);
  let decorations = current.decorations.map(transaction.mapping, document);
  const removed: Decoration[] = [];
  const added: Decoration[] = [];
  for (const { position, node, index } of rebuild) {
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
      sections[index]?.direction,
      added,
    );
  }
  decorations = decorations.remove(removed).add(document, added);
  return { decorations, direction, counts, sections };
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
