import { readOoxmlPart, partNameKey, serializeOoxmlPart } from "@docx-editor.dev/core/store";

import {
  isText,
  toEngine,
  type WordAttribute,
  type WordElement,
  type WordNode,
  type WordPackage,
} from "./tree.ts";

/** A tracked change, whose number says nothing: two parts can use one, and saving tells them apart. */
const TRACKED = /^(?:ins|del|moveFrom|moveTo|cellIns|cellDel|cellMerge|\w+Change)$/u;

const attributesOf = (node: WordElement, twin: boolean) =>
  node.attributes
    .filter((a) => a.localName !== "id" || !TRACKED.test(node.localName))
    // Whether spaces are marked as kept follows from the text itself, and which prefixes may be
    // ignored from the ones the part declares.
    .filter((a) => a.kind !== "xmlSpace" && a.localName !== "Ignorable")
    // A text box is there twice, for old programs too. The engine reads the second with other
    // paragraph ids and writes it with those of the first.
    .filter((a) => !twin || (a.localName !== "paraId" && a.localName !== "textId"))
    .map((a: WordAttribute) => `${a.namespaceUri}|${a.localName}=${a.value}`)
    .sort();
/** Text in pieces is the same text in one. */
function childrenOf(node: WordElement): WordNode[] {
  const children: WordNode[] = [];
  for (const child of node.children) {
    const last = children.at(-1);
    if (isText(child) && last !== undefined && isText(last))
      children[children.length - 1] = { ...last, value: last.value + child.value };
    else if (!isText(child) || child.value !== "") children.push(child);
  }
  // The settings of a table row have no order of their own, and saving puts them in one.
  if (node.localName === "trPr") {
    const nameOf = (each: WordNode) => (isText(each) ? "" : each.localName);
    children.sort((a, b) => (nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0));
  }
  return children;
}

function between(a: WordNode, b: WordNode, path: string): string | null {
  if (isText(a) || isText(b)) {
    const [x, y] = [a, b].map((node) =>
      isText(node) ? JSON.stringify(node.value) : node.localName,
    );
    return x === y ? null : `${path}: ${x} became ${y}`;
  }
  const here = `${path}/${a.localName}`;
  // Some programs write the words of a moved paragraph as deleted text, and Word as ordinary.
  const moved =
    path.includes("/moveFrom[") &&
    [a, b].every(({ localName }) => localName === "t" || localName === "delText");
  if ((a.localName !== b.localName && !moved) || a.namespaceUri !== b.namespaceUri)
    return `${here} became ${b.localName}`;
  if (a.attributes !== b.attributes) {
    const twin = path.includes("/Fallback[");
    const [x, y] = [attributesOf(a, twin), attributesOf(b, twin)];
    const other = x.find((each) => !y.includes(each)) ?? y.find((each) => !x.includes(each));
    if (other !== undefined) return `${here}: ${other}`;
  }
  const [x, y] = [childrenOf(a), childrenOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if (x[i] === undefined || y[i] === undefined)
      return `${here}[${i}]: ${x[i] === undefined ? "added" : "lost"}`;
    const found = between(x[i]!, y[i]!, `${here}[${i}]`);
    if (found !== null) return found;
  }
  return null;
}

/** Where two Word packages differ in anything a file can hold, one place per part. */
export function differences(a: WordPackage, b: WordPackage): string[] {
  const found: string[] = [];
  // A list with nothing in it, such as a comments part without comments, is not written.
  const empty = new Set<string>();
  for (const name of new Set([...a.parts.keys(), ...b.parts.keys()])) {
    if (name.endsWith(".rels")) continue;
    const [x, y] = [a.parts.get(name), b.parts.get(name)];
    const nothing = (x?.root as unknown as WordElement | undefined)?.children.length === 0;
    if (y === undefined && nothing) empty.add(name);
    else if (x === undefined || y === undefined) found.push(`${name}: ${x ? "lost" : "added"}`);
    else {
      const other = between(x.root as unknown as WordNode, y.root as unknown as WordNode, name);
      if (other !== null) found.push(other);
    }
  }
  const links = (pkg: WordPackage) =>
    [...pkg.relationships].flatMap(([owner, all]) =>
      all.map(({ id, type, rawTarget, targetMode }) =>
        [owner, id, type, targetMode, rawTarget].join(" "),
      ),
    );
  const [had, has] = [links(a), new Set(links(b))];
  const isEmpty = (link: string) =>
    [...empty].some((name) => name.endsWith(`/${link.split(" ").at(-1)}`));
  for (const link of had) if (!has.has(link) && !isEmpty(link)) found.push(`link lost: ${link}`);
  const typeOf = ({ contentTypes, parts }: WordPackage, name: string) =>
    contentTypes.overrides.get(partNameKey(name)) ?? parts.get(name)?.contentType;
  for (const name of a.parts.keys()) {
    if (name.endsWith(".rels") || !b.parts.has(name)) continue;
    const [had, has] = [typeOf(a, name), typeOf(b, name)];
    if (had !== has) found.push(`${name}: type ${had} became ${has}`);
  }
  const names = new Set([...a.parts.keys(), ...a.partBytes.keys()].map(partNameKey));
  for (const name of b.contentTypes.overrides.keys())
    if (!names.has(name) && !names.has(name.slice(1)) && !a.contentTypes.overrides.has(name))
      found.push(`${name}: a type without a file`);
  // What is in the parts, links and types is compared above; anything else is a file of its own.
  for (const [name, bytes] of a.partBytes) {
    const other = b.partBytes.get(name);
    if (other === undefined) {
      if (!empty.has(name) && !b.parts.has(name)) found.push(`${name}: file lost`);
    } else if (!/\.(?:rels|xml)$/u.test(name) && !sameBytes(bytes, other))
      found.push(`${name}: another file`);
  }
  return found;
}
const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a === b || (a.length === b.length && a.every((byte, i) => byte === b[i]));

/**
 * Whether a file can hold these paragraphs, tables or other blocks, found by writing a small one
 * with nothing else in it. It knows less than writing the whole document, so a fault here is only
 * a reason to do that.
 */
export function isWritable(pkg: WordPackage, blocks: ReadonlyArray<WordNode>): boolean {
  if (blocks.length === 0) return true;
  const main = pkg.parts.get(pkg.mainDocumentPart)!;
  const root = main.root as unknown as WordElement;
  const body = root.children.find((node) => !isText(node) && node.localName === "body");
  if (body === undefined || isText(body)) return false;
  const small = { ...root, children: [{ ...body, children: blocks }] };
  try {
    const { name, contentType } = main;
    const xml = serializeOoxmlPart({ ...main, root: toEngine(small) as never });
    const read = readOoxmlPart(xml, { name, contentType });
    return read.ok && between(small, read.part.root as unknown as WordNode, "") === null;
  } catch {
    return false;
  }
}
