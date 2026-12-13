import type { JSONContent } from "@tiptap/core";
import { latexHrefNode } from "./latexInsertion";
import { escapeText } from "./latexVisualDocument";

/** Elements that end a line or a block of pasted text. */
export const LATEX_PASTED_BLOCK =
  /^(?:ADDRESS|ARTICLE|BLOCKQUOTE|BR|DD|DIV|DL|DT|H[1-6]|HR|LI|OL|P|PRE|SECTION|TABLE|TD|TH|TR|UL)$/u;

/** The words pasted HTML shows: lines and blocks a space apart, an image by its alt text. */
function words(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (!(node instanceof Element)) return "";
  if (node.tagName === "IMG") return node.getAttribute("alt") ?? "";
  const inner = [...node.childNodes].map(words).join("");
  return LATEX_PASTED_BLOCK.test(node.tagName) ? ` ${inner} ` : inner;
}

/**
 * A pasted link as the link Insert › Link writes, the spaces at its ends outside it: a web or
 * mail address, or one relative to its page, with words to show. Null otherwise.
 */
export function latexPastedLink(link: Element): {
  readonly lead: string;
  readonly label: string;
  readonly node: JSONContent;
  readonly trail: string;
} | null {
  if (link.tagName !== "A") return null;
  const href = link.getAttribute("href")?.trim() ?? "";
  const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:/u.exec(href)?.[0];
  if (!href || (scheme && !/^(?:https?|ftp|mailto):$/iu.test(scheme))) return null;
  const shown = [...link.childNodes].map(words).join("");
  const label = shown.replace(/\s+/gu, " ").trim();
  if (!label) return null;
  return {
    lead: /^\s/u.test(shown) ? " " : "",
    label,
    node: latexHrefNode(href, escapeText(label)),
    trail: /\s$/u.test(shown) ? " " : "",
  };
}
