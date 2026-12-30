import { children, encodeXml, type XmlElement } from "./xml.ts";

/** New attribute values by their name in the file. One without a value is taken out. */
export type Attributes = Readonly<Record<string, string | undefined>>;

const attribute = (name: string) =>
  new RegExp(String.raw`\s${name.replace(":", "\\:")}\s*=\s*(?:"[^"]*"|'[^']*')`);

/** A start tag with other attributes, and the rest of it as it is written. */
export function retagged(tag: string, attributes: Attributes): string {
  let next = tag;
  for (const [name, value] of Object.entries(attributes)) {
    const text =
      value === undefined ? "" : ` ${name}="${encodeXml(value).replaceAll('"', "&quot;")}"`;
    const known = attribute(name);
    if (known.test(next)) next = next.replace(known, () => text);
    else next = next.replace(/^<[^\s/>]+/, (start) => start + text);
  }
  return next;
}

/** The element with other attributes or another content, given as XML. */
export function remade(
  source: string,
  element: XmlElement,
  attributes: Attributes,
  content = source.slice(element.contentStart, element.contentEnd),
): string {
  const tag = retagged(source.slice(element.start, element.contentStart), attributes);
  const name = /^<([^\s/>]+)/.exec(tag)?.[1] ?? "";
  if (content === "") return tag.endsWith("/>") ? tag : `${tag.slice(0, -1)}/>`;
  return `${tag.replace(/\s*\/>$/, ">")}${content}</${name}>`;
}

/** What to put in place of an element: nothing to go on with what is in it, or an empty text to take it out. */
export type Visit = (element: XmlElement) => string | undefined;

/** These are not in a file without anything in them. */
const holders = new Set(
  "mergeCells conditionalFormattings dataValidations hyperlinks protectedRanges ignoredErrors cellWatches rowBreaks colBreaks sparklines sparklineGroup sparklineGroups ext extLst definedNames cols".split(
    " ",
  ),
);

/** The element with everything in it that `visit` has another text for. */
export function rewritten(source: string, element: XmlElement, visit: Visit): string {
  const own = visit(element);
  if (own !== undefined) return own;
  let content = "";
  let at = element.contentStart;
  let [before, left, manual] = [0, 0, 0];
  for (const one of children(source, element.contentStart, element.contentEnd)) {
    const text = rewritten(source, one, visit);
    before++;
    // One element can become several.
    left += text === "" ? 0 : [...children(text)].length;
    if (one.name === "brk" && text !== "" && one.attributes.get("man") === "1") manual++;
    content += source.slice(at, one.start) + text;
    at = one.end;
  }
  if (before === 0) return source.slice(element.start, element.end);
  if (left === 0 && holders.has(element.name)) return "";
  content += source.slice(at, element.contentEnd);
  const counted: Record<string, string> = {};
  if (left !== before && element.attributes.has("count")) counted["count"] = String(left);
  if (left !== before && element.attributes.has("manualBreakCount"))
    counted["manualBreakCount"] = String(manual);
  return remade(source, element, counted, content);
}
