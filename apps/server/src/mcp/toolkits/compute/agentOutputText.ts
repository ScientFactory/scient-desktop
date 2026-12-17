// @effect-diagnostics nodeBuiltinImport:off -- Node's VT parser strips terminal controls.
import * as NodeUtil from "node:util";

import { notebookStreamText } from "@t3tools/shared/notebookOutput";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";

/**
 * What an agent reads from kernel output, live or saved: the kernel's plain text when it says
 * something, else the Markdown, LaTeX, JSON, table or HTML text behind a placeholder label.
 * Streams read as a terminal shows them, errors keep cause and location, cuts say so.
 */

/** One media type of a display bundle; `text` is null when its payload is not readable inline. */
export interface AgentRepresentation {
  readonly mediaType: string;
  readonly text: string | null;
}

export type AgentOutputRecord<Figure> =
  | { readonly _tag: "stream"; readonly channel: "stdout" | "stderr"; readonly text: string }
  | {
      readonly _tag: "display";
      readonly representations: ReadonlyArray<AgentRepresentation>;
      /** The attachable raster image this output carries, if any. */
      readonly figure: Figure | null;
    }
  | { readonly _tag: "image"; readonly mediaType: string; readonly figure: Figure | null }
  | {
      readonly _tag: "error";
      readonly name: string;
      readonly message: string;
      readonly traceback: ReadonlyArray<string>;
    }
  | {
      readonly _tag: "notice";
      readonly text: string;
      /** Says output was lost or is not what it seems; it survives any cut. */
      readonly integrity?: boolean;
    };

export interface AgentOutputOptions<Figure> {
  /** Characters the text may take, markers included. */
  readonly budget: number;
  /** Share of a cut text kept from its beginning; the rest comes from its end. */
  readonly headShare: number;
  /** The number a figure is attached under, or null when it is not attached. */
  readonly figureNumber?: (figure: Figure) => number | null;
}

export interface AgentOutputText {
  readonly text: string;
  /** One line for an outline: the failure when there is one, else the start of the result. */
  readonly summary: string;
  readonly failed: boolean;
}

export const RASTER_IMAGE_TYPES: ReadonlyArray<string> = ["image/png", "image/jpeg", "image/gif"];
const TABLE_TYPE = "application/vnd.dataresource+json";
const PLOTLY_TYPE = "application/vnd.plotly.v1+json";
const VEGA_LITE_TYPE = /^application\/vnd\.vegalite\.v\d+(?:\.\d+)*\+json$/u;
const WIDGET_TYPE = "application/vnd.jupyter.widget-view+json";
const MATLAB_FIGURE_TYPE = "application/vnd.mathworks.matlab.figure";
/** HTML beyond this is not read; what was read is marked as partial. */
const MAXIMUM_HTML_CHARACTERS = 200_000;
const MAXIMUM_TABLE_ROWS = 100;
/** A failure keeps at most this much of its end when a long text is cut. */
const PROTECTED_ERROR_CHARACTERS = 800;
/** Integrity notices kept through a cut, in characters. */
const PROTECTED_NOTICE_CHARACTERS = 600;
/** HTML nested deeper than this is not read. */
const MAXIMUM_HTML_DEPTH = 200;
/** A figure's own repr says nothing its marker does not. */
const FIGURE_REPR = /^<Figure size [\d.]+x[\d.]+ with \d+ Axes>$/u;

/** Opaque labels a kernel prints in place of a value it renders some other way. */
const OPAQUE_PLAIN = [
  /^<IPython\.core\.display\.(?<type>[A-Za-z_]\w*) object>$/u,
  /^<(?<type>[A-Za-z_][\w.]*)(?: object)? at 0x[0-9a-fA-F]+>$/u,
];

const clean = (text: string) => NodeUtil.stripVTControlCharacters(text);

function opaqueType(plain: string): string | null {
  for (const pattern of OPAQUE_PLAIN) {
    const match = pattern.exec(plain.trim());
    if (match) return match.groups?.type ?? "";
  }
  return null;
}

