import { type JSONContent } from "../nodes";
import { latexWithoutComments, maskLatexSource } from "../latexSourceSyntax";
import { editableTableCell, fieldRange, commandFullRange } from "./fields";
import { exactMetadataSource, parseDeluxeTable, parseTablePreview } from "./tables";
import {
  LATEX_LITERAL_BLOCK_ENVIRONMENTS,
  latexLiteralObject,
  latexLiteralFileInput,
  latexLiteralBlockState,
  latexVerbatimPresentation,
  latexListingPresentation,
} from "../latexLiteral";
import { latexColorCss, latexDocumentColors } from "../latexColorBoxes";
import {
  bibliographyItems,
  bibliographyLabels,
  isBibliographyLayout,
  maskAddresses,
} from "./bibliography";
import { metadataText, plainInlineText, parseInline, latexTableInlineContent } from "./inline";
import { closingBrace, optionalArgumentRange } from "./syntax";
import { latexBlockSwitchNode } from "../latexBlockSwitches";
import { type LatexVisualSetup } from "./model";
import { visualSetup } from "./setup";
import { parseDocumentFrontMatter, parseLetterLine } from "./frontMatter";
import { parseTikzPreview, parseFigureLayout, parseFigurePreview } from "./figures";

function parseDescriptionPreview(source: string): JSONContent | null {
  const opening = /^\\begin\{description\}(?:\[([^\]]*)\])?/u.exec(source);
  const ending = source.lastIndexOf("\\end{description}");
  if (!opening || ending < opening[0].length) return null;
  const bodyFrom = opening[0].length;
  const body = source.slice(bodyFrom, ending);
  const item = /\\item\s*\[([^\]]*)\]/gu;
  // A commented-out \item is part of the previous item's source, never an item.
  const matches = [...latexWithoutComments(body).matchAll(item)];
  if (matches.length === 0 || matches.length > 100) return null;
  if (latexWithoutComments(body.slice(0, matches[0]!.index)).trim()) return null;
  let editable = true;
  const originalItems = matches.map((match, index) => {
    const itemFrom = match.index!;
    const itemTo = index + 1 < matches.length ? matches[index + 1]!.index! : body.length;
    const raw = body.slice(itemFrom, itemTo);
    const labelStart = match[0].indexOf("[") + 1;
    const labelSource = raw.slice(labelStart, labelStart + match[1]!.length);
    const label = editableTableCell(labelSource, labelStart);
    const bodyStart = match[0].length;
    const itemBody = editableTableCell(raw.slice(bodyStart), bodyStart);
    if (!label || !itemBody) editable = false;
    return {
      id: `description-${index}`,
      raw,
      label: label?.display ?? exactMetadataSource(labelSource),
      body: itemBody?.display ?? exactMetadataSource(raw.slice(bodyStart)),
      labelFrom: label?.from ?? 0,
      labelTo: label?.to ?? 0,
      bodyFrom: itemBody?.from ?? 0,
      bodyTo: itemBody?.to ?? 0,
    };
  });
  const items = originalItems.map(({ label, body: itemBody }) => ({
    label,
    body: itemBody,
  }));
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "description",
      raw: source,
      items,
      itemIds: originalItems.map((entry) => entry.id),
      caption: null,
      rows: null,
      descriptionStyle: /(?:^|,)\s*style\s*=\s*nextline(?:\s*,|$)/u.test(opening[1] ?? "")
        ? "nextline"
        : "standard",
      descriptionLeftMargin:
        /(?:^|,)\s*leftmargin\s*=\s*((?:\d+(?:\.\d*)?|\.\d+)\s*(?:in|cm|mm|pt|em))(?:\s*,|$)/u
          .exec(opening[1] ?? "")?.[1]
          ?.replace(/\s+/gu, "") ?? null,
      editable,
      sourceMeta: {
        head: source.slice(0, bodyFrom + matches[0]!.index!),
        tail: source.slice(ending),
        originalItems,
      },
    },
  };
}

