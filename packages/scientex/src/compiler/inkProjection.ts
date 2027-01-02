import { projectionLimit } from "./model";
import { matchingEnvironmentEnd } from "./syntax";
import { guidanceText } from "../latexGuidanceText";
import { latexDirectionOpening } from "../latexLanguage";
import { latexLengthInches } from "../latexVisualLayout";
import { macroOrigins } from "./inkBlockMacros";
import { latexListingDefaults } from "../latexLiteral";
import { latexCounterLabel, latexDocumentCommand } from "../latexDocumentStructure";
import {
  latexListBullet,
  latexListLabelPresentation,
  parseLatexListOptions,
} from "../latexListOptions";
import { LATEX_COUNTER_STYLES } from "../latexListNumbering";
import { latexSourceArgument, latexSourceCommands } from "../latexSourceSyntax";
import { latexHeadingSource } from "../latexHeadingSource";
import {
  counterCommands,
  inkProse,
  placesProofEnd,
  statementBody,
  statementStyle,
  type InkContext,
} from "./inkProse";
import type { TitleSource } from "./inkTitle";
import { latexFrontMatterText } from "../latexFrontMatter";
import {
  type InkBlock,
  type InkCell,
  type InkEmbeddedBlock,
  type InkFigurePanel,
  type InkNode,
} from "../display";
import { type LatexTableCellLayout, latexVisualTablePresentation, tableRowRules } from "./tables";
import { type LatexVisualSourceBlock } from "../latexVisualDocument";
import { type FieldRange } from "./fields";
import { figureCaptionRanges, readRawFigureLayout } from "./figures";
import {
  BlockState,
  listingTheme,
  cell,
  displayCell,
  makeDisplaySymbol,
  unwrapEnvironment,
  hasEditableRun,
  registerCell,
  readListItems,
  withTypedSpaces,
} from "./inkFields";
import {
  readRawTikzFigure,
  readRawTabular,
  tablePresentation,
  verticalCellLabel,
} from "./inkFloats";
import {
  readDescriptionBlock,
  readAlgorithmBlock,
  readInnerSequence,
  readColorBoxBlock,
  readExamListBlock,
  readBeamerContainer,
  readMinipage,
  readMinipageRow,
  readBasicBox,
  readFramedFigure,
} from "./inkEmbedded";

export interface Entry {
  view: InkBlock;
  scopes: BlockState["scopes"];
  ranges: number[];
  references?: BlockState["references"];
  singleTokenRanges: BlockState["singleTokenRanges"];
  textArgumentRanges?: BlockState["textArgumentRanges"];
  placeholderReplace: BlockState["placeholderReplace"];
  source: string;
  owners: BlockState["owners"];
  block: LatexVisualSourceBlock;
  gap: string;
  panelArtworks: BlockState["panelArtworks"];
  hasProtectedChip: boolean;
  hasOpaqueChip: boolean;
  protectedRanges?: BlockState["protectedRanges"];
  sourceCells?: BlockState["sourceCells"];
  /** The fields belong to this declaration. Their ranges count from its start, not the block's. */
  title: TitleSource | undefined;
}

