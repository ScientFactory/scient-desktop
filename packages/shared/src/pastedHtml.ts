import type { Element, Root, RootContent } from "hast";
import { sanitize, type Schema } from "hast-util-sanitize";
import { find, html } from "property-information";
import rehypeRaw from "rehype-raw";
import { unified } from "unified";

/** Pasted HTML reduced to safe HTML elements, for a page to build node by node. */
export type PastedNode =
  | { readonly text: string }
  | {
      readonly tag: string;
      readonly attributes: ReadonlyArray<readonly [string, string]>;
      readonly children: ReadonlyArray<PastedNode>;
    };

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"];
const TABLE_PARTS = ["tbody", "thead", "tfoot", "tr", "td", "th", "caption", "colgroup", "col"];

/**
 * Formatting and structure only: no scripts, frames, plugins, forms, styles, SVG or MathML,
 * and links and images only to web addresses (images may also be inline raster data).
 */
const SCHEMA: Schema = {
  tagNames: [
    "a",
    "abbr",
    "b",
    "bdi",
    "bdo",
    "blockquote",
    "br",
    "cite",
    "code",
    "dd",
    "del",
    "dfn",
    "div",
    "dl",
    "dt",
    "em",
    "figcaption",
    "figure",
    "hr",
    "i",
    "img",
    "ins",
    "kbd",
    "li",
    "mark",
    "ol",
    "p",
    "pre",
    "q",
    "s",
    "samp",
    "small",
    "span",
    "strike",
    "strong",
    "sub",
    "sup",
    "table",
    "time",
    "u",
    "ul",
    "var",
    "wbr",
    ...HEADINGS,
    ...TABLE_PARTS,
  ],
  attributes: {
    a: ["href"],
    img: ["src", "alt", "width", "height"],
    td: ["colSpan", "rowSpan"],
    th: ["colSpan", "rowSpan", "scope"],
    col: ["span"],
    colgroup: ["span"],
    ol: ["start", "reversed"],
    li: ["value"],
    "*": ["title", "dir", "lang"],
  },
  protocols: { href: ["http", "https", "mailto"], src: ["http", "https", "data"] },
  // Removed with everything inside them; any other element not listed keeps only its contents.
  strip: [
    "script",
    "style",
    "template",
    "svg",
    "math",
    "iframe",
    "frame",
    "frameset",
    "noframes",
    "object",
    "embed",
    "applet",
    "noscript",
    "noembed",
    "textarea",
    "title",
    "xmp",
    "plaintext",
    "select",
    "option",
    "button",
    "form",
    "head",
    "meta",
    "link",
    "base",
  ],
  ancestors: Object.fromEntries(TABLE_PARTS.map((tag) => [tag, ["table"]])),
  clobber: [],
  allowComments: false,
  allowDoctypes: false,
};

// Inline images only as raster data, never markup such as SVG.
const RASTER_DATA = /^data:image\/(?:png|gif|jpeg|webp|avif|bmp);/i;

const attributeValue = (value: unknown) =>
  Array.isArray(value)
    ? value.join(" ")
    : value === true
      ? ""
      : typeof value === "string" || typeof value === "number"
        ? String(value)
        : null;

const toNodes = (children: ReadonlyArray<RootContent>): Array<PastedNode> =>
  children.flatMap((node): Array<PastedNode> => {
    if (node.type === "text") return [{ text: node.value }];
    if (node.type !== "element") return [];
    return [
      { tag: node.tagName, attributes: attributesOf(node), children: toNodes(node.children) },
    ];
  });

const attributesOf = (element: Element) =>
  Object.entries(element.properties).flatMap(([property, raw]) => {
    const value = attributeValue(raw);
    if (value === null) return [];
    if (property === "src" && /^\s*data:/i.test(value) && !RASTER_DATA.test(value.trim()))
      return [];
    return [[find(html, property).attribute, value] as const];
  });

/**
 * Parses pasted HTML as a browser would and keeps only an allowlist of formatting, structure,
 * web links and images, so inserting the result can never run script.
 */
export const pastedHtml = (markup: string): Array<PastedNode> => {
  const parsed = unified()
    .use(rehypeRaw)
    .runSync({ type: "root", children: [{ type: "raw", value: markup }] } as Root);
  return toNodes((sanitize(parsed, SCHEMA) as Root).children);
};