export const SIMPLE_LAYOUT_ENVIRONMENTS = new Set([
  "quotation",
  "verse",
  "alltt",
  ...LATEX_LITERAL_BLOCK_ENVIRONMENTS,
  "flushleft",
  "flushright",
]);

/** A caption the text mapper cannot edit stays visible as its source, locked. */
export function listingCaption(
  source: string,
  option: NonNullable<ReturnType<typeof latexLiteralObject>>["caption"],
) {
  const field = option
    ? editableTableCell(source.slice(option.from, option.to), option.from)
    : null;
  return { field, locked: option !== undefined && field === null };
}

function parseSimpleLayout(source: string, preamble: string): JSONContent | null {
  const file = latexLiteralFileInput(source);
  if (file?.end === source.length) {
    const fileCaption = file.caption && metadataText(file.caption.value);
    return {
      type: "latexRichPreview",
      attrs: {
        kind: "simple",
        environment: file.command,
        body: "",
        // A caption numbers the listing even when only its source can be shown.
        caption: file.caption ? (fileCaption ?? file.caption.value) : null,
        label: file.label?.value ?? null,
        raw: source,
        // Locked: no field edits it and serialization returns the source unchanged.
        editable: true,
        sourceMeta: {
          literal: true,
          file: { path: file.path, language: file.language },
          ...(file.optionsUnread ? { captionUnknown: true } : {}),
        },
      },
    };
  }
  const opening = /^\\begin\{([^}]+)\}/u.exec(source);
  const literal = opening?.[1] === "listing" ? latexLiteralObject(source) : null;
  const environment = literal?.environment ?? opening?.[1] ?? "";
  if (!opening || !SIMPLE_LAYOUT_ENVIRONMENTS.has(environment)) return null;
  const closing = `\\end{${opening[1]}}`;
  if (!source.endsWith(closing)) return null;
  if (LATEX_LITERAL_BLOCK_ENVIRONMENTS.has(environment)) {
    const range = literal ?? latexLiteralObject(source);
    if (!range) return null;
    // Code in which TeX is active, or whose settings cannot be read, is shown but locked.
    const state = latexLiteralBlockState(
      environment,
      range.options,
      range.language?.value ?? "",
      source,
    );
    if (state === "source") return null;
    const codeLocked = state === "locked";
    const presentation =
      environment === "minted" || environment.startsWith("Verbatim")
        ? {
            ...latexVerbatimPresentation(range.options, range.language?.value ?? ""),
            captionPosition: range.float?.captionFirst ? "t" : "b",
          }
        : ["lstlisting", "tcblisting"].includes(environment)
          ? latexListingPresentation(preamble, range.options)
          : null;
    if (["lstlisting", "tcblisting"].includes(environment) && !presentation) return null;
    const boxTitle = range.boxTitle ? metadataText(range.boxTitle.value) : "";
    if (
      boxTitle === null ||
      (range.box &&
        ![range.box.layout.colback, range.box.layout.colframe, range.box.layout.coltitle].every(
          (color) => latexColorCss(color, latexDocumentColors(preamble)),
        ))
    )
      return null;
    const { field: caption, locked: captionLocked } = listingCaption(source, range.caption);
    return {
      type: "latexRichPreview",
      attrs: {
        kind: "simple",
        environment,
        body: source.slice(range.bodyFrom, range.bodyTo),
        title: boxTitle,
        caption: caption?.display ?? range.caption?.value ?? null,
        label: range.label?.value ?? null,
        raw: source,
        editable: true,
        sourceMeta: {
          literal: true,
          ...(range.float ? { float: true } : {}),
          ...(captionLocked ? { captionLocked: true } : {}),
          ...(codeLocked ? { codeLocked: true } : {}),
          boxLayout: range.box?.layout ?? null,
          listingPresentation: presentation,
          captionRange: caption ? fieldRange(caption) : null,
        },
      },
    };
  }
  const interior = source
    .slice(opening[0].length, -closing.length)
    .replace(/^\r?\n/u, "")
    .replace(/\r?\n$/u, "");
  const text =
    environment === "alltt"
      ? interior
      : plainInlineText(
          interior
            .trim()
            .replace(/\\par\b/gu, "\n\n")
            .replace(/\\\\\s*\r?\n/gu, "\n"),
        );
  const editable = text !== null;
  const body = text ?? exactMetadataSource(interior);
  return {
    type: "latexRichPreview",
    attrs: { kind: "simple", environment, body, raw: source, editable },
  };
}

