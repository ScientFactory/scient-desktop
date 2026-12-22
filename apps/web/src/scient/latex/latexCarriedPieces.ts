import type { JSONContent } from "@tiptap/core";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import { isLatexEmptyWrapper } from "./latexBeamer";
import { latexRepeatsLabel } from "./latexLabelAuthoring";
import { latexMovesReferencedLabel } from "./latexLabelOwners";
import type { LatexOwnedSourcePatch, LatexSourceEdit } from "./latexSourceEditPlan";
import { latexVisualNodeSignature, projectLatexVisualDocument } from "./latexVisualDocument";

/** Typed where a carried piece starts and ends and where it goes, to find those source offsets. */
export const LATEX_PIECE_MARKERS = { from: "", to: "", at: "" } as const;

/** One inline command cut, deleted or dragged: its range, and where it goes, before the edit. */
export interface LatexCarriedPiece {
  readonly from: number;
  readonly to: number;
  readonly at: number | null;
}

/**
 * The piece a transaction removes whole, or moves whole by a drop: one step deleting exactly
 * one inline command, then, for a move, one step putting the same node back elsewhere.
 */
export function latexCarriedPiece(transaction: Transaction): LatexCarriedPiece | null {
  const [removal, insertion, ...rest] = transaction.steps;
  // Only what a person cuts, deletes or drags is carried; a field removing its own command is no move.
  if (!["cut", "drop", "delete"].includes(transaction.getMeta("uiEvent"))) return null;
  if (rest.length || !(removal instanceof ReplaceStep) || removal.slice.size) return null;
  const node = transaction.docs[0]!.nodeAt(removal.from);
  if (node?.type.name !== "latexInlineCommand" || removal.to !== removal.from + node.nodeSize)
    return null;
  // An empty wrapper's piece has no bytes of its own: its command is its marks', and the
  // ordinary writer removes it.
  if (isLatexEmptyWrapper(node)) return null;
  if (!insertion) return { from: removal.from, to: removal.to, at: null };
  if (
    !(insertion instanceof ReplaceStep) ||
    insertion.from !== insertion.to ||
    transaction.getMeta("uiEvent") !== "drop"
  )
    return null;
  let content = insertion.slice.content;
  for (let depth = 0; depth < insertion.slice.openStart && content.childCount === 1; depth++)
    content = content.firstChild!.content;
  const moved: ProseMirrorNode | null = content.childCount === 1 ? content.firstChild : null;
  if (!moved || !moved.sameMarkup(node) || moved.type.name !== node.type.name) return null;
  const at = insertion.from >= removal.from ? insertion.from + node.nodeSize : insertion.from;
  return at === removal.from || at === removal.to
    ? null
    : { from: removal.from, to: removal.to, at };
}

/** Where typing at one position goes in `source`: the offset of the marker `typed` wrote, alone. */
function markerOffset(
  source: string,
  typed: LatexSourceEdit | null,
  marker: string,
): number | null {
  if (!typed || typed.source !== source || typed.root?.patches.length || typed.physical?.length)
    return null;
  // Typing on a line of its own is a new paragraph: the marker comes with its own separator,
  // which stands at the end of the block above.
  const [own] = typed.patches;
  if (typed.patches.length === 1 && own!.start === own!.end && own!.replacement.trim() === marker)
    return own!.start;
  const marked = applyDocumentSourcePatches(source, typed.patches);
  const at = marked.indexOf(marker);
  return at >= 0 && marked.slice(0, at) + marked.slice(at + 1) === source ? at : null;
}

/**
 * The carried piece's own bytes `raw`, found once between the offsets typing goes to before
 * and after it (`typed`, one edit each), removed there and put in where typing at the drop
 * goes. Alone on its line, the whole line goes: the blank line left would start a paragraph.
 * Null unless the document then reads as before with the piece taken out and put there.
 */
