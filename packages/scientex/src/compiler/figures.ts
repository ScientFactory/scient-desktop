import type { Artwork } from "../objects";
import { latexGraphicsOptions, latexGraphicsLength } from "../latexGraphics";
import {
  type FieldRange,
  fieldRange,
  editableTableCell,
  labelKeyCell,
  commandFullRange,
} from "./fields";
import { latexLengthInches } from "../latexVisualLayout";
import { isLatexTikz, latexTikzEnd } from "../latexTikz";
import { structuredBlockLimit, type LatexVisualSetup } from "./model";
import {
  trimSourceRange,
  requiredArgument,
  optionalArgumentRange,
  closingBrace,
  withoutVisualComments,
} from "./syntax";
import { graphicsPathCell, documentDefines } from "./inline";
import { safeLatexLabel, exactMetadataSource } from "./tables";
import { type JSONContent } from "../nodes";
import { latexWithoutComments, latexSourceCommands } from "../latexSourceSyntax";
import { preambleLiteralDefinitions } from "./macros";

/** The width as the options parser reads it: spaces beside `=` and the value trimmed. */
function graphicsWidth(options: string): string {
  return latexGraphicsOptions(options)?.width ?? "";
}

export interface LatexFigureArtwork extends Artwork {
  tikz?: boolean;
  graphicsOptions?: string;
  path: string | null;
  textRange: FieldRange;
}

export interface LatexFigurePanel extends LatexFigureArtwork {
  panelWidth: string | null;
  subfigure: boolean;
  rowBreakBefore?: boolean;
  alignment?: string;
  captionRange: FieldRange | null;
  labelRange: FieldRange | null;
}

function figureLength(source: string): string | null {
  const relative = /^((?:\d+(?:\.\d*)?|\.\d+)?)\s*\\(?:linewidth|textwidth|columnwidth)$/u.exec(
    source.trim(),
  );
  if (relative) {
    const factor = Number(relative[1] || "1");
    return factor > 0 && factor <= 1 ? `${factor * 100}%` : null;
  }
  const inches = latexLengthInches(source);
  return inches !== null && inches > 0 && inches <= 30 ? `${inches}in` : null;
}

