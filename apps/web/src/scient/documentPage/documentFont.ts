import {
  MARKDOWN_SMALL_CAPS_STYLE,
  catalogueFont,
  markdownFontSpanStyle,
  markdownStyleTagOfStyle,
  normalizeFontSize,
  parseMarkdownFontSpanStyle,
} from "@scientfactory/scient-markdown";
import {
  MONOSPACE_MARKER_FONT,
  PROPORTIONAL_MARKER_FONT,
  type MarkerFont,
} from "../markdown/orderedListGutter";
import { LEADING_FRONT_MATTER, readMarkdownDocumentFont } from "../markdownEditor/documentFont";

/**
 * Font styles of an exported Markdown document: the local `<span style>` forms
 * Scient writes (size, family, small caps), and the whole-document front matter keys. Only the exact
 * listed values get through the sanitizer; any other CSS is still removed.
 */

interface HastNode {
  type?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** Elements added to GitHub's safe list: `<u>` is the underline Scient writes (`sub`, `sup` are there already). */
export const DOCUMENT_FONT_SANITIZE_TAGS = ["u"] as const;

export const DOCUMENT_FONT_SANITIZE_ATTRIBUTES = {
  span: ["dataScientFontSize", "dataScientFontFamily", "dataScientSmallCaps"],
} as const;

function visitSpans(node: HastNode, visit: (properties: Record<string, unknown>) => void) {
  if (node.type === "element" && node.tagName === "span") visit((node.properties ??= {}));
  node.children?.forEach((child) => visitSpans(child, visit));
}

/** Before the sanitizer: move a recognised style into data attributes it allows. */
export function rehypeMarkFontSpans() {
  return (tree: HastNode) =>
    visitSpans(tree, (properties) => {
      // Only the style may ask for a font; the document's own attributes are not trusted.
      delete properties.dataScientFontSize;
      delete properties.dataScientFontFamily;
      delete properties.dataScientSmallCaps;
      const style = typeof properties.style === "string" ? properties.style.trim() : "";
      if (markdownStyleTagOfStyle(style) === "small_caps") {
        properties.dataScientSmallCaps = "true";
        return;
      }
      const span = parseMarkdownFontSpanStyle(style);
      if (span === null) return;
      if ("size" in span) properties.dataScientFontSize = span.size;
      else properties.dataScientFontFamily = span.family;
    });
}

/** After the sanitizer: turn the surviving data attributes back into the style they stand for. */
export function rehypeApplyFontSpans() {
  return (tree: HastNode) =>
    visitSpans(tree, (properties) => {
      const sizeValue = properties.dataScientFontSize;
      const family = properties.dataScientFontFamily;
      const smallCaps = properties.dataScientSmallCaps !== undefined;
      delete properties.dataScientFontSize;
      delete properties.dataScientFontFamily;
      delete properties.dataScientSmallCaps;
      if (smallCaps) {
        properties.style = MARKDOWN_SMALL_CAPS_STYLE;
        return;
      }
      const size = sizeValue === undefined ? null : normalizeFontSize(Number(sizeValue));
      const font = typeof family === "string" ? catalogueFont(family) : null;
      if (size !== null) {
        properties.style = markdownFontSpanStyle({ size });
      } else if (font !== null) {
        properties.style = `font-family:${documentFontFamilyCss(font.name)}`;
      }
    });
}

/** The leading `---` block of the document, if it starts with one. */
export function documentFontOfMarkdown(markdown: string) {
  const front = LEADING_FRONT_MATTER.exec(markdown.replace(/^\uFEFF/u, ""));
  return readMarkdownDocumentFont(front?.[0] ?? null);
}

const HEBREW_FALLBACKS = '"Noto Sans Hebrew", "Arial Hebrew", "Noto Sans Arabic"';

/** The CSS font stack for a catalogue name, with fallbacks for Hebrew and Arabic text. */
export function documentFontFamilyCss(name: string | null): string | null {
  const font = name === null ? null : catalogueFont(name);
  return font === null ? null : `${font.css}, ${HEBREW_FALLBACKS}`;
}

/** How the document font draws list markers: every font the page offers is proportional or monospace. */
export function documentMarkerFont(name: string | null): MarkerFont {
  return name !== null && catalogueFont(name)?.category === "monospace"
    ? MONOSPACE_MARKER_FONT
    : PROPORTIONAL_MARKER_FONT;
}
