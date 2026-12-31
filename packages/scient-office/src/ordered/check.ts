import { attributeOf } from "../word/props.ts";
import { isText, type WordElement, type WordNode, type WordPackage } from "../word/tree.ts";
import { givenBy, hasFile, namedBy, targetOf } from "./numbers.ts";

/** What one file of the document says that has to fit with the rest of it. */
interface Facts {
  /** Names and numbers that are given, and how often. */
  readonly given: ReadonlyMap<string, number>;
  /** What is pointed to, and how often. */
  readonly named: ReadonlyMap<string, number>;
  /** Names of bookmarks that fields and links lead to. */
  readonly leads: ReadonlyMap<string, number>;
  /** What is wrong whatever the other files say. */
  readonly faults: ReadonlyMap<string, number>;
}
const add = (to: Map<string, number>, key: string, by = 1) => to.set(key, (to.get(key) ?? 0) + by);

/** Text that is read by itself, so that nothing can start in it and end elsewhere. */
const STORY = /^(?:body|hdr|ftr|footnote|endnote|comment|txbxContent)$/u;
const LINE = /^(?:separator|continuation)/u;
/** Two halves that belong together, by their number. */
const HALF = /^(comment|bookmark|perm|moveFrom|moveTo|customXml\w+)(?:Range)?(Start|End)$/u;
/** What has to have something in it, and what. */
const FULL: Record<string, RegExp> = {
  tc: /^(?:p|tbl|sdt)$/u,
  hdr: /^(?:p|tbl|sdt)$/u,
  ftr: /^(?:p|tbl|sdt)$/u,
  txbxContent: /^(?:p|tbl|sdt)$/u,
  footnote: /^(?:p|tbl|sdt)$/u,
  endnote: /^(?:p|tbl|sdt)$/u,
  comment: /^(?:p|tbl|sdt)$/u,
  body: /^(?:p|tbl|sdt)$/u,
  sdtContent: /./u,
  tbl: /^(?:tr|sdt|customXml)$/u,
  tr: /^(?:tc|sdt|customXml)$/u,
};
/** A field that leads to a bookmark, and which. */
const LEADS = /^\s*(?:REF|PAGEREF|NOTEREF)\s+"?([^\s"\\]+)|^\s*HYPERLINK\s[^]*?\\l\s+"([^"]+)"/iu;
/** Bookmarks have one name, however it is written. */
const nameKey = (name: string) => name.toLowerCase();
const textOf = (node: WordNode): string =>
  isText(node) ? node.value : node.children.map(textOf).join("");

const nameOf = (node: WordNode | undefined) =>
  node === undefined || isText(node) ? "" : node.localName;

/** What can start in one block of a story and end in a later one. */
type Mark =
  | { readonly half: string; readonly isStart: boolean }
  | { readonly field: string }
  | { readonly code: string };
