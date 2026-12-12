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

/** Element names of the style tags, font spans included (`span`). */
const MARKDOWN_STYLE_ELEMENT_NAMES = new Set<string>(
  Object.values(MARKDOWN_STYLE_TAGS).map((tag) => tag.name),
);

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

/**
 * The element an HTML tag opens or closes, its name lower-cased as HTML reads it. The whole name
 * counts: `<u-widget>` is not a `<u>`.
 */
export function markdownHtmlTag(
  html: string,
): { readonly name: string; readonly closing: boolean } | null {
  const match = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])/u.exec(html);
  return match ? { name: match[2]!.toLowerCase(), closing: match[1] === "/" } : null;
}

export interface MarkdownStyleTagOpen {
  readonly mark: MarkdownStyleMark;
  /** The opening tag, as written. */
  readonly open: string;
  /** The exact closing tag Scient reads and writes for it. */
  readonly close: string;
}

const TAG_AT = /<[^<>]*>/uy;

/** The recognised opening style tag at `from`, ending by `max`, or null for anything else. */
export function readMarkdownStyleTagOpen(
  src: string,
  from: number,
  max = src.length,
): MarkdownStyleTagOpen | null {
  TAG_AT.lastIndex = from;
  const open = TAG_AT.exec(src)?.[0];
  if (open === undefined || from + open.length > max) return null;
  const mark = markdownStyleMarkOfOpen(open);
  return mark === null ? null : { mark, open, close: `</${markdownHtmlTag(open)!.name}>` };
}

/**
 * A style tag pair as two readers compare it: the opening tag and the source between the tags,
 * without what only a container adds or removes: line prefixes (a quote's `>`, a list item's
 * indentation) and a table cell's escape before `|`.
 */
export function markdownStyleTagPairKey(open: string, content: string): string {
  return `${open}${content.replace(/\n[ \t>]*/gu, "\n").replaceAll("\\|", "|")}`;
}

/** An inline syntax tree node as mdast gives it; an `html` node's value is one tag as written. */
export interface MarkdownInlineNode {
  readonly type: string;
  readonly value?: unknown;
  readonly children?: ReadonlyArray<MarkdownInlineNode> | undefined;
}

export interface MarkdownStyleTags {
  /** Each pair's `markdownStyleTagPairKey`, in source order of the opening tags. */
  readonly pairs: ReadonlyArray<string>;
  /** The `html` nodes that are the pairs' tags. */
  readonly tags: ReadonlySet<MarkdownInlineNode>;
}

interface StyleTagPair {
  readonly mark: MarkdownStyleMark;
  readonly parent: MarkdownInlineNode;
  readonly from: number;
  readonly to: number;
  readonly order: number;
  readonly key: string;
}

/**
 * The style tag pairs in `parents`' inline content as a Markdown and HTML reader pairs them: math,
 * code and attributes hide tags, and one element's tags pair in order. "unreadable" when a pair
 * cannot become marks faithfully: it crosses Markdown syntax (`*a <u>b* c</u>`), closes in another
 * form, overlaps another pair, or holds code, other HTML or a style it excludes.
 */
export function readMarkdownStyleTags<Node extends MarkdownInlineNode>(
  parents: ReadonlyArray<Node>,
  contentOf: (open: Node, close: Node) => string,
): MarkdownStyleTags | "unreadable" {
  const pairs: StyleTagPair[] = [];
  const pairOf = new Map<MarkdownInlineNode, StyleTagPair>();
  let order = 0;
  let crossing = false;
  for (const root of parents) {
    const opened = new Map<
      string,
      Array<{ node: Node; parent: Node; index: number; order: number }>
    >();
    const visit = (parent: Node): void => {
      (parent.children as ReadonlyArray<Node> | undefined)?.forEach((node, index) => {
        const tag =
          node.type === "html" && typeof node.value === "string"
            ? markdownHtmlTag(node.value)
            : null;
        if (tag !== null && MARKDOWN_STYLE_ELEMENT_NAMES.has(tag.name)) {
          const stack = opened.get(tag.name) ?? [];
          opened.set(tag.name, stack);
          if (!tag.closing) stack.push({ node, parent, index, order: order++ });
          else {
            const open = stack.pop();
            const value = open?.node.value;
            const mark = typeof value === "string" ? markdownStyleMarkOfOpen(value) : null;
            if (open && typeof value === "string" && mark !== null) {
              if (open.parent !== parent || node.value !== `</${tag.name}>`) crossing = true;
              const key = markdownStyleTagPairKey(value, contentOf(open.node, node));
              const pair = { mark, parent, from: open.index, to: index, order: open.order, key };
              pairs.push(pair);
              pairOf.set(open.node, pair);
              pairOf.set(node, pair);
            }
          }
        }
        visit(node);
      });
    };
    visit(root);
  }
  if (crossing) return "unreadable";
  const holdsOnlyItsOwn = (pair: StyleTagPair, node: MarkdownInlineNode): boolean => {
    if (node.type === "inlineCode") return false;
    if (node.type === "html") {
      const inner = pairOf.get(node);
      if (!inner || MARKDOWN_STYLE_MARK_EXCLUDES[pair.mark].includes(inner.mark)) return false;
      if (inner.parent === pair.parent && (inner.from < pair.from || inner.to > pair.to))
        return false;
    }
    return node.children?.every((child) => holdsOnlyItsOwn(pair, child)) ?? true;
  };
  for (const pair of pairs) {
    const content = pair.parent.children!.slice(pair.from + 1, pair.to);
    if (!content.every((node) => holdsOnlyItsOwn(pair, node))) return "unreadable";
  }
  return {
    pairs: pairs.sort((a, b) => a.order - b.order).map((pair) => pair.key),
    tags: new Set(pairOf.keys()),
  };
}
