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

/** Its attributes, and where it ends, are only looked for once someone asks: a sheet can hold a million cells. */
class FoundElement implements XmlElement {
  readonly start: number;
  readonly contentStart: number;
  private readonly source: string;
  private readonly raw: string;
  private closes: number | undefined;
  private read: ReadonlyMap<string, string> | undefined;

  constructor(source: string, start: number) {
    this.source = source;
    this.raw = source.slice(start + 1, nameEnd(source, start + 1));
    this.start = start;
    const tag = tagEnd(source, start);
    this.contentStart = tag + 1;
    if (source.charCodeAt(tag - 1) === slash) this.closes = tag + 1;
  }

  get name(): string {
    return this.raw.slice(this.raw.indexOf(":") + 1);
  }
  get attributes(): ReadonlyMap<string, string> {
    this.read ??= parseAttributes(
      this.source.slice(this.start + 1 + this.raw.length, this.contentStart - 1),
    );
    return this.read;
  }
  get contentEnd(): number {
    this.closes ??= closing(this.source, this.contentStart, this.raw);
    return this.closes;
  }
  get end(): number {
    const { contentEnd, source } = this;
    if (contentEnd === this.contentStart && source.charCodeAt(contentEnd - 2) === slash)
      return contentEnd;
    return source.indexOf(">", contentEnd) + 1;
  }

  /** All its children. Its end is known after that without looking for it. */
  children(): XmlElement[] {
    const found: XmlElement[] = [];
    if (this.closes === this.contentStart) return found;
    let at = this.contentStart;
    while (true) {
      const next = elementFrom(this.source, at, this.source.length);
      if (typeof next === "number") {
        const after = next + 2 + this.raw.length;
        if (this.source.startsWith(this.raw, next + 2) && endsName(this.source, after))
          this.closes ??= next;
        // Of another name, it closes nothing here: looking for the right one tells whether there is any.
        else this.closes ??= closing(this.source, this.contentStart, this.raw);
        return found;
      }
      found.push(next);
      at = next.end;
    }
  }
}

/** The element without its source, which would stay in memory for as long as the element does. */
export const detached = (element: XmlElement): XmlElement => ({
  name: element.name,
  attributes: element.attributes,
  start: element.start,
  end: element.end,
  contentStart: element.contentStart,
  contentEnd: element.contentEnd,
});

/** The next element from here on, or the place where there are no more. */
function elementFrom(source: string, from: number, to: number): FoundElement | number {
  let at = from;
  while (true) {
    at = source.indexOf("<", at);
    if (at < 0 || at >= to) return to;
    const skipped = skipMarkup(source, at);
    if (skipped !== undefined) at = skipped;
    else if (source.charCodeAt(at + 1) === slash) return at;
    else return new FoundElement(source, at);
  }
}

/** The direct children of the element whose content lies between these places. */
export function* children(
  source: string,
  from = 0,
  to = source.length,
): Generator<XmlElement, void, undefined> {
  let at = from;
  while (true) {
    const next = elementFrom(source, at, to);
    if (typeof next === "number") return;
    yield next;
    at = next.end;
  }
}

/** The children of an element all at once, which is faster for one that holds many. */
export function childrenOf(source: string, element: XmlElement): readonly XmlElement[] {
  if (element instanceof FoundElement) return element.children();
  return [...children(source, element.contentStart, element.contentEnd)];
}

/** The document's outermost element. */
export function rootElement(source: string): XmlElement {
  for (const element of children(source)) return element;
  throw new Error("The part holds no XML element");
}

export function child(source: string, parent: XmlElement, name: string): XmlElement | undefined {
  // An empty one is followed by what is not in it.
  if (source.charCodeAt(parent.contentStart - 2) === slash) return undefined;
  for (const element of children(source, parent.contentStart))
    if (element.name === name) return element;
  return undefined;
}

/** All the text inside an element, without its tags. */
export function textOf(source: string, element: XmlElement): string {
  const content = source.slice(element.contentStart, element.contentEnd);
  if (!content.includes("<")) return decodeXml(content);
  return decodeXml(
    content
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

function decodeXml(value: string): string {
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

const [slash, close, equals, quote, apostrophe] = [0x2f, 0x3e, 0x3d, 0x22, 0x27];
const isSpace = (code: number) => code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09;

/** Where the name that starts here ends. */
function nameEnd(source: string, from: number): number {
  for (let at = from; at < source.length; at++) {
    const code = source.charCodeAt(at);
    if (code === close || code === slash || isSpace(code)) return at;
  }
  throw new Error("The part's XML is cut off");
}

/** The `>` that ends the tag starting here; one inside a quoted attribute does not. */
function tagEnd(source: string, from: number): number {
  for (let at = from; at >= 0 && at < source.length; at++) {
    const code = source.charCodeAt(at);
    if (code === close) return at;
    if (code !== quote && code !== apostrophe) continue;
    at = source.indexOf(code === quote ? '"' : "'", at + 1);
    if (at < 0) break;
  }
  throw new Error("The part's XML is cut off");
}

function endsName(source: string, at: number): boolean {
  const code = source.charCodeAt(at);
  return code === close || code === slash || isSpace(code);
}

/** Where the closing tag of this element starts, passing over elements of the same name inside it. */
function closing(source: string, from: number, name: string): number {
  let at = from;
  let depth = 1;
  for (let step = 0; ; step++) {
    if (step === 20 && depth === 1) {
      const end = plainClosing(source, at, name);
      if (end !== undefined) return end;
    }
    at = source.indexOf("<", at);
    if (at < 0) throw new Error(`The part's XML never closes ${name}`);
    const skipped = skipMarkup(source, at);
    if (skipped !== undefined) {
      at = skipped;
      continue;
    }
    const closes = source.charCodeAt(at + 1) === slash;
    const begin = at + (closes ? 2 : 1);
    if (source.startsWith(name, begin) && endsName(source, begin + name.length)) {
      if (closes) {
        if (--depth === 0) return at;
      } else if (source.charCodeAt(tagEnd(source, at) - 1) !== slash) depth++;
    }
    at = begin;
  }
}

/** The same in one go for what holds much, when nothing in it could stand for another element of that name. */
function plainClosing(source: string, from: number, name: string): number | undefined {
  let end = source.indexOf(`</${name}`, from);
  while (end >= 0 && !endsName(source, end + name.length + 2))
    end = source.indexOf(`</${name}`, end + 1);
  if (end < 0) return undefined;
  const inside = source.slice(from, end);
  // One character alone is found many times faster than two, of which the first is everywhere.
  const markup = (mark: string) => inside.includes(mark) && inside.includes(`<${mark}`);
  return markup("!") || markup("?") || inside.includes(`<${name}`) ? undefined : end;
}

function parseAttributes(source: string): ReadonlyMap<string, string> {
  const attributes = new Map<string, string>();
  const { length } = source;
  let at = 0;
  const skipSpace = () => {
    while (at < length && isSpace(source.charCodeAt(at))) at++;
  };
  while (true) {
    skipSpace();
    if (at >= length) return attributes;
    const start = at;
    while (at < length && source.charCodeAt(at) !== equals && !isSpace(source.charCodeAt(at))) at++;
    const name = source.slice(start, at);
    skipSpace();
    if (source.charCodeAt(at) !== equals) continue;
    at++;
    skipSpace();
    const mark = source.charCodeAt(at);
    if (mark !== quote && mark !== apostrophe) continue;
    const end = source.indexOf(mark === quote ? '"' : "'", at + 1);
    if (end < 0) return attributes;
    attributes.set(name, decodeXml(source.slice(at + 1, end)));
    at = end + 1;
  }
}
