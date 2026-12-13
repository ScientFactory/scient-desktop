import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";

/**
 * The text a popup opened at the caret works on (Cmd+K's link editor, the maths palette), followed
 * through every edit to the document, so an edit elsewhere moves it rather than losing it.
 * "deleted" once the edits removed it.
 */
type PopupTarget = { readonly from: number; readonly to: number } | "deleted" | null;
type Range = { readonly from: number; readonly to: number };

const popupTargetKey = new PluginKey<PopupTarget>("scientMarkdownPopupTarget");

/** A textblock's text, one character per position; inline objects read as U+FFFC. */
function blockText(block: ProseMirrorNode, start: number): { text: string; positions: number[] } {
  let text = "";
  const positions: number[] = [];
  block.forEach((child, offset) => {
    const chunk = child.isText ? child.text! : "￼";
    for (let index = 0; index < chunk.length; index += 1) positions.push(start + offset + index);
    text += chunk;
  });
  positions.push(start + block.content.size);
  return { text, positions };
}

/** Each place `needle` occurs in the textblocks of `doc` between `from` and `to`. */
function occurrences(doc: ProseMirrorNode, from: number, to: number, needle: string) {
  const found: { block: ReturnType<typeof blockText>; index: number }[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    const block = blockText(node, pos + 1);
    for (let index = block.text.indexOf(needle); index >= 0;) {
      found.push({ block, index });
      index = block.text.indexOf(needle, index + 1);
    }
    return false;
  });
  return found;
}

/**
 * Where the target is after an edit replaced its whole block (an outside update rewrites the
 * blocks it touches): its text, or for a caret the text on one side of it, found exactly once
 * in what replaced the block. Null when that text is gone or appears more than once.
 */
function survivingTarget(transaction: Transaction, target: Range): Range | null {
  const $from = transaction.before.resolve(target.from);
  if (!$from.parent.isTextblock || !$from.sameParent(transaction.before.resolve(target.to)))
    return null;
  const old = blockText($from.parent, $from.start());
  const at = (pos: number) => old.positions.indexOf(pos);
  const from = transaction.mapping.map(target.from, -1);
  const to = transaction.mapping.map(target.to, 1);
  const find = (needle: string) => {
    if (needle.length === 0) return null;
    const found = occurrences(transaction.doc, from, to, needle);
    return found.length === 1 ? found[0]! : null;
  };
  if (target.from !== target.to) {
    const needle = old.text.slice(at(target.from), at(target.to));
    const match = find(needle);
    return match
      ? {
          from: match.block.positions[match.index]!,
          to: match.block.positions[match.index + needle.length]!,
        }
      : null;
  }
  const after = find(old.text.slice(at(target.from)));
  if (after)
    return { from: after.block.positions[after.index]!, to: after.block.positions[after.index]! };
  const needle = old.text.slice(0, at(target.from));
  const before = find(needle);
  const caret = before?.block.positions[before.index + needle.length];
  return caret === undefined ? null : { from: caret, to: caret };
}

export function popupTargetPlugin(): Plugin<PopupTarget> {
  return new Plugin<PopupTarget>({
    key: popupTargetKey,
    state: {
      init: () => null,
      apply(transaction, target) {
        const requested = transaction.getMeta(popupTargetKey) as PopupTarget | undefined;
        if (requested !== undefined) return requested;
        if (target === null || target === "deleted" || !transaction.docChanged) return target;
        const start = transaction.mapping.mapResult(target.from, 1);
        const end = transaction.mapping.mapResult(target.to, -1);
        const deleted = target.from === target.to ? start.deletedAcross : start.pos >= end.pos;
        if (!deleted) return { from: start.pos, to: end.pos };
        return survivingTarget(transaction, target) ?? "deleted";
      },
    },
  });
}

export function popupTarget(state: EditorState): PopupTarget {
  return popupTargetKey.getState(state) ?? null;
}

export function setPopupTarget(transaction: Transaction, target: PopupTarget): Transaction {
  return transaction.setMeta(popupTargetKey, target);
}