/** One block by itself. It is read once, so that a letter costs one paragraph and not all. */
interface Block {
  readonly given: string[];
  readonly named: string[];
  readonly leads: string[];
  readonly faults: string[];
  readonly marks: Mark[];
}
const blocks = new WeakMap<WordElement, Block>();
function blockOf(root: WordElement, part: string): Block {
  const had = blocks.get(root);
  if (had !== undefined) return had;
  const block: Block = { given: [], named: [], leads: [], faults: [], marks: [] };
  const { given, leads, faults, marks } = block;
  const lead = (instruction: string) => leads.push(...leadIn(instruction));
  const go = (node: WordElement) => {
    const { localName: name } = node;
    if (STORY.test(name)) {
      const inside = storyOf(node, part);
      for (const key of ["given", "named", "leads", "faults"] as const)
        for (const [each, count] of inside[key])
          for (let i = 0; i < count; i += 1) block[key].push(each);
      return;
    }
    // The same once more, for old programs.
    if (name === "Fallback") return;
    own(node, part, block);
    const half = HALF.exec(name);
    if (half !== null) {
      marks.push({ half: `${half[1]} ${attributeOf(node, "id")}`, isStart: half[2] === "Start" });
      const label = attributeOf(node, "name");
      if (half[2] === "Start" && label !== undefined)
        if (half[1] === "bookmark") given.push(`bookmark ${nameKey(label)}`);
        else if (/^move/u.test(half[1]!)) given.push(`${half[1]} ${label}`);
    } else if (name === "fldChar") marks.push({ field: attributeOf(node, "fldCharType") ?? "" });
    else if (/^(?:delI|i)nstrText$/u.test(name)) marks.push({ code: textOf(node) });
    else if (name === "fldSimple") lead(attributeOf(node, "instr") ?? "");
    else if (name === "hyperlink") {
      const anchor = attributeOf(node, "anchor");
      if (anchor !== undefined) leads.push(nameKey(anchor));
    }
    if (name === "sectPr") {
      const kinds = node.children.flatMap((child) =>
        isText(child) || !/^(?:header|footer)Reference$/u.test(child.localName)
          ? []
          : [`${child.localName} ${attributeOf(child, "type")}`],
      );
      if (new Set(kinds).size < kinds.length) faults.push("a header twice in one section");
    }
    for (const child of node.children) if (!isText(child)) go(child);
  };
  go(root);
  blocks.set(root, block);
  return block;
}
const leadIn = (instruction: string) => {
  const found = LEADS.exec(instruction);
  return found === null ? [] : [nameKey(found[1] ?? found[2]!)];
};
/** What a node says by itself, whatever is in it. */
function own(node: WordElement, part: string, { given, named, faults }: Block) {
  const { localName: name } = node;
  const id = givenBy(node);
  // The lines between text and notes are kept among the notes.
  const isLine = /^(?:foot|end)note$/u.test(name) && LINE.test(attributeOf(node, "type") ?? "");
  if (id !== null) given.push(isLine ? `line ${id}` : id);
  for (const each of namedBy(
    node,
    () => part,
    () => false,
  ))
    named.push(each);
  const needs = FULL[name];
  if (needs === undefined) return;
  const inside = node.children.filter((child) => !/Pr$/u.test(nameOf(child)));
  if (!(name.endsWith("note") && inside.length === 0))
    if (!inside.some((child) => needs.test(nameOf(child)))) faults.push(`an empty ${name}`);
  if (name === "tc" && inside.length > 0 && !/^(?:p|sdt)$/u.test(nameOf(inside.at(-1))))
    faults.push("a cell without an end");
  if (name === "body" && node.children.filter((child) => nameOf(child) === "sectPr").length > 1)
    faults.push("two last sections");
}

const known = new WeakMap<WordElement, Facts>();
/** Text that is read by itself: its blocks, one after the other. */
function storyOf(holder: WordElement, part: string): Facts {
  const had = known.get(holder);
  if (had !== undefined) return had;
  const facts = {
    given: new Map<string, number>(),
    named: new Map<string, number>(),
    leads: new Map<string, number>(),
    faults: new Map<string, number>(),
  };
  const { faults, leads } = facts;
  const halves = new Map<string, number>();
  /** Fields that are open, and what they do. */
  const fields: Array<{ text: string; isRead: boolean }> = [];
  const read = (block: Block) => {
    for (const key of ["given", "named", "leads", "faults"] as const)
      for (const each of block[key]) add(facts[key], each);
    for (const mark of block.marks)
      if ("half" in mark) {
        const open = halves.get(mark.half) ?? 0;
        if (mark.isStart && open !== 0) add(faults, `${mark.half} starts twice`);
        if (mark.isStart) halves.set(mark.half, open + 1);
        else if (open === 0) add(faults, `${mark.half} ends without a start`);
        else halves.set(mark.half, open - 1);
      } else if ("code" in mark) {
        const field = fields.at(-1);
        if (field === undefined || field.isRead) add(faults, "the code of a field alone");
        else field.text += mark.code;
      } else if (mark.field === "begin") fields.push({ text: "", isRead: false });
      else if (fields.length === 0) add(faults, "half a field");
      else if (mark.field === "separate") fields.at(-1)!.isRead = true;
      else if (mark.field === "end")
        for (const each of leadIn(fields.pop()!.text)) add(leads, each);
  };
  const self: Block = { given: [], named: [], leads: [], faults: [], marks: [] };
  own(holder, part, self);
  read(self);
  for (const child of holder.children) if (!isText(child)) read(blockOf(child, part));
  for (const [key, open] of halves) if (open > 0) add(faults, `${key} has no end`, open);
  if (fields.length > 0) add(faults, "half a field", fields.length);
  known.set(holder, facts);
  return facts;
}

