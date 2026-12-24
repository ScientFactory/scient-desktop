// The little XML reading a workbook check needs. It runs in a web worker, where there is no DOMParser, and keeps
// each element's place in the source so that parts can be compared exactly as they are written.

export interface XmlElement {
  /** Name without its namespace prefix. */
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  /** Where the element starts and ends in the source, and its content between the tags. */
  readonly start: number;
  readonly end: number;
  readonly contentStart: number;
  readonly contentEnd: number;
}

/** The direct children of the element whose content lies between these places. */
export function* children(
  source: string,
  from = 0,
  to = source.length,
): Generator<XmlElement, void, undefined> {
  let at = from;
  while (true) {
    at = source.indexOf("<", at);
    if (at < 0 || at >= to) return;
    const skipped = skipMarkup(source, at);
    if (skipped !== undefined) {
      at = skipped;
      continue;
    }
    if (source[at + 1] === "/") return;
    const tag = tagEnd(source, at);
    const empty = source[tag - 1] === "/";
    const raw = /^[^\s/>]+/.exec(source.slice(at + 1, Math.min(tag, at + 200)))?.[0] ?? "";
    const contentStart = tag + 1;
    const contentEnd = empty ? contentStart : closing(source, contentStart, raw);
    const end = empty ? contentStart : source.indexOf(">", contentEnd) + 1;
    yield {
      name: raw.slice(raw.indexOf(":") + 1),
      attributes: parseAttributes(source.slice(at + 1 + raw.length, empty ? tag - 1 : tag)),
      start: at,
      end,
      contentStart,
      contentEnd,
    };
    at = end;
  }
}

/** The document's outermost element. */
export function rootElement(source: string): XmlElement {
  for (const element of children(source)) return element;
  throw new Error("The part holds no XML element");
}

export function child(source: string, parent: XmlElement, name: string): XmlElement | undefined {
  for (const element of children(source, parent.contentStart, parent.contentEnd))
    if (element.name === name) return element;
  return undefined;
}

/** All the text inside an element, without its tags. */
export function textOf(source: string, element: XmlElement): string {
  return decodeXml(
    source
      .slice(element.contentStart, element.contentEnd)
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, data: string) => encodeXml(data))
      .replace(/<!--[\s\S]*?-->|<[^>]*>/g, ""),
  );
}

/**
 * An element's meaning in one agreed spelling: attributes in order, and no spaces, quotes or closing tags that only
 * differ in how the file was written. Elements named in `but` are left out.
 */
export function canonical(
  source: string,
  element: XmlElement,
  but: ReadonlySet<string> = new Set(),
): string {
  const attributes = [...element.attributes]
    // Not counting from 1904 is what a workbook that says nothing does too.
    .filter(([name, value]) => name !== "date1904" || value === "1" || value === "true")
    .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
    .toSorted()
    .join(" ");
  const inside: string[] = [];
  let empty = true;
  for (const one of children(source, element.contentStart, element.contentEnd)) {
    empty = false;
    if (!but.has(one.name)) inside.push(canonical(source, one, but));
  }
  const content = empty ? JSON.stringify(textOf(source, element)) : inside.join("");
  return `<${element.name} ${attributes}>${content}</>`;
}

export function decodeXml(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number(entity.slice(1)));
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[entity] ?? whole;
  });
}

export function encodeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** The place after a comment, declaration or CDATA section that starts here. */
function skipMarkup(source: string, at: number): number | undefined {
  const next = source[at + 1];
  if (next !== "!" && next !== "?") return undefined;
  const close = source.startsWith("<!--", at)
    ? "-->"
    : source.startsWith("<![CDATA[", at)
      ? "]]>"
      : next === "?"
        ? "?>"
        : ">";
  const end = source.indexOf(close, at);
  if (end < 0) throw new Error("The part's XML is cut off");
  return end + close.length;
}

/** The `>` that ends the tag starting here; one inside a quoted attribute does not. */
function tagEnd(source: string, at: number): number {
  let end = source.indexOf(">", at);
  while (end >= 0) {
    let quote: string | undefined;
    for (let index = at; index < end; index++) {
      const char = source[index];
      if (quote === undefined ? char === '"' || char === "'" : char === quote)
        quote = quote === undefined ? char : undefined;
    }
    if (quote === undefined) return end;
    end = source.indexOf(">", end + 1);
  }
  throw new Error("The part's XML is cut off");
}

/** Where the closing tag of this element starts, passing over elements of the same name inside it. */
function closing(source: string, from: number, name: string): number {
  let at = from;
  let depth = 1;
  while (true) {
    at = source.indexOf("<", at);
    if (at < 0) throw new Error(`The part's XML never closes ${name}`);
    const skipped = skipMarkup(source, at);
    if (skipped !== undefined) {
      at = skipped;
      continue;
    }
    const close = source[at + 1] === "/";
    const begin = at + (close ? 2 : 1);
    if (source.startsWith(name, begin) && /[\s/>]/.test(source[begin + name.length] ?? "")) {
      if (close) {
        if (--depth === 0) return at;
      } else if (source[tagEnd(source, at) - 1] !== "/") depth++;
    }
    at = begin;
  }
}

function parseAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [, name = "", double, single] of source.matchAll(
    /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
  ))
    attributes.set(name, decodeXml(double ?? single ?? ""));
  return attributes;
}
