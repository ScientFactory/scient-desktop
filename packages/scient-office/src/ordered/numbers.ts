import { isText, type WordAttribute, type WordNode, type WordPackage } from "../word/tree.ts";
import type { Effect } from "./change.ts";

/** Names and numbers in a file by which one thing points to another: `comment 5`, `style Normal`. */
type Given = readonly [kind: string, attribute: string];

const GIVES: Record<string, Given> = {
  comment: ["comment", "id"],
  footnote: ["footnote", "id"],
  endnote: ["endnote", "id"],
  num: ["num", "numId"],
  abstractNum: ["abstractNum", "abstractNumId"],
  style: ["style", "styleId"],
  p: ["paragraph", "paraId"],
  commentId: ["durable", "durableId"],
};
const NAMES: Record<string, ReadonlyArray<Given>> = {
  commentRangeStart: [["comment", "id"]],
  commentRangeEnd: [["comment", "id"]],
  commentReference: [["comment", "id"]],
  footnoteReference: [["footnote", "id"]],
  endnoteReference: [["endnote", "id"]],
  numId: [["num", "val"]],
  abstractNumId: [["abstractNum", "val"]],
  ...Object.fromEntries(
    ["pStyle", "rStyle", "tblStyle", "basedOn", "next", "link", "numStyleLink", "styleLink"].map(
      (name) => [name, [["style", "val"]]],
    ),
  ),
  commentEx: [
    ["paragraph", "paraId"],
    ["paragraph", "paraIdParent"],
  ],
  commentId: [["paragraph", "paraId"]],
  commentExtensible: [["durable", "durableId"]],
};
/** Where a reader finds a comment or note. Without one nobody can. */
const MARK = /^(?:comment|footnote|endnote)Reference$/u;
export const markOf = (name: string) => `mark:${name}`;
export const LINKS = /\/relationships$/u;
const valueOf = (attributes: ReadonlyArray<WordAttribute>, name: string) =>
  attributes.find(({ localName }) => localName === name)?.value;

/** The number or name this node is known by. */
export function givenBy(node: WordNode): string | null {
  if (isText(node)) return null;
  const given = GIVES[node.localName];
  // The settings only list the notes that are lines between text and notes.
  if (given === undefined || (/note$/u.test(given[0]) && node.children.length === 0)) return null;
  const value = valueOf(node.attributes, given[1]);
  return value === undefined ? null : `${given[0]} ${value}`;
}
/**
 * What this node points to. `part`: whose links it means. `isOld`: it stands in what is only
 * there for old programs, and says the same once more.
 */
export function namedBy(node: WordNode, part: () => string, isOld: () => boolean): string[] {
  if (isText(node)) return [];
  const found: string[] = [];
  for (const [kind, attribute] of NAMES[node.localName] ?? []) {
    const value = valueOf(node.attributes, attribute);
    // List 0 means: in no list.
    if (value !== undefined && !(kind === "num" && value === "0")) found.push(`${kind} ${value}`);
  }
  if (found[0] !== undefined && MARK.test(node.localName) && !isOld()) found.push(markOf(found[0]));
  for (const { namespaceUri, value } of node.attributes)
    if (LINKS.test(namespaceUri) && value !== "") found.push(`link:${part()}:${value}`);
  return found;
}

/** The file a link means, by the name it has here. */
export function targetOf(owner: string, target: string): string {
  if (target.startsWith("/")) return target;
  const path = owner.split("/").slice(0, -1);
  for (const step of target.split("/"))
    if (step === "..") path.pop();
    else if (step !== ".") path.push(step);
  return path.join("/");
}
export const hasFile = ({ parts, partBytes }: WordPackage, name: string) =>
  parts.has(name) || partBytes.has(name) || partBytes.has(name.slice(1));

/** Its number is what holds the pieces of one suggestion together. */
const SUGGESTS = /^(?:ins|del|moveFrom|moveTo|cellIns|cellDel|cellMerge|\w+Change)$/u;
const isNumber = ({ localName, namespaceUri }: { localName: string; namespaceUri: string }) =>
  localName === "id" && namespaceUri !== "";
/** The engine counts this far from one number of a window to its next. */
const NEXT = 65536;

/**
 * The numbers one window gave its suggestions. The engine gives that of a suggestion that is gone
 * once more. The old one can still come back, and then who decides about one decides about both.
 */
export class Suggested {
  readonly #given = new Set<string>();
  /** What the last edit has in place of numbers given before. */
  readonly #instead = new Map<string, string>();

  /** The same effects, with a new number for every new suggestion. */
  own(effects: ReadonlyArray<Effect>, { parts }: WordPackage, nameOf: (id: string) => string) {
    const made = new Map<string, string>();
    for (const each of effects)
      if (each.kind === "putNode" && "qname" in each.descriptor)
        made.set(each.descriptor.logicalId, each.descriptor.qname.localName);
    let there: Set<string> | null = null;
    const own = effects.map((each) => {
      if (each.kind !== "setAttribute" || !each.value || !isNumber(each.qname)) return each;
      const { value, logicalId } = each;
      if (!SUGGESTS.test(made.get(logicalId) ?? nameOf(logicalId))) return each;
      let is = this.#instead.get(value) ?? value;
      if (is === value && this.#given.has(value)) {
        // A piece of a suggestion that is there keeps its number.
        there ??= numbersIn(parts);
        for (; this.#given.has(is) && !there.has(value);) is = `${Number(is) + NEXT}`;
        if (is !== value) this.#instead.set(value, is);
      }
      this.#given.add(is);
      return is === value ? each : { ...each, value: is };
    });
    return own.some((each, i) => each !== effects[i]) ? own : effects;
  }
  /** The editor knows the new numbers now. */
  settle = () => this.#instead.clear();
}
function numbersIn(parts: WordPackage["parts"]): Set<string> {
  const found = new Set<string>();
  const look = (node: WordNode) => {
    if (isText(node)) return;
    if (SUGGESTS.test(node.localName))
      for (const each of node.attributes) if (isNumber(each)) found.add(each.value);
    node.children.forEach(look);
  };
  for (const { root } of parts.values()) look(root as unknown as WordNode);
  return found;
}