export function latexCarriedPieceEdit(
  source: string,
  raw: string,
  typed: readonly (LatexSourceEdit | null)[],
  setupSource: string,
): LatexSourceEdit | null {
  const { from, to, at } = LATEX_PIECE_MARKERS;
  const markers = [from, to, at].slice(0, typed.length);
  if (!raw || markers.some((marker) => source.includes(marker))) return null;
  const offsets: number[] = [];
  for (const [index, edit] of typed.entries()) {
    const offset = markerOffset(source, edit, markers[index]!);
    if (offset === null) return null;
    offsets.push(offset);
  }
  const [start, end, place] = offsets as [number, number, number | undefined];
  // Comments and spaces between the typing places stay where they are.
  const inside = source.slice(start, end).indexOf(raw);
  if (inside < 0 || source.slice(start, end).indexOf(raw, inside + 1) >= 0) return null;
  const own = start + inside;
  const lineStart = source.lastIndexOf("\n", own - 1) + 1;
  const lineEnd = /^[ \t]*(?:\r?\n|$)/u.exec(source.slice(own + raw.length));
  const alone = lineEnd && /^[ \t]*$/u.test(source.slice(lineStart, own));
  const removal = alone
    ? { start: lineStart, end: own + raw.length + lineEnd[0].length }
    : { start: own, end: own + raw.length };
  if (place !== undefined && place > removal.start && place < removal.end) return null;
  const patches: LatexOwnedSourcePatch[] = [
    { ...removal, expected: source.slice(removal.start, removal.end), replacement: "" },
    ...(place === undefined ? [] : [{ start: place, end: place, expected: "", replacement: raw }]),
  ].sort((left, right) => left.start - right.start);
  const result = applyDocumentSourcePatches(source, patches);
  // The source with each marker where typing at its position goes: the document as shown.
  const marked = applyDocumentSourcePatches(
    source,
    offsets
      .map((offset, index) => ({
        start: offset,
        end: offset,
        expected: "",
        replacement: markers[index]!,
      }))
      .sort((left, right) => left.start - right.start),
  );
  // A label goes along with its piece: what numbers a referenced one, and its key, stay one.
  if (
    latexMovesReferencedLabel(source, result, patches) ||
    latexRepeatsLabel(source, result) ||
    !latexReadsAsMarked(marked, result, setupSource, markers)
  )
    return null;
  return { source, patches };
}

/** Where a cut left its piece: the source after it, the offset, the bytes it took. */
export interface LatexCutPlace {
  readonly source: string;
  readonly offset: number;
  readonly removed: string;
}

/**
 * A paste of the cut piece while the caret is still where the cut left it, and nothing has
 * changed since, puts back what the cut took. Any other paste goes where the caret is.
 */
export function latexPasteAtCut(
  pasted: { bytes: string; typed: LatexSourceEdit | null; nodes: readonly JSONContent[] },
  cut: LatexCutPlace | null,
  marker: string,
) {
  const { typed } = pasted;
  if (!typed || !cut || typed.source !== cut.source) return pasted;
  if (cut.removed.trim() !== pasted.bytes) return pasted;
  return {
    bytes: cut.removed,
    typed: {
      source: cut.source,
      patches: [{ start: cut.offset, end: cut.offset, expected: "", replacement: marker }],
    },
    nodes: /\n/u.test(cut.removed) ? [...pasted.nodes, { type: "text", text: " " }] : pasted.nodes,
  };
}

/**
 * Whether `result` reads as the `marked` source with what lies between the first two markers
 * taken out and put at the third, or `inserted` put at the only marker. Both sides are fresh
 * reads: spaces TeX would collapse, and paragraphs left empty, compare equal.
 */
export function latexReadsAsMarked(
  marked: string,
  result: string,
  setupSource: string,
  markers: readonly string[],
  inserted?: { nodes: readonly JSONContent[]; bytes: string },
): boolean {
  const before = projectLatexVisualDocument(marked, 0, setupSource).content;
  const after = projectLatexVisualDocument(result, 0, setupSource).content;
  const [first, second, third] = markers.length === 1 ? [null, null, markers[0]!] : markers;
  let moved: JSONContent[] | null = inserted ? [...inserted.nodes] : null;
  let expected: JSONContent | null = before;
  if (first && second) {
    const taken = takeBetween(before, first, second);
    if (!taken) return false;
    expected = taken.node;
    moved ??= taken.moved;
  }
  if (third) expected = expected && putAt(expected, third, moved ?? [], inserted?.bytes);
  return (
    !!expected &&
    latexVisualNodeSignature(normalized(expected)) === latexVisualNodeSignature(normalized(after))
  );
}

const isInline = (node: JSONContent) =>
  node.type === "text" || node.type === "latexInlineCommand" || node.type === "latexInlineMath";

/** A content list with each marker in its text split out as a node of its own. */
function splitMarkers(content: readonly JSONContent[], markers: string): JSONContent[] {
  const pattern = new RegExp(`([${markers}])`, "u");
  return content.flatMap((node) =>
    node.type === "text" && pattern.test(node.text ?? "")
      ? node
          .text!.split(pattern)
          .filter(Boolean)
          .map((text) =>
            text.length === 1 && markers.includes(text)
              ? { type: "marker", text, ...(node.marks ? { marks: node.marks } : {}) }
              : { ...node, text },
          )
      : [node],
  );
}