function parsePartPreview(source: string): JSONContent | null {
  const opening = /^\\part(\*)?\{/u.exec(source);
  if (!opening) return null;
  const close = closingBrace(source, opening[0].length - 1);
  if (close === null) return null;
  const label = /^\s*\\label\{([^{}\\%\s]+)\}$/u.exec(source.slice(close + 1).trim());
  if (source.slice(close + 1).trim() && !label) return null;
  const inline = parseInline(source.slice(opening[0].length, close));
  const editable =
    inline !== null && inline.every((node) => node.type === "text" && !node.marks?.length);
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "part",
      title: editable
        ? inline!.map((node) => node.text ?? "").join("")
        : exactMetadataSource(source),
      unnumbered: Boolean(opening[1]),
      label: label?.[1] ?? "",
      raw: source,
      editable,
    },
  };
}

export interface BibliographyEntry {
  key: string;
  customLabel: boolean;
  displayLabel: string | null;
  body: string;
  source: string;
  bodyFrom: number;
  bodyTo: number;
  editable: boolean;
}

// The list is one block, so its size is bounded by the source a block can project.
const MAX_BIBLIOGRAPHY_ENTRIES = 1000;

export function parseBibliographyPreview(
  source: string,
  setup?: LatexVisualSetup,
): JSONContent | null {
  const biblatex = /^\\printbibliography(?![A-Za-z@])\s*$/u.test(source);
  if (
    biblatex ||
    /^(?:\\bibliographystyle\s*\{[^{}]+\}\s*)?\\bibliography\s*\{[^{}]+\}\s*$/u.test(source)
  )
    return {
      type: "latexRichPreview",
      attrs: {
        kind: "bibliography",
        raw: source,
        items: [],
        editable: true,
        // Biblatex uses linked metadata rather than a compiled thebibliography list.
        sourceMeta: { externalBibliography: true, ...(biblatex ? { biblatex: true } : {}) },
      },
    };
  const opening =
    /^\\begin\{thebibliography\}\s*\{((?:[^{}\\%]|\\[^{}%]|\{(?:[^{}\\%]|\\[^{}%]|\{[^{}\\%]*\})*\})*)\}/u.exec(
      source,
    );
  const closing = "\\end{thebibliography}";
  if (!opening || !source.endsWith(closing)) return null;
  const body = source.slice(opening[0].length, -closing.length);
  // Comments are kept as written: they never hide an entry or start one.
  const masked = maskLatexSource(maskAddresses(body));
  const items = bibliographyItems(masked);
  if (!items || items.length > MAX_BIBLIOGRAPHY_ENTRIES) return null;
  const firstEntry = items[0]?.from ?? body.length;
  const printLabel = bibliographyLabels(setup);
  const entries: BibliographyEntry[] = items.map((item, index) => {
    const end = items[index + 1]?.from ?? body.length;
    const text = masked.slice(item.bodyFrom, end);
    // An entry's text: leading spacing and trailing spacing or comment lines stay as they are.
    const printed = text.trimEnd();
    // The space a final `\\` escapes is text, so it stays with its backslash.
    const control =
      /\\*$/u.exec(printed)![0].length % 2
        ? /^(?:\r\n|\s)?/u.exec(text.slice(printed.length))![0]
        : "";
    const from = item.bodyFrom + text.length - text.trimStart().length;
    const to = Math.max(from, item.bodyFrom + printed.length + control.length);
    const raw = body.slice(from, to);
    const displayLabel = printLabel(
      item.label,
      index,
      masked.slice(items[index - 1]?.bodyFrom ?? 0, item.from),
    );
    return {
      key: item.key,
      customLabel: item.label !== undefined,
      displayLabel,
      body: raw,
      source: body.slice(item.from, end),
      bodyFrom: from - item.from,
      bodyTo: to - item.from,
      // A comment inside an entry's text, or content its field cannot hold, keeps it locked.
      editable: latexInlineFieldContent(raw) !== null && displayLabel !== null,
    };
  });
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "bibliography",
      raw: source,
      items: entries.map((entry) => ({ label: entry.key, body: entry.body })),
      widestLabel: opening[1],
      editable: isBibliographyLayout(masked.slice(0, firstEntry)),
      sourceMeta: {
        bibliographySource: true,
        header: source.slice(0, opening[0].length) + body.slice(0, firstEntry),
        entries,
      },
    },
  };
}

