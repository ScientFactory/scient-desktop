import type { CanonicalPrimitiveJournal } from "@docx-editor.dev/core/collaboration/replication";

import { isText, type WordElement, type WordNode, type WordPackage } from "../word/tree.ts";
import { attributeOf } from "../word/props.ts";
import type { Effect } from "./change.ts";
import { faultsIn } from "./check.ts";
import { LINKS } from "./numbers.ts";
import type { WordTree } from "./tree.ts";

/**
 * Pasted text can bring a bookmark of a name that is there. The engine then takes the older one
 * away before it does anything else, and does not say so. Returns the marks of those.
 */
export function pastedOver(journal: CanonicalPrimitiveJournal, tree: WordTree) {
  const names = new Set<string>();
  const pasted = new Set<string>();
  for (const effect of journal.effects)
    if (effect.kind === "putNode" && effect.descriptor.kind === "bookmarkStart") {
      if (effect.descriptor.logicalId.includes("#paste:")) pasted.add(effect.descriptor.logicalId);
    } else if (effect.kind === "setAttribute" && pasted.has(effect.logicalId))
      if (effect.qname.localName === "name" && effect.value) names.add(effect.value);
  const found: Array<{ readonly parent: string; readonly mark: string }> = [];
  if (names.size === 0) return found;
  const main = tree.pkg.parts.get(tree.pkg.mainDocumentPart)!.root as unknown as WordNode;
  const ids = new Set<string>();
  const look = (node: WordNode, seen: (child: WordNode, parent: string) => void) => {
    if (isText(node)) return;
    for (const child of node.children) {
      if (!isText(child) && /^bookmark(?:Start|End)$/u.test(child.localName)) seen(child, node.id);
      else look(child, seen);
    }
  };
  look(main, (mark) => {
    if (names.has(attributeOf(mark, "name") ?? "")) ids.add(attributeOf(mark, "id") ?? "");
  });
  look(main, (mark, parent) => {
    if (ids.has(attributeOf(mark, "id") ?? "")) found.push({ parent, mark: mark.id });
  });
  return found;
}

/**
 * What the engine leaves behind when it takes something away. One rule for all of it: what leads
 * to something that is gone goes too, and so does a comment or note that nothing leads to. `open`
 * are the names a change may have left so.
 */
export function leftovers(open: Iterable<string>, tree: WordTree): Effect[] {
  const found = new Map<string, Effect>();
  const take = (node: WordElement) => {
    let id = node.id;
    let parent = tree.parentOf(id)!;
    const run = tree.node(parent);
    // A mark stands alone in its run, which then says nothing.
    if (run !== undefined && !isText(run) && run.localName === "r")
      if (run.children.every((child) => child.id === id || /Pr$/u.test(nameOf(child))))
        [id, parent] = [parent, tree.parentOf(parent)!];
    found.set(id, { kind: "splice", parent, after: null, gone: [id], put: [] });
  };
  for (const name of open) {
    if (!tree.isOpen(name)) continue;
    const { holders, users } = tree.about(name);
    if (holders.length > 0) for (const id of holders) take(tree.node(id) as WordElement);
    else
      for (const user of users) {
        const answers = user.attributes.find(({ localName }) => localName === "paraIdParent");
        // An answer stays when what it answered is gone.
        if (answers === undefined || name !== `paragraph ${answers.value}`) take(user);
        else {
          const { value: _, kind: __, ...qname } = answers;
          const effect = { kind: "setAttribute", logicalId: user.id, qname, value: null } as Effect;
          found.set(user.id, effect);
        }
      }
  }
  return [...found.values()];
}
const nameOf = (node: WordNode) => (isText(node) ? "" : node.localName);

/**
 * One end of a bookmark or a marked range whose other end went with what was taken away, and a
 * control that has nothing in it any more.
 */
export function halves(before: WordPackage, tree: WordTree): Effect[] {
  const had = faultsIn(before);
  const EMPTY = "an empty sdtContent";
  const isEmptied = (faultsIn(tree.pkg).get(EMPTY) ?? 0) > (had.get(EMPTY) ?? 0);
  const alone = new Set<string>();
  for (const [fault, count] of faultsIn(tree.pkg)) {
    const half = /^((?:bookmark|comment|perm) \S+) (?:has no end|ends without a start)$/u.exec(
      fault,
    );
    if (half !== null && count > (had.get(fault) ?? 0)) alone.add(half[1]!);
  }
  const found: Effect[] = [];
  const look = (node: WordNode) => {
    if (isText(node)) return;
    const [, kind] = /^(bookmark|comment|perm)(?:Range)?(?:Start|End)$/u.exec(node.localName) ?? [];
    if (kind !== undefined && alone.has(`${kind} ${attributeOf(node, "id")}`)) {
      const parent = tree.parentOf(node.id)!;
      found.push({ kind: "splice", parent, after: null, gone: [node.id], put: [] });
    }
    const content = node.children.find((child) => nameOf(child) === "sdtContent");
    if (isEmptied && node.localName === "sdt" && content !== undefined && !isText(content))
      if (content.children.length === 0) {
        const parent = tree.parentOf(node.id)!;
        found.push({ kind: "splice", parent, after: null, gone: [node.id], put: [] });
      }
    node.children.forEach(look);
  };
  if (alone.size > 0 || isEmptied)
    for (const { root } of tree.pkg.parts.values()) look(root as unknown as WordNode);
  return found;
}

const NOTES = ["/word/footnotes.xml", "/word/endnotes.xml"] as const;
/**
 * A footnote becomes an endnote, or the other way: it moves to another file, and the engine leaves
 * the links and pictures it uses behind. Returns the effects with those brought along.
 */
export function withItsLinks(effects: ReadonlyArray<Effect>, tree: WordTree): Effect[] {
  const roots = NOTES.map((name) => tree.pkg.parts.get(name)?.root.id);
  const parents = new Map<string, string>();
  const left = new Set<string>();
  for (const each of effects)
    if (each.kind === "splice") {
      for (const id of each.put) parents.set(id, each.parent);
      if (each.gone.length > 0) left.add(each.parent);
    } else if (each.kind === "putXmlPart" && NOTES.includes(each.name as never))
      roots[NOTES.indexOf(each.name as never)] ??= each.rootLogicalId;
  const links = NOTES.map((name) => [...(tree.pkg.relationships.get(name) ?? [])]);
  const fresh: Effect[] = [];
  const all = effects.map((each) => {
    if (each.kind !== "setAttribute" || !LINKS.test(each.qname.namespaceUri)) return each;
    let root = each.logicalId;
    while (parents.has(root)) root = parents.get(root)!;
    const to = roots.indexOf(root);
    if (to < 0 || !left.has(roots[1 - to] ?? "")) return each;
    const link = links[1 - to]!.find(({ id }) => id === each.value);
    if (link === undefined) return each;
    const isSame = (other: typeof link) =>
      other.type === link.type && other.rawTarget === link.rawTarget;
    let mine = links[to]!.find(isSame);
    if (mine === undefined) {
      let id = link.id;
      for (let n = 1; links[to]!.some((other) => other.id === id); n += 1) id = `${link.id}n${n}`;
      const owner = NOTES[to]!;
      mine = { ...link, id, ownerPart: owner };
      links[to]!.push(mine);
      fresh.push({ kind: "putRelationship", owner, record: mine });
    }
    return { ...each, value: mine.id };
  });
  return [...all, ...fresh];
}