/** Plain text that says something about the value, not a blank or a placeholder label. */
function informative(plain: string | null): plain is string {
  return plain !== null && plain.trim() !== "" && opaqueType(plain) === null;
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

function nonBlank(text: string | null): text is string {
  return text !== null && text.trim() !== "";
}

/** JSON media types keep their structure; every other type is text. */
export const isJsonMediaType = (mediaType: string) =>
  mediaType === "application/json" || mediaType.endsWith("+json");

type JsonReviver = (key: string, value: unknown) => unknown;
/** Node 24's raw JSON: a value JSON.stringify writes exactly as given. */
const RawJson = JSON as JSON & {
  readonly rawJSON?: (text: string) => object;
  readonly isRawJSON?: (value: unknown) => boolean;
};

/**
 * JSON.parse that keeps a number's own digits when a JavaScript number would change them, such
 * as an integer beyond 2^53, 1.0 or a long decimal. Such a number becomes raw JSON, which
 * `stringifyJsonLossless` writes back unchanged.
 */
export function parseJsonLossless(text: string): unknown {
  const rawJSON = RawJson.rawJSON;
  const reviver = (_key: string, value: unknown, context?: { readonly source?: string }) =>
    rawJSON !== undefined &&
    typeof value === "number" &&
    context?.source !== undefined &&
    String(value) !== context.source
      ? rawJSON(context.source)
      : value;
  return JSON.parse(text, reviver as JsonReviver);
}

export const stringifyJsonLossless = (value: unknown): string => JSON.stringify(value) ?? "";

type HtmlNode = DefaultTreeAdapterMap["childNode"];
type HtmlParent = DefaultTreeAdapterMap["parentNode"];

const SKIPPED_HTML = new Set(["script", "style", "template", "noscript", "head", "title"]);
const BLOCK_HTML = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "caption",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tbody",
  "tfoot",
  "thead",
  "ul",
]);

function hiddenElement(node: DefaultTreeAdapterMap["element"]): boolean {
  return node.attrs.some(
    (attribute) =>
      attribute.name === "hidden" ||
      (attribute.name === "aria-hidden" && attribute.value === "true") ||
      (attribute.name === "style" &&
        /display\s*:\s*none|visibility\s*:\s*hidden/iu.test(attribute.value)),
  );
}

type HtmlElement = DefaultTreeAdapterMap["element"];

const isCell = (node: HtmlElement) => node.tagName === "td" || node.tagName === "th";

/** A cell that spans rows or columns; rowspan="0" spans the rest of its row group. */
const spans = (node: HtmlElement) =>
  node.attrs.some((attribute) => {
    const count = Number.parseInt(attribute.value, 10);
    return (
      (attribute.name === "rowspan" && (count > 1 || count === 0)) ||
      (attribute.name === "colspan" && count > 1)
    );
  });

/** Set when markup nested deeper than MAXIMUM_HTML_DEPTH was not read. */
interface HtmlDepth {
  deep: boolean;
}

/**
 * Every element below `node`, in document order, not entering nested tables. Hidden ones are
 * included, marked: a hidden row can still hold a cell that spans into a shown one.
 */
function* tableElements(
  node: HtmlParent,
  depth: number,
  limit: HtmlDepth,
  hidden = false,
): Generator<{ readonly element: HtmlElement; readonly hidden: boolean }, void> {
  if (depth > MAXIMUM_HTML_DEPTH) {
    limit.deep = true;
    return;
  }
  for (const child of node.childNodes as ReadonlyArray<HtmlNode>) {
    if (!("tagName" in child) || SKIPPED_HTML.has(child.tagName)) continue;
    const childHidden = hidden || hiddenElement(child);
    yield { element: child, hidden: childHidden };
    if (child.tagName !== "table") yield* tableElements(child, depth + 1, limit, childHidden);
  }
}

/** Text with no markup, whitespace folded. */
function inlineText(node: HtmlParent, depth: number, limit: HtmlDepth): string {
  if (depth > MAXIMUM_HTML_DEPTH) {
    limit.deep = true;
    return "";
  }
  let text = "";
  for (const child of node.childNodes as ReadonlyArray<HtmlNode>) {
    if (child.nodeName === "#text") text += (child as DefaultTreeAdapterMap["textNode"]).value;
    else if ("tagName" in child && !SKIPPED_HTML.has(child.tagName) && !hiddenElement(child))
      text += child.tagName === "br" ? " " : ` ${inlineText(child, depth + 1, limit)} `;
  }
  return text.replaceAll(/\s+/gu, " ").trim();
}

/**
 * A table as tab-separated rows. A merged cell would shift later values into the wrong column,
 * so such a table is left out rather than misread.
 */
