import { liveEnabled } from "./scientTeXSchedule";
import { literalCounterCommands, rawCounterEffect } from "./scientTeXRawCounters";
import type { JSONContent } from "@tiptap/core";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { isOrdinaryTyping } from "./visualTyping";
import {
  LATEX_VISUAL_LOADING,
  isLatexVisualLoading,
  latexWholeDocument,
} from "./latexProgressiveLoading";
import {
  bibliographyRequest,
  compiledBibliographyItems,
  linkedBibliographyItems,
  type CompiledBibliographyItem,
  type LinkedBibliography,
} from "./latexCompiledBibliography";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { latexDisplayMathKind } from "./latexDisplayMathKinds";
import { latexCounterLabel } from "./latexDocumentStructure";
import { latexRepeatedLabels } from "./latexLabelAuthoring";
import { latexNoteSource } from "./latexNoteSource";
import { projectMathNumbering } from "./latexMathNumbering";
import {
  latexDocumentBoundary,
  latexSourceArgument,
  latexSourceCommands,
  latexWithoutComments,
} from "./latexSourceSyntax";
import { latexHeadingSource } from "./latexHeadingSource";
import { latexFrontMatterText } from "./latexFrontMatter";
import {
  isLatexBodyDefinition,
  latexRomanNumber,
  latexVisualFloatHasCaption,
  serializeLatexVisualBlock,
} from "./latexVisualDocument";
import { algorithmLineLayout } from "./latexAlgorithm";
import { latexChangesNumbering } from "./latexDocumentMacros";
import { activeLatexSource } from "./latexLiteral";
import {
  latexEnvironmentDeclarations,
  type LatexEnvironmentDeclaration,
} from "./latexEnvironmentDeclarations";

interface EquationRow {
  number: string | null;
  display: string | null;
}

interface EquationTarget {
  position: number;
  row: number;
  number: string | null;
  kind:
    | "equation"
    | "statement"
    | "table"
    | "figure"
    | "algorithm"
    | "listing"
    | "heading"
    | "anchor"
    | "bibliography";
  title?: string;
  panelIndex?: number;
  panelNumber?: string | null;
}

interface StatementPresentation {
  title: string;
  number: string | null;
  style: LatexEnvironmentDeclaration["style"];
  kind: "theorem" | "quote";
  boldPrefix: boolean;
  proof: boolean;
  proofEnd: boolean;
}

interface EquationReferences {
  documentClass: string;
  contentsDepth: number;
  titlePage: boolean;
  headings: Map<number, { number: string | null; chapterName: string }>;
  floatContents: {
    position: number;
    level: number;
    number: string | null;
    title: string;
    kind: "figure" | "table";
  }[];
  equations: Map<number, EquationRow[]>;
  labels: Map<string, EquationTarget>;
  statements: Map<number, StatementPresentation>;
  tables: Map<number, { number: string | null }>;
  figures: Map<number, { number: string | null; panels: (string | null)[] }>;
  algorithms: Map<number, { number: string | null }>;
  listings: Map<number, { number: string | null }>;
  algorithmLines: Map<number, { indent: number; number: string }>;
  anchors: Map<string, EquationTarget>;
  contents: { position: number; level: number; number: string | null; title: string }[];
  footnotes: Map<number, { number: string | null; body: string }>;
  citations: Map<string, EquationTarget>;
  bibliographies: Map<
    number,
    { title: string; labels: (string | null)[]; items?: CompiledBibliographyItem[] | null }
  >;
  manualCitations: boolean;
  environments: LatexEnvironmentDeclaration[];
  defaultProofEnd: boolean;
}

export const latexEquationReferencesKey = new PluginKey<EquationReferences>(
  "latexEquationReferences",
);

const referenceLayouts = new WeakMap<EquationReferences, EquationReferences>();
// The counted state a mapped state came from. Mapping moves positions only.
const referenceCounts = new WeakMap<EquationReferences, EquationReferences>();
const referenceValues = new WeakMap<EquationReferences, string>();

function referenceValue(references: EquationReferences): string {
  let value = referenceValues.get(references);
  if (value === undefined) {
    value = JSON.stringify(references, (_key, item: unknown) =>
      item instanceof Map ? [...item] : item,
    );
    referenceValues.set(references, value);
  }
  return value;
}

/** What views display: numbers, titles and kinds in document order, without
 * positions. Typing shifts positions consistently; that is not a new layout.
 * Maps keyed by position keep only their values; maps keyed by label keep their
 * keys, since which label names which number is what references display. */
function presentationValue(references: EquationReferences): string {
  return JSON.stringify(references, (key, item: unknown) => {
    if (key === "position") return undefined;
    if (!(item instanceof Map)) return item;
    return typeof item.keys().next().value === "string" ? [...item] : [...item.values()];
  });
}

/** A recomputed state keeps the previous presentation identity when only
 * positions changed, so formula and statement views do not refresh. */
function settleReferences(next: EquationReferences, previous: EquationReferences) {
  if (referenceValue(next) === referenceValue(previous)) return previous;
  if (presentationValue(next) === presentationValue(previous))
    referenceLayouts.set(next, referenceLayouts.get(previous) ?? previous);
  return next;
}

/**
 * Changes whenever references are counted again (structural edits, source
 * changes), and stays the same while edits and loading only move positions.
 * Views whose numbers depend on their position recompute when it changes.
 */
export function latexReferenceRevision(state: EditorState): object | undefined {
  const references = latexEquationReferencesKey.getState(state);
  return references && (referenceCounts.get(references) ?? references);
}

export function latexReferencePresentation(state: EditorState) {
  const references = latexEquationReferencesKey.getState(state);
  return references && (referenceLayouts.get(references) ?? references);
}

function mapReferences(previous: EquationReferences, transaction: Transaction): EquationReferences {
  const headingTitles = new Map<number, string>();
  for (const [index, step] of transaction.steps.entries()) {
    if (!("from" in step) || typeof step.from !== "number") continue;
    const parent = transaction.docs[index]!.resolve(step.from);
    if (parent.parent.type.name !== "heading") continue;
    const mapped = transaction.mapping.slice(index).map(parent.before());
    const heading = transaction.doc.nodeAt(mapped);
    if (heading?.type.name === "heading") headingTitles.set(mapped, referenceHeadingTitle(heading));
  }
  return remapReferences(previous, (value) => transaction.mapping.map(value), headingTitles);
}

/** References for a document opened at a later block, in that opening's positions. */
function shiftReferences(references: EquationReferences, delta: number): EquationReferences {
  return remapReferences(references, (value) => value + delta, new Map());
}

