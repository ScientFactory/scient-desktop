import type { CanonicalAttributeName } from "@docx-editor.dev/core/collaboration/replication";
import { partNameKey } from "@docx-editor.dev/core/store";

import {
  isText,
  WORD,
  type WordAttribute,
  type WordElement,
  type WordNode,
  type WordPackage,
} from "../word/tree.ts";
import { freeId } from "../word/open.ts";
import { type Change, type Effect, NotApplicable, refuse } from "./change.ts";
import { withLinks } from "./links.ts";
import { givenBy, hasFile, markOf, namedBy, targetOf } from "./numbers.ts";
/** A map that a copy can go on from without copying it. */
class Layered<V> {
  #base: Map<string, V>;
  #over: Map<string, V | undefined>;
  constructor(base = new Map<string, V>(), over = new Map<string, V | undefined>()) {
    this.#base = base;
    this.#over = over;
  }
  get = (key: string) => (this.#over.has(key) ? this.#over.get(key) : this.#base.get(key));
  set(key: string, value: V | undefined) {
    this.#over.set(key, value);
  }
  fork = () => new Layered(this.#base, new Map(this.#over));
  /** Only for the one copy that is left. */
  settle() {
    for (const [key, value] of this.#over)
      if (value === undefined) this.#base.delete(key);
      else this.#base.set(key, value);
    this.#over = new Map();
  }
}

const sameName = (a: CanonicalAttributeName, b: CanonicalAttributeName) =>
  a.namespaceUri === b.namespaceUri && a.localName === b.localName;
function attribute(name: CanonicalAttributeName, value: string): WordAttribute {
  const kind =
    name.localName === "space" && name.namespaceUri === "http://www.w3.org/XML/1998/namespace"
      ? "xmlSpace"
      : name.localName === "val" && name.namespaceUri === WORD
        ? "wmlVal"
        : "genericExtension";
  return { kind, ...name, value };
}
/** Whether something stands in what is only there for programs that do not know the rest. */
function isOld(
  id: string,
  up: (id: string) => string | undefined,
  nodeOf: (id: string) => WordNode | undefined,
): boolean {
  for (let at = up(id); at !== undefined; at = up(at)) {
    const node = nodeOf(at);
    if (node !== undefined && !isText(node) && node.localName === "Fallback") return true;
  }
  return false;
}
const bytesOf = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

interface Draft {
  node: WordNode;
  children: string[] | null;
}

/** A change worked out on a document, and not made yet. */
export interface Plan {
  /** Paragraph ids it gives a second time, and others for them. */
  readonly twice: ReadonlyMap<string, string>;
  /** Names that now lead to nothing, or notes and comments that nothing leads to (`isOpen`). */
  readonly open: ReadonlySet<string>;
  /** The document it makes. */
  readonly pkg: WordPackage;
  readonly make: () => void;
}

/** What a window can take away itself when what it stands for is gone (`leftovers.ts`). */
const MENDED = /^(?:comment|footnote|endnote|paragraph|durable) /u;
const isMarked = (name: string) => /^(?:comment|footnote|endnote) /u.test(name);

/** One state of the document. */
export class WordTree {
  pkg: WordPackage;
  readonly #nodes: Layered<WordNode>;
  readonly #parents: Layered<string>;
  /** Which nodes have a number or name, and how many point to it (`numbers.ts`). */
  readonly #given: Layered<ReadonlyArray<string>>;
  readonly #named: Layered<number>;

  constructor(from: WordPackage | WordTree) {
    if (from instanceof WordTree) {
      this.pkg = from.pkg;
      this.#nodes = from.#nodes.fork();
      this.#parents = from.#parents.fork();
      this.#given = from.#given.fork();
      this.#named = from.#named.fork();
      return;
    }
    this.pkg = from;
    this.#nodes = new Layered();
    this.#parents = new Layered();
    this.#given = new Layered();
    this.#named = new Layered();
    for (const [name, { root }] of from.parts) this.#learn(root as unknown as WordNode, name);
    this.settle();
  }
  settle() {
    this.#nodes.settle();
    this.#parents.settle();
    this.#given.settle();
    this.#named.settle();
  }

  node = (id: string) => this.#nodes.get(id);
  parentOf = (id: string) => this.#parents.get(id);

  #learn(node: WordNode, part: string) {
    this.#nodes.set(node.id, node);
    if (isText(node)) return;
    const given = givenBy(node);
    if (given !== null) this.#given.set(given, [...(this.#given.get(given) ?? []), node.id]);
    for (const name of namedBy(
      node,
      () => part,
      () => isOld(node.id, this.parentOf, this.node),
    ))
      this.#named.set(name, (this.#named.get(name) ?? 0) + 1);
    for (const child of node.children) {
      this.#parents.set(child.id, node.id);
      this.#learn(child, part);
    }
  }

  /** Whether this name leads to nothing, or is of a note or comment that nobody can find. */
  isOpen(name: string): boolean {
    const isThere = this.#given.get(name) !== undefined;
    if (!isThere) return (this.#named.get(name) ?? 0) > 0;
    return isMarked(name) && (this.#named.get(markOf(name)) ?? 0) <= 0;
  }
  /** What has this name, and what points to it. Looks at the whole document. */
  about(name: string) {
    const users: WordElement[] = [];
    const look = (node: WordNode, part: string) => {
      if (isText(node)) return;
      if (
        namedBy(
          node,
          () => part,
          () => true,
        ).includes(name)
      )
        users.push(node);
      for (const child of node.children) look(child, part);
    };
    for (const [part, { root }] of this.pkg.parts) look(root as unknown as WordNode, part);
    return { holders: this.#given.get(name) ?? [], users };
  }

  /** Makes the change, or says why not and does nothing. `check` can say no to what comes out. */
  take(change: Change, check?: (pkg: WordPackage) => string | null): string | null {
    try {
      const { twice, pkg, make } = this.plan(change.effects);
      for (const id of twice.keys()) return `paragraph ${id} is there twice`;
      const broken = check?.(pkg) ?? null;
      if (broken === null) make();
      return broken;
    } catch (cause) {
      if (cause instanceof NotApplicable) return cause.message;
      throw cause;
    }
  }
  /** Makes a change the server already took. */
  apply = ({ effects }: Change) => this.plan(effects).make();

  /**
   * Works the change out, or throws `NotApplicable`. Nothing is different before `make`.
   * `unfinished`: what leads to nothing is not refused, and said in `open`.
   */
  plan(effects: ReadonlyArray<Effect>, unfinished = false): Plan {
    const drafts = new Map<string, Draft>();
    const parents = new Map<string, string | null>();
    const roots = new Map<string, string>();
    const loose = new Set<string>();
    /** What went elsewhere, and where it was. */
    const moved = new Map<string, string>();
    const parts = new Map(this.pkg.parts);
    let { relationships, partBytes } = this.pkg;
    let overrides: Map<string, string> | null = null;
    const parentOf = (id: string) =>
      parents.has(id) ? (parents.get(id) ?? undefined) : this.#parents.get(id);
    const draft = (id: string): Draft => {
      let held = drafts.get(id);
      if (held === undefined) {
        const node = this.#nodes.get(id) ?? refuse(`${id} is gone`);
        held = { node, children: isText(node) ? null : node.children.map((c) => c.id) };
        drafts.set(id, held);
      }
      return held;
    };
    const element = (id: string) => {
      const held = draft(id);
      if (held.children === null) refuse(`${id} is text`);
      return held as { node: WordElement; children: string[] };
    };
    const links = (owner: string) => (relationships.get(owner) ?? []).slice();
    /** A file that goes takes what is only about it along. The engine does not always say so. */
    const dropFile = (name: string) => {
      const key = partNameKey(name);
      if ((overrides ?? this.pkg.contentTypes.overrides).has(key)) {
        overrides ??= new Map(this.pkg.contentTypes.overrides);
        overrides.delete(key);
      }
      const isIt = (file: string) => partNameKey(file) === key;
      if (![...partBytes.keys()].some(isIt)) return;
      partBytes = new Map([...partBytes].filter(([file]) => !isIt(file)));
    };

    for (const effect of effects)
      switch (effect.kind) {
        case "putNode": {
          const { descriptor, turn } = effect;
          const id = descriptor.logicalId;
          if (turn) {
            const held = element(id);
            if ("qname" in descriptor)
              held.node = { ...held.node, ...descriptor.qname, kind: descriptor.kind };
            break;
          }
          if (this.#nodes.get(id) !== undefined || drafts.has(id)) refuse(`${id} is there already`);
          parents.set(id, null);
          loose.add(id);
          drafts.set(
            id,
            descriptor.kind === "textValue"
              ? { node: { id, kind: "textValue", value: "" }, children: null }
              : {
                  node: {
                    id,
                    kind: descriptor.kind,
                    ...(descriptor as { qname: CanonicalAttributeName }).qname,
                    namespaceBindings: [],
                    attributes: [],
                    children: [],
                  },
                  children: [],
                },
          );
          break;
        }
        case "spliceText": {
          const held = draft(effect.logicalId);
          if (!isText(held.node)) return refuse("text was written into an element");
          const { value } = held.node;
          const { utf16Start: at, deleteCount, insert } = effect;
          if (at + deleteCount > value.length) refuse("the text is shorter");
          held.node = {
            ...held.node,
            value: value.slice(0, at) + insert + value.slice(at + deleteCount),
          };
          break;
        }
        case "setAttribute": {
          const held = element(effect.logicalId);
          const { qname } = effect;
          const { value } = effect;
          const at = held.node.attributes.findIndex((a) => sameName(a, qname));
          const attributes = held.node.attributes.slice();
          if (value === null) {
            if (at >= 0) attributes.splice(at, 1);
          } else if (at >= 0) attributes[at] = { ...attributes[at]!, value };
          else attributes.push(attribute(qname, value));
          held.node = { ...held.node, attributes };
          break;
        }
        case "setNamespaceBinding": {
          const held = element(effect.logicalId);
          const rest = held.node.namespaceBindings.filter((b) => b.prefix !== effect.prefix);
          const { prefix, uri } = effect;
          held.node = {
            ...held.node,
            namespaceBindings: uri === null ? rest : [...rest, { prefix, namespaceUri: uri }],
          };
          break;
        }
        case "splice": {
          const { parent, after, gone, put } = effect;
          const { children } = element(parent);
          let at = after === null ? 0 : children.indexOf(after) + 1;
          if (after !== null && at === 0) refuse(`${after} is gone`);
          if (gone.length > 0) at = children.indexOf(gone[0]!);
          if (at < 0 || gone.some((id, i) => children[at + i] !== id)) refuse("not together");
          children.splice(at, gone.length, ...put);
          for (const id of gone)
            // Unless it already stands elsewhere: a move can say first where to.
            if (parentOf(id) === parent) {
              loose.add(id);
              parents.set(id, null);
            }
          for (const id of put) {
            loose.delete(id);
            parents.set(id, parent);
            const from = this.#parents.get(id);
            if (from !== undefined && from !== parent) moved.set(id, from);
          }
          break;
        }
        case "putXmlPart": {
          const { name, rootLogicalId } = effect;
          const had = parts.get(name);
          if (had !== undefined && had.root.id !== rootLogicalId)
            refuse(`${name} is there already`);
          loose.delete(rootLogicalId);
          roots.set(name, rootLogicalId);
          break;
        }
        case "deleteXmlPart":
          roots.delete(effect.name);
          if (parts.has(effect.name)) loose.add(parts.get(effect.name)!.root.id);
          parts.delete(effect.name);
          dropFile(effect.name);
          break;
        case "putRelationship": {
          const { owner, record } = effect;
          const list = links(owner).filter((link) => link.id !== record.id);
          relationships = new Map(relationships).set(owner, [...list, record]);
          break;
        }
        case "deleteRelationship":
          relationships = new Map(relationships).set(
            effect.owner,
            links(effect.owner).filter((link) => link.id !== effect.relationshipId),
          );
          break;
        case "putContentTypeOverride":
          overrides ??= new Map(this.pkg.contentTypes.overrides);
          overrides.set(effect.partName, effect.mediaType);
          break;
        case "deleteContentTypeOverride":
          overrides ??= new Map(this.pkg.contentTypes.overrides);
          overrides.delete(effect.partName);
          break;
        case "putBinary":
          partBytes = new Map(partBytes).set(effect.descriptor.storageKey, bytesOf(effect.bytes));
          break;
        case "deleteBinary":
          dropFile(effect.storageKey);
          break;
        default:
          refuse(`unknown: ${String((effect satisfies never as { kind?: unknown }).kind)}`);
      }

    /** Whether it still is in the document, and not only something that was taken out. */
    const isIn = (id: string): boolean => {
      const up = parentOf(id);
      return up === undefined ? !loose.has(id) : parents.get(id) !== null && isIn(up);
    };
    for (const [id, from] of moved)
      if (parentOf(id) !== from && isIn(from))
        if (drafts.get(from)?.children?.includes(id) !== false) refuse(`${id} would stand twice`);

    const stale = new Set<string>();
    for (const id of drafts.keys())
      for (let at: string | undefined = id; at !== undefined && !stale.has(at);) {
        stale.add(at);
        at = parentOf(at);
      }
    const built: WordNode[] = [];
    const placed = new Set<string>();
    const build = (id: string): WordNode => {
      const held = drafts.get(id);
      const node = held?.node ?? this.#nodes.get(id) ?? refuse(`${id} is gone`);
      if (!stale.has(id)) return node;
      for (const child of held?.children ?? [])
        if (parentOf(child) !== id || placed.has(child)) refuse(`${child} would stand twice`);
        else placed.add(child);
      const now = isText(node)
        ? node
        : { ...node, children: (held?.children ?? node.children.map((c) => c.id)).map(build) };
      built.push(now);
      return now;
    };
    for (const [name, part] of this.pkg.parts)
      if (parts.has(name) && !roots.has(name) && stale.has(part.root.id))
        parts.set(name, { ...part, root: build(part.root.id) as never });
    for (const [name, root] of roots)
      parts.set(name, {
        id: parts.get(name)?.id ?? name,
        name,
        contentType:
          (overrides ?? this.pkg.contentTypes.overrides).get(partNameKey(name)) ??
          parts.get(name)?.contentType ??
          "",
        root: build(root) as never,
      });
    const { contentTypes: had } = this.pkg;
    const contentTypes = overrides === null ? had : { ...had, overrides };

    const pkg = withLinks(this.pkg, { ...this.pkg, parts, relationships, contentTypes, partBytes });

    // ── every number once, and everything that is pointed to is there ──
    const partIn = (all: WordPackage["parts"], up: (id: string) => string | undefined) => {
      const names = new Map([...all].map(([name, { root }]) => [root.id, name]));
      return (id: string) => {
        let at = id;
        for (let next = up(at); next !== undefined; next = up(at)) at = next;
        return names.get(at) ?? "";
      };
    };
    const [partWas, partIs] = [partIn(this.pkg.parts, this.parentOf), partIn(parts, parentOf)];
    const more = new Map<string, string[]>();
    const less = new Map<string, string[]>();
    const named = new Map<string, number>();
    const nodeAt = (id: string) => drafts.get(id)?.node ?? this.#nodes.get(id);
    const count = (node: WordNode, is: boolean) => {
      const given = givenBy(node);
      const list = is ? more : less;
      if (given !== null) list.set(given, [...(list.get(given) ?? []), node.id]);
      const up = is ? parentOf : this.parentOf;
      const names = namedBy(
        node,
        () => (is ? partIs : partWas)(node.id),
        () => isOld(node.id, up, nodeAt),
      );
      for (const name of names) named.set(name, (named.get(name) ?? 0) + (is ? 1 : -1));
    };
    for (const node of built) {
      const was = this.#nodes.get(node.id);
      if (isText(node)) continue;
      if (was !== undefined && !isText(was)) {
        if (was.attributes === node.attributes && was.localName === node.localName) continue;
        count(was, false);
      }
      count(node, true);
    }
    // No editor opens a document with a prefix that stands for nothing.
    const at = new Map(built.map((node) => [node.id, node]));
    const bound = (from: string, prefix: string) => {
      for (let id: string | undefined = from; id !== undefined; id = parentOf(id)) {
        const node = at.get(id) ?? this.#nodes.get(id);
        if (node === undefined || isText(node)) continue;
        if (node.namespaceBindings.some((each) => each.prefix === prefix)) return true;
      }
      return false;
    };
    for (const node of built) {
      if (isText(node) || this.#nodes.get(node.id) !== undefined) continue;
      for (const { prefix } of [node, ...node.attributes])
        if (prefix && prefix !== "xml" && !bound(node.id, prefix)) refuse(`${prefix} is not known`);
    }
    const out: string[] = [];
    const leave = (id: string) => {
      const node = this.#nodes.get(id);
      if (node === undefined) return;
      out.push(id);
      if (isText(node)) return;
      count(node, false);
      // What was taken out of it and put elsewhere stays.
      for (const child of node.children) if (parentOf(child.id) === id) leave(child.id);
    };
    loose.forEach(leave);

    const linkOf = (all: WordPackage["relationships"], name: string) => {
      const [, owner, id] = /^link:(.*):([^:]*)$/u.exec(name) ?? [];
      return owner === undefined ? undefined : all.get(owner)?.find((each) => each.id === id);
    };
    const holders = (name: string) => [
      ...(this.#given.get(name) ?? []).filter((id) => !less.get(name)?.includes(id)),
      ...(more.get(name) ?? []),
    ];
    const linked = new Set<string>();
    if (relationships !== this.pkg.relationships)
      for (const owner of new Set([...relationships.keys(), ...this.pkg.relationships.keys()]))
        for (const { id } of [
          ...(relationships.get(owner) ?? []),
          ...(this.pkg.relationships.get(owner) ?? []),
        ])
          linked.add(`link:${owner}:${id}`);
    const twice = new Map<string, string>();
    const open = new Set<string>();
    for (const name of new Set([...named.keys(), ...more.keys(), ...less.keys(), ...linked])) {
      const isLink = name.startsWith("link:");
      const [had, has] = [
        isLink ? linkOf(this.pkg.relationships, name) : this.#given.get(name)?.[0],
        isLink ? linkOf(relationships, name) : holders(name)[0],
      ];
      const users = this.#named.get(name) ?? 0;
      const now = users + (named.get(name) ?? 0);
      if (name.startsWith("mark:")) {
        const what = name.slice(5);
        if (users > 0 && now <= 0 && holders(what).length > 0) open.add(what);
        continue;
      }
      // Files can come with a pointer to nothing, and the engine can use a style that is not there.
      const missed = had === undefined && (users > 0 || name.startsWith("style "));
      if (now > 0 && has === undefined && !missed)
        if (unfinished && MENDED.test(name)) open.add(name);
        else refuse(`${name} is gone`);
      if (more.has(name) && holders(name).length > 1)
        if (name.startsWith("paragraph "))
          twice.set(
            name.slice(10),
            freeId(more.get(name)!.at(-1)!, (id) => holders(`paragraph ${id}`).length > 0),
          );
        else refuse(`${name} is there twice`);
    }
    if (
      relationships !== this.pkg.relationships ||
      partBytes !== this.pkg.partBytes ||
      (out.length > 0 && parts.size < this.pkg.parts.size)
    )
      for (const [owner, all] of relationships)
        for (const { targetMode, rawTarget } of all) {
          const file = targetOf(owner, rawTarget);
          if (targetMode === "Internal" && !hasFile(pkg, file) && hasFile(this.pkg, file))
            refuse(`${file} is gone`);
        }

    const make = () => {
      for (const id of out) {
        this.#nodes.set(id, undefined);
        this.#parents.set(id, undefined);
      }
      this.pkg = pkg;
      for (const [id, parent] of parents) if (parent !== null) this.#parents.set(id, parent);
      for (const node of built) this.#nodes.set(node.id, node);
      for (const name of new Set([...more.keys(), ...less.keys()])) {
        const ids = holders(name);
        this.#given.set(name, ids.length === 0 ? undefined : ids);
      }
      for (const [name, by] of named) this.#named.set(name, (this.#named.get(name) ?? 0) + by);
    };
    return { twice, open, pkg, make };
  }
}