function tableHtmlText(table: HtmlElement, depth: number, limit: HtmlDepth): string {
  // A table not scanned to its cells could hide a span, so it is not read at all.
  const scan: HtmlDepth = { deep: false };
  const elements = [...tableElements(table, depth, scan)];
  if (scan.deep) {
    limit.deep = true;
    return "[table nested too deeply; left out]";
  }
  if (elements.some(({ element }) => isCell(element) && spans(element)))
    return "[table with merged cells left out]";
  const lines: string[] = [];
  for (const { element, hidden } of elements) {
    // A hidden row holds no column of a shown one, so leaving it out shifts nothing.
    if (hidden) continue;
    if (element.tagName === "caption") lines.push(inlineText(element, depth, limit));
    if (element.tagName !== "tr") continue;
    const cells = (element.childNodes as ReadonlyArray<HtmlNode>).filter(
      (cell): cell is HtmlElement => "tagName" in cell && isCell(cell),
    );
    lines.push(
      cells
        .map((cell) =>
          hiddenElement(cell) ? "" : inlineText(cell, depth, limit).replaceAll("\t", " "),
        )
        .join("\t"),
    );
  }
  return lines.join("\n");
}

/** The readable text of an HTML fragment, without running or fetching anything. */
export function htmlText(html: string): string {
  const partial = html.length > MAXIMUM_HTML_CHARACTERS;
  const cut = isHighSurrogate(html.charCodeAt(MAXIMUM_HTML_CHARACTERS - 1))
    ? MAXIMUM_HTML_CHARACTERS - 1
    : MAXIMUM_HTML_CHARACTERS;
  const fragment = parseFragment(partial ? html.slice(0, cut) : html);
  let out = "";
  const newline = () => {
    out = out.replace(/ +$/u, "");
    if (out !== "" && !out.endsWith("\n")) out += "\n";
  };
  const limit: HtmlDepth = { deep: false };
  const walk = (parent: HtmlParent, preformatted: boolean, depth: number) => {
    if (depth > MAXIMUM_HTML_DEPTH) {
      limit.deep = true;
      return;
    }
    for (const node of parent.childNodes as ReadonlyArray<HtmlNode>) {
      if (node.nodeName === "#text") {
        const value = (node as DefaultTreeAdapterMap["textNode"]).value;
        if (preformatted) out += value;
        else {
          const folded = value.replaceAll(/\s+/gu, " ");
          // Folded space never starts a line or follows a space.
          out += out === "" || /[\n ]$/u.test(out) ? folded.replace(/^ /u, "") : folded;
        }
        continue;
      }
      if (!("tagName" in node)) continue;
      const tag = node.tagName;
      if (SKIPPED_HTML.has(tag) || hiddenElement(node)) continue;
      if (tag === "br") {
        out += "\n";
        continue;
      }
      if (tag === "table") {
        newline();
        out += tableHtmlText(node, depth + 1, limit);
        newline();
        continue;
      }
      const block = BLOCK_HTML.has(tag);
      if (block) newline();
      walk(node, preformatted || tag === "pre", depth + 1);
      if (block) newline();
    }
  };
  walk(fragment, false, 0);
  const text = out
    .replaceAll(/ +\n/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .replace(/^\n+/u, "")
    .replace(/[ \n]+$/u, "");
  const notes = [
    ...(limit.deep ? ["[HTML nested too deeply; that part was not read]"] : []),
    ...(partial ? ["[HTML cut, only its start was read]"] : []),
  ];
  return [text, ...notes].filter((part) => part !== "").join("\n");
}

function tableCell(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") {
    return value === "" || value === "null" || /[\t\n\r"]/u.test(value)
      ? JSON.stringify(value)
      : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return stringifyJsonLossless(value);
}

/** A data-resource table preview as tab-separated rows, or null when it is not one. */
export function tableText(json: string): string | null {
  let value: unknown;
  try {
    value = parseJsonLossless(json);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { schema, data, scientPreview } = value as Record<string, unknown>;
  if (typeof schema !== "object" || schema === null || !Array.isArray(data)) return null;
  const fields = (schema as Record<string, unknown>).fields;
  if (!Array.isArray(fields) || fields.length === 0) return null;
  const names = fields.map((field: unknown) =>
    typeof field === "object" && field !== null ? (field as Record<string, unknown>).name : null,
  );
  if (names.some((name) => typeof name !== "string") || new Set(names).size !== names.length)
    return null;
  const columns = names as string[];
  const rows = data.slice(0, MAXIMUM_TABLE_ROWS);
  if (rows.some((row) => typeof row !== "object" || row === null || Array.isArray(row)))
    return null;
  const lines = [
    columns.map(tableCell).join("\t"),
    ...rows.map((row) =>
      columns
        .map((column) =>
          tableCell(
            Object.hasOwn(row as object, column) ? (row as Record<string, unknown>)[column] : null,
          ),
        )
        .join("\t"),
    ),
  ];
  if (data.length > MAXIMUM_TABLE_ROWS)
    lines.push(`[table preview: first ${rows.length} of ${data.length} rows]`);
  else if (
    typeof scientPreview === "object" &&
    scientPreview !== null &&
    (scientPreview as Record<string, unknown>).truncated === true
  )
    // The kernel clips rows, columns or long values alike; which one is not recorded.
    lines.push("[table preview truncated or simplified]");
  return lines.join("\n");
}

type Visual = "figure" | "svg" | "plotly" | "vega-lite" | "widget" | "matlab-figure";

function visualOf(types: ReadonlySet<string>): Visual | null {
  if (RASTER_IMAGE_TYPES.some((type) => types.has(type))) return "figure";
  if (types.has(PLOTLY_TYPE)) return "plotly";
  if ([...types].some((type) => VEGA_LITE_TYPE.test(type))) return "vega-lite";
  if (types.has("image/svg+xml")) return "svg";
  if (types.has(WIDGET_TYPE)) return "widget";
  if (types.has(MATLAB_FIGURE_TYPE)) return "matlab-figure";
  return null;
}

function visualMarker(visual: Visual | "figure-svg", figureNumber: number | null | undefined) {
  switch (visual) {
    case "figure":
      return figureNumber === undefined
        ? "[figure]"
        : figureNumber === null
          ? "[figure, not attached]"
          : `[figure ${figureNumber}]`;
    case "figure-svg":
    case "svg":
      return "[SVG figure]";
    case "plotly":
      return "[Plotly chart]";
    case "vega-lite":
      return "[Vega-Lite chart]";
    case "widget":
      return "[interactive widget; its state now may differ]";
    case "matlab-figure":
      return "[MATLAB figure]";
  }
}

/** The text an agent reads for one display bundle. */
export function displayText(
  representations: ReadonlyArray<AgentRepresentation>,
  figureNumber?: number | null,
): string {
  const byType = new Map<string, string | null>();
  for (const representation of representations)
    if (!byType.has(representation.mediaType))
      byType.set(representation.mediaType, representation.text);
  const read = (type: string) => {
    const value = byType.get(type);
    return value === undefined || value === null ? null : value;
  };
  const rawPlain = read("text/plain");
  const plain = rawPlain === null ? null : clean(rawPlain).replace(/\n+$/u, "");

  const visual = visualOf(new Set(byType.keys()));
  if (visual !== null) {
    const marker = visualMarker(visual, figureNumber);
    const caption = informative(plain) && !FIGURE_REPR.test(plain.trim()) ? plain : null;
    if (caption === null) return marker;
    return caption.includes("\n") ? `${marker}\n${caption}` : `${marker} ${caption}`;
  }

  if (informative(plain)) return plain;
  const opaque = plain === null ? null : opaqueType(plain);
  const markdown = read("text/markdown");
  const latex = read("text/latex");
  // An explicit formula reads as its LaTeX before any Markdown alternative.
  if ((opaque === "Math" || opaque === "Latex") && nonBlank(latex)) return latex.trim();
  if (nonBlank(markdown)) return markdown.replace(/\n+$/u, "");
  if (nonBlank(latex)) return latex.trim();
  const json = read("application/json");
  if (nonBlank(json)) return json.trim();
  const table = read(TABLE_TYPE);
  const tabled = table === null ? null : tableText(table);
  if (tabled !== null) return tabled;
  const html = read("text/html");
  if (nonBlank(html)) {
    const text = htmlText(html);
    if (text !== "") return text;
  }
  // A plain text stored out of line is still named, so the output is never silent.
  const types = [...byType.keys()].filter(
    (type) => type !== "text/plain" || byType.get(type) === null,
  );
  const unreadable = [...byType.entries()].some(([, value]) => value === null);
  const what = [opaque, types.length > 0 ? types.join(", ") : null].filter(Boolean).join("; ");
  if (what === "") return "";
  return unreadable ? `[output not readable here: ${what}]` : `[output: ${what}]`;
}

/** An error as the agent reads it: its traceback, then its cause unless the traceback ends in it. */
export function errorText(error: {
  readonly name: string;
  readonly message: string;
  readonly traceback: ReadonlyArray<string>;
}): { readonly text: string; readonly summary: string } {
  const name = clean(error.name).trim();
  const message = clean(error.message).trim();
  const summary = name && message ? `${name}: ${message}` : name || message || "Error";
  const trace = error.traceback
    .map((frame) => clean(frame).replace(/\n+$/u, ""))
    .filter((frame) => frame.trim() !== "")
    .join("\n");
  if (trace === "") return { text: summary, summary };
  const repeats = trace.split("\n").some((line) => line.trim() === summary);
  return { text: repeats ? trace : `${trace}\n${summary}`, summary };
}

interface Block {
  readonly text: string;
  readonly error?: { readonly summary: string };
  readonly integrity?: true;
}

function blocksOf<Figure>(
  records: ReadonlyArray<AgentOutputRecord<Figure>>,
  figureNumber: ((figure: Figure) => number | null) | undefined,
): Block[] {
  const blocks: Block[] = [];
  let stream: { channel: "stdout" | "stderr"; raw: string } | null = null;
  const flush = () => {
    if (stream === null) return;
    // Join first: a redraw, escape sequence or CRLF can be split across chunks.
    const text = notebookStreamText(stream.raw, clean).replace(/\n+$/u, "");
    if (text.trim() !== "")
      blocks.push({ text: stream.channel === "stderr" ? `[stderr]\n${text}` : text });
    stream = null;
  };
  for (const record of records) {
    if (record._tag === "stream") {
      if (stream !== null && stream.channel !== record.channel) flush();
      stream ??= { channel: record.channel, raw: "" };
      stream.raw += record.text;
      continue;
    }
    flush();
    switch (record._tag) {
      case "display": {
        const number =
          record.figure === null || figureNumber === undefined
            ? undefined
            : figureNumber(record.figure);
        const text = displayText(record.representations, number);
        if (text !== "") blocks.push({ text });
        break;
      }
      case "image": {
        const number =
          record.figure === null || figureNumber === undefined
            ? undefined
            : figureNumber(record.figure);
        blocks.push({
          text: visualMarker(
            record.mediaType === "image/svg+xml" ? "figure-svg" : "figure",
            number,
          ),
        });
        break;
      }
      case "error": {
        const { text, summary } = errorText(record);
        blocks.push({ text, error: { summary } });
        break;
      }
      case "notice":
        blocks.push(
          record.integrity ? { text: record.text, integrity: true } : { text: record.text },
        );
        break;
    }
  }
  flush();
  return blocks;
}

/** The first `length` characters, ending on a line break when one is near, never mid-pair. */
function headOf(text: string, length: number): string {
  if (length >= text.length) return text;
  let end = Math.max(0, Math.min(length, text.length));
  const lineEnd = text.lastIndexOf("\n", end);
  if (lineEnd >= end * 0.8 && lineEnd > 0) end = lineEnd;
  if (end > 0 && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

/** The last `length` characters, starting on a line when one is near, never mid-pair. */
function tailOf(text: string, length: number): string {
  if (length >= text.length) return text;
  let start = Math.max(0, text.length - Math.max(0, length));
  const lineStart = text.indexOf("\n", start);
  if (lineStart !== -1 && lineStart + 1 - start <= length * 0.2) start = lineStart + 1;
  if (start < text.length && isLowSurrogate(text.charCodeAt(start))) start += 1;
  return text.slice(start);
}

const gap = (omitted: number) => `\n[… ${omitted} characters left out …]\n`;

/** A part of the text, [start, end), that a cut must keep. */
export interface KeptRange {
  readonly start: number;
  readonly end: number;
}

/** Moves a range's ends off the middle of a surrogate pair, inward. */
function pairSafe(text: string, range: KeptRange): KeptRange {
  let { start, end } = range;
  if (start > 0 && start < text.length && isLowSurrogate(text.charCodeAt(start))) start += 1;
  if (end > start && end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
  return { start, end: Math.max(start, end) };
}

/**
 * Fits text to a budget: its start, its end and every kept range, with each gap marked. Kept
 * ranges are given in order of importance, most important first; any that do not fit with half the
 * budget are dropped. The result is never longer than the budget.
 */
export function fitText(
  text: string,
  budget: number,
  headShare: number,
  keep: ReadonlyArray<KeptRange> = [],
): string {
  if (text.length <= budget) return text;
  const marker = gap(text.length).length;
  if (budget <= marker) return headOf(text, budget);
  const kept: KeptRange[] = [];
  let keptLength = 0;
  for (const range of keep) {
    const safe = pairSafe(text, range);
    const length = safe.end - safe.start;
    if (length <= 0) continue;
    // Every kept range can add a gap; the start and end keep at least half the budget.
    if (keptLength + length + marker * (kept.length + 2) > budget / 2) continue;
    kept.push(safe);
    keptLength += length;
  }
  const room = budget - keptLength - marker * (kept.length + 1);
  const headLength = headOf(text, Math.floor(room * headShare)).length;
  const tailLength = tailOf(text, room - headLength).length;
  const ranges = [
    { start: 0, end: headLength },
    ...kept,
    { start: text.length - tailLength, end: text.length },
  ]
    .filter((range) => range.end > range.start)
    .toSorted((left, right) => left.start - right.start);
  const merged: KeptRange[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last !== undefined && range.start <= last.end)
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    else merged.push(range);
  }
  let out = "";
  let at = 0;
  for (const range of merged) {
    if (range.start > at) out += gap(range.start - at);
    out += text.slice(range.start, range.end);
    at = range.end;
  }
  if (at < text.length) out += gap(text.length - at);
  return out;
}

/**
 * What a cut keeps of the last failure: all of it when short, else where it happened (the end of
 * the trace before the summary), the start of the summary, and whatever follows the summary.
 */
function errorRanges(block: Block, offset: number): KeptRange[] {
  const { text } = block;
  if (text.length <= PROTECTED_ERROR_CHARACTERS)
    return [{ start: offset, end: offset + text.length }];
  const part = PROTECTED_ERROR_CHARACTERS / 2;
  const summary = block.error?.summary ?? "";
  const at = summary === "" ? -1 : text.lastIndexOf(summary);
  if (at === -1) {
    const tail = tailOf(text, PROTECTED_ERROR_CHARACTERS);
    return [{ start: offset + text.length - tail.length, end: offset + text.length }];
  }
  const summaryEnd = at + summary.length;
  const location = tailOf(text.slice(0, at), part).length;
  const after = tailOf(text.slice(summaryEnd), part).length;
  return [
    { start: offset + at, end: offset + at + Math.min(summary.length, part) },
    { start: offset + at - location, end: offset + at },
    { start: offset + text.length - after, end: offset + text.length },
  ];
}

/** The text an agent reads for one output area: a cell, or a run. */
export function agentOutputText<Figure>(
  records: ReadonlyArray<AgentOutputRecord<Figure>>,
  options: AgentOutputOptions<Figure>,
): AgentOutputText {
  const blocks = blocksOf(records, options.figureNumber);
  const full = blocks.map((block) => block.text).join("\n");
  const lastError = blocks.findLast((block) => block.error !== undefined);
  // The last failure comes first, then integrity notices from the latest back.
  // Each kind of notice once before any repeat, so many of one kind crowd out no other.
  const keep: KeptRange[] = [];
  const firsts: KeptRange[] = [];
  const repeats: KeptRange[] = [];
  const kinds = new Set<string>();
  let offset = 0;
  for (const block of blocks.toReversed()) offset += block.text.length + 1;
  for (const block of blocks.toReversed()) {
    offset -= block.text.length + 1;
    if (block === lastError) keep.push(...errorRanges(block, offset));
    else if (block.integrity) {
      const range = {
        start: offset,
        end: offset + Math.min(block.text.length, PROTECTED_NOTICE_CHARACTERS),
      };
      const kind = block.text.replace(/[:;].*$/su, "");
      (kinds.has(kind) ? repeats : firsts).push(range);
      kinds.add(kind);
    }
  }
  const summary =
    lastError?.error?.summary ??
    blocks
      .find((block) => block.text.trim() !== "")
      ?.text.trim()
      .split("\n")[0] ??
    "";
  return {
    text: fitText(full, options.budget, options.headShare, [...keep, ...firsts, ...repeats]),
    summary,
    failed: lastError !== undefined,
  };
}
