import { abstractScope } from "./abstractScope";
import { textSymbol, textAccent } from "./tokens";
import { isBalancedLatexSlice, matchingEnvironmentEnd } from "./syntax";
import { latexDocumentCommand } from "../latexDocumentStructure";
import {
  latexListOverlayShown,
  latexBeamerInlineAtom,
  latexBeamerAtomParts,
  withLatexBeamerSetup,
} from "../latexBeamer";
import { latexFrontMatterText } from "../latexFrontMatter";
import { slideMathOptions } from "./inkSlideMath";
import {
  bibliographyFor,
  citationLabels,
  readCitationCall,
  renderCitation,
  type CitationIndex,
  type CitationLabel,
  type InkBibliography,
} from "./inkCitations";
import { crossReferenceText } from "./inkCrossReference";
import {
  DocumentCounters,
  STEP_AND_TAG,
  numberingInput,
  labelsIn,
  numberedRows,
  numberingParts,
  numberingShorthands,
  type DisplayShorthands,
  type NumberedDisplay,
} from "./inkCounters";
import { sampleParagraphs } from "./inkSampleText";
import { macroOrigins } from "./inkBlockMacros";
import { expandMathMacro, type MacroArgument } from "./inkMathExpansion";
import { latexConditionalEnd } from "../latexConditionalSpans";
import { latexKnownConditional } from "@scientfactory/scient-document/latex";
import { latexConditionalHere, latexOwnTextOf } from "../latexOwnText";
import {
  PROSE_EXPANSION_LIMIT,
  fillProseWrapper,
  openProseStyle,
  printsProse,
  projectProseExpansion,
  proseCommands,
  proseDefinition,
  proseWordEnd,
  proseWrapper,
  readProseSwitches,
  styledProse,
  type ProseStyle,
} from "./inkProseExpansion";
import { SCIENTIFIC_ENVIRONMENTS } from "./rich";
import { latexDocumentColors } from "../latexColorBoxes";
import { plainTitle } from "./inkTitle";
import { latexHeadingSource } from "../latexHeadingSource";
import type { DocumentMathMacro } from "../latexDocumentMacros";
import { inlineLatexLiteral, latexInlineLiteralLocked } from "../latexLiteral";
import {
  latexSourceArgument,
  latexVerbatimArgumentEnd,
  latexWithoutComments,
  maskLatexSource,
} from "../latexSourceSyntax";
import type { LatexVisualSourceBlock } from "../latexVisualDocument";
import type { LatexVisualSetup } from "./model";
import { scoped, parseMath, type ParseMathOptions } from "./inkParse";
import type { InkBlock, InkCitation, InkNode, InkRowPresentation } from "../display";

// Keep targets tied to their exact occurrence even when labels are identical.
const citationsByView = new WeakMap<
  InkCitation,
  {
    keys: string;
    notes: readonly string[];
    before: () => string;
  }
>();
export function citationTarget(view: InkCitation) {
  return citationsByView.get(view);
}

export interface CustomEnvironmentStyle {
  readonly kind: "quote" | "quotation" | "verse" | "callout";
  readonly color?: string;
  readonly sans?: boolean;
  readonly scale?: number;
}

export type InkContext = {
  readonly listAccess?: LatexVisualSourceBlock["listAccess"];
  preamble: string;
  abstractScope: ReturnType<typeof abstractScope>;
  skipped: ReadonlySet<string>;
  fontScales: Readonly<Record<string, number>>;
  fontSizePt: number;
  destinations: Map<string, number>;
  equationTargets: Map<string, string>;
  bibliography?: CitationIndex;
  title: ReturnType<typeof plainTitle>;
  setup: LatexVisualSetup | undefined;
  colors: Readonly<Record<string, string>>;
  statements: Map<string, NonNullable<InkBlock["statement"]>>;
  algorithmNumbers: Map<string, string>;
  slideNumbers: Map<string, number>;
  slideTitles: Map<string, ReadonlyMap<string, string>>;
  customEnvs: Map<string, CustomEnvironmentStyle>;
  resolveLabel: ReturnType<typeof citationLabels>;
  citations: Map<string, CitationLabel>;
  numbers: Map<string, string>;
  /** Whether a label names a section, float, equation or statement environment. */
  labelTypes: Map<string, string>;
  /** Commands that stand for `\\begin` or `\\end` of a display, with its environment. */
  displayShorthands: DisplayShorthands;
  subfigures: Map<string, string>;
  tableNumbers: Map<string, string>;
  noteStarts: Map<string, number>;
  pageLeads: Set<string>;
  headingSuccessors: Map<string, number>;
  figureNumbers: Map<string, string>;
  equationNumbers: Map<string, string>;
  nestedNumbers: Map<string, string[]>;
  headings: Map<string, string>;
  headingsList: readonly {
    readonly level: number;
    readonly number: string;
    readonly label: string;
  }[];
  labelsList: readonly { readonly key: string; readonly number: string; readonly kind: string }[];
  citationsList: readonly { readonly key: string; readonly number: string }[];
};

function parseCustomEnvironments(
  preamble: string,
  colors: Readonly<Record<string, string>>,
  fontScales: InkContext["fontScales"],
): Map<string, CustomEnvironmentStyle> {
  const result = new Map<string, CustomEnvironmentStyle>();
  const re = /\\newenvironment\{([A-Za-z][A-Za-z0-9*]*)\}(?:\[\d+\])?/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(preamble)) !== null) {
    const name = m[1]!;
    const open = latexSourceArgument(preamble, m.index + m[0].length);
    const close = open && latexSourceArgument(preamble, open.end);
    if (!open || !close) continue;
    const def = open.value;
    const colorMatch = /\\color\{([A-Za-z][A-Za-z0-9-]*)\}/u.exec(def);
    const color = colorMatch ? colors[colorMatch[1]!] : undefined;
    const sans = /\\sffamily\b/u.test(def);
    let scale: number | undefined;
    for (const [cmd, factor] of Object.entries(fontScales)) {
      if (new RegExp(`\\\\${cmd}\\b`, "u").test(def)) {
        scale = factor;
        break;
      }
    }
    const kind = /\\begin\{quote\}/u.test(def)
      ? "quote"
      : /\\begin\{quotation\}/u.test(def)
        ? "quotation"
        : /\\begin\{verse\}/u.test(def)
          ? "verse"
          : "callout";
    result.set(name, {
      kind,
      ...(color ? { color } : {}),
      ...(sans ? { sans } : {}),
      ...(scale !== undefined ? { scale } : {}),
    });
  }
  return result;
}

// Resolve section, theorem, equation, table, figure and citation counters from the document sequence.
// Only standalone sequences of literal counter commands can disappear
// from the page. Mixed or computed commands retain their protected view.
export function counterCommands(value: string) {
  const changes = [];
  let at = 0;
  const command =
    /\s*\\(setcounter|addtocounter)\s*\{(chapter|section|subsection|subsubsection|equation|figure|table)\}\s*\{\s*([+-]?\d{1,9})\s*\}/uy;
  while (at < value.length) {
    command.lastIndex = at;
    const match = command.exec(value);
    if (!match) return changes.length && !value.slice(at).trim() ? changes : undefined;
    changes.push({ name: match[2]!, add: match[1] === "addtocounter", value: Number(match[3]) });
    at = command.lastIndex;
  }
  return changes.length ? changes : undefined;
}

export const numberedDisplays = new WeakSet<InkNode>();

/** Environments with no counter, where a `\label` names whatever surrounds them. */
const UNNUMBERED_ENVIRONMENT =
  /^(?:abstract|proof|center|flushleft|flushright|quote|quotation|verse|itemize|description|multicols\*?|minipage|widetext|sloppypar|landscape|framed|small|appendix|appendices)$/u;