const checked = new WeakMap<WordPackage, Map<string, number>>();
/** What is wrong with a document: things that belong together and do not, and how often. */
export function faultsIn(pkg: WordPackage): ReadonlyMap<string, number> {
  const had = checked.get(pkg);
  if (had !== undefined) return had;
  const [faults, given, named] = [new Map(), new Map(), new Map()] as Map<string, number>[] as [
    Map<string, number>,
    Map<string, number>,
    Map<string, number>,
  ];
  for (const [name, { root }] of pkg.parts) {
    if (name.endsWith(".rels")) continue;
    const facts = storyOf(root as unknown as WordElement, name);
    for (const [key, by] of facts.given) add(given, key, by);
    for (const [key, by] of facts.named) add(named, key, by);
    for (const [key, by] of facts.faults) add(faults, key, by);
    for (const [key, by] of facts.leads) add(named, `bookmark ${key}`, by);
  }
  for (const [key, count] of given) {
    if (count > 1) add(faults, `${key} is there twice`, count - 1);
    if (/^(?:comment|footnote|endnote) /u.test(key)) {
      const marks = named.get(`mark:${key}`) ?? 0;
      if (marks !== 1) add(faults, `${key} has ${marks} marks`);
    }
    const [, half, label] = /^move(From|To) ([^]*)$/u.exec(key) ?? [];
    if (half !== undefined && !given.has(`move${half === "From" ? "To" : "From"} ${label}`))
      add(faults, `half of the move ${label}`);
  }
  const links = new Set<string>();
  for (const [owner, all] of pkg.relationships)
    for (const { id, targetMode, rawTarget } of all) {
      if (links.has(`link:${owner}:${id}`)) add(faults, `link ${id} is there twice`);
      links.add(`link:${owner}:${id}`);
      if (targetMode === "Internal" && !hasFile(pkg, targetOf(owner, rawTarget)))
        add(faults, `link ${id} of ${owner} leads to no file`);
    }
  for (const [key, count] of named) {
    // The engine can use a style that a file does not have. Word then shows plain text.
    if (/^(?:mark:|style )/u.test(key)) continue;
    if (key.startsWith("link:") ? !links.has(key) : !given.has(key))
      add(faults, `${key} is not there`, count);
  }
  const files = new Set([...pkg.parts.keys(), ...pkg.partBytes.keys()].map(fileKey));
  for (const name of pkg.contentTypes.overrides.keys())
    if (!files.has(fileKey(name))) add(faults, `the type of ${name}, which is not there`);
  checked.set(pkg, faults);
  return faults;
}
const fileKey = (name: string) => (name.startsWith("/") ? name : `/${name}`).toLowerCase();

/**
 * What an edit would break that was whole, or null. What was wrong before may stay so. A field can
 * lose the bookmark it leads to, as in Word, but a new one has to lead somewhere. `opening`: this
 * takes a step back, so what the file came with may come back too, and a field without its bookmark.
 */
export function breaks(
  before: WordPackage,
  after: WordPackage,
  opening?: WordPackage,
): string | null {
  if (before === after) return null;
  const [had, has] = [new Map(faultsIn(before)), faultsIn(after)];
  if (opening !== undefined)
    for (const [fault, count] of faultsIn(opening))
      had.set(fault, Math.max(count, had.get(fault) ?? 0));
  let bookmarks: Set<string> | null = null;
  for (const [fault, count] of has) {
    if (count <= (had.get(fault) ?? 0)) continue;
    const bookmark = /^(bookmark [^]*) is not there$/u.exec(fault)?.[1];
    if (bookmark !== undefined) {
      if (opening !== undefined) continue;
      bookmarks ??= bookmarksIn(before);
      if (bookmarks.has(bookmark) && count <= leadsTo(before, bookmark)) continue;
    }
    return fault;
  }
  return null;
}
const partsOf = (pkg: WordPackage) =>
  [...pkg.parts].flatMap(([name, { root }]) =>
    name.endsWith(".rels") ? [] : [storyOf(root as unknown as WordElement, name)],
  );
const bookmarksIn = (pkg: WordPackage) =>
  new Set(partsOf(pkg).flatMap(({ given }) => [...given.keys()]));
const leadsTo = (pkg: WordPackage, bookmark: string) =>
  partsOf(pkg).reduce((sum, { leads }) => sum + (leads.get(bookmark.slice(9)) ?? 0), 0);