function remapReferences(
  previous: EquationReferences,
  position: (value: number) => number,
  headingTitles: ReadonlyMap<number, string>,
): EquationReferences {
  const keyed = <T>(values: Map<number, T>) =>
    new Map([...values].map(([key, value]) => [position(key), value]));
  const targets = (values: Map<string, EquationTarget>) =>
    new Map(
      [...values].map(([key, value]) => {
        const mapped = position(value.position);
        return [key, mapped === value.position ? value : { ...value, position: mapped }];
      }),
    );
  const entries = <T extends { position: number }>(values: T[]) =>
    values.map((value) => {
      const mapped = position(value.position);
      return mapped === value.position ? value : { ...value, position: mapped };
    });
  const next = {
    ...previous,
    headings: keyed(previous.headings),
    equations: keyed(previous.equations),
    statements: keyed(previous.statements),
    tables: keyed(previous.tables),
    figures: keyed(previous.figures),
    algorithms: keyed(previous.algorithms),
    listings: keyed(previous.listings),
    algorithmLines: keyed(previous.algorithmLines),
    footnotes: keyed(previous.footnotes),
    bibliographies: keyed(previous.bibliographies),
    labels: targets(previous.labels),
    anchors: targets(previous.anchors),
    citations: targets(previous.citations),
    contents: entries(previous.contents).map((entry) => {
      const title = headingTitles.get(entry.position);
      return title !== undefined && title !== entry.title ? { ...entry, title } : entry;
    }),
    floatContents: entries(previous.floatContents),
  };
  if (
    !previous.contents.some((entry) => {
      const title = headingTitles.get(position(entry.position));
      return title !== undefined && title !== entry.title;
    })
  )
    referenceLayouts.set(next, referenceLayouts.get(previous) ?? previous);
  referenceCounts.set(next, referenceCounts.get(previous) ?? previous);
  return next;
}

/** The contents entry LaTeX prints: a heading's short title when it has one. */
function contentsHeadingTitle(node: DocumentNode): string {
  const source = node.attrs.latexSource;
  const heading = typeof source === "string" ? latexHeadingSource(source) : null;
  return heading?.shortTitle
    ? latexFrontMatterText(source.slice(heading.shortTitle.from + 1, heading.shortTitle.to - 1))
    : referenceHeadingTitle(node);
}