export function protectedBlockLabel(block: LatexVisualSourceBlock): string {
  const { node, source } = block;
  const attrs = node.attrs;
  if (attrs?.kind === "title") return "Title block";
  if (attrs?.kind === "table" || /\\begin\{(?:table|tabular|longtable)\b/u.test(source))
    return "Table";
  if (
    attrs?.kind === "figure" ||
    attrs?.kind === "figureLayout" ||
    /\\begin\{figure\b/u.test(source)
  )
    return "Figure";
  if (attrs?.kind === "slide" || attrs?.environment === "frame" || /\\begin\{frame\b/u.test(source))
    return "Slide";
  if (attrs?.kind === "algorithm" || /\\begin\{algorithm/u.test(source)) return "Algorithm";
  if (
    node.type === "latexDisplayMath" ||
    /\\begin\{(?:equation|align|eqnarray|gather|multline|subequations)/u.test(source)
  )
    return "Equation";
  if (typeof attrs?.environment === "string" && attrs.environment)
    return `Source block (${attrs.environment})`;
  const env = /\\begin\{([A-Za-z][A-Za-z0-9*]*)\}/u.exec(source);
  if (env) return `Source block (${env[1]})`;
  return "LaTeX source block";
}
function applyEmbedded(state: BlockState, embedded: InkEmbeddedBlock | null): InkNode | null {
  if (!embedded) return null;
  if (embedded.description) state.description = embedded.description;
  if (embedded.examList) state.examList = embedded.examList;
  if (embedded.algorithm) state.algorithm = embedded.algorithm;
  if (embedded.colorBox) state.colorBox = embedded.colorBox;
  if (embedded.slide) state.slide = embedded.slide;
  if (embedded.slideBlock) state.slideBlock = embedded.slideBlock;
  if (embedded.framedBox) state.framedBox = embedded.framedBox;
  if (embedded.columns) state.columns = embedded.columns;
  if (embedded.callout) state.callout = embedded.callout;
  if (embedded.table) state.table = embedded.table;
  if (embedded.rich) state.rich = true;
  return embedded.tree;
}

function readHeading(state: BlockState): InkNode | null {
  const h = latexHeadingSource(state.source);
  if (
    !h ||
    state.source.slice(h.end).trim() ||
    !["section", "subsection", "subsubsection", "paragraph", "subparagraph"].includes(h.command)
  )
    return null;
  state.heading = {
    level:
      h.command === "paragraph"
        ? 4
        : h.command === "subparagraph"
          ? 5
          : Number(
              state.node.attrs?.level ??
                (h.command === "section" ? 1 : h.command === "subsection" ? 2 : 3),
            ),
    number: state.context.headings.get(state.block.id) ?? "",
    numbered: !h.starred,
    ...(state.context.headingSuccessors.get(state.block.id)
      ? { nextLevel: state.context.headingSuccessors.get(state.block.id)! }
      : {}),
    ...(state.context.pageLeads.has(state.block.id) ? { startsPage: true } : {}),
  };
  return cell(state, state.source.slice(h.title.from, h.title.to), h.title.from, true, false, true);
}

// Framed rules are often used to reserve space before an illustration is
// available. Interpret only a solid rectangle and an optional horizontal
// spacer on the same baseline. Leave other drawings to the source editor.
function framedRules(state: BlockState): InkNode | undefined {
  const match =
    /^\\begin\{figure\}(?:\[[htbp!]+\])?\s*\\centering\s*\\fbox\{\s*\\rule(?:\[([^\]]+)\])?\{([^{}]+)\}\{([^{}]+)\}(?:\s*\\rule(?:\[([^\]]+)\])?\{([^{}]+)\}\{0(?:cm|pt|in|mm)\})?\s*\}\s*\\caption\{([^{}]+)\}\s*(?:\\label\{[^{}]+\}\s*)?\\end\{figure\}$/u.exec(
      state.source,
    );
  if (!match || (match[5] && match[1] !== match[4])) return;
  const ink = latexLengthInches(match[2]!);
  const height = latexLengthInches(match[3]!);
  const space = match[5] ? latexLengthInches(match[5]) : 0;
  const raise = match[1] ? latexLengthInches(match[1]) : 0;
  if (
    ink === null ||
    height === null ||
    space === null ||
    raise === null ||
    ink < 0 ||
    height <= 0 ||
    space < 0 ||
    height > 10 ||
    ink + space > 10 ||
    raise > 0 ||
    raise < -height
  )
    return;
  const caption = cell(state, match[6]!, state.source.indexOf("\\caption{") + 9, true);
  state.figureLayout = {
    panels: [{ id: "rules", framedRules: { width: ink + space, height, ink } }],
    caption,
  };
  state.rich = true;
  return { kind: "row", items: [caption] };
}

function readRaw(state: BlockState): InkNode | null | undefined {
  // Handle raw-block theorems/proofs, TikZ figures, and wrapped tables cleanly before fallback.
  if (
    state.node.type === "latexRawBlock" &&
    !state.node.attrs?.lockedSource &&
    state.source.length <= projectionLimit
  ) {
    if (/^\\keywords(?![A-Za-z@])/u.test(state.source)) {
      const body = latexSourceArgument(state.source, "\\keywords".length);
      if (body && !state.source.slice(body.end).trim() && !/[{}%]/u.test(body.value)) {
        const items = [makeDisplaySymbol(state, "Keywords ", true)];
        let start = body.from;
        for (const separator of body.value.matchAll(/\s*\\and(?![A-Za-z@])\s*/gu)) {
          const end = body.from + separator.index;
          items.push(cell(state, state.source.slice(start, end), start, true));
          items.push(makeDisplaySymbol(state, " · "));
          start = end + separator[0].length;
        }
        items.push(cell(state, state.source.slice(start, body.to), start, true));
        state.proseFlow = true;
        state.rich = true;
        return { kind: "row", items };
      }
    }
    if (state.source.includes("\\fbox")) {
      const frame = framedRules(state);
      if (frame) return frame;
    }
    // A line break or unsupported title can make a heading a raw block.
    // Never expose its star, short title or label as editable prose.
    if (
      /^\\(?:chapter|section|subsection|subsubsection|paragraph|subparagraph)(?![A-Za-z@])/u.test(
        state.source,
      )
    )
      return readHeading(state);
    const desc = state.context.statements.get(state.block.id);
    const rawEnv = /^\\begin\{([A-Za-z]+\*?)\}/u.exec(state.source.trim())?.[1];
    if (
      (rawEnv === "quote" || rawEnv === "quotation") &&
      !state.context.customEnvs.has(rawEnv) &&
      !state.context.setup?.opaque?.commands.has(rawEnv) &&
      matchingEnvironmentEnd(state.source, 0) === state.source.length
    )
      return readQuote(state, rawEnv);
    if ((desc && desc.environment) || rawEnv) {
      const envName = desc?.environment ?? rawEnv!;
      const lead = state.source.length - state.source.trimStart().length;
      const trimmed = state.source.trim();
      const body = statementBody(trimmed, envName);
      if (body && body.from < body.to) {
        const bodySlice = trimmed.slice(body.from, body.to);
        const envGuide = guidanceText(bodySlice);
        if (envGuide) {
          state.statement = desc ?? {
            label: envName[0]!.toUpperCase() + envName.slice(1),
            italic: false,
            end: false,
            environment: envName,
          };
          const items: InkNode[] = [];
          if (body.title) {
            const arg = body.title;
            if (envName === "proof") state.statement = { ...state.statement, label: "" };
            items.push({
              kind: "row",
              presentation: envName === "proof" ? "proofTitle" : "note",
              items: [cell(state, arg.value, lead + arg.from, true, false, "atoms")],
            });
          }
          items.push(guidedRun(state, envGuide, { from: lead + body.from, to: lead + body.to }));
          state.rich = true;
          return { kind: "row", items };
        }
        if (desc && desc.environment) {
          const qed = desc.end && placesProofEnd(bodySlice);
          state.statement = qed ? { ...desc, end: false } : desc;
          const items: InkNode[] = [];
          if (body.title) {
            const arg = body.title;
            if (desc.environment === "proof") state.statement = { ...state.statement, label: "" };
            items.push({
              kind: "row",
              presentation: desc.environment === "proof" ? "proofTitle" : "note",
              items: [cell(state, arg.value, lead + arg.from, true, false, "atoms")],
            });
          }
          items.push(cell(state, bodySlice, lead + body.from, true, qed, true));
          return { kind: "row", items };
        }
      }
    }
    if (state.source.startsWith("\\begin{figure") && state.context.setup) {
      const layout = readRawFigureLayout(state.node, state.source, state.context.setup);
      if (layout) return readFigure(state, layout.attrs);
    }
    if (
      state.source.includes("\\begin{tikzpicture}") &&
      /^\\begin\{figure\b/u.test(state.source.trim())
    ) {
      const fig = readRawTikzFigure(state);
      if (fig) return fig;
    }
    if (/\\begin\{(?:tabularx?|longtable)\}/u.test(state.source)) {
      const tab = readRawTabular(state);
      if (tab) {
        state.table = tab.table;
        return tab.tree;
      }
    }
    if (/^\\begin\{description\b/u.test(state.source.trim())) {
      const desc = applyEmbedded(state, readDescriptionBlock(state, state.source, 0));
      if (desc) return desc;
    }
    if (/^\\begin\{tcolorbox\b/u.test(state.source.trim())) {
      const cb = applyEmbedded(state, readColorBoxBlock(state, state.source, 0, 0));
      if (cb) return cb;
    }
    if (/^\\begin\{algorithm(?:ic)?\b/u.test(state.source.trim())) {
      const alg = applyEmbedded(state, readAlgorithmBlock(state, state.source, 0, state.block.id));
      if (alg) return alg;
    }
    // Mixed verbatim/prose and multi-paragraph list items can arrive without
    // block metadata. Require a complete flow parse before exposing any fields.
    const rawList = /^\\begin\{(itemize|enumerate)\}\s*\\item(?![A-Za-z])[\s\S]*\\end\{\1\}$/u.test(
      state.source.trim(),
    );
    if (rawList && !/\\item\s*\[|\\begin\{(?:itemize|enumerate)\}\s*\[/u.test(state.source)) {
      const trimmed = state.source.trim();
      const parsed = cell(state, trimmed, state.source.indexOf(trimmed), true);
      const list = parsed.kind === "row" && parsed.items.length === 1 && parsed.items[0];
      if (
        !list ||
        list.kind !== "row" ||
        (list.presentation !== "list" && list.presentation !== "orderedList")
      )
        return null;
      state.list = list.presentation === "orderedList" ? "ordered" : "bullet";
      return { kind: "row", items: list.items };
    }
    if (/^\\begin\{verbatim\*?\}/u.test(state.source.trim()))
      return cell(state, state.source, 0, true);
    // Plain prose raw blocks (e.g. a paragraph containing an unknown inline macro):
    // keep editable prose around inline protected chips, while leaving pure unknown blocks protected.
    if (
      !/^\\begin\{/u.test(state.source.trim()) &&
      !/^\s*\\(?:newpage|clearpage)\s*$/u.test(state.source)
    ) {
      state.proseFlow = true;
      return cell(state, state.source, 0, true, false, true);
    }
    return null;
  }
  if (
    state.node.attrs?.kind === "description" &&
    !state.node.attrs?.lockedSource &&
    state.source.length <= projectionLimit
  ) {
    const desc = applyEmbedded(state, readDescriptionBlock(state, state.source, 0));
    if (desc) return desc;
  }
  if (
    state.node.type === "paragraph" &&
    !state.node.attrs?.lockedSource &&
    state.source.length <= projectionLimit
  ) {
    if (state.source.trim() === "\\par") {
      const guide = guidanceText(state.gapBefore);
      if (guide) {
        state.placeholder = guide;
        state.placeholderReplace = { from: 0, to: state.source.length };
        state.fields.push({ from: 0, text: "", math: false });
        state.ranges.push(0);
        state.offset = 1;
        return { kind: "row", items: [{ kind: "run", text: "", from: 0, to: 0, math: false }] };
      }
    }
    if (/\\begin\{(?:tabularx?|longtable)\}/u.test(state.source)) {
      const tab = readRawTabular(state);
      if (tab) {
        state.table = tab.table;
        return tab.tree;
      }
    }
    return cell(state, state.source, 0, false, false, true);
  }
}

function readDisplay(state: BlockState): InkNode | null | undefined {
  if (
    !state.block.editable ||
    state.node.attrs?.lockedSource ||
    state.source.length > projectionLimit
  )
    return null;
  const scientificLayoutKind =
    state.node.type === "latexScientific"
      ? (state.node.attrs?.layout?.kind as string | undefined)
      : undefined;
  if (
    state.node.type === "latexScientific" &&
    ![
      "columns",
      "sourceColumns",
      "colorBox",
      "slide",
      "slideBlock",
      "slideColumns",
      "slideNote",
      "slideOverlay",
      "row",
      "minipage",
      "algorithm",
      "framedFigure",
    ].includes(scientificLayoutKind ?? "") &&
    /\\begin\{(?:tabularx?|longtable)\}/u.test(state.source)
  ) {
    const tab = readRawTabular(state);
    if (tab) {
      state.table = tab.table;
      return tab.tree;
    }
  }
  if (state.node.type === "latexDisplayMath") {
    // A tabular may be centered using display delimiters. Only unwrap an
    // entire table, so adjacent math is never dropped.
    if (/^\\\[\s*\\begin\{tabular\}/u.test(state.source)) {
      const close = state.source.indexOf("\\end{tabular}");
      if (close >= 0 && state.source.slice(close + "\\end{tabular}".length).trim() === "\\]") {
        const tab = readRawTabular(state);
        if (!tab) return null;
        state.table = tab.table;
        return tab.tree;
      }
    }
    const tree = displayCell(state, state.source, 0);
    if (!tree) return null;
    state.equationNumber = tree.equationNumber ?? state.context.equationNumbers.get(state.block.id);
    if (state.equationNumber) state.rich = true;
    return tree;
  }
  if (state.node.type === "blockquote") {
    const env = state.source.startsWith("\\begin{quotation}") ? "quotation" : "quote";
    return readQuote(state, env);
  }
}

function readQuote(state: BlockState, env: "quote" | "quotation") {
  const range = unwrapEnvironment(state, env);
  if (!range) return null;
  state.callout = { kind: env };
  state.rich = true;
  return calloutBody(state, range);
}

function calloutBody(state: BlockState, range: { from: number; to: number }): InkNode {
  const body = state.source.slice(range.from, range.to);
  const guide = guidanceText(body);
  if (!guide) return cell(state, body, range.from, true, false, true);
  return { kind: "row", items: [guidedRun(state, guide, range)] };
}

function guidedRun(state: BlockState, guide: string, range: { from: number; to: number }): InkNode {
  state.placeholder = guide;
  state.placeholderReplace = range;
  const from = state.offset++;
  state.fields.push({ from, text: "", math: false });
  state.ranges.push(range.from);
  return { kind: "run", text: "", from, to: from, math: false };
}

function readScientific(state: BlockState): InkNode | null | undefined {
  const attrs = state.node.attrs;
  if (state.node.type === "latexScientific" && attrs) {
    const layoutKind = attrs.layout?.kind as string | undefined;
    if (layoutKind === "algorithm") {
      return applyEmbedded(state, readAlgorithmBlock(state, state.source, 0, state.block.id));
    }
    if (layoutKind === "colorBox") {
      return applyEmbedded(state, readColorBoxBlock(state, state.source, 0, 0));
    }
    if (
      layoutKind === "slide" ||
      layoutKind === "slideBlock" ||
      layoutKind === "slideColumns" ||
      layoutKind === "slideNote" ||
      layoutKind === "slideOverlay"
    ) {
      return applyEmbedded(
        state,
        readBeamerContainer(state, state.source, 0, layoutKind, state.block.id, 0),
      );
    }
    if (layoutKind === "row") {
      return applyEmbedded(state, readMinipageRow(state, state.source, 0, 0));
    }
    if (layoutKind === "minipage") {
      return applyEmbedded(state, readMinipage(state, state.source, 0, 0));
    }
    if (layoutKind === "framedFigure") {
      return applyEmbedded(state, readFramedFigure(state, state.source, 0, 0));
    }
    if (
      layoutKind === "basicBox" ||
      ["fbox", "colorbox", "fcolorbox"].includes(String(attrs.environment))
    ) {
      return applyEmbedded(state, readBasicBox(state, state.source, 0, 0));
    }
    if (layoutKind === "direction") {
      const env = String(attrs.environment ?? "");
      const range = unwrapEnvironment(state, env);
      if (!range) return null;
      // The language argument belongs to the opening, never to the editable body.
      const opening = latexDirectionOpening(state.source);
      const from = Math.max(range.from, opening?.from ?? 0);
      if (from > range.to) return null;
      const innerItems = readInnerSequence(state, state.source, from, range.to, 0, 1);
      state.rich = true;
      return { kind: "row", items: innerItems };
    }
    if (layoutKind === "fullWidthTitle") {
      const tw = /^\\twocolumn\s*/u.exec(state.source);
      const opt = tw && latexSourceArgument(state.source, tw[0].length, "[", "]");
      if (!opt) return null;
      const innerItems = readInnerSequence(state, state.source, opt.from, opt.to, 0, 1);
      state.rich = true;
      return { kind: "row", items: innerItems };
    }
    if (layoutKind === "sourceColumns") {
      const colCount = Math.max(2, Math.min(4, Number(attrs.layout?.columns ?? 2)));
      const innerItems = readInnerSequence(state, state.source, 0, state.source.length, 0, 1);
      state.columns = { count: colCount, parts: [{ kind: "row", items: innerItems }] };
      state.rich = true;
      return { kind: "row", items: innerItems };
    }
    if (layoutKind === "contentGroup") {
      // A leading \noindent affects one paragraph. Unlike a braced wrapper,
      // it can split into two independently owned blocks.
      state.proseFlow = /^\\noindent\b/u.test(state.source);
      state.rich = true;
      return cell(state, state.source, 0, true, false, true);
    }
    if (layoutKind === "alignment") {
      const env = String(attrs.environment ?? "");
      const range = unwrapEnvironment(state, env);
      if (!range) return null;
      state.alignment = env === "flushleft" ? "left" : env === "flushright" ? "right" : "center";
      state.rich = true;
      return cell(state, state.source.slice(range.from, range.to), range.from, true, false, true);
    }
    if (
      layoutKind === "small" ||
      ["small", "footnotesize", "large", "Large", "LARGE"].includes(attrs.environment ?? "")
    ) {
      const range = unwrapEnvironment(state, attrs.environment ?? "");
      if (!range) return null;
      state.callout = {
        kind: "callout",
        scale: state.context.fontScales[attrs.environment ?? "small"] ?? 1,
      };
      state.rich = true;
      return cell(state, state.source.slice(range.from, range.to), range.from, true, false, true);
    }
    if (layoutKind === "environment" && !state.context.statements.has(state.block.id)) {
      const env = String(attrs.environment ?? "");
      const range = unwrapEnvironment(state, env);
      if (!range) return null;
      const custom = state.context.customEnvs.get(env);
      if (custom) {
        state.callout = custom;
      } else if (env === "quote" || env === "quotation" || env === "verse") {
        state.callout = { kind: env };
      } else {
        return null;
      }
      state.rich = true;
      return calloutBody(state, range);
    }
    if (layoutKind === "columns" && attrs.environment === "multicols") {
      const openMatch = /^\\begin\{multicols\}\{(\d+)\}\s*/u.exec(state.source);
      const closeTag = "\\end{multicols}";
      if (!openMatch || !state.source.endsWith(closeTag)) return null;
      const colCount = Math.max(2, Math.min(4, Number(openMatch[1])));
      const innerFrom = openMatch[0].length;
      const innerTo = state.source.length - closeTag.length;
      const inner = state.source.slice(innerFrom, innerTo);
      const parts: InkNode[] = [];
      const breakRe = /\\columnbreak\b/gu;
      const slices: { from: number; to: number }[] = [];
      let lastStart = 0;
      let bm: RegExpExecArray | null;
      while ((bm = breakRe.exec(inner)) !== null) {
        slices.push({ from: lastStart, to: bm.index });
        lastStart = bm.index + bm[0].length;
      }
      slices.push({ from: lastStart, to: inner.length });
      for (const slice of slices) {
        parts.push({
          kind: "row",
          items: readInnerSequence(
            state,
            state.source,
            innerFrom + slice.from,
            innerFrom + slice.to,
            0,
            1,
          ),
        });
      }
      state.columns = { count: colCount, parts };
      state.rich = true;
      return { kind: "row", items: parts };
    }
    const environment = attrs.environment ?? "";
    const description =
      state.context.statements.get(state.block.id) ??
      statementStyle(environment, state.context.setup);
    const body = statementBody(state.source, environment);
    if (!description || !body || body.from > body.to) return null;
    const bodySlice = state.source.slice(body.from, body.to);
    const envGuide = guidanceText(bodySlice);
    if (envGuide) {
      state.statement = description;
      const items: InkNode[] = [];
      if (body.title) {
        const arg = body.title;
        if (attrs.environment === "proof") state.statement = { ...state.statement, label: "" };
        items.push({
          kind: "row",
          presentation: environment === "proof" ? "proofTitle" : "note",
          items: [cell(state, arg.value, arg.from, true, false, "atoms")],
        });
      }
      items.push(guidedRun(state, envGuide, { from: body.from, to: body.to }));
      state.rich = true;
      return { kind: "row", items };
    }
    const qed = description.end && placesProofEnd(bodySlice);
    state.statement = qed ? { ...description, end: false } : description;
    const items: InkNode[] = [];
    if (body.title) {
      const arg = body.title;
      if (attrs.environment === "proof") state.statement = { ...state.statement, label: "" };
      items.push({
        kind: "row",
        presentation: environment === "proof" ? "proofTitle" : "note",
        items: [cell(state, arg.value, arg.from, true, false, "atoms")],
      });
    }
    items.push(cell(state, bodySlice, body.from, true, qed, true));
    return { kind: "row", items };
  }
}

function readText(state: BlockState): InkNode | null | undefined {
  const attrs = state.node.attrs;
  if (
    state.context.setup?.beamer.enabled &&
    attrs?.kind === "documentCommand" &&
    attrs.editable &&
    !attrs.lockedSource &&
    /^(title|subtitle|author|institute|date)$/u.test(String(attrs.environment))
  ) {
    const arg = latexDocumentCommand(state.source);
    if (arg && arg.name === attrs.environment && arg.end === state.source.length)
      return cell(state, arg.value, arg.from, true, false, true);
  }
  if (
    attrs?.kind === "simple" &&
    attrs.editable &&
    attrs.sourceMeta?.literal &&
    ["lstlisting", "verbatim"].includes(attrs.environment ?? "") &&
    !attrs.caption &&
    !attrs.title &&
    typeof attrs.body === "string"
  ) {
    const open = /^\\begin\{(?:lstlisting|verbatim)\}(?:\[[^\]\r\n]*\])?[ \t]*\r?\n/u.exec(
      state.source,
    );
    if (!open) return null;
    const from = open[0].length,
      to = from + attrs.body.length;
    if (
      state.source.slice(from, to) !== attrs.body ||
      state.source.slice(to).trim() !== "\\end{" + attrs.environment + "}"
    )
      return null;
    const style = attrs.sourceMeta.listingPresentation;
    const defaults =
      attrs.environment === "lstlisting" ? latexListingDefaults(state.context.preamble) : null;
    const listingColor = (key: string) => {
      const name = /\\color\{([\w-]+)\}/u.exec(defaults?.get(key) ?? "")?.[1];
      return name && state.context.colors[name];
    };
    const background = listingColor("backgroundcolor"),
      border = listingColor("rulecolor");
    if (style?.numbers === "right" || !attrs.body) return null;
    state.listing = {
      ...(style?.numbers === "left" ? { first: style.firstNumber ?? 1 } : {}),
      step: style?.step ?? 1,
      tabSize: style?.tabSize ?? 8,
      ...listingTheme(style, state.context),
      framed: style?.frame === "single",
      ...(background ? { background } : {}),
      ...(border ? { border } : {}),
    };
    state.rich = true;
    const items: InkNode[] = [];
    let at = from;
    while (at <= to) {
      const next = state.source.indexOf("\n", at);
      const end = next < 0 || next >= to ? to : state.source[next - 1] === "\r" ? next - 1 : next;
      const text = state.source.slice(at, end);
      state.fields.push({ text, from: state.offset, math: false });
      state.ranges.push(at);
      items.push({
        kind: "run",
        math: false,
        text,
        from: state.offset,
        to: state.offset + text.length,
      });
      state.offset += text.length + 1;
      if (next < 0 || next >= to) break;
      at = next + 1;
    }
    return { kind: "row", items };
  }
  if (
    attrs?.kind === "spacing" &&
    (/^\\(?:small|med|big)skip\s*$/u.test(state.source) ||
      /^\\vspace\*?\{[^{}]+\}\s*$/u.test(state.source) ||
      /^\\noindent\s*$/u.test(state.source))
  ) {
    state.spacing =
      attrs.environment === "noindent"
        ? 0.01
        : attrs.environment === "smallskip"
          ? 0.28
          : attrs.environment === "bigskip"
            ? 1.05
            : attrs.environment === "vspace"
              ? 1
              : 0.56;
    return { kind: "row", items: [] };
  }
  if (
    attrs?.kind === "toc" &&
    /^\\(?:tableofcontents|listoffigures|listoftables)\*?$/u.test(state.source.trim())
  ) {
    const env = String(attrs.environment ?? "tableofcontents");
    const headingText =
      env === "listoffigures"
        ? "List of Figures"
        : env === "listoftables"
          ? "List of Tables"
          : "Contents";
    const items = env === "tableofcontents" ? state.context.headingsList : [];
    state.contents = { heading: headingText, items };
    state.rich = true;
    return { kind: "row", items: [] };
  }
  if (
    attrs?.kind === "documentCommand" &&
    (attrs.environment === "bibliographystyle" ||
      counterCommands(state.source) ||
      state.source.trim() === "\\appendix")
  ) {
    state.spacing = 0.05;
    return { kind: "row", items: [] };
  }
  if (attrs?.kind === "bibliography" && attrs.sourceMeta?.externalBibliography) {
    const bibMatch = /\\bibliography\s*\{([^{}]+)\}/u.exec(state.source);
    state.referenceList = {
      heading: "References",
      ...(state.context.bibliography ? { entries: state.context.bibliography.entries } : {}),
      detail: attrs.sourceMeta.biblatex
        ? "Bibliography (biblatex)"
        : bibMatch
          ? `Bibliography (${bibMatch[1]!.trim()})`
          : "Bibliography",
    };
    state.rich = true;
    return { kind: "row", items: [] };
  }
  if (attrs?.kind === "bibliography" && attrs.sourceMeta?.bibliographySource) {
    const meta = attrs.sourceMeta;
    if (
      !Array.isArray(meta.entries) ||
      !meta.entries.length ||
      typeof meta.header !== "string" ||
      !state.source.startsWith(meta.header)
    )
      return null;
    let pos = meta.header.length;
    const items: InkNode[] = [];
    const labels: string[] = [];
    for (const [index, entry] of meta.entries.entries()) {
      if (
        !entry.displayLabel ||
        !state.source.startsWith(entry.source, pos) ||
        entry.source.slice(entry.bodyFrom, entry.bodyTo) !== entry.body
      )
        return null;
      // The metadata dialog rewrites a whole entry. Ink instead edits
      // literal runs in place, keeping comments and formatting in source.
      const marker = state.context.resolveLabel(entry.displayLabel, index).label;
      const { from, to } = withTypedSpaces(state, {
        from: pos + entry.bodyFrom,
        to: pos + entry.bodyTo,
      });
      items.push(cell(state, state.source.slice(from, to), from, true));
      labels.push("[" + marker + "]");
      pos += entry.source.length;
    }
    if (state.source.slice(pos).trim() !== "\\end{thebibliography}") return null;
    state.list = "ordered";
    state.listMarkers = { labels, style: "normal" };
    return { kind: "row", items };
  }
  if (state.node.type === "heading") return readHeading(state);
  if (state.node.type === "orderedList" && attrs?.latexExamList) {
    return applyEmbedded(state, readExamListBlock(state, state.source, 0, state.node, 0));
  }
  if (state.node.type === "bulletList" || state.node.type === "orderedList") {
    const meta = attrs?.sourceMeta;
    if (
      meta?.raw !== state.source ||
      !Array.isArray(meta.items) ||
      attrs?.resume ||
      !/^\\begin\{(?:itemize|enumerate)\}/u.test(state.source)
    )
      return null;
    state.list = state.node.type === "orderedList" ? "ordered" : "bullet";
    if (attrs?.latexListOptions) {
      const options = parseLatexListOptions(attrs.latexListOptions);
      if (!options || options.resume) return null;
      const format =
        options.label && state.list === "ordered"
          ? latexListLabelPresentation(options.label)
          : null;
      const bullet =
        options.label && state.list === "bullet" ? latexListBullet(options.label) : null;
      if (options.label && !format && !bullet) return null;
      if (format || bullet || options.start !== 1) {
        // Do not invent counter values for a list with an explicit step or label.
        if (
          state.node.content?.some(
            (child) =>
              child.attrs?.latexCounterStep ||
              child.attrs?.latexItemNumbers ||
              child.attrs?.sourceMeta?.itemSource !== undefined,
          )
        )
          return null;
        const counter =
          Object.entries(LATEX_COUNTER_STYLES).find(([, v]) => v === format?.style)?.[0] ??
          "arabic";
        const font = format?.font;
        state.listMarkers = {
          labels: meta.items.map(
            (_, j) =>
              bullet ??
              (format?.prefix ?? "") +
                latexCounterLabel(options.start + j, counter) +
                (format?.suffix ?? "."),
          ),
          style:
            font === "textbf"
              ? "bold"
              : font === "textsc"
                ? "small-caps"
                : font === "textit" || font === "emph"
                  ? "italic"
                  : "normal",
        };
      }
    }
    const items = readListItems(state, state.source, 0, meta.items);
    if (!items) return null;
    return { kind: "row", items };
  }
}

function readFigure(state: BlockState, attrs = state.node.attrs): InkNode | null | undefined {
  // Caption text in the model is decoded. Read the command's own bytes, and keep an
  // unsupported command as a protected chip beside the text that can be edited.
  const caption = ({ from, to }: { from: number; to: number }) =>
    cell(state, state.source.slice(from, to), from, true, false, true);
  if (attrs?.kind === "figure" && attrs.raw === state.source && attrs.path && attrs.editable) {
    const cap = figureCaptionRanges(state.source)[0];
    if (!cap) return null;
    state.figure = true;
    const wMatch =
      /\\includegraphics\s*\[[^\]]*\bwidth\s*=\s*(\d*(?:\.\d+)?)\s*\\(?:linewidth|textwidth|columnwidth)\b/u.exec(
        state.source,
      );
    state.figureWidth = wMatch
      ? Math.max(20, Math.min(100, Math.round(Number(wMatch[1] || "1") * 100)))
      : 80;
    return caption(cap);
  }
  if (
    attrs?.kind === "figureLayout" &&
    attrs.raw === state.source &&
    Array.isArray(attrs.sourceMeta?.panels)
  ) {
    const meta = attrs.sourceMeta;
    const captions = figureCaptionRanges(state.source);
    const captionAt = (range: FieldRange | null | undefined) =>
      range && captions.find(({ from, to }) => from <= range.to && range.from <= to);
    const panels: InkFigurePanel[] = [];
    const treeItems: InkNode[] = [];
    state.panelArtworks = new Map();
    for (const [idx, panel] of (
      meta.panels as readonly {
        tikz?: boolean;
        path?: string | null;
        panelWidth?: string | null;
        subfigure?: boolean;
        textRange?: FieldRange | null;
        captionRange?: FieldRange | null;
        graphicsOptions?: string;
        labelRange?: FieldRange | null;
      }[]
    ).entries()) {
      const panelId = `p${idx}`;
      let panelCaption: InkNode | undefined;
      const panelCap = captionAt(panel.captionRange);
      if (panelCap) {
        panelCaption = caption(panelCap);
        treeItems.push(panelCaption);
      }
      if (panel.tikz && panel.textRange?.original) {
        state.panelArtworks.set(panelId, { kind: "tikz", code: panel.textRange.original });
      } else if (panel.path) {
        state.panelArtworks.set(panelId, {
          kind: "image",
          path: panel.path,
          alt: panel.captionRange?.original ?? "",
          // The slot has the panel's width. The image keeps its own size within it.
          options: panel.graphicsOptions ?? "",
          width: "",
        });
      }
      panels.push({
        id: panelId,
        ...(panel.panelWidth ? { width: panel.panelWidth } : {}),
        ...(panelCaption ? { caption: panelCaption } : {}),
        ...(panel.subfigure ? { label: "(" + String.fromCharCode(97 + idx) + ")" } : {}),
      });
    }
    let outerCaption: InkNode | undefined;
    const cap = captionAt(meta.captionRange as FieldRange | null);
    if (cap) {
      outerCaption = caption(cap);
      treeItems.push(outerCaption);
    }
    state.figureLayout = {
      panels,
      ...(outerCaption ? { caption: outerCaption } : {}),
    };
    state.rich = true;
    return { kind: "row", items: treeItems };
  }
}

const foldSpaces = (text: string) => text.replace(/[\t\n\v\f\r ]+/gu, " ");

function readTable(state: BlockState): InkNode | null {
  const attrs = state.node.attrs;
  if (attrs?.kind !== "table") return null;
  if (attrs.raw !== state.source || !Array.isArray(attrs.cellRanges)) {
    const tab = readRawTabular(state);
    if (tab) {
      state.table = tab.table;
      return tab.tree;
    }
    return null;
  }
  const meta = attrs.sourceMeta;
  const types = state.context.setup?.tableColumnTypes;
  const style = latexVisualTablePresentation(state.source, state.context.preamble, types);
  const { rules: rowRules, spacing } = tableRowRules(
    meta?.longtable?.virtualRaw ?? state.source,
    attrs.cellRanges.length,
    types,
  );
  const layout = meta?.tableLayout as (LatexTableCellLayout | null)[][] | undefined;
  const rows: InkNode[][] = [];
  const cells: InkCell[][] = [];
  const expansions = (meta?.longtable?.expansions ?? []) as {
    from: number;
    to: number;
    virtualFrom: number;
    virtualTo: number;
  }[];
  function address(range: FieldRange | null) {
    if (!range) return null;
    let shift = 0;
    for (const e of expansions) {
      if (range.from >= e.virtualTo) shift += e.to - e.from - (e.virtualTo - e.virtualFrom);
      else if (range.to > e.virtualFrom) return null;
    }
    const from = range.from + shift,
      to = range.to + shift;
    // The model folds each run of spaces or line breaks into one space.
    return foldSpaces(state.source.slice(from, to)) === foldSpaces(range.original)
      ? withTypedSpaces(state, { from, to })
      : null;
  }
  const captionRange = address(meta?.captionRange ?? null);
  if ((attrs.caption && !captionRange) || style.notes.length || /\\caption\*/u.test(state.source)) {
    const tab = readRawTabular(state);
    if (tab) {
      state.table = tab.table;
      return tab.tree;
    }
    return null;
  }
  const caption = captionRange
    ? cell(
        state,
        state.source.slice(captionRange.from, captionRange.to),
        captionRange.from,
        true,
        false,
        true,
      )
    : undefined;
  for (const [r, line] of (attrs.cellRanges as (FieldRange | null)[][]).entries()) {
    const row: InkNode[] = [];
    const details: InkCell[] = [];
    for (const [c, range] of line.entries()) {
      const span = layout?.[r]?.[c];
      const column = style.columnEdges[c];
      if (span && (span.row !== r || span.column !== c)) continue;
      const loc = address(range);
      const start = state.fields.length;
      const saved = state.offset;
      const prior = state.invalid;
      state.invalid = false;
      let content: InkNode | null = null;
      if (loc && typeof meta?.lockedCells?.[r]?.[c] !== "string") {
        content = cell(
          state,
          state.source.slice(loc.from, loc.to),
          loc.from,
          false,
          false,
          true,
          true,
        );
        if (state.invalid) {
          content = null;
          while (state.scopes.length && state.scopes.at(-1)!.first >= start) state.scopes.pop();
          state.fields.length = state.ranges.length = start;
          state.offset = saved;
        } else
          for (let j = start; j < state.fields.length; j++) {
            state.owners[j] = { row: r, column: c, loc };
            state.fields[j] = { ...state.fields[j]!, cell: { row: r, column: c } };
          }
      }
      state.invalid = prior;
      details.push({
        column: c,
        ...(span
          ? { edges: { top: span.top, bottom: span.bottom, left: span.left, right: span.right } }
          : column
            ? { edges: { ...column, top: !!rowRules[r], bottom: !!rowRules[r + 1] } }
            : {}),
        colSpan: span?.colSpan ?? 1,
        rowSpan: span?.rowSpan ?? 1,
        alignment: span?.alignment ?? attrs.columnAlignments?.[c] ?? "left",
        locked: !content,
        ...(!content
          ? verticalCellLabel(
              state,
              loc ? state.source.slice(loc.from, loc.to) : (meta?.lockedCells?.[r]?.[c] ?? ""),
            )
          : {}),
        // A short TeX row has no source cell after its last separator.
        ...(meta?.lockedCells?.[r]?.[c] === "" ? { omitted: true } : {}),
      });
      row.push(content ?? { kind: "row", items: [] });
    }
    cells.push(details);
    rows.push(row);
  }
  const rules = rowRules.map((rule) =>
    rule === "toprule" || rule === "bottomrule"
      ? ("thick" as const)
      : rule === "midrule"
        ? ("thin" as const)
        : ("none" as const),
  );
  state.table = {
    cells,
    header: !!attrs.hasHeader,
    borderless: attrs.tableStyle !== "grid",
    presentation: tablePresentation(state, style),
    ...(caption ? { caption } : {}),
    ...(spacing.length ? { spacing } : {}),
    ...(rules.some((rule) => rule !== "none") ? { rules } : {}),
  };
  return rows.length ? { kind: "grid", env: "table", rows } : null;
}

// The title prints here but its bytes are in its declaration. A command prose cannot read
// keeps its printed form, and nothing is editable if some text has no exact place.
function readTitleLine(state: BlockState): InkNode | null {
  const title = state.context.title?.edit;
  if (!title || state.context.setup?.beamer.enabled || /\\footnote(?![A-Za-z@])/u.test(title.value))
    return null;
  const { value } = title;
  // Prose shows only the arguments of the author's own commands, not the words they add.
  const macros = state.context.setup?.math.macros ?? {};
  for (const { name } of latexSourceCommands(value.replace(/\$[^$]*\$/gu, "")))
    if (Object.hasOwn(macros, name) && (macros[name]!.args || macros[name]!.optional)) return null;
  const tree = inkProse(value, state.context, 0, value.length, 0, false, {
    allowProtectedChips: true,
  });
  if (!tree || (value.trim() && !hasEditableRun(tree))) return null;
  let notes = title.notes;
  const print = (node: InkNode): InkNode => {
    if (node.kind === "row") return { ...node, items: node.items.map(print) };
    if (node.kind !== "symbol" || !node.chip) return node;
    const { from, to } = node;
    const source = value.slice(from, to);
    const fixed = (text: string): InkNode => ({ kind: "symbol", prose: true, text, from, to });
    if (notes === undefined) return { kind: "row", presentation: "code", items: [fixed(source)] };
    return /^\\thanks(?![A-Za-z@])/u.test(source)
      ? { kind: "row", presentation: "superscript", items: [fixed("*".repeat(++notes))] }
      : fixed(latexFrontMatterText(source));
  };
  const line = registerCell(state, print(tree), value, 0, true);
  if (!state.invalid) return line;
  state.fields.length = state.ranges.length = 0;
  state.offset = 0;
  state.invalid = false;
  return null;
}

// Undefined means another reader may handle the block. Null protects the original source.
function read(state: BlockState): InkNode | null {
  if (
    state.context.title?.declarations.includes(state.block.id) ||
    (state.node.attrs?.kind === "switch" && /^\\nocite\s*\{[^{}]+\}\s*$/u.test(state.source))
  ) {
    // These declarations print through a later title or bibliography. A
    // selection between their neighbours cannot implicitly remove them.
    state.protectedRanges = [{ from: 0, to: state.source.length }];
    state.spacing = 0.05;
    return { kind: "row", items: [] };
  }
  if (state.context.title?.printId === state.block.id) {
    if (state.context.title.parts) state.hasProtectedChip = true;
    return readTitleLine(state) ?? { kind: "row", items: [] };
  }
  const raw = readRaw(state);
  if (raw !== undefined) return raw;
  const display = readDisplay(state);
  if (display !== undefined) return display;
  const scientific = readScientific(state);
  if (scientific !== undefined) return scientific;
  const text = readText(state);
  if (text !== undefined) return text;
  const figure = readFigure(state);
  if (figure !== undefined) return figure;
  return readTable(state);
}
// Generated text and caller arguments can share a single prose run.
// Only the literal parameter spans are cursor stops. Keep the original
// display offsets for all other nodes, including math and decorations.
function argumentFields(state: BlockState, view: InkBlock) {
  const origin = macroOrigins.get(state.block);
  if (!origin) return;
  const fields: InkBlock["fields"][number][] = [];
  const ranges: number[] = [];
  const visit = (node: InkNode): InkNode => {
    if (node.kind === "row") return { ...node, items: node.items.map(visit) };
    if (node.kind !== "run" || node.math || node.exit) return node;
    const index = view.fields.findIndex((field) => field.from === node.from);
    const start = state.ranges[index];
    if (start === undefined) return node;
    const inside = origin.bindings.filter(
      ({ offset, text }) =>
        start <= offset &&
        offset + text.length <= start + node.text.length &&
        node.text.slice(offset - start, offset - start + text.length) === text,
    );
    if (!inside.length) return node;
    const items: InkNode[] = [];
    let cursor = 0;
    const prefix = (end: number) => {
      if (end > cursor)
        items.push({
          ...node,
          text: node.text.slice(cursor, end),
          from: node.from + cursor,
          to: node.from + end,
        });
    };
    for (const { offset, argument, text } of inside) {
      const local = offset - start;
      prefix(local);
      // Empty occurrences have no address in the expanded text. Give
      // each an independent renderer key outside the document offsets.
      // Only ranges below are used for the physical invocation.
      const from = text ? node.from + local : -1 - fields.length;
      items.push({ ...node, text, from, to: from + text.length });
      fields.push({ ...view.fields[index]!, text, from });
      ranges.push(argument);
      cursor = local + text.length;
    }
    prefix(node.text.length);
    return { kind: "row", items };
  };
  const tree =
    view.tree && origin.bindings.length && (view.heading || state.node.type === "paragraph")
      ? visit(view.tree)
      : view.tree;
  return { view: { ...view, tree, fields, rich: true, generatedInvocation: true }, ranges };
}

export function describe(
  block: LatexVisualSourceBlock,
  gap: string,
  context: InkContext,
  gapBefore = "",
): Entry {
  const state = new BlockState(block, context, gapBefore);
  const tree = read(state);
  const titleImages = context.title?.printId === block.id ? context.title.artwork : undefined;
  if (titleImages?.length) {
    state.panelArtworks = new Map();
    for (const { id, path, options } of titleImages) {
      state.panelArtworks.set(id, { kind: "image", path, options, width: "", alt: "" });
    }
  }
  const number =
    state.figure || state.figureLayout ? context.figureNumbers.get(block.id) : undefined;
  const figurePrefix = number ? "Figure " + number + ": " : undefined;
  const view: InkBlock =
    tree && !state.invalid
      ? {
          tree,
          fields: state.fields,
          paragraph: state.node.type === "paragraph" && !state.rich,
          ...((state.node.type === "paragraph" && state.rich) || state.proseFlow
            ? { richParagraph: true }
            : {}),
          ...(state.node.type === "paragraph" && /\n[ \t]*\r?\n/u.test(gap)
            ? { paragraphBreak: true }
            : {}),
          ...(state.context.title?.printId === state.block.id
            ? {
                title: state.context.title.lines,
                ...(state.context.title.parts
                  ? {
                      titleParts: state.context.title.parts,
                      titleTargets: state.context.title.targets,
                    }
                  : {}),
                ...(titleImages?.length
                  ? {
                      titleArtworks: titleImages.map(({ id, line, offset, gapInches }) => ({
                        id,
                        line,
                        offset,
                        gapInches,
                      })),
                    }
                  : {}),
                ...(state.context.title.band ? { titleBand: state.context.title.band } : {}),
                ...(state.context.title.noteCount
                  ? { titleNoteCount: state.context.title.noteCount }
                  : {}),
              }
            : {}),
          ...(state.listing ? { listing: state.listing } : {}),
          ...(state.statement ? { statement: state.statement } : {}),
          ...(state.spacing ? { spacing: state.spacing } : {}),
          ...(state.heading ? { heading: state.heading } : {}),
          // Typeset structured math natively without disabling split and join
          // in the surrounding paragraph.
          ...(state.rich || state.requiresMathLayout ? { rich: true } : {}),
          ...(state.placeholder ? { placeholder: state.placeholder } : {}),
          ...(state.list ? { list: state.list } : {}),
          ...(state.listMarkers ? { listMarkers: state.listMarkers } : {}),
          ...(state.description ? { description: state.description } : {}),
          ...(state.examList ? { examList: state.examList } : {}),
          ...(state.algorithm ? { algorithm: state.algorithm } : {}),
          ...(state.colorBox ? { colorBox: state.colorBox } : {}),
          ...(state.slide ? { slide: state.slide } : {}),
          ...(state.slideBlock ? { slideBlock: state.slideBlock } : {}),
          ...(state.framedBox ? { framedBox: state.framedBox } : {}),
          ...(state.figure
            ? { figure: state.figure, ...(figurePrefix ? { figurePrefix } : {}) }
            : {}),
          ...(state.figureWidth !== undefined ? { figureWidth: state.figureWidth } : {}),
          ...(state.figureLayout
            ? {
                figureLayout: {
                  ...state.figureLayout,
                  ...(figurePrefix ? { prefix: figurePrefix } : {}),
                },
              }
            : {}),
          ...(state.equationNumber ? { equationNumber: state.equationNumber } : {}),
          ...(state.equationNumber &&
          /^\s*\\begin\{subequations\}/u.test(state.source) &&
          tree.kind === "row" &&
          tree.items[0]?.kind === "grid" &&
          tree.items[0].env === "aligned"
            ? {
                equationRows: tree.items[0].rows.map(
                  (_, index) =>
                    state.equationNumber!.slice(0, -1) + String.fromCharCode(97 + index) + ")",
                ),
              }
            : {}),
          ...(state.alignment ? { alignment: state.alignment } : {}),
          ...(/^\s*\\noindent\b/u.test(state.source) ? { noIndent: true } : {}),
          ...(state.context.noteStarts.has(state.block.id)
            ? { noteStart: state.context.noteStarts.get(state.block.id)! }
            : {}),
          ...(state.callout ? { callout: state.callout } : {}),
          ...(state.columns ? { columns: state.columns } : {}),
          ...(state.contents ? { contents: state.contents } : {}),
          ...(state.referenceList ? { referenceList: state.referenceList } : {}),
          ...(state.table
            ? {
                table:
                  state.table.caption &&
                  !state.table.unnumbered &&
                  state.context.tableNumbers.has(state.block.id)
                    ? {
                        ...state.table,
                        prefix: "Table " + state.context.tableNumbers.get(state.block.id) + ": ",
                      }
                    : state.table,
              }
            : {}),
          display: state.node.type !== "paragraph" && !state.proseFlow,
          pageBreak: false,
        }
      : (() => {
          // Only unnumbered delimiters have no counter or alignment state.
          // Declared commands require their original scope, so leave them in Source.
          const body =
            state.node.type === "latexDisplayMath" && state.source.length <= 2048
              ? /^(?:\\\[([\s\S]+)\\\]|\$\$([\s\S]+)\$\$)$/u.exec(state.source.trim())
              : null;
          const formula = body?.[1] ?? body?.[2];
          const preview =
            formula &&
            !Array.from(formula.matchAll(/\\([a-zA-Z]+)/gu)).some((m) =>
              Object.hasOwn(state.context.setup?.math.macros ?? {}, m[1]!),
            );
          const isPageBreak = /^\s*\\(?:newpage|clearpage)\s*$/u.test(state.source);
          return {
            tree: null,
            fields: [],
            display: false,
            pageBreak: isPageBreak,
            ...(isPageBreak
              ? {}
              : {
                  protectedBlock: {
                    label: protectedBlockLabel(state.block),
                    ...(preview ? { formula } : {}),
                  },
                }),
          };
        })();
  const origin = macroOrigins.get(block);
  const title =
    context.title?.printId === block.id && view.fields.length ? context.title.edit : undefined;
  const generated = argumentFields(state, view);
  const output = generated?.view ?? view;
  for (const field of output.fields) Object.freeze(field);
  Object.freeze(output.fields);
  return {
    view: Object.freeze(output),
    scopes: origin || title || !output.fields.length ? [] : state.scopes,
    ranges: output.fields.length ? (generated?.ranges ?? state.ranges) : [],
    ...(state.references && !title ? { references: state.references } : {}),
    singleTokenRanges: state.singleTokenRanges,
    textArgumentRanges: state.textArgumentRanges,
    placeholderReplace: state.placeholderReplace,
    source: origin?.source ?? state.source,
    owners: origin || !output.fields.length ? [] : state.owners,
    block: state.block,
    gap,
    panelArtworks: state.panelArtworks,
    hasProtectedChip: state.hasProtectedChip,
    hasOpaqueChip: state.hasOpaqueChip,
    protectedRanges: origin ? undefined : state.protectedRanges,
    sourceCells: origin || state.invalid ? undefined : state.sourceCells,
    title,
  };
}
