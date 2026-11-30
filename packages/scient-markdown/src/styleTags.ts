/**
 * The exact HTML forms Scient reads and writes for character styles Markdown has no syntax for:
 * underline, subscript, superscript and small caps. Anything else stays literal HTML source.
 */
import { parseMarkdownFontSpanOpen } from "./fontSpans.ts";

/** The one `style` value Scient reads and writes for small caps. */
export const MARKDOWN_SMALL_CAPS_STYLE = "font-variant:small-caps";

export const MARKDOWN_STYLE_TAGS = {
  underline: { name: "u", open: "<u>", close: "</u>" },
  subscript: { name: "sub", open: "<sub>", close: "</sub>" },
  superscript: { name: "sup", open: "<sup>", close: "</sup>" },
  small_caps: {
    name: "span",
    open: `<span style="${MARKDOWN_SMALL_CAPS_STYLE}">`,
    close: "</span>",
  },
} as const;

/** Element names of the style tags, font spans included (`span`), for tag scans. */
const MARKDOWN_STYLE_ELEMENT_NAMES = [
  ...new Set(Object.values(MARKDOWN_STYLE_TAGS).map((tag) => tag.name)),
];

export type MarkdownStyleTag = keyof typeof MARKDOWN_STYLE_TAGS;

const MARKDOWN_STYLE_TAG_NAMES = Object.keys(MARKDOWN_STYLE_TAGS) as MarkdownStyleTag[];

/** The style a complete opening tag stands for, or null for any other HTML. */
export function markdownStyleTagOfOpen(html: string): MarkdownStyleTag | null {
  return MARKDOWN_STYLE_TAG_NAMES.find((name) => MARKDOWN_STYLE_TAGS[name].open === html) ?? null;
}

/** The style a `style` attribute value stands for (only small caps has one), or null. */
export function markdownStyleTagOfStyle(style: string): MarkdownStyleTag | null {
  return style === MARKDOWN_SMALL_CAPS_STYLE ? "small_caps" : null;
}

/** Every mark a recognised style tag stands for: the four tags and the two font spans. */
export type MarkdownStyleMark = MarkdownStyleTag | "font_size" | "font_family";

/** The marks each style mark excludes: itself, and subscript and superscript each other. */
export const MARKDOWN_STYLE_MARK_EXCLUDES: Readonly<
  Record<MarkdownStyleMark, readonly MarkdownStyleMark[]>
> = {
  underline: ["underline"],
  subscript: ["subscript", "superscript"],
  superscript: ["subscript", "superscript"],
  small_caps: ["small_caps"],
  font_size: ["font_size"],
  font_family: ["font_family"],
};

/** The mark a complete opening tag stands for, font spans included, or null for other HTML. */
function markdownStyleMarkOfOpen(html: string): MarkdownStyleMark | null {
  const font = parseMarkdownFontSpanOpen(html);
  if (font !== null) return "size" in font ? "font_size" : "font_family";
  return markdownStyleTagOfOpen(html);
}

export interface MarkdownStyleTagPair {
  readonly mark: MarkdownStyleMark;
  /** The opening tag, as written. */
  readonly open: string;
  readonly contentStart: number;
  /** Offset of the closing tag. */
  readonly contentEnd: number;
  /** Offset just after the closing tag. */
  readonly end: number;
}

const ELEMENTS = MARKDOWN_STYLE_ELEMENT_NAMES.join("|");

// An odd run of backslashes escapes the next character; an even run is literal backslashes.
const UNESCAPED_BACKTICK = /(?:^|[^\\])(?:\\\\)*`/u;
const ESCAPED_STYLE_TAG = new RegExp(`(?:^|[^\\\\])\\\\(?:\\\\\\\\)*</?(?:${ELEMENTS})\\b`, "u");

// An unescaped tag still open at the end of the content, quoted values skipped (a `>` inside
// quotes does not end the tag): the close found sits in its attributes.
const OPEN_TAG_AT_END =
  /(?:^|[^\\])(?:\\\\)*<\/?[A-Za-z](?:[^<>"']|"[^"]*"|'[^']*')*(?:"[^"]*|'[^']*)?$/u;

/**
 * Whether the content can hide a tag from the raw scan: code (an unescaped backtick), a comment,
 * an escaped style tag such as `a\</u>`, or an attribute holding the close (`<b title="</u>">`).
 */
function hidesStyleTag(content: string, close: string): boolean {
  const text = content + close;
  return (
    text.includes("<!--") ||
    UNESCAPED_BACKTICK.test(text) ||
    ESCAPED_STYLE_TAG.test(text) ||
    OPEN_TAG_AT_END.test(content)
  );
}

/**
 * Whether Markdown syntax inside a tag pair is left open, so it would pair with syntax outside
 * the tags, as in `<u>a *b</u> c*`: an odd count of `*`, `~` or word-edge `_` runs, unbalanced
 * brackets, or a link destination left open. Math and escaped characters do not count.
 */
function leavesMarkdownSyntaxOpen(content: string): boolean {
  const text = content
    .replace(/\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\([\s\S]*?\\\)/gu, "")
    .replace(/\\[\s\S]/gu, "");
  const count = (pattern: RegExp) => text.match(pattern)?.length ?? 0;
  if (count(/\*+/gu) % 2 === 1 || count(/~+/gu) % 2 === 1) return true;
  if (count(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu) % 2 === 1) return true;
  if (count(/\[/gu) !== count(/\]/gu)) return true;
  return text.includes("](") && count(/\(/gu) !== count(/\)/gu);
}

/**
 * The recognised style tag pair opening at `from` (closing before `max`); null without one.
 * "unsupported" when the pair exists but cannot be read faithfully (code, comment or escape
 * inside, crossing Markdown syntax, an excluded inner tag): the editor keeps its block as source.
 */
export function readMarkdownStyleTagPair(
  src: string,
  from: number,
  max = src.length,
): MarkdownStyleTagPair | "unsupported" | null {
  const match = new RegExp(`^<(${ELEMENTS})\\b[^>]*>`, "u").exec(src.slice(from, max));
  const mark = match ? markdownStyleMarkOfOpen(match[0]) : null;
  if (!match || mark === null) return null;
  const [open, name] = match;
  const contentStart = from + open.length;
  const tags = new RegExp(`<${name}\\b[^>]*>|</${name}>`, "gu");
  tags.lastIndex = contentStart;
  let depth = 1;
  let contentEnd = -1;
  for (let tag = tags.exec(src); tag && tag.index < max; tag = tags.exec(src)) {
    depth += tag[0] === `</${name}>` ? -1 : 1;
    if (depth === 0) {
      contentEnd = tag.index;
      break;
    }
  }
  if (contentEnd < 0) return null;
  const end = contentEnd + `</${name}>`.length;
  if (hidesStyleTag(src.slice(contentStart, contentEnd), `</${name}>`)) return "unsupported";
  if (leavesMarkdownSyntaxOpen(src.slice(contentStart, contentEnd))) return "unsupported";
  const opens = new RegExp(`<(?:${ELEMENTS})\\b[^>]*>`, "gu");
  opens.lastIndex = contentStart;
  for (let tag = opens.exec(src); tag && tag.index < contentEnd; tag = opens.exec(src)) {
    const inner = markdownStyleMarkOfOpen(tag[0]);
    if (inner !== null && MARKDOWN_STYLE_MARK_EXCLUDES[mark].includes(inner)) return "unsupported";
  }
  return { mark, open, contentStart, contentEnd, end };
}