/** The list-of-figures or list-of-tables entry: a short caption when there is one. */
function contentsCaption(node: DocumentNode): string {
  const raw = String(node.attrs.raw ?? "");
  const caption = latexSourceCommands(raw).find((command) => command.name === "caption");
  const short =
    caption && /^[\t ]*\[/u.test(raw.slice(caption.to))
      ? latexSourceArgument(raw, caption.to, "[", "]")
      : null;
  return short ? latexFrontMatterText(short.value) : String(node.attrs.caption ?? "");
}

function referenceHeadingTitle(node: DocumentNode): string {
  let title = "";
  node.forEach((child) => {
    title +=
      child.text ?? String(child.attrs.linkText ?? child.attrs.tex ?? child.attrs.argument ?? "");
  });
  return title;
}

const highlights = new WeakMap<
  EditorView,
  { element: HTMLElement; timer: ReturnType<typeof setTimeout>; flash?: Animation | undefined }
>();

export function clearLatexReferenceHighlight(view: EditorView) {
  const current = highlights.get(view);
  if (!current) return;
  clearTimeout(current.timer);
  current.flash?.cancel();
  current.element.removeAttribute("data-reference-highlight");
  highlights.delete(view);
}

export function navigateToEquation(
  view: EditorView,
  target: EquationTarget,
  caller?: HTMLButtonElement,
): void {
  const node = view.nodeDOM(target.position);
  const selector =
    target.kind === "listing"
      ? '.scient-latex-simple-preview:is([data-environment="lstlisting"], [data-environment="lstinputlisting"], [data-environment="minted"])'
      : target.kind === "algorithm"
        ? ".scient-latex-algorithm"
        : target.kind === "statement"
          ? ".scient-latex-scientific-structure"
          : target.kind === "table"
            ? '.scient-latex-rich-preview[data-kind="table"]'
            : target.kind === "figure"
              ? ".scient-latex-figure-preview"
              : target.kind === "bibliography"
                ? ".scient-latex-bibliography-preview"
                : ".scient-latex-visual-display-math";
  const direct = target.kind === "heading" || target.kind === "anchor";
  const equation =
    node instanceof HTMLElement
      ? direct || node.matches(selector)
        ? node
        : node.querySelector<HTMLElement>(selector)
      : null;
  if (!equation) return;
  const highlighted =
    target.kind === "bibliography"
      ? (equation.querySelector<HTMLElement>(`[data-latex-bibliography-item="${target.row}"]`) ??
        equation)
      : target.panelIndex === undefined
        ? equation
        : (equation.querySelector<HTMLElement>(
            `[data-latex-figure-panel="${target.panelIndex}"]`,
          ) ?? equation);
  const row =
    target.kind === "equation"
      ? equation.querySelector<HTMLElement>(`[data-latex-equation-row="${target.row}"]`)
      : null;
  const destination = row ?? highlighted;
  // Only an explicit reference has a caller to return to. Outline and
  // picker navigation must never capture an unrelated caret as the origin.
  if (caller && view.dom.contains(caller)) {
    view.dom.dispatchEvent(
      new CustomEvent("scient-reference-jump", {
        detail: { origin: caller, destination, caller },
      }),
    );
  }
  scrollToLatexTarget(view, highlighted, destination);
}

function scrollToLatexTarget(view: EditorView, highlighted: HTMLElement, scroll = highlighted) {
  clearLatexReferenceHighlight(view);
  // PM owns a heading's attributes. An out-of-band attribute there makes
  // its observer replace the heading, invalidating the navigation target.
  const flash = highlighted.matches("h1,h2,h3,h4,h5,h6")
    ? highlighted.animate(
        [{ backgroundColor: "#e9f2ff" }, { backgroundColor: "transparent" }],
        1400,
      )
    : undefined;
  if (!flash) highlighted.setAttribute("data-reference-highlight", "");
  // A distant smooth scroll can be interrupted by virtual page measurement.
  const distant = Math.abs(scroll.getBoundingClientRect().top) > 2 * window.innerHeight;
  scroll.scrollIntoView({
    block: "center",
    behavior:
      distant || window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
  });
  highlights.set(view, {
    element: highlighted,
    flash,
    timer: setTimeout(() => clearLatexReferenceHighlight(view), 1400),
  });
}

/** The footnote markers in `[from, to)`, in document order. */
export function latexBlockFootnotes(state: EditorState, from: number, to: number): number[] {
  const footnotes = latexEquationReferencesKey.getState(state)?.footnotes;
  if (!footnotes) return [];
  return [...footnotes.keys()]
    .filter((position) => {
      if (position < from || position >= to) return false;
      const node = state.doc.nodeAt(position);
      return node?.type.name === "latexInlineCommand" && node.attrs.name === "footnote";
    })
    .toSorted((a, b) => a - b);
}

/** The note of the marker at `position`, in the band beneath its top-level block. */
function footnoteNote(view: EditorView, position: number): HTMLElement | null {
  const $position = view.state.doc.resolve(position);
  if ($position.depth < 1) return null;
  const from = $position.before(1);
  const index = latexBlockFootnotes(view.state, from, $position.after(1)).indexOf(position);
  const block = view.nodeDOM(from);
  const band = block instanceof HTMLElement ? block.nextElementSibling : null;
  if (index < 0 || !band?.matches(".scient-latex-footnotes")) return null;
  const note = band.children[index];
  return note instanceof HTMLElement ? note : null;
}

/** Marker and note share selection for editing, but scroll in opposite directions. */
export function navigateToFootnote(view: EditorView, position: number, toNote = true): boolean {
  const marker = view.nodeDOM(position);
  const target = toNote
    ? footnoteNote(view, position)
    : marker instanceof HTMLElement
      ? (marker.querySelector<HTMLElement>(".scient-latex-visual-command") ?? marker)
      : null;
  if (!(target instanceof HTMLElement)) return false;
  if (toNote) target.focus({ preventScroll: true });
  scrollToLatexTarget(view, target);
  return true;
}

/** Derived presentation only: numbering never becomes a source-editing attribute. */
function equationReferences(
  doc: DocumentNode,
  source: string,
  compiled: CompiledBibliographyItem[] | null,
  incomplete = false,
  linked: LinkedBibliography = [],
): EquationReferences {
  // Body definitions change numbering where they stand, which the walk below reads; the
  // checks of the whole source skip them so earlier numbers stay known.
  let withoutDefinitions = source;
  let searchFrom = 0;
  doc.descendants((node) => {
    if (!isLatexBodyDefinition(node)) return true;
    const raw = String(node.attrs.raw ?? "");
    const at = withoutDefinitions.indexOf(raw, searchFrom);
    if (raw && at >= 0) {
      withoutDefinitions =
        withoutDefinitions.slice(0, at) +
        " ".repeat(raw.length) +
        withoutDefinitions.slice(at + raw.length);
      searchFrom = at + raw.length;
    }
    return false;
  });
  const originalClean = latexWithoutComments(activeLatexSource(withoutDefinitions));
  const setupEnd = latexDocumentBoundary(originalClean)?.from ?? originalClean.length;
  const numberingDepth = Number(
    [
      ...originalClean
        .slice(0, setupEnd)
        .matchAll(/\\setcounter\s*\{secnumdepth\}\s*\{(-?\d+)\}/gu),
    ].at(-1)?.[1] ?? 3,
  );
  const clean =
    originalClean
      .slice(0, setupEnd)
      .replace(/\\setcounter\s*\{(?:secnumdepth|tocdepth)\}\s*\{-?\d+\}/gu, (command) =>
        " ".repeat(command.length),
      ) + originalClean.slice(setupEnd);
  const begin = latexDocumentBoundary(clean)?.from ?? -1;
  const preamble = begin < 0 ? "" : clean.slice(0, begin);
  const documentClass = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/u.exec(preamble)?.[1];
  const standardClass = !!documentClass && ["article", "book", "report"].includes(documentClass);
  const scopeCommands = [...preamble.matchAll(/\\numberwithin\s*\{equation\}\s*\{([^{}]+)\}/gu)];
  const scope = scopeCommands.at(-1)?.[1] ?? (documentClass === "article" ? null : "chapter");
  let reliable =
    standardClass &&
    (scope === null || scope === "section" || scope === "chapter") &&
    !(documentClass === "article" && scope === "chapter") &&
    scopeCommands.length <= 1 &&
    [...preamble.matchAll(/\\numberwithin\b/gu)].length === scopeCommands.length &&
    !/\\(?:setcounter|addtocounter|counterwithin|counterwithout|theequation|catcode|frontmatter|backmatter|includeonly)\b|\\(?:renewcommand|def)\s*\{?\\the(?:equation|section|chapter)\b|\\newtheorem\s*\{[^{}]+\}\s*\[equation\]|showonlyrefs/u.test(
      clean,
    ) &&
    !/\\numberwithin\b/u.test(begin < 0 ? clean : clean.slice(begin));
  const declarations = latexEnvironmentDeclarations(source);
  const result: EquationReferences = {
    documentClass: documentClass ?? "article",
    contentsDepth: Number(
      [
        ...originalClean.slice(0, setupEnd).matchAll(/\\setcounter\s*\{tocdepth\}\s*\{(-?\d+)\}/gu),
      ].at(-1)?.[1] ?? (documentClass === "article" ? 3 : 2),
    ),
    titlePage:
      /\\documentclass\s*\[[^\]]*\btitlepage\b/u.test(preamble) ||
      (["report", "book"].includes(documentClass ?? "") &&
        !/\\documentclass\s*\[[^\]]*\bnotitlepage\b/u.test(preamble)),
    headings: new Map(),
    floatContents: [],
    equations: new Map(),
    labels: new Map(),
    statements: new Map(),
    tables: new Map(),
    figures: new Map(),
    algorithms: new Map(),
    listings: new Map(),
    algorithmLines: new Map(),
    anchors: new Map(),
    contents: [],
    footnotes: new Map(),
    citations: new Map(),
    bibliographies: new Map(),
    manualCitations: false,
    environments: [...declarations.environments.values()],
    defaultProofEnd: declarations.defaultProofEnd,
  };
  const duplicateLabels = new Set<string>();
  const duplicateCitations = new Set<string>();
  const citationPackages = new Set(
    [
      ...preamble.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/gu),
    ].flatMap((match) => match[1]!.split(",").map((name) => name.trim())),
  );
  const citationsReliable =
    standardClass &&
    !["natbib", "biblatex", "jurabib", "apacite", "cite"].some((name) =>
      citationPackages.has(name),
    ) &&
    !/\\(?:newcommand|renewcommand|def|gdef|xdef)\s*\*?\s*\{?\\(?:cite|@cite|@biblabel|theenumiv|refname|bibname)\b|\\(?:setcounter|addtocounter)\s*\{enumiv\}|\\renewenvironment\s*\{thebibliography\}/u.test(
      clean,
    );
  const addLabel = (label: string, target: EquationTarget) => {
    if (result.labels.has(label) || duplicateLabels.has(label)) {
      duplicateLabels.add(label);
      result.labels.delete(label);
    } else result.labels.set(label, target);
  };
  const statementCounters = new Map<string, { value: number; scope: string }>();
  let statementsReliable =
    standardClass &&
    !/\\(?:setcounter|addtocounter|(?:ref)?stepcounter|counterwithin|counterwithout|numberwithin|catcode|frontmatter|backmatter|includeonly|newtheoremstyle)\b|\\(?:renewcommand|def|gdef|xdef)\s*\*?\s*\{?\\the[A-Za-z]+/u.test(
      clean,
    ) &&
    !/\\(?:newtheorem|theoremstyle|newenvironment|renewenvironment)\b/u.test(
      begin < 0 ? clean : clean.slice(begin),
    );
  let counter = 0;
  let tableCounter = 0;
  let figureCounter = 0;
  let algorithmCounter = 0;
  let listingCounter = 0;
  // minted's listing float has its own plain counter unless the package numbers it by chapter.
  let floatListingCounter = 0;
  const floatListingsVariable =
    /\\thelisting\b|\\usepackage\s*\[[^\]]*\b(?:chapter|section)\b[^\]]*\]\s*\{minted\}/u.test(
      clean,
    );
  let listingsReliable =
    standardClass &&
    !/\\(?:setcounter|addtocounter|counterwithin|counterwithout|numberwithin|catcode|includeonly)\b|\\(?:renewcommand|def|gdef|xdef)\s*\*?\s*\{?\\thelstlisting\b|numberbychapter\s*=|\\lstlistingname\b/u.test(
      clean,
    );
  let algorithmsReliable =
    !/\\(?:setcounter|addtocounter|counterwithin|counterwithout|numberwithin|catcode)\b|\\(?:renewcommand|def|gdef|xdef)\s*\*?\s*\{?\\thealgorithm\b|\\usepackage\s*\[[^\]]*\]\s*\{algorithm\}/u.test(
      clean,
    );
  let figuresReliable =
    standardClass &&
    !/\\(?:setcounter|addtocounter|counterwithin|counterwithout|catcode|frontmatter|backmatter|includeonly|captionof|captionsetup|subcaptionsetup|thefigure|thesubfigure)\b|\\(?:renewcommand|def|gdef|xdef)\s*\*?\s*\{?\\(?:thefigure|thesubfigure|p@subfigure|thechapter)\b|\\numberwithin\s*\{(?:figure|subfigure)\}/u.test(
      clean,
    );
  let tablesReliable =
    standardClass &&
    !/\\(?:setcounter|addtocounter|counterwithin|counterwithout|catcode|frontmatter|backmatter|includeonly|captionof|captionsetup)\b|\\(?:renewcommand|def|gdef|xdef)\s*\*?\s*\{?\\the(?:table|chapter)\b|\\numberwithin\s*\{table\}/u.test(
      clean,
    );
  let chapter = 0;
  let appendix = false;
  const chapterLabel = () => latexCounterLabel(chapter, appendix ? "Alph" : "arabic");
  const chapterPrefix = () => (documentClass === "article" ? "" : `${chapterLabel()}.`);
  let section = 0;
  let subsection = 0;
  let subsubsection = 0;
  let part = 0;
  let footnote = 0;
  let headingsReliable =
    standardClass &&
    !/\\(?:setcounter|addtocounter|counterwithin|counterwithout|catcode|frontmatter|backmatter|includeonly)\b|\\(?:renewcommand|def)\s*\{?\\the(?:section|subsection|subsubsection|chapter)\b/u.test(
      clean,
    );
  let footnotesReliable =
    headingsReliable &&
    !/\\(?:renewcommand|def)\s*\{?\\thefootnote\b|\\(?:footnotemark|footnotetext)\b/u.test(clean);
  // A counter stepped in the body moves every number after it.
  if (
    /\\(?:ref)?stepcounter\s*\{\s*(?:equation|part|chapter|section|subsection|subsubsection|figure|table|footnote|lstlisting|listing|algorithm)\s*\}/u.test(
      begin < 0 ? clean : clean.slice(begin),
    )
  )
    reliable =
      statementsReliable =
      listingsReliable =
      algorithmsReliable =
      figuresReliable =
      tablesReliable =
      headingsReliable =
      footnotesReliable =
        false;
  const advanceStatement = (declaration: LatexEnvironmentDeclaration | undefined) => {
    let number: string | null = null;
    if (declaration?.counter) {
      const counterScope =
        declaration.within === "chapter"
          ? chapterLabel()
          : declaration.within === "section"
            ? `${chapterPrefix()}${latexCounterLabel(section, appendix && documentClass === "article" ? "Alph" : "arabic")}`
            : "";
      const current = statementCounters.get(declaration.counter);
      const value = current?.scope === counterScope ? current.value + 1 : 1;
      statementCounters.set(declaration.counter, { value, scope: counterScope });
      if (statementsReliable && !(documentClass === "article" && declaration.within === "chapter"))
        number = `${counterScope ? `${counterScope}.` : ""}${value}`;
    }
    return number;
  };
  const inspectRaw = liveEnabled();
  let literalCommands: Set<string> | undefined;
  const statementNames = new Set(
    [...declarations.environments]
      .filter(([, declaration]) => declaration.counter)
      .map(([name]) => name),
  );
  const bySourceId = new Map<string, number>();
  doc.forEach((node, position) => {
    if (node.attrs.sourceId != null) bySourceId.set(String(node.attrs.sourceId), position);
  });
  const manualContents: {
    level?: unknown;
    title?: unknown;
    number?: unknown;
    targetSourceId?: unknown;
  }[] = [];
  const duplicateAnchors = new Set<string>();
  doc.descendants((node, position) => {
    if (node.type.name === "latexRichPreview" && node.attrs.kind === "documentCommand") {
      if (node.attrs.environment === "appendix") {
        appendix = true;
        chapter = section = subsection = subsubsection = 0;
      }
      // A body definition that changes a counter or how one prints leaves later numbers unknown.
      if (isLatexBodyDefinition(node) && latexChangesNumbering(String(node.attrs.raw ?? ""))) {
        reliable = false;
        statementsReliable = false;
        tablesReliable = false;
        figuresReliable = false;
        algorithmsReliable = false;
        listingsReliable = false;
        headingsReliable = false;
        footnotesReliable = false;
      }
      return false;
    }
    if (node.type.name === "latexRichPreview" && node.attrs.kind === "bibliography") {
      result.manualCitations ||= citationsReliable;
      const external = node.attrs.sourceMeta?.externalBibliography === true;
      const externalItems = external
        ? linkedBibliographyItems(
            bibliographyRequest(clean),
            linked,
            compiled,
            node.attrs.sourceMeta?.biblatex === true,
          )
        : null;
      const items = external
        ? (externalItems ?? [])
        : Array.isArray(node.attrs.items)
          ? node.attrs.items
          : [];
      const entries = Array.isArray(node.attrs.sourceMeta?.entries)
        ? (node.attrs.sourceMeta.entries as { key: string; displayLabel: string | null }[])
        : [];
      let counter = 0;
      const labels = items.map((item: { label?: unknown }, row: number) => {
        const key = String(item.label ?? "");
        const explicit = external
          ? externalItems?.[row]?.displayLabel
          : entries.find((entry) => entry.key === key)?.displayLabel;
        if (explicit == null) counter++;
        const number = citationsReliable ? (explicit ?? String(counter)) : external ? key : null;
        if (result.citations.has(key) || duplicateCitations.has(key)) {
          duplicateCitations.add(key);
          result.citations.delete(key);
        } else
          result.citations.set(key, {
            position,
            row,
            number,
            kind: "bibliography",
            // oxlint-disable-next-line t3code/no-untranslated-copy -- LaTeX's printed name (\figurename, \refname…), which follows the document like the PDF
            title: "Reference",
          });
        return number;
      });
      result.bibliographies.set(position, {
        ...(external ? { items: externalItems } : {}),
        title:
          // oxlint-disable-next-line t3code/no-untranslated-copy -- LaTeX's printed name (\figurename, \refname…), which follows the document like the PDF
          documentClass === "book" || documentClass === "report" ? "Bibliography" : "References",
        labels,
      });
      return false;
    }
    if (
      node.type.name === "latexRichPreview" &&
      node.attrs.kind === "toc" &&
      Array.isArray(node.attrs.tocEntries)
    )
      manualContents.push(
        ...node.attrs.tocEntries.filter((entry: { number?: unknown }) => entry.number === ""),
      );
    if (
      node.type.name === "latexRichPreview" &&
      node.attrs.kind === "part" &&
      node.attrs.unnumbered !== true
    ) {
      part++;
      result.contents.push({
        position,
        level: 0,
        number: headingsReliable ? latexRomanNumber(part) : null,
        title: String(node.attrs.title ?? ""),
      });
    }
    if (node.type.name === "latexInlineCommand") {
      if (node.attrs.name === "hypertarget") {
        const label = String(node.attrs.argument);
        if (result.anchors.has(label) || duplicateAnchors.has(label)) {
          duplicateAnchors.add(label);
          result.anchors.delete(label);
        } else
          result.anchors.set(label, {
            position,
            row: 0,
            number: null,
            kind: "anchor",
            title: String(node.attrs.linkText ?? label),
          });
      }
      if (node.attrs.name === "footnote") {
        // `\footnote[…]{…}` prints its own value and leaves the counter alone;
        // only a plain integer is a number Visual can show as printed.
        const own = latexNoteSource(String(node.attrs.raw ?? ""), 0)?.option ?? null;
        if (own === null) footnote++;
        const literal = own !== null && /^[\t ]*\d+[\t ]*$/u.test(own) ? String(Number(own)) : null;
        result.footnotes.set(position, {
          number: !footnotesReliable ? null : own === null ? String(footnote) : literal,
          body: String(node.attrs.argument),
        });
      }
    }
    if (node.type.name === "heading") {
      const level = Number(node.attrs.level);
      if (node.attrs.unnumbered !== true && level === 6) {
        chapter++;
        section = 0;
        subsection = 0;
        subsubsection = 0;
        if (documentClass !== "article") footnote = 0;
        if (documentClass !== "article") tableCounter = 0;
        if (documentClass !== "article") figureCounter = 0;
        if (documentClass !== "article") listingCounter = 0;
        if (scope !== null) counter = 0;
      } else if (node.attrs.unnumbered !== true && level === 1) {
        section++;
        subsection = 0;
        subsubsection = 0;
        if (scope === "section") counter = 0;
      } else if (node.attrs.unnumbered !== true && level === 2) {
        subsection++;
        subsubsection = 0;
      } else if (node.attrs.unnumbered !== true && level === 3) {
        subsubsection++;
      }
      const local =
        level === 6
          ? chapterLabel()
          : `${chapterPrefix()}${latexCounterLabel(section, appendix && documentClass === "article" ? "Alph" : "arabic")}${level >= 2 ? `.${subsection}` : ""}${level >= 3 ? `.${subsubsection}` : ""}`;
      const number =
        headingsReliable &&
        node.attrs.unnumbered !== true &&
        (level <= Math.min(3, numberingDepth) || (level === 6 && numberingDepth >= 0))
          ? local
          : null;
      result.headings.set(position, { number, chapterName: appendix ? "Appendix" : "Chapter" });
      if (node.attrs.referenceLabel)
        addLabel(String(node.attrs.referenceLabel), {
          position,
          row: 0,
          number,
          kind: "heading",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- LaTeX's printed name (\figurename, \refname…), which follows the document like the PDF
          title: level === 6 ? (appendix ? "Appendix" : "Chapter") : "Section",
        });
      if (node.attrs.unnumbered !== true && (level <= 3 || level === 6))
        result.contents.push({
          position,
          level: level === 6 ? 0 : level,
          number,
          title: contentsHeadingTitle(node),
        });
    }
    if (node.type.name === "latexRawBlock" && String(node.attrs.raw ?? "").includes("\\")) {
      // Preserve only independent counters through recognized opaque floats.
      // Unsupported commands still invalidate all subsequent numbering.
      const effect = inspectRaw
        ? rawCounterEffect(
            latexWithoutComments(String(node.attrs.raw)),
            statementNames,
            (literalCommands ??= literalCounterCommands(preamble)),
          )
        : null;
      if (!effect) headingsReliable = statementsReliable = false;
      if (effect?.statement) {
        const declaration = declarations.environments.get(effect.statement);
        const number = advanceStatement(declaration);
        if (effect.label && declaration) {
          addLabel(effect.label, {
            position,
            row: 0,
            number,
            kind: "statement",
            title: declaration.title,
          });
        }
      }
      reliable = false;
      tablesReliable = false;
      figuresReliable = false;
      algorithmsReliable = false;
      listingsReliable = false;
      footnotesReliable = false;
      return false;
    }
    if (node.type.name === "latexScientific" && node.attrs.layout?.kind === "contentFloat") {
      const table = node.attrs.layout.floatType === "table";
      const captioned = node.attrs.layout.captioned === true;
      if (captioned) {
        if (table) tableCounter++;
        else figureCounter++;
      }
      const reliableFloat = table ? tablesReliable : figuresReliable;
      const number =
        captioned && reliableFloat
          ? `${chapterPrefix()}${table ? tableCounter : figureCounter}`
          : null;
      if (table) result.tables.set(position, { number });
      else result.figures.set(position, { number, panels: [] });
      if (captioned)
        result.floatContents.push({
          position,
          level: 1,
          number,
          title: contentsCaption(node),
          kind: table ? "table" : "figure",
        });
      const label = String(node.attrs.label ?? "");
      if (captioned && label)
        addLabel(label, {
          position,
          row: 0,
          number,
          kind: table ? "table" : "figure",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- LaTeX's printed name (\figurename, \refname…), which follows the document like the PDF
          title: table ? "Table" : "Figure",
        });
    }
    const floatListing =
      node.type.name === "latexRichPreview" &&
      node.attrs.environment === "minted" &&
      node.attrs.sourceMeta?.float === true;
    if (
      (node.type.name === "latexRichPreview" &&
        (node.attrs.environment === "lstlisting" ||
          node.attrs.environment === "lstinputlisting")) ||
      floatListing
    ) {
      // An include whose options cannot be read may be captioned: later numbers are unknown.
      if (node.attrs.sourceMeta?.captionUnknown === true) listingsReliable = false;
      const captioned = node.attrs.caption != null;
      if (captioned && floatListing) floatListingCounter++;
      else if (captioned) listingCounter++;
      const number = !captioned
        ? null
        : floatListing
          ? listingsReliable && !floatListingsVariable
            ? String(floatListingCounter)
            : null
          : listingsReliable
            ? `${chapter > 0 ? chapterPrefix() : ""}${listingCounter}`
            : null;
      result.listings.set(position, { number });
      if (captioned && node.attrs.label)
        addLabel(String(node.attrs.label), {
          position,
          row: 0,
          number,
          kind: "listing",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- LaTeX's printed name (\figurename, \refname…), which follows the document like the PDF
          title: "Listing",
        });
    }
    if (
      (node.type.name === "latexScientific" && node.attrs.layout?.kind === "algorithm") ||
      (node.type.name === "latexRichPreview" && node.attrs.kind === "compiledAlgorithm")
    ) {
      const layout = node.attrs.layout ?? node.attrs.sourceMeta;
      if (layout.captioned) algorithmCounter++;
      const number = algorithmsReliable && layout.captioned ? String(algorithmCounter) : null;
      result.algorithms.set(position, { number });
      const names: string[] = [];
      node.forEach((line) => names.push(String(line.attrs.command)));
      const lines = algorithmLineLayout(names, Number(layout.interval));
      if (lines)
        node.forEach((_line, offset, index) =>
          result.algorithmLines.set(position + 1 + offset, lines[index]!),
        );
      if (layout.label)
        addLabel(String(layout.label), {
          position,
          row: 0,
          number,
          kind: "algorithm",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- LaTeX's printed name (\figurename, \refname…), which follows the document like the PDF
          title: "Algorithm",
        });
    }
    if (
      (node.type.name === "latexRichPreview" &&
        ["figure", "figureLayout"].includes(String(node.attrs.kind))) ||
      (node.type.name === "latexScientific" && node.attrs.layout?.kind === "framedFigure")
    ) {
      const meta = node.attrs.sourceMeta;
      const raw = latexWithoutComments(
        node.attrs.kind === "figure" && node.attrs.editable === true
          ? (serializeLatexVisualBlock(node.toJSON()) ?? String(node.attrs.raw ?? ""))
          : String(node.attrs.raw ?? ""),
      );
      const captioned =
        node.attrs.layout?.kind === "framedFigure"
          ? node.attrs.layout.captioned
          : node.attrs.kind === "figureLayout"
            ? meta?.captionRange != null
            : latexVisualFloatHasCaption({ attrs: node.attrs });
      if (captioned) figureCounter++;
      if (/\\caption\s*\*/u.test(raw)) figuresReliable = false;
      const number = captioned && figuresReliable ? `${chapterPrefix()}${figureCounter}` : null;
      const label = String(node.attrs.label ?? "");
      const captionAt = raw.indexOf("\\caption");
      const labelAt = raw.indexOf("\\label");
      if (
        label &&
        node.attrs.captionRemoved !== true &&
        (((node.attrs.kind === "figure" || node.attrs.layout?.kind === "framedFigure") &&
          captionAt >= 0 &&
          labelAt > captionAt) ||
          (meta?.captionRange && meta?.labelRange?.from > meta.captionRange.from))
      )
        // oxlint-disable-next-line t3code/no-untranslated-copy -- LaTeX's printed name (\figurename, \refname…), which follows the document like the PDF
        addLabel(label, { position, row: 0, number, kind: "figure", title: "Figure" });
      const panels: (string | null)[] = [];
      let panelCounter = 0;
      if (node.attrs.kind === "figureLayout" && Array.isArray(node.attrs.items)) {
        (node.attrs.items as { label: string }[]).forEach((item, index) => {
          const panel = meta?.panels?.[index];
          if (!panel?.subfigure) {
            panels.push(null);
            return;
          }
          if (panel.captionRange) panelCounter++;
          const letter =
            panel.captionRange && figuresReliable ? String.fromCharCode(96 + panelCounter) : null;
          panels.push(letter);
          if (item.label && panel.captionRange && panel.labelRange?.from > panel.captionRange.from)
            addLabel(item.label, {
              position,
              row: 0,
              number: number !== null && letter !== null ? number + letter : null,
              kind: "figure",
              // oxlint-disable-next-line t3code/no-untranslated-copy -- LaTeX's printed name (\figurename, \refname…), which follows the document like the PDF
              title: "Figure panel",
              panelIndex: index,
              panelNumber: letter,
            });
        });
      }
      result.figures.set(position, { number, panels });
      if (captioned)
        result.floatContents.push({
          position,
          level: 1,
          number,
          title: contentsCaption(node),
          kind: "figure",
        });
      return false;
    }
    if (node.type.name === "latexRichPreview" && node.attrs.kind === "table") {
      const raw = latexWithoutComments(String(node.attrs.raw ?? ""));
      const hasCaption = latexVisualFloatHasCaption({ attrs: node.attrs });
      const captions = [...raw.matchAll(/\\caption\b/gu)];
      const numbered =
        hasCaption &&
        (/\\begin\{(?:table\*?|longtable)\}/u.test(raw) ||
          node.attrs.tableKind === "long" ||
          node.attrs.sourceMeta?.longtable != null);
      if (numbered) tableCounter++;
      if (captions.length > 1 || /\\caption\s*\*/u.test(raw)) tablesReliable = false;
      const number = numbered && tablesReliable ? `${chapterPrefix()}${tableCounter}` : null;
      result.tables.set(position, { number });
      if (numbered)
        result.floatContents.push({
          position,
          level: 1,
          number,
          title: contentsCaption(node),
          kind: "table",
        });
      const label = String(node.attrs.label ?? "");
      const captionAt = captions[0]?.index;
      const labelAt = raw.indexOf("\\label");
      // A label before its caption binds an earlier TeX counter, not this table.
      if (
        label &&
        node.attrs.captionRemoved !== true &&
        (node.attrs.tableCanonical === true ||
          captionAt === undefined ||
          labelAt < 0 ||
          captionAt < labelAt)
      )
        // oxlint-disable-next-line t3code/no-untranslated-copy -- LaTeX's printed name (\figurename, \refname…), which follows the document like the PDF
        addLabel(label, { position, row: 0, number, kind: "table", title: "Table" });
      return false;
    }
    if (node.type.name === "latexScientific" && !node.attrs.layout) {
      const environment = String(node.attrs.environment);
      const declaration = declarations.environments.get(environment);
      const number = advanceStatement(declaration);
      const title = declaration?.title ?? environment[0]!.toUpperCase() + environment.slice(1);
      result.statements.set(position, {
        title,
        number,
        kind: declaration?.kind ?? "theorem",
        style:
          declaration?.style ??
          (["definition", "example", "proof"].includes(environment)
            ? "definition"
            : ["remark", "remarks"].includes(environment)
              ? "remark"
              : "plain"),
        boldPrefix:
          declaration?.boldPrefix ?? !["proof", "remark", "remarks"].includes(environment),
        proof: environment === "proof" && !declaration,
        proofEnd: environment === "proof" && !declaration && declarations.defaultProofEnd,
      });
      node.descendants((child) => {
        // Nested statements and equations own their labels.
        if (["latexScientific", "latexDisplayMath"].includes(child.type.name)) return false;
        if (child.type.name === "latexInlineCommand" && child.attrs.name === "label")
          addLabel(String(child.attrs.argument), {
            position,
            row: 0,
            number,
            kind: "statement",
            title,
          });
      });
    }
    if (
      node.type.name === "latexRichPreview" &&
      /\\begin\s*\{(?:equation|align|gather|multline|eqnarray|subequations)\*?\}/u.test(
        String(node.attrs.raw ?? ""),
      )
    ) {
      // Opaque previews do not expose their internal equation order to the editor.
      reliable = false;
    }
    if (node.type.name !== "latexDisplayMath") return;
    const environment = String(node.attrs.environment ?? "");
    const projected = projectMathNumbering(String(node.attrs.tex ?? ""));
    const rowCommands: readonly (readonly string[])[] =
      Array.isArray(node.attrs.numbering) &&
      node.attrs.numbering.every(
        (row: unknown) =>
          Array.isArray(row) && row.every((command: unknown) => typeof command === "string"),
      )
        ? node.attrs.numbering
        : (projected?.commands ?? [[]]);
    // `multline` (starred too) is one equation: its tag, label and number go on its last row.
    const single = latexDisplayMathKind(environment)?.unit === "display";
    const commands = single
      ? [...rowCommands.slice(0, -1).map(() => []), rowCommands.flat()]
      : rowCommands;
    if (!projected || (environment === "equation" && commands.length !== 1)) reliable = false;
    const numbered = latexDisplayMathKind(environment)?.numbered === true;
    const prefix =
      scope === "chapter"
        ? chapterPrefix()
        : scope === "section"
          ? `${chapterPrefix()}${latexCounterLabel(section, appendix && documentClass === "article" ? "Alph" : "arabic")}.`
          : "";
    // `subequations` takes one number and letters its rows: (2a), (2b).
    const subequations = /^\\begin\{subequations\}/u.test(
      String(node.attrs.lockedSource ?? node.attrs.numberingSource ?? ""),
    );
    let letters = 0;
    if (subequations) {
      counter++;
      const label = typeof node.attrs.groupLabel === "string" ? node.attrs.groupLabel : null;
      if (label)
        addLabel(label, {
          position,
          row: 0,
          number: reliable ? prefix + counter : null,
          kind: "equation",
        });
    }
    const rows = commands.map((row, rowIndex) => {
      const tags = row.filter((command) => /^\\tag\b/u.test(command));
      const tag = tags[0];
      const tagValue =
        tags.length === 1 && tag ? /^\\tag(\*)?\s*\{([^{}\\%#$&_^~]+)\}$/u.exec(tag) : null;
      if (tags.length > 1) reliable = false;
      const suppressed = row.some((command) => /^\\(?:notag|nonumber)\b/u.test(command));
      const counted =
        numbered && !suppressed && !tag && !(single && rowIndex < commands.length - 1);
      if (counted && !subequations) counter++;
      if (counted && subequations) letters++;
      const number = tag
        ? (tagValue?.[2] ?? null)
        : counted && reliable
          ? prefix + counter + (subequations ? latexCounterLabel(letters, "alph") : "")
          : null;
      const display = number === null ? null : tagValue?.[1] === "*" ? number : `(${number})`;
      for (const command of row) {
        const label = /^\\label\s*\{([^{}\\%\s]+)\}$/u.exec(command)?.[1];
        if (!label) continue;
        addLabel(label, { position, row: rowIndex, number, kind: "equation" });
      }
      return { number, display };
    });
    result.equations.set(position, rows);
    return false;
  });
  const seenManual = new Set<string>();
  for (const entry of manualContents) {
    const position = bySourceId.get(String(entry.targetSourceId));
    const key = JSON.stringify([position, entry.level, entry.title]);
    if (position !== undefined && !seenManual.has(key)) {
      seenManual.add(key);
      result.contents.push({
        position,
        level: Number(entry.level ?? 1),
        number: "",
        title: String(entry.title ?? ""),
      });
    }
  }
  result.contents.sort((a, b) => a.position - b.position);
  // A key defined twice, whatever owns either label, numbers nothing; while the project's
  // assembly is incomplete, text not read may define it or step any counter: keys show.
  for (const key of latexRepeatedLabels(source)) result.labels.delete(key);
  if (incomplete)
    for (const [key, target] of result.labels)
      result.labels.set(key, { ...target, number: null, panelNumber: null });
  return result;
}

const referenceInputs = new WeakMap<DocumentNode, string>();

/** Counter dependencies only. Immutable subtrees keep their cached contribution;
 * splitting prose or changing a formula body does not introduce a counter event.
 * Unrecognized objects retain their complete input rather than guessing their effects.
 */
function referenceInput(node: DocumentNode): string {
  const cached = referenceInputs.get(node);
  if (cached !== undefined) return cached;
  const type = node.type.name;
  let value: string;
  if (node.isText || type === "inlineMath" || type === "hardBreak") value = "";
  else if (
    ["doc", "paragraph", "bulletList", "orderedList", "listItem", "blockquote"].includes(type) ||
    (type === "latexScientific" &&
      [
        "direction",
        "basicBox",
        "boxRegion",
        "minipage",
        "sourceColumns",
        "contentGroup",
        "fullWidthTitle",
        "macroHeading",
        "macroLayout",
        "macroField",
        "alignment",
      ].includes(String(node.attrs.layout?.kind)))
  ) {
    value = type === "latexScientific" ? JSON.stringify([type, node.attrs.layout?.kind]) : "";
    node.forEach((child) => {
      value += referenceInput(child);
    });
    if (type === "latexScientific") value += '["end-scientific"]';
  } else if (type === "latexDisplayMath") {
    const projected = projectMathNumbering(String(node.attrs.tex ?? ""));
    const commands =
      Array.isArray(node.attrs.numbering) &&
      node.attrs.numbering.every(
        (row: unknown) =>
          Array.isArray(row) && row.every((command: unknown) => typeof command === "string"),
      )
        ? node.attrs.numbering
        : (projected?.commands ?? [[]]);
    const shared = /^\\begin\{subequations\}/u.test(
      String(node.attrs.lockedSource ?? node.attrs.numberingSource ?? ""),
    )
      ? ["subequations", node.attrs.groupLabel ?? null]
      : null;
    value = JSON.stringify([
      type,
      node.attrs.environment,
      projected !== null,
      commands,
      ...(shared ? [shared] : []),
    ]);
  } else if (type === "latexRichPreview" && node.attrs.kind === "table") {
    const raw = latexWithoutComments(String(node.attrs.raw ?? ""));
    const captions = [...raw.matchAll(/\\caption\b/gu)];
    const captionAt = captions[0]?.index;
    const labelAt = raw.indexOf("\\label");
    value = JSON.stringify([
      type,
      "table",
      latexVisualFloatHasCaption({ attrs: node.attrs }),
      /\\begin\{(?:table\*?|longtable)\}/u.test(raw),
      node.attrs.tableKind,
      node.attrs.sourceMeta?.longtable != null,
      captions.length,
      /\\caption\s*\*/u.test(raw),
      node.attrs.caption,
      node.attrs.label,
      node.attrs.captionRemoved,
      node.attrs.tableCanonical,
      captionAt === undefined || labelAt < 0 || captionAt < labelAt,
    ]);
  } else if (type === "latexScientific" && !node.attrs.layout) {
    value = JSON.stringify([type, node.attrs.environment]);
    node.forEach((child) => {
      value += referenceInput(child);
    });
    value += '["end-scientific"]';
  } else if (type === "heading") {
    value = JSON.stringify([
      type,
      node.attrs.level,
      node.attrs.unnumbered,
      node.attrs.referenceLabel,
      referenceHeadingTitle(node),
    ]);
    node.forEach((child) => {
      value += referenceInput(child);
    });
  } else {
    value = JSON.stringify(node.toJSON(), (key, input: unknown) =>
      key === "sourceId" ? undefined : input,
    );
  }
  referenceInputs.set(node, value);
  return value;
}

/** Ordinary source has setup plus model-owned counter events. Any source-wide
 * counter customization keeps the conservative whole-source invalidation path.
 */
function referenceSourceInput(source: string): string {
  const clean = latexWithoutComments(activeLatexSource(source));
  const boundary = latexDocumentBoundary(clean)?.from ?? 0;
  const body = clean.slice(boundary);
  return /\\(?:setcounter|addtocounter|counterwithin|counterwithout|numberwithin|catcode|frontmatter|backmatter|includeonly|newtheoremstyle|newtheorem|theoremstyle|newenvironment|renewenvironment|newcommand|renewcommand|def|gdef|xdef|captionof|captionsetup|subcaptionsetup|the[A-Za-z]+|footnotemark|footnotetext|usepackage|RequirePackage|lstlistingname)\b|showonlyrefs|numberbychapter\s*=/u.test(
    body,
  )
    ? clean
    : clean.slice(0, boundary);
}

const emptyBibliography: LinkedBibliography = [];

export function latexEquationReferences(
  source: () => string,
  compiledSource: () => string | null = () => null,
  /** While a document loads progressively: the whole document and its opening block. */
  opening: () => { readonly document: JSONContent; readonly start: number } | null = () => null,
  /** Whether the project's assembly is incomplete. */
  incomplete: () => boolean = () => false,
  linked: () => LinkedBibliography = () => emptyBibliography,
) {
  let cachedSource: string | null | undefined;
  let compiled: CompiledBibliographyItem[] | null = null;
  const bibliography = () => {
    const value = compiledSource();
    if (value !== cachedSource) {
      cachedSource = value;
      compiled = compiledBibliographyItems(value);
    }
    return compiled;
  };
  let decoratedDocument: DocumentNode | undefined;
  let decoratedReferences: EquationReferences | undefined;
  let headingDecorations = DecorationSet.empty;
  let countedInput: string | undefined;
  let countedSource: string | undefined;
  let countedBibliography: CompiledBibliographyItem[] | null | undefined;
  let countedLinked: LinkedBibliography | undefined;
  let lastSource: string | undefined;
  let sourceInput = "";
  const currentSourceInput = () => {
    const next = source();
    if (next !== lastSource) {
      lastSource = next;
      sourceInput = referenceSourceInput(next);
      if (/\\(?:bibliography|printbibliography)\b/u.test(next)) {
        sourceInput += JSON.stringify(bibliographyRequest(next));
      }
    }
    return sourceInput;
  };
  let countedIncomplete = false;
  let openingCount:
    | { doc: DocumentNode; references: EquationReferences; source: string }
    | undefined;
  const count = (doc: DocumentNode) => {
    countedInput = referenceInput(doc);
    countedSource = currentSourceInput();
    countedBibliography = bibliography();
    countedLinked = linked();
    countedIncomplete = incomplete();
    return equationReferences(doc, source(), countedBibliography, countedIncomplete, countedLinked);
  };
  const dependenciesUnchanged = (doc: DocumentNode) =>
    referenceInput(doc) === countedInput &&
    currentSourceInput() === countedSource &&
    bibliography() === countedBibliography &&
    linked() === countedLinked &&
    incomplete() === countedIncomplete;
  return new Plugin({
    key: latexEquationReferencesKey,
    state: {
      init: (_config, state) => {
        const plan = opening();
        if (!plan || (plan.document.content?.length ?? 0) === state.doc.childCount)
          return count(state.doc);
        // Number from the whole document at once, so references in the first
        // blocks never change while the rest loads.
        const whole = latexWholeDocument(state.schema, plan.document);
        const references = count(whole);
        openingCount = { doc: whole, references, source: source() };
        if (plan.start === 0) return references;
        let prefix = 0;
        for (let index = 0; index < plan.start; index++) prefix += whole.child(index).nodeSize;
        return shiftReferences(references, -prefix);
      },
      apply: (transaction, previous, _oldState, state) => {
        if (isLatexVisualLoading(transaction)) {
          // The initial count already includes forward references at their final
          // positions. A prepend can shift the partial maps, so use the original
          // whole count only after proving both content and external inputs.
          if (transaction.getMeta(LATEX_VISUAL_LOADING) === "done") {
            const prepared = openingCount;
            openingCount = undefined;
            if (
              prepared &&
              prepared.source === source() &&
              prepared.doc.eq(state.doc) &&
              dependenciesUnchanged(state.doc)
            )
              return prepared.references;
            return settleReferences(count(state.doc), previous);
          }
          // Appended blocks already have their positions. A prepend shifts
          // every position by its size, including those of blocks not yet
          // loaded before it (negative until then), which mapping would not move.
          return transaction.steps.some((step) => (step as { from?: number }).from === 0)
            ? shiftReferences(
                previous,
                transaction.doc.content.size - transaction.before.content.size,
              )
            : previous;
        }
        if (transaction.docChanged) openingCount = undefined;
        if (transaction.getMeta(latexEquationReferencesKey)) {
          // While loading, the partial document would lose forward targets;
          // completion renumbers the whole document.
          if (opening()) return previous;
          if (
            !previous.contents.some((entry) => entry.number === "") &&
            dependenciesUnchanged(state.doc)
          )
            return previous;
          // Source acknowledgements still recheck packages/counters and compiled
          // bibliography. An equal presentation retains its identity and layout
          // caches; positions have already been mapped by the typing transaction.
          return settleReferences(count(state.doc), previous);
        }
        if (!transaction.docChanged) return previous;
        // Text edits preserve numbering and labels; heading edits update only their titles.
        if (isOrdinaryTyping(transaction)) {
          const mapped = mapReferences(previous, transaction);
          if (decoratedDocument === transaction.before && decoratedReferences === previous) {
            headingDecorations = headingDecorations.map(transaction.mapping, transaction.doc);
            decoratedDocument = transaction.doc;
            decoratedReferences = mapped;
          }
          return mapped;
        }
        if (
          !previous.contents.some((entry) => entry.number === "") &&
          dependenciesUnchanged(state.doc)
        ) {
          // A whole-object replacement can delete its old start position even
          // when the counter contribution is equal. Recount that case; ordinary
          // splits/joins and attribute edits only map surviving targets.
          const positions = [
            ...previous.headings.keys(),
            ...previous.equations.keys(),
            ...previous.statements.keys(),
            ...previous.tables.keys(),
            ...previous.figures.keys(),
            ...previous.algorithms.keys(),
            ...previous.listings.keys(),
            ...previous.algorithmLines.keys(),
            ...previous.footnotes.keys(),
            ...previous.bibliographies.keys(),
            ...[
              ...previous.labels.values(),
              ...previous.anchors.values(),
              ...previous.citations.values(),
              ...previous.contents,
              ...previous.floatContents,
            ].map((entry) => entry.position),
          ];
          if (!positions.some((position) => transaction.mapping.mapResult(position).deleted))
            return mapReferences(previous, transaction);
        }
        return settleReferences(count(state.doc), previous);
      },
    },
    view: (view) => ({ destroy: () => clearLatexReferenceHighlight(view) }),
    props: {
      decorations(state) {
        const references = latexEquationReferencesKey.getState(state);
        if (decoratedDocument === state.doc && decoratedReferences === references)
          return headingDecorations;
        headingDecorations = DecorationSet.create(
          state.doc,
          [...(references?.headings ?? [])].flatMap(([position, heading]) => {
            // While a document loads, headings beyond its loaded part wait.
            const node =
              position >= 0 && position < state.doc.content.size
                ? state.doc.nodeAt(position)
                : null;
            return node
              ? [
                  Decoration.node(position, position + node.nodeSize, {
                    "data-latex-heading-number": heading.number ?? "",
                    "data-latex-chapter-name": heading.chapterName,
                  }),
                ]
              : [];
          }),
        );
        decoratedDocument = state.doc;
        decoratedReferences = references;
        return headingDecorations;
      },
    },
  });
}
