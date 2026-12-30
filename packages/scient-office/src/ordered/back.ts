import type { CanonicalRelationshipRecord } from "@docx-editor.dev/core/collaboration/replication";
import { partNameKey } from "@docx-editor.dev/core/store";

import {
  isParagraph,
  isText,
  type WordAttribute,
  type WordElement,
  type WordNode,
  type WordPackage,
} from "../word/tree.ts";
import { base64Of, type Effect } from "./change.ts";
import type { WordTree } from "./tree.ts";

/** One paragraph before and after an edit. Without `was` it is new, without `now` it is gone. */
export interface Changed {
  readonly was?: WordElement;
  readonly now?: WordElement;
}

/** The paragraphs that are not the same in two states of the document, in their order. */
export function changedIn(before: WordPackage, after: WordPackage): Changed[] {
  const lost = new Map<string, WordElement>();
  const found: Changed[] = [];
  const all = (node: WordNode, each: (paragraph: WordElement) => void) => {
    if (isText(node)) return;
    if (isParagraph(node)) each(node);
    else for (const child of node.children) all(child, each);
  };
  const fresh = (node: WordNode) => all(node, (now) => found.push({ now }));
  const gone = (node: WordNode) => all(node, (was) => lost.set(was.id, was));
  const compare = (a: WordNode, b: WordNode) => {
    if (a === b || isText(a) || isText(b)) return;
    if (isParagraph(a) && isParagraph(b)) return void found.push({ was: a, now: b });
    const had = new Map(a.children.map((child) => [child.id, child]));
    for (const child of b.children) {
      const old = had.get(child.id);
      had.delete(child.id);
      if (old === undefined) fresh(child);
      else compare(old, child);
    }
    had.forEach(gone);
  };
  for (const name of new Set([...before.parts.keys(), ...after.parts.keys()])) {
    if (name.endsWith(".rels")) continue;
    const [a, b] = [before, after].map(({ parts }) => parts.get(name)?.root) as unknown[] as [
      WordNode | undefined,
      WordNode | undefined,
    ];
    if (a !== undefined && b !== undefined && a.id === b.id) compare(a, b);
    else {
      if (a !== undefined) gone(a);
      if (b !== undefined) fresh(b);
    }
  }
  // One that went elsewhere is still that one.
  const pairs = found.map((each): Changed => {
    const was = each.was ?? lost.get(each.now!.id);
    lost.delete(each.now!.id);
    return was === undefined ? each : { ...each, was };
  });
  return [...pairs, ...[...lost.values()].map((was) => ({ was }))];
}

const keyOf = ({ namespaceUri, localName }: WordAttribute) => `${namespaceUri} ${localName}`;
const nameOf = ({ namespaceUri, localName, prefix }: WordAttribute | WordElement) => ({
  namespaceUri,
  localName,
  ...(prefix === undefined ? {} : { prefix }),
});