function parseFigureArtwork(
  source: string,
  from: number,
  to: number,
  setup: LatexVisualSetup,
  depth = 0,
  parameter = false,
): LatexFigureArtwork | null {
  if (depth > 8) return null;
  [from, to] = trimSourceRange(source, from, to);
  const raw = source.slice(from, to);
  if (isLatexTikz(raw))
    return {
      tikz: true,
      frame: false,
      width: null,
      height: null,
      vertical: "center",
      angle: 0,
      path: null,
      textRange: { from, to, original: raw },
    };
  const command = /^\\([A-Za-z]+)\b/u.exec(raw);
  if (command?.[1] === "rotatebox") {
    const angle = requiredArgument(source, from + command[0].length);
    const body = angle && requiredArgument(source, angle.next);
    if (
      !angle ||
      !body ||
      body.next > to ||
      source.slice(body.next, to).trim() ||
      !/^-?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(angle.source)
    )
      return null;
    const value = Number(angle.source);
    if (Math.abs(value) > 360) return null;
    const artwork = parseFigureArtwork(source, body.from, body.to, setup, depth + 1, parameter);
    return artwork ? { ...artwork, angle: artwork.angle + value } : null;
  }
  if (command?.[1] === "fbox") {
    const body = requiredArgument(source, from + command[0].length);
    if (!body || body.next > to || source.slice(body.next, to).trim()) return null;
    const artwork = parseFigureArtwork(source, body.from, body.to, setup, depth + 1, parameter);
    return artwork && !artwork.frame ? { ...artwork, frame: true } : null;
  }
  if (command?.[1] === "parbox") {
    const position = optionalArgumentRange(source, from + command[0].length);
    const height = position && optionalArgumentRange(source, position.end);
    const innerPosition = height && optionalArgumentRange(source, height.end);
    const width = innerPosition && requiredArgument(source, innerPosition.end);
    const body = width && requiredArgument(source, width.next);
    if (
      !position ||
      !height ||
      !innerPosition ||
      !width ||
      !body ||
      body.next > to ||
      position.source !== "c" ||
      innerPosition.source !== "c" ||
      source.slice(body.next, to).trim()
    )
      return null;
    const cssWidth = figureLength(width.source);
    const cssHeight = figureLength(height.source);
    if (!cssWidth || !cssHeight || cssHeight.endsWith("%")) return null;
    const centering = /^\s*\\centering\b\s*/u.exec(body.source);
    if (!centering) return null;
    const artwork = parseFigureArtwork(
      source,
      body.from + centering[0].length,
      body.to,
      setup,
      depth + 1,
      parameter,
    );
    return artwork ? { ...artwork, width: cssWidth, height: cssHeight, vertical: "center" } : null;
  }
  if (command?.[1] === "includegraphics") {
    const option = optionalArgumentRange(source, from + command[0].length);
    const path = requiredArgument(source, option?.end ?? from + command[0].length);
    const graphics = latexGraphicsOptions(option?.source ?? "");
    if (!path || path.next > to || source.slice(path.next, to).trim() || !graphics) return null;
    const value = graphicsPathCell(path.source, path.from);
    if (!value) return null;
    return {
      frame: false,
      width: graphics.width ? latexGraphicsLength(graphics.width) : null,
      graphicsOptions: option?.source ?? "",
      height: null,
      vertical: "center",
      angle: graphics.angle,
      path: value.display,
      textRange: fieldRange(value),
    };
  }
  if (command && Object.hasOwn(setup.math.macros, command[1]!)) {
    const macro = setup.math.macros[command[1]!]!;
    const argument = requiredArgument(source, from + command[0].length);
    if (
      parameter ||
      macro.args !== 1 ||
      !argument ||
      argument.next > to ||
      source.slice(argument.next, to).trim()
    )
      return null;
    const template = parseFigureArtwork(macro.def, 0, macro.def.length, setup, depth + 1, true);
    const body = editableTableCell(argument.source, argument.from);
    if (!template || template.textRange.original !== "#1" || template.path !== null || !body)
      return null;
    return { ...template, textRange: fieldRange(body) };
  }
  let height: string | null = null;
  const rule = /^\\rule\s*\{\s*0(?:\.0+)?(?:pt|mm|cm|in)\s*\}\s*\{([^{}]+)\}\s*/u.exec(raw);
  if (rule) {
    height = figureLength(rule[1]!);
    if (!height || height.endsWith("%")) return null;
    from += rule[0].length;
    const ending = /\s*\\rule\s*\{\s*0(?:\.0+)?(?:pt|mm|cm|in)\s*\}\s*\{([^{}]+)\}\s*$/u.exec(
      source.slice(from, to),
    );
    if (ending) {
      if (figureLength(ending[1]!) !== height) return null;
      to = from + ending.index;
    }
  }
  const body =
    parameter && source.slice(from, to).trim() === "#1"
      ? { display: "#1", from, to }
      : editableTableCell(source.slice(from, to), from);
  if (!body) return null;
  return {
    frame: false,
    width: null,
    height,
    vertical: height ? "bottom" : "center",
    angle: 0,
    path: null,
    textRange: fieldRange(body),
  };
}

/** An argument kept as its exact bytes, for a caption no plain field can hold. */
function sourceField(argument: { source: string; from: number }, offset = 0): FieldRange {
  const from = offset + argument.from;
  return { from, to: from + argument.source.length, original: argument.source };
}

function figureField(name: string, argument: { source: string; from: number }, offset = 0) {
  const cell =
    name === "label"
      ? labelKeyCell(argument.source, offset + argument.from)
      : editableTableCell(argument.source, offset + argument.from);
  if (!cell || (name === "label" && safeLatexLabel(cell.display) === null)) return null;
  return fieldRange(cell);
}

/**
 * Boxes and panels are a bounded source projection, never arbitrary TeX execution.
 * The document model edits captions as plain text and refuses any other. A reader that
 * parses each caption from its source passes `sourceCaptions` to accept those too.
 */
