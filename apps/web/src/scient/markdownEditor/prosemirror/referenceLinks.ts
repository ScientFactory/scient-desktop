import type { MarkdownSourceLedger } from "@scientfactory/scient-markdown";
import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import type { Attrs } from "prosemirror-model";

import type { MarkdownParseEnvironment } from "./projection";

/**
 * markdown-it leaves out what is nested deeper than this. A list takes two levels, so its
 * CommonMark preset's 20 hid the tenth nested list; this is its general default. An object,
 * because the option is missing from the types.
 */
export const MARKDOWN_NESTING = { maxNesting: 100 } as const;

export const referenceAttributes = {
  referenceLabel: { default: null },
  referenceHref: { default: null },
  referenceTitle: { default: null },
} as const;

export interface ScientMarkdownReferenceDefinitionLocation {
  /** UTF-16 offset of the definition's opening bracket in the current source. */
  readonly sourceOffset: number;
  /** One-based source line, including any list or quote prefix. */
  readonly line: number;
}

// Preserve the dependency, not just its resolved URL. Otherwise rewriting a
// block (formatting, a wiki-label edit, etc.) silently detaches reference links.
export function preserveMarkdownReferences(tokenizer: MarkdownIt): void {
  // Use the public ruler API to obtain the stock rules, without copying the
  // Markdown grammar or depending on markdown-it's private rule registry.
  const stock = MarkdownIt("commonmark").inline.ruler;
  for (const name of ["link", "image"] as const) {
    stock.enableOnly([name]);
    const rule = stock.getRules("")[0];
    if (!rule) throw new Error(`Missing Markdown inline rule '${name}'.`);
    tokenizer.inline.ruler.at(name, (state, silent) => {
      if (silent || state.src[state.pos] !== (name === "image" ? "!" : "[")) {
        return rule(state, silent);
      }
      const start = state.pos;
      const bracket = name === "image" ? start + 1 : start;
      const tokenStart = state.tokens.length;
      // Let markdown-it decide which nested/escaped labels are valid.
      const labelEnd =
        state.src[bracket] === "["
          ? state.md.helpers.parseLinkLabel(state, bracket, name === "link")
          : -1;
      if (!rule(state, silent)) return false;
      // Inline destinations end in ')'; all three reference forms end in ']'.
      if (labelEnd >= 0 && state.src[state.pos - 1] === "]") {
        const explicitLabel = state.src.slice(labelEnd + 2, state.pos - 1);
        const label = explicitLabel || state.src.slice(bracket + 1, labelEnd);
        const token = state.tokens
          .slice(tokenStart)
          .find((candidate) => candidate.type === (name === "link" ? "link_open" : "image"));
        token?.attrSet("data-scient-reference-label", label);
      }
      return true;
    });
  }
}

const { normalizeLink, utils, validateLink } = MarkdownIt("commonmark");

/** The link definitions markdown-it would accept, in document order. */
function* acceptedDefinitions(ledger: MarkdownSourceLedger) {
  for (const { identifier, url, title, start } of ledger.linkDefinitions) {
    const href = normalizeLink(url);
    if (!validateLink(href)) continue;
    yield {
      label: utils.normalizeReference(identifier),
      href,
      // As markdown-it reads line endings.
      title: title?.replace(/\r\n?/gu, "\n") ?? "",
      start,
    };
  }
}

/**
 * The reference definitions of a whole document, for parsing one block of it. The ledger decides
 * what is a definition: markdown-it reads front matter, math and HTML differently.
 */
export function scientMarkdownParseEnvironment(
  ledger: MarkdownSourceLedger,
): MarkdownParseEnvironment {
  if (ledger.linkDefinitions.length === 0) return {};
  const references: Record<string, { readonly href: string; readonly title: string }> = {};
  for (const { label, href, title } of acceptedDefinitions(ledger)) {
    references[label] ??= { href, title };
  }
  return { references };
}

/** Locate the definition `label` refers to. */
export function findScientMarkdownReferenceDefinition(
  ledger: MarkdownSourceLedger,
  label: string,
): ScientMarkdownReferenceDefinitionLocation | null {
  const wanted = utils.normalizeReference(label);
  for (const { label: defined, start } of acceptedDefinitions(ledger)) {
    if (defined !== wanted) continue;
    const line = ledger.source.slice(0, start).split(/\r\n?|\n/u).length;
    return { sourceOffset: start, line };
  }
  return null;
}

export function parsedReferenceAttributes(token: Token, destination: "href" | "src") {
  const label = token.attrGet("data-scient-reference-label");
  return {
    referenceLabel: label,
    referenceHref: label === null ? null : token.attrGet(destination),
    referenceTitle: label === null ? null : token.attrGet("title") || null,
  };
}

export function retainedReferenceLabel(attrs: Attrs, destination: "href" | "src"): string | null {
  // An explicit destination edit must take precedence over source provenance.
  return typeof attrs.referenceLabel === "string" &&
    attrs[destination] === attrs.referenceHref &&
    (attrs.title ?? null) === attrs.referenceTitle
    ? attrs.referenceLabel
    : null;
}