/** The effects that make the document in `tree` exactly this earlier or later state of it. */
export function changesTo(target: WordPackage, tree: WordTree): Effect[] {
  const effects: Effect[] = [];
  const text = (logicalId: string, was: string, is: string) => {
    if (was === is) return;
    const least = Math.min(was.length, is.length);
    let [head, tail] = [0, 0];
    while (head < least && was[head] === is[head]) head += 1;
    while (tail < least - head && was.at(-1 - tail) === is.at(-1 - tail)) tail += 1;
    const [insert, deleteCount] = [is.slice(head, is.length - tail), was.length - tail - head];
    effects.push({ kind: "spliceText", logicalId, utf16Start: head, deleteCount, insert });
  };
  const settings = (
    was: Pick<WordElement, "attributes" | "namespaceBindings">,
    is: WordElement,
  ) => {
    const set = (each: WordAttribute, value: string | null) =>
      effects.push({
        kind: "setAttribute",
        logicalId: is.id,
        qname: nameOf(each),
        value,
      } as Effect);
    const bind = (prefix: string, uri: string | null) =>
      effects.push({ kind: "setNamespaceBinding", logicalId: is.id, prefix, uri } as Effect);
    if (was.attributes !== is.attributes) {
      const old = new Map(was.attributes.map((each) => [keyOf(each), each]));
      for (const each of is.attributes) {
        if (old.get(keyOf(each))?.value !== each.value) set(each, each.value);
        old.delete(keyOf(each));
      }
      for (const each of old.values()) set(each, null);
    }
    if (was.namespaceBindings === is.namespaceBindings) return;
    const old = new Map(was.namespaceBindings.map((each) => [each.prefix, each.namespaceUri]));
    for (const { prefix, namespaceUri } of is.namespaceBindings) {
      if (old.get(prefix) !== namespaceUri) bind(prefix, namespaceUri);
      old.delete(prefix);
    }
    for (const prefix of old.keys()) bind(prefix, null);
  };
  /** Makes the node, or what is there already the same. Returns its name. */
  const make = (node: WordNode): string => {
    const { id } = node;
    const was = tree.node(id);
    if (was === node) return id;
    if (isText(node)) {
      if (was === undefined)
        effects.push({ kind: "putNode", descriptor: { logicalId: id, kind: "textValue" } });
      text(id, was !== undefined && isText(was) ? was.value : "", node.value);
      return id;
    }
    const had = was !== undefined && !isText(was) ? was : null;
    if (had === null || had.kind !== node.kind || had.localName !== node.localName) {
      const descriptor = { logicalId: id, kind: node.kind, qname: nameOf(node) };
      const isTurn = had !== null;
      effects.push({ kind: "putNode", descriptor, ...(isTurn && { turn: true }) } as Effect);
    }
    settings(had ?? { attributes: [], namespaceBindings: [] }, node);
    const old = (had?.children ?? []).map((child) => child.id);
    const now = node.children.map(make);
    let [head, tail] = [0, 0];
    const least = Math.min(old.length, now.length);
    while (head < least && old[head] === now[head]) head += 1;
    while (tail < least - head && old.at(-1 - tail) === now.at(-1 - tail)) tail += 1;
    const gone = old.slice(head, old.length - tail);
    const put = now.slice(head, now.length - tail);
    if (gone.length + put.length > 0)
      effects.push({ kind: "splice", parent: id, after: old[head - 1] ?? null, gone, put });
    return id;
  };

  const { pkg } = tree;
  const isLinks = (name: string) => name.endsWith(".rels");
  const last: Effect[] = [];
  for (const [storageKey, bytes] of target.partBytes)
    if (!pkg.partBytes.has(storageKey)) {
      const mediaType = target.contentTypes.overrides.get(partNameKey(storageKey)) ?? "";
      const descriptor = { storageKey, mediaType } as never;
      effects.push({ kind: "putBinary", descriptor, bytes: base64Of(bytes) });
    }
  for (const storageKey of pkg.partBytes.keys())
    if (!target.partBytes.has(storageKey)) last.push({ kind: "deleteBinary", storageKey });
  for (const [name, part] of target.parts) {
    if (isLinks(name) || pkg.parts.get(name) === part) continue;
    const had = pkg.parts.get(name);
    if (had !== undefined && had.root.id !== part.root.id)
      effects.push({ kind: "deleteXmlPart", name });
    const rootLogicalId = make(part.root as unknown as WordNode);
    if (had?.root.id !== rootLogicalId) effects.push({ kind: "putXmlPart", name, rootLogicalId });
  }
  for (const name of pkg.parts.keys())
    if (!isLinks(name) && !target.parts.has(name)) last.push({ kind: "deleteXmlPart", name });
  const [was, is] = [pkg.contentTypes.overrides, target.contentTypes.overrides];
  if (was !== is) {
    for (const [partName, mediaType] of is)
      if (was.get(partName) !== mediaType)
        effects.push({ kind: "putContentTypeOverride", partName, mediaType });
    for (const partName of was.keys())
      if (!is.has(partName)) last.push({ kind: "deleteContentTypeOverride", partName });
  }
  if (pkg.relationships !== target.relationships)
    for (const owner of new Set([...pkg.relationships.keys(), ...target.relationships.keys()])) {
      const [old, now] = [pkg, target].map(
        ({ relationships }) => new Map(relationships.get(owner)?.map((link) => [link.id, link])),
      ) as [Map<string, CanonicalRelationshipRecord>, Map<string, CanonicalRelationshipRecord>];
      const isSame = (a?: CanonicalRelationshipRecord, b?: CanonicalRelationshipRecord) =>
        a?.rawTarget === b?.rawTarget && a?.type === b?.type && a?.targetMode === b?.targetMode;
      for (const [id, record] of now)
        if (!isSame(old.get(id), record)) effects.push({ kind: "putRelationship", owner, record });
      for (const relationshipId of old.keys())
        if (!now.has(relationshipId))
          last.push({ kind: "deleteRelationship", owner, relationshipId });
    }
  return [...effects, ...last];
}

/** One edit, or one stretch of typing: the document before and after it. */
interface Step {
  readonly before: WordPackage;
  readonly after: WordPackage;
  readonly group: symbol | undefined;
}
type Way = "undo" | "redo";

/**
 * What this window can take back: its own steps and those of agents, latest last. Each leads to
 * the very document there was, so another person's change ends it.
 */
export class Steps {
  #done: Step[] = [];
  #undone: Step[] = [];
  can = (way: Way) => this.#of(way).length > 0;
  #of = (way: Way) => (way === "undo" ? this.#done : this.#undone);

  did(before: WordPackage, after: WordPackage, group?: symbol) {
    if (before === after) return;
    this.#undone = [];
    const last = this.#done.at(-1);
    if (group !== undefined && group === last?.group && last.after === before) {
      this.#done.pop();
      this.#done.push({ ...last, after });
    } else this.#done.push({ before, after, group });
  }
  /** The document a step in this way leads to. */
  to(way: Way): WordPackage | null {
    const step = this.#of(way).at(-1);
    return step === undefined ? null : way === "undo" ? step.before : step.after;
  }
  took(way: Way) {
    const step = this.#of(way).pop();
    // Typing after this is a step of its own.
    if (step !== undefined)
      this.#of(way === "undo" ? "redo" : "undo").push({ ...step, group: undefined });
  }
  clear() {
    this.#done = [];
    this.#undone = [];
  }
}