export function parseFigureLayout(
  source: string,
  setup: LatexVisualSetup,
  { sourceCaptions = false }: { sourceCaptions?: boolean } = {},
): JSONContent | null {
  const opening = /^\\begin\{(figure\*?)\}(?:\[[^\]]*\])?/u.exec(source);
  if (!opening || source.length > structuredBlockLimit) return null;
  const ending = `\\end{${opening[1]}}`;
  const end = source.lastIndexOf(ending);
  if (end < opening[0].length || source.slice(end + ending.length).trim()) return null;
  const panels: LatexFigurePanel[] = [];
  let spreadPanels = false;
  let pendingRowBreak = false;
  const items: { body: string; path: string; caption: string; label: string }[] = [];
  const outer: {
    captionLocked?: boolean;
    captionRange: LatexFigurePanel["captionRange"];
    labelRange: LatexFigurePanel["labelRange"];
  } = { captionRange: null, labelRange: null };
  const parsePanel = (from: number, to: number, panelWidth: string | null, subfigure: boolean) => {
    let cursor = from;
    const centered = /^\s*\\centering\b\s*/u.exec(source.slice(cursor, to));
    if (centered) cursor += centered[0].length;
    const pictureEnd = latexTikzEnd(source.slice(cursor, to));
    const tailStart = pictureEnd === null ? cursor : cursor + pictureEnd;
    const captionAt = source.slice(tailStart, to).search(/\\caption\b/u);
    const labelAt = source.slice(tailStart, to).search(/\\label\b/u);
    const contentTo = Math.min(
      to,
      captionAt < 0 ? to : tailStart + captionAt,
      labelAt < 0 ? to : tailStart + labelAt,
    );
    const artwork = parseFigureArtwork(source, cursor, contentTo, setup);
    if (!artwork) return false;
    let caption: LatexFigurePanel["captionRange"] = null;
    let label: LatexFigurePanel["labelRange"] = null;
    cursor = contentTo;
    while (cursor < to) {
      cursor += /^\s*/u.exec(source.slice(cursor, to))![0].length;
      if (cursor === to) break;
      const command = /^\\(caption|label)\b/u.exec(source.slice(cursor, to));
      const argument = command && requiredArgument(source, cursor + command[0].length);
      if (!command || !argument || argument.next > to) return false;
      const range =
        figureField(command[1]!, argument) ??
        (sourceCaptions && command[1] === "caption" ? sourceField(argument) : null);
      if (!range) return false;
      if (command[1] === "caption") {
        if (caption) return false;
        caption = range;
      } else {
        if (label) return false;
        label = range;
      }
      cursor = argument.next;
    }
    panels.push({
      ...artwork,
      panelWidth,
      subfigure,
      rowBreakBefore: pendingRowBreak,
      captionRange: subfigure ? caption : null,
      labelRange: subfigure ? label : null,
    });
    pendingRowBreak = false;
    items.push({
      body: artwork.path === null ? artwork.textRange.original : "",
      path: artwork.path ?? "",
      caption: subfigure ? (caption?.original ?? "") : "",
      label: subfigure ? (label?.original ?? "") : "",
    });
    if (!subfigure) {
      outer.captionRange = caption;
      outer.labelRange = label;
    }
    return true;
  };
  let cursor = opening[0].length;
  cursor += /^\s*(?:\\centering\b\s*)?/u.exec(source.slice(cursor, end))![0].length;
  // A pair of fixed half-width images can use the same panel editor.
  // Only the two path arguments belong to the call, never the layout.
  const pair = /^\\([A-Za-z]+)\s*\{/u.exec(source.slice(cursor, end));
  const definition =
    pair && !["begin", "includegraphics"].includes(pair[1]!)
      ? preambleLiteralDefinitions(setup).get(pair[1]!)
      : null;
  const paired =
    pair &&
    definition?.args === 2 &&
    /^\\begin\{center\}\s*\\includegraphics\[width=0?\.5\\textwidth\]\{#1\}\s*\\includegraphics\[width=0?\.5\\textwidth\]\{#2\}\s*\\end\{center\}$/u.test(
      latexWithoutComments(definition.body).trim(),
    );
  if (paired) {
    if (["includegraphics", "center", "endcenter"].some((name) => documentDefines(name, setup)))
      return null;
    cursor += pair[0].length - 1;
    for (let i = 0; i < 2; i++) {
      const arg = requiredArgument(source, cursor);
      if (!arg) return null;
      const path = graphicsPathCell(arg.source, arg.from);
      if (!path) return null;
      panels.push({
        frame: false,
        width: "100%",
        height: null,
        vertical: "center",
        angle: 0,
        path: path.display,
        panelWidth: "50%",
        subfigure: false,
        captionRange: null,
        labelRange: null,
        textRange: { from: path.from, to: path.to, original: path.display },
      });
      items.push({ body: "", path: path.display, caption: "", label: "" });
      cursor = arg.next;
    }
  }
  if (paired || source.startsWith("\\begin{subfigure}", cursor)) {
    while (!paired && source.startsWith("\\begin{subfigure}", cursor)) {
      if (panels.length >= 26) return null;
      const alignment = optionalArgumentRange(source, cursor + "\\begin{subfigure}".length);
      if (alignment && !["t", "c", "b"].includes(alignment.source.trim())) return null;
      const width = requiredArgument(
        source,
        alignment?.end ?? cursor + "\\begin{subfigure}".length,
      );
      const closing = source.indexOf("\\end{subfigure}", width?.next ?? cursor);
      const cssWidth = width && figureLength(width.source);
      if (
        !width ||
        !cssWidth ||
        closing < width.next ||
        !parsePanel(width.next, closing, cssWidth, true)
      )
        return null;
      panels[panels.length - 1]!.alignment = alignment?.source.trim() ?? "c";
      cursor = closing + "\\end{subfigure}".length;
      const separator = /^(?:\s|\\(?:hfill|par|smallskip|medskip|bigskip)\b)*/u.exec(
        source.slice(cursor, end),
      )![0];
      spreadPanels ||= separator.includes("\\hfill");
      cursor += separator.length;
      if (/\\par\b/u.test(separator) && source.startsWith("\\begin{subfigure}", cursor)) {
        // The next parsePanel call appends here.
        pendingRowBreak = true;
      }
    }
    const tail = source.slice(cursor, end);
    const commands = latexSourceCommands(tail);
    const caption = commandFullRange(tail, "caption", commands);
    const label = commandFullRange(tail, "label", commands);
    let residual = tail;
    for (const range of [caption, label]
      .filter((range) => range !== null)
      .sort((a, b) => b.from - a.from))
      residual = residual.slice(0, range.from) + residual.slice(range.to);
    if (residual.trim()) return null;
    for (const [name, range] of [
      ["caption", caption],
      ["label", label],
    ] as const) {
      if (!range) continue;
      const cell = editableTableCell(range.argument.source, cursor + range.argument.from);
      if ((paired || sourceCaptions) && !cell && name === "caption") {
        outer.captionRange = sourceField(range.argument, cursor);
        outer.captionLocked = true;
        continue;
      }
      // A subreference is derived, never a writable substring of a plain
      // caption. Retain the complete outer argument and bind only the
      // simple panel captions. More complex constructs stay in Source.
      if (
        !cell &&
        name === "caption" &&
        panels.length > 0 &&
        panels.every((panel) => panel.tikz) &&
        /\\subref\{[A-Za-z0-9:._-]+\}/u.test(range.argument.source) &&
        !/[\\{}%$#&^_]/u.test(range.argument.source.replace(/\\subref\{[A-Za-z0-9:._-]+\}/gu, ""))
      ) {
        outer.captionRange = sourceField(range.argument, cursor);
        outer.captionLocked = true;
        continue;
      }
      if (!cell || (name === "label" && safeLatexLabel(cell.display) === null)) return null;
      const value = { from: cell.from, to: cell.to, original: cell.display };
      if (name === "caption") outer.captionRange = value;
      else outer.labelRange = value;
    }
  } else {
    if (!parsePanel(cursor, end, null, false)) return null;
    // Ordinary image figures retain their existing path/width/placement controls.
    if (panels[0]!.path !== null && !panels[0]!.frame && panels[0]!.angle === 0) return null;
  }
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "figureLayout",
      raw: source,
      items,
      caption: outer.captionRange?.original ?? "",
      label: outer.labelRange?.original ?? "",
      editable: true,
      sourceMeta: { panels, spreadPanels, ...(paired ? { pairedImages: true } : {}), ...outer },
    },
  };
}