/** Join ordinary prose at the edges of a mixed paste to the destination paragraph. */
function takeBetween(
  root: JSONContent,
  first: string,
  second: string,
): { node: JSONContent; moved: JSONContent[] } | null {
  let moved: JSONContent[] | null = null;
  const visit = (node: JSONContent): JSONContent => {
    if (!node.content) return node;
    const parts = splitMarkers(node.content, first + second);
    const start = parts.findIndex((part) => part.type === "marker" && part.text === first);
    const end = parts.findIndex((part) => part.type === "marker" && part.text === second);
    if (start < 0 && end < 0) return { ...node, content: node.content.map(visit) };
    if (start < 0 || end < start || moved) throw new Error("markers apart");
    moved = parts.slice(start + 1, end);
    return { ...node, content: [...parts.slice(0, start), ...parts.slice(end + 1)] };
  };
  try {
    const node = visit(root);
    return moved ? { node, moved } : null;
  } catch {
    return null;
  }
}

/** The document with `nodes` where the marker stands: inline at its place, blocks beside its paragraph. */
export function mixedDisplayEdges(nodes: readonly JSONContent[]) {
  const mixed = nodes.length > 1 && nodes.some((n) => n.type === "latexDisplayMath");
  const open = (node: JSONContent | undefined) =>
    mixed &&
    node?.type === "paragraph" &&
    Object.values(node.attrs ?? {}).every((value) => value == null);
  return { start: open(nodes[0]), end: open(nodes.at(-1)) };
}

/** The document without what lies between two markers in one paragraph, and what was there. */
function putAt(
  root: JSONContent,
  marker: string,
  nodes: readonly JSONContent[],
  pastedBytes?: string,
): JSONContent | null {
  let found = false;
  const inline = nodes.every(isInline);
  const visit = (node: JSONContent): JSONContent => {
    // Theorem and frame nodes also retain the marked body as literal source.
    const raw = node.attrs?.raw;
    if (pastedBytes !== undefined && typeof raw === "string" && raw.includes(marker))
      node = { ...node, attrs: { ...node.attrs, raw: raw.replace(marker, () => pastedBytes) } };
    if (!node.content) return node;
    const content = node.content.flatMap((child): JSONContent[] => {
      const parts = child.content && splitMarkers(child.content, marker);
      const at = parts?.findIndex((part) => part.type === "marker") ?? -1;
      if (at < 0 || inline) return [visit(child)];
      found = true;
      if (pastedBytes !== undefined && child.type === "paragraph") {
        const { start, end } = mixedDisplayEdges(nodes);
        if (start || end)
          return [
            {
              ...child,
              content: [...parts!.slice(0, at), ...(start ? (nodes[0]!.content ?? []) : [])],
            },
            ...nodes.slice(start ? 1 : 0, end ? -1 : undefined),
            {
              ...child,
              content: [...(end ? (nodes.at(-1)!.content ?? []) : []), ...parts!.slice(at + 1)],
            },
          ];
      }
      return [
        { ...child, content: parts!.slice(0, at) },
        ...nodes,
        { ...child, content: parts!.slice(at + 1) },
      ];
    });
    if (!inline) return { ...node, content };
    const parts = splitMarkers(content, marker);
    const at = parts.findIndex((part) => part.type === "marker");
    if (at < 0) return { ...node, content };
    found = true;
    // Moved bytes take the marks of their new place; pasted ones keep theirs too.
    const context = parts[at]!.marks ?? [];
    const placed = nodes.map(({ marks: own, ...item }) => {
      const kept = [...context, ...(pastedBytes === undefined ? [] : (own ?? []))];
      const marks = kept.filter(
        (mark, index) =>
          kept.findIndex((other) => JSON.stringify(other) === JSON.stringify(mark)) === index,
      );
      return marks.length ? { ...item, marks } : item;
    });
    return { ...node, content: [...parts.slice(0, at), ...placed, ...parts.slice(at + 1)] };
  };
  const result = visit(root);
  return found ? result : null;
}

/** Text runs joined, the spaces TeX collapses collapsed, empty paragraphs and markers gone. */
function normalized(node: JSONContent): JSONContent {
  if (!node.content) return node;
  const children = node.content
    .filter((child) => child.type !== "marker")
    .map(normalized)
    .filter((child) => child.type !== "paragraph" || child.content?.length);
  if (!children.some((child) => child.type === "text")) return { ...node, content: children };
  const joined: JSONContent[] = [];
  for (const child of children) {
    const last = joined.at(-1);
    if (
      child.type === "text" &&
      last?.type === "text" &&
      JSON.stringify(last.marks ?? []) === JSON.stringify(child.marks ?? [])
    )
      joined[joined.length - 1] = { ...last, text: `${last.text}${child.text}` };
    else joined.push(child);
  }
  const content = joined
    .map((child, index) => {
      if (child.type !== "text") return child;
      let text = child.text!.replace(/[ \t\r\n]+/gu, " ");
      if (index === 0) text = text.replace(/^ /u, "");
      if (index === joined.length - 1) text = text.replace(/ $/u, "");
      return { ...child, text };
    })
    .filter((child) => child.type !== "text" || child.text);
  return { ...node, content };
}
