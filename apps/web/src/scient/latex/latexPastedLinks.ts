import type { JSONContent } from "@tiptap/core";
import { latexHrefNode } from "./latexInsertion";
import { latexLinkAddress } from "./latexLinkTarget";
import { escapeText } from "./latexVisualDocument";

/** Elements that end a line or a block of pasted text. */
export const LATEX_PASTED_BLOCK =
  /^(?:ADDRESS|ARTICLE|BLOCKQUOTE|BR|DD|DIV|DL|DT|H[1-6]|HR|LI|OL|P|PRE|SECTION|TABLE|TD|TH|TR|UL)$/u;

/** The words pasted HTML shows: lines and blocks a space apart, an image by its alt text. */
function wordsOf(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (!(node instanceof Element)) return "";
  if (node.tagName === "IMG") return node.getAttribute("alt") ?? "";
  const inner = [...node.childNodes].map(wordsOf).join("");
  return LATEX_PASTED_BLOCK.test(node.tagName) ? ` ${inner} ` : inner;
}

/**
 * A pasted link as Insert › Link writes it, the spaces at its ends outside it, when its address,
 * made absolute, passes `latexLinkAddress`; else (`node` null) its words alone. A link without words is named by
 * its label, title or address. Null for an element that is no link.
 */
export function latexPastedLink(link: Element): {
  readonly lead: string;
  readonly label: string;
  readonly node: JSONContent | null;
  readonly shown: string;
  readonly trail: string;
} | null {
  const href = link.tagName === "A" ? (link.getAttribute("href")?.trim() ?? "") : "";
  if (!href) return null;
  // A relative address points nowhere from a LaTeX file: it is made absolute against the page
  // the clipboard names, or the link keeps its words.
  const absolute = /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(href);
  const page = link.ownerDocument.querySelector("base[href]")?.getAttribute("href") ?? "";
  const resolved = absolute
    ? href
    : !href.startsWith("#") && /^https?:\/\//iu.test(page) && URL.canParse(href, page)
      ? new URL(href, page).href
      : null;
  // An absolute address reads the same without line breaks and with spaces and braces encoded.
  const address =
    resolved === null
      ? null
      : latexLinkAddress(resolved.replace(/[\t\n\r]/gu, "").replace(/[ {}]/gu, encodeURIComponent));
  const words = [...link.childNodes].map(wordsOf).join("");
  const shown = words.replace(/\s+/gu, " ").trim();
  const named = [
    link.getAttribute("aria-label"),
    link.getAttribute("title"),
    link.querySelector("[aria-label]")?.getAttribute("aria-label"),
    link.querySelector("title")?.textContent,
  ].map((name) => name?.replace(/\s+/gu, " ").trim());
  const label =
    shown || named.find(Boolean) || (address ?? (absolute || href.startsWith("#") ? "" : href));
  if (!label) return null;
  return {
    lead: /^\s/u.test(words) ? " " : "",
    label,
    node: address === null ? null : latexHrefNode(address, escapeText(label)),
    shown,
    trail: /\s$/u.test(words) ? " " : "",
  };
}