export const SCIENTIFIC_ENVIRONMENTS = new Set([
  "abstract",
  "theorem",
  "lemma",
  "proposition",
  "corollary",
  "claim",
  "definition",
  "example",
  "remark",
  "remarks",
  "proof",
]);

function parseScientificEnvironment(source: string): JSONContent | null {
  const opening = /^\\begin\{([A-Za-z*]+)\}/u.exec(source);
  const environment = opening?.[1] ?? "";
  if (!opening || !SCIENTIFIC_ENVIRONMENTS.has(environment)) return null;
  const titleRange = optionalArgumentRange(source, opening[0].length);
  const openingTo = titleRange?.end ?? opening[0].length;
  const endingSource = `\\end{${environment}}`;
  const endingFrom = source.lastIndexOf(endingSource);
  if (endingFrom < openingTo) return null;
  const interior = source.slice(openingTo, endingFrom);
  const labelCommand = commandFullRange(interior, "label");
  const bodySource = labelCommand
    ? interior.slice(0, labelCommand.from) +
      " ".repeat(labelCommand.to - labelCommand.from) +
      interior.slice(labelCommand.to)
    : interior;
  const body = editableTableCell(bodySource, openingTo);
  const title = titleRange ? editableTableCell(titleRange.source, titleRange.from) : null;
  const label = labelCommand
    ? editableTableCell(labelCommand.argument.source, openingTo + labelCommand.argument.from)
    : null;
  const editable =
    body !== null &&
    (titleRange === null || title !== null) &&
    (labelCommand === null || label !== null) &&
    !(
      body &&
      labelCommand &&
      body.from < openingTo + labelCommand.to &&
      body.to > openingTo + labelCommand.from
    ) &&
    !/\\[A-Za-z]+/u.test(
      bodySource.replace(/\\(?:textbackslash|textasciitilde|textasciicircum)\{\}/gu, ""),
    );
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "scientific",
      raw: source,
      environment,
      title: title?.display ?? exactMetadataSource(titleRange?.source ?? ""),
      body: body?.display ?? exactMetadataSource(bodySource),
      label: label?.display ?? exactMetadataSource(labelCommand?.argument.source ?? ""),
      editable,
      sourceMeta: editable
        ? {
            originalEnvironment: environment,
            openingTo,
            endingFrom,
            titleRange: title ? fieldRange(title) : null,
            bodyRange: body ? fieldRange(body) : null,
            labelCommandRange: labelCommand
              ? {
                  from: openingTo + labelCommand.from,
                  to: openingTo + labelCommand.to,
                  argumentFrom: openingTo + labelCommand.argument.from,
                  argumentTo: openingTo + labelCommand.argument.to,
                  original: label?.display ?? "",
                }
              : null,
          }
        : null,
    },
  };
}