export function inkContext(
  blocks: readonly LatexVisualSourceBlock[],
  preamble: string,
  fontScales: InkContext["fontScales"],
  fontSizePt: number,
  setup?: LatexVisualSetup,
  external?: InkBibliography,
  ruledTitle = false,
): InkContext {
  const colors = latexDocumentColors(preamble);
  const customEnvs = parseCustomEnvironments(preamble, colors, fontScales);
  const numbers = new Map<string, string>(),
    labelTypes = new Map<string, string>(),
    subfigures = new Map<string, string>(),
    tableNumbers = new Map<string, string>(),
    figureNumbers = new Map<string, string>(),
    equationNumbers = new Map<string, string>(),
    nestedNumbers = new Map<string, string[]>(),
    headings = new Map<string, string>();
  const headingsList: { level: number; number: string; label: string }[] = [];
  const labelsList: { key: string; number: string; kind: string }[] = [];
  const citationsList: { key: string; number: string }[] = [];
  const input = numberingInput(preamble);
  const skipped = new Set<string>();
  const counters = new DocumentCounters(
    input.preamble,
    setup,
    blocks.some((block) => block.source.trimStart().startsWith("\\chapter")),
  );
  const shorthands = displayShorthands(input.preamble);
  const numbering = numberingShorthands(input.preamble, shorthands);
  // mathtools' showonlyrefs numbers only the equations that `\eqref` points to.
  const shownEquations = /\\mathtoolsset\s*\{[^{}]*\bshowonlyrefs\b(?!\s*=\s*false)/u.test(
    latexWithoutComments(preamble),
  )
    ? new Set(
        blocks.flatMap(({ source }) =>
          Array.from(source.matchAll(/\\(?:eqref|refeq)\s*\{([^{}]*)\}/gu), (match) => match[1]!),
        ),
      )
    : undefined;
  let eqPrefix: string | undefined;
  let tableCounter = 0;
  const noteStarts = new Map<string, number>();
  const pageLeads = new Set<string>();
  const headingSuccessors = new Map<string, number>();
  let noteNumber = 1;
  let startsPage = true;
  let figureCounter = 0;
  let algorithmCounter = 0;
  let slideCounter = 0;
  const statements: InkContext["statements"] = new Map();
  const algorithmNumbers = new Map<string, string>();
  const slideNumbers = new Map<string, number>();
  const slideTitles = new Map<string, ReadonlyMap<string, string>>();
  let titleFields = new Map<string, string>();
  const citations = new Map<string, CitationLabel>();
  const resolveLabel = citationLabels(preamble);
  const destinations = new Map<string, number>();
  const equationTargets = new Map<string, string>();
  let bibliography: InkContext["bibliography"];
  let destination = -1;
  const record = (key: string, value: string, kind: string, type = kind) => {
    labelTypes.set(key, type);
    if (numbers.has(key)) destinations.delete(key);
    else destinations.set(key, destination);
    numbers.set(key, numbers.has(key) ? "" : value);
    if (kind === "equation" && value) equationTargets.set(key, "(" + value + ")");
    labelsList.push({ key, number: value, kind });
  };

  const nextEquation = () => {
    const printed = counters.step("equation");
    // A project macro can install its own prefix before its section.
    const value = counters.value("equation");
    return (eqPrefix === undefined || value === undefined ? printed : eqPrefix + value) ?? "";
  };
  /** What a `\label` names where it stands. Undefined where a list or float has its own number. */
  type Place = { number: string; kind: string; type?: string } | undefined;
  let place: Place = { number: "", kind: "heading" };
  let unclosed = "";
  const recordPlace = (key: string, at: Place) => {
    if (at) record(key, at.number, at.kind, at.type);
  };
  /** Numbers the rows of one display, and resolves their labels. */
  function numberRows(display: NumberedDisplay, next: () => string) {
    let first = "";
    let labels: string[] = [];
    for (const row of numberedRows(display)) {
      // LaTeX carries a label on a row without a number to the next row that has one.
      labels.push(...labelsIn(row));
      const steps = STEP_AND_TAG.test(row);
      const tag = !steps && /\\tag(?![A-Za-z])\*?\s*(?:\{([^{}\\$]*)\})?/u.exec(row);
      let number = tag ? (tag[1] ?? "") : undefined;
      if (!tag) {
        if (!steps && (display.env.endsWith("*") || /\\(?:notag|nonumber)(?![A-Za-z])/u.test(row)))
          continue;
        if (shownEquations && !labels.some((label) => shownEquations.has(label))) {
          for (const label of labels) recordPlace(label, place);
          labels = [];
          continue;
        }
        number = next();
        first ||= number;
      }
      for (const label of labels) record(label, number!, "equation");
      labels = [];
    }
    for (const label of labels) record(label, "", "equation");
    return first;
  }
  /** Counts a heading and resolves the labels in its title. */
  function numberHeading(command: string, labels: readonly string[]) {
    const printed = counters.stepHeading(command);
    if (printed) {
      // cleveref calls everything after `\appendix` an appendix. hyperref names only its first level so.
      const type = !counters.appendix
        ? command
        : command === "chapter" || (command === "section" && !counters.chapters)
          ? "appendix"
          : "appendix-" + command;
      place = { number: printed.reference ?? "", kind: "heading", type };
    }
    for (const label of labels) recordPlace(label, place);
    return printed?.number ?? "";
  }
  /**
   * Follows everything in one block that changes, prints or labels a number, in source order.
   * Returns the numbers of the heading it is and of the statement that wraps it.
   */
  function scan(text: string, blockId: string, whole: boolean) {
    const nested: string[] = [];
    // An author's own `\be … \ee` can run across several blocks.
    const source = unclosed ? unclosed + "\n" + text : text;
    let continued = !!unclosed;
    unclosed = "";
    const open: { env: string; outer: Place; next?: () => string }[] = [];
    let heading = "";
    let statement: string | undefined;
    for (const part of numberingParts(source, numbering)) {
      if (part.kind === "change") {
        const { change } = part;
        counters.apply(change);
        if (change.kind === "step" && change.labels)
          place = {
            number: counters.reference(change.name) ?? "",
            kind: change.name === "equation" ? "equation" : "heading",
            type: change.name,
          };
        if (!change.grouped && (change.kind === "set" || change.kind === "add")) {
          const next = (current: number) =>
            change.kind === "add" ? current + (change.value ?? 0) : (change.value ?? current);
          if (change.name === "figure") figureCounter = next(figureCounter);
          else if (change.name === "table") tableCounter = next(tableCounter);
        }
      } else if (part.kind === "appendix") {
        const number = counters.startAppendix(part.command, part.starred);
        if (number !== undefined) place = { number, kind: "heading", type: "appendix" };
      } else if (part.kind === "matter") counters.startMatter(part.main);
      else if (part.kind === "heading") heading = numberHeading(part.command, part.labels);
      else if (part.kind === "label") recordPlace(part.key, place);
      else if (part.kind === "uncounted") counters.forget("equation");
      else if (part.kind === "unclosed") unclosed = source.slice(part.at);
      else if (part.kind === "display") {
        const number = numberRows(part, open.findLast(({ next }) => next)?.next ?? nextEquation);
        if (whole && number) equationNumbers.set(blockId, "(" + number + ")");
        if (part.env === "equation" && !continued) nested.push(number && "(" + number + ")");
        continued = false;
      } else if (part.kind === "open") {
        const { env } = part;
        const outer = place;
        if (env === "subequations") {
          const base = nextEquation();
          if (whole && base) equationNumbers.set(blockId, "(" + base + ")");
          place = { number: base, kind: "equation" };
          let letter = 0;
          const next = () => {
            const sub = letter++;
            return base && sub < 26 ? base + String.fromCharCode(97 + sub) : "";
          };
          open.push({ env, outer, next });
        } else {
          const number = counters.stepStatement(env, setup);
          if (!open.length) statement ??= number ?? "";
          if (number !== undefined) place = { number, kind: "theorem", type: env };
          else if (!UNNUMBERED_ENVIRONMENT.test(env)) place = undefined;
          open.push({ env, outer });
        }
      } else {
        const at = open.findLastIndex(({ env }) => env === part.env);
        if (at >= 0) place = open.splice(at)[0]!.outer;
      }
    }
    if (open.length) place = open[0]!.outer;
    if (!whole && nested.length) nestedNumbers.set(blockId, nested);
    return { heading, statement };
  }
  for (const b of blocks) {
    destination++;
    const prologue = macroOrigins.get(b)?.prologue;
    if (prologue) {
      eqPrefix = prologue.prefix ?? eqPrefix;
      for (const [name, value] of prologue.counters) counters.set(name, value);
    }
    const source = input.read(b.source);
    // LaTeX never reads this block.
    if (source !== b.source && !source.trim()) {
      skipped.add(b.id);
      continue;
    }
    // Nothing but text and formulas can stand inside a display.
    if (
      unclosed &&
      (unclosed.length > 20_000 || (b.node.type !== "paragraph" && b.node.type !== "latexRawBlock"))
    ) {
      counters.forget("equation");
      unclosed = "";
    }
    const scanned = scan(source, b.id, b.node.type === "latexDisplayMath");
    if (startsPage) pageLeads.add(b.id);
    startsPage = /^\s*\\(?:newpage|clearpage)\s*$/u.test(b.source);
    if (b.source.includes("\\footnote") && b.node.attrs?.environment !== "lstlisting") {
      noteStarts.set(b.id, noteNumber);
      noteNumber += b.source.match(/\\footnote\s*\{/gu)?.length ?? 0;
    }
    if (b.node.type === "latexRawBlock") {
      const trimmedRaw = b.source.trim();
      // Register labels inside raw blocks so cross-references in editable prose still resolve.
      if (/^\\begin\{table\b/u.test(trimmedRaw)) {
        tableCounter++;
        tableNumbers.set(b.id, String(tableCounter));
        const label = /\\label\{([^{}\\%\s]+)\}/u.exec(b.source);
        if (label) record(label[1]!, String(tableCounter), "table");
      } else if (/^\\begin\{figure\b/u.test(trimmedRaw)) {
        figureCounter++;
        const figNum = String(figureCounter);
        figureNumbers.set(b.id, figNum);
        const subRe = /\\begin\{subfigure\}[\s\S]*?\\end\{subfigure\}/gu;
        const subLabels = new Set<string>();
        let subIdx = 0;
        for (const subMatch of b.source.matchAll(subRe)) {
          const sl = /\\label\{([^{}\\%\s]+)\}/u.exec(subMatch[0]);
          if (sl) {
            subLabels.add(sl[1]!);
            const letter = String.fromCharCode(97 + subIdx);
            subfigures.set(sl[1]!, letter);
            record(sl[1]!, figNum + letter, "figure");
          }
          subIdx++;
        }
        for (const lm of b.source.matchAll(/\\label\{([^{}\\%\s]+)\}/gu)) {
          if (!subLabels.has(lm[1]!)) record(lm[1]!, figNum, "figure");
        }
      } else {
        // Also index any figures nested inside a proof/statement raw block.
        for (const figMatch of b.source.matchAll(/\\begin\{figure\b[\s\S]*?\\end\{figure\}/gu)) {
          figureCounter++;
          const fl = /\\label\{([^{}\\%\s]+)\}/u.exec(figMatch[0]);
          if (fl) record(fl[1]!, String(figureCounter), "figure");
        }
        const env = /^\\begin\{([A-Za-z]+\*?)\}/u.exec(trimmedRaw)?.[1];
        const statement = env && existingStatementStyle(env, setup, scanned.statement);
        if (statement) statements.set(b.id, statement);
        else if (env === "proof" || env === "abstract") {
          statements.set(b.id, {
            label: env === "abstract" ? "Abstract" : "Proof",
            italic: false,
            end: env === "proof" && !!setup?.declarations.defaultProofEnd,
            environment: env,
          });
        }
      }
      continue;
    }
    const attrs = b.node.attrs;
    if (
      attrs?.kind === "table" ||
      ((b.node.type === "paragraph" || b.node.type === "latexScientific") &&
        /\\begin\{(?:table|longtable)\b/u.test(b.source))
    ) {
      tableCounter++;
      tableNumbers.set(b.id, String(tableCounter));
      const label = /\\label\{([^{}\\%]+)\}/u.exec(b.source);
      if (label) record(label[1]!.trim(), String(tableCounter), "table");
    }
    if (attrs?.kind === "figure" || attrs?.kind === "figureLayout") {
      figureCounter++;
      const figNum = String(figureCounter);
      figureNumbers.set(b.id, figNum);
      const panels = Array.isArray(attrs.sourceMeta?.panels) ? attrs.sourceMeta.panels : [];
      const subLabels = new Set<string>();
      panels.forEach(
        (
          panel: { labelRange?: { original?: string } | null; subfigure?: boolean },
          idx: number,
        ) => {
          const key = panel?.labelRange?.original;
          if (key) {
            subLabels.add(key);
            const letter = String.fromCharCode(97 + idx);
            subfigures.set(key, letter);
            record(key, figNum + letter, "figure");
          }
        },
      );
      if (typeof attrs.label === "string" && attrs.label) {
        record(attrs.label, figNum, "figure");
      } else {
        for (const m of b.source.matchAll(/\\label\{([^{}\\%\s]+)\}/gu)) {
          if (!subLabels.has(m[1]!)) record(m[1]!, figNum, "figure");
        }
      }
    }
    if (
      attrs?.kind === "bibliography" &&
      attrs.sourceMeta?.externalBibliography &&
      external &&
      !bibliography
    ) {
      const entries = bibliographyFor(blocks, external, resolveLabel);
      bibliography = { block: destination, entries, keys: new Set(entries.map((e) => e.key)) };
      for (const entry of entries) {
        citations.set(entry.key, entry);
        citationsList.push({ key: entry.key, number: entry.label });
      }
    }
    if (attrs?.kind === "bibliography" && attrs.sourceMeta?.bibliographySource) {
      for (const [index, entry] of (attrs.sourceMeta.entries ?? []).entries()) {
        const citation = resolveLabel(entry.displayLabel ?? "", index);
        citations.set(entry.key, citations.has(entry.key) ? { label: "" } : citation);
        citationsList.push({ key: entry.key, number: citation.label });
      }
    }
    // A graphic containing a figure can itself be classified as a protected float.
    if (
      setup?.beamer.enabled &&
      (attrs?.kind === "documentCommand" || b.source.startsWith("\\titlegraphic"))
    ) {
      const command = latexDocumentCommand(b.source);
      if (
        command &&
        command.end === b.source.length &&
        /^(title|subtitle|author|institute|date|titlegraphic)$/u.test(command.name)
      ) {
        titleFields = new Map(titleFields).set(command.name, command.value);
      }
    }
    if (b.node.type === "latexScientific" && attrs) {
      const env = attrs.environment ?? "";
      const layoutKind = attrs.layout?.kind as string | undefined;
      if (layoutKind === "algorithm" && attrs.layout?.floating !== false) {
        algorithmCounter++;
        algorithmNumbers.set(b.id, "Algorithm " + algorithmCounter);
        const algLabel =
          typeof attrs.layout?.label === "string" && attrs.layout.label
            ? attrs.layout.label
            : /\\label\{([^{}\\%\s]+)\}/u.exec(b.source)?.[1];
        if (algLabel) record(algLabel, String(algorithmCounter), "algorithm");
      }
      if (layoutKind === "slide") {
        slideCounter++;
        slideNumbers.set(b.id, slideCounter);
        if (titleFields.size && /\\(?:titlepage|maketitle)\b/u.test(b.source))
          slideTitles.set(b.id, titleFields);
      }
      if (layoutKind === "framedFigure") {
        figureCounter++;
        const figLabel =
          typeof attrs.label === "string" && attrs.label
            ? attrs.label
            : /\\label\{([^{}\\%\s]+)\}/u.exec(b.source)?.[1];
        if (figLabel) record(figLabel, String(figureCounter), "figure");
      }
      const statement = existingStatementStyle(env, setup, scanned.statement);
      if (statement) statements.set(b.id, statement);
    }
    if (b.node.type !== "heading") continue;
    const next = blocks[destination + 1]?.node;
    const nextHeading =
      next?.type === "heading" ? latexHeadingSource(blocks[destination + 1]!.source) : undefined;
    const levelAfter =
      nextHeading?.command === "paragraph"
        ? 4
        : nextHeading?.command === "subparagraph"
          ? 5
          : next?.type === "heading"
            ? Number(next.attrs?.level)
            : 0;
    headingSuccessors.set(b.id, levelAfter >= 1 && levelAfter <= 5 ? levelAfter : 0);
    const info = latexHeadingSource(b.source);
    if (!info || info.starred) continue;
    const level = ["section", "subsection", "subsubsection"].indexOf(info.command);
    if (level < 0 && info.command !== "chapter") continue;
    if (level < 0) continue;
    const number = scanned.heading;
    if (number) headings.set(b.id, number);
    headingsList.push({
      level: level + 1,
      number,
      label: b.source.slice(info.title.from, info.title.to).trim(),
    });
  }
  return {
    abstractScope: abstractScope(blocks, preamble, setup?.math.packages.loaded),
    skipped,
    numbers,
    labelTypes,
    displayShorthands: shorthands,
    destinations,
    equationTargets,
    ...(bibliography ? { bibliography } : {}),
    subfigures,
    tableNumbers,
    noteStarts,
    pageLeads,
    headingSuccessors,
    figureNumbers,
    equationNumbers,
    nestedNumbers,
    colors,
    customEnvs,
    fontScales,
    fontSizePt,
    preamble,
    setup,
    statements,
    algorithmNumbers,
    slideNumbers,
    slideTitles,
    citations,
    resolveLabel,
    headings,
    headingsList,
    labelsList,
    citationsList,
    title: plainTitle(preamble, blocks, ruledTitle),
  };
}

export const proseMarks: ReadonlyMap<string, InkRowPresentation> = new Map([
  ["textbf", "bold"],
  ["textit", "italic"],
  ["emph", "italic"],
  ["underline", "underline"],
  ["texttt", "code"],
  ["sout", "strike"],
  ["textsf", "sans"],
  ["textrm", "serif"],
  ["textup", "serif"],
  ["textsc", "serif"],
  ["textnormal", "serif"],
  ["textmd", "serif"],
  ["textsl", "italic"],
]);

// A newly authored statement has no document counter until the edit commits.
// Its editable body and styling still come from the document declaration.
export function statementStyle(env: string, setup?: LatexVisualSetup, number = "") {
  const declaration = setup?.declarations.environments.get(env);
  if (declaration?.kind === "theorem") {
    return {
      label: declaration.title + (number ? " " + number : ""),
      italic: declaration.style === "plain",
      end: false,
      environment: env,
    };
  }
  if (!declaration && (env === "abstract" || env === "proof")) {
    return {
      label: env === "abstract" ? "Abstract" : "Proof",
      italic: false,
      end: env === "proof" && !!setup?.declarations.defaultProofEnd,
      environment: env,
    };
  }
}

// For projection only. The insertion command still requires a declared style.
export function existingStatementStyle(env: string, setup?: LatexVisualSetup, number = "") {
  const declared = statementStyle(env, setup, number);
  if (declared) return declared;
  if (
    !setup?.declarations.environments.has(env) &&
    !setup?.declarations.unsupported.has(env) &&
    (SCIENTIFIC_ENVIRONMENTS.has(env) || env === "thm" || env === "notation")
  ) {
    // Imported text can precede its definitions. Keep the visible
    // environment editable without synthesizing counters or declarations.
    const name = env === "thm" ? "theorem" : env;
    return {
      label: name.charAt(0).toUpperCase() + name.slice(1),
      italic: ["theorem", "lemma", "proposition", "corollary", "claim"].includes(name),
      end: false,
      environment: env,
    };
  }
}

const DISPLAY_SHORTHAND =
  /\\(?:(?:re)?newcommand\*?|providecommand\*?|def)\s*\{?\s*\\([A-Za-z]+)\s*\}?\s*\{\s*\\(begin|end)\{((?:equation|align|eqnarray|gather|multline|displaymath)\*?)\}\s*\}/gu;

const NUMBERED_DISPLAY =
  /\\(?:begin\s*\{(?:equation|align|alignat|flalign|eqnarray|gather|multline|dmath|subequations)\}|equation(?![A-Za-z]))/u;

/** Commands that only open or only close a display environment, and those that hide a whole one. */
function displayShorthands(preamble: string): DisplayShorthands {
  const source = latexWithoutComments(preamble);
  const open = new Map<string, string>();
  const close = new Map<string, string>();
  const hidden = new Set<string>();
  for (const match of source.matchAll(DISPLAY_SHORTHAND))
    (match[2] === "begin" ? open : close).set(match[1]!, match[3]!);
  if (NUMBERED_DISPLAY.test(source))
    for (const match of source.matchAll(
      /\\(?:((?:re)?newenvironment)|(?:re)?newcommand|providecommand|def)(?![A-Za-z])\s*\*?\s*\{?\s*\\?([A-Za-z]+)\s*\}?[^{}\\]*(?=\{)/gu,
    )) {
      const body = latexSourceArgument(source, match.index + match[0].length)?.value;
      if (body && !open.has(match[2]!) && NUMBERED_DISPLAY.test(body))
        hidden.add((match[1] ? "{" : "\\") + match[2]);
    }
  return { open, close, hidden };
}

/** Whether a source may hold a numbered display, in full or through the author's own commands. */
export function numbersDisplays(source: string, { open, hidden }: DisplayShorthands): boolean {
  if (NUMBERED_DISPLAY.test(source)) return true;
  if (!open.size && !hidden.size) return false;
  return Array.from(source.matchAll(/\\(?:begin\s*\{([A-Za-z]+\*?)\}|([A-Za-z]+))/gu)).some(
    (match) =>
      match[1] ? hidden.has("{" + match[1]) : open.has(match[2]!) || hidden.has("\\" + match[2]),
  );
}

/** `\\qedhere` prints the end mark where it stands, so the proof prints none after its last line. */
export function placesProofEnd(body: string) {
  return /\\qedhere(?![A-Za-z@])/u.test(latexWithoutComments(body));
}

export function statementBody(source: string, env: string) {
  const open = "\\begin{" + env + "}",
    close = "\\end{" + env + "}";
  if (!source.startsWith(open) || !source.endsWith(close)) return;
  let from = open.length;
  const title = latexSourceArgument(source, from, "[", "]");
  if (title) from = title.end;
  const match = /^\s*\\label\{([^{}\\%\s]+)\}/u.exec(source.slice(from));
  if (match) from += match[0].length;
  const body = source.slice(from, -close.length);
  return {
    title,
    label: match?.[1],
    // Only the wrapper line breaks are structural. A space can temporarily
    // become the first or last character of a field during ordinary typing.
    from: from + (/^\r?\n/u.exec(body)?.[0].length ?? 0),
    to: source.length - close.length - (/\r?\n$/u.exec(body)?.[0].length ?? 0),
  };
}

function hasChip(node: InkNode, from: number, to: number): boolean {
  if (node.kind === "symbol") return !!node.chip && node.from === from && node.to === to;
  return node.kind === "row" && node.items.some((item) => hasChip(item, from, to));
}

// A citation printed by a macro follows the words before the call, not those in the definition.
function placeCitations(nodes: readonly InkNode[], text: string, position: number) {
  for (const node of nodes) {
    if (node.kind === "row") placeCitations(node.items, text, position);
    const target = node.kind === "symbol" && node.citation && citationsByView.get(node.citation);
    if (target)
      citationsByView.set(node.citation!, {
        ...target,
        before: () => text.slice(0, position).replace(/\\([%&_#$])/gu, "$1"),
      });
  }
}

function skipBalancedGroup(
  text: string,
  pos: number,
  end: number,
): { from: number; to: number; end: number } | null {
  if (pos >= end || text[pos] !== "{") return null;
  const from = pos + 1;
  let i = from;
  let depth = 1;
  while (i < end && depth > 0) {
    const ch = text[i]!;
    if (ch === "\\" && i + 1 < end) {
      i += 2;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    if (depth > 0) i++;
  }
  if (depth !== 0 || text[i] !== "}") return null;
  return { from, to: i, end: i + 1 };
}

// Display-only punctuation, references, counters and macro output must never
// turn into writable offsets. Literal leaves retain the exact input positions.
export function inkProse(
  text: string,
  context: InkContext,
  start = 0,
  end = text.length,
  depth = 0,
  proof = false,
  options?: ParseMathOptions & { readonly literalUrls?: boolean },
): InkNode | null {
  if (depth >= 24 || start > end) return null;
  const items: InkNode[] = [];
  let at = start;
  const commands = proseCommands(context.preamble, context.setup?.math, context);
  const fixed = (
    value: string,
    to: number,
    opts?: {
      citation?: InkCitation;
      reference?: boolean;
      destination?: number | undefined;
      equationTarget?: string | undefined;
      pageReference?: boolean;
      chip?: boolean;
      footnote?: boolean;
    },
  ) => {
    // A tie followed by a citation is two separately selectable objects.
    // Deleting one must not consume the other.
    const previous = items.at(-1);
    if (opts?.reference && previous?.kind === "symbol" && previous.text === "\u00a0")
      items.push({ kind: "run", math: false, text: "", from: at, to: at });
    items.push({
      kind: "symbol",
      text: value,
      from: at,
      to,
      prose: true,
      ...(opts?.citation ? { citation: opts.citation } : {}),
      ...(opts?.reference ? { reference: true } : {}),
      ...(opts?.destination !== undefined ? { destination: opts.destination } : {}),
      ...(opts?.pageReference ? { pageReference: true } : {}),
      ...(opts?.equationTarget ? { equationTarget: opts.equationTarget } : {}),
      ...(opts?.chip ? { chip: true } : {}),
      ...(opts?.footnote ? { footnote: true } : {}),
    });
    // At a paragraph end or before another nonliteral token, there is no
    // following text run to take the caret after inserting a reference.
    if (opts?.reference && (to === end || /[\\$%~\n\r\t{}]/u.test(text[to]!)))
      items.push({ kind: "run", math: false, text: "", from: to, to });
    at = to;
  };
  while (at < end) {
    const ch = text[at]!;
    if (ch === "%") {
      const nl = text.indexOf("\n", at);
      at = nl < 0 || nl >= end ? end : nl + 1;
      continue;
    }
    if (ch === "~") {
      fixed("\u00a0", at + 1);
      continue;
    }
    if (ch === "\n" || ch === "\r" || ch === "\t") {
      // Spaces on a blank source line belong to the paragraph break.
      // Leave indentation on the next nonblank line in its editable run.
      const gap = /^(?:[\r\n\t]| +(?=\r?\n))+/u.exec(text.slice(at, end))![0];
      fixed(/\n[ \t]*\r?\n/u.test(gap) ? "\n\n" : " ", at + gap.length);
      continue;
    }
    // A matched closing brace is consumed by readGroup. A stray one
    // cannot be a literal run and must fail inside the current child.
    if (ch === "}") return null;
    if (ch === "{") {
      // An empty group separating a command from the following literal
      // text has no caret of its own. Keep a lone empty group editable.
      if (at + 2 < end && text[at + 1] === "}" && !/[\\$%~\n\r\t{}]/u.test(text[at + 2]!)) {
        at += 2;
        continue;
      }
      if (!readGroup()) return null;
      continue;
    }
    if (ch === "$" || text.startsWith("\\(", at) || text.startsWith("\\[", at)) {
      if (!readMath(ch)) return null;
      continue;
    }
    if (ch === "\\") {
      if (!readEscape()) return null;
      continue;
    }
    const from = at++;
    while (at < end && !/[\\$%~\n\r\t{}]/u.test(text[at]!)) at++;
    items.push({ kind: "run", math: false, text: text.slice(from, at), from, to: at });
  }
  if (!items.length && start === end)
    items.push({ kind: "run", math: false, text: "", from: start, to: end });
  return { kind: "row", items };

  // Successful readers consume input by advancing at. Failure protects the source.
  function readGroup(grp = skipBalancedGroup(text, at, end)): boolean {
    // Scoped style switches: {\LARGE\bfseries Title}, {\em mesh}, {\sffamily\color{lake} ...}
    if (!grp) return false;
    let inner = grp.from;
    if (seminarOverlays()) {
      const overlay = /^\s*\\overlay\s*\d+\s*/u.exec(text.slice(inner, grp.to));
      if (overlay) inner += overlay[0].length;
    }
    const { style, end: from } = readProseSwitches(text, inner, grp.to, commands, {
      lenient: true,
    });
    const body = inkProse(text, context, from, grp.to, depth + 1, proof, options);
    if (!body) return false;
    items.push(styledProse(style, body));
    at = grp.end;
    return true;
  }
  function readMath(ch: string): boolean {
    const close =
      ch === "$" ? (text[at + 1] === "$" ? "$$" : "$") : text[at + 1] === "[" ? "\\]" : "\\)";
    const from = at + close.length;
    const last = mathEnd(close, from);
    if (last <= from || last + close.length > end) return false;
    const display = close === "\\]" || close === "$$";
    let to = last;
    if (proof && display) {
      const qed = /\\qedhere\s*$/u.exec(text.slice(from, last));
      if (qed) to = from + qed.index;
    }
    const math = parseMath(
      text,
      from,
      to,
      context.setup?.math.macros ?? {},
      slideMathOptions(context, { ...options, display }),
    );
    if (!math && display) return protectedDisplay(from, last, last + close.length);
    if (!math) {
      // Keep a complete but unsupported inline expression visible verbatim.
      // Ambiguous delimiters or comments could turn the following prose into
      // part of the expression, so leave the whole block protected then.
      if (!options?.allowProtectedChips) return false;
      const body = text.slice(from, last);
      if (
        /%|\\(?:[()[\]]|begin\b|end\b|verb\b)|\\$/u.test(body.replace(/\\[%$]/gu, "")) ||
        text[last + close.length] === "$" ||
        !isBalancedLatexSlice(body)
      )
        return false;
      options.onProtectedChip?.();
      fixed(text.slice(at, last + close.length), last + close.length, { chip: true });
      return true;
    }
    items.push({
      kind: "row",
      presentation: display ? "display" : "math",
      items: [scoped(math, at, last + close.length)],
    });
    if (to !== last) fixed("\u25a1", last + close.length);
    at = last + close.length;
    return true;
  }
  // An escaped dollar prints one, and a dollar inside a group opens text or math of its own.
  function mathEnd(close: string, from: number): number {
    for (let index = from, braces = 0; index < end; index++) {
      if (!braces && text.startsWith(close, index)) return index;
      const ch = text[index];
      if (ch === "\\") index++;
      else if (ch === "%") {
        index = text.indexOf("\n", index);
        if (index < 0) return -1;
      } else if (ch === "{") braces++;
      else if (ch === "}" && --braces < 0) return -1;
    }
    return -1;
  }
  // A display Visual cannot read is set off by its own delimiters. Protect the formula alone,
  // and keep the prose around it editable. Its counter still advances.
  function protectedDisplay(from: number, to: number, close: number, env?: string): boolean {
    if (!options?.allowProtectedChips || !isBalancedLatexSlice(text.slice(from, to))) return false;
    // A delimiter inside a comment closes nothing.
    if (maskLatexSource(text).slice(to, close) !== text.slice(to, close)) return false;
    options.onProtectedChip?.();
    const label = env === "equation" && /\\label\{([^{}\\%\s]+)\}/u.exec(text.slice(from, to));
    const number = label && context.numbers.get(label[1]!);
    const display: InkNode = {
      kind: "row",
      presentation: "display",
      ...(number ? { equationNumber: "(" + number + ")" } : {}),
      items: [
        { kind: "symbol", prose: true, chip: true, text: "\u2b1a Equation", from: at, to: close },
      ],
    };
    if (env === "equation") numberedDisplays.add(display);
    items.push(display);
    at = close;
    return true;
  }
  // `\\be … \\ee` for `\\begin{equation} … \\end{equation}`. What stands between them is math, so
  // it must never read as prose, even when Visual cannot draw it.
  function readShorthand(tail: string): boolean | undefined {
    const name = /^\\([A-Za-z]+)/u.exec(tail)?.[1];
    const env = name && context.displayShorthands.open.get(name);
    if (!env) return;
    const from = at + name.length + 1;
    const masked = maskLatexSource(text);
    const command = /(?<!\\)(?:\\\\)*\\([A-Za-z]+)/gu;
    command.lastIndex = from;
    for (let match; (match = command.exec(masked)) && command.lastIndex <= end;) {
      if (context.displayShorthands.close.get(match[1]!) !== env) continue;
      const close = command.lastIndex,
        to = close - match[1]!.length - 1;
      const math =
        /^(?:equation\*?|displaymath)$/u.test(env) &&
        parseMath(
          text,
          from,
          to,
          context.setup?.math.macros ?? {},
          slideMathOptions(context, { ...options, display: true }),
        );
      if (!math) return protectedDisplay(from, to, close, env);
      const label = /\\label\{([^{}\\%\s]+)\}/u.exec(masked.slice(from, to));
      const number = label && context.numbers.get(label[1]!);
      const display: InkNode = {
        kind: "row",
        presentation: "display",
        ...(number ? { equationNumber: "(" + number + ")" } : {}),
        items: [math],
      };
      if (env === "equation") numberedDisplays.add(display);
      items.push(display);
      at = close;
      return true;
    }
    // The block reader may place the closing macro on a separate line
    // in the next block. Keep this fragment opaque and unnumbered while
    // leaving any preceding prose editable.
    return protectedDisplay(from, end, end);
  }
  // A bare switch lasts until the group or argument around it closes.
  function readSwitch(name: string, cursor: number): boolean | undefined {
    if (/^(?:rm|rmfamily|normalfont|upshape|mdseries|sc|scshape)$/u.test(name)) {
      at = cursor;
      while (at < end && text[at] === " ") at++;
      return true;
    }
    // In running text a visible switch can reach past the block, so it stays a chip there.
    if (!depth) return;
    const { style, end: to, found } = readProseSwitches(text, at, end, commands, { limit: 1 });
    return found ? readStyled(style, to) : undefined;
  }
  function readStyled(style: ProseStyle, cursor: number): boolean {
    while (cursor < end && text[cursor] === " ") cursor++;
    const body = inkProse(text, context, cursor, end, depth + 1, proof, options);
    if (!body) return false;
    items.push(styledProse(style, body));
    at = end;
    return true;
  }
  // `\\begingroup … \\endgroup`, and an environment named after a switch, hold a style as braces do.
  function readScope(tail: string): boolean | undefined {
    const open = /^\\(?:(begin|b)group(?![A-Za-z@])|begin\{([A-Za-z]+)\})/u.exec(tail);
    if (!open) return;
    const env = open[2];
    const switches = env
      ? readProseSwitches("\\" + env, 0, env.length + 1, commands, { limit: 1 })
      : undefined;
    if (env && (!switches!.found || context.customEnvs.has(env))) return;
    const pair = env
      ? new RegExp(`\\\\(?:(begin)|end)\\{${env}\\}`, "gu")
      : open[1] === "b"
        ? /\\(?:(bgroup)|egroup)(?![A-Za-z@])[ \t]*/gu
        : /\\(?:(begingroup)|endgroup)(?![A-Za-z@])[ \t]*/gu;
    const masked = maskLatexSource(text, { literals: true });
    pair.lastIndex = at;
    let nested = 0;
    for (let match; (match = pair.exec(masked)) && pair.lastIndex <= end;) {
      if (match[1]) nested++;
      else if (--nested === 0) {
        const from = at + open[0].length;
        if (!isBalancedLatexSlice(text.slice(from, match.index))) return;
        if (!env) return readGroup({ from, to: match.index, end: pair.lastIndex });
        const body = inkProse(text, context, from, match.index, depth + 1, proof, options);
        if (!body) return false;
        items.push(styledProse(switches!.style, body));
        at = pair.lastIndex;
        return true;
      }
    }
    return;
  }
  // Which branch of a conditional prints is unknown, and the test before them is not text at all.
  function readConditional(name: string): boolean | undefined {
    const after = at + name.length + 1;
    const own = latexOwnTextOf(() => context.preamble);
    if (
      Object.hasOwn(commands.macros, name) ||
      latexConditionalHere(name, text, after, own) === false
    )
      return;
    const close = latexConditionalEnd(text, at, own);
    // An unknown word beginning with "if" followed by an explicit word boundary
    // can name a unit such as \ifb\ . Keep the rest of that sentence readable.
    if (
      close === null &&
      !latexKnownConditional(name, context.preamble) &&
      (commands.own(name) ||
        (/^(?:\\ | ?\{\})/u.test(text.slice(after)) &&
          !/\\(?:else|or|fi)(?![A-Za-z@])/u.test(text.slice(after))))
    )
      return;
    if (!options?.allowProtectedChips) return false;
    options.onProtectedChip?.();
    fixed("\u2b1a", close === null || close > end ? end : close, { chip: true });
    return true;
  }
  function readEscape(): boolean {
    const tail = text.slice(at, end);
    const name = /^\\([A-Za-z]+|[^])/u.exec(tail)?.[1];
    const conditional = name?.startsWith("if") ? readConditional(name) : undefined;
    if (conditional !== undefined) return conditional;
    // Every reader below knows a command by LaTeX's meaning for its name.
    if (name && commands.own(name)) return readShorthand(tail) ?? readOwnCommand(name);
    // A verse is a group too. Its leading font declarations apply to
    // the lines inside it, and only those lines own editable ranges.
    if (
      context.setup?.beamer.enabled &&
      !context.setup.beamer.redefined.has("verse") &&
      tail.startsWith("\\begin{verse}") &&
      tail.endsWith("\\end{verse}")
    ) {
      return readGroup({
        from: at + "\\begin{verse}".length,
        to: end - "\\end{verse}".length,
        end,
      });
    }
    // Literal delimiters and their contents cannot participate in prose, math or
    // command parsing. Only the prose on either side is a normal editable run.
    const literal = inlineLatexLiteral(tail);
    const verbatim = /^\\begin\{(verbatim\*?)\}([\s\S]*?)\\end\{\1\}/u.exec(tail);
    if (literal || verbatim) {
      if (literal && latexInlineLiteralLocked(literal, tail.slice(0, literal.end))) return false;
      const to = at + (literal?.end ?? verbatim![0].length);
      const raw = literal?.text ?? verbatim![2]!.replace(/^[ \t]*\r?\n|\r?\n[ \t]*$/gu, "");
      const starred = literal?.starred ?? verbatim![1]!.endsWith("*");
      const code = raw.replace(/\r\n?/gu, "\n").replace(/ /gu, starred ? "\u2423" : "\u00a0");
      if (items.at(-1)?.kind !== "run")
        items.push({ kind: "run", text: "", math: false, from: at, to: at });
      items.push({
        kind: "row",
        presentation: "code",
        items: [
          { kind: "symbol", prose: true, text: verbatim ? "\n" + code + "\n" : code, from: at, to },
        ],
      });
      at = to;
      if (at === end) items.push({ kind: "run", text: "", math: false, from: at, to: at });
      return true;
    }
    // Display math environments embedded inside statement/proof bodies.
    const envMath =
      /^\\begin\{((?:equation|align|eqnarray|gather|multline|alignat|flalign|dmath)\*?|displaymath|subequations)\}/u.exec(
        tail,
      );
    if (envMath) {
      const closeTag = `\\end{${envMath[1]!}}`;
      const closeAt = text.indexOf(closeTag, at + envMath[0].length);
      if (closeAt < 0 || closeAt + closeTag.length > end) return false;
      let mathStart = at;
      let mathEnd = closeAt + closeTag.length;
      if (/^(?:equation|displaymath)/u.test(envMath[1]!)) {
        mathStart = at + envMath[0].length;
        mathEnd = closeAt;
      }
      // The group can hold sentences between its equations. Only its delimiters are fixed, and each
      // equation inside takes its own number.
      if (envMath[1] === "subequations") {
        const body = inkProse(
          text,
          context,
          at + envMath[0].length,
          closeAt,
          depth + 1,
          proof,
          options,
        );
        if (!body) return false;
        items.push(body);
        at = closeAt + closeTag.length;
        return true;
      }
      const math = parseMath(
        text,
        mathStart,
        mathEnd,
        context.setup?.math.macros ?? {},
        slideMathOptions(context, { ...options, display: true }),
      );
      if (!math)
        return protectedDisplay(
          at + envMath[0].length,
          closeAt,
          closeAt + closeTag.length,
          envMath[1],
        );
      const label =
        envMath[1] === "equation" &&
        /\\label\{([^{}\\%\s]+)\}/u.exec(text.slice(mathStart, mathEnd));
      const number = label && context.numbers.get(label[1]!);
      const display: InkNode = {
        kind: "row",
        presentation: "display",
        ...(number ? { equationNumber: "(" + number + ")" } : {}),
        items: [math],
      };
      if (envMath[1] === "equation") numberedDisplays.add(display);
      items.push(display);
      at = closeAt + closeTag.length;
      return true;
    }
    const shorthand = readShorthand(tail);
    if (shorthand !== undefined) return shorthand;
    // Nested itemize / enumerate lists inside statements or proofs stay natively editable.
    const envList = /^\\begin\{(itemize|enumerate)\}(?:\[[^\]]*\])?/u.exec(tail);
    if (envList) {
      if (context.listAccess === "source") {
        const finish = matchingEnvironmentEnd(text, at);
        if (!finish || finish > end) return false;
        fixed("\u2b1a " + envList[1], finish, { chip: true });
        return true;
      }
      return readList(envList) ?? readWord(tail);
    }
    // Inline TikZ / figure / center / tabular environments inside proofs stay protected as inline chips.
    const envChip =
      /^\\begin\{(tikzpicture|tikzcd|(?:figure|table|tabular|algorithm)\*?|center|array|tabularx|longtable|wrapfigure|algorithmic|lstlisting|minted|prooftree)\}(?:\[[^\]]*\])?/u.exec(
        tail,
      );
    if (envChip) {
      const closeTag = `\\end{${envChip[1]!}}`;
      const finish = matchingEnvironmentEnd(text, at);
      if (finish === null || finish > end) return false;
      const closeAt = finish - closeTag.length;
      if (envChip[1] === "center") {
        const inner = inkProse(
          text,
          context,
          at + envChip[0].length,
          closeAt,
          depth + 1,
          proof,
          options,
        );
        if (inner) {
          items.push(inner);
          at = finish;
          return true;
        }
      }
      fixed("\u2b1a " + envChip[1], finish, { chip: true });
      return true;
    }
    return readScope(tail) ?? readSymbol(tail);
  }
  function seminarOverlays() {
    return (
      context.setup?.beamer.enabled &&
      context.setup.math.packages.loaded.has("beamerseminar") &&
      !context.setup.beamer.redefined.has("overlay")
    );
  }
  function readList(envList: RegExpExecArray): boolean | undefined {
    const listEnv = envList[1]!;
    const innerFrom = at + envList[0].length;
    // Verbatim and commented examples of \item cannot open a real item.
    // Track both kinds of nested lists, rejecting mismatched closing tags.
    const syntax = maskLatexSource(text, { literals: true });
    const beamer = context.setup?.beamer;
    const marker =
      /\\(?:(begin|end)\{(enumerate|itemize)\}|item(?![A-Za-z])|(uncover|visible|only)(?![A-Za-z]))|(\{\s*\\overlay\s*\d+\s*\\item(?![A-Za-z@]))/gu;
    marker.lastIndex = innerFrom;
    const stack = [listEnv];
    let closeAt = -1;
    let closeEnd = -1;
    const itemStarts: { from: number; bodyFrom: number; bodyTo?: number }[] = [];
    for (let match; (match = marker.exec(syntax)) && marker.lastIndex <= end;) {
      if (match[4]) {
        if (!seminarOverlays()) {
          marker.lastIndex = match.index + 1;
          continue;
        }
        if (stack.length !== 1) continue;
        const group = latexSourceArgument(syntax, match.index);
        if (!group || group.end > end || /\\item\b/u.test(syntax.slice(marker.lastIndex, group.to)))
          return false;
        itemStarts.push({ from: match.index, bodyFrom: marker.lastIndex, bodyTo: group.to });
        marker.lastIndex = group.end;
      } else if (match[1] === "begin") {
        stack.push(match[2]!);
      } else if (match[1] === "end") {
        if (stack.pop() !== match[2]) return false;
        if (!stack.length) {
          closeAt = match.index;
          closeEnd = marker.lastIndex;
          break;
        }
      } else if (stack.length === 1) {
        let bodyFrom = marker.lastIndex;
        // An overlay may wrap an entire item. Its closing brace belongs
        // to the wrapper, never to the editable text of this or the next item.
        if (match[3]) {
          if (!beamer?.enabled || beamer.redefined.has(match[3])) continue;
          const spec = /^<[^<>{}\r\n]*>/u.exec(text.slice(bodyFrom, end));
          if (!spec) continue;
          const group = latexSourceArgument(text, bodyFrom + spec[0].length);
          if (!group || group.end > end) return false;
          const item = /^\s*\\item(?![A-Za-z@])\s*/u.exec(group.value);
          if (!item) continue;
          if (
            !latexListOverlayShown(spec[0], beamer) ||
            /\\item(?![A-Za-z@])/u.test(group.value.slice(item[0].length))
          )
            return false;
          itemStarts.push({
            from: match.index,
            bodyFrom: group.from + item[0].length,
            bodyTo: group.to,
          });
          marker.lastIndex = group.end;
          continue;
        }
        while (bodyFrom < end && /[ \t]/u.test(text[bodyFrom]!)) bodyFrom++;
        if (beamer?.enabled && text[bodyFrom] === "<") {
          const spec = /^<[^<>{}\r\n]*>/u.exec(text.slice(bodyFrom, end));
          if (!spec || !latexListOverlayShown(spec[0], beamer)) return false;
          bodyFrom += spec[0].length;
        }
        if (text[bodyFrom] === "[") {
          const opt = latexSourceArgument(text, bodyFrom, "[", "]");
          if (!opt || opt.end > end) return false;
          bodyFrom = opt.end;
          while (bodyFrom < end && /[ \t]/u.test(text[bodyFrom]!)) bodyFrom++;
        }
        itemStarts.push({ from: match.index, bodyFrom });
        marker.lastIndex = bodyFrom;
      }
    }
    if (closeAt < 0) return false;
    // A legacy overlay may open before the first item. Its source must
    // never disappear in a selection spanning several items.
    if (beamer?.enabled && syntax.slice(innerFrom, itemStarts[0]?.from ?? closeAt).trim()) {
      if (!options?.allowProtectedChips) return false;
      options.onProtectedChip?.();
    }
    const listItems: InkNode[] = [];
    for (let idx = 0; idx < itemStarts.length; idx++) {
      let itemFrom = itemStarts[idx]!.bodyFrom;
      const nextItem = itemStarts[idx + 1]?.from ?? closeAt;
      const wrapperEnd = itemStarts[idx]!.bodyTo;
      // A wrapped item can continue after the overlay closes. Its
      // continuation has its own source range outside the closing brace.
      const continuation =
        wrapperEnd === undefined ? "" : syntax.slice(wrapperEnd + 1, nextItem).trimEnd();
      const trailing =
        wrapperEnd !== undefined && continuation
          ? inkProse(
              text,
              context,
              wrapperEnd + 1,
              wrapperEnd + 1 + continuation.length,
              depth + 1,
              proof,
              options,
            )
          : undefined;
      if (trailing === null) return false;
      let itemTo = wrapperEnd ?? nextItem;
      // Inter-item whitespace belongs to the list, not an empty paragraph.
      while (itemFrom < itemTo && /\s/u.test(text[itemFrom]!)) itemFrom++;
      while (itemTo > itemFrom && /\s/u.test(text[itemTo - 1]!)) itemTo--;
      const itemNode = inkProse(text, context, itemFrom, itemTo, depth + 1, proof, options);
      if (itemNode)
        listItems.push(trailing ? { kind: "row", items: [itemNode, trailing] } : itemNode);
      else if (beamer?.enabled && options?.allowProtectedChips) {
        // Older seminar overlays can cross the item delimiter. Preserve
        // this item's source and continue with independent sibling items.
        options.onProtectedChip?.();
        const chip: InkNode = {
          kind: "symbol",
          prose: true,
          chip: true,
          text: "\u2b1a",
          from: itemFrom,
          to: itemTo,
        };
        listItems.push(trailing ? { kind: "row", items: [chip, trailing] } : chip);
      } else return false;
    }
    if (listItems.length) {
      if (context.listAccess === "items") {
        // An unread input can change the marker. Keep the text separated.
        for (const item of listItems)
          items.push({ kind: "row", presentation: "paragraph", items: [item] });
        at = closeEnd;
        return true;
      }
      items.push({
        kind: "row",
        presentation: listEnv === "enumerate" ? "orderedList" : "list",
        items: listItems,
      });
      at = closeEnd;
      return true;
    }
    return undefined;
  }
  function readSymbol(tail: string): boolean {
    // Line break \\ or \\[6pt]
    const lb = /^\\\\(?:\[[^\]\r\n]*\])?/u.exec(tail);
    if (lb) {
      fixed("\n", at + lb[0].length);
      return true;
    }
    const accent = textAccent(tail);
    if (accent) {
      fixed(accent.text, at + accent.source.length);
      return true;
    }
    // An escaped punctuation token has a literal caret on either side,
    // even when adjacent tokens leave no editable text between them.
    const literal = /^\\(?:([%&_#${}])|textascii(circum|tilde)\{\})/u.exec(tail);
    if (literal) {
      if (items.at(-1)?.kind !== "run")
        items.push({ kind: "run", math: false, text: "", from: at, to: at });
      fixed(literal[1] ?? (literal[2] === "circum" ? "^" : "~"), at + literal[0].length);
      // Keep the caret on this side of the next command or separator.
      if (at === end || /[\\$%~\r\n\t{}]/u.test(text[at]!))
        items.push({ kind: "run", math: false, text: "", from: at, to: at });
      return true;
    }
    if (/^\\(?:\r?\n|[ \t,;:!])/u.test(tail)) {
      const c = text[at + 1]!;
      if (c === "\r" || c === "\n") {
        const step = c === "\r" && text[at + 2] === "\n" ? 3 : 2;
        fixed(" ", at + step);
      } else {
        fixed(
          c === "!"
            ? ""
            : c === ","
              ? "\u2009"
              : c === ";"
                ? "\u2004"
                : c === ":"
                  ? "\u2005"
                  : c === "\t"
                    ? " "
                    : c,
          at + 2,
        );
      }
      return true;
    }
    // Discretionary hyphens, italic corrections and `\\@` print nothing here.
    if (/^\\[-/@]/u.test(tail)) {
      fixed("", at + 2);
      return true;
    }
    const skip =
      /^\\[hv]skip\s*-?(?:\d+\.?\d*|\.\d+)\s*(?:pt|em|ex|cm|mm|in|pc|bp)(?![A-Za-z])(?:\s*(?:plus|minus)\s*(?:\d+\.?\d*|\.\d+)\s*(?:pt|em|ex|cm|mm|in|pc|bp|fil+)(?![A-Za-z]))*/u.exec(
        tail,
      );
    if (skip) {
      fixed(tail[1] === "h" ? " " : "", at + skip[0].length);
      return true;
    }
    // Word-level spacing / control commands without braces
    const simpleWord =
      /^\\(noindent|indent|leavevmode|protect|par|quad|qquad|smallskip|medskip|bigskip|centering|raggedright|raggedleft|newline|linebreak|pagebreak|qedhere|qed|dots|ldots|hline|toprule|midrule|bottomrule|addlinespace)(?![A-Za-z])/u.exec(
        tail,
      );
    if (simpleWord) {
      const cmd = simpleWord[1]!;
      if (
        cmd === "noindent" ||
        cmd === "indent" ||
        cmd === "leavevmode" ||
        cmd === "protect" ||
        cmd === "par" ||
        cmd === "centering" ||
        cmd === "raggedright" ||
        cmd === "raggedleft" ||
        cmd === "hline" ||
        cmd === "toprule" ||
        cmd === "midrule" ||
        cmd === "bottomrule" ||
        cmd === "addlinespace"
      ) {
        at += simpleWord[0].length;
        if (text[at] === " ") at++;
      } else if (cmd === "dots" || cmd === "ldots") {
        fixed("\u2026", at + simpleWord[0].length);
      } else if (cmd === "qedhere" || cmd === "qed") {
        fixed("\u25a1", at + simpleWord[0].length);
      } else if (cmd === "newline" || cmd === "linebreak") {
        fixed("\n", at + simpleWord[0].length);
      } else if (cmd === "quad") {
        fixed("\u2003", at + simpleWord[0].length);
      } else if (cmd === "qquad") {
        fixed("\u2003\u2003", at + simpleWord[0].length);
      } else {
        fixed(" ", at + simpleWord[0].length);
      }
      return true;
    }
    return readWord(tail);
  }
  // Print what the author's own macro prints. Undefined leaves the call to the readers below.
  function readOwnMacro(macro: DocumentMathMacro, cursor: number): boolean | undefined {
    const { macros } = commands;
    const definition = proseDefinition(macro);
    if (definition === undefined) return;
    const args: MacroArgument[] = [];
    let to = cursor;
    while (args.length < macro.args) {
      const arg = latexSourceArgument(text, to);
      if (!arg || arg.end > end) return;
      args.push({ from: arg.from, to: arg.to, bare: false });
      to = arg.end;
    }
    const word = args.length ? undefined : proseWordEnd(text, to, end, definition, macros);
    if (word) to = word.to;
    const budget = options?.expansion?.budget ?? { characters: PROSE_EXPANSION_LIMIT };
    const expansion = expandMathMacro(definition, text, args, budget.characters);
    budget.characters -= expansion ? expansion.text.length + 1 : Infinity;
    if (!expansion || budget.characters < 0) return;
    let opaque = false,
      unresolved = false;
    const tree = inkProse(expansion.text, context, 0, expansion.text.length, depth + 1, false, {
      expansion: { depth: (options?.expansion?.depth ?? 0) + 1, budget },
      allowProtectedChips: true,
      onProtectedChip(kind) {
        if (kind === "reference") unresolved = true;
        else opaque = true;
      },
    });
    if (!tree) return;
    const printed = projectProseExpansion(tree, expansion, { from: at, to }, (row, copy) => {
      if (numberedDisplays.has(row)) numberedDisplays.add(copy);
    });
    // Part of an argument can stay protected in place. A part of the definition cannot.
    if (opaque) {
      if (printed.some((node) => hasChip(node, at, to))) return;
      if (!options?.allowProtectedChips) return false;
      options.onProtectedChip?.();
    }
    const open = openProseStyle(expansion, commands, depth > 0);
    // A call that hides the author's words must not vanish from the page.
    if (args.length && !open && !printsProse(printed)) return;
    // In running text the style can reach past the block, so the call stays visible there.
    if (open && !depth && !options?.allowProtectedChips) return false;
    if (unresolved) {
      if (!options?.allowProtectedChips) return false;
      options.onProtectedChip?.("reference");
    }
    placeCitations(printed, text, at);
    const previous = items.at(-1);
    // A leading or trailing generated word is part of a selection only
    // when its outer edge is selected. It has no editable bytes of its own.
    if (
      (!depth && at === start && !previous) ||
      (previous?.kind === "symbol" && previous.text === "\u00a0")
    )
      items.push({ kind: "run", math: false, text: "", from: at, to: at });
    items.push(...printed);
    if (open) {
      if (depth) return readStyled(open, to);
      options?.onProtectedChip?.();
      fixed("\u2b1a", to, { chip: true });
      return true;
    }
    if (!printed.length || word?.space) {
      const value = word?.space ? " " : "";
      items.push({ kind: "symbol", prose: true, text: value, from: at, to });
    }
    at = to;
    if (!depth && at === end && text[at - 1] !== "}")
      items.push({ kind: "run", math: false, text: "", from: at, to: at });
    else stopAfterArgument();
    return true;
  }
  // No text follows to hold the caret, and a closing brace ends the command before it.
  function stopAfterArgument() {
    if (text[at - 1] === "}" && (at === end || /[\\$%~\n\r\t{}]/u.test(text[at]!)))
      items.push({ kind: "run", math: false, text: "", from: at, to: at });
  }
  // A command that prints a formula without its own dollar signs.
  function readPrintedMath(from: number, to: number, callEnd: number): boolean {
    const settings = slideMathOptions(context, { ...options, display: false });
    const math = parseMath(text, from, to, commands.macros, settings);
    if (!math) return false;
    items.push({ kind: "row", presentation: "math", items: [scoped(math, at, callEnd)] });
    at = callEnd;
    return true;
  }
  // A direct URL is read verbatim. A macro argument is tokenized before the
  // URL reader sees it, so keep its original escapes and punctuation fixed.
  function readUrl(name: string, from: number, to: number): InkNode {
    const parts: InkNode[] = [];
    const token = /\\[%#&_~{}]|[\r\n\t]+|[\\{}^_$%&#~]|[^\\{}^_$%&#~\r\n\t]+/gu;
    const source = text.slice(from, to);
    if (name === "url" && !depth && options?.literalUrls && !/[\\{}\r\n\t]/u.test(source))
      return { kind: "run", math: false, address: "literal", text: source, from, to };
    if (!source) parts.push({ kind: "run", math: false, address: "argument", text: "", from, to });
    for (const match of source.matchAll(token)) {
      const value = match[0],
        start = from + match.index,
        range = { from: start, to: start + value.length };
      const plain = /^[^\\{}^_$%&#~\r\n\t]/u.test(value);
      parts.push(
        plain
          ? { kind: "run", math: false, address: "argument", text: value, ...range }
          : {
              kind: "symbol",
              prose: true,
              text: /^\s/u.test(value) ? "" : value.slice(value.length > 1 ? 1 : 0),
              ...range,
            },
      );
    }
    return { kind: "row", items: parts };
  }
  // A command the document defines prints what it defines, or stays a chip.
  function readOwnCommand(name: string): boolean {
    const cursor = at + name.length + 1;
    const declared = Object.hasOwn(commands.macros, name) ? commands.macros[name]! : undefined;
    if (declared?.quantity) {
      const unit = latexSourceArgument(text, latexSourceArgument(text, cursor)?.end ?? end);
      if (unit && unit.end <= end && readPrintedMath(at, unit.end, unit.end)) return true;
    } else if (declared) {
      const read = readOwnMacro(declared, cursor);
      if (read !== undefined) return read;
    }
    const known = commands.standsFor(name);
    if (known) return readCommand(known, cursor);
    if (!declared || declared.optional) return protectCall(cursor);
    const arg = latexSourceArgument(text, cursor);
    if (!arg || arg.end > end) return protectCall(cursor);
    const wrapper = options?.expansion ? undefined : proseWrapper(declared, commands);
    if (wrapper) {
      // A style Visual cannot draw still wraps words of the author's.
      let opaque = false;
      const frame = inkProse(wrapper, context, 0, wrapper.length, depth + 1, false, {
        expansion: { depth: 1, budget: { characters: PROSE_EXPANSION_LIMIT } },
        allowProtectedChips: true,
        onProtectedChip: () => (opaque = true),
      });
      if (frame && !opaque) {
        const body = inkProse(text, context, arg.from, arg.to, depth + 1, proof, options);
        if (!body) return false;
        const filled = fillProseWrapper(frame, body);
        if (filled) {
          items.push(filled);
          at = arg.end;
          return true;
        }
      }
    }
    if (declared.args < 2) return protectCall(cursor);
    let to = arg.end;
    for (let count = 1; count < declared.args; count++) {
      while (to < end && /\s/u.test(text[to]!)) to++;
      const extra = skipBalancedGroup(text, to, end);
      if (!extra) return false;
      to = extra.end;
    }
    options?.onProtectedChip?.();
    fixed("\u2b1a", to, { chip: true });
    return true;
  }
  // A call nobody here can read keeps its arguments, which may be keys or settings.
  function protectCall(cursor: number): boolean {
    if (!options?.allowProtectedChips) return false;
    let to =
      cursor + /^(?:\*(?=\s*[[{]))?(?:<[^<>{}\r\n]*>)?/u.exec(text.slice(cursor, end))![0].length;
    if (text[to] === "[") {
      const option = latexSourceArgument(text, to, "[", "]");
      if (option && option.end <= end) to = option.end;
    }
    const arg = latexSourceArgument(text, to);
    if (arg && arg.end <= end) {
      to = arg.end;
      for (;;) {
        let next = to;
        while (next < end && /[ \t]/u.test(text[next]!)) next++;
        const extra = skipBalancedGroup(text, next, end);
        if (!extra) break;
        to = extra.end;
      }
    }
    options.onProtectedChip?.();
    fixed("\u2b1a", to, { chip: true });
    return true;
  }
  function readWord(tail: string): boolean {
    // Control word with optional/required arguments
    const wordMatch = /^\\([A-Za-z]+)(?![A-Za-z])/u.exec(tail);
    return !!wordMatch && readCommand(wordMatch[1]!, at + wordMatch[0].length);
  }
  // `name` is the command LaTeX provides. The source may call it by another name.
  function readCommand(name: string, cursor: number): boolean {
    const callFrom = cursor;
    const tail = text.slice(at, end);
    const renamed = text.slice(at, cursor) !== "\\" + name;
    if (!renamed && name === "lipsum" && text.length <= 24000 && items.length < 32) {
      const sample = sampleParagraphs(tail, context.preamble);
      if (sample) {
        fixed(sample.text, at + sample.length);
        return true;
      }
    }

    const symbol = textSymbol("\\" + name + text.slice(cursor, end));
    if (symbol) {
      fixed(symbol.text, cursor + symbol.source.length - name.length - 1);
      return true;
    }
    if (name === "xspace") {
      const { to, space } = proseWordEnd(text, cursor, end, "\\xspace", {});
      fixed(space ? " " : "", to);
      return true;
    }
    if (name === "degree" && context.setup?.math.packages.loaded.has("gensymb")) {
      fixed("\u00b0", proseWordEnd(text, cursor, end, "", {}).to);
      return true;
    }
    if (name === "hfill") {
      fixed(" ", cursor);
      return true;
    }
    const switched = readSwitch(name, cursor);
    if (switched !== undefined) return switched;
    if (name === "TeX" || name === "LaTeX") {
      fixed(name, cursor);
      return true;
    }
    const deck = context.setup?.beamer;
    if (name === "newblock" && !deck?.redefined.has(name)) {
      fixed(" ", cursor);
      return true;
    }
    if (deck?.enabled && !deck.redefined.has(name)) {
      if (
        context.setup?.math.packages.loaded.has("beamertexpower") &&
        (name === "step" || name === "restep" || name === "bstep")
      ) {
        const arg = latexSourceArgument(text, cursor);
        if (!arg || arg.end > end) return false;
        const body = inkProse(text, context, arg.from, arg.to, depth + 1, proof, options);
        if (!body) return false;
        items.push(body);
        at = arg.end;
        return true;
      }
      if (!renamed && (name === "alt" || name === "temporal")) {
        // These branches occupy different source ranges. Keep the original
        // read-only atom and show equal labels once, even when styles vary.
        const atom = withLatexBeamerSetup(deck, () => latexBeamerInlineAtom(text, at));
        if (!atom || atom.end > end || !options?.allowProtectedChips) return false;
        const labels = latexBeamerAtomParts(text.slice(at, atom.end))
          .parts.map((part) =>
            latexFrontMatterText(part.replace(/\\color\s*\{[A-Za-z0-9!-]+\}/gu, ""))
              .replace(/\s+/gu, " ")
              .trim(),
          )
          .filter(Boolean);
        options.onProtectedChip?.();
        fixed([...new Set(labels)].join(" / ") || "\u2b1a", atom.end, { chip: true });
        return true;
      }
      // Legacy seminar decks often set centering before a frame title.
      if (
        context.setup?.math.packages.loaded.has("beamerseminar") &&
        (name === "centerslidesfalse" || name === "centerslidestrue")
      ) {
        at = cursor;
        return true;
      }
      if (
        name === "frametitle" ||
        name === "framesubtitle" ||
        (name === "heading" &&
          /\\let\s*\\heading\s*=?\s*\\frametitle(?![A-Za-z@])/u.test(
            context.setup?.math.packages.preamble ?? "",
          ))
      ) {
        const title = latexSourceArgument(text, cursor);
        if (!title || title.end > end) return false;
        const body = inkProse(text, context, title.from, title.to, depth + 1, proof, options);
        if (!body) return false;
        items.push({ kind: "row", presentation: "bold", items: [body] });
        at = title.end;
        return true;
      }
    }
    // Beamer inline pause / overlay commands
    if (name === "pause") {
      if (text[cursor] === "[") {
        const opt = latexSourceArgument(text, cursor, "[", "]");
        if (opt && opt.end <= end) cursor = opt.end;
      }
      fixed(" \u23f8 ", cursor);
      return true;
    }
    if (name === "onslide") {
      let next = cursor;
      if (text[next] === "*" || text[next] === "+") next++;
      if (text[next] === "<") {
        const gt = text.indexOf(">", next + 1);
        if (gt > next && gt < end) next = gt + 1;
      }
      const onArg = latexSourceArgument(text, next);
      if (onArg && onArg.end <= end) {
        const body = inkProse(text, context, onArg.from, onArg.to, depth + 1, proof, options);
        if (!body) return false;
        items.push(body);
        at = onArg.end;
      } else {
        at = next;
      }
      return true;
    }
    // Optional Beamer overlay specification `<...>` before `{...}` (e.g. `\alert<2>{...}`, `\only<2->{...}`)
    if (text[cursor] === "<") {
      const gt = text.indexOf(">", cursor + 1);
      if (gt > cursor && gt < end && !/[{}\r\n]/u.test(text.slice(cursor, gt))) {
        cursor = gt + 1;
      }
    }

    const call = readCitationCall(text, name, cursor);
    if (call !== undefined && name !== "nocite") {
      if (!call || call.end > end) return false;
      const { citation, complete } = renderCitation(call, context.citations, context.bibliography);
      if (!complete) {
        if (!options?.allowProtectedChips) return false;
        options.onProtectedChip?.("reference");
      }
      const position = at;
      citationsByView.set(citation, {
        keys: call.keys,
        notes: call.notes,
        before: () => text.slice(0, position).replace(/\\([%&_#$])/gu, "$1"),
      });
      const { prefix, labels, suffix } = citation;
      fixed(prefix + labels.join(", ") + suffix, call.end, { reference: true, citation });
      return true;
    }

    // Commands with optional [...] then {...}
    let optArg: { value: string; end: number } | null = null;
    if (text[cursor] === "[") {
      const opt = latexSourceArgument(text, cursor, "[", "]");
      if (opt && opt.end <= end) {
        optArg = opt;
        cursor = opt.end;
      }
    }
    // hyperref and cleveref star a reference to print it without a link.
    if (/^(?:eq|c|C|auto)?ref$/u.test(name) && text[cursor] === "*") cursor++;
    // Handle \hspace*{...} and \vspace*{...}
    if ((name === "hspace" || name === "vspace") && text[cursor] === "*") cursor++;

    if (name === "rule") {
      const wArg = latexSourceArgument(text, cursor);
      const hArg = wArg && latexSourceArgument(text, wArg.end);
      if (wArg && hArg && hArg.end <= end) {
        fixed(" ", hArg.end);
        return true;
      }
    }

    // A percent sign in a URL is a character, so the usual reader would take it for a comment.
    const address = /^(?:url|nolinkurl|path|href)$/u.test(name);
    const closing = address && text[cursor] === "{" ? latexVerbatimArgumentEnd(text, cursor) : null;
    const arg =
      closing === null
        ? latexSourceArgument(text, cursor)
        : {
            from: cursor + 1,
            to: closing,
            end: closing + 1,
            value: text.slice(cursor + 1, closing),
          };
    if (!arg || arg.end > end) {
      // Standalone font-size switch without braces (e.g., \footnotesize text)
      if (Object.hasOwn(context.fontScales, name)) {
        at = cursor;
        if (text[at] === " ") at++;
        return true;
      }
      return protectCall(callFrom);
    }

    if (address && name !== "href") {
      items.push({
        kind: "row",
        presentation: name === "path" ? "code" : "link",
        items: [readUrl(name, arg.from, arg.to)],
      });
      at = arg.end;
      stopAfterArgument();
      return true;
    }
    const style = proseMarks.get(name);
    if (style) {
      const body = inkProse(text, context, arg.from, arg.to, depth + 1, proof, options);
      if (!body) return false;
      items.push({ kind: "row", presentation: style, items: [body] });
      at = arg.end;
      return true;
    }
    if (name === "alert" || name === "structure") {
      const body = inkProse(text, context, arg.from, arg.to, depth + 1, proof, options);
      if (!body) return false;
      items.push({
        kind: "row",
        color: name === "alert" ? "#b91c1c" : "#1d4ed8",
        items: [body],
      });
      at = arg.end;
      return true;
    }
    if (
      name === "only" ||
      name === "uncover" ||
      name === "visible" ||
      name === "invisible" ||
      name === "fbox"
    ) {
      const body = inkProse(text, context, arg.from, arg.to, depth + 1, proof, options);
      if (!body) return false;
      items.push(name === "fbox" ? { kind: "row", presentation: "boxed", items: [body] } : body);
      at = arg.end;
      return true;
    }
    if (Object.hasOwn(context.fontScales, name)) {
      const body = inkProse(text, context, arg.from, arg.to, depth + 1, proof, options);
      if (!body) return false;
      items.push({ kind: "row", scale: context.fontScales[name]!, items: [body] });
      at = arg.end;
      return true;
    }
    if (name === "mbox" || name === "text") {
      const body = inkProse(text, context, arg.from, arg.to, depth + 1, proof, options);
      if (!body) return false;
      items.push(body);
      at = arg.end;
      return true;
    }
    if (name === "textcolor") {
      const second = latexSourceArgument(text, arg.end);
      if (!second || second.end > end) return false;
      const body = inkProse(text, context, second.from, second.to, depth + 1, proof, options);
      if (!body) return false;
      const resolved = context.colors[arg.value.trim()];
      items.push({
        kind: "row",
        ...(resolved ? { color: resolved } : {}),
        items: [body],
      });
      at = second.end;
      return true;
    }
    if (name === "href" || ((name === "hyperlink" || name === "hypertarget") && !optArg)) {
      const label = latexSourceArgument(text, arg.end);
      if (!label || label.end > end) return false;
      const body = inkProse(text, context, label.from, label.to, depth + 1, proof, options);
      if (!body) return false;
      items.push({ kind: "row", presentation: "link", items: [body] });
      at = label.end;
      return true;
    }
    // `\\hyperref[label]{text}` prints the text. The target stays in the source.
    if (name === "hyperref" && optArg) {
      const body = inkProse(text, context, arg.from, arg.to, depth + 1, proof, options);
      if (!body) return false;
      items.push({ kind: "row", presentation: "link", items: [body] });
      at = arg.end;
      stopAfterArgument();
      return true;
    }
    if (name === "textsuperscript") {
      const body = inkProse(text, context, arg.from, arg.to, depth + 1, proof, options);
      if (!body) return false;
      items.push({ kind: "row", presentation: "superscript", items: [body] });
      at = arg.end;
      stopAfterArgument();
      return true;
    }
    if (name === "textsubscript" && /^[0-9+=()-]+$/u.test(arg.value)) {
      const lowered = Array.from(arg.value, (ch) =>
        /\d/u.test(ch)
          ? String.fromCodePoint(0x2080 + Number(ch))
          : "\u208a\u208b\u208c\u208d\u208e"["+-=()".indexOf(ch)]!,
      );
      fixed(lowered.join(""), arg.end);
      stopAfterArgument();
      return true;
    }
    if (name === "ensuremath") {
      if (readPrintedMath(arg.from, arg.to, arg.end)) return true;
    }
    if (name === "footnote") {
      const body = inkProse(text, context, arg.from, arg.to, depth + 1, proof, options);
      if (!body) return false;
      items.push({ kind: "row", presentation: "footnote", items: [body] });
      at = arg.end;
      return true;
    }
    if (name === "index" || name === "label" || name === "nocite") {
      fixed("", arg.end);
      return true;
    }
    if (name === "hspace" || name === "vspace") {
      fixed("", arg.end);
      return true;
    }
    if (name === "ref") {
      const number = context.numbers.get(arg.value);
      if (!number) {
        if (!options?.allowProtectedChips) return false;
        options.onProtectedChip?.("reference");
      }
      fixed(number || "?", arg.end, {
        reference: true,
        destination: context.destinations.get(arg.value),
        equationTarget: context.equationTargets.get(arg.value),
      });
      return true;
    }
    if (name === "eqref") {
      const number = context.numbers.get(arg.value);
      if (!number) {
        if (!options?.allowProtectedChips) return false;
        options.onProtectedChip?.("reference");
      }
      fixed("(" + (number || "?") + ")", arg.end, {
        reference: true,
        destination: context.destinations.get(arg.value),
        equationTarget: context.equationTargets.get(arg.value),
      });
      return true;
    }
    if (name === "cref" || name === "Cref" || name === "autoref") {
      const reference = crossReferenceText(name, arg.value, context);
      if (!reference.resolved) {
        if (!options?.allowProtectedChips) return false;
        options.onProtectedChip?.("reference");
      }
      const target = reference.keys.length === 1 ? reference.keys[0]! : "";
      fixed(reference.text, arg.end, {
        reference: true,
        destination: context.destinations.get(target),
        equationTarget: context.equationTargets.get(target),
      });
      return true;
    }
    if (name === "texorpdfstring") {
      // The second argument is only for PDF bookmarks.
      const bookmark = latexSourceArgument(text, arg.end);
      const body =
        bookmark && bookmark.end <= end
          ? inkProse(text, context, arg.from, arg.to, depth + 1, proof, options)
          : null;
      if (!body) return false;
      items.push(body);
      at = bookmark!.end;
      return true;
    }
    if (name === "paragraph" || name === "subparagraph") {
      const body = inkProse(text, context, arg.from, arg.to, depth + 1, proof, options);
      if (!body) return false;
      items.push({ kind: "row", presentation: "bold", items: [body] });
      at = arg.end;
      return true;
    }
    if (name === "subref") {
      const letter = context.subfigures.get(arg.value);
      if (!letter) {
        if (!options?.allowProtectedChips) return false;
        options.onProtectedChip?.("reference");
      }
      fixed(letter || "?", arg.end, {
        reference: true,
        destination: context.destinations.get(arg.value),
        equationTarget: context.equationTargets.get(arg.value),
      });
      return true;
    }
    if (name === "pageref") {
      if (!context.numbers.get(arg.value)) {
        if (!options?.allowProtectedChips) return false;
        options.onProtectedChip?.("reference");
      }
      fixed("?", arg.end, {
        reference: true,
        pageReference: true,
        destination: context.destinations.get(arg.value),
        equationTarget: context.equationTargets.get(arg.value),
      });
      return true;
    }
    return protectCall(callFrom);
  }
}