/** Only the plain lead is a field. Never serialize a resolved panel
 * letter back over the source reference or absorb its nonbreaking space. */
export function panelCaptionParts(value: string) {
  const match = /^([^\\{}%$#&^_~\r\n]+?)([ ~]*\\subref\{[A-Za-z0-9:._-]+\}[.,;:!?]?)$/u.exec(value);
  return match && match[1]!.trim() === match[1] ? { lead: match[1]!, tail: match[2]! } : null;
}

/**
 * Every live caption's own bytes. Model fields hold decoded text (a tie is U+00A0, a
 * line break a space), so their value never addresses the source. Line breaks beside
 * the braces stay outside the range; a space on the caption's line belongs to it, or
 * one typed at the end would be lost.
 */
export function figureCaptionRanges(source: string): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = [];
  for (const command of latexSourceCommands(source)) {
    const argument = commandFullRange(source, "caption", [command])?.argument;
    if (!argument) continue;
    const from = argument.from + (/^[ \t]*\r?\n\s*/u.exec(argument.source)?.[0].length ?? 0);
    const tail = /\r?\n\s*$/u.exec(source.slice(from, argument.to))?.[0].length ?? 0;
    ranges.push({ from, to: argument.to - tail });
  }
  return ranges;
}

/**
 * Panels whose captions contain math, references or citations. The document model holds only
 * plain captions and leaves the figure raw, with this same bounded structure. A figure it
 * left raw because TeX syntax or a definition changed stays source.
 */
export function readRawFigureLayout(
  node: JSONContent,
  source: string,
  setup: LatexVisualSetup,
): JSONContent | null {
  if (!node.attrs?.sourceFigure) return null;
  const layout = parseFigureLayout(source, setup, { sourceCaptions: true });
  const panels = (layout?.attrs?.sourceMeta?.panels ?? []) as readonly LatexFigurePanel[];
  // The display has no slot for a panel of text. An empty frame would hide it.
  if (!panels.every((panel) => panel.tikz || panel.path)) return null;
  return layout;
}

export interface ImageAlias {
  name: string;
  options: string;
}

// Only a single literal path passed once and unchanged to includegraphics.
// A formatter, multiple graphics or a computed file name requires Source.
function imageAlias(name: string, setup: LatexVisualSetup): ImageAlias | null {
  if (["includegraphics", "center", "endcenter"].some((command) => documentDefines(command, setup)))
    return null;
  const def = preambleLiteralDefinitions(setup).get(name);
  if (def?.args !== 1) return null;
  const body = latexWithoutComments(def.body).trim();
  const inner = /^\\begin\{center\}\s*([\s\S]*?)\s*\\end\{center\}$/u.exec(body)?.[1] ?? body;
  const match =
    /^\\includegraphics(?:\[(width=(?:0?\.\d+|1)\\(?:textwidth|linewidth))\])?\s*\{#1\}$/u.exec(
      inner,
    );
  return match ? { name, options: match[1] ?? "" } : null;
}

export function parseFigurePreview(
  source: string,
  setup?: LatexVisualSetup,
  saved?: ImageAlias,
): JSONContent | null {
  const opening = /^\\begin\{(figure\*?)\}(?:\[([^\]]*)\])?/u.exec(source);
  if (!opening) return null;
  const environment = opening[1]!;
  const endingSource = `\\end{${environment}}`;
  // Commands are found in live source: a commented-out image or alignment is not the figure's.
  const live = latexWithoutComments(source);
  const endingFrom = live.lastIndexOf(endingSource);
  if (endingFrom < opening[0].length) return null;
  let include = /\\includegraphics(?:\[([^\]]*)\])?\s*\{/u.exec(live);
  let alias: ImageAlias | null = null;
  if (!include && (setup || saved)) {
    const call = /\\([A-Za-z]+)\s*\{/gu;
    call.lastIndex = opening[0].length;
    const match = call.exec(live);
    if (!match || live.slice(opening[0].length, match.index).trim()) return null;
    alias = setup ? imageAlias(match[1]!, setup) : saved && saved.name === match[1] ? saved : null;
    if (!alias) return null;
    include = match;
  }
  if (!include || live.slice(include.index + include[0].length).includes("\\includegraphics"))
    return null;
  const pathOpening = include.index + include[0].lastIndexOf("{");
  const pathClose = closingBrace(source, pathOpening);
  if (pathClose === null || pathClose > endingFrom) return null;
  const path = graphicsPathCell(source.slice(pathOpening + 1, pathClose), pathOpening + 1);
  const commands = latexSourceCommands(source);
  const captionCommand = commandFullRange(source, "caption", commands);
  const labelCommand = commandFullRange(source, "label", commands);
  const captionRange = captionCommand?.argument ?? null;
  const labelRange = labelCommand?.argument ?? null;
  const caption = captionRange ? editableTableCell(captionRange.source, captionRange.from) : null;
  // A caption with maths, references or citations is an inline field written back by patch.
  const richCaption =
    captionRange && !caption
      ? editableTableCell(captionRange.source, captionRange.from, true)
      : null;
  // Any other caption is drawn read-only; the image and label stay editable because their
  // ranges are mapped on their own.
  const captionCell = caption ?? richCaption;
  const captionLocked = captionRange !== null && captionCell === null;
  const label = labelRange ? labelKeyCell(labelRange.source, labelRange.from) : null;
  const options = alias?.options ?? include[1] ?? "";
  if (!latexGraphicsOptions(options)) return null;
  // A label written inside the caption is part of the caption's source.
  const labelInCaption =
    captionCommand !== null &&
    labelCommand !== null &&
    labelCommand.from > captionCommand.from &&
    labelCommand.to <= captionCommand.to;
  const known = [
    { from: 0, to: opening[0].length },
    { from: include.index, to: pathClose + 1 },
    ...(captionCommand ? [{ from: captionCommand.from, to: captionCommand.to }] : []),
    ...(labelCommand && !labelInCaption ? [{ from: labelCommand.from, to: labelCommand.to }] : []),
    { from: endingFrom, to: endingFrom + endingSource.length },
  ].sort((left, right) => right.from - left.from);
  let residual = source;
  for (const range of known) residual = residual.slice(0, range.from) + residual.slice(range.to);
  // Comments between the lines stay where they are: every edit patches its own range.
  residual = withoutVisualComments(residual)
    .replace(/\\(?:centering|raggedleft|raggedright)\b/gu, "")
    .trim();
  const centered =
    /^\\begin\{center\}\s*\\end\{center\}$/u.test(residual) &&
    /\\begin\{center\}\s*$/u.test(live.slice(opening[0].length, include.index)) &&
    /\\end\{center\}/u.test(live.slice(pathClose + 1, endingFrom));
  const editable =
    path !== null && (labelRange === null || label !== null) && (residual === "" || centered);
  const alignment = /\\raggedleft\b/u.test(live)
    ? "right"
    : /\\raggedright\b/u.test(live)
      ? "left"
      : "center";
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "figure",
      raw: source,
      path: path?.display ?? exactMetadataSource(source.slice(pathOpening + 1, pathClose)),
      caption: captionCell?.display ?? exactMetadataSource(captionRange?.source ?? ""),
      label: label?.display ?? exactMetadataSource(labelRange?.source ?? ""),
      figureWidth: graphicsWidth(options),
      figureOptions: options,
      figurePlacement: opening[2] ?? "",
      figureAlignment: alignment,
      figureCaptionPosition: captionRange && captionRange.from < include.index ? "above" : "below",
      figureStarred: environment.endsWith("*"),
      editable,
      sourceMeta: editable
        ? {
            pathRange: fieldRange(path!),
            captionRange: captionCell ? fieldRange(captionCell) : null,
            labelRange: label ? fieldRange(label) : null,
            ...(alias ? { imageAlias: alias } : {}),
            ...(centered ? { centered: true } : {}),
            ...(captionLocked ? { captionLocked: true } : {}),
            ...(richCaption ? { captionRich: true } : {}),
            ...(labelInCaption ? { labelInCaption: true } : {}),
            includeFrom: include.index,
            includeTo: pathClose + 1,
            outerInsertAt: include.index,
            originalOptions: options,
            originalPlacement: opening[2] ?? "",
            openingFrom: 0,
            openingTo: opening[0].length,
          }
        : null,
    },
  };
}

export function parseTikzPreview(source: string, setup: LatexVisualSetup): JSONContent | null {
  if (!isLatexTikz(source)) return null;
  const artwork = parseFigureArtwork(source, 0, source.length, setup);
  if (!artwork) return null;
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "figureLayout",
      raw: source,
      items: [{ body: artwork.textRange.original, path: "", caption: "", label: "" }],
      caption: "",
      label: "",
      // Projection accepts this source-preserving adapter; the drawing has no editable fields.
      editable: true,
      sourceMeta: {
        panels: [
          { ...artwork, panelWidth: null, subfigure: false, captionRange: null, labelRange: null },
        ],
        captionRange: null,
        labelRange: null,
      },
    },
  };
}