/**
 * A `comment` environment (comment or verbatim package) prints nothing: a small protected
 * piece. One the preamble makes print, or defines itself, stays source.
 */
function parseCommentEnvironment(source: string, setup: LatexVisualSetup): JSONContent | null {
  const { loaded, preamble } = setup.math.packages;
  if (!loaded.has("comment") && !loaded.has("verbatim")) return null;
  // Opening on a line of its own; the close on one too unless verbatim.sty alone reads it,
  // which also discards the rest of the closing line.
  const verbatimOnly = !loaded.has("comment");
  if (
    !new RegExp(
      `^\\\\begin\\{comment\\}[\\t ]*\\r?\\n(?:[^]*${verbatimOnly ? "" : "\\n"})?\\\\end\\{comment\\}${verbatimOnly ? "[^\\n]*" : "[\\t ]*"}$`,
      "u",
    ).test(source)
  )
    return null;
  if (
    /\\(?:includecomment|specialcomment|processcomment|(?:re)?newenvironment\s*\{comment\})/u.test(
      preamble,
    )
  )
    return null;
  // The body is read verbatim: another \end{comment} in it ends it early under verbatim.sty.
  if (
    verbatimOnly
      ? source.indexOf("\\end{comment}") < source.lastIndexOf("\n")
      : source.indexOf("\\end{comment}") !== source.trimEnd().length - "\\end{comment}".length
  )
    return null;
  return latexBlockSwitchNode(source);
}

export function parseRichPreview(
  source: string,
  documentSource: string,
  setup = visualSetup(documentSource),
): JSONContent | null {
  return (
    parseCommentEnvironment(source, setup) ??
    parseDocumentFrontMatter(source, documentSource, setup.math.packages.preamble) ??
    parseLetterLine(source, setup) ??
    parsePartPreview(source) ??
    parseSimpleLayout(source, setup.math.packages.preamble) ??
    parseBibliographyPreview(source, setup) ??
    parseDescriptionPreview(source) ??
    parseDeluxeTable(source, setup) ??
    parseTablePreview(source, setup) ??
    parseTikzPreview(source, setup) ??
    parseFigureLayout(source, setup) ??
    parseFigurePreview(source, setup) ??
    parseScientificEnvironment(source)
  );
}

/**
 * A table cell or caption after an edit: only the edited bytes of its authored source change.
 * Null when that cannot be done without modernizing legacy font groups.
 */
/** Whitespace at the edges of a field's source; a control space `\\ ` is text. */
export function sourceEdges(source: string) {
  const lead = /^\s+/u.exec(source)?.[0] ?? "";
  let trail = lead.length < source.length ? (/\s+$/u.exec(source)?.[0] ?? "") : "";
  if (/\\*$/u.exec(source.slice(0, source.length - trail.length))![0].length % 2 === 1) trail = "";
  return { lead, trail };
}

/** Drops the one space each source edge shows, where the content still shows it. */
export function withoutEdgeSpaces(
  content: readonly JSONContent[],
  lead: boolean,
  trail: boolean,
): JSONContent[] {
  const result = [...content];
  const first = result[0];
  if (lead && first?.type === "text" && !first.marks?.length && first.text?.startsWith(" "))
    result[0] = { ...first, text: first.text.slice(1) };
  const end = result.at(-1);
  if (trail && end?.type === "text" && !end.marks?.length && end.text?.endsWith(" "))
    result[result.length - 1] = { ...end, text: end.text.slice(0, -1) };
  return result.filter((node) => node.type !== "text" || node.text);
}

/**
 * A field's content as typed: a line break or spaces at either edge of its
 * source show as nothing, as they do in a paragraph.
 */
export function latexInlineFieldContent(source: string): JSONContent[] | null {
  const content = latexTableInlineContent(source);
  const { lead, trail } = sourceEdges(source);
  return content && withoutEdgeSpaces(content, Boolean(lead), Boolean(trail));
}
