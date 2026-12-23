import MarkdownIt from "markdown-it";
import type StateBlock from "markdown-it/lib/rules_block/state_block.mjs";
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

const referenceLocationRequestKey = Symbol("scientMarkdownReferenceLocation");

interface ReferenceLocationRequest {
  readonly label: string;
  location: { readonly line: number; readonly column: number } | null;
}

interface ReferenceLocationEnvironment {
  readonly references?: Readonly<Record<string, unknown>>;
  readonly [referenceLocationRequestKey]?: ReferenceLocationRequest;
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

/**
 * Front matter and `$$` math as the source ledger reads them: nothing inside is Markdown.
 * Unclosed math runs to the end of its container; unclosed front matter is ordinary text.
 */
function opaqueBlock(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
  const lineText = (line: number) =>
    state.src.slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line]).trimEnd();
  const opening = lineText(startLine);
  const isFrontMatter =
    startLine === 0 &&
    state.level === 0 &&
    state.sCount[0] === 0 &&
    (opening === "---" || opening === "+++");
  const dollars = /^(\${2,})[^$]*$/u.exec(opening)?.[1];
  if (!isFrontMatter && dollars === undefined) return false;
  if (silent) return true;
  for (let line = startLine + 1; line <= endLine; line += 1) {
    const ended =
      line === endLine || (!state.isEmpty(line) && state.sCount[line]! < state.blkIndent);
    if (ended && isFrontMatter) return false;
    const text = ended ? "" : lineText(line);
    const closes = dollars
      ? /^\$+$/u.test(text) && text.length >= dollars.length
      : text === opening;
    if (!ended && !closes) continue;
    state.line = ended ? line : line + 1;
    return true;
  }
  return false;
}

/**
 * Reads a whole document's definitions. Unlike the editor's tokenizer it knows which blocks are
 * not Markdown, so a definition or a code fence inside an HTML comment is not a live one.
 */
const definitionTokenizer = createDefinitionTokenizer();

function createDefinitionTokenizer(): MarkdownIt {
  const tokenizer = MarkdownIt("commonmark", { html: true, ...MARKDOWN_NESTING }).enable("table");
  tokenizer.block.ruler.before("table", "scient_opaque_block", opaqueBlock, {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
  const blocks = MarkdownIt("commonmark").block.ruler;
  blocks.enableOnly(["reference"]);
  const referenceRule = blocks.getRules("")[0];
  if (!referenceRule) throw new Error("Missing Markdown block rule 'reference'.");
  tokenizer.block.ruler.at("reference", (state, startLine, endLine, silent) => {
    const environment = state.env as ReferenceLocationEnvironment;
    const request = environment[referenceLocationRequestKey];
    if (
      silent ||
      !request ||
      request.location ||
      Object.hasOwn(environment.references ?? {}, request.label)
    ) {
      return referenceRule(state, startLine, endLine, silent);
    }
    // Capture the location before the stock rule advances state.line. Nested
    // quotes/lists adjust bMarks and tShift while retaining full-source offsets.
    const position = state.bMarks[startLine]! + state.tShift[startLine]!;
    const matched = referenceRule(state, startLine, endLine, silent);
    if (matched && Object.hasOwn(environment.references ?? {}, request.label)) {
      request.location = {
        line: startLine + 1,
        column: position - (state.src.lastIndexOf("\n", position - 1) + 1),
      };
    }
    return matched;
  });
  return tokenizer;
}

/** Definitions are block syntax, so markdown-it's inline pass is not needed. */
function readDefinitions(source: string, environment: object): void {
  // markdown-it's `normalize` core rule.
  const normalized = source.replace(/\r\n?|\n/gu, "\n").replace(/\0/gu, "\uFFFD");
  definitionTokenizer.block.parse(normalized, definitionTokenizer, environment, []);
}

/** The reference definitions markdown-it collects from a whole document. */
export function scientMarkdownReferenceDefinitions(source: string): MarkdownParseEnvironment {
  const environment: MarkdownParseEnvironment = {};
  readDefinitions(source, environment);
  return environment;
}

/** Locate the definition the parser actually uses, without rewriting its source. */
export function findScientMarkdownReferenceDefinition(
  source: string,
  label: string,
): ScientMarkdownReferenceDefinitionLocation | null {
  const request: ReferenceLocationRequest = {
    label: definitionTokenizer.utils.normalizeReference(label),
    location: null,
  };
  readDefinitions(source, { [referenceLocationRequestKey]: request });
  const location = request.location;
  if (!location) return null;
  // markdown-it normalizes CRLF/CR before tokenization. Resolve the recorded
  // line and column against the original bytes supplied by the session.
  let line = 1;
  let lineStart = 0;
  for (const ending of source.matchAll(/\r\n?|\n/gu)) {
    if (line === location.line) break;
    lineStart = ending.index + ending[0].length;
    line += 1;
  }
  return { sourceOffset: lineStart + location.column, line: location.line };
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
