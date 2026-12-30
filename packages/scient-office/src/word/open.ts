import {
  materializeGlossaryPlaceholders,
  normalizeParagraphIdentity,
  readOoxmlPackage,
  refreshBoundContent,
} from "@docx-editor.dev/core/store";

import { attributeOf } from "./props.ts";
import { isParagraph, isText, type WordNode, type WordPackage } from "./tree.ts";

/** 53 bits of a string, twice over: enough to name a format by its content. */
export function digest(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36) + text.length.toString(36);
}

/** A paragraph id that anyone would make for the same name, and nobody has yet. */
export function freeId(name: string, taken: (id: string) => boolean): string {
  for (let salt = 0; ; salt += 1) {
    const value = Number.parseInt(digest(`${name}/${salt}`).slice(0, 9), 36) % 0x7fff_fffe;
    const made = (value + 1).toString(16).toUpperCase().padStart(8, "0");
    if (!taken(made)) return made;
  }
}

/** Some files use one paragraph id twice. An edit must be able to say which paragraph it means. */
function apart(pkg: WordPackage): WordPackage {
  const taken = new Set<string>();
  const learn = (node: WordNode) => {
    if (isText(node)) return;
    const id = isParagraph(node) ? attributeOf(node, "paraId") : undefined;
    if (id !== undefined) taken.add(id);
    node.children.forEach(learn);
  };
  for (const { root } of pkg.parts.values()) learn(root as unknown as WordNode);
  const seen = new Set<string>();
  const name = (node: WordNode): WordNode => {
    if (isText(node)) return node;
    const id = isParagraph(node) ? attributeOf(node, "paraId") : undefined;
    let { attributes } = node;
    if (id !== undefined && seen.has(id)) {
      const value = freeId(node.id, (made) => taken.has(made));
      taken.add(value);
      attributes = attributes.map((a) => (a.localName === "paraId" ? { ...a, value } : a));
    } else if (id !== undefined) seen.add(id);
    const children = node.children.map(name);
    const same = attributes === node.attributes && children.every((c, i) => c === node.children[i]);
    return same ? node : { ...node, attributes, children };
  };
  const parts = new Map(pkg.parts);
  // A comment's paragraphs are named by the record of its thread, so theirs stay as they are.
  const order = [...pkg.parts].sort(
    ([a], [b]) => Number(b.endsWith("/comments.xml")) - Number(a.endsWith("/comments.xml")),
  );
  for (const [part, { root }] of order) {
    const now = name(root as unknown as WordNode);
    if (now !== (root as unknown)) parts.set(part, { ...pkg.parts.get(part)!, root: now as never });
  }
  if ([...parts].every(([part, value]) => value === pkg.parts.get(part))) return pkg;
  return { ...pkg, parts };
}

/** Reads a Word file as the engine's own editor does, so every copy starts from one tree. */
export function openWord(bytes: Uint8Array): WordPackage {
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(`This is not a readable Word file (${read.reason}).`);
  const pkg = refreshBoundContent(read.package);
  const main = pkg.parts.get(pkg.mainDocumentPart);
  if (main === undefined) throw new Error("This Word file has no document in it.");
  const parts = new Map(pkg.parts);
  parts.set(main.name, materializeGlossaryPlaceholders(pkg, normalizeParagraphIdentity(main)));
  for (const [name, part] of pkg.parts) {
    const { root } = part;
    // The engine names the paragraphs of these when someone first writes there, and tells nobody.
    if (/^(?:hdr|ftr|footnotes|endnotes)$/u.test(root.localName))
      parts.set(name, normalizeParagraphIdentity(part));
    // The engine creates unprefixed Relationship children. A producer can use a prefix
    // throughout instead, leaving the first new link (for example, to comments) unbound.
    if (
      name.endsWith(".rels") &&
      root.localName === "Relationships" &&
      root.prefix &&
      !root.namespaceBindings.some((binding) => binding.prefix === "") &&
      root.children.every(
        (child) =>
          child.kind === "textValue" ||
          (child.namespaceUri === root.namespaceUri &&
            child.localName === "Relationship" &&
            child.children.length === 0),
      )
    ) {
      const namespaceBindings = [
        ...root.namespaceBindings,
        { prefix: "", namespaceUri: root.namespaceUri },
      ];
      parts.set(name, { ...part, root: { ...root, namespaceBindings } });
    }
  }
  const same = [...parts].every(([name, part]) => part === pkg.parts.get(name));
  return apart(same ? pkg : { ...pkg, parts });
}
