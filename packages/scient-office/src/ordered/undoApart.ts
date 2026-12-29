import { isText, type WordNode, type WordPackage } from "../word/tree.ts";
import { changedIn, changesTo } from "./back.ts";
import { type Entry, isChange } from "./change.ts";
import { WordRoom } from "./room.ts";

/**
 * Invert only the named edit, on top of the work that followed it. Use one replay so the
 * immutable paragraph nodes themselves tell us if someone changed even just the formatting.
 * Refuse structural changes and effects outside the paragraphs, such as a comment with replies.
 */
export function undoApart(
  opening: WordPackage,
  log: readonly Entry[],
  at: number,
): WordPackage | null {
  const edit = log[at];
  if (!edit || !isChange(edit)) return null;
  const room = new WordRoom(opening);
  if (room.replay(log.slice(0, at)) !== 0) return null;
  const { tree } = room;
  const before = tree.pkg;
  if (room.replay([edit]) !== 0) return null;
  const paragraphs = changedIn(before, tree.pkg);
  if (paragraphs.length === 0) return null;
  const inside = new Set<string>();
  const visit = (node: WordNode) => {
    inside.add(node.id);
    if (!isText(node)) node.children.forEach(visit);
  };
  const touched = [];
  for (const { was, now } of paragraphs) {
    if (!was || !now || was.id !== now.id) return null;
    visit(was);
    visit(now);
    touched.push({ node: now, parent: tree.parentOf(now.id) });
  }
  const inverse = changesTo(before, tree);
  const local = inverse.every((effect) => {
    if (effect.kind === "splice") return inside.has(effect.parent);
    if (effect.kind === "putNode") return inside.has(effect.descriptor.logicalId);
    return "logicalId" in effect && inside.has(effect.logicalId);
  });
  if (!local || inverse.length === 0) return null;
  if (room.replay(log.slice(at + 1)) !== 0) return null;
  for (const { node, parent } of touched)
    if (tree.node(node.id) !== node || tree.parentOf(node.id) !== parent) return null;
  // Even a restored node id or a dangling reference must be refused by the ordinary tree checks.
  if (tree.take({ ...edit, effects: inverse }) !== null) return null;
  return tree.pkg;
}
