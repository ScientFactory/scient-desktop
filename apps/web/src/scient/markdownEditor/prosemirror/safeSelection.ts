import { GapCursor } from "prosemirror-gapcursor";
import type { Node as ProseMirrorNode, ResolvedPos } from "prosemirror-model";
import { Selection, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

import { isLeadingFrontMatter } from "./blocks";

/**
 * Find a writable text position or legal block gap without selecting the node
 * itself. This keeps leaving an atom editor from making the next printable key
 * replace the entire source island.
 */
export function selectionOutsideNode(
  document: ProseMirrorNode,
  position: number,
  nodeSize: number,
): Selection | null {
  return (
    selectionBesideNode(document, position, nodeSize, "after") ??
    selectionBesideNode(document, position, nodeSize, "before")
  );
}

/** A textblock the outer editor types into itself; a code block is its own nested editor. */
function isWritableTextblock(node: ProseMirrorNode): boolean {
  return node.isTextblock && !node.type.spec.code;
}

/**
 * The first or last writable text position inside `node`'s content, or null. With `bound`, only
 * positions at or after it (start) or at or before it (end) qualify. Skip subtrees outside that
 * range and pass the bound only into the child that spans it.
 */
function edgeTextPosition(
  node: ProseMirrorNode,
  contentStart: number,
  edge: "start" | "end",
  bound?: number,
): number | null {
  let position = edge === "start" ? contentStart : contentStart + node.content.size;
  for (let step = 0; step < node.childCount; step += 1) {
    const child = node.child(edge === "start" ? step : node.childCount - 1 - step);
    const childStart = edge === "start" ? position : position - child.nodeSize;
    const childEnd = childStart + child.nodeSize;
    position = edge === "start" ? childEnd : childStart;
    if (bound !== undefined && (edge === "start" ? childEnd <= bound : childStart >= bound)) {
      continue;
    }
    const holdsBound = bound !== undefined && childStart < bound && bound < childEnd;
    if (isWritableTextblock(child)) {
      if (holdsBound) return bound;
      return edge === "start" ? childStart + 1 : childEnd - 1;
    }
    if (!child.isAtom && !child.isTextblock) {
      const inner = edgeTextPosition(child, childStart + 1, edge, holdsBound ? bound : undefined);
      if (inner !== null) return inner;
    }
  }
  return null;
}

/** The document's first or last writable text, for extending a selection there. */
export function documentEdgeText(
  document: ProseMirrorNode,
  edge: "start" | "end",
): TextSelection | null {
  const text = edgeTextPosition(document, 0, edge);
  return text === null ? null : TextSelection.create(document, text);
}

/**
 * Where Shift+Cmd+Up/Down extends from to reach the edge text at `head`: the anchor when it is in
 * writable text. From a gap, a selected node or code's hidden text, use the nearest writable text
 * toward `head`, so the selection never starts inside code. Null when already past `head`.
 */
export function edgeExtensionAnchor(
  document: ProseMirrorNode,
  $anchor: ResolvedPos,
  edge: "start" | "end",
  head: number,
): ResolvedPos | null {
  if ($anchor.parent.inlineContent && !$anchor.parent.type.spec.code) return $anchor;
  if (edge === "end" ? $anchor.pos >= head : $anchor.pos <= head) return null;
  const text = edgeTextPosition(document, 0, edge === "end" ? "start" : "end", $anchor.pos);
  return text === null ? null : document.resolve(text);
}

/**
 * Where a move to the document's start (after front matter) or end lands: the edge block's text,
 * found through lists, quotes and tables. Otherwise use the gap at the edge so typing makes a
 * paragraph there and never goes into an equation, rule, code block or diagram.
 */
export function documentEdgeSelection(document: ProseMirrorNode, edge: "start" | "end"): Selection {
  const first = document.firstChild;
  const start = first && isLeadingFrontMatter(first) ? first.nodeSize : 0;
  const gap = edge === "start" ? start : document.content.size;
  let node = edge === "start" ? document.childAfter(start).node : document.lastChild;
  let position = edge === "start" ? start : gap - (node?.nodeSize ?? 0);
  while (node && !node.isTextblock && !node.isAtom && node.childCount > 0) {
    const inner: ProseMirrorNode = edge === "start" ? node.firstChild! : node.lastChild!;
    position = edge === "start" ? position + 1 : position + node.nodeSize - 1 - inner.nodeSize;
    node = inner;
  }
  if (node && isWritableTextblock(node)) {
    const inside = edge === "start" ? position + 1 : position + node.nodeSize - 1;
    return TextSelection.create(document, inside);
  }
  return new GapCursor(document.resolve(gap));
}

export type AtomBoundarySide = "after" | "before";
export type PhysicalTextDirection = "ltr" | "rtl";

/** Read the direction that the browser actually uses to lay out an element. */
export function computedTextDirection(
  element: HTMLElement,
  fallback: PhysicalTextDirection,
): PhysicalTextDirection {
  const direction = getComputedStyle(element).direction;
  return direction === "ltr" || direction === "rtl" ? direction : fallback;
}

/** Find a writable selection on one requested side of an atom. */
function selectionBesideNode(
  document: ProseMirrorNode,
  position: number,
  nodeSize: number,
  side: AtomBoundarySide,
): Selection | null {
  const boundary = document.resolve(
    side === "after" ? Math.min(position + nodeSize, document.content.size) : Math.max(0, position),
  );
  const direction = side === "after" ? 1 : -1;
  const textSelection = Selection.findFrom(boundary, direction, true);
  if (textSelection) return textSelection;
  // At a block boundary the installed gap-cursor plugin can create a paragraph
  // on composition without replacing the atom. Inline parents normally expose
  // a TextSelection in the requested direction.
  return boundary.parent.inlineContent ? null : new GapCursor(boundary);
}

/** Move focus out of one nested atom editor without mutating document bytes. */
export function leaveAtomEditor(
  view: EditorView,
  getPos: () => number | undefined,
  node: ProseMirrorNode,
): boolean {
  const position = getPos();
  if (position === undefined) return false;
  const selection = selectionOutsideNode(view.state.doc, position, node.nodeSize);
  if (!selection) return false;
  if (!view.state.selection.eq(selection)) {
    view.dispatch(view.state.tr.setSelection(selection));
  }
  view.focus();
  return true;
}

/** Move the outer editor caret to one requested document side of an inline atom. */
function moveSelectionBesideAtom(
  view: EditorView,
  getPos: () => number | undefined,
  node: ProseMirrorNode,
  side: AtomBoundarySide,
): boolean {
  const position = getPos();
  if (position === undefined) return false;
  const selection = selectionBesideNode(view.state.doc, position, node.nodeSize, side);
  if (!selection) return false;
  if (!view.state.selection.eq(selection)) {
    view.dispatch(view.state.tr.setSelection(selection));
  }
  view.focus();
  return true;
}

/** Remove an empty inline atom through its nested field without trapping focus. */
function deleteAtomFromEditor(
  view: EditorView,
  getPos: () => number | undefined,
  node: ProseMirrorNode,
): boolean {
  const position = getPos();
  if (position === undefined) return false;
  view.dispatch(view.state.tr.delete(position, position + node.nodeSize));
  view.focus();
  return true;
}

/**
 * Handle the native-looking exit keys shared by one-line atom fields.
 * The field direction locates its physical edge; the surrounding direction
 * maps that edge to the atom's logical before/after document position.
 */
export function handleInlineAtomEditorKeyDown(input: {
  readonly editor: HTMLInputElement | HTMLTextAreaElement;
  readonly event: KeyboardEvent;
  readonly fieldDirection: PhysicalTextDirection;
  readonly getPos: () => number | undefined;
  readonly node: ProseMirrorNode;
  readonly surroundingDirection: PhysicalTextDirection;
  readonly view: EditorView;
}): boolean {
  const { editor, event, fieldDirection, getPos, node, surroundingDirection, view } = input;
  if (event.isComposing) return false;

  if (event.key === "Escape") {
    if (!leaveAtomEditor(view, getPos, node)) return false;
    event.preventDefault();
    return true;
  }

  // Modified keys retain their native field or application semantics. In
  // particular, Shift+Arrow must not collapse into an ordinary atom exit.
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;

  if (event.key === "Enter") {
    if (!leaveAtomEditor(view, getPos, node)) return false;
    event.preventDefault();
    return true;
  }

  const { selectionEnd, selectionStart, value } = editor;
  if (event.key === "Backspace" && value.length === 0) {
    if (!deleteAtomFromEditor(view, getPos, node)) return false;
    event.preventDefault();
    return true;
  }
  if (selectionStart !== selectionEnd) return false;

  const physicalSide =
    event.key === "ArrowLeft" ? "left" : event.key === "ArrowRight" ? "right" : null;
  if (physicalSide === null) return false;
  const atBoundary =
    (fieldDirection === "ltr") === (physicalSide === "left")
      ? selectionStart === 0
      : selectionEnd === value.length;
  const side: AtomBoundarySide =
    (surroundingDirection === "ltr") === (physicalSide === "left") ? "before" : "after";
  if (!atBoundary || !moveSelectionBesideAtom(view, getPos, node, side)) return false;
  event.preventDefault();
  return true;
}
