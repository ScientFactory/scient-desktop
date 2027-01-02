import { type JSONContent } from "./nodes";
import {
  isProtectedLatexBeamerNode,
  LATEX_SOURCE_PIECE,
  isLatexSlideLayout,
  patchLatexBeamerBlock,
  type LatexBeamerHooks,
  withinLatexSlideBody,
  LATEX_BEAMER_ATOM,
  LATEX_BEAMER_MARK,
  latexInlineWrapperSource,
  isLatexEmptyWrapper,
  latexBeamerSetup,
  latexWithoutWrapperRuns,
  latexWrapperRuns,
  latexWrapperKeys,
  latexInlineWrapper,
  withLatexBeamerSetup,
  latexBeamerLocksRetained,
  latexEmptyWrapperLocks,
  latexBeamerLocks,
} from "./latexBeamer";
import {
  type LatexSourceEdit,
  type LatexOwnedSourcePatch,
  latexOwnedSourcePatch,
} from "./latexSourceEditPlan";
import {
  type LatexVisualDocument,
  type LatexVisualSourceBlock,
  type LatexVisualSetup,
  withSourceId,
  protectedLatexSources,
} from "./compiler/model";
import {
  type DocumentSourcePatch,
  applyDocumentSourcePatches,
} from "@scientfactory/scient-document/patches";
import {
  latexPreambleEnd,
  composeLatexSourcePatches,
  maskLatexSource,
  latexSourceCommands,
  type LatexSourceRange,
  latexDocumentBoundary,
  latexGainsBlankLine,
  latexSourceArgument,
  latexWithoutComments,
  latexSpacesEnd,
} from "./latexSourceSyntax";
import {
  isLatexBodyDefinition,
  SOURCE_ONLY_INLINE_COMMANDS,
  minipageRowRanges,
} from "./compiler/boundaries";
import { latexVisualNodeSignature, FIGURE_APPEARANCE, comparableNode } from "./compiler/compare";
import { textGraphemes, escapeText, LATEX_EM_DASH } from "./compiler/tokens";
import {
  parseInline,
  INLINE_ATOMS,
  LATEX_LOCKED_LITERAL,
  metadataText,
  latexTableInlineContent,
  graphicsPathCell,
  textWithBreaks,
  latexCitationParts,
  ENDS_WITH_CONTROL_WORD,
} from "./compiler/inline";
import {
  latexLengthInches,
  latexVisualLayoutProfile,
  LATEX_PAPER_SIZES,
} from "./latexVisualLayout";
import {
  findDelimiter,
  latexCommentRanges,
  requiredArgument,
  optionalArgumentRange,
  hasLatexComment,
  trimSourceRange,
  closingBrace,
  type OptionalArgumentRange,
} from "./compiler/syntax";
import {
  type FieldPatch,
  replaceField,
  type LatexVisualMathAttributes,
  parseLatexVisualDisplayMath,
  hasDisplayDrawingEdits,
  patchDisplaySource,
  parseLatexVisualMathSource,
  latexVisualMathSource,
  patchedDisplayMathBody,
  applyPatches,
  displayMathWrapper,
  renameEnvironment,
} from "./compiler/math";
import {
  type LatexDocumentNames,
  latexUnreadEffects,
  latexDocumentNames,
} from "./latexDocumentRedefinitions";
import { development, traceLive } from "./trace";
import {
  subequationAlignment,
  fixedMathGrid,
  withMathReferenceLabel,
  withMathNumbering,
  singleMathReferenceLabel,
  patchNumberedMathSource,
  projectMathNumbering,
} from "./latexMathNumbering";
import { isOuterLatexDisplayEnvironment } from "./latexDisplayMathKinds";
import {
  withFrontmatterBody,
  frontmatterBodyDepth,
  readMacroLayout,
  pageLayoutBody,
} from "./compiler/layout";
import { latexFrontMatterFields } from "./latexFrontMatterFields";
import {
  latexTitleDeclarationList,
  latexDocumentCommand,
  latexLetterCommand,
  latexTitleDeclarations,
  latexAttachingCommandEnd,
} from "./latexDocumentStructure";
import {
  type LatexFieldReading,
  type LatexFieldPiece,
  latexFieldPiecesEdit,
  latexFieldPrintedText,
} from "./latexFieldPieces";
import {
  frontMatterOwnNames,
  fieldReading,
  latexKeywordEnvironment,
  titleMetadata,
  type LatexFrontMatterEntry,
  HIDDEN_AUTHOR_COMMENT,
} from "./compiler/frontMatter";
import {
  type LatexFieldChange,
  withLatexEdit,
  type LatexCodeEdit,
  latexKeptRunsHold,
  latexFieldChange,
  latexCodeEdit,
  latexProseEdit,
  latexKeptPairs,
  latexKeptStretch,
  latexKeptEnds,
} from "./latexEditRanges";
import {
  type BibliographyEntry,
  SCIENTIFIC_ENVIRONMENTS,
  sourceEdges,
  SIMPLE_LAYOUT_ENVIRONMENTS,
  listingCaption,
  parseBibliographyPreview,
  withoutEdgeSpaces,
  parseRichPreview,
} from "./compiler/rich";
import { latexTableRowTerminator } from "./latexTableAuthoring";
import {
  type LatexFigurePanel,
  panelCaptionParts,
  parseFigurePreview,
  type ImageAlias,
} from "./compiler/figures";
import {
  type FieldRange,
  inlineSourceUnits,
  commandFullRange,
  type InlineSourceUnit,
} from "./compiler/fields";
import {
  safeLatexLabel,
  latexTableSelectionBounds,
  type LatexTableCellLayout,
  exactMetadataSource,
  commandArgument,
  safeLatexArgument,
  latexVisualFloatHasCaption,
  tableSourceDigest,
  TABLE_STRUCTURE_ATTRIBUTES,
} from "./compiler/tables";
import {
  latexInnerOrigins,
  type LatexBlockOrigins,
  latexWithInnerOrigins,
} from "./latexBlockOrigins";
import { BODY_STATEMENT_LINE } from "./compiler/declarations";
import { latexContentHeading, latexContentWrapper, latexContentFloat } from "./latexContentLayouts";
import {
  parseLatexAlgorithm,
  algorithmRowIdentity,
  type AlgorithmDialect,
  algorithmLineSource,
  type AlgorithmSegment,
} from "./latexAlgorithm";
import {
  latexColorBoxOpening,
  expandColorBoxLoop,
  latexColorBoxSplit,
  latexColorMarkSource,
} from "./latexColorBoxes";
import { setLatexEnvironmentOption } from "./latexObjectProperties";
import { latexBasicBoxOpening } from "./latexBasicBoxes";
import { latexFramedFigureOpening } from "./latexFramedFigure";
import { latexPageLayoutOpening } from "./latexPageLayouts";
import {
  algorithmContent,
  environmentContainerLayout,
  ALGORITHM_ATOM,
  algorithmTextSlots,
  scientificSourceRanges,
} from "./compiler/structure";
import { latexEnvironmentContainer, latexProtectedSourceKept } from "./latexEnvironmentContainers";
import { signaturePackages } from "./compiler/macros";
import {
  inlineLatexLiteralSource,
  LATEX_LITERAL_BLOCK_ENVIRONMENTS,
  latexLiteralObject,
  withLatexLiteralSettings,
  activeLatexSource,
} from "./latexLiteral";
import { latexNoteSource } from "./latexNoteSource";
import {
  LATEX_INLINE_MARKS,
  latexMarkKey,
  latexTextMarkSource,
  latexFontGroupSource,
  containsLatexLegacyFontSwitch,
  latexTextDeclarationAt,
} from "./latexTextFormatting";
import { latexDirectionMark } from "./latexLanguage";
import {
  readLatexSignature,
  latexFillsOpenSlot,
  type LatexOpenSlot,
} from "./latexCommandSignatures";
import { latexListOptionsSource, parseLatexListOptions } from "./latexListOptions";
import {
  visualSetup,
  documentBody,
  withDocumentDefinitions,
  literalSettingsBody,
  type DocumentBoundary,
} from "./compiler/setup";
import { LATEX_HEADING_STYLES, contentsEntry } from "./compiler/contents";
import { physicalLongTablePatches } from "./latexLongTable";
import {
  latexExamNestedEnvironment,
  latexExamOpeningIn,
  latexExamItemCommand,
  latexExamItemMovesPlainly,
  latexExamListCounter,
  type LatexExamListKind,
} from "./latexExamLists";
import { latexListPresentation } from "./latexListCounters";
import {
  latexPackageInventory,
  newLatexCommandPackages,
  ensureLatexPackages,
  ensureLatexMenuColors,
} from "./latexPackages";
import { latexHeadingSource, patchLatexHeadingSource } from "./latexHeadingSource";
import { latexParagraphSplice } from "./latexParagraphSplice";
import {
  type LatexListSource,
  itemOpening,
  type LatexListItemSource,
  LATEX_ITEM_SLOT,
  ITEM_LEAD,
} from "./compiler/lists";
import { type LatexItemProof, latexItemOpener } from "./latexItemOwners";
import { latexSplitBodies, latexGapDeletion, latexGapInsertion } from "./latexGaps";
import {
  latexWithoutEmptied,
  latexWithoutSlices,
  latexSliceInsertions,
} from "./latexWrapperSlices";
import { latexApostropheSeparated } from "./latexApostropheText";
import { latexGapOutsideMarks } from "./latexGapMarks";
import { latexWithoutEmptiedParagraphs } from "./latexEmptiedParagraphs";
import { latexLosesReferencedLabel, latexRepeatsLabel } from "./latexLabelAuthoring";
import { latexMovesReferencedLabel } from "./latexLabelOwners";
import {
  latexDocumentNamesInForce,
  withUpdatedLatexDocumentNames,
  latexBlockSwitchEnd,
  isLatexBlockSwitch,
} from "./latexBlockSwitches";
import { documentLoopSourceRange } from "./latexDocumentLoops";
import { newMathSymbolPackages } from "./mathSymbols";
import {
  introducesLatexParagraphDirection,
  latexParagraphDirectionSupported,
  prepareLatexParagraphDirectionSetup,
} from "./latexParagraphDirectionSetup";
import { latexWrappingPatches } from "./latexWrappingPatches";
import { createScientexCompiler } from "./compiler/document";

export { latexVisualLayoutProfile, type LatexVisualLayoutProfile } from "./latexVisualLayout";

export { LATEX_SOURCE_PIECE };

export { type LatexVisualSourceBlock, type LatexVisualDocument } from "./compiler/model";

export { LATEX_HEADING_STYLES, latexRomanNumber } from "./compiler/contents";

export {
  LATEX_LOCKED_LITERAL,
  metadataText,
  latexTableInlineContent,
  latexCitationParts,
} from "./compiler/inline";

export { closingBrace } from "./compiler/syntax";

export {
  type LatexVisualMathAttributes,
  latexVisualMathSource,
  parseLatexVisualMathSource,
  parseLatexVisualDisplayMath,
  displayMathBodyRange,
  parseStructuredMathEnvironment,
} from "./compiler/math";

export { type LatexFrontMatterEntry } from "./compiler/frontMatter";

export {
  latexVisualFloatHasCaption,
  latexVisualTablePresentation,
  type LatexTableCellLayout,
  latexTableSelectionBounds,
} from "./compiler/tables";

export {
  type LatexFigureArtwork,
  type LatexFigurePanel,
  panelCaptionParts,
} from "./compiler/figures";

export { escapeText } from "./compiler/tokens";

export { latexVisualNodeSignature } from "./compiler/compare";

export { type LatexInlineEditingScope } from "./compiler/fields";

export { latexInlineFieldContent } from "./compiler/rich";

export { isLatexBodyDefinition } from "./compiler/boundaries";

const {
  projectLatexVisualDocument,
  parseList,
  projectLatexItemBody,
  parseHeading,
  bodyDefinitionSpan,
  classifyBlock,
} = createScientexCompiler(serializeLatexVisualBlock);
export { projectLatexVisualDocument, projectLatexVisualDocument as compileScientex };

/** Locked Beamer pieces (overlay markers, set-up lines): no edit may drop or replace one. */
function lockedBeamerSources(nodes: readonly JSONContent[]): string[] {
  return nodes.flatMap((node) =>
    isProtectedLatexBeamerNode(node)
      ? [`beamer\u0000${String(node.attrs?.raw ?? "")}`]
      : lockedBeamerSources(node.content ?? []),
  );
}

/** Note marks, separate note texts and margin notes: Visual keeps them locked. */
function isLockedLatexNote(node: JSONContent): boolean {
  return (
    node.type === "latexInlineCommand" &&
    ["footnotemark", "footnotetext", "marginpar"].includes(String(node.attrs?.name))
  );
}

/** A locked atom or note: cut, pasted and dragged whole, never changed inside. */
function isLatexMovablePiece(node: JSONContent): boolean {
  return guardedAtom(node) || isLockedLatexNote(node);
}

/** The source of every movable piece in the nodes. */
function movablePieces(nodes: readonly JSONContent[]): string[] {
  return nodes.flatMap((node) =>
    isLatexMovablePiece(node) ? [String(node.attrs?.raw ?? "")] : movablePieces(node.content ?? []),
  );
}

/** A locked note or Beamer piece: an edit never changes one inside. */
function isLatexRetainedPiece(node: JSONContent): boolean {
  return isLockedLatexNote(node) || isProtectedLatexBeamerNode(node);
}

interface LatexVisualDocumentChange {
  readonly source: string;
  readonly edit: LatexSourceEdit;
  readonly structural: boolean;
  readonly projection: LatexVisualDocument;
  readonly materializedGenerator?: boolean;
}

function declarationPatches(
  source: string,
  stages: readonly (readonly DocumentSourcePatch[])[],
): readonly LatexOwnedSourcePatch[] {
  const begin = latexPreambleEnd(source);
  return composeLatexSourcePatches(source, stages).map((patch) =>
    patch.start === patch.end
      ? {
          ...patch,
          insertionAffinity: patch.start === begin ? ("after" as const) : ("before" as const),
        }
      : patch,
  );
}

import type { LatexVisualLayoutUpdate } from "./settingsView";
export type { LatexVisualLayoutUpdate } from "./settingsView";
type RecordPatches = (patches: readonly DocumentSourcePatch[]) => void;

/** `source` with the patches that change it applied, after they are reported to `onPatches`. */
function withRecordedPatches(
  source: string,
  patches: readonly (DocumentSourcePatch | null)[],
  onPatches?: RecordPatches,
): string {
  const owned = patches.filter((patch): patch is DocumentSourcePatch => patch !== null);
  if (!owned.length) return source;
  onPatches?.(owned);
  return applyDocumentSourcePatches(source, owned);
}

/** `text` inserted at `at`, after a line end when the line before is still open. */
function withInsertedLines(
  source: string,
  at: number,
  text: string,
  eol: string,
  onPatches?: RecordPatches,
): string {
  const boundary = at > 0 && !/[\r\n]/u.test(source[at - 1]!) ? eol : "";
  return withRecordedPatches(
    source,
    [{ start: at, end: at, expected: "", replacement: boundary + text }],
    onPatches,
  );
}

function replaceOrInsertPreambleLine(
  source: string,
  pattern: RegExp,
  value: string,
  insertionAt: number,
  eol: string,
  onPatches?: RecordPatches,
): string {
  const match = pattern.exec(maskLatexSource(source.slice(0, insertionAt), { literals: true }));
  if (!match) return withInsertedLines(source, insertionAt, value + eol, eol, onPatches);
  const patch = latexOwnedSourcePatch(source, match.index, match.index + match[0].length, value);
  return withRecordedPatches(source, [patch], onPatches);
}

export function updateLatexVisualLayoutSource(
  source: string,
  update: Partial<LatexVisualLayoutUpdate>,
): { source: string; edit: LatexSourceEdit } | null {
  const classAt =
    latexSourceCommands(source).find(
      (command) => command.name === "documentclass" && command.depth === 0,
    )?.from ?? -1;
  const documentClass = /^\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^{}]+)\}/u.exec(
    source.slice(classAt),
  );
  const begin = findDelimiter(source, "\\begin{document}", 0);
  if (classAt < 0 || !documentClass || begin < 0 || classAt > begin) return null;
  const eol = sourceLineEnding(source);
  const targetClass = update.documentClass ?? documentClass[2];
  if (targetClass !== documentClass[2]) {
    if (
      !["article", "report", "book"].includes(targetClass ?? "") ||
      !["article", "report", "book"].includes(documentClass[2] ?? "")
    )
      return null;
    if (targetClass === "article" && /\\(?:chapter|part)\b/u.test(source.slice(begin))) return null;
    if (
      targetClass !== "book" &&
      /\\(?:frontmatter|mainmatter|backmatter)\b/u.test(source.slice(begin))
    )
      return null;
  }
  let changed = source;
  const stages: (readonly DocumentSourcePatch[])[] = [];
  const record = (patches: readonly DocumentSourcePatch[]) => {
    stages.push(patches);
  };
  if (
    update.baseFontPt !== undefined ||
    update.paper !== undefined ||
    update.documentClass !== undefined ||
    update.orientation !== undefined
  ) {
    const options = (documentClass[1] ?? "")
      .split(",")
      .filter(
        (option) =>
          !(update.baseFontPt !== undefined && /^(?:10|11|12)pt$/u.test(option.trim())) &&
          !(update.orientation !== undefined && /^(?:landscape|portrait)$/u.test(option.trim())) &&
          !(
            update.paper !== undefined &&
            /^(?:a4|a5|b5|letter|legal|executive)paper$/u.test(option.trim())
          ),
      );
    if (update.baseFontPt !== undefined) options.push(`${update.baseFontPt}pt`);
    if (update.paper !== undefined) options.push(`${update.paper}paper`);
    if (update.orientation === "landscape") options.push("landscape");
    const value = options.filter(Boolean).join(",");
    const opening = `\\documentclass${value ? `[${value}]` : ""}{${targetClass}}`;
    const end = classAt + documentClass[0].length;
    changed = withRecordedPatches(
      source,
      [latexOwnedSourcePatch(source, classAt, end, opening)],
      record,
    );
  }
  const margins =
    update.margins ??
    (update.margin === undefined
      ? undefined
      : { top: update.margin, right: update.margin, bottom: update.margin, left: update.margin });
  if (margins !== undefined || update.paper !== undefined || update.orientation !== undefined) {
    if (margins !== undefined) {
      const values = Object.values(margins).map((value) => latexLengthInches(value));
      const profile = latexVisualLayoutProfile(source);
      const paper = LATEX_PAPER_SIZES[update.paper ?? profile.paper];
      const landscape = update.orientation
        ? update.orientation === "landscape"
        : profile.paperWidthIn > profile.paperHeightIn;
      const width = landscape ? paper.height : paper.width;
      const height = landscape ? paper.width : paper.height;
      if (
        Object.values(margins).some(
          (value) => !/^(?:\d+(?:\.\d*)?|\.\d+)\s*(?:in|cm|mm|pt)$/u.test(value.trim()),
        ) ||
        values.some((value) => value === null || value <= 0) ||
        (latexLengthInches(margins.left ?? "") ?? profile.marginLeftIn) +
          (latexLengthInches(margins.right ?? "") ?? profile.marginRightIn) >=
          width ||
        (latexLengthInches(margins.top ?? "") ?? profile.marginTopIn) +
          (latexLengthInches(margins.bottom ?? "") ?? profile.marginBottomIn) >=
          height
      )
        return null;
    }
    const options = (value: string) =>
      [
        ...value
          .split(/,(?![^{}]*\})/u)
          .filter(
            (option) =>
              !(
                update.margin !== undefined &&
                /^(?:margin|hmargin|vmargin|top|right|bottom|left|inner|outer|textwidth|textheight|width|height|total|scale|hscale|vscale)\s*=/u.test(
                  option.trim(),
                )
              ) &&
              !(
                update.margins &&
                Object.keys(update.margins).some((side) =>
                  new RegExp(`^${side}\\s*=`).test(option.trim()),
                )
              ) &&
              !(
                update.orientation !== undefined &&
                /^(?:landscape|portrait)(?:\s*=|$)/u.test(option.trim())
              ) &&
              !(
                update.paper !== undefined &&
                /^(?:(?:a4|a5|b5|letter|legal|executive)paper\b|(?:paper|paperwidth|paperheight)\s*=)/u.test(
                  option.trim(),
                )
              ),
          ),
        ...(update.margins
          ? Object.entries(update.margins).map(
              ([side, value]) => `${side}=${value.replace(/\s+/gu, "")}`,
            )
          : update.margin !== undefined
            ? [`margin=${update.margin.replace(/\s+/gu, "")}`]
            : []),
        ...(update.paper !== undefined ? [`${update.paper}paper`] : []),
        ...(update.orientation !== undefined ? [update.orientation] : []),
      ]
        .filter(Boolean)
        .join(",");
    const at = findDelimiter(changed, "\\begin{document}", 0);
    const preamble = changed.slice(0, at);
    const clean = maskLatexSource(preamble, { literals: true });
    const geometry = /\\usepackage(?:\[([^\]]*)\])?\{geometry\}/u;
    const configure = /\\geometry\s*\{((?:[^{}]|\{[^{}]*\})*)\}/gu;
    if (
      geometry.test(clean) ||
      /\\usepackage(?:\[[^\]]*\])?\{[^{}]*\bgeometry\b[^{}]*\}/u.test(clean)
    ) {
      const patches: (DocumentSourcePatch | null)[] = [];
      const loaded = geometry.exec(clean);
      const replace = (match: RegExpMatchArray, value: string) =>
        latexOwnedSourcePatch(changed, match.index!, match.index! + match[0].length, value);
      if (loaded)
        patches.push(replace(loaded, `\\usepackage[${options(loaded[1] ?? "")}]{geometry}`));
      const configurations = [...clean.matchAll(configure)];
      for (const configuration of configurations)
        patches.push(replace(configuration, `\\geometry{${options(configuration[1]!)}}`));
      if (!loaded && !configurations.length)
        patches.push({
          start: at,
          end: at,
          expected: "",
          replacement: `\\geometry{${options("")}}${eol}`,
        });
      changed = withRecordedPatches(changed, patches, record);
    } else if (margins !== undefined) {
      // Introducing geometry must retain the other standard-class margins.
      const profile = latexVisualLayoutProfile(source);
      if (!["article", "report", "book"].includes(profile.documentClass)) return null;
      const retained = update.margins
        ? (["top", "right", "bottom", "left"] as const)
            .filter((side) => update.margins?.[side] === undefined)
            .map((side) => {
              const values = {
                top: profile.marginTopIn,
                right: profile.marginRightIn,
                bottom: profile.marginBottomIn,
                left: profile.marginLeftIn,
              };
              return `${side}=${values[side].toFixed(6)}in`;
            })
            .join(",")
        : "";
      const replacement =
        (preamble.endsWith("\n") ? "" : eol) +
        `\\usepackage[${[retained, options("")].filter(Boolean).join(",")}]{geometry}${eol}`;
      changed = withRecordedPatches(
        changed,
        [{ start: at, end: at, expected: "", replacement }],
        record,
      );
    }
  }
  if (update.paragraphStyle !== undefined) {
    for (const [command, value] of [
      ["parindent", update.paragraphStyle === "spaced" ? "0pt" : "1.5em"],
      ["parskip", update.paragraphStyle === "spaced" ? "0.75em" : "0pt plus 1pt"],
    ]) {
      changed = replaceOrInsertPreambleLine(
        changed,
        new RegExp(`\\\\setlength\\{\\\\${command}\\}\\{[^{}]+\\}`, "u"),
        `\\setlength{\\${command}}{${value}}`,
        findDelimiter(changed, "\\begin{document}", 0),
        eol,
        record,
      );
    }
  }
  return { source: changed, edit: { source, patches: declarationPatches(source, stages) } };
}

function isSupportedLatexInlineCommand(name: string): boolean {
  return (
    (INLINE_ATOMS.has(name) || name === LATEX_SOURCE_PIECE) &&
    !SOURCE_ONLY_INLINE_COMMANDS.has(name)
  );
}

/** Atoms whose bytes only an explicit source edit may change. */
function isLatexLockedAtom(node: {
  type?: string | { name: string } | undefined;
  attrs?: Record<string, unknown> | null | undefined;
}): boolean {
  const type = typeof node.type === "string" ? node.type : node.type?.name;
  return (
    type === "latexInlineCommand" &&
    (node.attrs?.name === LATEX_SOURCE_PIECE ||
      node.attrs?.name === "proseMacro" ||
      (node.attrs?.name === "verb" && node.attrs.linkText === LATEX_LOCKED_LITERAL))
  );
}

/** Text that would extend a control word written before it, or be eaten as its delimiter. */
const CONTROL_WORD_CONTINUATION = /^[\p{L}\p{M}\t\r\n ]/u;

/** Source ending in a control word and the spaces TeX skips after it. */
const ENDS_WITH_SKIPPED_SPACE =
  /(?:^|[^\\])(?:\\\\)*\\[A-Za-z]+(?:[\t ]+(?:\r?\n[\t ]*)?|\r?\n[\t ]*)$/u;

/** The line end of the file being written: what a fragment of it without one takes. */
let fileLineEnding = "\n";

function sourceLineEnding(source: string) {
  return source.includes("\r\n") ? "\r\n" : source.includes("\n") ? "\n" : fileLineEnding;
}

/** Runs `write`, which may write fragments of `source`, with the line end of `source` for them. */
function withFileLineEnding<T>(source: string, write: () => T): T {
  const outer = fileLineEnding;
  fileLineEnding = sourceLineEnding(source);
  try {
    return write();
  } finally {
    fileLineEnding = outer;
  }
}

function insertField(at: number, value: string): FieldPatch {
  return { from: at, to: at, value };
}

/** Keep field coordinates in the original source. A refused spelling aborts the entire edit. */
function writeField(
  patches: FieldPatch[],
  source: string,
  range: LatexSourceRange,
  text: string,
  write: (raw: string, text: string) => string | null = patchedPlainFieldSource,
) {
  const value = write(source.slice(range.from, range.to), text);
  if (value === null) return false;
  patches.push(replaceField(range, value));
  return true;
}

/** Sort disjoint fields in place. At one offset, later insertions appear first. */
function patchDisjointFields(source: string, patches: FieldPatch[]) {
  let boundary = source.length;
  for (const { from, to, value } of patches.sort((a, b) => b.from - a.from)) {
    if (from < 0 || to < from || to > boundary) return null;
    source = source.slice(0, from) + value + source.slice(to);
    boundary = from;
  }
  return source;
}

type FieldTypes = { number: number; string: string; boolean: boolean; unknown: unknown };

/** Checks that `value` is an object whose fields exist and, unless "unknown", have that type. */
function hasFields<V, F extends Record<string, keyof FieldTypes>>(
  value: V,
  fields: F,
): value is V & { [K in keyof F]: FieldTypes[F[K]] } {
  const record = value as Record<string, unknown> | null;
  return (
    typeof record === "object" &&
    record !== null &&
    Object.entries(fields).every(
      ([key, type]) => key in record && (type === "unknown" || typeof record[key] === type),
    )
  );
}

/** Retain hidden comments even when replacing or deleting their surrounding content. */
function preserveSourceComments(
  original: string,
  replacement: string,
  eol: string,
  following: string,
  pieces: readonly string[] = [],
): string {
  // A removed piece takes the comments inside it along.
  for (const piece of new Set(pieces)) {
    if (!piece.includes("%")) continue;
    let extra = original.split(piece).length - replacement.split(piece).length;
    while (extra-- > 0) original = original.replace(piece, "");
  }
  if (!original.includes("%") && !replacement.includes("%")) return replacement;
  const existing = new Map<string, number>();
  const replacementRanges = latexCommentRanges(replacement);
  for (const range of replacementRanges) {
    const comment = replacement.slice(range.from, range.to).replace(/\r?\n$/u, "");
    existing.set(comment, (existing.get(comment) ?? 0) + 1);
  }
  let result = replacement;
  // A retained final comment must not swallow the following source or new text.
  if (
    replacementRanges.at(-1)?.to === replacement.length &&
    !replacement.endsWith("\n") &&
    !/^\r?\n/u.test(following)
  )
    result += eol;
  for (const range of latexCommentRanges(original)) {
    const comment = original.slice(range.from, range.to).replace(/\r?\n$/u, "");
    // A bare % ends its line and says nothing: it goes with the text it ended.
    if (!comment.slice(1).trim()) continue;
    const count = existing.get(comment) ?? 0;
    if (count > 0) existing.set(comment, count - 1);
    else result += comment + eol;
  }
  return result;
}

// Derived only from the immutable projection. No ownership, history or
// serialization state. The original setup is shared by worker projections.
interface DefinitionContext {
  readonly setup: LatexVisualSetup;
  readonly bodyFrom: number;
  readonly names: LatexDocumentNames;
  readings?: (() => LatexVisualSetup)[];
  unread?: ReturnType<typeof latexUnreadEffects>;
}

const definitionContexts = new WeakMap<LatexVisualDocument, DefinitionContext>();

function definitionContext(doc: LatexVisualDocument, setup: LatexVisualSetup) {
  const cached = definitionContexts.get(doc);
  if (cached?.setup === setup) return cached;
  const boundary = latexDocumentBoundary(doc.source);
  const bodyFrom = boundary?.bodyFrom ?? 0;
  const body = doc.source.slice(bodyFrom, boundary?.bodyTo);
  const names = latexDocumentNames(setup.math.packages.preamble, body);
  const context: DefinitionContext = {
    setup,
    bodyFrom,
    names,
  };
  definitionContexts.set(doc, context);
  return context;
}

function carryDefinitionContext(
  before: LatexVisualDocument,
  change: LatexVisualDocumentChange,
  context: DefinitionContext,
) {
  const { projection: after, edit } = change;
  if (
    change.structural ||
    edit.root ||
    edit.physical?.length ||
    edit.patches.length !== 1 ||
    after.setup !== context.setup ||
    after.blocks.length !== before.blocks.length ||
    after.source !== change.source ||
    edit.source !== before.source
  )
    return;
  const patch = edit.patches[0]!;
  const start = patch.start - context.bodyFrom,
    end = patch.end - context.bodyFrom;
  const body = context.names.body;
  if (context.names.hasLocalSites || context.setup.opaque || !latexDocumentBoundary(before.source))
    return;
  // Only reuse definitions if no control sequence or group can have moved.
  if (start < 0 || end < start || end > body.length || body.length - start > 32768) return;
  const tail = body.slice(Math.max(0, body.length - 32768), start);
  let i = tail.length;
  while (i && /[A-Za-z0-9 .,!?\r\n\t]/u.test(tail[i - 1]!)) i--;
  if (
    !/\r?\n[ \t]*\r?\n/u.test(tail.slice(i)) ||
    !/^[A-Za-z0-9 .,!?\r\n\t]*$/u.test(body.slice(end))
  )
    return;
  if (
    patch.expected === undefined ||
    !/^[A-Za-z0-9 ]*$/u.test(patch.replacement) ||
    !/^[A-Za-z0-9 ]*$/u.test(patch.expected) ||
    body.slice(start, end) !== patch.expected
  )
    return;
  traceLive("definition-reuse", [after.blocks.length, context.names.names.size]);
  definitionContexts.set(after, {
    setup: context.setup,
    bodyFrom: context.bodyFrom,
    names: { ...context.names, body: body.slice(0, start) + patch.replacement + body.slice(end) },
  });
}

/** Exact assembled UTF-16 position, read-only. Unknown effects stop lookup. */
export function visualDefinitionAt(doc: LatexVisualDocument, at: number, name: string) {
  if (!doc.setup || doc.generated || doc.setup.standaloneFragment || !Number.isSafeInteger(at))
    return null;
  const context = definitionContext(doc, doc.setup);
  const { names, bodyFrom } = context;
  const offset = at - bodyFrom;
  if (offset < 0 || offset >= names.body.length) return null;
  const effects = (context.unread ??= latexUnreadEffects(
    doc.setup.math.packages.preamble,
    names.body,
  ));
  if (
    effects.preamble ||
    effects.firstUse.size ||
    effects.stops.some((stop) => stop <= offset) ||
    names.changesState(name)
  )
    return { kind: "unknown" } as const;
  return names.scopedMeaning(name, offset);
}

/** The labels equations lose with their number in the change being written. */
let unnumberedLabels: Set<string> | null = null;

function serializeNumberedMath(
  attributes: LatexVisualMathAttributes,
  source: string,
): string | null {
  const original = parseLatexVisualDisplayMath(source);
  if (!original?.numberingSource) return null;
  if (
    source.includes("\\begin{tikzcd}") ||
    subequationAlignment(source) ||
    fixedMathGrid(source) ||
    hasDisplayDrawingEdits(source)
  ) {
    if (
      (original.environment ?? null) !== (attributes.environment ?? null) ||
      (original.wrapper ?? "bracket") !== (attributes.wrapper ?? "bracket") ||
      (original.groupLabel ?? null) !== (attributes.groupLabel ?? null) ||
      JSON.stringify(original.numbering ?? null) !== JSON.stringify(attributes.numbering ?? null)
    )
      return null;
    return patchDisplaySource(source, attributes.tex);
  }
  if (
    original.environment !== (attributes.environment ?? undefined) ||
    (original.wrapper ?? "bracket") !== (attributes.wrapper ?? "bracket")
  ) {
    // The compact Numbered control may change a single equation's wrapper,
    // including one with a label, which goes when its number does. Tags and per-row
    // metadata stay protected.
    const plain = attributes.numbering ? null : withMathReferenceLabel(source, "");
    const switched = withMathNumbering(plain ?? source, attributes.environment === "equation");
    if (switched === null) return null;
    const label = plain === null ? null : singleMathReferenceLabel(source);
    if (label) unnumberedLabels?.add(label);
    const parsed = parseLatexVisualMathSource(switched, true);
    if (
      !parsed ||
      parsed.environment !== (attributes.environment ?? undefined) ||
      (parsed.wrapper ?? "bracket") !== (attributes.wrapper ?? "bracket") ||
      JSON.stringify(parsed.numbering ?? null) !== JSON.stringify(attributes.numbering ?? null)
    )
      return null;
    return patchNumberedMathSource(switched, attributes.tex);
  }
  if (JSON.stringify(original.numbering ?? null) !== JSON.stringify(attributes.numbering ?? null)) {
    // Only the single outer reference label may change here. Row metadata and
    // all other numbering commands still have to match the original source.
    const desired = latexVisualMathSource(attributes, true);
    const label = singleMathReferenceLabel(desired);
    const relabeled = label === null ? null : withMathReferenceLabel(source, label);
    if (relabeled === null) return null;
    const parsed = parseLatexVisualMathSource(relabeled, true);
    if (
      !parsed ||
      JSON.stringify(parsed.numbering ?? null) !== JSON.stringify(attributes.numbering ?? null)
    )
      return null;
    return patchNumberedMathSource(relabeled, attributes.tex);
  }
  return patchNumberedMathSource(source, attributes.tex);
}

/** A formula containing an outer display, such as `\(\begin{multline}…\)`, cannot compile. */
function nestsOuterDisplay(node: JSONContent): boolean {
  if (node.type === "latexInlineMath" || node.type === "latexDisplayMath")
    return [...String(node.attrs?.tex ?? "").matchAll(/\\begin\s*\{([A-Za-z]+\*?)\}/gu)].some(
      (match) => isOuterLatexDisplayEnvironment(match[1]!),
    );
  return node.content?.some(nestsOuterDisplay) ?? false;
}

/**
 * A changed block inside a list item or quote. Formulas and prose are patched
 * in place; a formula whose text cannot be located refuses the edit (null)
 * rather than rewriting its wrapper.
 */
function patchedChildBlock(
  block: LatexVisualSourceBlock,
  child: JSONContent,
  setup?: LatexVisualSetup,
): string | null {
  if (latexVisualNodeSignature(block.node) === latexVisualNodeSignature(child)) return block.source;
  // A box in a list reads its body with the document's declarations, as projection did.
  if (setup && block.node.type === "latexScientific" && child.attrs?.layout)
    return patchPageLayoutStructure(block.source, child, setup, null);
  if (block.node.type === "latexDisplayMath" && child.type === "latexDisplayMath") {
    if (block.node.attrs?.numberingSource)
      return serializeNumberedMath(
        { ...child.attrs, tex: String(child.attrs?.tex ?? "") },
        block.source,
      );
    const display = patchedDisplayMathBody(block, child);
    if (display !== undefined) return display;
    // Same wrapper but the body cannot be located, or a locked display: refuse.
    if (
      block.node.attrs?.lockedSource ||
      (block.node.attrs?.wrapper === child.attrs?.wrapper &&
        (block.node.attrs?.environment ?? null) === (child.attrs?.environment ?? null))
    )
      return null;
  }
  // A quote in a list is patched inside its own body, as a quote at the top level is.
  if (setup && block.node.type === "blockquote" && child.type === "blockquote") {
    const quote = patchedBlockquote(block, child, setup);
    if (quote !== undefined) return quote;
  }
  // Written anew, the child would respell its untouched source or lose its wrapper: refuse.
  return (
    minimallyPatchedBlock(block, child) ??
    (respellsProse(block) ||
    (SOURCE_WRAPPERS.has(block.node.type ?? "") && block.node.type !== child.type)
      ? null
      : serializeLatexVisualBlock(child))
  );
}

/**
 * A quote whose blocks keep their places: each changed block is patched in
 * its own source range and the gaps between blocks stay. A structural change
 * edits the body as a document. Undefined leaves the caller's usual fallback
 * available, while null refuses a mapped child edit.
 */
function patchedBlockquote(
  block: LatexVisualSourceBlock,
  node: JSONContent,
  setup: LatexVisualSetup,
): string | null | undefined {
  const opening = "\\begin{quote}";
  const ending = "\\end{quote}";
  if (!block.source.startsWith(opening) || !block.source.endsWith(ending)) return undefined;
  const body = block.source.slice(opening.length, block.source.length - ending.length);
  const projected = projectLatexVisualDocument(body, 1, setup);
  const before = block.node.content ?? [];
  const after = node.content ?? [];
  if (
    projected.blocks.length !== before.length ||
    after.length !== before.length ||
    projected.blocks.some(
      (child, index) =>
        latexVisualNodeSignature(child.node) !== latexVisualNodeSignature(before[index]!),
    )
  ) {
    const changed = withFrontmatterBody(false, 0, () => patchNestedBody(body, node, setup, null));
    return changed === null ? undefined : opening + changed + ending;
  }
  const patches: FieldPatch[] = [];
  for (const [index, child] of projected.blocks.entries()) {
    const value = patchedChildBlock(child, after[index]!, setup);
    if (value === null) return null;
    if (value !== child.source) patches.push(replaceField(child, value));
  }
  return opening + applyPatches(body, patches) + ending;
}

/** A keyword list or CCS concept drawn as pieces, after one of its text fields changes. */
function latexKeywordPiecesSource(
  raw: string,
  reading: (field: string) => LatexFieldReading,
  before: readonly LatexFieldPiece[],
  after: readonly LatexFieldPiece[],
): string | null {
  const leading = raw.length - raw.trimStart().length;
  const environment = latexKeywordEnvironment(raw.trim());
  const list = environment
    ? { ...environment, name: "keywords", from: environment.from + leading }
    : latexDocumentCommand(raw, leading);
  const edit = list && latexFieldPiecesEdit(list.value, reading(list.name), before, after);
  return edit
    ? raw.slice(0, list.from + edit.from) + edit.text + raw.slice(list.from + edit.to)
    : null;
}

/** A letter line (`\signature`, `\opening`) after its one plain field changes. */
function latexLetterLineSource(raw: string, text: string): string | null {
  const list = latexLetterCommand(raw, raw.length - raw.trimStart().length);
  if (!list || metadataText(list.value) === null) return null;
  const patched = patchedPlainFieldSource(list.value, text);
  return patched === null ? null : raw.slice(0, list.from) + patched + raw.slice(list.to);
}

/** Restore the printed title without replacing existing document metadata. */
function ensureLatexTitleBlock(
  source: string,
  defaultTitle: string,
  onPatches?: RecordPatches,
): string | null {
  const boundary = latexDocumentBoundary(source);
  if (!boundary) return null;
  const begin = boundary.from;
  if (
    /\\maketitle\b/u.test(
      maskLatexSource(source.slice(boundary.bodyFrom, boundary.bodyTo), { literals: true }),
    )
  )
    return source;
  const eol = sourceLineEnding(source);
  let changed = source;
  // Existing declarations keep every byte, including `\title[Short]{…}` and
  // authblk's `\author[1]{…}`; only a missing one is created. A declaration
  // the parser cannot read is not missing.
  const declared = latexTitleDeclarations(source.slice(0, begin));
  const preamble = maskLatexSource(source.slice(0, begin), { literals: true });
  for (const command of ["title", "author", "date"]) {
    if (declared.has(command)) continue;
    if (new RegExp(`\\\\${command}(?![A-Za-z@])`, "u").test(preamble)) return null;
    changed =
      setPreambleCommandArgument(
        changed,
        command,
        command === "title" ? escapeText(defaultTitle) : "",
        eol,
        onPatches,
      ) ?? changed;
  }
  const changedBoundary = latexDocumentBoundary(changed);
  if (!changedBoundary) return null;
  const at = changedBoundary.bodyFrom;
  const replacement = eol + "\\maketitle" + eol;
  return withRecordedPatches(
    changed,
    [{ start: at, end: at, expected: "", replacement }],
    onPatches,
  );
}

/** Explicit title creation/conversion. Imported custom title pages stay source-owned. */
export function prepareLatexDocumentTitle(
  source: string,
  paragraphIndex?: number,
): {
  source: string;
  edit: LatexSourceEdit;
  previousTitle: string;
  title: string;
} | null {
  const projected = projectLatexVisualDocument(source);
  const printed = projected.blocks.filter((block) => block.node.attrs?.kind === "title");
  const boundary = latexDocumentBoundary(source);
  if (!boundary || printed.length > 1) return null;
  // A custom titlepage is not evidence that a standard title block is missing.
  const uncommented = maskLatexSource(source, { literals: true });
  if (/\\begin\s*\{titlepage\}/u.test(uncommented)) return null;
  const body = uncommented.slice(boundary.bodyFrom, boundary.bodyTo);
  if (
    /\\(?:title|author|date)\s*\{/u.test(body) ||
    (printed.length === 0 && /\\maketitle\b/u.test(body))
  )
    return null;
  const previous = titleMetadata(source);
  // A declared title is replaced only when it is one plain text field.
  const declared = previous.frontMatter.filter((entry) => entry.name === "title");
  const plainTitle =
    declared.length === 1 && declared[0]!.pieces.length === 1 && declared[0]!.pieces[0]!.editable
      ? declared[0]!.pieces[0]!.text
      : null;
  const previousTitle = previous.title ?? plainTitle;
  if (previousTitle === null) return null;
  let changed = source;
  const stages: (readonly DocumentSourcePatch[])[] = [];
  const record = (patches: readonly DocumentSourcePatch[]) => {
    stages.push(patches);
  };
  let title = previousTitle;
  if (paragraphIndex !== undefined) {
    const paragraph = projected.blocks[paragraphIndex];
    if (
      !paragraph?.editable ||
      paragraph.node.type !== "paragraph" ||
      /(?<!\\)%/u.test(paragraph.source) ||
      !paragraph.node.content?.length ||
      paragraph.node.content.some((node) => node.type !== "text" || node.marks?.length)
    )
      return null;
    title = paragraph.node.content
      .map((node) => node.text ?? "")
      .join("")
      .trim();
    if (!title) return null;
    const { from: start, to: end, source: expected } = paragraph;
    changed = withRecordedPatches(source, [{ start, end, replacement: "", expected }], record);
    changed =
      setPreambleCommandArgument(
        changed,
        "title",
        escapeText(title),
        sourceLineEnding(source),
        record,
      ) ?? changed;
  }
  const titled = ensureLatexTitleBlock(changed, title, record);
  if (titled === null) return null;
  changed = titled;
  const patches = declarationPatches(source, stages);
  return {
    source: changed,
    edit: { source, patches },
    previousTitle,
    title,
  };
}

/** Project an owned edit (including history inverses), never an unowned whole-source escape. */
export function projectLatexSourceEdit(
  edit: LatexSourceEdit,
  content: JSONContent,
  setupSource?: string,
  previous?: LatexVisualDocument,
): LatexVisualDocumentChange | null {
  let source: string,
    setup = setupSource;
  try {
    source = applyDocumentSourcePatches(edit.source, edit.patches);
    if (edit.root) {
      const root = applyDocumentSourcePatches(edit.root.source, edit.root.patches);
      if (setup === edit.root.source) setup = root;
    } else if (setup === edit.source) setup = source;
  } catch {
    return null;
  }
  const local =
    previous &&
    previous.source === edit.source &&
    !edit.root?.patches.length &&
    !edit.physical?.length
      ? projectLocalSourceEdit(previous, source, content, edit.patches, setup ?? source)
      : null;
  if (local) return { source, edit, structural: true, projection: local };
  const projected = projectLatexVisualDocument(source, 0, setup ?? source);
  if (roundTripSignature(projected.content) !== roundTripSignature(content)) return null;
  return {
    source,
    edit,
    structural: true,
    projection: adoptLatexVisualContent(source, content, projected),
  };
}

/**
 * A `thebibliography` entry after its text changes: only the text's own bytes
 * change, or null refuses the edit.
 */
function bibliographyEntrySource(
  entry: BibliographyEntry,
  body: string,
  change: LatexFieldChange | null,
): string | null {
  const patched = editedField(entry.body, body, change, () => body);
  return patched === null
    ? null
    : entry.source.slice(0, entry.bodyFrom) + patched + entry.source.slice(entry.bodyTo);
}

type TableAlignment = "left" | "center" | "right";

/** The one comment at the end of `source`, from its `%`; null for any other comment. */
function latexTrailingComment(source: string): string | null {
  const ranges = source.includes("%") ? latexCommentRanges(source) : [];
  const last = ranges.at(-1);
  return ranges.length === 1 && last && !source.slice(last.to).trim()
    ? source.slice(last.from)
    : null;
}

function serializeTableCellValue(value: string): string {
  return latexTableInlineContent(value) ? value : escapeText(value);
}

const SIUNITX_NUMBER = String.raw`[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)`;

/** The number siunitx reads in an S column, with optional uncertainty and exponent. */
const SIUNITX_CELL = new RegExp(
  String.raw`^\s*${SIUNITX_NUMBER}\s*(?:\(\d+(?:[.,]\d+)?\))?(?:\s*\\pm\s*${SIUNITX_NUMBER})?(?:\s*[eEdD]\s*[+-]?\d+)?\s*$`,
  "u",
);

/**
 * siunitx stops the document when the number in an S column cell does not
 * parse (3.0.1, or "ee" in "three"), unless the cell is braced. A finished
 * edit there must keep a readable number or stay grouped text.
 */
export function numericCellRefuses(
  columnKinds: readonly string[] | undefined,
  column: number,
  source: string,
  range: { readonly from: number; readonly to: number },
  value: string,
): boolean {
  if (columnKinds?.[column] !== "S") return false;
  if (source[range.from - 1] === "{" && source[range.to] === "}") return false;
  // Only a single enclosing group protects the entire cell. In {text}\value{}
  // the last brace belongs to the command, outside the protected text.
  const group = latexSourceArgument(value, 0);
  if (group && !value.slice(group.end).trim()) return false;
  // Text before and after the number is printed as is; the number itself must parse.
  const number = value.replace(/^[^\d.,+\-eEdD()\\]*/u, "").replace(/[^\d.,+\-eEdD()]*$/u, "");
  return number.trim() !== "" && !SIUNITX_CELL.test(number);
}

/**
 * A cell edit keeps the source spelling of the text it leaves unchanged.
 * Null when the cell has source but no exact patch exists: refuse the edit.
 */
function tableCellPatchValue(
  source: string,
  range: { readonly from: number; readonly to: number },
  value: string,
  change: LatexFieldChange | null = null,
): string | null {
  return editedField(source.slice(range.from, range.to), value, change, () =>
    serializeTableCellValue(value),
  );
}

/** Whether `source` has a live `\command`, readable or not. */
function hasLiveCommand(source: string, command: string): boolean {
  return latexSourceCommands(source).some((item) => item.name === command);
}

function serializeFigureLayout(node: JSONContent): string | null {
  const raw = String(node.attrs?.raw ?? "");
  const meta = node.attrs?.sourceMeta as
    | {
        panels: LatexFigurePanel[];
        captionLocked?: boolean;
        captionRange: LatexFigurePanel["captionRange"];
        labelRange: LatexFigurePanel["labelRange"];
      }
    | undefined;
  const items = node.attrs?.items as
    | { body: string; path: string; caption: string; label: string }[]
    | undefined;
  if (
    !meta ||
    !Array.isArray(meta.panels) ||
    !Array.isArray(items) ||
    items.length !== meta.panels.length
  )
    return null;
  const patches: FieldPatch[] = [];
  const patch = (
    range: FieldRange | null,
    value: unknown,
    kind: "text" | "label" | "path" = "text",
  ) => {
    if (
      typeof value !== "string" ||
      (kind === "label" && safeLatexLabel(value) === null) ||
      (kind === "path" && !graphicsPathCell(value, 0))
    )
      return false;
    if (!range) return value === "";
    if (range.from < 0 || range.to < range.from || range.to > raw.length) return false;
    if (value === range.original) return true;
    if (kind === "text") return writeField(patches, raw, range, value);
    patches.push(replaceField(range, value));
    return true;
  };
  for (const [index, panel] of meta.panels.entries()) {
    const item = items[index]!;
    if (!item) return null;
    if (panel.tikz) {
      if (item.body !== panel.textRange.original) return null;
    } else if (panel.path === null) {
      if (!patch(panel.textRange, item.body)) return null;
    } else if (!patch(panel.textRange, item.path, "path")) return null;
    if (
      latexGainsBlankLine(item.caption, panel.captionRange?.original) ||
      !patch(panel.captionRange, item.caption) ||
      !patch(panel.labelRange, item.label, "label")
    )
      return null;
  }
  if (meta.captionLocked && meta.captionRange?.original !== node.attrs?.caption) {
    const range = meta.captionRange;
    const before = range && panelCaptionParts(range.original);
    const after = typeof node.attrs?.caption === "string" && panelCaptionParts(node.attrs.caption);
    if (
      !range ||
      !before ||
      !after ||
      before.tail !== after.tail ||
      raw.slice(range.from, range.to) !== range.original ||
      !patch({ ...range, original: before.lead, to: range.from + before.lead.length }, after.lead)
    )
      return null;
  } else if (!patch(meta.captionRange, node.attrs?.caption)) return null;
  if (!patch(meta.labelRange, node.attrs?.label, "label")) return null;
  let result = raw;
  let boundary = raw.length;
  for (const patch of patches.sort((a, b) => b.from - a.from)) {
    if (patch.to > boundary) return null;
    result = result.slice(0, patch.from) + patch.value + result.slice(patch.to);
    boundary = patch.from;
  }
  return result;
}

/** The plain title field cannot round-trip formulas or citation commands. */
function protectedStatementTitle(source: string) {
  return (
    hasLiveCommand(source, "cite") ||
    (/[\\$]/u.test(source) &&
      !!parseInline(source)?.some((node) => node.type === "latexInlineMath"))
  );
}

/**
 * A column group's body read again with the group's IDs: read alone it numbers its blocks from zero,
 * and those IDs can name other blocks of the group. `children`, the group's blocks, give each ID; a
 * block without one, or every block when they do not match the reading, gets an ID naming no block.
 */
function withColumnGroupIds(
  parsed: LatexVisualDocument,
  group: string,
  children?: readonly JSONContent[],
): LatexVisualDocument {
  const aligned =
    children?.length === parsed.blocks.length &&
    parsed.blocks.every((block, index) => block.node.type === children[index]!.type);
  const blocks = parsed.blocks.map((block, index) => {
    const own = aligned ? children[index]!.attrs?.sourceId : null;
    const id = typeof own === "string" ? own : `${group}:${block.id}`;
    return { ...block, id, node: withSourceId(block.node, id) };
  });
  return { ...parsed, blocks, content: { ...parsed.content, content: blocks.map((b) => b.node) } };
}

/** Apply the nested edit with its own origins and the enclosing document's declarations. */
function patchNestedBody(
  source: string,
  next: JSONContent,
  setup: LatexVisualSetup,
  rootSource: string | null,
  live?: JSONContent,
  group?: { id: string; children?: readonly JSONContent[] },
): string | null {
  // Definitions inside a layout are local. A top-level reread would turn
  // a protected declaration into a live definition and make unrelated
  // paragraphs appear changed. Use the same scope for both passes.
  const nested = !group && frontmatterBodyDepth !== 0 && source.search(BODY_STATEMENT_LINE) >= 0;
  const readBody = (text: string) => projectLatexVisualDocument(text, nested ? 1 : 0, setup);
  const read = readBody(source);
  const parsed = group ? withColumnGroupIds(read, group.id, group.children) : read;
  const before =
    live && roundTripSignature(live) === roundTripSignature(parsed.content)
      ? adoptLatexVisualContent(source, live, parsed)
      : parsed;
  return (
    applyLatexVisualDocumentChange(
      source,
      before,
      { type: "doc", content: next.content ?? [] },
      {
        rootSource,
        allowRootUpdates: false,
        origins: latexInnerOrigins(next),
        ...(nested ? { read: readBody } : {}),
      },
    )?.source ?? null
  );
}

function patchPageLayoutStructure(
  raw: string,
  next: JSONContent,
  setup: LatexVisualSetup,
  rootSource: string | null,
  previous?: JSONContent,
): string | null {
  if (next.attrs?.layout?.kind === "macroLayout") {
    const template = readMacroLayout(raw, setup);
    if (
      !template ||
      template.fields.length !== next.content?.length ||
      JSON.stringify(template.layout) !== JSON.stringify(next.attrs.layout)
    )
      return null;
    const patches: FieldPatch[] = [];
    for (const [index, { range, style }] of template.fields.entries()) {
      const child = next.content[index]!;
      if (
        child.type !== "latexScientific" ||
        child.attrs?.layout?.kind !== "macroField" ||
        child.attrs.layout.index !== index
      )
        return null;
      const prior = previous?.content?.[index];
      if (prior && latexVisualNodeSignature(prior) === latexVisualNodeSignature(child)) continue;
      const value = patchNestedBody(range.value, child, setup, rootSource);
      // A blank line ends an argument TeX reads as short.
      if (value === null || (style.short && /\n[\t ]*\r?\n/u.test(value))) return null;
      patches.push({ from: range.from, to: range.to, value });
    }
    return applyPatches(raw, patches);
  }
  if (next.attrs?.layout?.kind === "environment")
    return patchEnvironmentContainer(raw, next, setup, rootSource, previous);
  if (isLatexSlideLayout(next.attrs?.layout?.kind))
    return patchLatexBeamerBlock(raw, next, setup.beamer, beamerHooks(0, setup, rootSource));
  const patchBody = (source: string, node = next) =>
    patchNestedBody(source, node, setup, rootSource);
  const patchRange = (range: {
    from: number;
    to: number;
    caption?: ReturnType<typeof latexSourceArgument>;
    label?: ReturnType<typeof latexSourceArgument>;
  }) => {
    const { from, to } = range;
    const value = patchBody(raw.slice(from, to));
    if (value === null) return null;
    const patches = [{ from, to, value }];
    if ("caption" in range) {
      const caption = String(next.attrs?.caption ?? "");
      const label = safeLatexLabel(next.attrs?.label ?? "");
      if (label === null || (!range.caption && caption) || (!range.label && label)) return null;
      if (latexGainsBlankLine(caption, range.caption?.value)) return null;
      if (range.caption && caption !== metadataText(range.caption.value))
        patches.push(replaceField(range.caption, escapeText(caption)));
      if (range.label && label !== range.label.value)
        patches.push(replaceField(range.label, label));
    }
    return applyPatches(raw, patches);
  };
  if (
    ["contentGroup", "fullWidthTitle", "macroHeading", "sourceColumns", "contentFloat"].includes(
      String(next.attrs?.layout?.kind),
    )
  ) {
    let owned =
      next.attrs?.layout?.kind === "sourceColumns"
        ? { from: 0, to: raw.length, layout: next.attrs.layout }
        : (latexContentHeading(raw, setup.contentHeadings) ??
          latexContentWrapper(raw) ??
          latexContentFloat(raw));
    if (!owned && next.attrs?.layout?.kind === "macroHeading") {
      const command = /^\\[A-Za-z]+\b/u.exec(raw);
      const argument = command && latexSourceArgument(raw, command[0].length);
      if (argument && !raw.slice(argument.end).trim())
        owned = { from: argument.from, to: argument.to, layout: next.attrs.layout };
    }
    if (!owned || JSON.stringify(owned.layout) !== JSON.stringify(next.attrs?.layout)) return null;
    if (next.attrs?.layout?.kind === "sourceColumns") {
      const id = String(next.attrs.sourceId ?? "latex-columns");
      const same =
        previous?.attrs?.sourceId === next.attrs.sourceId &&
        previous?.attrs?.layout?.kind === "sourceColumns";
      return patchNestedBody(raw, next, setup, rootSource, undefined, {
        id,
        ...(same ? { children: previous?.content ?? [] } : {}),
      });
    }
    return patchRange(owned);
  }
  // Property commands reproject an explicitly changed wrapper before dispatch.
  // Accept its retained source only when it represents the entire requested node.
  const proposed = String(next.attrs?.raw ?? "");
  if (proposed && proposed !== raw) {
    const parsed = classifyBlock(proposed, 0, setup);
    if (parsed && roundTripSignature(parsed) === roundTripSignature(next)) return proposed;
  }
  if (next.attrs?.layout?.kind === "algorithm") {
    const layout = next.attrs.layout;
    const algorithm = parseLatexAlgorithm(raw, layout.packageOptions);
    const original = algorithm && algorithmContent(algorithm, raw);
    if (
      !algorithm ||
      !original ||
      next.attrs.environment !==
        (algorithm.layout.floating === false ? "algorithmic" : "algorithm") ||
      layout.fontSize !== algorithm.layout.fontSize ||
      layout.floating !== algorithm.layout.floating ||
      typeof layout.captioned !== "boolean" ||
      typeof layout.interval !== "number" ||
      !Number.isInteger(layout.interval) ||
      layout.interval < 0 ||
      layout.interval > 100 ||
      typeof layout.placement !== "string" ||
      !/^[htbpH!]*$/u.test(layout.placement) ||
      (layout.dialect ?? "algpseudocode") !== algorithm.dialect ||
      // algorithm2e numbering is a declaration inside the body.
      (algorithm.dialect === "algorithm2e" && layout.interval !== algorithm.layout.interval)
    )
      return null;
    const content = next.content ?? [];
    if (!content.length) return null;
    const patches: FieldPatch[] = [];
    const title = String(next.attrs.title ?? "");
    const label = safeLatexLabel(layout.label ?? "");
    const eol = sourceLineEnding(raw);
    if (
      label === null ||
      (!layout.captioned && (title || label)) ||
      (layout.floating === false && (layout.captioned || layout.placement))
    )
      return null;
    if (layout.interval !== algorithm.layout.interval)
      patches.push({
        from: algorithm.innerFrom + "\\begin{algorithmic}".length,
        to: algorithm.innerOpeningTo,
        value: `[${layout.interval}]`,
      });
    if (layout.placement !== algorithm.layout.placement)
      patches.push({
        from: "\\begin{algorithm}".length,
        to: algorithm.openingTo,
        value: layout.placement ? `[${layout.placement}]` : "",
      });
    if (!layout.captioned && algorithm.caption) {
      patches.push({
        from: algorithm.caption.commandFrom,
        to: algorithm.caption.end,
        value: preserveSourceComments(
          raw.slice(algorithm.caption.commandFrom, algorithm.caption.end),
          "",
          eol,
          raw.slice(algorithm.caption.end),
        ),
      });
    } else if (layout.captioned && !algorithm.caption) {
      patches.push(
        insertField(
          algorithm.openingTo,
          `${eol}\\caption{${escapeText(title)}}${label ? `\\label{${label}}` : ""}${eol}`,
        ),
      );
    } else if (algorithm.caption && title !== metadataText(algorithm.caption.value)) {
      patches.push(replaceField(algorithm.caption, escapeText(title)));
    }
    if (algorithm.label && label !== algorithm.layout.label) {
      patches.push(
        label
          ? replaceField(algorithm.label, label)
          : { from: algorithm.label.commandFrom, to: algorithm.label.end, value: "" },
      );
    } else if (label && !algorithm.label && algorithm.caption) {
      patches.push(insertField(algorithm.caption.end, `\\label{${label}}`));
    }
    const rows = algorithmRowsPatches(raw, algorithm, original, content, eol);
    if (!rows) return null;
    patches.push(...rows);
    const result = applyPatches(raw, patches);
    return parseLatexAlgorithm(result, layout.packageOptions) ? result : null;
  }
  if (next.attrs?.layout?.kind === "colorBox") {
    const box = latexColorBoxOpening(raw);
    if (
      !box ||
      next.attrs.environment !== "tcolorbox" ||
      JSON.stringify(box.layout) !== JSON.stringify(next.attrs.layout)
    )
      return null;
    const expanded = expandColorBoxLoop(raw.slice(box.from, box.to));
    if (!expanded) return null;
    const split = latexColorBoxSplit(expanded.source);
    let body: string;
    if (split) {
      if (
        next.content?.length !== 2 ||
        next.content.some(
          (child, index) =>
            child.attrs?.layout?.kind !== "boxRegion" ||
            child.attrs.environment !== (index ? "tcblower" : "tcbupper"),
        )
      )
        return null;
      const upper = patchBody(expanded.source.slice(0, split.from), next.content[0]!);
      const lower = patchBody(expanded.source.slice(split.to), next.content[1]!);
      if (upper === null || lower === null) return null;
      body = upper + expanded.source.slice(split.from, split.to) + lower;
    } else {
      const changed = patchBody(expanded.source);
      if (changed === null) return null;
      body = changed;
    }
    // The node's retained source also lets document undo recover a materialized loop.
    const retained = String(next.attrs.raw ?? "");
    const retainedBox = latexColorBoxOpening(retained);
    const loop =
      expanded.loop ??
      (retainedBox
        ? expandColorBoxLoop(retained.slice(retainedBox.from, retainedBox.to))?.loop
        : null);
    if (loop && body.includes(loop.expanded)) body = body.replace(loop.expanded, () => loop.raw);
    let head = raw.slice(0, box.from);
    const title = String(next.attrs.title ?? "");
    const titleNodes = parseInline(box.title);
    const originalTitle = titleNodes && textWithBreaks(titleNodes);
    if (title !== originalTitle || next.attrs.titleRemoved === true) {
      const changed = setLatexEnvironmentOption(
        head,
        "tcolorbox",
        "title",
        title ? `{${escapeText(title)}}` : null,
      );
      if ("error" in changed) return null;
      head = changed.source;
    }
    return head + body + raw.slice(box.to);
  }
  if (next.attrs?.layout?.kind === "boxRegion") return patchBody(raw);
  if (next.attrs?.layout?.kind === "basicBox") {
    const box = latexBasicBoxOpening(raw);
    if (!box || JSON.stringify(box.layout) !== JSON.stringify(next.attrs.layout)) return null;
    return patchRange(box);
  }
  if (next.attrs?.layout?.kind === "framedFigure") {
    const figure = latexFramedFigureOpening(raw);
    if (
      !figure ||
      next.attrs.environment !== figure.environment ||
      next.attrs.layout.captioned !== !!figure.caption
    )
      return null;
    return patchRange(figure);
  }
  const row = minipageRowRanges(raw);
  if (next.attrs?.layout?.kind === "row") {
    if (!row || row.length !== next.content?.length) return null;
    let result = raw;
    for (let index = row.length - 1; index >= 0; index--) {
      const range = row[index]!;
      const value = patchPageLayoutStructure(
        raw.slice(range.from, range.to),
        next.content![index]!,
        setup,
        rootSource,
      );
      if (value === null) return null;
      result = result.slice(0, range.from) + value + result.slice(range.to);
    }
    return result;
  }
  const opening = pageLayoutBody(raw, setup);
  const replacement =
    opening?.layout.kind === "direction"
      ? latexPageLayoutOpening(String(next.attrs?.raw ?? ""), setup.language)
      : null;
  const renameDirection =
    replacement?.layout.kind === "direction" &&
    next.attrs?.environment === replacement.environment &&
    JSON.stringify(next.attrs.layout) === JSON.stringify(replacement.layout);
  const requestedLayout =
    next.attrs?.layout?.kind === "direction" && opening && "paragraphDirection" in opening.layout
      ? { ...next.attrs.layout, paragraphDirection: opening.layout.paragraphDirection }
      : next.attrs?.layout;
  if (
    !opening ||
    (!renameDirection &&
      (next.attrs?.environment !== opening.environment ||
        JSON.stringify(requestedLayout) !== JSON.stringify(opening.layout)))
  )
    return null;
  const { from, to } = opening;
  const changed = patchBody(raw.slice(from, to));
  if (changed === null) return null;
  return renameDirection
    ? String(next.attrs!.raw).slice(0, replacement.from) +
        changed +
        `\\end{${replacement.environment}}`
    : raw.slice(0, from) + changed + raw.slice(to);
}

/** Only the body changes; the opening and closing source are kept byte for byte. */
function patchEnvironmentContainer(
  raw: string,
  next: JSONContent,
  setup: LatexVisualSetup,
  rootSource: string | null,
  previous?: JSONContent,
): string | null {
  const range = latexEnvironmentContainer(
    raw,
    setup.environmentDefinitions,
    setup.exam,
    signaturePackages(setup),
  );
  // Whether a solution prints is read from the whole document, which a block in a list is
  // written without; it changes no bytes.
  const shape = (layout: unknown) =>
    JSON.stringify({ ...(layout as object), hidden: undefined, letter: undefined });
  if (
    !range ||
    next.attrs?.environment !== range.environment ||
    shape(next.attrs.layout) !== shape(environmentContainerLayout(raw, range, setup))
  )
    return null;
  const body = raw.slice(range.from, range.to);
  const changed = withFrontmatterBody(range.environment === "frontmatter", 0, () => {
    // Frontmatter fields may still show accepted spaces that TeX collapses. Use the
    // accepted content of this exact container so the next edit changes just one field.
    const live =
      range.environment === "frontmatter" &&
      previous?.attrs?.raw === raw &&
      previous.attrs.sourceId === next.attrs?.sourceId &&
      previous.content
        ? { type: "doc", content: previous.content }
        : undefined;
    return patchNestedBody(body, next, setup, rootSource, live);
  });
  return changed === null ? null : raw.slice(0, range.from) + changed + raw.slice(range.to);
}

interface StatementUnit {
  readonly key: string;
  readonly locked: boolean;
  readonly math: boolean;
}

/** The statement as a sequence: characters, atoms and container edges. Nested statements check their own. */
function statementUnits(nodes: readonly JSONContent[]): StatementUnit[] {
  return nodes.flatMap((node): StatementUnit[] => {
    const { sourceId: _sourceId, ...attrs } = node.attrs ?? {};
    const math = node.type === "latexInlineMath" || node.type === "latexDisplayMath";
    if (node.type === "text") {
      const marks = JSON.stringify(node.marks ?? []);
      return Array.from(node.text ?? "", (character) => ({
        key: marks + character,
        locked: false,
        math: false,
      }));
    }
    const key = JSON.stringify(
      math
        ? [
            node.type,
            String(node.attrs?.tex ?? ""),
            node.type === "latexDisplayMath"
              ? displayMathWrapper(node)
              : String(node.attrs?.wrapper ?? "paren"),
            node.attrs?.numbering ?? null,
            node.attrs?.lockedSource ?? null,
          ]
        : [node.type, attrs],
    );
    if (!node.content || node.type === "latexScientific" || math)
      return [
        {
          key: node.type === "latexScientific" ? JSON.stringify(node) : key,
          locked: node.attrs?.locked === true || typeof node.attrs?.lockedSource === "string",
          math,
        },
      ];
    return [
      { key: `<${key}`, locked: false, math: false },
      ...statementUnits(node.content),
      { key: `>${node.type}`, locked: false, math: false },
    ];
  });
}

/**
 * Unchanged ends around one edit. Equal copies can match either end, so writers without
 * an edit range try both preferences and accept only when the source bytes agree.
 */
function matchingEnds(
  before: number,
  after: number,
  same: (old: number, next: number) => boolean,
  prefer: "start" | "end" = "start",
) {
  const limit = Math.min(before, after);
  let prefix = 0;
  let suffix = 0;
  if (prefer === "end")
    while (suffix < limit && same(before - 1 - suffix, after - 1 - suffix)) suffix++;
  while (prefix < limit - suffix && same(prefix, prefix)) prefix++;
  if (prefer === "start")
    while (suffix < limit - prefix && same(before - 1 - suffix, after - 1 - suffix)) suffix++;
  return { prefix, suffix };
}

/**
 * Locked formulas may be removed but never changed. `before` is the statement as projected, so
 * the check does not rely on flags the edit carries: a locked formula outside the edited stretch
 * is identical by construction; inside it, each must survive unchanged or be deleted. Putting
 * other maths in its place (a paste, a wrapper or environment change) is a change, not a deletion.
 */
function keepsLockedMath(before: readonly JSONContent[], after: readonly JSONContent[]): boolean {
  const old = statementUnits(before);
  const next = statementUnits(after);
  const { prefix, suffix } = matchingEnds(
    old.length,
    next.length,
    (i, j) => old[i]!.key === next[j]!.key,
  );
  const removed = old.slice(prefix, old.length - suffix);
  const added = next.slice(prefix, next.length - suffix);
  const locked = removed.filter((unit) => unit.locked);
  if (!locked.length) return true;
  let at = 0;
  const kept = new Set<StatementUnit>();
  const lost = locked.filter((unit) => {
    while (at < added.length && added[at]!.key !== unit.key) at++;
    if (at >= added.length) return true;
    kept.add(added[at++]!);
    return false;
  });
  return !lost.length || !added.some((unit) => unit.math && !kept.has(unit));
}

/** The statement body as its own projection gives it, before formulas are locked. */
function withoutMathLocks(nodes: readonly JSONContent[]): JSONContent[] {
  return nodes.map((node) => {
    if (node.attrs?.locked === true) {
      const { locked: _locked, lockedSource, ...attrs } = node.attrs;
      // The lock's copy of a display's source goes too; a display locked on its own keeps it.
      return typeof lockedSource === "string" &&
        parseLatexVisualDisplayMath(lockedSource)?.lockedSource
        ? { ...node, attrs: { ...attrs, lockedSource } }
        : { ...node, attrs };
    }
    return node.content && node.type !== "latexScientific"
      ? { ...node, content: withoutMathLocks(node.content) }
      : node;
  });
}

/** Nested projection and narrow patching for slides, with this document's setup. */
function beamerHooks(
  depth: number,
  setup: LatexVisualSetup,
  rootSource: string | null,
): LatexBeamerHooks {
  return {
    project: (source) => projectLatexVisualDocument(source, depth + 1, setup).content.content ?? [],
    apply: (source, content, origins) =>
      withinLatexSlideBody(
        () =>
          applyLatexVisualDocumentChange(
            source,
            projectLatexVisualDocument(source, 0, setup),
            { type: "doc", content },
            { rootSource, allowRootUpdates: false, origins },
          )?.source ?? null,
      ),
    parseInline: (source) => parseInline(source, setup),
    patchInline: (source, previous, next) =>
      minimallyPatchedBlock({ source, node: paragraph(previous) }, paragraph(next)),
    signature: latexVisualNodeSignature,
  };
}

function paragraph(content: JSONContent[]): JSONContent {
  return { type: "paragraph", content };
}

/** Keys with their source spans inside a citation's key argument. */
function citationKeySpans(argument: string): { key: string; from: number; to: number }[] {
  const spans: { key: string; from: number; to: number }[] = [];
  let at = 0;
  for (const part of argument.split(",")) {
    const key = part.trim();
    const from = at + part.length - part.trimStart().length;
    if (key) spans.push({ key, from, to: from + key.length });
    at += part.length + 1;
  }
  return spans;
}

/**
 * The citation's key argument after the person adds, removes or reorders keys.
 * Existing keys and their separators keep their spelling; a new key copies the
 * last separator, and a new order moves only the keys. Null for any other change.
 */
function patchedCitationKeys(argument: string, keys: readonly string[]): string | null {
  const spans = citationKeySpans(argument);
  const old = spans.map((span) => span.key);
  if (old.join(",") === keys.join(",")) return argument;
  if (keys.length === old.length && [...keys].toSorted().join(",") === old.toSorted().join(","))
    return applyPatches(
      argument,
      spans.map((span, index) => replaceField(span, keys[index]!)),
    );
  const kept = spans.filter((span) => keys.includes(span.key));
  const added = keys.slice(kept.length);
  if (
    kept.map((span) => span.key).join(",") !== keys.slice(0, kept.length).join(",") ||
    added.some((key) => old.includes(key))
  )
    return null;
  let result = argument;
  // Remove each dropped key with one separator, from the end so offsets hold.
  for (const [index, span] of [...spans.entries()].toReversed()) {
    if (kept.includes(span)) continue;
    const following = spans[index + 1];
    const previous = spans[index - 1];
    const [from, to] = following
      ? [span.from, following.from]
      : previous
        ? [previous.to, span.to]
        : [span.from, span.to];
    result = result.slice(0, from) + result.slice(to);
  }
  if (!added.length) return result;
  const last = kept.at(-1);
  if (!last) return added.join(",");
  const lastIndex = spans.indexOf(last);
  const separator = lastIndex > 0 ? argument.slice(spans[lastIndex - 1]!.to, last.from) : ",";
  const end = citationKeySpans(result).at(-1)!.to;
  return result.slice(0, end) + added.map((key) => separator + key).join("") + result.slice(end);
}

/** Citation forms that take a star in natbib or biblatex, wherever Visual offers them. */
const STARRED_CITATIONS: ReadonlySet<string> = new Set([
  "cite",
  "citep",
  "citet",
  "citealp",
  "citealt",
  "citeauthor",
  "parencite",
  "autocite",
]);

/**
 * A citation after its form, notes or keys change. Only what changed is
 * written: the star, the gaps between arguments, the spelling of unchanged
 * notes and the separators between keys stay as they were. Notes are in the
 * citation's own order (postnote alone, or prenote then postnote).
 */
function latexCitationSource(
  raw: string,
  next: { name?: string; notes?: readonly string[]; keys?: readonly string[] },
): string | null {
  const citation = latexCitationParts(raw);
  if (!citation) return null;
  const patches: FieldPatch[] = [];
  if (next.name !== undefined && next.name !== citation.name) {
    // Only the command word changes; a star stays, so a form that takes none is refused.
    if (citation.commandEnd > citation.name.length + 1 && !STARRED_CITATIONS.has(next.name))
      return null;
    patches.push({ from: 1, to: 1 + citation.name.length, value: next.name });
  }
  if (next.notes) {
    const notes = next.notes;
    const ranges = citation.noteRanges;
    // Pair from the end: one note is a postnote, two are prenote and postnote.
    const paired = Math.min(notes.length, ranges.length);
    for (let index = 1; index <= paired; index++) {
      const range = ranges.at(-index)!;
      const value = notes.at(-index)!;
      if (value === range.source || metadataText(value) === metadataText(range.source)) continue;
      const text = metadataText(value);
      const written =
        text !== null && !/[[\]]/u.test(text) ? patchedPlainFieldSource(range.source, text) : value;
      if (written === null) return null;
      patches.push(replaceField(range, written));
    }
    if (ranges.length > notes.length) {
      // Removed notes are the leading ones; take each with the gap after it.
      const removed = ranges.slice(0, ranges.length - notes.length);
      const following = ranges[removed.length];
      patches.push({
        from: removed[0]!.from - 1,
        to: following ? following.from - 1 : citation.argumentFrom - 1,
        value: "",
      });
    } else if (notes.length > ranges.length) {
      const at = ranges[0] ? ranges[0].from - 1 : citation.argumentFrom - 1;
      patches.push({
        from: at,
        to: at,
        value: notes
          .slice(0, notes.length - ranges.length)
          .map((note) => `[${note}]`)
          .join(""),
      });
    }
  }
  if (next.keys) {
    const keys = patchedCitationKeys(citation.argument, next.keys);
    if (keys === null) return null;
    if (keys !== citation.argument)
      patches.push({
        from: citation.argumentFrom,
        to: citation.argumentFrom + citation.argument.length,
        value: keys,
      });
  }
  return applyPatches(raw.slice(0, citation.end), patches) + raw.slice(citation.end);
}

/** Commands whose argument names a label the person can choose in Visual. */
const LATEX_REFERENCE_COMMANDS: ReadonlySet<string> = new Set([
  "eqref",
  "ref",
  "subref",
  "pageref",
  "autoref",
  "cref",
  "Cref",
  "hyperref",
  "hyperlink",
]);

/**
 * A reference Visual can retarget: its argument is one literal key with a
 * known span. A list of targets or a comment in the argument stays protected.
 */
function latexReferenceRetargetable(raw: string): boolean {
  const name = /^\\([A-Za-z]+)/u.exec(raw)?.[1];
  if (!name || !LATEX_REFERENCE_COMMANDS.has(name)) return false;
  const range = referenceArgumentRange(raw, name);
  return range !== null && /^[^\s,%{}\\[\]]+$/u.test(raw.slice(range.from, range.to));
}

function referenceArgumentRange(raw: string, name: string): { from: number; to: number } | null {
  const at = 1 + name.length;
  if (name === "hyperref") {
    const option = optionalArgumentRange(raw, at);
    return option ? { from: option.from, to: option.to } : null;
  }
  const argument = requiredArgument(raw, at);
  return argument ? { from: argument.from, to: argument.to } : null;
}

export function latexInlineCommandSource(
  name: string,
  argument: string,
  linkText = "",
  raw = "",
): string {
  if (
    ["includegraphics", "proseMacro", LATEX_SOURCE_PIECE, LATEX_BEAMER_ATOM].includes(name) ||
    (name === "verb" && linkText === LATEX_LOCKED_LITERAL)
  )
    return raw;
  if (name === "hfill") return "\\hfill";
  const protection = /^(?:\\protect(?![A-Za-z])[\t\r\n ]*)+(?=\\[A-Za-z])/u.exec(raw);
  if (protection) {
    const unprotected = raw.slice(protection[0].length);
    if (/^\\([A-Za-z]+)/u.exec(unprotected)?.[1] === name)
      return protection[0] + latexInlineCommandSource(name, argument, linkText, unprotected);
  }
  if (name === "spacedBreak" && /^\\\\\[\s*\d+(?:\.\d+)?\s*pt\s*\]\s*$/u.test(raw)) return raw;
  if (name === "columnbreak")
    return /^\\columnbreak\b(?:[\t ]*\[4\])?\s*$/u.test(raw) ? raw : "\\columnbreak";
  // The field writes `raw` where it knows the context; here a delimiter never changes.
  if (name === "verb") return inlineLatexLiteralSource(argument, raw, false) ?? raw;
  const citation = latexCitationParts(raw);
  if (citation?.name === name) {
    if (citation.argument === argument) return raw.slice(0, citation.end);
    const keys = argument
      .split(",")
      .map((key) => key.trim())
      .filter(Boolean);
    // Keys the narrow writer cannot place keep the source, which the planner then refuses.
    return latexCitationSource(raw, { keys }) ?? raw.slice(0, citation.end);
  }
  if (
    LATEX_REFERENCE_COMMANDS.has(name) &&
    /^\\([A-Za-z]+)/u.exec(raw)?.[1] === name &&
    latexReferenceRetargetable(raw)
  ) {
    // A new target replaces only the key (and changed link text); the
    // command's spacing and unchanged text stay.
    const range = referenceArgumentRange(raw, name)!;
    const link = ["hyperref", "hyperlink"].includes(name)
      ? requiredArgument(raw, range.to + 1)
      : null;
    if (!["hyperref", "hyperlink"].includes(name) || link) {
      const patches = [
        ...(raw.slice(range.from, range.to) === argument ? [] : [replaceField(range, argument)]),
        ...(link && link.source !== linkText ? [replaceField(link, linkText)] : []),
      ];
      const end = link?.next ?? range.to + 1;
      return applyPatches(raw.slice(0, end), patches) + raw.slice(end);
    }
  }
  const note = latexNoteSource(raw, 0);
  if (note?.name === name && note.end === raw.length && name !== "footnote") {
    // Note marks, separate note texts and margin notes are kept whole.
    const current = note.text ? raw.slice(note.text.from, note.text.to) : (note.option ?? "");
    if (current === argument || !note.text) return raw;
    return raw.slice(0, note.text.from) + argument + raw.slice(note.text.to);
  }
  if (name === "footnote" && /^\\footnote(?![A-Za-z*])/u.test(raw)) {
    // The note's field writes its whole text; keep the spelling of unchanged text.
    // A numbered note keeps its number: the text follows `[2]`.
    const previous = note?.text
      ? { ...note.text, source: raw.slice(note.text.from, note.text.to) }
      : requiredArgument(raw, "\\footnote".length);
    const patched =
      previous && patchedFieldSource(previous.source, latexTableInlineContent(argument));
    if (previous && patched !== null)
      return raw.slice(0, previous.from) + patched + raw.slice(previous.to);
    if (note?.text) return raw.slice(0, note.text.from) + argument + raw.slice(note.text.to);
  }
  const first = name === "hyperref" ? `[${argument}]` : `{${argument}}`;
  return `\\${name}${first}${["href", "hyperref", "hyperlink", "hypertarget"].includes(name) ? `{${linkText}}` : ""}`;
}

/** A literal text edit inside an existing argument must keep its inline source spelling. */
function patchArgumentText(source: string, text: string): string | null {
  const content = parseInline(source);
  return (
    content &&
    minimallyPatchedBlock(
      { source, node: paragraph(content) },
      paragraph(text ? [{ type: "text", text }] : []),
    )
  );
}

/**
 * Writes a nested field's new inline content over its source, keeping the
 * authored spelling of unchanged text (`~`, `--`, `\\ae{}`). Null when the
 * source is not supported inline content or no unit-preserving patch exists.
 */
function patchedFieldSource(source: string, next: readonly JSONContent[] | null): string | null {
  if (!next) return null;
  const edged = edgeSpacePatch(source, next, patchedFieldSource);
  if (edged !== undefined) return edged;
  const content = parseInline(source);
  // A blank field has no spelling to keep. Source that renders nothing, such
  // as \textbf{}, is still source: the new text goes beside it.
  if (!content || !source.trim() || hasLatexComment(source)) return null;
  // Deleting everything the field shows clears it; it holds no comment.
  if (!next.length) return "";
  if (!content.length) {
    // Typing formatted text into an empty \textbf{} fills it; other text goes beside it.
    const empty = /^(\s*)\\([A-Za-z]+)\{\}(\s*)$/u.exec(source);
    const mark = empty ? LATEX_INLINE_MARKS[empty[2]!] : undefined;
    if (mark && next.every((node) => node.marks?.some((item) => latexMarkKey(item) === mark))) {
      const inner = serializeInline(
        next.map((node) => ({
          ...node,
          marks: node.marks!.filter((item) => latexMarkKey(item) !== mark),
        })),
      );
      return `${empty![1]}\\${empty![2]}{${inner}}${empty![3]}`;
    }
  }
  return minimallyPatchedBlock({ source, node: paragraph(content) }, paragraph([...next]));
}

/**
 * A field's new source: an exact patch of its old source, or the new value
 * written whole when the field was blank. Null refuses the edit: a field with
 * source is never rewritten whole. A value that is not inline content keeps
 * the caller's writer.
 */
function fieldPatch(
  source: string,
  next: readonly JSONContent[] | null,
  write: () => string,
): string | null {
  if (next === null) return write();
  return patchedFieldSource(source, next) ?? (source.trim() ? null : write());
}

/**
 * A field's new source for its new `value`. With the field's own edit, where in it the field
 * changed, that edit is written exactly where it was made, as a document edit is; null refuses.
 */
function editedField(
  source: string,
  value: string,
  change: LatexFieldChange | null,
  write: () => string,
): string | null {
  const next = latexTableInlineContent(value);
  if (!change || next === null) {
    // A field value can still show both spaces left by a removal even when there is no
    // transaction (e.g. a restored draft). Folding them would erase one of the two.
    const literal =
      next && value === value.trim() && value.includes("  ")
        ? inlineSourceUnits(value, { literalSpaces: true })?.map((unit) => unit.node)
        : null;
    return fieldPatch(source, literal ?? next, write);
  }
  return patchLatexInlineSource(
    source,
    withLatexEdit({ type: "paragraph", content: [...change.content] }, change.edit),
    latexInlineFieldEdges(source),
  );
}

/** A plain-text field edit, keeping the source spelling of the text it leaves unchanged. */
function patchedPlainFieldSource(source: string, text: string): string | null {
  return fieldPatch(source, text ? [{ type: "text", text }] : [], () => escapeText(text));
}

type InlineMark = NonNullable<JSONContent["marks"]>[number];

/**
 * Each run of nodes whose `type` mark has the same `key` is written as one group, inside the
 * mark's own source. With `unwrap: "outer"` the group writes only each node's first `type` mark,
 * so a nested mark of the same type, such as a color box inside another, stays inside it.
 */
function serializeMarkRuns(
  nodes: readonly JSONContent[],
  type: string,
  key: (mark: InlineMark | undefined) => unknown,
  wrap: (mark: InlineMark, inner: string) => string,
  unwrap: "outer" | "all" = "all",
): string {
  const markOf = (node: JSONContent) => node.marks?.find((mark) => mark.type === type);
  let result = "";
  for (let at = 0; at < nodes.length;) {
    const mark = markOf(nodes[at]!);
    const runKey = key(mark);
    let end = at + 1;
    while (end < nodes.length && key(markOf(nodes[end]!)) === runKey) end++;
    const run = nodes.slice(at, end);
    if (!mark) result += serializeInline(run);
    else {
      const unmarked = run.map((node) => {
        const outer = node.marks!.findIndex((item) => item.type === type);
        return {
          ...node,
          marks: node.marks!.filter((item, position) =>
            unwrap === "outer" ? position !== outer : item.type !== type,
          ),
        };
      });
      result += wrap(mark, serializeInline(unmarked));
    }
    at = end;
  }
  return result;
}

function serializeInline(nodes: readonly JSONContent[] | undefined): string {
  const marked = (type: string) =>
    nodes?.some((node) => node.marks?.some((mark) => mark.type === type)) ?? false;
  // A bilingual phrase must remain one bidi isolate even when it contains bold text or math.
  const direction = nodes
    ?.flatMap((node) => node.marks ?? [])
    .find((mark) => latexDirectionMark(mark.type));
  if (nodes && direction)
    return serializeMarkRuns(
      nodes,
      direction.type,
      (mark) => !mark,
      (mark, inner) => latexTextMarkSource(mark.type, inner),
    );
  // One color box must stay one TeX box when its text contains multiple marks.
  const colorType = [LATEX_BEAMER_MARK, "latexColor", "latexBackground"].find(marked);
  if (colorType && nodes)
    return serializeMarkRuns(
      nodes,
      colorType,
      (mark) => JSON.stringify(mark),
      (mark, inner) => latexInlineWrapperSource(mark, inner) ?? "",
      "outer",
    );
  // One group covers a whole run of equal size (or font), with its math and other marks inside.
  const groupType = ["latexFontSize", "latexFontFamily"].find(marked);
  if (groupType && nodes)
    return serializeMarkRuns(
      nodes,
      groupType,
      (mark) => JSON.stringify(mark),
      latexFontGroupSource,
    );
  const merged: JSONContent[] = [];
  for (const node of nodes ?? []) {
    const previous = merged.at(-1);
    if (
      node.type === "text" &&
      previous?.type === "text" &&
      JSON.stringify(node.marks ?? []) === JSON.stringify(previous.marks ?? [])
    )
      merged[merged.length - 1] = { ...previous, text: (previous.text ?? "") + (node.text ?? "") };
    else merged.push(node);
  }
  const values = merged.map((node) => {
    let value: string;
    if (node.type === "latexInlineMath") {
      value = latexVisualMathSource(
        {
          tex: String(node.attrs?.tex ?? ""),
          wrapper: node.attrs?.wrapper === "dollar" ? "dollar" : "paren",
        },
        false,
      );
    } else if (node.type === "latexInlineCommand") {
      const name = String(node.attrs?.name ?? "");
      if (!isSupportedLatexInlineCommand(name)) return "";
      value = latexInlineCommandSource(
        name,
        String(node.attrs?.argument ?? ""),
        String(node.attrs?.linkText ?? ""),
        String(node.attrs?.raw ?? ""),
      );
    } else if (node.type === "hardBreak") {
      value = "\\\\\n";
    } else if (node.type === "text") {
      value = escapeText(
        node.text ?? "",
        node.marks?.some((mark) => mark.type === "code"),
      );
    } else return "";
    for (const mark of (node.marks ?? []).toReversed())
      value = ["latexColor", "latexBackground"].includes(mark.type)
        ? (latexColorMarkSource(mark.attrs, value) ?? "")
        : latexTextMarkSource(mark.type, value);
    return value;
  });
  return values.reduce(
    (result, value, index) =>
      result +
      (sourcePieceNeedsSeam(merged[index - 1], values[index - 1], value) ? "{}" : "") +
      value,
    "",
  );
}

/**
 * Whether text written after an atom would join it: letters extend a final control word,
 * and `*` or `[` fill an empty trailing optional argument. `{}` keeps them apart.
 */
function sourcePieceNeedsSeam(
  node: JSONContent | undefined,
  value: string | undefined,
  next: string,
): boolean {
  if (!node || value === undefined || node.type !== "latexInlineCommand") return false;
  if (/\\[A-Za-z]+$/u.test(value) && /^[\p{L}\p{M}]/u.test(next)) return true;
  const raw = String(node.attrs?.raw ?? "");
  if (node.attrs?.name !== LATEX_SOURCE_PIECE || value !== raw) return false;
  const call = /^\\[A-Za-z]+/u.exec(raw);
  const read = call && readLatexSignature(raw, call[0].length, String(node.attrs?.linkText ?? ""));
  return !!read && latexFillsOpenSlot(next, read.open);
}

/**
 * The edited code body in its file's bytes. The field reports LF line breaks; only the
 * changed stretch is replaced, and a new break takes the nearest existing line ending.
 */
function splicedLiteralBody(
  original: string,
  next: string,
  fallbackEol: string,
  edit: LatexCodeEdit | null,
) {
  const before = original.replace(/\r\n/gu, "\n");
  const after = next.replace(/\r\n/gu, "\n");
  if (before === after) return original;
  // The field's own ranges: only the stretches between the runs it kept changed.
  if (
    edit?.base.replace(/\r\n/gu, "\n") === before &&
    latexKeptRunsHold(edit.same, before, after)
  ) {
    let result = original;
    let changed = before;
    const runs = [[0, 0, 0], ...edit.same, [before.length, after.length, 0]] as const;
    for (let index = runs.length - 1; index > 0; index--) {
      const [old, next] = runs[index]!;
      const [oldStart, nextStart, length] = runs[index - 1]!;
      if (old === oldStart + length && next === nextStart + length) continue;
      const spliced = splicedAt(
        result,
        changed,
        changed.slice(0, oldStart + length) +
          after.slice(nextStart + length, next) +
          changed.slice(old),
        fallbackEol,
        oldStart + length,
        changed.length - old,
      );
      if (spliced === null) return null;
      result = spliced;
      changed = result.replace(/\r\n/gu, "\n");
    }
    return result;
  }
  // Equal lines can have different endings.
  const placed = (prefer: "start" | "end") => {
    const { prefix, suffix } = matchingEnds(
      before.length,
      after.length,
      (i, j) => before[i] === after[j],
      prefer,
    );
    return splicedAt(original, before, after, fallbackEol, prefix, suffix);
  };
  const first = placed("start");
  return first === placed("end") ? first : null;
}

function splicedAt(
  original: string,
  before: string,
  after: string,
  fallbackEol: string,
  prefix: number,
  suffix: number,
) {
  const rawIndex = (index: number) => {
    let at = 0;
    for (let character = 0; character < index; character++)
      at += original.startsWith("\r\n", at) ? 2 : 1;
    return at;
  };
  const from = rawIndex(prefix),
    to = rawIndex(before.length - suffix);
  // New lines at a line start copy the break before them; others the next break.
  const previous = [...original.slice(0, from).matchAll(/\r?\n/gu)].at(-1)?.[0];
  const eol =
    (original[from - 1] === "\n" ? previous : undefined) ??
    /\r?\n/u.exec(original.slice(to))?.[0] ??
    previous ??
    fallbackEol;
  const middle = middleWithBreaks(
    original.slice(from, to),
    after.slice(prefix, after.length - suffix),
    eol,
  );
  return middle === null ? null : original.slice(0, from) + middle + original.slice(to);
}

/** Longest common subsequence of source lines or inline units, with explicit tie breaking.
 * Callers bound the matrix size and check for ambiguous edits in both directions. */
function matchingPairs(
  before: readonly string[],
  after: readonly string[],
  fromEnd: boolean,
  skipNew = false,
) {
  const a = fromEnd ? [...before].reverse() : before;
  const b = fromEnd ? [...after].reverse() : after;
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lengths[i]![j] =
        a[i] === b[j]
          ? lengths[i + 1]![j + 1]! + 1
          : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) {
      pairs.push([i++, j++]);
      continue;
    }
    const dropOld = lengths[i + 1]![j]!;
    const dropNew = lengths[i]![j + 1]!;
    if (dropOld > dropNew || (dropOld === dropNew && !skipNew)) i++;
    else j++;
  }
  return fromEnd
    ? pairs.map(([i, j]) => [a.length - 1 - i, b.length - 1 - j] as const).reverse()
    : pairs;
}

/** The old line supplying each new line's ending, or -1 for a new line. */
function keptLines(
  old: readonly string[],
  lines: readonly string[],
  fromEnd: boolean,
  skipNew: boolean,
) {
  const pairs = matchingPairs(old, lines, fromEnd, skipNew);
  const kept = Array.from<number>({ length: lines.length }).fill(-1);
  for (const [i, j] of pairs) kept[j] = i;
  const anchors = [[-1, -1] as const, ...pairs, [old.length, lines.length] as const];
  // Between matches, as many new lines as old ones are those lines edited in place.
  for (let index = 1; index < anchors.length; index++) {
    const [i0, j0] = anchors[index - 1]!;
    const [i1, j1] = anchors[index]!;
    if (i1 - i0 === j1 - j0) for (let j = j0 + 1; j < j1; j++) kept[j] = i0 + (j - j0);
  }
  return kept;
}

/**
 * The new middle of a code body (LF) in the old one's place: a line kept (unchanged or edited
 * in place) keeps its own ending, a new line takes `eol`. Null when matching the lines from
 * the start and from the end, or with ties broken either way, disagree.
 */
function middleWithBreaks(old: string, next: string, eol: string): string | null {
  const parts = old.split(/(\r?\n)/u);
  const breaks = parts.filter((_, index) => index % 2 === 1);
  if (breaks.every((value) => value === eol)) return next.replace(/\n/gu, eol);
  const oldLines = parts.filter((_, index) => index % 2 === 0);
  const lines = next.split("\n");
  if (oldLines.length * lines.length > 4_000_000) return null;
  // Every way of matching the lines must agree: two old lines either could keep is refused.
  const [start, ...others] = [false, true].flatMap((fromEnd) =>
    [false, true].map((skipNew) => {
      const kept = keptLines(oldLines, lines, fromEnd, skipNew);
      return lines
        .map((line, index) => {
          if (index === 0) return line;
          const above = kept[index - 1]!;
          return (above >= 0 ? (breaks[above] ?? eol) : eol) + line;
        })
        .join("");
    }),
  );
  return others.every((other) => other === start) ? start! : null;
}

const algorithmAtom = (node: JSONContent | undefined) =>
  node?.type === "latexInlineCommand" &&
  node.attrs?.name === "proseMacro" &&
  node.attrs.argument === ALGORITHM_ATOM;

type ParsedAlgorithm = NonNullable<ReturnType<typeof parseLatexAlgorithm>>;

/**
 * Patches that turn the parsed rows into `content`. Rows Steps marked keep their source
 * exactly; others match by what they show, refusing any match that could pair different
 * source rows. Rows change only inside their own text or whole lines; comments stay put.
 */
function algorithmRowsPatches(
  raw: string,
  algorithm: ParsedAlgorithm,
  original: readonly JSONContent[],
  content: readonly JSONContent[],
  eol: string,
): FieldPatch[] | null {
  const identities = content.map((node) =>
    typeof node.attrs?.source === "string" ? node.attrs.source : null,
  );
  const rows = new Map(
    algorithm.rows.map((row, index) => [algorithmRowIdentity(raw, row), index] as const),
  );
  // Identities from an earlier version of the source name nothing here; match by content.
  if (identities.some((identity) => identity !== null && rows.has(identity))) {
    const used = new Set<number>();
    const mapping: (number | null)[] = [];
    for (const identity of identities) {
      if (identity === null) {
        mapping.push(null);
        continue;
      }
      const index = rows.get(identity);
      if (index === undefined || used.has(index)) return null;
      used.add(index);
      mapping.push(index);
    }
    return algorithmMappedPatches(raw, algorithm, original, content, mapping, eol, true);
  }
  if (algorithm.dialect === "algorithm2e" && content.length !== original.length) return null;
  const same = (a: number, b: number) =>
    roundTripSignature(content[b]!) === roundTripSignature(original[a]!);
  const align = (prefer: "start" | "end") => {
    const { prefix, suffix } = matchingEnds(original.length, content.length, same, prefer);
    const mapping: (number | null)[] = content.map((_, index) =>
      index < prefix
        ? index
        : index >= content.length - suffix
          ? index - content.length + original.length
          : null,
    );
    // Inside the changed span, rows pair in order while they keep their command.
    const span = {
      original: original.length - suffix - prefix,
      content: content.length - suffix - prefix,
    };
    for (let offset = 0; offset < Math.min(span.original, span.content); offset++) {
      if (content[prefix + offset]!.attrs?.command !== original[prefix + offset]!.attrs?.command)
        break;
      mapping[prefix + offset] = prefix + offset;
    }
    const paired = mapping.filter((index) => index !== null).length;
    // Removing some rows while adding others is not an edit typing makes; refuse it.
    if (paired < original.length && paired < content.length) return null;
    return algorithmMappedPatches(raw, algorithm, original, content, mapping, eol, false);
  };
  const start = align("start");
  if (!start) return null;
  const end = align("end");
  // Equal-looking rows that could each be the changed one must produce one result.
  if (!end || applyPatches(raw, [...start]) !== applyPatches(raw, [...end])) return null;
  return start;
}

function algorithmMappedPatches(
  raw: string,
  algorithm: ParsedAlgorithm,
  original: readonly JSONContent[],
  content: readonly JSONContent[],
  mapping: readonly (number | null)[],
  eol: string,
  structural: boolean,
): FieldPatch[] | null {
  const rows = algorithm.rows;
  const dialect = algorithm.dialect;
  const patches: FieldPatch[] = [];
  const lineFrom = (at: number) => raw.lastIndexOf("\n", at - 1) + 1;
  const lineTo = (at: number) => {
    const newline = raw.indexOf("\n", at);
    return newline < 0 ? raw.length : newline - (raw[newline - 1] === "\r" ? 1 : 0);
  };
  /** A row alone on its line, apart from indentation and a trailing comment. */
  const ownLine = (row: (typeof rows)[number]) => {
    const from = lineFrom(row.from);
    const after = raw.slice(row.to, lineTo(row.to));
    return from >= algorithm.from &&
      !raw.slice(from, row.from).trim() &&
      /^\s*(?:%.*)?$/u.test(after)
      ? { from, to: lineTo(row.to) }
      : null;
  };
  const indentOf = (row: (typeof rows)[number]) => {
    const from = lineFrom(row.from);
    const indent = raw.slice(Math.max(from, algorithm.from), row.from);
    return /^[\t ]*$/u.test(indent) ? indent : "";
  };
  const kept = mapping.filter((index): index is number => index !== null);
  if (kept.some((index, position) => position > 0 && index < kept[position - 1]!)) {
    // Moves: whole lines trade places; comments and blank lines between them stay.
    if (kept.length !== rows.length || mapping.includes(null)) return null;
    for (const [position, index] of kept.entries()) {
      if (roundTripSignature(content[position]!) !== roundTripSignature(original[index]!))
        return null;
      if (index === position) continue;
      const target = ownLine(rows[position]!),
        moved = ownLine(rows[index]!);
      if (!target || !moved) return null;
      patches.push({ ...target, value: raw.slice(moved.from, moved.to) });
    }
    return patches;
  }
  for (const [position, index] of mapping.entries()) {
    if (index === null) continue;
    const node = content[position]!;
    if (roundTripSignature(node) === roundTripSignature(original[index]!)) continue;
    const narrow = algorithmRowPatches(raw, rows[index]!, node, dialect);
    if (narrow) {
      patches.push(...narrow);
      continue;
    }
    // Only a Steps operation changes a row's command, such as unwrapping a condition.
    if (!structural || node.attrs?.command === rows[index]!.command) return null;
    const rewrapped = algorithmRowCommandPatches(
      raw,
      rows[index]!,
      original[index]!,
      node,
      dialect,
    );
    if (!rewrapped) return null;
    patches.push(...rewrapped);
  }
  const used = new Set(kept);
  for (const [index, row] of rows.entries()) {
    if (used.has(index)) continue;
    const line = ownLine(row);
    if (line) {
      const after = raw.slice(row.to, line.to);
      if (after.trim()) {
        // Keep the comment that followed the row where it was.
        patches.push({ from: row.from, to: row.to + /^\s*/u.exec(after)![0].length, value: "" });
        continue;
      }
      const newline = raw.indexOf("\n", line.to);
      if (newline >= 0 && newline < algorithm.to) {
        patches.push({ from: line.from, to: newline + 1, value: "" });
        continue;
      }
    }
    const spaces = /[\t ]*$/u.exec(raw.slice(lineFrom(row.from), row.from))![0].length;
    patches.push({ from: row.from - spaces, to: row.to, value: "" });
  }
  for (let position = 0; position < mapping.length; position++) {
    if (mapping[position] !== null) continue;
    let last = position;
    while (last + 1 < mapping.length && mapping[last + 1] === null) last++;
    const lines = content
      .slice(position, last + 1)
      .map((node) => serializeAlgorithmLine(node, dialect));
    if (lines.some((line) => line === null)) return null;
    const before = mapping.slice(0, position).findLast((index): index is number => index !== null);
    const after = mapping.slice(last + 1).find((index): index is number => index !== null);
    const anchor = rows[after ?? before ?? 0];
    const indent = anchor ? indentOf(anchor) : "";
    if (before !== undefined) {
      const row = rows[before]!;
      const at = ownLine(row)?.to ?? row.to;
      patches.push(insertField(at, lines.map((line) => eol + indent + line).join("")));
    } else if (after !== undefined) {
      const row = rows[after]!;
      const line = ownLine(row);
      patches.push(
        line
          ? insertField(line.from, lines.map((text) => indent + text + eol).join(""))
          : insertField(row.from, lines.map((text) => text + eol + indent).join("")),
      );
    } else
      patches.push(insertField(algorithm.from, lines.map((line) => eol + indent + line).join("")));
    position = last;
  }
  return patches;
}

/**
 * A row whose command alone changed (a Steps unwrap): only its wrapper is rewritten, so the
 * text keeps its bytes, comments and spacing. Null when anything else changed or the old
 * wrapper is not the one Visual reads for its command.
 */
function algorithmRowCommandPatches(
  raw: string,
  row: ParsedAlgorithm["rows"][number],
  original: JSONContent,
  next: JSONContent,
  dialect: AlgorithmDialect,
): FieldPatch[] | null {
  const content = (node: JSONContent) =>
    roundTripSignature({ type: "paragraph", content: node.content ?? [] });
  if (content(next) !== content(original)) return null;
  const mark = "\u0000";
  const wrapper = (command: string) => {
    const line = algorithmLineSource(command, mark, null, dialect);
    const at = line?.indexOf(mark) ?? -1;
    return line && at >= 0 ? { head: line.slice(0, at), tail: line.slice(at + 1) } : null;
  };
  const end = row.commentFrom ?? row.to;
  const first = row.segments[0],
    last = row.segments.at(-1);
  if (!first || !last) {
    // No text: the wrapper is all there is, written as Visual writes it with no text.
    const own = raw.slice(row.from, end).trimEnd();
    const value = algorithmLineSource(String(next.attrs?.command ?? ""), "", null, dialect);
    return own === algorithmLineSource(row.command, "", null, dialect) && value !== null
      ? [{ from: row.from, to: row.from + own.length, value }]
      : null;
  }
  // A command without text, such as `\Else`, has no wrapper around text.
  const before = wrapper(row.command);
  const after = wrapper(String(next.attrs?.command ?? ""));
  if (!before || !after) return null;
  const tight = (text: string) => text.replace(/\s+/gu, "");
  const head = raw.slice(row.from, first.from);
  const tail = raw.slice(last.to, end).trimEnd();
  if (tight(head) !== tight(before.head) || tight(tail) !== tight(before.tail)) return null;
  return [
    { from: row.from, to: first.from, value: after.head },
    { from: last.to, to: last.to + tail.length, value: after.tail },
  ];
}

function algorithmLineParts(node: JSONContent) {
  if (node.type !== "latexAlgorithmLine") return null;
  const content = node.content ?? [];
  const comment = content.at(-1)?.type === "latexAlgorithmComment" ? content.at(-1)! : null;
  const body = comment ? content.slice(0, -1) : content;
  return body.some((child) => child.type === "latexAlgorithmComment") ? null : { body, comment };
}

/** Patches inside one row's text and comment ranges, or null when its structure changed. */
function algorithmRowPatches(
  raw: string,
  row: NonNullable<ReturnType<typeof parseLatexAlgorithm>>["rows"][number],
  next: JSONContent,
  dialect: AlgorithmDialect,
) {
  const parts = algorithmLineParts(next);
  if (!parts || next.attrs?.command !== row.command) return null;
  const { body, comment } = parts;
  const patches: FieldPatch[] = [];
  const patch = (segments: readonly AlgorithmSegment[], nodes: readonly JSONContent[]) => {
    let index = 0;
    for (const slot of algorithmTextSlots(segments)) {
      const original = raw.slice(slot.from, slot.to);
      const parsed = slot.display === undefined ? parseInline(original) : null;
      if (!parsed) {
        if (!algorithmAtom(nodes[index]) || nodes[index]!.attrs!.raw !== original) return false;
        index++;
        continue;
      }
      const group: JSONContent[] = [];
      while (index < nodes.length && !algorithmAtom(nodes[index])) group.push(nodes[index++]!);
      if (
        roundTripSignature({ type: "paragraph", content: group }) ===
        roundTripSignature({ type: "paragraph", content: parsed })
      )
        continue;
      const value = original
        ? minimallyPatchedBlock({ source: original, node: paragraph(parsed) }, paragraph(group))
        : serializeInline(group);
      if (value === null) return false;
      patches.push(replaceField(slot, value));
    }
    return index === nodes.length;
  };
  if (!patch(row.segments, body)) return null;
  if (comment && row.commentRange) {
    if (!patch([row.commentRange], comment.content ?? [])) return null;
  } else if (comment) {
    // A new comment goes after the row's own text; nothing else in the row moves.
    if (dialect === "algorithm2e") return null;
    const name = dialect === "algorithmic" ? "COMMENT" : "Comment";
    patches.push(insertField(row.to, ` \\${name}{${serializeInline(comment.content ?? [])}}`));
  } else if (row.commentRange) {
    if (row.commentFrom === null) return null;
    patches.push({ from: row.commentFrom, to: row.to, value: "" });
  }
  return patches;
}

function serializeAlgorithmLine(
  node: JSONContent,
  dialect: AlgorithmDialect = "algpseudocode",
): string | null {
  const parts = algorithmLineParts(node);
  if (!parts) return null;
  return algorithmLineSource(
    String(node.attrs?.command),
    serializeInline(parts.body),
    parts.comment ? serializeInline(parts.comment.content) : null,
    dialect,
  );
}

function canonicalTableWrapper(alignments: readonly TableAlignment[], kind: string, style: string) {
  const columns = alignments.map((alignment) => {
    if (kind !== "stretch") return alignment === "center" ? "c" : alignment === "right" ? "r" : "l";
    if (alignment === "center") return ">{\\centering\\arraybackslash}X";
    if (alignment === "right") return ">{\\raggedleft\\arraybackslash}X";
    return ">{\\raggedright\\arraybackslash}X";
  });
  const spec = style === "grid" ? `|${columns.join("|")}|` : columns.join(" ");
  const environment = kind === "stretch" ? "tabularx" : kind === "long" ? "longtable" : "tabular";
  const width = kind === "stretch" ? "{\\textwidth}" : "";
  return {
    opening: `\\begin{${environment}}${width}{${spec}}`,
    ending: `\\end{${environment}}`,
  };
}

function canonicalTableBody(
  rows: readonly (readonly string[])[],
  style: string,
  hasHeader: boolean,
  eol: string,
  sourceCells?: readonly (readonly string[])[],
): string {
  const serializedRows = rows.map((row, rowIndex) => {
    const cells = row.map((cell, columnIndex) => {
      if (sourceCells) return sourceCells[rowIndex]![columnIndex]!;
      const value = serializeTableCellValue(cell);
      return hasHeader && rowIndex === 0 ? `\\textbf{${value}}` : value;
    });
    return `${cells.join(" & ")} \\\\`;
  });
  if (style === "booktabs") {
    const lines = ["\\toprule"];
    serializedRows.forEach((row, index) => {
      lines.push(row);
      if (hasHeader && index === 0) lines.push("\\midrule");
    });
    lines.push("\\bottomrule");
    return `${eol}${lines.join(eol)}${eol}`;
  }
  if (style === "grid") {
    const lines = ["\\hline"];
    for (const row of serializedRows) lines.push(row, "\\hline");
    return `${eol}${lines.join(eol)}${eol}`;
  }
  return `${eol}${serializedRows.join(eol)}${eol}`;
}

export function latexVisualTableCellsClipboard(
  node: JSONContent,
  firstRow: number,
  lastRow: number,
  firstColumn: number,
  lastColumn: number,
): string | null {
  const rows = tableRows(node.attrs?.rows);
  if (
    !rows ||
    firstRow < 0 ||
    firstColumn < 0 ||
    lastRow >= rows.length ||
    lastColumn >= rows[0]!.length ||
    lastRow < firstRow ||
    lastColumn < firstColumn
  )
    return null;
  if (node.attrs?.sourceMeta?.tableLayout) {
    const bounds = latexTableSelectionBounds(
      node.attrs.sourceMeta.tableLayout,
      firstRow,
      lastRow,
      firstColumn,
      lastColumn,
    );
    firstRow = bounds.firstRow;
    lastRow = bounds.lastRow;
    firstColumn = bounds.firstColumn;
    lastColumn = bounds.lastColumn;
  }
  const preserved = preservedTableCells(node, rows);
  // An upward span's command goes back to its physical row, with an empty cell
  // where it is displayed: TeX draws it upward from there.
  for (const layout of (
    node.attrs?.sourceMeta?.tableLayout ?? []
  ).flat() as (LatexTableCellLayout | null)[]) {
    if (typeof layout?.sourceRow !== "number" || layout.sourceRow === layout.row) continue;
    const owner = preserved[layout.row];
    const physical = preserved[layout.sourceRow];
    if (!owner || !physical || physical[layout.column] !== "") continue;
    physical[layout.column] = owner[layout.column]!;
    owner[layout.column] = "";
  }
  const cells = preserved.slice(firstRow, lastRow + 1).map((row, index) =>
    row.slice(firstColumn, lastColumn + 1).filter((_cell, column) => {
      const layout = node.attrs?.sourceMeta?.tableLayout?.[firstRow + index]?.[
        firstColumn + column
      ] as LatexTableCellLayout | undefined;
      if (!layout) return true;
      if (
        layout.row < firstRow ||
        layout.column < firstColumn ||
        layout.row + layout.rowSpan - 1 > lastRow ||
        layout.column + layout.colSpan - 1 > lastColumn
      )
        return false;
      return layout.row !== firstRow + index || layout.column === firstColumn + column;
    }),
  );
  const alignments = Array.from({ length: lastColumn - firstColumn + 1 }, (_, index) => {
    const alignment = node.attrs?.columnAlignments?.[firstColumn + index];
    return alignment === "center" ? "c" : alignment === "right" ? "r" : "l";
  }).join(" ");
  return `\\begin{tabular}{${alignments}}\n${cells.map((row) => `${row.join(" & ")} \\\\`).join("\n")}\n\\end{tabular}`;
}

/** Edit metadata against its original ranges without rebuilding the table grid. */
function tableMetadataPatches(node: JSONContent, source: string) {
  const meta = node.attrs?.sourceMeta;
  const caption = node.attrs?.caption;
  // A label Visual does not map, such as one with a space, is kept as written and never typed.
  const written = node.attrs?.label ?? "";
  const label =
    meta?.labelRange === null &&
    written === exactMetadataSource(commandArgument(source, "label") ?? "")
      ? written
      : safeLatexLabel(written);
  if (!meta || typeof caption !== "string" || label === null) return null;
  const removeCaption = node.attrs?.captionRemoved === true;
  const patches: { from: number; to: number; value: string; outsideExpansion?: boolean }[] = [];
  const commandRange = (name: string, range: { from: number; to: number }) => {
    for (const command of latexSourceCommands(source)) {
      if (command.name !== name) continue;
      const short = latexSourceArgument(source, command.to, "[", "]");
      const argument = latexSourceArgument(source, short?.end ?? command.to);
      if (argument?.from === range.from && argument.to === range.to)
        return { from: command.from, to: argument.end };
    }
    return null;
  };
  let removedCaption: { from: number; to: number } | null = null;
  let removedLabel: { from: number; to: number } | null = null;
  for (const [name, range, value] of [
    ["caption", meta.captionRange, caption],
    ["label", meta.labelRange, label],
  ] as const) {
    if (range === null) continue;
    if (
      !range ||
      !Number.isInteger(range.from) ||
      !Number.isInteger(range.to) ||
      range.from < 0 ||
      range.to < range.from ||
      range.to > source.length ||
      typeof range.original !== "string"
    )
      return null;
    if (removeCaption || (name === "label" && value === "" && range.original !== "")) {
      const command = commandRange(name, range);
      if (!command) return null;
      patches.push({ ...command, value: "", outsideExpansion: true });
      if (name === "caption") removedCaption = command;
      else removedLabel = command;
    } else if (value !== range.original) {
      if (name === "label") patches.push(replaceField(range, value));
      else if (!writeField(patches, source, range, value)) return null;
    }
  }
  if (removedCaption && meta.longtable) {
    // A longtable caption owns a row terminator; removing only its text leaves
    // an empty row in the first-page header.
    let after = removedCaption.to;
    if (
      removedLabel &&
      removedLabel.from >= after &&
      /^(?:\s|%[^\r\n]*(?:\r?\n|$))*$/u.test(source.slice(after, removedLabel.from))
    )
      after = removedLabel.to;
    const trivia = /^(?:\s|%[^\r\n]*(?:\r?\n|$))*/u.exec(source.slice(after))![0];
    const from = after + trivia.length;
    const separator = latexTableRowTerminator(source, from);
    if (separator !== null)
      patches.push({ from, to: separator, value: "", outsideExpansion: true });
  }
  if (removeCaption) return patches;
  // An unreadable caption or label is not missing: it stays as written, and a
  // changed value is refused rather than added as a second command.
  const missing = (name: "caption" | "label", range: unknown, value: string) => {
    if (range !== null || value === "") return false;
    if (!hasLiveCommand(source, name)) return true;
    return value === exactMetadataSource(commandArgument(source, name) ?? "") ? false : null;
  };
  const addCaption = missing("caption", meta.captionRange, caption);
  const addLabel = missing("label", meta.labelRange, label);
  if (addCaption === null || addLabel === null) return null;
  if (!addCaption && !addLabel) return patches;
  if (!meta.hasFloat && !meta.longtable) return null;
  const eol = sourceLineEnding(source);
  if (addCaption) {
    const at = meta.longtable ? meta.bodyFrom : meta.outerInsertAt;
    if (typeof at !== "number") return null;
    if (!Number.isInteger(at) || at < 0 || at > source.length) return null;
    const reference = addLabel ? `\\label{${label}}` : "";
    patches.push({
      from: at,
      to: at,
      value: `${eol}\\caption{${escapeText(caption)}}${reference}${meta.longtable ? "\\\\" : ""}${eol}`,
      outsideExpansion: true,
    });
  } else if (addLabel) {
    if (!meta.captionRange) return null;
    const at = meta.captionRange.to + 1;
    if (!Number.isInteger(at) || at < 0 || at > source.length) return null;
    patches.push({ from: at, to: at, value: `\\label{${label}}`, outsideExpansion: true });
  }
  return patches;
}

function preservedTableCells(node: JSONContent, rows: string[][]): string[][] {
  const originals = node.attrs?.sourceMeta?.originalCells;
  return rows.map((row, rowIndex) =>
    row.map((text, columnIndex) => {
      const rowId = /^table-row-(\d+)$/u.exec(String(node.attrs?.rowIds?.[rowIndex]));
      const columnId = /^table-column-(\d+)$/u.exec(String(node.attrs?.columnIds?.[columnIndex]));
      const cell = rowId && columnId ? originals?.[Number(rowId[1])]?.[Number(columnId[1])] : null;
      if (
        !cell ||
        typeof cell.raw !== "string" ||
        typeof cell.from !== "number" ||
        typeof cell.to !== "number"
      ) {
        const value = serializeTableCellValue(text);
        return node.attrs?.hasHeader && rowIndex === 0 ? `\\textbf{${value}}` : value;
      }
      let value =
        text === cell.display
          ? cell.raw
          : cell.raw.slice(0, cell.from) +
            // A structural rewrite of the table writes cells it cannot patch.
            (tableCellPatchValue(cell.raw, cell, text) ?? serializeTableCellValue(text)) +
            cell.raw.slice(cell.to);
      if (
        rowIndex === 0 &&
        (node.attrs?.hasHeader !== node.attrs?.sourceMeta?.originalHasHeader ||
          (node.attrs?.hasHeader && rowId?.[1] !== "0"))
      ) {
        if (node.attrs?.hasHeader) value = `\\textbf{${value}}`;
        else if (/^\\textbf\{[\s\S]*\}$/u.test(value)) value = value.slice(8, -1);
      }
      return value;
    }),
  );
}

function tableRows(value: unknown): string[][] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rows = value.map((row) => (Array.isArray(row) ? row : null));
  const width = rows[0]?.length ?? 0;
  if (
    width === 0 ||
    rows.some(
      (row) => row === null || row.length !== width || row.some((cell) => typeof cell !== "string"),
    )
  )
    return null;
  return rows as string[][];
}

function safeGraphicsWidth(value: unknown): string | null {
  const argument = safeLatexArgument(value);
  return argument !== null &&
    argument.indexOf(",") < 0 &&
    argument.indexOf("[") < 0 &&
    argument.indexOf("]") < 0
    ? argument
    : null;
}

function figureOptionsWithWidth(options: string, width: string): string {
  const retained = options
    .split(",")
    .map((option) => option.trim())
    .filter((option) => option && !option.startsWith("width="));
  if (width) retained.unshift(`width=${width}`);
  return retained.join(",");
}

function serializeScientificPreview(node: JSONContent): string | null {
  const environment = safeLatexArgument(node.attrs?.environment);
  if (!environment || !SCIENTIFIC_ENVIRONMENTS.has(environment)) return null;
  const title = typeof node.attrs?.title === "string" ? node.attrs.title : "";
  const body = typeof node.attrs?.body === "string" ? node.attrs.body : null;
  const label = safeLatexLabel(node.attrs?.label ?? "");
  if (body === null || label === null) return null;
  const eol = sourceLineEnding(String(node.attrs?.raw ?? ""));
  return [
    `\\begin{${environment}}${title ? `[${escapeText(title)}]` : ""}`,
    ...(label ? [`\\label{${label}}`] : []),
    escapeText(body),
    `\\end{${environment}}`,
  ].join(eol);
}

function figureAlignmentCommand(alignment: unknown) {
  return alignment === "left" ? "raggedright" : alignment === "right" ? "raggedleft" : "centering";
}

/**
 * Caption, label and path edits replace only their own text. The float's other
 * lines, its alignment and any formatting around the caption text stay as written.
 * Returns undefined for a structural change, which rebuilds the float.
 */
function patchFigurePreviewFields(
  node: JSONContent,
  raw: string,
  original: NonNullable<JSONContent["attrs"]>,
): string | null | undefined {
  const meta = original.sourceMeta;
  if (!meta) return null;
  if (meta.centered && node.attrs?.figureAlignment !== original.figureAlignment) return null;
  const locked = meta.captionLocked === true;
  const removeCaption = node.attrs?.captionRemoved === true;
  // A read-only caption holds a comment that a rebuilt figure would move.
  if (locked && (removeCaption || node.attrs?.caption !== original.caption)) return null;
  if (removeCaption && !meta.captionRange) return locked ? null : undefined;
  for (const key of [
    "figureWidth",
    "figureOptions",
    "figurePlacement",
    "figureAlignment",
    "figureCaptionPosition",
    "figureStarred",
  ])
    if (node.attrs?.[key] !== original[key])
      // Width, placement, alignment and star are spliced around a read-only caption.
      return locked && !(FIGURE_APPEARANCE as readonly string[]).includes(key) ? null : undefined;
  const path = safeLatexArgument(node.attrs?.path);
  // A label Visual would not write, such as `fig: a` with its space, stays as written while
  // unchanged: its field matches its source, so the edit leaves its bytes alone.
  const keptLabel =
    typeof original.label === "string" &&
    node.attrs?.label === original.label &&
    meta.labelRange?.original === original.label;
  const label = keptLabel ? original.label : safeLatexLabel(node.attrs?.label ?? "");
  const caption = node.attrs?.caption;
  if (path === null || typeof label !== "string" || typeof caption !== "string") return null;
  // A label written inside the caption is part of the caption's text: renaming it is a source edit.
  if (meta.labelInCaption && label !== original.label) return null;
  type Field = [FieldRange | null, string, boolean];
  const fields: Field[] = [
    [meta.pathRange ?? null, path, false],
    [meta.labelRange ?? null, label, false],
  ];
  if (!removeCaption && !locked) fields.push([meta.captionRange ?? null, caption, true]);
  const patches: FieldPatch[] = [];
  const removed: string[] = removeCaption ? ["caption"] : [];
  let captionAdded = false;
  for (const [range, value, text] of fields) {
    if (range === null) {
      if (value === "") continue;
      // A first caption is written after the graphic, its own bytes only.
      const added = text ? addedFigureCaption(raw, value) : null;
      if (!added) return locked ? null : undefined;
      patches.push(added);
      captionAdded = true;
      continue;
    }
    if (value === range.original) continue;
    if (value === "" && range === meta.labelRange) {
      removed.push("label");
      continue;
    }
    if (!text) patches.push(replaceField(range, value));
    else if (
      !writeField(
        patches,
        raw,
        range,
        value,
        meta.captionRich
          ? (source) => editedField(source, value, latexFieldChange(node, ["caption"]), () => value)
          : patchedPlainFieldSource,
      )
    )
      return null;
  }
  const removals = removed.length ? removedCommandRanges(raw, removed) : [];
  if (removals === null) return null;
  const next = applyPatches(raw, [
    ...patches,
    ...removals.map((range) => ({ ...range, value: "" })),
  ]);
  // A caption added where none was is kept only when the figure reads back with it.
  if (captionAdded) {
    const read = parseFigurePreview(next)?.attrs;
    if (read?.caption !== caption || read.path !== original.path || read.label !== original.label)
      return null;
  }
  return next;
}

/**
 * `\caption{text}` right after a figure's graphic: on a line of its own, indented like the
 * graphic, when the graphic ends its line; null without one readable graphic.
 */
function addedFigureCaption(raw: string, caption: string): FieldPatch | null {
  const graphic = commandFullRange(raw, "includegraphics");
  if (!graphic) return null;
  const value = `\\caption{${escapeText(caption)}}`;
  const lineStart = raw.lastIndexOf("\n", graphic.from - 1) + 1;
  const indent = raw.slice(lineStart, graphic.from);
  const ownLine = /^[\t ]*$/u.test(indent) && /^[\t ]*\r?\n/u.test(raw.slice(graphic.to));
  const eol = sourceLineEnding(raw);
  return insertField(graphic.to, ownLine ? `${eol}${indent}${value}` : value);
}

/**
 * Where removing these commands cuts the source: each command itself, with
 * commands on one line taken together, and the whole line when nothing else
 * is left on it. Null when a command is missing or holds a comment.
 */
function removedCommandRanges(
  source: string,
  names: readonly string[],
): { from: number; to: number }[] | null {
  const live = latexSourceCommands(source);
  const commands = names.map((name) => commandFullRange(source, name, live));
  // A comment inside a removed command would go with it.
  if (commands.some((command) => command === null || hasLatexComment(command.source))) return null;
  const merged: { from: number; to: number }[] = [];
  for (const command of commands.toSorted((left, right) => left!.from - right!.from)) {
    const last = merged.at(-1);
    if (last && /^[\t ]*$/u.test(source.slice(last.to, command!.from)))
      last.to = Math.max(last.to, command!.to);
    else merged.push({ from: command!.from, to: command!.to });
  }
  return merged.map((range) => {
    const lineStart = source.lastIndexOf("\n", range.from - 1) + 1;
    const newline = source.indexOf("\n", range.to);
    const lineEnd = newline < 0 ? source.length : newline + 1;
    return /^[\t ]*$/u.test(source.slice(lineStart, range.from)) &&
      /^\s*$/u.test(source.slice(range.to, lineEnd))
      ? { from: lineStart, to: lineEnd }
      : range;
  });
}

/**
 * Width, placement, alignment, star and label changes splice only their own
 * bytes; captions (with any short caption), comments and option order stay.
 * Undefined when a change needs more than a splice.
 */
function spliceFigureAppearance(
  node: JSONContent,
  raw: string,
  original: NonNullable<JSONContent["attrs"]>,
): string | null | undefined {
  if (node.attrs?.captionRemoved === true) return undefined;
  const label = safeLatexLabel(node.attrs?.label ?? "");
  // Adding or removing a label; renaming one is a field patch.
  const labelChanged =
    label !== null && label !== original.label && (label === "" || original.label === "");
  if (labelChanged && original.sourceMeta?.labelInCaption) return null;
  if (!labelChanged && FIGURE_APPEARANCE.every((key) => node.attrs?.[key] === original[key]))
    return undefined;
  const patches: FieldPatch[] = [];
  const opening = /^\\begin\{(figure\*?)\}(?:\[([^\]]*)\])?/u.exec(raw)!;
  const endingFrom = raw.lastIndexOf(`\\end{${opening[1]}}`);
  if (node.attrs?.figureStarred !== original.figureStarred) {
    const name = node.attrs?.figureStarred === true ? "figure*" : "figure";
    patches.push(...renameEnvironment(opening[1]!, name, endingFrom));
  }
  if (node.attrs?.figurePlacement !== original.figurePlacement) {
    const placement = safeLatexArgument(node.attrs?.figurePlacement ?? "");
    if (placement === null || !/^[htbpH!]*$/u.test(placement)) return null;
    const at = "\\begin{".length + opening[1]!.length + 1;
    patches.push({ from: at, to: opening[0].length, value: placement ? `[${placement}]` : "" });
  }
  if (node.attrs?.figureAlignment !== original.figureAlignment) {
    const commands = latexSourceCommands(raw).filter((command) =>
      ["centering", "raggedleft", "raggedright"].includes(command.name),
    );
    const name = figureAlignmentCommand(node.attrs?.figureAlignment);
    if (commands.length !== 1) return undefined;
    patches.push({ from: commands[0]!.from + 1, to: commands[0]!.to, value: name });
  }
  if (node.attrs?.figureWidth !== original.figureWidth) {
    const width = safeGraphicsWidth(node.attrs?.figureWidth ?? "");
    if (width === null) return null;
    const include = /\\includegraphics(?:\[([^\]]*)\])?/u.exec(latexWithoutComments(raw))!;
    if (include[1] === undefined) {
      if (width)
        patches.push({
          from: include.index + include[0].length,
          to: include.index + include[0].length,
          value: `[width=${width}]`,
        });
    } else {
      const start = include.index + "\\includegraphics[".length;
      // The key is found in the masked options, which keep every offset. Its value runs to
      // the next top-level comma or the options' end, outer whitespace (and so any trailing
      // comment) trimmed; a value with a comment inside is refused, so a comment never moves.
      const key = /(^|,)(\s*)width\s*=/u.exec(include[1]);
      let valueFrom = 0;
      let valueTo = 0;
      if (key) {
        const options = include[1];
        let end = key.index + key[0].length;
        for (let depth = 0; end < options.length; end++) {
          if (options[end] === "{") depth++;
          else if (options[end] === "}") depth--;
          else if (options[end] === "," && depth === 0) break;
        }
        const span = options.slice(key.index + key[0].length, end);
        valueFrom = start + key.index + key[0].length + (span.length - span.trimStart().length);
        valueTo = start + end - (span.length - span.trimEnd().length);
        if (valueFrom >= valueTo || raw.slice(valueFrom, valueTo).includes("%")) return null;
      }
      if (key && width) {
        patches.push({ from: valueFrom, to: valueTo, value: width });
      } else if (key) {
        // Drop the key with one separating comma, never a comment.
        const after = include[1].slice(valueTo - start);
        const to = valueTo + (key[1] ? 0 : (/^\s*,[\t ]*/u.exec(after)?.[0].length ?? 0));
        if (raw.slice(start + key.index, to).includes("%")) return null;
        patches.push({ from: start + key.index, to, value: "" });
      } else if (width)
        patches.push(insertField(start, `width=${width}${include[1].trim() ? "," : ""}`));
    }
  }
  if (labelChanged) {
    if (label === "") {
      const command = commandFullRange(raw, "label");
      if (!command) return null;
      // A label alone on its line goes with that line.
      const line = /(?:^|\r?\n)[\t ]*$/u.exec(raw.slice(0, command.from));
      const rest = /^[\t ]*\r?\n/u.exec(raw.slice(command.to));
      patches.push(
        line && rest
          ? {
              from: command.from - line[0].replace(/^\r?\n/u, "").length,
              to: command.to + rest[0].length,
              value: "",
            }
          : replaceField(command, ""),
      );
    } else {
      const caption = commandFullRange(raw, "caption");
      if (!caption) return undefined;
      patches.push({ from: caption.to, to: caption.to, value: `\\label{${label}}` });
    }
  }
  const changed = patchDisjointFields(raw, patches);
  if (changed === null) return null;
  // Caption, label and path text changes in the same edit patch their own text.
  const parsed = parseFigurePreview(changed)?.attrs;
  if (!parsed?.editable || !parsed.sourceMeta) return null;
  const fields = patchFigurePreviewFields(
    {
      ...node,
      attrs: { ...node.attrs, raw: changed, figureOptions: parsed.figureOptions },
    },
    changed,
    parsed,
  );
  return fields ?? null;
}

function serializeFigurePreview(node: JSONContent): string | null {
  const raw = node.attrs?.raw;
  const alias: ImageAlias | undefined = node.attrs?.sourceMeta?.imageAlias;
  const original = typeof raw === "string" ? parseFigurePreview(raw, undefined, alias) : null;
  // An image macro owns its formatting. Only splice verified fields into its original call.
  if (alias && !original?.attrs?.sourceMeta?.imageAlias) return null;
  if (typeof raw === "string" && original?.attrs?.editable && original.attrs.sourceMeta) {
    const fields = patchFigurePreviewFields(node, raw, original.attrs);
    if (fields !== undefined) return fields;
    if (alias) return null;
    const spliced = spliceFigureAppearance(node, raw, original.attrs);
    if (spliced !== undefined) return spliced;
  }
  // Rebuilding writes captions and lines from display text: only a figure the
  // rebuild reproduces byte for byte may be rebuilt, never one with a read-only caption.
  if (original?.attrs?.sourceMeta?.captionLocked === true) return null;
  const kept = original?.attrs?.label;
  if (original && rebuildFigurePreview(original, kept) !== raw) return null;
  return rebuildFigurePreview(node, kept);
}

/** `kept`: the label as read, written again while unchanged even where Visual would not write it. */
function rebuildFigurePreview(node: JSONContent, kept?: unknown): string | null {
  const path = safeLatexArgument(node.attrs?.path);
  const width = safeGraphicsWidth(node.attrs?.figureWidth ?? "");
  const placement = safeLatexArgument(node.attrs?.figurePlacement ?? "");
  const label =
    typeof kept === "string" && node.attrs?.label === kept && safeLatexArgument(kept) === kept
      ? kept
      : safeLatexLabel(node.attrs?.label ?? "");
  const caption = typeof node.attrs?.caption === "string" ? node.attrs.caption : "";
  const originalOptions =
    typeof node.attrs?.figureOptions === "string" ? node.attrs.figureOptions : "";
  if (
    path === null ||
    width === null ||
    placement === null ||
    label === null ||
    !/^[htbpH!]*$/u.test(placement)
  )
    return null;
  const environment = node.attrs?.figureStarred === true ? "figure*" : "figure";
  const alignment = "\\" + figureAlignmentCommand(node.attrs?.figureAlignment);
  const options = figureOptionsWithWidth(originalOptions, width);
  const eol = sourceLineEnding(String(node.attrs?.raw ?? ""));
  const metadata = [
    ...(latexVisualFloatHasCaption(node) ? [`\\caption{${escapeText(caption)}}`] : []),
    ...(node.attrs?.captionRemoved !== true && label ? [`\\label{${label}}`] : []),
  ];
  return [
    `\\begin{${environment}}${placement ? `[${placement}]` : ""}`,
    alignment,
    ...(node.attrs?.figureCaptionPosition === "above" ? metadata : []),
    `\\includegraphics${options ? `[${options}]` : ""}{${path}}`,
    ...(node.attrs?.figureCaptionPosition !== "above" ? metadata : []),
    `\\end{${environment}}`,
  ].join(eol);
}

function serializeChildren(node: JSONContent, eol = "\n") {
  const blocks = (node.content ?? []).map(serializeLatexVisualBlock);
  return blocks.includes(null) ? null : blocks.join(eol + eol);
}

function listOpeningOptions(node: JSONContent, environment: string, start: number) {
  if (!Number.isSafeInteger(start) || start < 1) return null;
  return environment === "enumerate"
    ? latexListOptionsSource(node.attrs?.latexListOptions, start, node.attrs?.resume === true)
    : "";
}

export function serializeLatexVisualBlock(node: JSONContent): string | null {
  if (node.type === "latexAlgorithmLine") return serializeAlgorithmLine(node);
  if (node.type === "latexScientific") {
    const raw = String(node.attrs?.raw ?? "");
    if (node.attrs?.layout) return patchPageLayoutStructure(raw, node, visualSetup(raw), null);
    const environment = safeLatexArgument(node.attrs?.environment);
    // Custom names are accepted only when reprojection finds a supported root declaration.
    if (!environment || !/^[A-Za-z]+\*?$/u.test(environment)) return null;
    const title = typeof node.attrs?.title === "string" ? node.attrs.title : "";
    if (!node.attrs?.titleSource && /[[\]]/u.test(title)) return null;
    const eol = sourceLineEnding(raw);
    const body = serializeChildren(node, eol);
    if (body === null) return null;
    const original = node.attrs?.titleSource;
    const option = title ? `[${typeof original === "string" ? original : escapeText(title)}]` : "";
    return `\\begin{${environment}}${option}${eol}${body}${eol}\\end{${environment}}`;
  }
  if (node.type === "paragraph")
    return (
      (node.attrs?.latexNoIndent ? "\\noindent " : "") + (serializeInline(node.content) || "\\par")
    );
  if (node.type === "heading") {
    const command =
      LATEX_HEADING_STYLES.find((style) => style.level === node.attrs?.level)?.command ?? "section";
    const star = node.attrs?.unnumbered === true ? "*" : "";
    const label = node.attrs?.referenceLabel;
    if (label && (typeof label !== "string" || /[{}\\%\s#$&~^]/u.test(label))) return null;
    return `\\${command}${star}{${serializeInline(node.content)}}${label ? `\\label{${label}}` : ""}`;
  }
  if (node.type === "blockquote") {
    const body = serializeChildren(node);
    return body === null ? null : `\\begin{quote}\n${body}\n\\end{quote}`;
  }
  if (node.type === "latexDisplayMath") {
    if (typeof node.attrs?.lockedSource === "string")
      return parseLatexVisualDisplayMath(node.attrs.lockedSource)?.tex === node.attrs.tex
        ? node.attrs.lockedSource
        : null;
    if (typeof node.attrs?.numberingSource === "string")
      return serializeNumberedMath(
        { ...node.attrs, tex: String(node.attrs.tex ?? "") },
        node.attrs.numberingSource,
      );
    return latexVisualMathSource(
      {
        tex: String(node.attrs?.tex ?? ""),
        environment: node.attrs?.environment ? String(node.attrs.environment) : null,
        wrapper: node.attrs?.wrapper === "double-dollar" ? "double-dollar" : "bracket",
      },
      true,
    );
  }
  if (node.type === "latexRawBlock") return String(node.attrs?.raw ?? "");
  if (node.type === "bulletList" || node.type === "orderedList") return serializeList(node);
  if (node.type !== "latexRichPreview") return null;
  const attrs = node.attrs;
  const raw = String(attrs?.raw ?? "");
  if (attrs?.editable !== true) return raw;
  // A blank line ends \caption's argument in the build.
  if (latexGainsBlankLine(String(attrs.caption ?? ""), attrs.sourceMeta?.captionRange?.original))
    return null;
  switch (attrs.kind) {
    case "part": {
      const label = safeLatexLabel(attrs.label ?? "");
      if (typeof attrs.title !== "string" || label === null) return null;
      return `\\part${attrs.unnumbered === true ? "*" : ""}{${escapeText(attrs.title)}}${label ? `\\label{${label}}` : ""}`;
    }
    case "abstract": {
      if (typeof attrs.body !== "string") return null;
      const eol = sourceLineEnding(raw);
      return `\\begin{abstract}${eol}${escapeText(attrs.body)}${eol}\\end{abstract}`;
    }
    case "scientific":
      return serializeScientificPreview(node);
    case "figureLayout":
      return serializeFigureLayout(node);
    case "figure":
      return serializeFigurePreview(node);
    case "simple":
      return attrs.sourceMeta?.file ? raw : serializeSimplePreview(node, raw);
    case "bibliography":
      return attrs.sourceMeta?.externalBibliography ? raw : serializeBibliography(node, raw);
    case "description":
      return serializeDescription(attrs, raw);
    case "table":
      return serializeTablePreview(node, raw);
    // Title, contents, page commands, switches and unknown previews keep their exact source.
    default:
      return raw;
  }
}

function serializeSimplePreview(node: JSONContent, raw: string): string | null {
  const attrs = node.attrs!;
  const environment = String(attrs.environment ?? "");
  const body = typeof attrs.body === "string" ? attrs.body : null;
  if (!SIMPLE_LAYOUT_ENVIRONMENTS.has(environment) || body === null) return null;
  if (!LATEX_LITERAL_BLOCK_ENVIRONMENTS.has(environment)) {
    const text =
      environment === "alltt"
        ? body
        : environment === "verse"
          ? body
              .split("\n")
              .map((line) => escapeText(line))
              .join(" \\\\\n")
          : escapeText(body);
    return `\\begin{${environment}}\n${text}\n\\end{${environment}}`;
  }
  const range = latexLiteralObject(raw);
  if (!range || range.environment !== environment) return null;
  // The package ends the body at this text wherever it appears in a line.
  if (body.includes(`\\end{${environment}}`)) return null;
  if (attrs.sourceMeta?.codeLocked && body !== raw.slice(range.bodyFrom, range.bodyTo)) return null;
  const captionOption = range.caption;
  const eol = sourceLineEnding(raw);
  let bodyValue = splicedLiteralBody(
    raw.slice(range.bodyFrom, range.bodyTo),
    body,
    eol,
    latexCodeEdit(node),
  );
  if (bodyValue === null) return null;
  // An empty body without a line of its own gets one before the closing line.
  if (bodyValue && range.bodyFrom === range.bodyTo && range.bodyTo === range.closingLineFrom)
    bodyValue = raw[range.bodyFrom - 1] === "\n" ? bodyValue + eol : eol + bodyValue + eol;
  const patches = [{ from: range.bodyFrom, to: range.bodyTo, value: bodyValue }];
  if (environment === "tcblisting") {
    const originalTitle = range.boxTitle ? metadataText(range.boxTitle.value) : "";
    if ((attrs.title ?? "") !== originalTitle) {
      if (!range.boxTitle || typeof attrs.title !== "string") return null;
      patches.push(replaceField(range.boxTitle, escapeText(attrs.title)));
    }
  }
  const { field: originalCaption, locked: captionLocked } = listingCaption(raw, captionOption);
  const changedCaption =
    !captionLocked && (attrs.caption ?? null) !== (originalCaption?.display ?? null);
  if (captionLocked) {
    if (
      attrs.caption !== captionOption!.value ||
      (attrs.label ?? null) !== (range.label?.value ?? null)
    )
      return null;
  } else if (changedCaption && originalCaption && typeof attrs.caption === "string") {
    if (!writeField(patches, raw, originalCaption, attrs.caption, patchArgumentText)) return null;
  }
  if (environment !== "lstlisting") {
    const label = attrs.label ?? null;
    // Only an existing float caption is patched; adding or removing one is refused.
    if ((captionOption === undefined) !== ((attrs.caption ?? null) === null)) return null;
    if (label !== (range.label?.value ?? null)) {
      const safe = safeLatexLabel(label ?? "");
      if (!range.label || !safe) return null;
      patches.push(replaceField(range.label, safe));
    }
  }
  let result = applyPatches(raw, patches);
  if (environment === "lstlisting") {
    if (changedCaption && (!originalCaption || attrs.caption === null)) {
      if (attrs.caption !== null && typeof attrs.caption !== "string") return null;
      const changed = setLatexEnvironmentOption(
        result,
        environment,
        "caption",
        attrs.caption === null ? null : `{${escapeText(attrs.caption)}}`,
      );
      if ("error" in changed) return null;
      result = changed.source;
    }
    const originalLabel = range.options.get("label")?.value ?? null;
    if ((attrs.label ?? null) !== originalLabel) {
      const label = safeLatexLabel(attrs.label ?? "");
      if (label === null) return null;
      const changed = setLatexEnvironmentOption(
        result,
        environment,
        "label",
        label ? `{${label}}` : null,
      );
      if ("error" in changed) return null;
      result = changed.source;
    }
  }
  // The saved block must read back as exactly the body that was written.
  const reread = latexLiteralObject(result);
  if (
    !reread ||
    reread.environment !== environment ||
    result.slice(reread.bodyFrom, reread.bodyTo).replace(/\r\n/gu, "\n") !==
      body.replace(/\r\n/gu, "\n")
  )
    return null;
  return result;
}

function serializeBibliography(node: JSONContent, raw: string): string | null {
  const attrs = node.attrs!;
  const items = Array.isArray(attrs.items) ? attrs.items : null;
  const widestLabel = safeLatexArgument(attrs.widestLabel ?? "99");
  if (!items || widestLabel === null) return null;
  if (attrs.sourceMeta?.bibliographySource === true) {
    const original = parseBibliographyPreview(raw)?.attrs;
    if (
      !original?.editable ||
      !original.sourceMeta?.entries ||
      typeof original.sourceMeta.header !== "string"
    )
      return null;
    const retained = original.sourceMeta.entries;
    const keys = new Set<string>();
    const eol = sourceLineEnding(raw);
    const entries: string[] = [];
    for (const [index, item] of items.entries()) {
      const key = safeLatexLabel(item?.label);
      if (!key || keys.has(key) || typeof item.body !== "string") return null;
      keys.add(key);
      const entry = retained.find((candidate) => candidate.key === key);
      if (entry) {
        const source =
          entry.body === item.body
            ? entry.source
            : entry.editable
              ? bibliographyEntrySource(
                  entry,
                  item.body,
                  latexFieldChange(node, ["items", index, "body"]),
                )
              : null;
        if (source === null) return null;
        entries.push(source);
      } else {
        // Entry contents remain source-owned until their editing interaction is designed.
        if (item.body !== "") return null;
        // A new entry starts a line of its own; kept entries keep their separators.
        const before = entries.at(-1) ?? original.sourceMeta.header;
        entries.push(`${before.endsWith("\n") ? "" : eol}\\bibitem{${key}} ${eol}`);
      }
    }
    return original.sourceMeta.header + entries.join("") + "\\end{thebibliography}";
  }
  const entries: string[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || !("label" in item) || !("body" in item)) return null;
    const key = safeLatexLabel(item.label);
    if (!key || typeof item.body !== "string") return null;
    entries.push(`\\bibitem{${key}} ${escapeText(item.body)}`);
  }
  return `\\begin{thebibliography}{${widestLabel}}\n${entries.join("\n")}\n\\end{thebibliography}`;
}

function serializeDescription(
  attrs: NonNullable<JSONContent["attrs"]>,
  raw: string,
): string | null {
  const { items, itemIds } = attrs;
  const sourceMeta = attrs.sourceMeta;
  if (
    !Array.isArray(items) ||
    !Array.isArray(itemIds) ||
    items.length === 0 ||
    items.length !== itemIds.length ||
    !hasFields(sourceMeta, { head: "string", tail: "string" }) ||
    !Array.isArray(sourceMeta.originalItems)
  )
    return null;
  const originals = new Map<string, unknown>();
  for (const candidate of sourceMeta.originalItems as unknown[])
    if (hasFields(candidate, { id: "string" })) originals.set(candidate.id, candidate);
  const eol = sourceLineEnding(raw);
  const chunks: string[] = [];
  for (const [index, item] of items.entries()) {
    const id = itemIds[index];
    if (!hasFields(item, { label: "string", body: "string" }) || typeof id !== "string")
      return null;
    const original = originals.get(id);
    if (!original) {
      chunks.push(`\\item[${escapeText(item.label)}] ${escapeText(item.body)}${eol}`);
      continue;
    }
    if (
      !hasFields(original, {
        raw: "string",
        label: "string",
        body: "string",
        labelFrom: "number",
        labelTo: "number",
        bodyFrom: "number",
        bodyTo: "number",
      })
    )
      return null;
    const replacements: FieldPatch[] = [];
    for (const [field, from, to] of [
      ["label", original.labelFrom, original.labelTo],
      ["body", original.bodyFrom, original.bodyTo],
    ] as const) {
      if (item[field] === original[field]) continue;
      if (!writeField(replacements, original.raw, { from, to }, item[field])) return null;
    }
    let chunk = original.raw;
    for (const { from, to, value } of replacements.sort((a, b) => b.from - a.from)) {
      if (from < 0 || to < from || to > chunk.length) return null;
      chunk = chunk.slice(0, from) + value + chunk.slice(to);
    }
    chunks.push(chunk);
  }
  return sourceMeta.head + chunks.join("") + sourceMeta.tail;
}

function serializeTablePreview(node: JSONContent, raw: string): string | null {
  const attrs = node.attrs!;
  const rows = tableRows(attrs.rows);
  const ranges = Array.isArray(attrs.cellRanges) ? attrs.cellRanges : null;
  const sourceMeta = attrs.sourceMeta;
  if (!rows) return null;
  const longtable = sourceMeta?.longtable;
  if (longtable) {
    if (
      !ranges ||
      rows.length !== ranges.length ||
      attrs.tableCanonical ||
      typeof longtable.virtualRaw !== "string" ||
      !Array.isArray(longtable.expansions)
    )
      return null;
    for (const [key, value] of Object.entries(longtable.originalAttributes ?? {}))
      if (JSON.stringify(attrs[key]) !== JSON.stringify(value)) return null;
  } else if (sourceMeta?.preserveStructure === true) {
    // The layout was read with the document's colors and column types; reading
    // the block alone would differ. The metadata must belong to this source.
    const original = sourceMeta.originalAttributes;
    if (
      !original ||
      sourceMeta.rawDigest !== tableSourceDigest(raw) ||
      attrs.tableCanonical === true ||
      rows.length !== original.rowIds?.length
    )
      return null;
    for (const key of TABLE_STRUCTURE_ATTRIBUTES)
      if (JSON.stringify(attrs[key]) !== JSON.stringify(original[key])) return null;
  }
  if (attrs.tableCanonical === true) {
    if (
      !hasFields(sourceMeta, {
        bodyFrom: "number",
        bodyTo: "number",
        openingFrom: "number",
        openingTo: "number",
        endingFrom: "number",
        endingTo: "number",
        captionRange: "unknown",
        labelRange: "unknown",
        hasFloat: "boolean",
      })
    )
      return null;
    const style = ["plain", "booktabs", "grid"].includes(String(attrs.tableStyle))
      ? String(attrs.tableStyle)
      : "plain";
    const kind = ["fixed", "stretch", "long"].includes(String(attrs.tableKind))
      ? String(attrs.tableKind)
      : "fixed";
    const alignments = Array.isArray(attrs.columnAlignments)
      ? attrs.columnAlignments.map((alignment) =>
          alignment === "center" || alignment === "right" ? alignment : "left",
        )
      : [];
    if (alignments.length !== rows[0]!.length) return null;
    const eol = sourceLineEnding(raw);
    const { opening, ending } = canonicalTableWrapper(alignments, kind, style);
    const metadata = tableMetadataPatches(node, raw);
    if (metadata === null) return null;
    const replacements: FieldPatch[] = [
      ...metadata,
      { from: sourceMeta.openingFrom, to: sourceMeta.openingTo, value: opening },
      {
        from: sourceMeta.bodyFrom,
        to: sourceMeta.bodyTo,
        value: canonicalTableBody(
          rows,
          style,
          attrs.hasHeader === true,
          eol,
          preservedTableCells(node, rows),
        ),
      },
      { from: sourceMeta.endingFrom, to: sourceMeta.endingTo, value: ending },
    ];
    if (replacements.some(({ from, to }) => from < 0 || to < from || to > raw.length)) return null;
    // Replace a range before inserting at its start (e.g. a caption before the table).
    return applyPatches(raw, replacements, (a, b) => b.from - a.from || b.to - a.to);
  }
  if (!ranges || rows.length < ranges.length) return null;
  if (
    !longtable &&
    (!hasFields(sourceMeta, {
      originalRowCount: "number",
      insertAt: "number",
      captionRange: "unknown",
    }) ||
      sourceMeta.originalRowCount !== ranges.length ||
      sourceMeta.insertAt < 0 ||
      sourceMeta.insertAt > raw.length)
  )
    return null;
  // Longtable cells refer to expanded rows. Map their patches back only after
  // all unchanged and locked fields have been accounted for in that source.
  const cellSource = longtable ? longtable.virtualRaw : raw;
  const replacements = tableMetadataPatches(node, cellSource);
  if (replacements === null) return null;
  const columnKinds = sourceMeta.columnKinds ?? undefined;
  for (const [rowIndex, row] of rows.slice(0, ranges.length).entries()) {
    const rowRanges = ranges[rowIndex];
    if ((!longtable && !Array.isArray(rowRanges)) || row.length !== rowRanges?.length) return null;
    for (const [cellIndex, value] of row.entries()) {
      const range = rowRanges[cellIndex];
      const locked = sourceMeta.lockedCells?.[rowIndex]?.[cellIndex];
      if (range === null && typeof locked === "string") {
        // A locked cell has no field; its source is kept exactly.
        if (value !== locked) return null;
        continue;
      }
      if (range === null && (longtable || sourceMeta.preserveStructure === true) && value === "")
        continue;
      if (
        !hasFields(range, { from: "number", to: "number", original: "string" }) ||
        (!longtable && (range.from < 0 || range.to < range.from || range.to > raw.length))
      )
        return null;
      if (value === range.original) continue;
      const escaped = tableCellPatchValue(
        cellSource,
        range,
        value,
        latexFieldChange(node, ["rows", rowIndex, cellIndex]),
      );
      if (escaped === null) return null;
      if (longtable) {
        if (numericCellRefuses(columnKinds, cellIndex, cellSource, range, escaped)) return null;
        replacements.push(replaceField(range, escaped));
        continue;
      }
      const layout = sourceMeta.tableLayout?.[rowIndex]?.[cellIndex];
      if (
        (!layout || layout.colSpan === 1) &&
        !String(sourceMeta.originalCells?.[rowIndex]?.[cellIndex]?.raw ?? "").startsWith(
          "\\multicolumn",
        ) &&
        numericCellRefuses(columnKinds, cellIndex, raw, range, escaped)
      )
        return null;
      // Without a separator an empty final row of one cell would vanish on readback.
      const needsTerminator =
        !escaped.trim() &&
        row.length === 1 &&
        rowIndex === ranges.length - 1 &&
        typeof sourceMeta.bodyTo === "number" &&
        !raw.slice(range.to, sourceMeta.bodyTo).trim();
      const needsRuleSeparator =
        range.from === range.to &&
        /\\(?:toprule|midrule|bottomrule|hline)$/u.test(raw.slice(0, range.from));
      replacements.push({
        from: range.from,
        to: range.to,
        value: needsTerminator
          ? `${escaped}\\\\`
          : needsRuleSeparator && escaped
            ? ` ${escaped}`
            : escaped,
      });
    }
  }
  if (longtable)
    return physicalLongTablePatches(raw, cellSource, longtable.expansions, replacements);
  const addedRows = rows.slice(ranges.length);
  if (addedRows.length > 0) {
    const eol = sourceLineEnding(raw);
    const lines: string[] = [];
    for (const row of addedRows) {
      lines.push(`${row.map((cell) => serializeTableCellValue(cell)).join(" & ")} \\\\`);
    }
    if (typeof sourceMeta.insertAt !== "number") return null;
    replacements.push(insertField(sourceMeta.insertAt, `${eol}${lines.join(eol)}`));
  }
  return applyPatches(raw, replacements);
}

function serializeList(node: JSONContent): string | null {
  if (node.attrs?.sourceMeta?.items) return serializeLosslessList(node);
  // A new list of items from other lists (a partial conversion, an indent)
  // writes each item from its authored bytes, as a list read from them would.
  const authored = (node.content ?? []).flatMap((item) =>
    typeof item.attrs?.sourceMeta?.source === "string"
      ? [`${item.attrs.sourceMeta.from}\u0000${item.attrs.sourceMeta.source}`]
      : [],
  );
  // Exam items indented into a new list make the level below theirs: questions make parts.
  const nested =
    node.type === "orderedList"
      ? latexExamNestedEnvironment(authored.map((item) => item.split("\u0000")[1]!))
      : undefined;
  if (nested === null) return null;
  const environment = nested ?? (node.type === "bulletList" ? "itemize" : "enumerate");
  if (authored.length) {
    // Two parts of one split item cannot tell which keeps its comments.
    if (new Set(authored).size < authored.length) return null;
    const eol = authored.some((item) => item.includes("\r\n")) ? "\r\n" : "\n";
    let raw = `\\begin{${environment}}${eol}`;
    const content = (node.content ?? []).map((item) => {
      const authoredSource: unknown = item.attrs?.sourceMeta?.source;
      if (typeof authoredSource !== "string") return item;
      // Only the item's command changes with its level.
      const command = /^\\[A-Za-z]+/u.exec(authoredSource)?.[0] ?? "";
      const written = nested ? latexExamOpeningIn(command, environment) : command;
      const source = `${written ?? command}${authoredSource.slice(command.length)}`;
      const from = raw.length;
      raw += source;
      return {
        ...item,
        attrs: { ...item.attrs, sourceMeta: { ...item.attrs!.sourceMeta, from, source } },
      };
    });
    raw += `\\end{${environment}}`;
    const list = parseList(raw, 0, visualSetup(raw));
    return list ? serializeLosslessList({ ...node, content }, list) : null;
  }
  const items = (node.content ?? []).map((item) => {
    const children = serializeChildren(item);
    const prefix = authoredItemPrefix(item, environment);
    return prefix === null || children === null ? null : prefix + children;
  });
  if (items.includes(null)) return null;
  const options = listOpeningOptions(node, environment, Number(node.attrs?.start ?? 1));
  if (options === null) return null;
  return `\\begin{${environment}}${options}\n${items.join("\n")}\n\\end{${environment}}`;
}

/**
 * `suffix` without the spaces it starts with when `text` ends in spaces: an item's source range
 * ends before its trailing spaces, and live text that keeps them writes them once.
 */
function ownTrailingSpaces(text: string, suffix: string): string {
  return /[ \t]$/u.test(text) ? suffix.replace(/^[ \t]+/u, "") : suffix;
}

/** TeX collapses ordinary whitespace. Keep the live editor's whitespace in its
 * session projection, while checking structural round trips using TeX semantics. */
const roundTripSignatures = new WeakMap<JSONContent, string>();

/** The exam list a new list of exam items is written as, as its attributes; none otherwise. */
function examNestedListAttributes(list: JSONContent): { attrs?: Record<string, unknown> } {
  const kind = latexExamNestedEnvironment(
    (list.content ?? []).flatMap((item) =>
      typeof item.attrs?.sourceMeta?.source === "string" ? [item.attrs.sourceMeta.source] : [],
    ),
  );
  return typeof kind === "string" ? { attrs: { ...list.attrs, latexExamList: { kind } } } : {};
}

/** A declaration's pieces as TeX prints them: typed spacing is not the text. */
function shownPieces(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  // A field may show spaces at its edges that TeX does not print beside the pieces around it.
  if (value.every((item) => typeof item?.text === "string"))
    return latexFieldPrintedText(
      (value as LatexFieldPiece[]).map((piece) =>
        piece.editable
          ? { ...piece, text: piece.text.replace(/[\t ]+/gu, " ").replace(/^ | $/gu, "") }
          : piece,
      ),
    );
  return value.map((item) =>
    Array.isArray(item?.pieces) ? { ...item, pieces: shownPieces(item.pieces) } : item,
  );
}

function prose(text: string) {
  return text
    .replace(/---/gu, LATEX_EM_DASH)
    .replace(/--/gu, "\u2013")
    .replace(/[\t\r\n ]+/gu, " ");
}

function roundTripSignature(node: JSONContent): string {
  const cached = roundTripSignatures.get(node);
  if (cached !== undefined) return cached;
  const normalize = (value: JSONContent): JSONContent => {
    // An empty paragraph in a container has no source of its own: reading again drops it.
    const children = value.content
      ?.filter(
        (child) => value.type === "doc" || child.type !== "paragraph" || !!child.content?.length,
      )
      .map(normalize);
    if (children) {
      for (const [index, child] of children.entries()) {
        if (child.type !== "text") continue;
        let text = child.text ?? "";
        if (index === 0) text = text.trimStart();
        if (index === children.length - 1) text = text.trimEnd();
        child.text = text;
      }
    }
    return {
      ...value,
      ...normalizedAttributes(value),
      ...(value.text === undefined ? {} : { text: prose(value.text) }),
      ...(children
        ? { content: children.filter((child) => child.type !== "text" || child.text !== "") }
        : {}),
    };
  };
  function normalizedAttributes(value: JSONContent) {
    const { attrs, type } = value;
    // Indented exam items form the list a level below theirs.
    if (type === "orderedList" && !attrs?.latexExamList && !attrs?.sourceMeta)
      return examNestedListAttributes(value);
    if (!attrs) return {};
    if (type === "latexScientific") {
      const result = { ...attrs, titleRemoved: false };
      if (attrs.layout?.kind === "colorBox")
        return {
          attrs: {
            ...result,
            title: metadataText(escapeText(String(attrs.title ?? ""))) ?? attrs.title,
          },
        };
      return { attrs: result };
    }
    // A Steps identity names where a row came from, not what it says.
    if (type === "latexAlgorithmLine" && attrs.source != null)
      return { attrs: { ...attrs, source: null } };
    if (type === "latexDisplayMath" && attrs.numberingSource) {
      const tex = projectMathNumbering(String(attrs.tex ?? ""))?.tex ?? attrs.tex;
      return { attrs: { ...attrs, tex } };
    }
    if (type !== "latexRichPreview") return {};
    // Comparison replaces source strings with normalized structures.
    const result: Record<string, unknown> = { ...attrs };
    if (attrs.kind === "bibliography") {
      if (Array.isArray(attrs.items))
        result.items = attrs.items.map((item: unknown) =>
          hasFields(item, { body: "string" }) ? { ...item, body: prose(item.body).trim() } : item,
        );
      return { attrs: result };
    }
    if (typeof attrs.caption === "string") result.caption = prose(attrs.caption).trim();
    if (attrs.kind === "figureLayout") {
      if (Array.isArray(attrs.items))
        result.items = attrs.items.map((item: Record<string, unknown>) =>
          Object.fromEntries(
            Object.entries(item).map(([key, text]) => [
              key,
              typeof text === "string" ? prose(text).trim() : text,
            ]),
          ),
        );
      return { attrs: result };
    }
    // Removal is an editing intent. In the source the caption is simply absent.
    result.captionRemoved = false;
    if (attrs.kind === "table") {
      // Header status is inferred. Compare the actual inline content, including
      // formatting added explicitly by a structural header operation.
      if (Array.isArray(attrs.rows)) {
        const rows = attrs.tableCanonical ? preservedTableCells(value, attrs.rows) : attrs.rows;
        result.rows = rows.map((row: unknown) =>
          Array.isArray(row)
            ? row.map((cell: unknown) =>
                typeof cell === "string"
                  ? comparableNode(
                      normalize({
                        type: "paragraph",
                        content:
                          latexTableInlineContent(cell) ??
                          latexTableInlineContent(escapeText(cell)) ??
                          [],
                      }),
                    )
                  : cell,
              )
            : row,
        );
      }
      return { attrs: result };
    }
    result.titleRemoved = false;
    if (attrs.kind === "figure") {
      if ("figureCaptionPosition" in attrs && !latexVisualFloatHasCaption(value))
        result.figureCaptionPosition = "below";
      // A rich caption is inline source: `{a}b` and `{ab}` typeset the same.
      if (attrs.sourceMeta?.captionRich === true && typeof attrs.caption === "string") {
        const content = latexTableInlineContent(attrs.caption);
        if (content) result.caption = richCaptionSignature(content);
      }
    }
    const code =
      attrs.kind === "simple" &&
      (attrs.environment === "alltt" ||
        LATEX_LITERAL_BLOCK_ENVIRONMENTS.has(String(attrs.environment)));
    for (const key of ["title", "author", "date", "body"]) {
      const text = attrs[key];
      if (typeof text !== "string") continue;
      if (!code) result[key] = prose(text).trim();
      else if (key === "body" && attrs.sourceMeta?.literal === true)
        result.body = text.replace(/\r\n/gu, "\n");
    }
    // A line drawn as pieces is its pieces.
    if (Array.isArray(attrs.pieces)) result.body = null;
    for (const key of ["frontMatter", "pieces"])
      if (key in attrs) result[key] = shownPieces(attrs[key]);
    return { attrs: result };
  }
  // Plain text compares as a plain caption shows it, so an edit that removes the last maths or
  // formatting (and turns the caption plain) still matches.
  const richCaptionSignature = (content: JSONContent[]) =>
    content.every((child) => child.type === "text" && !child.marks?.length)
      ? prose(content.map((child) => child.text ?? "").join("")).trim()
      : comparableNode(normalize({ type: "paragraph", content }));
  const signature = JSON.stringify(comparableNode(normalize(node)));
  roundTripSignatures.set(node, signature);
  return signature;
}

/**
 * The live node with the saved projection's retained source and list ranges, and its list
 * presentation unless the projection read the block alone.
 */
function adoptLatexNode(
  value: JSONContent,
  native: JSONContent | undefined,
  withPresentation = true,
): JSONContent {
  if (value === native) return value;
  if (!native) return value;
  // A nested title (e.g. Elsevier frontmatter) is adopted again with its container.
  // Keep the accepted split fields instead of reinstating the single multiline draft.
  if (value.attrs?.kind === "title" && brokenTitleBlock(value, native)) return native;
  // Subsequent field transactions count from this save. Keep the cell ranges and
  // retained bytes together so the next edit cannot patch the original value again.
  if (
    value.type === "latexRichPreview" &&
    value.latexFieldEdits &&
    value.attrs?.kind === native.attrs?.kind &&
    typeof native.attrs?.raw === "string" &&
    value.attrs?.raw !== native.attrs.raw
  )
    return {
      ...value,
      attrs: {
        ...value.attrs,
        raw: native.attrs.raw,
        // A caption that just lost its last mark is still being edited in the same field.
        sourceMeta: value.attrs?.sourceMeta?.captionRich
          ? { ...native.attrs.sourceMeta, captionRich: true }
          : native.attrs.sourceMeta,
        cellRanges: native.attrs.cellRanges,
      },
    };
  // An emptied wrapper's piece shows its command as the source nests it, innermost.
  if (
    isLatexEmptyWrapper(value) &&
    isLatexEmptyWrapper(native) &&
    value.attrs?.argument !== native.attrs?.argument
  )
    return { ...value, attrs: { ...value.attrs, argument: native.attrs?.argument } };
  let children: JSONContent[] | undefined;
  value.content?.forEach((child, index) => {
    const adopted = adoptLatexNode(child, native.content?.[index], withPresentation);
    if (adopted === child) return;
    children ??= value.content!.slice();
    children[index] = adopted;
  });
  const ownsListRanges =
    ["bulletList", "orderedList", "listItem"].includes(value.type ?? "") &&
    value.attrs?.sourceMeta !== native.attrs?.sourceMeta;
  // A declaration's or a container's retained source is the saved bytes: the next edit is
  // checked against them.
  const ownsSource =
    (value.type === "latexScientific" ||
      (value.type === "latexRichPreview" &&
        ["documentCommand", "title"].includes(String(value.attrs?.kind)))) &&
    typeof native.attrs?.raw === "string" &&
    value.attrs?.raw !== native.attrs.raw &&
    roundTripSignature(value) === roundTripSignature(native);
  // What a list shows is read from the source with its ranges: an exam kind, counter steps,
  // number visibility and an item's opening, never the value from before the edit. A block read
  // alone does not know the lists around it.
  const presentation = withPresentation ? latexListPresentation(value, native) : null;
  if (!children && !ownsListRanges && !ownsSource && !presentation) return value;
  return {
    ...value,
    ...(ownsListRanges || ownsSource || presentation
      ? {
          attrs: {
            ...value.attrs,
            ...presentation,
            ...(ownsListRanges ? { sourceMeta: native.attrs?.sourceMeta } : {}),
            ...(ownsSource ? { raw: native.attrs?.raw } : {}),
          },
        }
      : {}),
    ...(children ? { content: children } : {}),
  };
}

function adoptLatexVisualContent(
  source: string,
  content: JSONContent,
  parsed = projectLatexVisualDocument(source),
): LatexVisualDocument {
  const adopted = adoptLatexNode(content, parsed.content);
  return {
    ...parsed,
    content: adopted,
    ...(parsed.generated
      ? {
          generated: {
            ...parsed.generated,
            virtual: adoptLatexVisualContent(
              parsed.generated.virtual.source,
              adopted,
              parsed.generated.virtual,
            ),
          },
        }
      : {}),
    blocks: parsed.blocks.map((block, index) => {
      const node = adopted.content?.[index] ?? block.node;
      return node === block.node ? block : { ...block, node, sourceNode: block.node };
    }),
  };
}

function scientificEnvironments(content: readonly JSONContent[]): Set<string> {
  return new Set(
    content
      .flatMap((node) => [
        ...((node.type === "latexRichPreview" && node.attrs?.kind === "scientific") ||
        node.type === "latexScientific"
          ? [String(node.attrs?.environment ?? "")]
          : []),
        ...scientificEnvironments(node.content ?? []),
      ])
      .filter((environment) => SCIENTIFIC_ENVIRONMENTS.has(environment)),
  );
}

function ensureScientificEnvironmentDeclarations(
  source: string,
  environments: ReadonlySet<string>,
  eol: string,
  onPatches?: RecordPatches,
  setupSource = source,
): string {
  if (environments.size === 0) return source;
  const begin = findDelimiter(source, "\\begin{document}", 0);
  if (begin < 0) return source;
  const preamble = maskLatexSource(setupSource.slice(0, latexPreambleEnd(setupSource)), {
    literals: true,
  });
  const declarations: string[] = [];
  const predefined = latexBeamerSetup(
    setupSource.slice(0, latexPreambleEnd(setupSource)),
  ).statements;
  for (const environment of environments) {
    if (environment === "abstract" || predefined.has(environment)) continue;
    const declared = new RegExp(
      `\\\\(?:newtheorem|newenvironment)\\*?\\s*\\{${environment}\\}`,
      "u",
    ).test(preamble);
    if (
      declared ||
      (environment === "proof" &&
        /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{[^{}]*\bamsthm\b[^{}]*\}/u.test(
          preamble,
        ))
    )
      continue;
    if (environment === "proof") {
      declarations.push(
        "\\newenvironment{proof}{\\par\\noindent\\textit{Proof.}\\ }{\\hfill\\rule{0.6em}{0.6em}\\par}",
      );
      continue;
    }
    const label = environment[0]!.toUpperCase() + environment.slice(1);
    declarations.push(`\\newtheorem{${environment}}{${label}}`);
  }
  if (declarations.length === 0) return source;
  const insertion = [`% Scient visual statement environments`, ...declarations, ""].join(eol);
  return withInsertedLines(source, begin, insertion, eol, onPatches);
}

function requiredObjectPackages(nodes: readonly JSONContent[]): Set<string> {
  const packages = new Set<string>();
  for (const node of nodes) {
    // Other pseudocode dialects arrive with their own packages; algorithm would clash with algorithm2e.
    if (node.attrs?.layout?.kind === "algorithm" && !node.attrs.layout.dialect) {
      if (node.attrs.layout.floating !== false) packages.add("algorithm");
      packages.add("algpseudocode");
    }
    if (node.attrs?.layout?.kind === "colorBox") {
      packages.add("tcolorbox");
      packages.add("xcolor");
    }
    if (node.attrs?.layout?.kind === "colorBox" && node.attrs.layout.breakable)
      packages.add("tcolorbox-breakable");
    if (node.attrs?.layout?.kind === "columns") packages.add("multicol");
    if (node.marks?.some((mark) => ["latexColor", "latexBackground"].includes(mark.type)))
      packages.add("xcolor");
    if (node.attrs?.kind === "figure") {
      packages.add("graphicx");
      if (String(node.attrs.figurePlacement ?? "").includes("H")) packages.add("float");
    }
    if (node.attrs?.kind === "table") {
      if (/\\begin\{table\*?\}\[[^\]]*H/u.test(String(node.attrs.raw ?? ""))) packages.add("float");
      if (node.attrs.tableStyle === "booktabs") packages.add("booktabs");
      if (node.attrs.tableKind === "stretch") packages.add("tabularx");
      if (node.attrs.tableKind === "long") packages.add("longtable");
    }
    if (
      node.attrs?.kind === "description" &&
      (node.attrs.descriptionStyle === "nextline" || node.attrs.descriptionLeftMargin)
    )
      packages.add("enumitem");
    // An exam list's start is the class's counter, set in its source.
    if (
      node.type === "orderedList" &&
      !node.attrs?.latexExamList &&
      (node.attrs?.resume === true ||
        Number(node.attrs?.start ?? 1) !== 1 ||
        node.attrs?.latexListOptions)
    )
      packages.add("enumitem");
    if (node.attrs?.kind === "simple" && node.attrs.environment === "alltt") packages.add("alltt");
    if (node.attrs?.kind === "simple" && node.attrs.environment === "lstlisting")
      packages.add("listings");
    if (node.type === "latexInlineCommand") {
      if (node.attrs?.name === "eqref") packages.add("amsmath");
      // \url needs only url, which hyperref also provides; the command map requests it.
      if (["autoref", "href"].includes(String(node.attrs?.name))) packages.add("hyperref");
    }
    requiredObjectPackages(node.content ?? []).forEach((name) => packages.add(name));
  }
  return packages;
}

function ensureMathSymbolDefinitions(
  source: string,
  nextMath: string,
  eol: string,
  onPatches?: RecordPatches,
  setupSource = source,
): string {
  const destination = latexPackageInventory(source);
  const { end } = destination;
  const { preamble } = setupSource === source ? destination : latexPackageInventory(setupSource);
  // wasysym's nointegrals option leaves these variants under private names.
  const definitions = ["varint", "varoint"]
    .filter(
      (name) =>
        new RegExp(`\\\\${name}\\b`, "u").test(nextMath) &&
        !preamble.includes(`\\providecommand{\\${name}}`),
    )
    .map((name) => `\\providecommand{\\${name}}{\\csname wasy@${name.slice(3)}\\endcsname}${eol}`)
    .join("");
  return definitions ? withInsertedLines(source, end, definitions, eol, onPatches) : source;
}

function setPreambleCommandArgument(
  source: string,
  command: string,
  value: string,
  eol: string,
  onPatches?: RecordPatches,
  own?: ReadonlySet<string>,
): string | null {
  // An existing declaration changes where it stands, also in an environment's body.
  const range = latexTitleDeclarations(source, own).get(command);
  if (range)
    return withRecordedPatches(
      source,
      [latexOwnedSourcePatch(source, range.from, range.to, value)],
      onPatches,
    );
  const begin = findDelimiter(source, "\\begin{document}", 0);
  if (begin < 0) return null;
  return replaceOrInsertPreambleLine(
    source,
    new RegExp("(?!)", "u"),
    `\\${command}{${value}}`,
    begin,
    eol,
    onPatches,
  );
}

/** A title block's front matter entries; none for any other node. */
function frontMatterEntries(node: JSONContent | undefined): LatexFrontMatterEntry[] {
  return Array.isArray(node?.attrs?.frontMatter) ? node.attrs.frontMatter : [];
}

/** A single-line control can edit one plain field. Keep compound declarations
 * with their owner, including optional arguments, comments and author notes. */
export function openTitleField(source: string, field: "title" | "author" | "date") {
  const before = titleMetadata(source);
  const entries = before.frontMatter.filter((entry) => entry.name === field);
  const entry = entries[0];
  const piece = entry?.pieces[0];
  if (entries.length > 1 || (entry && (entry.pieces.length !== 1 || !piece?.editable))) return null;
  const value = piece?.text ?? before[field];
  if (value === null || /[\r\n]/u.test(value)) return null;
  return {
    field,
    value,
    edit(current: string, next: string): LatexSourceEdit | null {
      if (current !== source || /[\r\n]/u.test(next)) return null;
      if (value === next) return { source, patches: [] };
      // Retain the spelling of untouched TeX units, including literal curly quotes.
      const { prefix, suffix } = matchingEnds(
        value.length,
        next.length,
        (i, j) => value[i] === next[j],
      );
      const edit = { base: value, same: latexKeptEnds(prefix, suffix, value.length, next.length) };
      const after = entry
        ? {
            ...before,
            frontMatter: before.frontMatter.map((item) =>
              item === entry ? { ...entry, pieces: [{ editable: true, text: next, edit }] } : item,
            ),
          }
        : { ...before, [field]: next };
      const stages: (readonly DocumentSourcePatch[])[] = [];
      const changed = updateTitleMetadata(source, { attrs: before }, { attrs: after }, (patches) =>
        stages.push(patches),
      );
      return changed === null ? null : { source, patches: declarationPatches(source, stages) };
    },
  };
}

function updateTitleMetadata(
  source: string,
  previous: JSONContent,
  node: JSONContent,
  onPatches?: RecordPatches,
  setupSource = "",
): string | null {
  const before = frontMatterEntries(previous);
  const after = frontMatterEntries(node);
  // A field's text is what changes; the input that made it travels with the changed one only.
  const typed = (entry: LatexFrontMatterEntry | undefined) =>
    entry &&
    JSON.stringify({ ...entry, pieces: entry.pieces.map(({ edit: _, ...piece }) => piece) });
  const changedEntries = after.flatMap((entry, at) =>
    typed(entry) === typed(before[at]) ? [] : [at],
  );
  const adds = (["title", "author", "date"] as const).filter(
    (name) => node.attrs?.[name] !== previous.attrs?.[name],
  );
  // Each field publishes alone; a second changed field is stale, and writing it would restore it.
  if (after.length !== before.length || changedEntries.length + adds.length !== 1) return null;
  const own = frontMatterOwnNames(source, setupSource === source ? "" : setupSource);
  const declarations = latexTitleDeclarationList(source, own);
  const patched = (patch: DocumentSourcePatch | null) =>
    patch && withRecordedPatches(source, [patch], onPatches);
  if (changedEntries.length) {
    // One text field of a declaration: its own run of the argument, and nothing else.
    const entry = before[changedEntries[0]!]!;
    const next = after[changedEntries[0]!]!;
    const declaration = declarations.all[entry.index];
    if (
      !declaration ||
      "locked" in declaration ||
      declaration.name !== entry.name ||
      JSON.stringify({ ...next, pieces: null }) !== JSON.stringify({ ...entry, pieces: null })
    )
      return null;
    const setupText = setupSource || source;
    const setupBegin = findDelimiter(setupText, "\\begin{document}", 0);
    const fields = latexFrontMatterFields(
      setupBegin < 0 ? setupText : setupText.slice(0, setupBegin),
    );
    const edit = latexFieldPiecesEdit(
      declaration.value,
      fieldReading(own, fields, declaration.name),
      entry.pieces,
      next.pieces,
    );
    return edit
      ? patched(
          latexOwnedSourcePatch(
            source,
            declaration.from + edit.from,
            declaration.from + edit.to,
            edit.text,
          ),
        )
      : null;
  }
  // A title, author or date the source lacks is added; once declared it is an entry.
  const name = adds[0]!;
  const text = node.attrs?.[name];
  if (
    typeof text !== "string" ||
    typeof previous.attrs?.[name] !== "string" ||
    declarations.unread.has(name) ||
    declarations.all.some((command) => command.name === name)
  )
    return null;
  const eol = sourceLineEnding(source);
  let changed = source;
  const begin = findDelimiter(changed, "\\begin{document}", 0);
  // The legacy note of a former author goes once an author is declared.
  const hidden =
    name === "author" && begin >= 0 ? HIDDEN_AUTHOR_COMMENT.exec(changed.slice(0, begin)) : null;
  if (hidden) {
    const [expected] = hidden;
    const patch = {
      start: hidden.index,
      end: hidden.index + expected.length,
      replacement: "",
      expected,
    };
    changed = withRecordedPatches(changed, [patch], onPatches);
  }
  const value = text
    .split(/\r?\n/u)
    .map((line) => escapeText(line))
    .join(`\\\\${eol}`);
  return setPreambleCommandArgument(changed, name, value, eol, onPatches, own);
}

/**
 * The title block a title, author or date was added to, as the source reads it: the block
 * before with one more entry of that name, printing what was typed. Null for any other change.
 */
/**
 * The title block the source reads after a typed line break was written: the entry it broke
 * now has a field on each side of the break's piece. Null unless that is the only difference.
 */
function brokenTitleBlock(
  typed: JSONContent,
  projected: JSONContent | undefined,
): JSONContent | null {
  const before = frontMatterEntries(typed);
  const after = frontMatterEntries(projected);
  return projected?.attrs?.kind === "title" &&
    after.length === before.length &&
    after.some((entry, index) => entry.pieces.length > before[index]!.pieces.length) &&
    after.every(
      (entry, index) =>
        entry.name === before[index]!.name &&
        (entry.pieces.length === before[index]!.pieces.length ||
          before[index]!.pieces.some((piece) => piece.text.includes("\n") && piece.editable)),
    )
    ? projected
    : null;
}

function addedTitleBlock(
  previous: JSONContent,
  typed: JSONContent,
  projected: JSONContent | undefined,
): JSONContent | null {
  const names = ["title", "author", "date"] as const;
  const name = names.find((key) => typed.attrs?.[key] !== previous.attrs?.[key]);
  const text = name ? typed.attrs?.[name] : null;
  if (
    !name ||
    typeof text !== "string" ||
    projected?.attrs?.kind !== "title" ||
    projected.attrs[name] !== null ||
    names.some((key) => key !== name && projected.attrs?.[key] !== previous.attrs?.[key])
  )
    return null;
  const entries = (node: JSONContent) =>
    frontMatterEntries(node).map(({ index: _index, ...entry }) => entry);
  const before = entries(previous).map((entry) => JSON.stringify(entry));
  const after = entries(projected);
  const at = after.findIndex((entry, index) => JSON.stringify(entry) !== before[index]);
  const entry = after[at];
  return entry?.name === name &&
    after.length === before.length + 1 &&
    after.every(
      (item, index) =>
        index === at || JSON.stringify(item) === before[index < at ? index : index - 1],
    ) &&
    latexFieldPrintedText(entry.pieces) === latexFieldPrintedText([{ text, editable: true }])
    ? projected
    : null;
}

function matchesUnits(units: readonly InlineSourceUnit[] | null, keys: readonly string[]) {
  return units?.length === keys.length && units.every((unit, index) => unit.key === keys[index]);
}

type InlineSourceBlock = Pick<LatexVisualSourceBlock, "node" | "source">;

/** Each trial reads new bytes, with the same inventory of source-owned atoms. */
function inlineMapper(block: InlineSourceBlock) {
  let atoms: Map<string, JSONContent[]> | undefined;
  return (source = block.source, offset = 0, literalSpaces = false) => {
    if (!atoms) {
      atoms = new Map();
      for (const node of matchingNodes(block.node, isLatexLockedAtom, true)) {
        const raw = node.attrs?.raw;
        if (typeof raw === "string") atoms.set(raw, [...(atoms.get(raw) ?? []), node]);
      }
    }
    return inlineSourceUnits(source, { offset, literalSpaces, retainedAtoms: atoms });
  };
}

/**
 * What the editor's own edit left of each changed text block, before and after it: the units it
 * kept, in order. Undefined when a block's edit is not known.
 */
function latexKeptOnly(
  before: readonly JSONContent[],
  after: readonly JSONContent[],
): { before: JSONContent[]; after: JSONContent[] } | undefined {
  if (before.length !== after.length) return undefined;
  const kept = { before: [] as JSONContent[], after: [] as JSONContent[] };
  for (const [index, old] of before.entries()) {
    const next = after[index]!;
    const edit = latexProseEdit(next);
    if (edit?.same.length === 0) return undefined;
    if (edit) {
      if (edit.base !== latexProseEditBase(old.content ?? [])) return undefined;
      const was = inlineEditorUnits(old.content ?? []);
      const now = inlineEditorUnits(next.content ?? []);
      const key = (unit: JSONContent) => latexVisualNodeSignature(latexWithoutWrapperRuns(unit));
      const pairs = latexKeptPairs(edit.same, was.map(key), now.map(key));
      if (!pairs) return undefined;
      kept.before.push({ ...old, content: pairs.map(([at]) => was[at]!) });
      kept.after.push({ ...next, content: pairs.map(([, at]) => now[at]!) });
    } else if (latexVisualNodeSignature(old) === latexVisualNodeSignature(next)) {
      kept.before.push(old);
      kept.after.push(next);
    } else {
      // A container whose text blocks changed: what each kept, inside it.
      const inner =
        old.type === next.type && old.content && next.content
          ? latexKeptOnly(old.content, next.content)
          : undefined;
      if (!inner) return undefined;
      kept.before.push({ ...old, content: inner.before });
      kept.after.push({ ...next, content: inner.after });
    }
  }
  return kept;
}

/**
 * The content a prose edit counts its units in, without its wrappers' numbers: those follow the
 * source, and the editor's copy may still hold the ones before its edit was read again.
 */
const latexProseEditBase = (content: readonly JSONContent[]) =>
  latexVisualNodeSignature({ content: content.map(latexWithoutWrapperRuns) });

function inlineEditorUnits(nodes: readonly JSONContent[]): JSONContent[] {
  return nodes.flatMap((node) =>
    node.type === "text"
      ? Array.from(textGraphemes.segment(node.text ?? ""), ({ segment: text }) => ({
          ...node,
          text,
        }))
      : [node],
  );
}

/** Exact supported prose offsets, retaining authored wrappers and physical whitespace. */
function latexVisualInlineSourceRange(block: LatexVisualSourceBlock, from: number, to: number) {
  if (from < 0 || to < from) return null;
  return latexVisualInlineSourceMapper(block)?.(from, to) ?? null;
}

/** Bind a single immutable paragraph to its spelling once per indexing pass.
 * Do not carry this function across revisions, even when the text looks the same. */
export function latexVisualInlineSourceMapper(block: LatexVisualSourceBlock) {
  if (!["paragraph", "heading"].includes(block.node.type ?? "")) return null;
  const heading = block.node.type === "heading" ? latexHeadingSource(block.source) : null;
  const trimmed = trimSourceRange(block.source, 0, block.source.length);
  const prefix =
    block.node.type === "paragraph"
      ? /^\\noindent\b\s*/u.exec(block.source.slice(trimmed[0]))
      : null;
  const start = heading?.title.from ?? trimmed[0] + (prefix?.[0].length ?? 0);
  const end = heading ? heading.title.to : trimmed[1];
  const keys = inlineEditorUnits(block.node.content ?? []).map(latexVisualNodeSignature);
  // Live typing can retain trailing or repeated spaces that TeX would collapse.
  // Prefer the full spelling when it matches, then the parser's trimmed body.
  const map = inlineMapper(block);
  const match = (from: number, to: number) => {
    const source = block.source.slice(from, to);
    const normal = map(source, from);
    if (matchesUnits(normal, keys)) return normal;
    if (!source.includes("  ")) return null;
    const literal = map(source, from, true);
    return matchesUnits(literal, keys) ? literal : null;
  };
  const units =
    (!heading && !prefix && (start !== 0 || end !== block.source.length)
      ? match(0, block.source.length)
      : null) ?? match(start, end);
  if (!units) return null;
  const matched = units;
  // Part discovery visits inline children in order. Keep the last starting
  // unit so a pass over a mixed paragraph only scans each prefix once.
  let cursor = 0;
  let offset = 0;
  return (from: number, to: number) => {
    if (from < 0 || to < from) return null;
    if (from < offset) {
      cursor = 0;
      offset = 0;
    }
    let position = offset;
    let first: InlineSourceUnit | undefined;
    let last: InlineSourceUnit | undefined;
    for (let i = cursor; i < matched.length; i++) {
      const unit = matched[i]!;
      const start = position;
      position += unit.node.type === "text" ? (unit.node.text?.length ?? 0) : 1;
      if (position <= from) {
        cursor = i + 1;
        offset = position;
        continue;
      }
      if (from === to ? start > from : start >= to) break;
      first ??= unit;
      last = unit;
    }
    return first && last ? { from: block.from + first.from, to: block.from + last.to } : null;
  };
}

/** Map model positions through authored containers, rather than matching repeated text. */
export function latexVisualNodeSourceRange(
  block: LatexVisualSourceBlock,
  from: number,
  to: number,
  setup: LatexVisualSetup,
  depth = 0,
): { from: number; to: number; precise: boolean } | null {
  if (depth >= 32) return null;
  if (["paragraph", "heading"].includes(block.node.type ?? "")) {
    const range = latexVisualInlineSourceRange(block, Math.max(0, from - 1), Math.max(0, to - 1));
    return range ? { ...range, precise: true } : null;
  }
  const size = (node: JSONContent): number =>
    node.type === "text"
      ? (node.text?.length ?? 0)
      : node.content || ["paragraph", "heading"].includes(node.type ?? "")
        ? 2 + (node.content ?? []).reduce((total, child) => total + size(child), 0)
        : 1;
  const children = block.node.content ?? [];
  const mapBody = (bodyFrom: number, bodyTo: number, nodes: readonly JSONContent[], at: number) => {
    const projected = projectLatexVisualDocument(
      block.source.slice(bodyFrom, bodyTo),
      depth + 1,
      setup,
    );
    if (
      projected.blocks.length !== nodes.length ||
      nodes.some(
        (node, index) =>
          latexVisualNodeSignature(node) !==
          latexVisualNodeSignature(projected.blocks[index]!.node),
      )
    )
      return null;
    for (const [index, node] of nodes.entries()) {
      const end = at + size(node);
      if (from < end && to > at) {
        const child = projected.blocks[index]!;
        const owned = {
          ...child,
          from: block.from + bodyFrom + child.from,
          to: block.from + bodyFrom + child.to,
        };
        return (
          latexVisualNodeSourceRange(
            owned,
            Math.max(0, from - at),
            Math.min(size(node), to - at),
            setup,
            depth + 1,
          ) ?? { from: owned.from, to: owned.to, precise: false }
        );
      }
      at = end;
    }
    return null;
  };
  if (isListNode(block.node)) {
    const ranges: { from: number; to: number }[] = [];
    const parsed = parseList(block.source, depth, setup, ranges);
    if (!parsed || latexVisualNodeSignature(parsed) !== latexVisualNodeSignature(block.node))
      return null;
    let at = 1;
    for (const [index, item] of children.entries()) {
      const end = at + size(item);
      if (from < end && to > at) {
        const range = ranges[index]!;
        return mapBody(range.from, range.to, item.content ?? [], at + 1);
      }
      at = end;
    }
    return null;
  }
  if (block.node.type === "blockquote") return mapBody(13, block.source.length - 11, children, 1);
  if (block.node.attrs?.kind === "abstract" || block.node.attrs?.environment === "abstract") {
    const opening = /^\\begin\{abstract\}/u.exec(block.source);
    const ending = block.source.lastIndexOf("\\end{abstract}");
    if (opening && ending >= opening[0].length)
      return mapBody(opening[0].length, ending, children, 1);
  }
  if (block.node.type !== "latexScientific") return null;
  const kind = block.node.attrs?.layout?.kind;
  if (kind === "macroLayout") {
    const template = readMacroLayout(block.source, setup);
    if (!template || template.fields.length !== children.length) return null;
    let at = 1;
    for (const [index, child] of children.entries()) {
      const end = at + size(child);
      if (from < end && to > at) {
        const { range } = template.fields[index]!;
        return mapBody(range.from, range.to, child.content ?? [], at + 1);
      }
      at = end;
    }
    return null;
  }
  if (kind === "sourceColumns") return mapBody(0, block.source.length, children, 1);
  const scientific = !kind ? scientificSourceRanges(block.source, setup) : null;
  const content = ["contentGroup", "fullWidthTitle", "macroHeading", "contentFloat"].includes(
    String(kind),
  )
    ? (latexContentHeading(block.source, setup.contentHeadings) ??
      latexContentWrapper(block.source) ??
      latexContentFloat(block.source))
    : null;
  const box = kind === "colorBox" ? latexColorBoxOpening(block.source) : null;
  const frame = kind === "framedFigure" ? latexFramedFigureOpening(block.source) : null;
  const basic = kind === "basicBox" ? latexBasicBoxOpening(block.source) : null;
  if (scientific || content || box || frame || basic) {
    const range = scientific ?? content ?? box ?? frame ?? basic!;
    return mapBody(range.from, range.to, children, 1);
  }
  const range = pageLayoutBody(block.source, setup);
  return range ? mapBody(range.from, range.to, children, 1) : null;
}

/** Match a run of authored units, closing and reopening only wrappers that change.
 * A split keeps comments inside the same part. A join checks each token's owner. */
function authoredRun<Unit extends InlineSourceUnit>(
  units: readonly Unit[],
  keys: readonly string[],
  at: number,
  sourceOf: (unit: Unit, index: number) => string | null,
  keepComments = false,
) {
  let value = "";
  let wrappers: readonly string[] = [];
  let previousTo: number | null = null;
  for (const key of keys) {
    // Enter consumes boundary whitespace, which must not migrate into a wrapper.
    while (
      units[at]?.key !== key &&
      units[at]?.node.type === "text" &&
      /^\s+$/u.test(units[at]!.node.text ?? "")
    )
      at++;
    const unit = units[at];
    if (!unit || unit.key !== key) return null;
    const source = sourceOf(unit, at++);
    if (source === null) return null;
    let shared = 0;
    while (
      shared < wrappers.length &&
      shared < unit.wrappers.length &&
      wrappers[shared] === unit.wrappers[shared]
    )
      shared++;
    if (
      keepComments &&
      previousTo !== null &&
      shared === wrappers.length &&
      shared === unit.wrappers.length
    ) {
      const between = source.slice(previousTo, unit.from);
      if (/^(?:\s|%[^\r\n]*)*%[^\r\n]*(?:\s|%[^\r\n]*)*$/u.test(between)) value += between;
    }
    value +=
      "}".repeat(wrappers.length - shared) +
      unit.wrappers.slice(shared).join("") +
      source.slice(unit.from, unit.to);
    wrappers = unit.wrappers;
    previousTo = unit.to;
  }
  return { at, value: value + "}".repeat(wrappers.length) };
}

/** A paragraph split keeps each surviving token's original TeX spelling. */
function splitParagraphSource(
  block: LatexVisualSourceBlock,
  next: readonly JSONContent[],
  live: JSONContent = block.node,
): string[] | null {
  if (
    block.node.type !== "paragraph" ||
    next.length < 2 ||
    next.some((node) => node.type !== "paragraph")
  )
    return null;
  const map = inlineMapper(block);
  let units = map();
  if (!units) return null;
  // A typed second space can be a separate caret stop. Use literal offsets only when
  // they match the live paragraph. Authored runs otherwise stay one indivisible space.
  if (block.source.includes("  ")) {
    const previous = inlineEditorUnits(live.content ?? []);
    if (previous.length > units.length) {
      const literal = map(block.source, 0, true);
      if (
        literal?.length === previous.length &&
        literal.every((unit, i) => unit.key === latexVisualNodeSignature(previous[i]!))
      )
        units = literal;
    }
  }
  const parts = next.map((node) =>
    inlineEditorUnits(node.content ?? []).map(latexVisualNodeSignature),
  );
  const spliced = latexParagraphSplice(block.source, units, parts);
  if (spliced) return spliced;
  let at = 0;
  const results: string[] = [];
  for (const keys of parts) {
    const part = authoredRun(units, keys, at, () => block.source, true);
    if (!part) return null;
    results.push(part.value || "\\par");
    at = part.at;
  }
  if (
    units
      .slice(at)
      .some((unit) => unit.node.type !== "text" || !/^\s*$/u.test(unit.node.text ?? ""))
  )
    return null;
  return results;
}

/**
 * Paragraphs joined with no other change keep their bytes and the spacing between them, less
 * the paragraph break: the blank line a split wrote, or else all of it.
 */
function exactlyJoinedParagraphs(
  source: string,
  blocks: readonly LatexVisualSourceBlock[],
  next: JSONContent,
  setup: LatexVisualSetup,
): string | null {
  const units = (nodes: readonly JSONContent[]) =>
    inlineEditorUnits(nodes).map(latexVisualNodeSignature).join("\u0000");
  const left = blocks.flatMap((block) => block.node.content ?? []);
  const right = next.content ?? [];
  // Plain joins have no mark boundaries. Avoid serializing every grapheme twice.
  const plain = (node: JSONContent) => node.type === "text" && !node.marks?.length;
  if (left.every(plain) && right.every(plain)) {
    if (left.map((n) => n.text).join("") !== right.map((n) => n.text).join("")) return null;
  } else if (units(left) !== units(right)) return null;
  const reads = (node: JSONContent | null) =>
    roundTripSignature({ type: "paragraph", content: node?.content ?? [] });
  for (const keep of [
    (gap: string) => gap.replace(/\r?\n[\t ]*\r?\n/u, ""),
    // A split after a line end kept it as the first of the blank line.
    (gap: string) => gap.replace(/(\r?\n)[\t ]*\r?\n/u, "$1"),
    () => "",
  ]) {
    const value = blocks
      .map(
        (block, index) =>
          (index ? keep(source.slice(blocks[index - 1]!.to, block.from)) : "") + block.source,
      )
      .join("");
    if (reads(classifyBlock(value, 0, setup)) === reads(next)) return value;
  }
  return null;
}

function authoredListParagraphs(
  blocks: readonly LatexVisualSourceBlock[],
): LatexVisualSourceBlock[] {
  return blocks.flatMap((block) => {
    if (block.node.type === "paragraph") return [block];
    const meta = block.node.attrs?.sourceMeta as LatexListSource | undefined;
    return meta?.items ? authoredListParagraphs(meta.items.flatMap((item) => item.blocks)) : [];
  });
}

/** A join or lift can draw from several paragraphs. Map them once, on demand,
 * and claim each source unit at most once during this container's edit. */
function listParagraphWriter(blocks: readonly LatexVisualSourceBlock[]) {
  const claimed = new Set<number>();
  const read = () =>
    blocks.flatMap((block) => (inlineMapper(block)() ?? []).map((unit) => ({ ...unit, block })));
  let units: ReturnType<typeof read> | undefined;
  return (
    next: JSONContent,
    join?: {
      own: readonly LatexVisualSourceBlock[];
      gone: ReadonlySet<LatexVisualSourceBlock>;
    },
  ): string | null => {
    if (next.type !== "paragraph") return null;
    const keys = inlineEditorUnits(next.content ?? []).map(latexVisualNodeSignature);
    if (!keys.length) return join ? null : "\\par";
    units ??= read();
    for (let start = 0; start < units.length; start++) {
      if (units[start]!.key !== keys[0] || claimed.has(start)) continue;
      const run = authoredRun(units, keys, start, ({ block }, index) => {
        if (claimed.has(index) || (join && !join.own.includes(block) && !join.gone.has(block)))
          return null;
        return block.source;
      });
      // A join takes at least one token from an item no longer in the list.
      if (!run || (join && !units.slice(start, run.at).some((unit) => join.gone.has(unit.block))))
        continue;
      for (let index = start; index < run.at; index++) claimed.add(index);
      return run.value;
    }
    return null;
  };
}

/**
 * A copied or pasted heading from its authored source (short title, label
 * separator), patched to the heading as shown; null when that cannot be proved.
 */
function latexAuthoredHeadingSource(node: JSONContent): string | null {
  const source = node.attrs?.latexSource;
  if (typeof source !== "string") return serializeLatexVisualBlock(node);
  const authored = parseHeading(source);
  if (!authored) return null;
  return minimallyPatchedBlock({ source, node: authored }, node);
}

/**
 * The authored bytes of an exam item moved in whole from another list, with its command as this
 * list writes it (`\part` as `\question`); null when the item changed or this list has no
 * such item.
 */
function examItemMovedWhole(
  authored: string,
  environment: string,
  item: JSONContent,
  eol: string,
): string | null {
  const command = /^\\[A-Za-z]+/u.exec(authored)?.[0];
  const written = command ? latexExamOpeningIn(command, environment) : null;
  if (written === null) return null;
  return itemReadsAs(written + authored.slice(command!.length), environment, item, eol);
}

/** `source`, when it is one item of `environment` that reads as `item`. */
function itemReadsAs(source: string, environment: string, item: JSONContent, eol: string) {
  const raw = `\\begin{${environment}}${eol}${source}\\end{${environment}}`;
  const read = parseList(raw, 0, visualSetup(raw))?.content;
  return read?.length === 1 && latexVisualNodeSignature(read[0]!) === latexVisualNodeSignature(item)
    ? source
    : null;
}

/**
 * A new item's `\item `, or an authored item's own opening bytes as they stand (overlay, marker
 * and the spaces after included). An exam list's new item gets its own command (`\question `);
 * a marker has no place there.
 */
function authoredItemPrefix(item: JSONContent, environment: string): string | null {
  const marker = item.attrs?.sourceMeta?.itemSource;
  const exam = latexExamItemCommand(environment);
  // An exam item keeps its own opening, as this list writes it.
  const opening: unknown = item.attrs?.latexExamItem?.opening;
  if (exam && typeof opening === "string") {
    const written = latexExamOpeningIn(opening, environment);
    return written === null || typeof marker === "string" ? null : `${written} `;
  }
  if (exam) return typeof marker === "string" ? null : `${exam} `;
  const authored: unknown = item.attrs?.sourceMeta?.source;
  if (typeof authored !== "string") return typeof marker === "string" ? null : "\\item ";
  const own = itemOpening(authored, 0);
  return own && own !== "unread" ? authored.slice(0, own.length) : null;
}

/** Retain surviving list children and item separators; only newly authored structure is canonical. */
function serializeLosslessList(
  node: JSONContent,
  original?: JSONContent,
  onPatches?: RecordPatches,
  setup?: LatexVisualSetup,
  proof?: LatexItemProof,
): string | null {
  const meta = (original?.attrs?.sourceMeta ?? node.attrs?.sourceMeta) as
    | LatexListSource
    | undefined;
  if (!meta?.items || typeof meta.raw !== "string") return null;
  const listOrigins = latexInnerOrigins(node);
  // An exam list keeps its environment; it has no numbering options to change. A start the
  // editor gives it (a lift keeping later numbers) is the class's counter, set before the first
  // item.
  const exam = latexExamItemCommand(meta.environment) !== null;
  const start = Number(node.attrs?.start ?? 1);
  const examStart = exam ? start : 1;
  if (
    exam &&
    (node.type !== "orderedList" || node.attrs?.latexListOptions || node.attrs?.resume === true)
  )
    return null;
  const environment = exam
    ? meta.environment
    : node.type === "bulletList"
      ? "itemize"
      : "enumerate";
  const options = listOpeningOptions(node, environment, start);
  if (options === null) return null;
  const oldItems =
    original?.content ?? parseList(meta.raw, 0, visualSetup(meta.raw))?.content ?? [];
  const authoredParagraphs = authoredListParagraphs(meta.items.flatMap((owner) => owner.blocks));
  const joinedParagraph = listParagraphWriter(authoredParagraphs);
  const used = new Set<number>();
  const eol = sourceLineEnding(meta.raw);
  const values: string[] = [];
  const itemOwners: number[] = [];
  const splitValues = new Map<
    number,
    { text: string; last: boolean; owner: LatexListItemSource }
  >();
  // Items kept whole by Enter at their end.
  const keptWhole = new Set<number>();
  // Earlier parts end at the indentation before the next item.
  const splitEnd = (end: string) => {
    const indent = end.slice(end.lastIndexOf("\n") + 1);
    return end.includes("\n") && !indent.trim() ? eol + indent : eol;
  };
  // An item belongs to a range by its offset and authored bytes: offsets count
  // from each list's start, so an item moved in from another list can share one.
  const owns = (item: JSONContent, range: LatexListItemSource) =>
    item.attrs?.sourceMeta?.from === range.from &&
    item.attrs.sourceMeta.source === meta.raw.slice(range.from, range.to);
  const sameOrigin = (item: JSONContent, other: JSONContent) =>
    other.attrs?.sourceMeta?.from === item.attrs?.sourceMeta?.from &&
    other.attrs?.sourceMeta?.source === item.attrs?.sourceMeta?.source;
  const byOffset = new Map<number, number[]>();
  const descendantsByOwner = meta.items.map((range, index) => {
    const bucket = byOffset.get(range.from) ?? [];
    bucket.push(index);
    byOffset.set(range.from, bucket);
    return [] as { item: JSONContent; index: number }[];
  });
  const owners = (node.content ?? []).map((item, index) => {
    const matches = (byOffset.get(item.attrs?.sourceMeta?.from ?? -1) ?? []).filter((at) =>
      owns(item, meta.items[at]!),
    );
    for (const at of matches) descendantsByOwner[at]!.push({ item, index });
    return matches;
  });
  // Only items with no surviving descendant can supply a join.
  const gone = new Set(
    meta.items.flatMap((range, index) =>
      descendantsByOwner[index]!.length ? [] : authoredListParagraphs(range.blocks),
    ),
  );
  // The parts of a split item of several blocks: each keeps its blocks with their gaps.
  const parts = new Map<
    number,
    { body: string; first: number; range: LatexListItemSource; last: boolean }
  >();
  for (const [ownerIndex, range] of meta.items.entries()) {
    const descendants = descendantsByOwner[ownerIndex]!;
    if (!exam && descendants.length > 1 && range.blocks.length > 1) {
      const bodies = latexSplitBodies(
        meta.raw.slice(range.bodyFrom, range.bodyTo),
        range.blocks,
        descendants.map(({ item }) => item.content?.length ?? 0),
      );
      descendants.forEach(({ index }, at) => {
        if (bodies)
          parts.set(index, { ...bodies[at]!, range, last: at === descendants.length - 1 });
      });
      if (bodies) continue;
    }
    if (
      descendants.length < 2 ||
      range.blocks.length !== 1 ||
      descendants.some(
        ({ item }) => item.content?.length !== 1 || item.content[0]?.type !== "paragraph",
      )
    )
      continue;
    // Enter at the end of the item keeps it whole, comments included: the new items follow it.
    if (
      latexVisualNodeSignature(descendants[0]!.item.content![0]!) ===
      latexVisualNodeSignature(range.blocks[0]!.node)
    ) {
      keptWhole.add(descendants[0]!.index);
      continue;
    }
    // A comment after the item's text stays once, after the last part; any other comment
    // cannot be placed by a split, so it is refused rather than moved.
    const block = range.blocks[0]!;
    const trail = latexTrailingComment(block.source);
    const commented = hasLatexComment(meta.raw.slice(range.bodyFrom, range.bodyTo));
    if (commented && trail === null) return null;
    const split = splitParagraphSource(
      trail ? { ...block, source: block.source.slice(0, -trail.length) } : block,
      descendants.map(({ item }) => item.content![0]!),
      oldItems[ownerIndex]?.content?.[0],
    );
    if (!split && commented) return null;
    if (split)
      descendants.forEach(({ index }, at) => {
        const last = at === descendants.length - 1;
        const owner = meta.items[byOffset.get(range.from)![0]!]!;
        splitValues.set(index, { text: split[at]! + (last ? (trail ?? "") : ""), last, owner });
      });
  }
  for (const [index, item] of (node.content ?? []).entries()) {
    let oldIndex = owners[index]!.find((at) => !used.has(at)) ?? -1;
    // An item without source metadata can still have an origin in the transaction.
    const authored: unknown = item.attrs?.sourceMeta?.source;
    const mapped = listOrigins?.place[index];
    if (oldIndex < 0 && typeof authored !== "string" && mapped != null && !used.has(mapped))
      oldIndex = mapped;
    if (
      oldIndex < 0 &&
      typeof authored !== "string" &&
      !exam &&
      !proof &&
      oldItems.length === node.content?.length &&
      !used.has(index)
    )
      oldIndex = index;
    const range = meta.items[oldIndex];
    if (range) used.add(oldIndex);
    itemOwners.push(oldIndex);
    // After Enter, the live paragraph may end in a single space that was a tab, a run of
    // spaces or a line break in the accepted source. An unchanged item keeps all its bytes.
    if (
      range &&
      (keptWhole.has(index) ||
        (index === oldIndex &&
          oldItems[index] &&
          latexVisualNodeSignature(oldItems[index]) === latexVisualNodeSignature(item)))
    ) {
      values.push(meta.raw.slice(range.from, range.to));
      continue;
    }
    const copied =
      !range && (node.content ?? []).some((other) => other !== item && sameOrigin(item, other));
    // An item moved in from another list keeps its own opening. A copy (a split) is a new item
    // beside the part that keeps the source's place; with no such part, which one keeps a marker
    // or an overlay is not known.
    // An equal origin has exactly the same candidate owners.
    const kept = copied && owners[index]!.length > 0;
    if (
      copied &&
      (typeof item.attrs?.sourceMeta?.itemSource === "string" ||
        (!exam &&
          !kept &&
          !/^\\item(?![A-Za-z])\s*$/u.test(authoredItemPrefix(item, meta.environment) ?? "")))
    )
      return null;
    // An exam item moved in whole keeps its bytes; only its command changes with the level.
    if (exam && !range && typeof authored === "string") {
      const kept = examItemMovedWhole(authored, meta.environment, item, eol);
      if (kept !== null) {
        values.push(kept);
        continue;
      }
    }
    // An exam item's points, title or correct choice cannot be written as another item.
    if (
      !range &&
      !copied &&
      typeof authored === "string" &&
      !latexExamItemMovesPlainly(authored) &&
      typeof item.attrs?.latexExamItem?.opening !== "string"
    )
      return null;
    // An unchanged item moved in whole keeps its authored bytes.
    if (!exam && !range && !copied && typeof authored === "string") {
      const kept = itemReadsAs(authored, "itemize", item, eol);
      if (kept !== null) {
        values.push(kept);
        continue;
      }
    }
    const split = splitValues.get(index);
    if (split !== undefined) {
      const { owner, text, last } = split;
      const opening = range
        ? meta.raw.slice(range.from, range.bodyFrom)
        : authoredItemPrefix({}, meta.environment);
      if (opening === null) return null;
      // The item's end (its own-line comments and line break) follows its last part only;
      // an earlier part ends with the line break and the indentation before the next item.
      const end = meta.raw.slice(owner.bodyTo, owner.to);
      const suffix = last ? ownTrailingSpaces(text, end) : splitEnd(end);
      values.push(opening + text + suffix);
      continue;
    }
    const oldChildren = oldItems[oldIndex]?.content ?? [];
    // An item's body is a container like any other: its blocks change by the same plan.
    const part = parts.get(index);
    const owner = part?.range ?? (exam ? undefined : range);
    // The item's blocks are told apart by the edit's positions, a part's by its own share.
    const own =
      listOrigins?.place[index] === meta.items.indexOf((owner ?? range)!)
        ? (listOrigins.inner[index] ?? null)
        : null;
    if (owner) {
      const itemSetup = setup ?? visualSetup(meta.raw);
      const read = (text: string) => projectLatexItemBody(text, 0, itemSetup, meta.environment);
      const body = part?.body ?? meta.raw.slice(owner.bodyFrom, owner.bodyTo);
      const projected = read(body);
      const opening =
        owner === range
          ? meta.raw.slice(owner.from, owner.bodyFrom)
          : authoredItemPrefix(item, meta.environment);
      // An earlier part ends with the line break and the indentation before the next item.
      const end = meta.raw.slice(owner.bodyTo, owner.to);
      const closing = part && !part.last ? splitEnd(end) : end;
      const slot = projected.blocks[0] === LATEX_ITEM_SLOT && part?.first ? 1 : 0;
      const origins =
        own && part
          ? {
              ...own,
              at: own.at.map((at) =>
                at === null || at < part.first ? null : at - part.first + slot,
              ),
            }
          : own;
      // Positional patches can turn a break moved into the first slot into a blank
      // line, or leave a break's comment behind. Use the child writer below instead.
      const movedBreak =
        !part &&
        origins?.at.length === projected.blocks.length &&
        origins.at.some((old, at) => {
          if (old === null || old === at) return false;
          const block = projected.blocks[old];
          return (
            block &&
            /^\\par(?:\{\})?$/u.test(block.source) &&
            (at === 0 || /^[ \t]*%/u.test(body.slice(block.to)))
          );
        });
      const changed =
        !movedBreak &&
        opening !== null &&
        (part ||
          latexVisualNodeSignature({ type: "doc", content: oldChildren }) ===
            latexVisualNodeSignature(projected.content))
          ? applyLatexVisualDocumentChange(
              body,
              projected,
              { type: "doc", content: item.content ?? [] },
              { allowRootUpdates: false, read, after: closing, origins },
            )
          : null;
      if (changed) {
        values.push(opening + changed.source + closing);
        continue;
      }
      if (part) return null;
    }
    const children: string[] = [];
    const childOrigins = own?.at.length === item.content?.length ? own : null;
    const usedChildren = new Set<number>();
    const bound: number[] = [];
    for (const [childIndex, child] of (item.content ?? []).entries()) {
      const origin = childOrigins
        ? (childOrigins.at[childIndex] ?? childOrigins.place[childIndex] ?? -1)
        : oldChildren.length === item.content?.length
          ? childIndex
          : oldChildren.indexOf(child);
      const before = usedChildren.has(origin) ? -1 : origin;
      const block = range?.blocks[before];
      if (block) usedChildren.add(before);
      bound.push(block ? before : -1);
      const display = block ? patchedDisplayMathBody(block, child) : undefined;
      // After a split, the accepted child may include a leading space that
      // the parser counts in the item opener. A metadata repair must not
      // write it again and invalidate the source inverse for Undo.
      const accepted = childOrigins?.at[childIndex] === before ? oldChildren[before] : undefined;
      const unchanged =
        block &&
        latexVisualNodeSignature(accepted ?? block.node) === latexVisualNodeSignature(child);
      // Text typed on an item's empty first line goes on a line of its own.
      const lead =
        block?.id === ITEM_LEAD.id && !unchanged ? serializeLatexVisualBlock(child) : null;
      const value =
        lead !== null
          ? `${lead}${eol}`
          : unchanged
            ? block.source
            : display !== undefined
              ? display
              : block && isListNode(child)
                ? serializeLosslessList(
                    child,
                    oldChildren[before]?.attrs?.sourceMeta?.raw === block.source
                      ? oldChildren[before]
                      : block.node,
                    undefined,
                    setup,
                    proof,
                  )
                : // Typed text changes its own paragraph: another item's equal text is
                  // never its source, unless that item was joined into this one.
                  (joinedParagraph(
                    child,
                    block ? { own: authoredListParagraphs(range!.blocks), gone } : undefined,
                  ) ??
                  (block
                    ? patchedChildBlock(block, child, setup)
                    : serializeLatexVisualBlock(child)));
      if (value === null) return null;
      const previousBlock = range?.blocks[before - 1];
      // After a removed or before a new paragraph, the gap before a kept one stays as written.
      const after = bound.slice(0, -1).findLast((at) => at >= 0) ?? -1;
      const gap =
        children.length &&
        block &&
        previousBlock &&
        (before === childIndex || (after >= 0 && after < before))
          ? meta.raw.slice(range!.bodyFrom + previousBlock.to, range!.bodyFrom + block.from)
          : children.length
            ? eol + eol
            : "";
      children.push(gap + value);
    }
    const prefix =
      range && proof?.edited.has(range) && exam
        ? authoredItemPrefix(item, meta.environment)
        : range
          ? meta.raw.slice(range.from, range.bodyFrom)
          : authoredItemPrefix(copied ? {} : item, meta.environment);
    if (prefix === null) return null;
    // The spaces after an item's text are its suffix's; live text that ends with them writes
    // them itself, and the suffix keeps only what follows.
    const written = children.join("");
    const suffix = ownTrailingSpaces(written, range ? meta.raw.slice(range.bodyTo, range.to) : eol);
    // A comment before the item's first child or after its last stays there
    // while that child does; otherwise nothing shows where it belongs.
    const blocks = range?.blocks ?? [];
    const edge = (from: number, to: number, kept: boolean) => {
      const text = range ? meta.raw.slice(range.bodyFrom + from, range.bodyFrom + to) : "";
      return kept ? text : text.trim() ? null : "";
    };
    const leading = edge(0, blocks[0]?.from ?? 0, blocks.length > 0 && bound[0] === 0);
    const trailing = edge(
      blocks.at(-1)?.to ?? 0,
      range ? range.bodyTo - range.bodyFrom : 0,
      blocks.length > 0 && bound.at(-1) === blocks.length - 1,
    );
    if (leading === null || trailing === null) return null;
    values.push(prefix + leading + written + trailing + suffix);
  }
  if (!proof) {
    // Detached writer inputs may reorder whole items. A changed marked item out of
    // order has no transaction proving which part of it is still its own.
    let lastOwner = -1;
    for (const [index, owner] of itemOwners.entries()) {
      if (owner < 0) continue;
      const item = node.content![index]!;
      if (
        owner < lastOwner &&
        latexItemOpener(item) !== null &&
        latexVisualNodeSignature(item) !== latexVisualNodeSignature(oldItems[owner]!)
      )
        return null;
      lastOwner = owner;
    }
    // A join takes the joined item's text into the one before it, never its title, points, bonus
    // or correct mark: such a join is refused. Deleting the whole item leaves that one as it was.
    // An item is known by its place in this list's source and its bytes, never by equal text: an
    // identical item elsewhere is not the one that moved.
    const movedItems = new Set<string>();
    const collectMoved = (child: JSONContent) => {
      if (child.type === "listItem")
        movedItems.add(`${child.attrs?.sourceMeta?.from}:${child.attrs?.sourceMeta?.source}`);
      child.content?.forEach(collectMoved);
    };
    if (exam) collectMoved(node);
    for (const [at, range] of exam ? meta.items.entries() : []) {
      if (
        used.has(at) ||
        latexExamItemMovesPlainly(meta.raw.slice(range.from, range.bodyFrom)) ||
        // An item moved a level down, into the item before it, is not joined to it.
        movedItems.has(`${range.from}:${meta.raw.slice(range.from, range.to)}`)
      )
        continue;
      let previous = at - 1;
      while (previous >= 0 && !used.has(previous)) previous--;
      const index = itemOwners.indexOf(previous);
      if (
        index >= 0 &&
        latexVisualNodeSignature(node.content![index]!) !==
          latexVisualNodeSignature(oldItems[previous]!)
      )
        return null;
    }
  }
  const optionRange = optionalArgumentRange(meta.raw, `\\begin{${meta.environment}}`.length);
  const originalOptions = parseLatexListOptions(optionRange?.source ?? "");
  const unchangedOpening =
    environment === meta.environment &&
    originalOptions?.start === start &&
    originalOptions?.resume === (node.attrs?.resume === true) &&
    originalOptions?.label ===
      parseLatexListOptions(String(node.attrs?.latexListOptions ?? ""))?.label;
  // Changed numbering replaces only the option text; the opening's gaps stay.
  const nameEnd = `\\begin{${meta.environment}}`.length;
  const opening = unchangedOpening
    ? meta.raw.slice(0, meta.bodyFrom)
    : environment !== meta.environment
      ? `\\begin{${environment}}${options}`
      : optionRange && options
        ? meta.raw.slice(0, optionRange.from) +
          options.slice(1, -1) +
          meta.raw.slice(optionRange.to, meta.bodyFrom)
        : optionRange
          ? meta.raw.slice(0, optionRange.from - 1) + meta.raw.slice(optionRange.end, meta.bodyFrom)
          : meta.raw.slice(0, nameEnd) + options + meta.raw.slice(nameEnd, meta.bodyFrom);
  const first = meta.items[0];
  const lead = first ? meta.raw.slice(meta.bodyFrom, first.from) : eol;
  // What stands before the first item is written once: a list split off below the one that
  // keeps it has no lead of its own.
  let leading = node.attrs?.latexListLead == null && lead.trim() ? eol : lead;
  if (examStart !== 1) {
    if (leading.trim()) return null;
    const counter = latexExamListCounter(meta.environment as LatexExamListKind).name;
    leading = `${eol}\\setcounter{${counter}}{${examStart - 1}}${eol}`;
  }
  const tail =
    environment === meta.environment ? meta.raw.slice(meta.close) : `\\end{${environment}}`;
  if (
    onPatches &&
    itemOwners.length === meta.items.length &&
    itemOwners.every((owner, index) => owner === index)
  ) {
    const patches: DocumentSourcePatch[] = [];
    for (const [from, to, value] of [
      [0, meta.bodyFrom, opening],
      ...meta.items.map((range, index) => [range.from, range.to, values[index]!]),
      [meta.close, meta.raw.length, tail],
    ] as [number, number, string][]) {
      const patch = latexOwnedSourcePatch(meta.raw, from, to, value);
      if (patch) patches.push(patch);
    }
    onPatches(patches);
  }
  return opening + leading + values.join("") + tail;
}

/** Blocks whose label, marker or wrapper exists only in their own source. */
const SOURCE_WRAPPERS = new Set(["heading", "blockquote", "bulletList", "orderedList"]);

function isListNode(node: JSONContent | undefined): boolean {
  return node?.type === "bulletList" || node?.type === "orderedList";
}

/**
 * Prose whose source the serializer would not write back byte for byte: written anew, its
 * untouched comments, spaces and commands would change.
 */
function respellsProse(block: InlineSourceBlock) {
  if (!["paragraph", ...SOURCE_WRAPPERS].includes(block.node.type ?? "")) return false;
  const eol = sourceLineEnding(block.source);
  return serializeLatexVisualBlock(block.node)?.replace(/\r?\n/gu, eol) !== block.source;
}

/** A prose block whose rewrite would spell its legacy `{\\bf …}` groups anew. */
function modernizesLegacyFonts(block: { readonly node: JSONContent; readonly source: string }) {
  return (
    ["paragraph", "heading"].includes(block.node.type ?? "") &&
    containsLatexLegacyFontSwitch(block.source)
  );
}

/** The whitespace at a field source's edges, which its field shows as nothing. */
function latexInlineFieldEdges(source: string): LatexInlineFieldEdges {
  return sourceEdges(source);
}

interface LatexInlineFieldEdges {
  readonly lead: string;
  readonly trail: string;
}

/**
 * The whitespace at a field source's edges stays as written; only the text between is
 * patched. Undefined when there is none. `hidden` is what the field's shown source hid:
 * `next` never shows it, and spaces typed since are text. Without it, `next` shows each
 * source edge as one space.
 */
function edgeSpacePatch(
  source: string,
  next: readonly JSONContent[],
  patch: (core: string, content: JSONContent[]) => string | null,
  hidden?: LatexInlineFieldEdges,
): string | null | undefined {
  let { lead, trail } = hidden ?? sourceEdges(source);
  // Without `hidden`, an edge shows as one space: once text is typed beyond it, it is text.
  if (!hidden) {
    const first = next[0];
    const end = next.at(-1);
    const shows = (node: JSONContent | undefined, edge: (text: string) => boolean) =>
      node?.type === "text" && !node.marks?.length && edge(node.text ?? "");
    if (!shows(first, (text) => text.startsWith(" "))) lead = "";
    if (!shows(end, (text) => text.endsWith(" "))) trail = "";
  }
  if (!lead && !trail) return undefined;
  if (
    lead.length + trail.length > source.length ||
    !source.startsWith(lead) ||
    !source.endsWith(trail)
  )
    return null;
  const core = patch(
    source.slice(lead.length, source.length - trail.length),
    hidden ? [...next] : withoutEdgeSpaces(next, Boolean(lead), Boolean(trail)),
  );
  return core === null ? null : lead + core + trail;
}

function patchLatexInlineSource(
  source: string,
  edited: JSONContent,
  hidden?: LatexInlineFieldEdges,
): string | null {
  // Wrappers are numbered as reading the source numbers them: one that survived an equal one's
  // removal is the first again.
  const paragraph = latexWrapperRuns(edited);
  const edged = edgeSpacePatch(
    source,
    paragraph.content ?? [],
    (core, content) =>
      patchLatexInlineSource(core, { ...paragraph, content }, { lead: "", trail: "" }),
    hidden,
  );
  if (edged !== undefined) return edged;
  const content = latexTableInlineContent(source);
  const block = { source, node: { type: "paragraph", content: content ?? [] } };
  const patched = content ? minimallyPatchedBlock(block, paragraph) : null;
  if (patched !== null) return patched;
  // Written anew, the field would respell its untouched source.
  if (paragraph.content?.length && (!content || respellsProse(block))) return null;
  return paragraph.content?.length ? serializeLatexVisualBlock(paragraph) : "";
}

/** The legacy font group (`{\\bf Bold}`) whose text is exactly `from`–`to`, if any. */
function legacyFontGroup(
  source: string,
  from: number,
  to: number,
): { from: number; to: number } | null {
  for (
    let at = from > 0 ? source.lastIndexOf("{", from - 1) : -1;
    at >= 0;
    at = at > 0 ? source.lastIndexOf("{", at - 1) : -1
  ) {
    const declaration = latexTextDeclarationAt(source.slice(at + 1, from));
    if (
      !declaration?.mark.startsWith("latexLegacyFont:") ||
      source.slice(at + 1 + declaration.length, from).trim()
    )
      continue;
    const close = closingBrace(source, at);
    return close !== null && !source.slice(to, close).trim() ? { from: at, to: close + 1 } : null;
  }
  return null;
}

/** A mark already supplied at the insertion point must cover the entire insertion.
 * Try each distinct spelling once, in the order the surrounding ranges offer it. */
function inlineSpellings(
  changed: readonly JSONContent[],
  contexts: readonly (readonly string[])[],
) {
  const spellings: { text: string; rewrap: boolean }[] = [];
  const seen = new Set<string>();
  for (const context of contexts) {
    const key = JSON.stringify(context);
    if (seen.has(key)) continue;
    seen.add(key);
    if (
      changed.some((node) =>
        context.some((mark) => !node.marks?.some((item) => latexMarkKey(item) === mark)),
      )
    )
      continue;
    const nodes = changed.map((node) => ({
      ...node,
      marks: (node.marks ?? []).filter((mark) => !context.includes(latexMarkKey(mark))),
    }));
    const text = serializeInline(nodes);
    const rewrap = nodes.some((node) => node.marks.length > 0);
    if (!spellings.some((other) => other.text === text && other.rewrap === rewrap))
      spellings.push({ text, rewrap });
  }
  return spellings;
}

/**
 * Text units `prefix`..`-suffix` replaced across wrappers' edges: their slices deleted in place,
 * a wrapper they emptied removed or kept as the editor shows, the new text at the boundary
 * whose reparse proves it. Null when no such patch gives the editor's paragraph.
 */
function latexSlicedPatch(
  block: InlineSourceBlock,
  map: ReturnType<typeof inlineMapper>,
  from: number,
  to: number,
  oldUnits: readonly InlineSourceUnit[],
  nextUnits: readonly JSONContent[],
  prefix: number,
  suffix: number,
): string | null {
  const keys = nextUnits.map(latexVisualNodeSignature);
  const removed = oldUnits.slice(prefix, oldUnits.length - suffix);
  const changed = nextUnits
    .slice(prefix, keys.length - suffix)
    .filter((node) => !isLatexEmptyWrapper(node));
  const contexts = [
    oldUnits[prefix - 1]?.marks,
    oldUnits[oldUnits.length - suffix]?.marks,
    removed[0]?.marks,
    removed.at(-1)?.marks,
    [],
  ].filter((context): context is readonly string[] => !!context);
  // Spaces left side by side by a deletion print as one, as TeX reads their run.
  const read = (nodes: readonly JSONContent[]) => {
    const keys = nodes.map(latexVisualNodeSignature);
    return keys.filter((key, index) => !(nodes[index]!.text === " " && key === keys[index - 1]));
  };
  const shown = read(nextUnits);
  const spellings = changed.length ? inlineSpellings(changed, contexts) : [];
  const proves = (candidate: string) => {
    const inline = candidate.slice(from, to + candidate.length - block.source.length);
    return (inline.includes("  ") ? [false, true] : [false]).some((literal) => {
      const units = map(inline, from, literal);
      const written = units && read(units.map((unit) => unit.node));
      return (
        written?.length === shown.length && written.every((key, index) => key === shown[index])
      );
    });
  };
  // A run of spaces at either end may stay: next to a kept one it prints nothing more, and
  // keeping it deletes fewer bytes.
  const space = (unit?: InlineSourceUnit) => unit?.node.type === "text" && unit.node.text === " ";
  const kept = [oldUnits[prefix - 1], oldUnits[oldUnits.length - suffix]];
  const removals = [
    ...(removed.length > 1 && space(removed[0]) && space(kept[1]) ? [removed.slice(1)] : []),
    ...(removed.length > 1 && space(removed.at(-1)) && space(kept[0])
      ? [removed.slice(0, -1)]
      : []),
    removed,
  ];
  for (const sliced of removals.flatMap((units) =>
    latexWithoutEmptied(latexWithoutSlices(block.source, units)),
  )) {
    if (!changed.length) {
      if (proves(sliced.source)) return sliced.source;
      continue;
    }
    for (const at of latexSliceInsertions(sliced))
      for (const { text: inserted } of spellings) {
        const candidate = sliced.source.slice(0, at) + inserted + sliced.source.slice(at);
        if (proves(candidate)) return candidate;
      }
  }
  return null;
}

function minimallyPatchedBlock(
  block: InlineSourceBlock,
  next: JSONContent,
  preserveIslands = true,
  onCommandPart?: () => void,
): string | null {
  const noIndentPrefix =
    block.node.type === "paragraph" && block.node.attrs?.latexNoIndent && next.attrs?.latexNoIndent
      ? /^\s*\\noindent\b\s*/u.exec(block.source)
      : null;
  if (noIndentPrefix) {
    const value = minimallyPatchedBlock(
      {
        ...block,
        source: block.source.slice(noIndentPrefix[0].length),
        node: { ...block.node, attrs: { ...block.node.attrs, latexNoIndent: false } },
      },
      { ...next, attrs: { ...next.attrs, latexNoIndent: false } },
      preserveIslands,
      onCommandPart,
    );
    return value === null ? null : noIndentPrefix[0] + value;
  }
  if (block.node.type !== next.type || !["paragraph", "heading"].includes(next.type ?? ""))
    return null;
  const heading = next.type === "heading" ? latexHeadingSource(block.source) : null;
  if (next.type === "heading") {
    // A single paste can change both prose and a formula inside the printed
    // branch of a PDF title. Patch those two spans separately so the gap
    // (including the wrapper and bookmark) never needs to be serialized.
    const parts = block.node.content;
    if (
      parts &&
      parts.length === next.content?.length &&
      block.source.includes("\\texorpdfstring{") &&
      !latexProseEdit(next)
    ) {
      const changed = parts.filter(
        (part, i) => latexVisualNodeSignature(part) !== latexVisualNodeSignature(next.content![i]!),
      );
      const formula = changed.find(
        (part) =>
          part.type === "latexInlineMath" &&
          part.marks?.some((mark) => mark.attrs?.command === "texorpdfstring"),
      );
      if (formula && changed.length === 2 && changed.some((part) => part.type === "text")) {
        const middle = {
          ...block.node,
          content: parts.map((part, i) => (part === formula ? next.content![i]! : part)),
        };
        const updated = minimallyPatchedBlock(block, middle, preserveIslands, onCommandPart);
        return updated === null
          ? null
          : minimallyPatchedBlock(
              { ...block, source: updated, node: middle },
              next,
              preserveIslands,
              onCommandPart,
            );
      }
    }
    // A level, star or label change patches only those bytes; the title,
    // short title and the separator before a label keep their spelling.
    const command = LATEX_HEADING_STYLES.find(
      (style) => style.level === next.attrs?.level,
    )?.command;
    const starred = next.attrs?.unnumbered === true;
    const label = next.attrs?.referenceLabel ?? null;
    if (!heading || !command || (label !== null && typeof label !== "string")) return null;
    if (
      command !== heading.command ||
      starred !== heading.starred ||
      label !== (heading.label?.value ?? null)
    ) {
      const source = patchLatexHeadingSource(block.source, heading, { command, starred, label });
      if (source === null) return null;
      const attrs = {
        ...block.node.attrs,
        level: next.attrs?.level,
        unnumbered: next.attrs?.unnumbered,
        referenceLabel: next.attrs?.referenceLabel,
        latexCommand: next.attrs?.latexCommand,
      };
      return minimallyPatchedBlock(
        { ...block, source, node: { ...block.node, attrs } },
        next,
        preserveIslands,
      );
    }
  }
  if (
    latexVisualNodeSignature({ ...block.node, content: [] }) !==
    latexVisualNodeSignature({ ...next, content: [] })
  )
    return null;

  const plainText = (nodes: readonly JSONContent[] | undefined) =>
    (nodes ?? []).every((node) => node.type === "text" && !node.marks?.length)
      ? (nodes ?? []).map((node) => node.text ?? "").join("")
      : null;
  const before = plainText(block.node.content);
  // A published typing snapshot can retain meaningful trailing spaces after
  // marked text. Trimming those spaces from the source mapper leaves them
  // behind on undo and can force whole-paragraph canonical serialization.
  const map = inlineMapper(block);
  const normal = before === null && !heading ? map() : null;
  let completeUnits = normal;
  const previousKeys = completeUnits
    ? inlineEditorUnits(block.node.content ?? []).map(latexVisualNodeSignature)
    : null;
  if (previousKeys && block.source.includes("  ") && !matchesUnits(completeUnits, previousKeys))
    completeUnits = map(block.source, 0, true);
  const completeMatches = previousKeys && matchesUnits(completeUnits, previousKeys);
  const trimmed: readonly [number, number] =
    (before !== null && block.source === escapeText(before)) || completeMatches
      ? [0, block.source.length]
      : trimSourceRange(block.source, 0, block.source.length);
  const from = heading?.title.from ?? trimmed[0];
  const to = heading ? heading.title.to : trimmed[1];
  // Plain prose needs no per-character LaTeX tokenization. Keep the general
  // mapper for commands, marks, nonbreaking spaces and original TeX spelling.
  const after = plainText(next.content);
  if (before !== null && after !== null && block.source.slice(from, to) === escapeText(before)) {
    // Only the changed text is written: the text around it keeps its bytes.
    const { prefix: head, suffix: tail } = matchingEnds(
      before.length,
      after.length,
      (i, j) => before[i] === after[j],
    );
    const left = block.source.slice(0, from) + escapeText(before.slice(0, head));
    const right = escapeText(before.slice(before.length - tail)) + block.source.slice(to);
    if (left + escapeText(before.slice(head, before.length - tail)) + right === block.source)
      return (
        left +
        latexApostropheSeparated(left, escapeText(after.slice(head, after.length - tail)), right) +
        right
      );
    return block.source.slice(0, from) + escapeText(after) + block.source.slice(to);
  }
  const oldUnits = completeMatches
    ? completeUnits
    : normal && !from && to === block.source.length
      ? normal
      : map(block.source.slice(from, to), from);
  if (!oldUnits) return null;
  const nextUnits = inlineEditorUnits(next.content ?? []);
  const keys = nextUnits.map(latexVisualNodeSignature);
  // Units are matched without their wrappers' numbers, which an added or removed equal wrapper
  // shifts: equal wrappers are told apart by their place. What is written is checked with them.
  const was = oldUnits.map((unit) => latexVisualNodeSignature(latexWithoutWrapperRuns(unit.node)));
  const now = nextUnits.map((node) => latexVisualNodeSignature(latexWithoutWrapperRuns(node)));
  const same = (i: number, j: number) => was[i] === now[j];
  let { prefix, suffix } = matchingEnds(was.length, now.length, same);
  // The editor's own ranges: every unit it did not change keeps its source.
  const base = latexProseEditBase(block.node.content ?? []);
  const edit = latexProseEdit(next);
  const kept = edit?.base === base ? latexKeptPairs(edit.same, was, now) : null;
  const stretch = kept && latexKeptStretch(kept, oldUnits.length, keys.length);
  // The editor replaced all of it: no old unit keeps its bytes, however alike it reads.
  const islands = preserveIslands && kept?.length !== 0;
  const stretches = stretch ? null : kept;
  if (stretch) ({ prefix, suffix } = stretch);
  else if (!kept) {
    // Without them, where a change among repeated units happened is unknown: placed after
    // the longest common start or before the longest common end, it must give the same bytes.
    const { prefix: endPrefix, suffix: endSuffix } = matchingEnds(
      was.length,
      now.length,
      same,
      "end",
    );
    const unchanged = prefix === oldUnits.length && prefix === keys.length;
    if (!unchanged && (endPrefix !== prefix || endSuffix !== suffix)) {
      const placed = (head: number, tail: number) =>
        minimallyPatchedBlock(
          block,
          withLatexEdit(next, {
            kind: "prose",
            base,
            same: latexKeptEnds(head, tail, oldUnits.length, keys.length),
          }),
          preserveIslands,
          onCommandPart,
        );
      const first = placed(prefix, suffix);
      return first !== null && first === placed(endPrefix, endSuffix) ? first : null;
    }
  }
  // An edit to some of the graphemes one command prints replaces that command's whole span:
  // deleting one em space of \qquad leaves \quad, never an unchanged \qquad.
  const sameCommand = (left?: InlineSourceUnit, right?: InlineSourceUnit) =>
    left?.command !== undefined && left.command === right?.command;
  let commandPart = false;
  while (prefix > 0 && sameCommand(oldUnits[prefix - 1], oldUnits[prefix])) {
    prefix--;
    commandPart = true;
  }
  while (
    suffix > 0 &&
    sameCommand(oldUnits[oldUnits.length - suffix - 1], oldUnits[oldUnits.length - suffix])
  ) {
    suffix--;
    commandPart = true;
  }
  if (commandPart) onCommandPart?.();
  // An edit across the braces of other commands, such as emphasis inside bold, that no patch
  // below writes deletes each command's selected slice where it stands too.
  const slicedPatch = () =>
    latexSlicedPatch(block, map, from, to, oldUnits, nextUnits, prefix, suffix);
  let acrossStyles: (() => string | null) | null = null;
  if (prefix < oldUnits.length - suffix) {
    const [first, last] = [prefix, oldUnits.length - suffix - 1].map((index) =>
      latexWrapperKeys(oldUnits[index]!.node),
    );
    // An edit across a wrapper's edge deletes each wrapper's selected slice where it stands
    // and puts what was typed at one command boundary: no other byte is written.
    // An emptied wrapper's piece goes with exactly its command's bytes, wherever that stands.
    const removed = oldUnits.slice(prefix, oldUnits.length - suffix);
    if (
      [...first!, ...last!].some((key) => !first!.includes(key) || !last!.includes(key)) ||
      removed.some((unit) => isLatexEmptyWrapper(unit.node))
    )
      return slicedPatch();
    // So do a wrapper's letters deleted, and the wrapper with them when they were all of it.
    const sliced =
      first!.length && !stretches && prefix + suffix === keys.length ? slicedPatch() : null;
    if (sliced !== null) return sliced;
    if (
      removed.some(
        (unit) =>
          unit.marks.length !== removed[0]!.marks.length ||
          unit.marks.some((mark) => !removed[0]!.marks.includes(mark)),
      )
    )
      acrossStyles = slicedPatch;
  }
  const oldEnd = oldUnits.length - suffix;
  const matchesCandidate = (candidate: string, literalSpaces = false) => {
    const inline = candidate.slice(from, to + candidate.length - block.source.length);
    return (
      (!literalSpaces || inline.includes("  ")) &&
      matchesUnits(map(inline, from, literalSpaces), keys)
    );
  };
  /** The block patched around unchanged anchor units, each keeping its source; null if unproved. */
  type Anchor = readonly [oldIndex: number, newIndex: number];
  const patchedAround = (anchors: readonly Anchor[]): string | null => {
    let originalAt = 0,
      desiredAt = 0,
      sourceAt = from;
    let candidate = block.source.slice(0, from);
    for (const [index, position] of [...anchors, [oldUnits.length, keys.length] as const]) {
      const anchor = oldUnits[index];
      const start = anchor?.from ?? to;
      const original = oldUnits.slice(originalAt, index);
      const desired = nextUnits.slice(desiredAt, position);
      const segment = block.source.slice(sourceAt, start);
      const outside = latexGapOutsideMarks(
        original.map((unit) => unit.node),
        desired,
        originalAt ? oldUnits[originalAt - 1]!.node : null,
        anchor?.node ?? null,
      );
      const value =
        original.length === desired.length &&
        original.every((_, index) => was[originalAt + index] === now[desiredAt + index])
          ? segment
          : minimallyPatchedBlock(
              {
                ...block,
                source: segment,
                node: { type: "paragraph", content: outside.original },
              },
              { type: "paragraph", content: outside.desired },
              false,
            );
      if (value === null) return null;
      sourceAt = anchor?.to ?? to;
      candidate += value + block.source.slice(start, sourceAt);
      originalAt = index + 1;
      desiredAt = position + 1;
    }
    candidate += block.source.slice(to);
    return matchesCandidate(candidate) ? candidate : null;
  };
  // Several edits published together: the units between them that did not change keep
  // their source. Matching from the start and from the end must agree.
  if (stretches) return patchedAround(stretches) ?? acrossStyles?.() ?? null;
  const area = (oldEnd - prefix) * (keys.length - suffix - prefix);
  if (islands && area > 0 && area <= 250_000) {
    const old = was.slice(prefix, oldEnd);
    const desired = now.slice(prefix, keys.length - suffix);
    const common = (fromEnd: boolean) =>
      matchingPairs(old, desired, fromEnd).map(([i, j]): Anchor => [prefix + i, prefix + j]);
    const first = common(false);
    const last = common(true);
    const start = first.length ? patchedAround(first) : null;
    const sameRanges =
      first.length === last.length &&
      first.every(([i, j], at) => i === last[at]![0] && j === last[at]![1]);
    const end = sameRanges ? start : last.length ? patchedAround(last) : null;
    if (start !== null && end !== null) return start === end ? start : null;
  }
  // A compound change can surround an unchanged formula or reference. Patch
  // each side independently so its authored wrappers need not be serialized.
  // Only unique, unwrapped atoms are safe source boundaries; repeated/moved or
  // nested atoms continue through the existing validated replacement path.
  const unwrappedAtom = (unit: InlineSourceUnit) =>
    unit.node.type !== "text" && !unit.marks.length && !unit.wrappers.length;
  if (islands && oldUnits.slice(prefix, oldEnd).some(unwrappedAtom)) {
    const positions = new Map<string, number>();
    now.forEach((key, index) => positions.set(key, positions.has(key) ? -1 : index));
    const counts = new Map<string, number>();
    was.forEach((key) => counts.set(key, (counts.get(key) ?? 0) + 1));
    const anchors = oldUnits.flatMap((unit, index) => {
      const position = positions.get(was[index]!) ?? -1;
      return index >= prefix &&
        index < oldEnd &&
        position >= prefix &&
        position < keys.length - suffix &&
        counts.get(was[index]!) === 1 &&
        unwrappedAtom(unit)
        ? [[index, position] as const]
        : [];
    });
    if (
      anchors.length &&
      anchors.length <= 16 &&
      anchors.every(([, at], index) => !index || at > anchors[index - 1]![1])
    ) {
      const candidate = patchedAround(anchors);
      if (candidate !== null) return candidate;
    }
  }
  const changed = nextUnits.slice(prefix, keys.length - suffix);
  const left = oldUnits[prefix - 1];
  const right = oldUnits[oldEnd];
  const starts = prefix < oldEnd ? [oldUnits[prefix]!.from] : [left?.to ?? from, right?.from ?? to];
  // Between two wrappers (`\only<2>{AX}\only<3>{YB}`) the place outside both is after the
  // first one's closing braces.
  if (prefix === oldEnd && left && right) {
    const closing = /^\}*/u.exec(block.source.slice(left.to, right.from))![0].length;
    if (closing && left.to + closing < right.from) starts.push(left.to + closing);
  }
  // A wrapper whose text was all deleted still stands there: what is typed into it goes in it.
  const emptied: number[] = [];
  if (prefix === oldEnd)
    for (let at = left?.to ?? from; at < (right?.from ?? to); at++) {
      const wrapper =
        block.source[at] === "\\" ? latexInlineWrapper(block.source, at, new Map()) : null;
      if (wrapper && !wrapper.body.value) emptied.push(wrapper.body.from);
    }
  starts.push(...emptied);
  const ends = prefix < oldEnd ? [oldUnits[oldEnd - 1]!.to] : [...starts];
  // Formatting text that ends or starts inside a command, such as A and the B of
  // `A \emph{B}`, replaces that whole command rather than the paragraph around it.
  if (prefix < oldEnd) {
    const first = oldUnits[prefix]!;
    const opened = first.wrappers.join("");
    if (opened && block.source.slice(first.from - opened.length, first.from) === opened)
      starts.push(first.from - opened.length);
    const last = oldUnits[oldEnd - 1]!;
    const closed = "}".repeat(last.wrappers.length);
    if (closed && block.source.startsWith(closed, last.to)) ends.push(last.to + closed.length);
  }
  // Formatting text that contains a comment would rewrite the text and move
  // the comment after it: refuse rather than move the author's comment.
  const unmarked = (node: JSONContent) =>
    node.type === "text" ? (node.text ?? "") : latexVisualNodeSignature({ ...node, marks: [] });
  if (
    prefix < oldEnd &&
    hasLatexComment(block.source.slice(starts[0], ends[0])) &&
    oldUnits
      .slice(prefix, oldEnd)
      .map((unit) => unmarked(unit.node))
      .join("") === changed.map(unmarked).join("")
  )
    return null;
  // A style change on all of a legacy `{\bf …}` group replaces just that group.
  const group = prefix < oldEnd ? legacyFontGroup(block.source, starts[0]!, ends[0]!) : null;
  if (group) {
    starts.push(group.from);
    ends.push(group.to);
  }
  // At a pure insertion, the left endpoint can still be inside its formatting
  // command. Prefer that context before wrapping the inserted text again.
  const contexts =
    prefix === oldEnd
      ? [left?.marks ?? [], right?.marks ?? [], []]
      : [oldUnits[prefix]?.marks ?? [], left?.marks ?? [], right?.marks ?? [], []];
  // Inside an emptied wrapper the inserted text's own marks are the context.
  if (emptied.length && changed.length)
    contexts.push(
      (changed[0]!.marks ?? [])
        .map(latexMarkKey)
        .filter((key) =>
          changed.every((node) => node.marks?.some((mark) => latexMarkKey(mark) === key)),
        ),
    );
  // Prefer a boundary that needs no new delimiter: typing after \\foo{} goes
  // after the existing braces rather than adding another pair. Then prefer one inside the
  // text's own formatting: a letter typed into \\lr{hello} goes in it, not a new \\lr{Z}.
  const spellings = inlineSpellings(changed, contexts);
  const eol = sourceLineEnding(block.source);
  const movable = movablePieces(oldUnits.slice(prefix, oldEnd).map((unit) => unit.node));
  const leftEdges = new Set(starts);
  const rightEdges = new Set(ends);
  for (const delimit of [false, true])
    for (const rewrap of [false, true])
      for (const start of leftEdges)
        for (const end of rightEdges)
          for (const { text: serialized, rewrap: needsWrapper } of spellings) {
            if (start > end || rewrap !== needsWrapper) continue;
            // A new hard break uses the source's line ending.
            let inserted = eol === "\r\n" ? serialized.replace(/\\\\\n/gu, "\\\\\r\n") : serialized;
            // A command that still prints part of its text keeps its own delimiter: \qquad B
            // becomes \quad B.
            const replaced = /^\\[A-Za-z]+(\s+|\{\})$/u.exec(block.source.slice(start, end));
            const renamed = /^(\\[A-Za-z]+)\{\}$/u.exec(inserted);
            if (commandPart && replaced && renamed) inserted = renamed[1]! + replaced[1]!;
            const before = block.source.slice(0, start);
            const after = block.source.slice(end);
            // A space typed after the spaces TeX skips would be skipped too: {} makes it print
            // (\LaTeX test with " and" typed before "test" becomes \LaTeX {} andtest).
            const skippedSpace =
              ENDS_WITH_SKIPPED_SPACE.test(before) && /^[\t ]/u.test(inserted + after);
            // Inserted or remaining text must not extend a control word: \foo test
            // without its space would run \footest.
            // Deleting punctuation between a control word and a letter leaves the
            // space TeX expects ({\bf!Bold} becomes {\bf Bold}); elsewhere braces end the name.
            const delimiter = skippedSpace
              ? "{}"
              : !(
                    ENDS_WITH_CONTROL_WORD.test(before) &&
                    CONTROL_WORD_CONTINUATION.test(inserted + after)
                  )
                ? ""
                : !inserted && /\S/u.test(block.source.slice(start, end)) && !/^\s/u.test(after)
                  ? " "
                  : "{}";
            if (Boolean(delimiter) !== delimit) continue;
            const preserved = preserveSourceComments(
              block.source.slice(start, end),
              inserted,
              eol,
              after,
              movable,
            );
            const candidate =
              before +
              delimiter +
              latexApostropheSeparated(before + delimiter, preserved, after) +
              after;
            // The block classifier trims boundary whitespace when reopening source.
            // Validate the edited inline argument itself so a still-typing trailing
            // space can stay in the guarded snapshot without rewriting its wrappers.
            if (matchesCandidate(candidate) || matchesCandidate(candidate, true)) return candidate;
            // The looser comparison trims edge spaces, so it cannot prove a change to printed
            // spaces, and an unchanged source never carries a changed paragraph.
            if (commandPart || candidate === block.source) continue;
            const reparsed = classifyBlock(candidate, 0);
            if (reparsed && roundTripSignature(reparsed) === roundTripSignature(next))
              return candidate;
          }
  return acrossStyles?.() ?? null;
}

/** An optional title owns the brackets only when added or removed. */
function writeStatementTitle(
  patches: FieldPatch[],
  source: string,
  openingTo: number,
  field: LatexSourceRange | null,
  title: string,
  argument: OptionalArgumentRange | null,
  eol = sourceLineEnding(source),
) {
  if (!field) {
    if (title) patches.push(insertField(openingTo, `[${escapeText(title)}]`));
    return true;
  }
  if (title) return writeField(patches, source, field, title, patchArgumentText);
  if (!argument) return false;
  const value = preserveSourceComments(argument.source, "", eol, source.slice(argument.end));
  patches.push({ from: argument.from - 1, to: argument.end, value });
  return true;
}

/** A statement edit keeps the wrapper and edits the body as a nested document. */
function patchScientificStructure(
  block: LatexVisualSourceBlock,
  next: JSONContent,
  rootSource: string | null,
  setup: LatexVisualSetup,
): string | null {
  if (next.type !== "latexScientific") return null;
  const ranges = scientificSourceRanges(block.source, setup);
  const environment = safeLatexArgument(next.attrs?.environment);
  const title = next.attrs?.title;
  if (
    !ranges ||
    !environment ||
    setup.declarations.unsupported.has(environment) ||
    (!SCIENTIFIC_ENVIRONMENTS.has(environment) &&
      !setup.declarations.environments.has(environment)) ||
    typeof title !== "string" ||
    (title !== (ranges.title?.display ?? "") && /[[\]]/u.test(title)) ||
    (setup.declarations.environments.get(environment)?.kind === "quote" && title !== "")
  )
    return null;
  if (!keepsLockedMath(block.node.content ?? [], next.content ?? [])) return null;
  const originalBody = block.source.slice(ranges.from, ranges.to);
  const body = withFrontmatterBody(false, 0, () =>
    applyLatexVisualDocumentChange(
      originalBody,
      projectLatexVisualDocument(originalBody, 0, setup),
      {
        type: "doc",
        content: withoutMathLocks(next.content ?? []),
      },
      {
        rootSource,
        setupSource: rootSource,
        allowRootUpdates: true,
        origins: latexInnerOrigins(next),
      },
    ),
  );
  if (!body) return null;
  let changedBody = body.source;
  const eol = sourceLineEnding(block.source);
  if (!originalBody.trim() && changedBody.trim() && !/[\r\n]$/u.test(changedBody))
    changedBody += eol;
  if (ranges.command)
    return environment === "abstract" && !title && next.attrs?.titleRemoved !== true
      ? block.source.slice(0, ranges.from) + changedBody + block.source.slice(ranges.to)
      : null;
  if (
    ranges.titleRange &&
    protectedStatementTitle(ranges.titleRange.source) &&
    (title !== (ranges.title?.display ?? "") || next.attrs?.titleRemoved === true)
  )
    return null;
  const head = block.source.slice(0, ranges.from);
  const patches = [{ from: 7, to: 7 + ranges.environment.length, value: environment }];
  if (
    (title !== (ranges.title?.display ?? "") || next.attrs?.titleRemoved === true) &&
    !writeStatementTitle(patches, head, ranges.from, ranges.title, title, ranges.titleRange, eol)
  )
    return null;
  return applyPatches(head, patches) + changedBody + "\\end{" + environment + "}";
}

function patchRichTextBlock(block: LatexVisualSourceBlock, next: JSONContent): string | null {
  if (block.node.type !== "latexRichPreview" || next.type !== block.node.type) return null;
  const original = parseRichPreview(block.source, block.source);
  if (!original?.attrs?.editable || original.attrs.kind !== next.attrs?.kind) return null;
  const { kind, sourceMeta: meta, environment: old } = original.attrs;
  if ((kind !== "scientific" && kind !== "abstract") || !meta || typeof meta !== "object")
    return null;
  const patches: FieldPatch[] = [];
  const body = next.attrs?.body;
  if (
    typeof body !== "string" ||
    (body !== original.attrs.body &&
      (!meta.bodyRange ||
        !writeField(patches, block.source, meta.bodyRange, body, patchArgumentText)))
  )
    return null;
  if (kind === "abstract") return patchDisjointFields(block.source, patches);
  if (
    typeof old !== "string" ||
    typeof meta.openingTo !== "number" ||
    typeof meta.endingFrom !== "number"
  )
    return null;
  const title = next.attrs?.title;
  if (typeof title !== "string") return null;
  if (
    (title !== original.attrs.title || next.attrs?.titleRemoved === true) &&
    !writeStatementTitle(
      patches,
      block.source,
      meta.openingTo,
      meta.titleRange ?? null,
      title,
      !title && meta.titleRange ? optionalArgumentRange(block.source, old.length + 8) : null,
    )
  )
    return null;
  const environment = safeLatexArgument(next.attrs?.environment);
  const label = safeLatexLabel(next.attrs?.label ?? "");
  if (!environment || !SCIENTIFIC_ENVIRONMENTS.has(environment) || label === null) return null;
  if (environment !== old) patches.push(...renameEnvironment(old, environment, meta.endingFrom));
  if (label !== original.attrs.label) {
    const range = meta.labelCommandRange;
    if (range)
      patches.push(
        label
          ? { from: range.argumentFrom, to: range.argumentTo, value: label }
          : replaceField(range, ""),
      );
    else if (label)
      patches.push(
        insertField(meta.openingTo, sourceLineEnding(block.source) + `\\label{${label}}`),
      );
  }
  // Apply a label before a title at the same offset so the title prints first.
  return patchDisjointFields(block.source, patches.reverse());
}

/** Validate an owned edit with its adjacent source blocks, not the full thesis.
 * The adjacent blocks prove separators did not merge or split untouched syntax.
 * Setup changes, generators and context-dependent front matter retain full validation.
 */
function projectLocalSourceEdit(
  previous: LatexVisualDocument,
  source: string,
  content: JSONContent,
  patches: readonly DocumentSourcePatch[],
  setupSource: string | LatexVisualSetup,
): LatexVisualDocument | null {
  if (previous.generated || !patches.length || !previous.blocks.length) return null;
  if (patches.some((patch) => previous.source.slice(patch.start, patch.end) !== patch.expected))
    return null;
  const setup = typeof setupSource === "string" ? visualSetup(setupSource) : setupSource;
  if (setup !== previous.setup) return null;
  let start = Infinity,
    end = -Infinity;
  for (const patch of patches) {
    start = Math.min(start, patch.start);
    end = Math.max(end, patch.end);
  }
  const old = previous.blocks;
  if (start < old[0]!.from || end > old.at(-1)!.to) return null;
  let first = 0;
  while (first < old.length - 1 && old[first]!.to < start) first++;
  let last = first;
  while (last < old.length - 1 && old[last + 1]!.from <= end) last++;
  first = Math.max(0, first - 1);
  last = Math.min(old.length - 1, last + 1);
  const from = old[first]!.from;
  const to = old[last]!.to;
  const delta = patches.reduce(
    (sum, patch) => sum + patch.replacement.length - (patch.end - patch.start),
    0,
  );
  const nodes = content.content ?? [];
  const count = nodes.length - old.length + last - first + 1;
  if (count < 0) return null;
  const before = old.slice(first, last + 1);
  const after = nodes.slice(first, first + count);
  // These depend on the complete document or establish state for following blocks.
  const needsContext = (node: JSONContent) =>
    ["title", "toc", "documentCommand", "part", "bibliography"].includes(
      String(node.attrs?.kind),
    ) ||
    node.attrs?.layout?.kind === "sourceColumns" ||
    protectedLatexSources([node]).length > 0;
  if (before.some((block) => needsContext(block.node)) || after.some(needsContext)) return null;
  // A window holding a body definition changes how the blocks after it read.
  if (before.some((block) => isLatexBodyDefinition(block.node))) return null;
  for (let index = 0; index < first; index++)
    if (
      old[index]!.node !== nodes[index] &&
      roundTripSignature(old[index]!.node) !== roundTripSignature(nodes[index]!)
    )
      return null;
  for (let index = last + 1; index < old.length; index++) {
    const next = nodes[index + count - before.length];
    if (
      !next ||
      (old[index]!.node !== next &&
        roundTripSignature(old[index]!.node) !== roundTripSignature(next))
    )
      return null;
  }
  const windowSource = source.slice(from, to + delta);
  // The window reads with the setup earlier body definitions give it, as on reopening.
  const windowSetup = old.slice(0, first).some((block) => isLatexBodyDefinition(block.node))
    ? blockReadingSetups(previous)[first]!()
    : setup;
  const parsed = projectLatexVisualDocument(windowSource, 0, windowSetup);
  if (
    parsed.generated ||
    parsed.blocks.some((block) => isLatexBodyDefinition(block.node)) ||
    parsed.blocks.length !== after.length ||
    roundTripSignature(parsed.content) !== roundTripSignature({ type: "doc", content: after })
  )
    return null;
  const ranges: { from: number; to: number; source: string }[] = [];
  for (const [index, block] of parsed.blocks.entries()) {
    let start = block.from,
      end = block.to;
    const live = after[index]!;
    if (live.type === "paragraph") {
      const edgeText = (node: JSONContent, last: boolean) => {
        const child = last ? node.content?.at(-1) : node.content?.[0];
        return child?.type === "text" ? (child.text ?? "") : "";
      };
      const leading = (text: string) => /^[\t ]*/u.exec(text)![0];
      const trailing = (text: string) => /[\t ]*$/u.exec(text)![0];
      // Spaces beyond what the reopened text keeps (inside a wrapper such as
      // \textbf{ x}) and what the block's source range already holds (plain
      // text whose reopening trims them) still need an owner.
      const owned = windowSource.slice(start, end);
      const head =
        leading(edgeText(live, false)).length -
        leading(edgeText(block.node, false)).length -
        leading(owned).length;
      const tail =
        trailing(edgeText(live, true)).length -
        trailing(edgeText(block.node, true)).length -
        trailing(owned).length;
      // The live paragraph owns newly authored boundary spaces too. Reopening
      // trims them; leaving them outside its range would strand them on editing.
      if (head > 0) {
        if (
          windowSource.slice(start - head, start) !== leading(edgeText(live, false)).slice(0, head)
        )
          return null;
        start -= head;
      }
      if (tail > 0) {
        if (windowSource.slice(end, end + tail) !== trailing(edgeText(live, true)).slice(-tail))
          return null;
        end += tail;
      }
    }
    if (start < 0 || end > windowSource.length || start < (ranges.at(-1)?.to ?? 0)) return null;
    ranges.push({ from: start, to: end, source: windowSource.slice(start, end) });
  }
  const occupiedIds = new Set(
    [...old.slice(0, first), ...old.slice(last + 1)].map((block) => block.id),
  );
  const reboundNodes = nodes.slice();
  const changed = parsed.blocks.map((block, index) => {
    const prior = before[index];
    const live = after[index]!;
    let id =
      typeof live.attrs?.sourceId === "string"
        ? live.attrs.sourceId
        : `${block.id}:edit:${from}:${index}`;
    const retained =
      prior &&
      prior.source === block.source &&
      roundTripSignature(prior.node) === roundTripSignature(live);
    if (retained) id = prior.id;
    const candidate = id;
    for (let suffix = 1; occupiedIds.has(id); suffix++)
      id = `${candidate}:edit:${from}:${index}:${suffix}`;
    occupiedIds.add(id);
    // Re-reading the two neighbours verifies paragraph boundaries. Preserve their
    // node identity only when the parser agrees including source-owned metadata.
    const range = ranges[index]!;
    if (
      retained &&
      id === prior.id &&
      prior.node === live &&
      !prior.sourceNode &&
      range.source === prior.source &&
      JSON.stringify(prior.node) ===
        JSON.stringify({ ...block.node, attrs: { ...block.node.attrs, sourceId: id } })
    ) {
      const start = from + range.from;
      return start === prior.from ? prior : { ...prior, from: start, to: from + range.to };
    }
    if (live.attrs?.sourceId !== id)
      reboundNodes[first + index] = { ...live, attrs: { ...live.attrs, sourceId: id } };
    return {
      ...block,
      id,
      node: { ...block.node, attrs: { ...block.node.attrs, sourceId: id } },
      from: from + ranges[index]!.from,
      to: from + ranges[index]!.to,
      source: ranges[index]!.source,
    };
  });
  const blocks = [
    ...old.slice(0, first),
    ...changed,
    ...old
      .slice(last + 1)
      .map((block) =>
        delta ? { ...block, from: block.from + delta, to: block.to + delta } : block,
      ),
  ];
  return adoptLatexVisualContent(
    source,
    { ...content, content: reboundNodes },
    {
      ...previous,
      source,
      content: { ...content, content: blocks.map((block) => block.node) },
      blocks,
      supportedBlocks:
        previous.supportedBlocks -
        before.filter((block) => block.editable).length +
        parsed.supportedBlocks,
      rawBlocks:
        previous.rawBlocks -
        protectedLatexSources(before.map((block) => block.node)).length +
        parsed.rawBlocks,
    },
  );
}

/** Preview attributes that say where its fields sit in its source. */
const SOURCE_OWNED_PREVIEW_ATTRIBUTES = [
  "raw",
  "sourceMeta",
  "cellRanges",
  "tableCanonical",
  "editable",
] as const;

/** Ids that map live rows, columns and items to the source's ranges. */
const SOURCE_MAPPED_IDS = ["itemIds", "rowIds", "columnIds"] as const;

/**
 * A preview edited before keeps its live node, whose ranges describe the
 * source before that edit. Compare and patch against the last accepted source
 * instead, so a second edit changes only its own text. Unchanged when the
 * live node and its source no longer agree.
 */
function rebasedOnSource(
  block: LatexVisualSourceBlock,
  node: JSONContent,
): [LatexVisualSourceBlock, JSONContent] {
  const fresh = block.sourceNode;
  const live = block.node;
  if (
    !fresh ||
    fresh === live ||
    live.type !== "latexRichPreview" ||
    fresh.type !== live.type ||
    node.type !== live.type ||
    fresh.attrs?.kind !== live.attrs?.kind ||
    node.attrs?.kind !== live.attrs?.kind ||
    SOURCE_MAPPED_IDS.some(
      (key) => JSON.stringify(fresh.attrs?.[key]) !== JSON.stringify(live.attrs?.[key]),
    ) ||
    roundTripSignature(fresh) !== roundTripSignature(live)
  )
    return [block, node];
  const owned = Object.fromEntries(
    SOURCE_OWNED_PREVIEW_ATTRIBUTES.filter((key) => fresh.attrs && key in fresh.attrs).map(
      (key) => [key, fresh.attrs![key]],
    ),
  );
  return [
    { ...block, node: fresh },
    { ...node, attrs: { ...node.attrs, ...owned } },
  ];
}

interface LatexLockedSpan {
  readonly from: number;
  readonly to: number;
  readonly raw: string;
  /** Whether letters (`word`) or a token filling an empty slot (`open`) would join the call. */
  readonly word: boolean;
  readonly open: readonly LatexOpenSlot[];
  /** A located atom, which an edit may remove whole. */
  readonly atom?: boolean;
}

/** An algorithm's keywords go with their step; its own mapper keeps their source. An empty
 * wrapper's bytes are its marks', written like any wrapper's. */
const guardedAtom = (node: JSONContent) =>
  isLatexLockedAtom(node) && !algorithmAtom(node) && !isLatexEmptyWrapper(node);

/** Collect in source order without building a list for each subtree. */
function matchingNodes(
  node: JSONContent,
  matches: (node: JSONContent) => boolean,
  descendIntoMatches = false,
) {
  const found: JSONContent[] = [];
  function visit(current: JSONContent) {
    if (matches(current)) {
      found.push(current);
      if (!descendIntoMatches) return;
    }
    current.content?.forEach(visit);
  }
  visit(node);
  return found;
}

const lockedAtoms = (node: JSONContent) => matchingNodes(node, guardedAtom);

const extendedSetups = new WeakMap<LatexVisualSetup, Map<string, LatexVisualSetup>>();

/** The setup each block was read with: the preamble's, extended by earlier body definitions. */
function blockReadingSetups(projection: LatexVisualDocument): (() => LatexVisualSetup)[] {
  const context = definitionContexts.get(projection);
  if (context?.readings) return context.readings;
  let setup: LatexVisualSetup | null = null;
  let current = () => (setup ??= projection.setup ?? visualSetup(projection.source));
  const readings = projection.blocks.map((block) => {
    const read = current;
    if (isLatexBodyDefinition(block.node)) {
      const before = current;
      let extended: LatexVisualSetup | null = null;
      current = () => {
        if (extended) return extended;
        const base = before();
        if (context) {
          const place = projection.generated
            ? null
            : {
                names: context.names,
                at: block.from - context.bodyFrom,
              };
          extended = bodyDefinitionSpan(block.source, 0, base, place)?.setup ?? base;
          return extended;
        }
        const known = extendedSetups.get(base) ?? new Map<string, LatexVisualSetup>();
        extendedSetups.set(base, known);
        const key = `${block.from}\u0000${block.source}`;
        extended = known.get(key) ?? null;
        if (!extended) {
          // The place the projection read the block at; a generated body was read without one.
          const boundary = latexDocumentBoundary(projection.source);
          const names = latexDocumentNames(
            base.math.packages.preamble,
            documentBody(projection.source, boundary),
          );
          const at = block.from - (boundary?.bodyFrom ?? 0);
          const place = projection.generated ? null : { names, at };
          extended = bodyDefinitionSpan(block.source, 0, base, place)?.setup ?? base;
          if (known.size >= 64) known.clear();
          known.set(key, extended);
        }
        return extended;
      };
    }
    return read;
  });
  if (context) context.readings = readings;
  return readings;
}

const atomOffsetCache = new Map<string, readonly number[] | null>();

/**
 * Where the source holds these bytes as a whole token: never as the start of a longer
 * control word, nor after a backslash that makes them part of another (`\\data`).
 */
function atomPlaces(source: string, masked: string, raw: string): number[] {
  // An atom can contain its own comments or literal text. Match the
  // physical bytes, then check visibility with the same mask on both.
  if (!raw) return [];
  const visible = maskLatexSource(raw, { literals: true });
  if (!visible.trim()) return [];
  const word = /\\[A-Za-z]+$/u.test(raw);
  const escaped = (at: number) => {
    let slashes = 0;
    while (masked[at - 1 - slashes] === "\\") slashes++;
    return slashes % 2 === 1;
  };
  const found: number[] = [];
  for (let at = source.indexOf(raw); at >= 0; at = source.indexOf(raw, at + 1))
    if (
      masked.startsWith(visible, at) &&
      (!word || !/[A-Za-z]/u.test(masked[at + raw.length] ?? "")) &&
      !(raw.startsWith("\\") && escaped(at))
    )
      found.push(at);
  return found;
}

/**
 * Offsets of the block's locked atoms in document order, or null when unproved. When
 * the bytes occur more often than the atoms (in a note, in math), each copy is tested
 * by reading the block with it doubled, which adds an atom only where one was read.
 */
function lockedAtomOffsets(
  source: string,
  raws: readonly string[],
  setup: () => LatexVisualSetup,
  key: string,
): readonly number[] | null {
  if (!raws.length) return [];
  if (raws.some((raw) => !raw)) return null;
  const masked = maskLatexSource(source, { literals: true });
  const places = new Map<string, number[]>();
  for (const raw of new Set(raws)) places.set(raw, atomPlaces(source, masked, raw));
  const counts = new Map<string, number>();
  for (const raw of raws) counts.set(raw, (counts.get(raw) ?? 0) + 1);
  const offsets = () => {
    const used = new Map<string, number>();
    return raws.map((raw) => {
      const index = used.get(raw) ?? 0;
      used.set(raw, index + 1);
      return places.get(raw)![index]!;
    });
  };
  const ambiguous = [...counts].filter(([raw, count]) => places.get(raw)!.length !== count);
  if (ambiguous.length) {
    const cached = atomOffsetCache.get(key);
    if (cached !== undefined) return cached;
    let proved: readonly number[] | null = null;
    // Each test reads the block again, and typing asks on every key: past this cost
    // the atoms stay unproved.
    const tests = ambiguous.reduce((sum, [raw]) => sum + places.get(raw)!.length, 0);
    if (tests * source.length <= 400_000) {
      const read = (text: string) =>
        projectLatexVisualDocument(text, 0, setup()).blocks.flatMap((block) =>
          lockedAtoms(block.node).map((atom) => String(atom.attrs?.raw ?? "")),
        );
      let complete = true;
      for (const [raw, count] of ambiguous) {
        const atoms = places.get(raw)!.filter((at) => {
          const doubled = read(source.slice(0, at) + raw + source.slice(at));
          if (doubled.length !== raws.length + 1) return false;
          let index = 0;
          while (index < raws.length && doubled[index] === raws[index]) index++;
          return (
            doubled[index] === raw &&
            doubled.slice(index + 1).join("\u0000") === raws.slice(index).join("\u0000")
          );
        });
        if (atoms.length !== count) complete = false;
        places.set(raw, atoms);
      }
      if (complete) proved = offsets();
    }
    atomOffsetCache.set(key, proved);
    if (atomOffsetCache.size > 256) atomOffsetCache.delete(atomOffsetCache.keys().next().value!);
    if (!proved) return null;
    return ordered(proved, raws);
  }
  return ordered(offsets(), raws);
}

/** Offsets that follow document order and never overlap, or null. */
function ordered(offsets: readonly number[], raws: readonly string[]): readonly number[] | null {
  for (let index = 1; index < offsets.length; index++)
    if (offsets[index]! < offsets[index - 1]! + raws[index - 1]!.length) return null;
  return offsets;
}

function lockedSpan(atom: JSONContent, from: number): LatexLockedSpan {
  const raw = String(atom.attrs?.raw ?? "");
  const call = /^\\[A-Za-z]+/u.exec(raw);
  return {
    from,
    to: from + raw.length,
    raw,
    word: /\\[A-Za-z]+$/u.test(raw),
    open:
      atom.attrs?.name === LATEX_SOURCE_PIECE && call
        ? (readLatexSignature(raw, call[0].length, String(atom.attrs.linkText ?? ""))?.open ?? [])
        : [],
  };
}

/**
 * The exact source spans of one block's locked atoms, in document order, or null when
 * the block's atoms cannot be located with proof.
 */
function blockLockedSpans(
  block: LatexVisualSourceBlock,
  setup: () => LatexVisualSetup,
  definitions: string,
): LatexLockedSpan[] | null {
  const atoms = lockedAtoms(block.sourceNode ?? block.node);
  if (!atoms.length) return [];
  const raws = atoms.map((atom) => String(atom.attrs?.raw ?? ""));
  const offsets = lockedAtomOffsets(
    block.source,
    raws,
    setup,
    `${definitions}\u0001${block.source}`,
  );
  return (
    offsets &&
    atoms.map((atom, index) => ({ ...lockedSpan(atom, block.from + offsets[index]!), atom: true }))
  );
}

/** Notes and Beamer pieces in document order: no edit may drop, move or change one. */
const retainedPieces = (node: JSONContent) =>
  matchingNodes(
    node,
    (child) => child.type === "latexInlineCommand" && isLatexRetainedPiece(child),
  );

/**
 * Every whole copy of the bytes of the block's locked atoms, or of the pieces `held` finds:
 * what stays locked when they cannot be told from equal bytes elsewhere in the block. Null
 * when a copy is missing.
 */
function blockCopySpans(
  block: LatexVisualSourceBlock,
  held: (node: JSONContent) => JSONContent[],
): LatexLockedSpan[] | null {
  const masked = maskLatexSource(block.source, { literals: true });
  const atoms = new Map<string, JSONContent[]>();
  for (const atom of held(block.sourceNode ?? block.node)) {
    const raw = String(atom.attrs?.raw ?? "");
    atoms.set(raw, [...(atoms.get(raw) ?? []), atom]);
  }
  const spans: LatexLockedSpan[] = [];
  for (const [raw, equal] of atoms) {
    const places = atomPlaces(block.source, masked, raw);
    if (places.length < equal.length) return null;
    for (const at of places) spans.push(lockedSpan(equal[0]!, block.from + at));
  }
  return spans;
}

/**
 * Source ranges no Visual edit may touch: body definitions and locked atoms. They change
 * only through an explicit source edit. Where a block's atoms cannot be located, every
 * copy of their bytes is locked, and the whole block when even a copy is missing.
 */
function lockedSourceSpans(
  projection: LatexVisualDocument,
  incremental = false,
): LatexLockedSpan[] {
  const setups = blockReadingSetups(projection);
  let definitions = "";
  let reused = 0;
  const spans = projection.blocks.flatMap((block, index): LatexLockedSpan[] => {
    if (isLatexBodyDefinition(block.node)) {
      definitions += `${block.source}\u0000`;
      return [{ from: block.from, to: block.to, raw: block.source, word: false, open: [] }];
    }
    const original = block.sourceNode ?? block.node;
    if (incremental && unlockedNodes.get(block.node) === original) {
      reused++;
      return [];
    }
    const whole = { from: block.from, to: block.to, raw: block.source, word: false, open: [] };
    const found = [
      ...(blockLockedSpans(block, setups[index]!, definitions) ??
        blockCopySpans(block, lockedAtoms) ?? [whole]),
      ...lockedCaptionSpans(block),
    ];
    if (incremental && !found.length) unlockedNodes.set(block.node, original);
    return found;
  });
  if (incremental) traceLive("validation", [projection.blocks.length, reused]);
  return spans;
}

// Only the absence of locked nodes is independent of offsets and definitions.
// Both immutable JSON trees must match. Never cache a range or write permission.
const unlockedNodes = new WeakMap<JSONContent, JSONContent>();

/**
 * A figure caption shown read-only is locked for every edit route, label renames included,
 * at any depth: a figure inside a container is found in the block's source by its bytes, in
 * order, and when that cannot be told the whole block is locked.
 */
function lockedCaptionSpans(block: LatexVisualSourceBlock): LatexLockedSpan[] {
  const span = (from: number, to: number): LatexLockedSpan => ({
    from: block.from + from,
    to: block.from + to,
    raw: block.source.slice(from, to),
    word: false,
    open: [],
  });
  const figures = matchingNodes(
    block.node,
    (node) =>
      node.type === "latexRichPreview" &&
      node.attrs?.kind === "figure" &&
      node.attrs.sourceMeta?.captionLocked === true,
    true,
  );
  const spans: LatexLockedSpan[] = [];
  let cursor = 0;
  for (const figure of figures) {
    const raw = figure === block.node ? block.source : String(figure.attrs?.raw ?? "");
    const at = figure === block.node ? 0 : raw ? block.source.indexOf(raw, cursor) : -1;
    const others = raw ? block.source.split(raw).length - 1 : 0;
    const copies = figures.filter((other) => other.attrs?.raw === figure.attrs?.raw).length;
    if (at < 0 || (figure !== block.node && others !== copies))
      return [span(0, block.source.length)];
    const caption = commandFullRange(raw, "caption");
    spans.push(caption ? span(at + caption.from, at + caption.to) : span(at, at + raw.length));
    cursor = at + raw.length;
  }
  return spans;
}

/**
 * A figure change around a read-only caption, such as starring the float, gives one
 * minimal patch across the caption. It is split into the writes before and after the
 * caption when the new text keeps the caption's bytes exactly once.
 */
function splitAroundLockedCaptions(
  projection: LatexVisualDocument,
  patches: readonly DocumentSourcePatch[],
): readonly DocumentSourcePatch[] {
  // Only a replacement containing an entire caption can be split below.
  // The independent lock check still protects edits touching part of one.
  const captions = projection.blocks.flatMap((block) =>
    patches.some((p) => p.start < block.to && p.end > block.from) ? lockedCaptionSpans(block) : [],
  );
  if (!captions.length) return patches;
  const source = projection.source;
  const split = patches.flatMap((patch): DocumentSourcePatch[] => {
    const caption = captions.find(
      (span) => span.from < span.to && patch.start <= span.from && span.to <= patch.end,
    );
    const at = caption ? patch.replacement.indexOf(caption.raw) : -1;
    if (!caption || at < 0 || patch.replacement.lastIndexOf(caption.raw) !== at) return [patch];
    return [
      latexOwnedSourcePatch(source, patch.start, caption.from, patch.replacement.slice(0, at)),
      latexOwnedSourcePatch(
        source,
        caption.to,
        patch.end,
        patch.replacement.slice(at + caption.raw.length),
      ),
    ].filter((part) => part !== null);
  });
  return applyDocumentSourcePatches(source, split) === applyDocumentSourcePatches(source, patches)
    ? split
    : patches;
}

/**
 * Whether a published edit leaves every locked span byte for byte, and still read as the
 * same call: no patch inside it, no letters joining a final control word, no new token
 * filling an empty optional slot and no backslash before it. With `whole`, a located atom
 * may also go whole, when the patch does not write it back.
 */
function keepsLockedSpans(
  spans: readonly LatexLockedSpan[],
  patches: readonly { start: number; end: number; replacement: string }[],
  source: string,
  result: string,
  whole = false,
): boolean {
  if (!patches.length) return true;
  return spans.every((span) => {
    let shift = 0;
    for (const patch of patches) {
      const covers = patch.start < patch.end && patch.start <= span.from && span.to <= patch.end;
      // An atom that goes whole leaves; one written back inside a wider patch is refused.
      if (whole && span.atom && covers && !patch.replacement.includes(span.raw)) return true;
      if (
        patch.start === patch.end
          ? patch.start > span.from && patch.start < span.to
          : patch.start < span.to && patch.end > span.from
      )
        return false;
      if (patch.end <= span.from) shift += patch.replacement.length - (patch.end - patch.start);
    }
    const from = span.from + shift;
    const to = from + span.raw.length;
    if (result.slice(from, to) !== span.raw) return false;
    if ((/\\*$/u.exec(result.slice(Math.max(0, from - 64), from))?.[0].length ?? 0) % 2)
      return false;
    const after = result.slice(to);
    // Only a change after the span can make it read on: equal context reads as before.
    const unchanged = after.slice(0, 256) === source.slice(span.to, span.to + 256);
    return (
      unchanged ||
      (!(span.word && /^[\p{L}\p{M}]/u.test(after)) && !latexFillsOpenSlot(after, span.open))
    );
  });
}

/**
 * Whether an edit changes no locked atom or note inside: each one it leaves was there before,
 * with the same bytes and formatting and in the same order, unless a paste or drop brings it.
 * One may go whole, and text may move around one.
 */
function keepsLockedAtoms(
  previous: readonly JSONContent[],
  next: readonly JSONContent[],
  pasted: boolean,
): boolean {
  if (pasted) return true;
  const keys = (nodes: readonly JSONContent[]): string[] =>
    nodes.flatMap((node) =>
      isLatexMovablePiece(node) ? [latexVisualNodeSignature(node)] : keys(node.content ?? []),
    );
  const was = keys(previous);
  let at = 0;
  return keys(next).every((key) => {
    while (at < was.length && was[at] !== key) at++;
    return at++ < was.length;
  });
}

/**
 * Whether a source edit made by a Visual command elsewhere in the document (such as a
 * label rename) or by recovered work leaves locked atoms, notes, body definitions and
 * source blocks untouched.
 */
export function latexSourceEditKeepsLocks(
  projection: LatexVisualDocument,
  edit: LatexSourceEdit,
): boolean {
  return keepsLockedSpans(
    sourceEditLocks(projection, edit.source),
    edit.patches,
    edit.source,
    applyDocumentSourcePatches(edit.source, edit.patches),
  );
}

/** The source an edit made outside typing leaves byte for byte, by range in `source`. */
export function latexSourceEditLockedRanges(
  projection: LatexVisualDocument,
  source: string,
): readonly { readonly from: number; readonly to: number; readonly raw: string }[] {
  return sourceEditLocks(projection, source);
}

function sourceEditLocks(projection: LatexVisualDocument, source: string): LatexLockedSpan[] {
  if (source !== projection.source)
    projection = projectLatexVisualDocument(source, 0, projection.setup ?? source);
  return [
    ...lockedSourceSpans(projection),
    ...projection.blocks.flatMap((block) => {
      const whole = { from: block.from, to: block.to, raw: block.source, word: false, open: [] };
      // Typing keeps notes in their order and place; here only their bytes can tell.
      return block.editable ? (blockCopySpans(block, retainedPieces) ?? [whole]) : [whole];
    }),
  ];
}

export function applyLatexVisualDocumentChange(
  source: string,
  projection: LatexVisualDocument,
  nextContent: JSONContent,
  context?: Parameters<typeof planLatexVisualDocumentChange>[4],
): LatexVisualDocumentChange | null {
  // A list item's body, read its own way, always has its first slot.
  const emptied = latexWithoutEmptiedParagraphs(
    nextContent,
    projection.content,
    !!context?.read,
    context?.origins ?? null,
  );
  nextContent = emptied.content;
  if (context?.origins) context = { ...context, origins: emptied.origins };
  const declarations = context?.setupSource ?? context?.rootSource;
  const setup = declarations
    ? visualSetup(declarations)
    : (projection.setup ?? visualSetup(source));
  // Inline readers do not carry the document setup: the deck and code settings are set for this run.
  const result = withLatexBeamerSetup(setup.beamer, () =>
    withDocumentDefinitions(source, setup, (boundary) =>
      withLatexLiteralSettings(
        setup.math.packages.preamble,
        literalSettingsBody(source, declarations ?? source),
        () => {
          const outer = unnumberedLabels;
          const unnumbered = (unnumberedLabels = new Set<string>());
          let change: ReturnType<typeof planLatexVisualDocumentChange>;
          try {
            change = withFileLineEnding(source, () =>
              planLatexVisualDocumentChange(source, projection, nextContent, boundary, context),
            );
          } finally {
            unnumberedLabels = outer;
          }
          if (!change) return null;
          // An equation the text refers to keeps its number. A list item's body is a change of
          // its own: the document around it holds the references.
          for (const label of unnumbered) {
            outer?.add(label);
            if (latexLosesReferencedLabel(change.source, label)) return null;
          }
          const patches =
            change.edit.source === projection.source
              ? splitAroundLockedCaptions(projection, change.edit.patches)
              : change.edit.patches;
          if (
            !keepsLockedSpans(
              lockedSourceSpans(projection, development && context?.incremental === true),
              patches,
              source,
              change.source,
              true,
            )
          )
            return null;
          // A referenced label that stays keeps what numbers it, and no key is defined twice.
          if (
            change.edit.source === source &&
            (latexMovesReferencedLabel(source, change.source, patches) ||
              latexRepeatsLabel(source, change.source))
          )
            return null;
          const ended =
            change.edit.source === source
              ? protectBlockCommandEnds(source, projection, patches)
              : patches;
          if (ended === change.edit.patches) return change;
          const edit = { ...change.edit, patches: ended };
          if (ended === patches) return { ...change, edit };
          // The inserted delimiter moves every subsequent source range. Prove
          // the new spelling and carry its projection into the next keystroke.
          const guarded = projectLatexSourceEdit(edit, nextContent, declarations ?? undefined);
          return guarded ? { ...change, ...guarded } : null;
        },
      ),
    ),
  );
  if (development && context?.incremental && result) {
    const prior = definitionContexts.get(projection);
    if (prior) carryDefinitionContext(projection, result, prior);
  }
  return result;
}

/**
 * End a command with an empty group if edited prose would turn into part of
 * its name, or if a star or option would attach to a title or contents command.
 */
function protectBlockCommandEnds(
  source: string,
  projection: LatexVisualDocument,
  patches: readonly LatexOwnedSourcePatch[],
): readonly LatexOwnedSourcePatch[] {
  let next = patches;
  for (const block of projection.blocks) {
    const at = block.from + block.source.length - block.source.trimStart().length;
    const attaching = latexAttachingCommandEnd(source, at);
    const word = attaching === null && /^\\[A-Za-z@]+$/u.test(block.source.trim());
    const commandEnd = word ? at + block.source.trim().length : attaching;
    if (commandEnd === null || next.some((patch) => patch.start < commandEnd && patch.end > at))
      continue;
    if (word && !next.some((patch) => patch.start === commandEnd)) continue;
    const ordered = next.toSorted((left, right) => left.start - right.start);
    // Where an original offset lands; text inserted at the command's end follows it.
    const shift = (offset: number) =>
      ordered
        .filter((patch) => patch.end < offset || (patch.end === offset && patch.start < offset))
        .reduce((sum, patch) => sum + patch.replacement.length - (patch.end - patch.start), 0);
    const result = applyDocumentSourcePatches(source, next);
    const end = commandEnd + shift(commandEnd);
    if (
      word
        ? !/[A-Za-z@]/u.test(result.charAt(end))
        : latexAttachingCommandEnd(result, at + shift(at)) === end
    )
      continue;
    const attached = latexSpacesEnd(result, end);
    // The patch whose text holds the attached character, or ends just before it, gets the group.
    let delta = 0;
    let written: LatexOwnedSourcePatch[] | null = null;
    for (const patch of ordered) {
      const from = patch.start + delta;
      if (from > attached) break;
      const place = attached - from;
      if (place <= patch.replacement.length) {
        const replacement = `${patch.replacement.slice(0, place)}{}${patch.replacement.slice(place)}`;
        written = ordered.map((item) => (item === patch ? { ...item, replacement } : item));
        break;
      }
      delta += patch.replacement.length - (patch.end - patch.start);
    }
    next = written ?? [
      ...ordered,
      { start: attached - delta, end: attached - delta, replacement: "{}", expected: "" },
    ];
  }
  return next;
}

function planLatexVisualDocumentChange(
  source: string,
  projection: LatexVisualDocument,
  nextContent: JSONContent,
  boundary: DocumentBoundary,
  context?: {
    rootSource?: string | null;
    setupSource?: string | null;
    allowRootUpdates?: boolean;
    incremental?: boolean;
    onMissingRequirement?: (message: string) => void;
    /** A paste or drop: the locked pieces it brings may be new here. */
    pasted?: boolean;
    items?: LatexItemProof;
    /** For each new block, the block it was, from the edit's own positions (`latexBlockOrigins`). */
    origins?: LatexBlockOrigins | null;
    /** How this container's source reads, when not as a document's body (a list item's). */
    read?: (source: string) => LatexVisualDocument;
    /** What follows this container's source in its file. */
    after?: string;
  },
): LatexVisualDocumentChange | null {
  if (projection.source !== source) return null;
  // Reopening the entire document must read the new offsets. A nested fragment still
  // needs the enclosing document's definitions, even if its own text has changed.
  const reopen = (changed: string, root: string | LatexVisualSetup) => {
    const read = () => projectLatexVisualDocument(changed, 0, root);
    return latexDocumentNamesInForce()?.body === documentBody(source, boundary)
      ? withUpdatedLatexDocumentNames(null, read)
      : read();
  };
  // The origins name this document's blocks: a nested plan has its own.
  const origins =
    context?.origins?.at.length === (nextContent.content ?? []).length ? context.origins : null;
  if (context?.origins) context = { ...context, origins: null };
  // Only the blocks that changed can have wrappers whose runs moved.
  nextContent = latexWrapperRuns(
    nextContent,
    projection.content,
    (before, next) => latexVisualNodeSignature(before) === latexVisualNodeSignature(next),
  );
  if (projection.generated) {
    if (latexVisualNodeSignature(projection.content) === latexVisualNodeSignature(nextContent))
      return { source, edit: { source, patches: [] }, structural: false, projection };
    const { expansion, virtual } = projection.generated;
    const changed = applyLatexVisualDocumentChange(virtual.source, virtual, nextContent, {
      ...context,
      origins,
    });
    if (!changed) return null;
    const virtualEnd = expansion.from + expansion.expanded.length;
    const generatedPatches: LatexOwnedSourcePatch[] = [];
    const directPatches: LatexOwnedSourcePatch[] = [];
    for (const patch of changed.edit.patches) {
      const ownsGenerator =
        patch.start === patch.end
          ? (patch.start > expansion.from && patch.start < virtualEnd) ||
            (patch.start === expansion.from && patch.insertionAffinity === "after") ||
            (patch.start === virtualEnd && patch.insertionAffinity === "before")
          : patch.start < virtualEnd && patch.end > expansion.from;
      if (ownsGenerator) generatedPatches.push(patch);
      else {
        const range = documentLoopSourceRange(expansion, patch.start, patch.end);
        directPatches.push({
          ...patch,
          start: range.from,
          end: range.to,
          expected: source.slice(range.from, range.to),
        });
      }
    }
    const materialized = generatedPatches.length > 0;
    const patches = materialized
      ? [
          ...composeLatexSourcePatches(source, [
            [
              {
                start: expansion.from,
                end: expansion.to,
                expected: expansion.raw,
                replacement: expansion.expanded,
              },
            ],
            generatedPatches,
          ]),
          ...directPatches,
        ]
      : directPatches;
    const result = applyDocumentSourcePatches(source, patches);
    const edit: LatexSourceEdit = {
      source,
      patches,
      ...(changed.edit.root ? { root: changed.edit.root } : {}),
    };
    const parsed = projectLatexVisualDocument(
      result,
      0,
      changed.projection.setup ?? context?.setupSource ?? projection.setup ?? result,
    );
    if (roundTripSignature(parsed.content) !== roundTripSignature(nextContent)) return null;
    return {
      source: result,
      edit,
      structural: changed.structural,
      materializedGenerator: materialized,
      projection: adoptLatexVisualContent(result, nextContent, parsed),
    };
  }
  const declarationSource = context?.setupSource ?? context?.rootSource;
  const setup = declarationSource
    ? visualSetup(declarationSource)
    : (projection.setup ?? visualSetup(source));
  const previous = projection.blocks;
  const next = nextContent.content ?? [];
  // Compare only the two ends of the changed range. Without a transaction
  // (e.g. replaying a draft), a shared prefix and suffix can overlap at equal
  // copies. Only a retained source id can decide which edge survived there.
  const kept = (old: number, index: number) =>
    (!origins || origins.at[index] === old) &&
    (previous[old]!.node === next[index]! ||
      latexVisualNodeSignature(previous[old]!.node) === latexVisualNodeSignature(next[index]!));
  const limit = Math.min(previous.length, next.length);
  let prefix = 0;
  while (prefix < limit && kept(prefix, prefix)) prefix++;
  let suffix = 0;
  const overlap = !origins && previous.length !== next.length;
  while (
    suffix < (overlap ? limit : limit - prefix) &&
    kept(previous.length - 1 - suffix, next.length - 1 - suffix)
  )
    suffix++;
  while (prefix + suffix > limit) {
    const left = previous[prefix - 1]!;
    const right = previous[previous.length - suffix]!;
    const keepLeft = left.id === next[prefix - 1]!.attrs?.sourceId;
    const keepRight = right.id === next[next.length - suffix]!.attrs?.sourceId;
    if (keepLeft === keepRight && left.source !== right.source) return null;
    if (keepRight && !keepLeft) prefix--;
    else suffix--;
  }
  if (prefix === previous.length && prefix === next.length)
    return { source, edit: { source, patches: [] }, structural: false, projection };
  const oldChanged = previous.slice(prefix, previous.length - suffix);
  const newChanged = next.slice(prefix, next.length - suffix);
  if (oldChanged.some((block) => !block.editable)) return null;
  if (newChanged.some(nestsOuterDisplay)) return null;
  const previousNodes = oldChanged.map((block) => block.node);
  if (!keepsLockedMath(previousNodes, newChanged)) return null;
  if (!keepsLockedAtoms(previousNodes, newChanged, context?.pasted === true)) return null;
  // Body definitions change how later blocks read: revalidate the whole document.
  const definitions = previous.some((block) => isLatexBodyDefinition(block.node));
  if (!latexProtectedSourceKept(previousNodes, newChanged, latexVisualNodeSignature)) return null;
  const retainedLocked = lockedBeamerSources(newChanged);
  for (const raw of lockedBeamerSources(previousNodes)) {
    const at = retainedLocked.indexOf(raw);
    if (at < 0) return null;
    retainedLocked.splice(at, 1);
  }
  if (
    !latexBeamerLocksRetained(
      previousNodes,
      newChanged,
      latexVisualNodeSignature,
      oldChanged.flatMap((block) => latexEmptyWrapperLocks(block.source)),
      () => latexKeptOnly(previousNodes, newChanged),
    )
  )
    return null;
  if (
    oldChanged.length === newChanged.length &&
    oldChanged.some(
      (block, index) =>
        block.node.type === "latexDisplayMath" &&
        block.node.attrs?.numberingSource &&
        (newChanged[index]?.type !== "latexDisplayMath" ||
          (!newChanged[index]?.attrs?.numberingSource &&
            serializeNumberedMath(
              { ...newChanged[index]?.attrs, tex: String(newChanged[index]?.attrs?.tex ?? "") },
              block.source,
            ) === null)),
    )
  )
    return null;
  if (
    oldChanged.length === 1 &&
    newChanged.length === 1 &&
    oldChanged[0]?.node.type === "latexRichPreview" &&
    oldChanged[0]?.node.attrs?.kind === "title" &&
    newChanged[0]?.type === "latexRichPreview" &&
    newChanged[0]?.attrs?.kind === "title"
  ) {
    const stages: (readonly DocumentSourcePatch[])[] = [];
    const changedSource = updateTitleMetadata(
      source,
      oldChanged[0]!.node,
      newChanged[0],
      (patches) => {
        stages.push(patches);
      },
      context?.setupSource ?? undefined,
    );
    if (changedSource === null) return null;
    // Declarations other files make stay in force; the edited preamble is the document's own.
    // An environment's body (Elsevier's frontmatter) reads with its document's setup.
    const projected = reopen(
      changedSource,
      context?.setupSource && context.setupSource !== source
        ? context.setupSource
        : latexDocumentBoundary(changedSource)
          ? changedSource
          : setup,
    );
    // An added declaration is an entry from now on: the block is the one the source reads.
    const added =
      addedTitleBlock(oldChanged[0]!.node, newChanged[0], projected.content.content?.[prefix]) ??
      brokenTitleBlock(newChanged[0], projected.content.content?.[prefix]);
    const expected = added
      ? { ...nextContent, content: next.map((node, at) => (at === prefix ? added : node)) }
      : nextContent;
    if (roundTripSignature(projected.content) !== roundTripSignature(expected)) return null;
    return {
      source: changedSource,
      edit: { source, patches: declarationPatches(source, stages) },
      projection: adoptLatexVisualContent(changedSource, expected, projected),
      structural: false,
    };
  }
  const eol = sourceLineEnding(source);
  const split = oldChanged.length === 1 ? splitParagraphSource(oldChanged[0]!, newChanged) : null;
  let listPatches: readonly DocumentSourcePatch[] | undefined;
  const authoredParagraphs = oldChanged.some((block) => isListNode(block.node))
    ? authoredListParagraphs(oldChanged)
    : [];
  const joinedParagraph = listParagraphWriter(authoredParagraphs);
  // A heading's label belongs to one heading: a split or paste that would
  // repeat it is refused rather than saving a duplicate label.
  const headingLabels = (nodes: readonly JSONContent[]) =>
    nodes.flatMap((node) =>
      node.type === "heading" && typeof node.attrs?.referenceLabel === "string"
        ? [node.attrs.referenceLabel]
        : [],
    );
  const previousLabels = headingLabels(previousNodes);
  const nextLabels = headingLabels(newChanged);
  const count = (labels: readonly string[], label: string) =>
    labels.filter((item) => item === label).length;
  if (
    nextLabels.some((label) => count(nextLabels, label) > Math.max(1, count(previousLabels, label)))
  )
    return null;
  if (
    !context?.items &&
    newChanged.some((node) => node.type === "paragraph") &&
    oldChanged.some(
      ({ node }) =>
        isListNode(node) &&
        node.content?.some((item) => latexItemOpener(item) !== null) &&
        !newChanged.some(
          (next) => next.attrs?.sourceId === node.attrs?.sourceId && next.type === node.type,
        ),
    )
  )
    return null;
  const nodeText = (node: JSONContent): string =>
    node.text ?? (node.content ?? []).map(nodeText).join("");
  // Retained headings keep their own source (short title, label, separators):
  // each is matched by its source owner, which only one heading may inherit.
  const claimedHeadings = new Set<LatexVisualSourceBlock>();
  // Joined paragraphs keep their own bytes: the join removes only the break between them.
  const joined =
    !split &&
    oldChanged.length > 1 &&
    newChanged.length === 1 &&
    newChanged[0]!.type === "paragraph" &&
    oldChanged.every(
      (block, index) =>
        block.node.type === "paragraph" &&
        (!index || !source.slice(oldChanged[index - 1]!.to, block.from).trim()),
    )
      ? (exactlyJoinedParagraphs(source, oldChanged, newChanged[0]!, setup) ??
        minimallyPatchedBlock(
          {
            ...oldChanged[0]!,
            source: oldChanged.map((block) => block.source).join(""),
            node: {
              ...oldChanged[0]!.node,
              content: oldChanged.flatMap((block) => block.node.content ?? []),
            },
          },
          newChanged[0]!,
        ))
      : null;
  // When blocks are added or removed, an unchanged block keeps its source, and the first and
  // last changed blocks keep the bytes outside the edit.
  const keptBlocks = new Set<LatexVisualSourceBlock>();
  const resized = oldChanged.length !== newChanged.length;
  const serialized =
    split ??
    (joined === null ? null : [joined]) ??
    newChanged.map((liveNode, index) => {
      const [previousBlock, node] =
        oldChanged.length === newChanged.length && oldChanged[index]
          ? rebasedOnSource(oldChanged[index]!, liveNode)
          : [null, liveNode];
      // A container written over the block in its place tells its own blocks apart the same way.
      if (previousBlock && origins?.place[prefix + index] === prefix + index)
        latexWithInnerOrigins(node, origins.inner[prefix + index] ?? null);
      if (resized) {
        // With the edit's positions, only the block a node was keeps its source.
        const origin = origins?.at[prefix + index];
        const same = oldChanged.find(
          (block, at) =>
            !keptBlocks.has(block) &&
            (origins ? origin === prefix + at : block.id === node.attrs?.sourceId) &&
            latexVisualNodeSignature(block.node) === latexVisualNodeSignature(node),
        );
        if (same) {
          keptBlocks.add(same);
          // A structural edit rebuilds the gaps. Carry a kept paragraph break's own
          // comment with it so preserveSourceComments won't move it to the end.
          if (same.to < oldChanged.at(-1)!.to && /^\\par(?:\{\})?$/u.test(same.source)) {
            const note = /^[ \t]*%[^\r\n]*/u.exec(source.slice(same.to))?.[0];
            if (note) return same.source + note;
          }
          return same.source;
        }
      }
      const edge = resized
        ? (index === 0
            ? [oldChanged[0]]
            : index === newChanged.length - 1
              ? [oldChanged.at(-1)]
              : []
          )
            .filter((block) => block && block.node.type === node.type && node.content?.length)
            .at(0)
        : undefined;
      const owners =
        node.type === "heading" && node.attrs?.sourceId != null
          ? oldChanged.filter(
              (block) =>
                block.node.type === "heading" &&
                block.node.attrs?.sourceId === node.attrs!.sourceId,
            )
          : [];
      if (owners.length === 1) {
        const owner = owners[0]!;
        const shortTitle = latexHeadingSource(owner.source)?.shortTitle;
        if (claimedHeadings.has(owner)) {
          if (shortTitle) return null;
        } else {
          claimedHeadings.add(owner);
          if (owner !== previousBlock) {
            const patched = minimallyPatchedBlock(owner, node);
            if (patched !== null || shortTitle) return patched;
          }
        }
      }
      if (previousBlock && isListNode(previousBlock.node) && isListNode(node))
        return serializeLosslessList(
          node,
          previousBlock.node,
          oldChanged.length === 1
            ? (patches) => {
                listPatches = patches;
              }
            : undefined,
          setup,
          context?.items,
        );
      if (
        node.type === "latexRichPreview" &&
        (node.attrs?.kind === "documentCommand" || node.attrs?.kind === "title")
      ) {
        // Title edits update the declaration's source without replacing the live
        // editor. A later structural edit must not restore its older raw attribute.
        const originals = previous.filter(
          (block) =>
            node.attrs?.sourceId != null &&
            block.node.attrs?.sourceId === node.attrs.sourceId &&
            latexVisualNodeSignature(block.node) === latexVisualNodeSignature(node),
        );
        if (originals.length === 1) return originals[0]!.source;
        // A letter line changes only its own argument.
        if (
          previousBlock?.node.attrs?.environment === node.attrs?.environment &&
          previousBlock?.node.attrs?.sourceMeta?.bodyEditable === true
        )
          return latexLetterLineSource(previousBlock.source, String(node.attrs.body ?? ""));
        if (
          previousBlock?.node.attrs?.environment === node.attrs?.environment &&
          Array.isArray(previousBlock?.node.attrs?.pieces) &&
          Array.isArray(node.attrs?.pieces)
        ) {
          const preamble = setup.math.packages.preamble;
          const begin = findDelimiter(source, "\\begin{document}", 0);
          const fields = latexFrontMatterFields(
            preamble || (begin < 0 ? source : source.slice(0, begin)),
          );
          const own = frontMatterOwnNames(source, preamble);
          return latexKeywordPiecesSource(
            previousBlock.source,
            (field) => fieldReading(own, fields, field),
            previousBlock.node.attrs.pieces,
            node.attrs.pieces,
          );
        }
      }
      // Read only for a structure: finding the document's body scans all of its source.
      const nestedRoot = () =>
        context?.setupSource ?? (source.includes("\\begin{document}") ? source : null);
      if (node.type === "latexScientific" && node.attrs?.layout)
        return patchPageLayoutStructure(
          previousBlock?.node.type === "latexScientific" &&
            previousBlock.node.attrs?.sourceId === node.attrs.sourceId &&
            previousBlock.node.attrs?.layout?.kind === node.attrs.layout.kind
            ? previousBlock.source
            : String(node.attrs.raw ?? ""),
          node,
          setup,
          nestedRoot(),
          previousBlock?.node,
        );
      if (previousBlock?.node.type === "latexScientific" && node.type === "latexScientific")
        return patchScientificStructure(previousBlock, node, nestedRoot(), setup);
      const display = previousBlock ? patchedDisplayMathBody(previousBlock, node) : undefined;
      if (display !== undefined) return display;
      if (previousBlock?.node.type === "blockquote" && node.type === "blockquote") {
        const quote = patchedBlockquote(previousBlock, node, setup);
        if (quote !== undefined) return quote;
      }
      if (
        previousBlock?.node.type === "latexDisplayMath" &&
        previousBlock.node.attrs?.numberingSource
      )
        return serializeNumberedMath(
          { ...node.attrs, tex: String(node.attrs?.tex ?? "") },
          previousBlock.source,
        );
      let commandPart = false;
      const patched = previousBlock ?? edge;
      const minimal = patched
        ? minimallyPatchedBlock(patched, node, true, () => {
            commandPart = true;
          })
        : null;
      if (minimal !== null && edge) keptBlocks.add(edge);
      // Part of a command's printed text changed and no narrow patch proves it: refuse
      // rather than rewrite the paragraph around it.
      if (minimal === null && commandPart) return null;
      if (
        previousBlock?.node.type === "latexRichPreview" &&
        ["scientific", "abstract"].includes(String(previousBlock.node.attrs?.kind)) &&
        node.type === previousBlock.node.type &&
        node.attrs?.kind === previousBlock.node.attrs?.kind
      )
        return patchRichTextBlock(previousBlock, node);
      if (node.type === "latexRichPreview" && node.attrs?.sourceMeta?.literal === true)
        return serializeLatexVisualBlock(node);
      const authored = minimal ?? joinedParagraph(node);
      if (authored !== null) return authored;
      // Overlay commands keep their bytes only through the narrow patch, never a rewrite.
      if (latexBeamerLocks([node]).length) return null;
      if (node.type === "heading") {
        // A short title has no place in the heading model: patch its source or refuse.
        const authoredHeading = owners[0];
        if (authoredHeading && latexHeadingSource(authoredHeading.source)?.shortTitle)
          return authoredHeading === previousBlock
            ? null
            : minimallyPatchedBlock(authoredHeading, node);
      }
      // Rewriting a paragraph would modernize its untouched legacy font groups.
      if (oldChanged.some((block) => modernizesLegacyFonts(block))) return null;
      if (node.type === "heading" && typeof node.attrs?.latexSource === "string")
        return latexAuthoredHeadingSource(node)?.replace(/\r?\n/gu, eol) ?? null;
      // No narrow patch: writing an edited block anew would respell its untouched source, and
      // a heading, quote or list made into other blocks would lose its label, marker or wrapper.
      if (
        previousBlock &&
        (SOURCE_WRAPPERS.has(previousBlock.node.type ?? "")
          ? previousBlock.node.type !== node.type || respellsProse(previousBlock)
          : respellsProse(previousBlock) &&
            (node.type === previousBlock.node.type ||
              nodeText(node).includes(nodeText(previousBlock.node))))
      )
        return null;
      const rendered = serializeLatexVisualBlock(node);
      // Retained source keeps its own line endings; only a new table takes the
      // file's. A table is new unless it replaces its own table block: equal
      // text proves nothing (edited tables differ, copies match).
      const insertedTable =
        node.type === "latexRichPreview" &&
        node.attrs?.kind === "table" &&
        !oldChanged.some(
          (block) =>
            block.node.type === "latexRichPreview" &&
            block.node.attrs?.kind === "table" &&
            node.attrs?.sourceId != null &&
            block.node.attrs?.sourceId === node.attrs.sourceId,
        );
      const retained =
        typeof node.attrs?.raw === "string" && node.attrs.raw.length > 0 && !insertedTable;
      return (retained ? rendered : rendered?.replace(/\r?\n/gu, eol)) ?? null;
    });
  if (serialized.some((value) => value === null)) return null;
  // A block that was neither kept nor patched was written anew: refuse when that respells it.
  // The first and last may keep part of their text; another one survives whole or not at all.
  if (resized && newChanged.length && !split && joined === null) {
    const changedText = newChanged.map(nodeText).join("\n");
    if (
      oldChanged.some(
        (block, index) =>
          !keptBlocks.has(block) &&
          respellsProse(block) &&
          (index === 0 ||
            index === oldChanged.length - 1 ||
            (nodeText(block.node) && changedText.includes(nodeText(block.node)))),
      )
    )
      return null;
  }
  let from = oldChanged[0]?.from ?? previous[prefix]?.from ?? previous.at(-1)?.to ?? source.length;
  let to = oldChanged.at(-1)?.to ?? from;
  const sourceGaps = oldChanged
    .slice(1)
    .map((block, index) => source.slice(oldChanged[index]!.to, block.from));
  const hasContentsGap = sourceGaps.some((gap) => {
    const at = findDelimiter(gap, "\\addcontentsline", 0);
    return at >= 0 && contentsEntry(gap, at) !== null;
  });
  // Keep explicit contents metadata at its existing boundary. Refuse a
  // structural change that cannot retain that boundary instead of deleting it.
  if (hasContentsGap && oldChanged.length !== newChanged.length) return null;
  let replacement = serialized
    .map(
      (block, index) =>
        block +
        (index < serialized.length - 1
          ? oldChanged.length === newChanged.length
            ? sourceGaps[index]!
            : eol + eol
          : ""),
    )
    .join("");
  // Own only whitespace at the edited boundaries. Otherwise inserting/deleting
  // a block leaves old separators behind and blank lines accumulate over time.
  let deletion: { gap: string; before: boolean; after: boolean } | null = null;
  // Deleting whole blocks removes them and one separator; the other gap stays as written.
  const removal =
    oldChanged.length && !newChanged.length
      ? latexGapDeletion(
          source,
          from,
          to,
          previous[prefix - 1],
          previous[previous.length - suffix],
          eol,
        )
      : null;
  if (removal) ({ from, to, replacement } = removal);
  else if (oldChanged.length !== newChanged.length) {
    const before = previous[prefix - 1];
    const after = previous[previous.length - suffix];
    // A deleted block takes the comment on its closing line with it into the removed range,
    // so the comments that survive are placed together on lines of their own.
    if (!replacement && after && /^(?:\s|%[^\r\n]*)*$/u.test(source.slice(to, after.from)))
      to = after.from;
    else if (!replacement && !after)
      to += /^[\t ]*%[^\r\n]*/u.exec(source.slice(to))?.[0].length ?? 0;
    // A new paragraph is a blank line and its text, beside any block; a display beside a
    // display keeps math's single line end.
    const inserted =
      (before?.node.type === "latexDisplayMath" || after?.node.type === "latexDisplayMath") &&
      !newChanged.every((node) => node.type === "paragraph")
        ? null
        : !oldChanged.length && (!after || after.from === from)
          ? latexGapInsertion(source, before, after, eol)
          : null;
    if (inserted && replacement) {
      from = to = inserted.at;
      replacement = inserted.before + replacement + inserted.after;
    }
    // A split or join keeps the spacing around the paragraph; an empty part takes a blank line.
    // Otherwise an edge block that stays the same kind keeps the gap it had.
    const same = (index: number) =>
      split === null &&
      joined === null &&
      !!replacement &&
      oldChanged.at(index)?.node.type === newChanged.at(index)?.type;
    const keepsBefore =
      !!inserted || joined !== null || (split !== null && split[0] !== "\\par") || same(0);
    const keepsAfter =
      !!inserted || joined !== null || (split !== null && split.at(-1) !== "\\par") || same(-1);
    if (!keepsBefore && before && /^\s*$/u.test(source.slice(before.to, from))) from = before.to;
    if (!keepsAfter && after && /^\s*$/u.test(source.slice(to, after.from))) to = after.from;
    const originalGap = before && after ? source.slice(before.to, after.from) : "";
    const gap =
      (before?.node.type === "latexDisplayMath" || after?.node.type === "latexDisplayMath") &&
      /^\s*$/u.test(originalGap) &&
      !/\r?\n[\t ]*\r?\n/u.test(originalGap)
        ? eol
        : eol + eol;
    if (replacement) {
      if (!keepsBefore && before && from === before.to) replacement = gap + replacement;
      if (!keepsAfter && after && to === after.from) replacement += gap;
    } else {
      if (before && after && from === before.to && to === after.from) replacement = gap;
      deletion = {
        gap,
        before: !!before && from === before.to,
        after: !!after && to === after.from,
      };
    }
  }
  // Each whole item proved removed by the maps takes its own comments. The
  // block patches and the read-back check use exactly the same source intervals.
  const retainedSource = (start: number, end: number) => {
    let original = source.slice(start, end);
    for (const range of context?.items?.removed.toReversed() ?? []) {
      if (range.from >= start && range.to <= end)
        original = original.slice(0, range.from - start) + original.slice(range.to - start);
    }
    return original;
  };
  const withComments = removal
    ? replacement
    : preserveSourceComments(
        retainedSource(from, to),
        replacement,
        eol,
        source.slice(to) + (context?.after ?? ""),
        movablePieces(previousNodes),
      );
  // A lifted or joined list item keeps its comments in place or not at all.
  if (!deletion && authoredParagraphs.length && withComments !== replacement) return null;
  if (deletion && withComments !== replacement) {
    replacement = withComments;
    if (deletion.before && !/^\r?\n/u.test(replacement)) replacement = deletion.gap + replacement;
    if (deletion.after && deletion.gap !== eol && !/\r?\n[\t ]*\r?\n$/u.test(replacement))
      replacement += eol;
  } else replacement = withComments;
  if (replacement && from > 0 && source[from - 1] !== "\n" && !/^\r?\n/u.test(replacement)) {
    const precedingLine = source.slice(source.lastIndexOf("\n", from - 1) + 1, from);
    if (
      precedingLine.includes("%") &&
      latexCommentRanges(precedingLine).at(-1)?.to === precedingLine.length
    )
      replacement = eol + replacement;
  }
  let changedSource = source.slice(0, from) + replacement + source.slice(to);
  // Text right after a switch can extend it: X typed after \raggedright{} or "plus 2pt"
  // after \vskip 1pt. The switch must still end where it did.
  const switchBefore = previous[prefix - 1];
  const switchEnd = switchBefore && latexBlockSwitchEnd(source.slice(switchBefore.from));
  // With the delimiter written, the switch and the paragraph are read again together, so
  // each keeps its own bytes: the gap and comment lines stay out of the paragraph's range.
  let delimited = false;
  if (
    switchBefore &&
    isLatexBlockSwitch(switchBefore.node) &&
    latexBlockSwitchEnd(changedSource.slice(switchBefore.from)) !== switchEnd
  ) {
    // Typed text TeX would read as the switch's star or option ([ or * after
    // \linenumbers) stays prose behind {}, which ends the command; anything else is refused.
    const at = switchEnd === null || switchEnd === undefined ? -1 : switchBefore.from + switchEnd;
    if (at < 0 || at > from) return null;
    const written = `${source.slice(0, at)}{}${source.slice(at, from)}${replacement}${source.slice(to)}`;
    if (latexBlockSwitchEnd(written.slice(switchBefore.from)) !== switchEnd! + 2) return null;
    replacement = `{}${source.slice(at, from)}${replacement}`;
    from = at;
    changedSource = written;
    delimited = true;
  }
  let rootEdit: LatexSourceEdit["root"];
  const ownPreamble = boundary !== null;
  const root = context?.rootSource ?? (ownPreamble ? source : null);
  let setupSource = context?.setupSource ?? root;
  let preamblePatches: readonly LatexOwnedSourcePatch[] = [];
  const previousEnvironments = scientificEnvironments(previousNodes);
  const addedEnvironments = new Set(
    [...scientificEnvironments(newChanged)].filter(
      (environment) => !previousEnvironments.has(environment),
    ),
  );
  // Inspect newly introduced source and structures. Existing commands must not
  // make an ordinary text edit depend on resolving the root document.
  const beforeCommands = activeLatexSource(oldChanged.map((block) => block.source).join(eol + eol));
  const previousPackages = requiredObjectPackages(previousNodes);
  // A command the source already has needs nothing new, even one that shows no text (an
  // emptied \colorbox{red}{} typed into again).
  const afterCommands = activeLatexSource(replacement);
  const previousCommands = newLatexCommandPackages("", beforeCommands, root ?? undefined);
  const requiredPackages = new Set([
    ...[...requiredObjectPackages(newChanged)].filter(
      (name) => !previousPackages.has(name) && !previousCommands.has(name),
    ),
    ...newMathSymbolPackages(beforeCommands, afterCommands),
    ...newLatexCommandPackages(beforeCommands, afterCommands, root ?? undefined),
  ]);
  const needsDirectionSetup =
    introducesLatexParagraphDirection(previousNodes, newChanged) &&
    !latexParagraphDirectionSupported(setupSource ?? "");
  if (addedEnvironments.size || requiredPackages.size || needsDirectionSetup) {
    const missingRoot = () => {
      context?.onMissingRequirement?.(
        "Choose the root document before inserting content that needs LaTeX packages or declarations.",
      );
      return null;
    };
    if (!setupSource || latexDocumentBoundary(setupSource) === null) return missingRoot();
    // Preparing the assembled setup reads each stage's output. Writing the physical
    // root checks the assembled declarations, including those supplied by other files.
    const prepare = (destination: string, declarations?: string, record?: RecordPatches) => {
      let result = ensureLatexPackages(destination, requiredPackages, eol, record, declarations);
      result = ensureLatexMenuColors(result, replacement, eol, record, declarations);
      result = ensureMathSymbolDefinitions(result, replacement, eol, record, declarations);
      result = ensureScientificEnvironmentDeclarations(
        result,
        addedEnvironments,
        eol,
        record,
        declarations,
      );
      if (!needsDirectionSetup) return result;
      const direction = prepareLatexParagraphDirectionSetup(result);
      if (!direction) return null;
      record?.(direction.patches);
      return direction.source;
    };
    const preparedSetup = prepare(setupSource);
    if (preparedSetup === null) return null;
    if (preparedSetup !== setupSource) {
      if (!root || latexDocumentBoundary(root) === null) return missingRoot();
      const stages: (readonly DocumentSourcePatch[])[] = [];
      const prepared = prepare(root, setupSource, (patches) => stages.push(patches));
      if (prepared === null) return null;
      preamblePatches = declarationPatches(root, stages);
      if (prepared !== root) {
        if (!ownPreamble && !context?.allowRootUpdates) {
          context?.onMissingRequirement?.(
            "This insertion needs packages or declarations in the root document. Add them in the root's Source view, then try again.",
          );
          return null;
        }
        if (ownPreamble && root === source) {
          // Declaration patches and the body range share original coordinates.
          changedSource = applyDocumentSourcePatches(source, [
            ...preamblePatches,
            { start: from, end: to, replacement, expected: source.slice(from, to) },
          ]);
        } else {
          rootEdit = { source: root, patches: preamblePatches };
          preamblePatches = [];
        }
      }
    }
    setupSource = preparedSetup;
  }
  const bodyPatch = latexOwnedSourcePatch(
    source,
    from,
    to,
    replacement,
    from === to ? (previous[prefix - 1] ? "before" : "after") : undefined,
  );
  const bodyPatches = listPatches
    ? listPatches.map((patch) => ({
        ...patch,
        start: oldChanged[0]!.from + patch.start,
        end: oldChanged[0]!.from + patch.end,
      }))
    : oldChanged.length > 1 && oldChanged.length === newChanged.length
      ? oldChanged.flatMap((block, index) => {
          const value = preserveSourceComments(
            retainedSource(block.from, block.to),
            serialized[index]!,
            eol,
            source.slice(block.to),
            movablePieces([block.node]),
          );
          const patch = latexOwnedSourcePatch(source, block.from, block.to, value);
          return patch ? [patch] : [];
        })
      : (latexWrappingPatches(source, from, to, replacement) ?? (bodyPatch ? [bodyPatch] : []));
  const edit: LatexSourceEdit = {
    source,
    patches: [...preamblePatches, ...bodyPatches],
    ...(rootEdit ? { root: rootEdit } : {}),
  };
  if (applyDocumentSourcePatches(source, edit.patches) !== changedSource) return null;
  // Earlier body definitions decide how a block reads. An edit that neither removes nor
  // makes one leaves every later block's reading as it was, so it is checked locally too.
  const readingSetups =
    definitions &&
    !rootEdit &&
    !preamblePatches.length &&
    (setupSource ? visualSetup(setupSource) : setup) ===
      (projection.setup ?? visualSetup(projection.source))
      ? blockReadingSetups(projection)
      : null;
  const localSetup = !definitions
    ? (setupSource ?? setup)
    : readingSetups && oldChanged.length === 1 && !isLatexBodyDefinition(oldChanged[0]!.node)
      ? readingSetups[prefix]!()
      : null;
  const liveRange = { from, to: from + replacement.length, source: replacement };
  const replaceBlock = (changed: LatexVisualSourceBlock) => {
    const delta = liveRange.to - to;
    return previous.map((block, index) =>
      index === prefix
        ? changed
        : index > prefix
          ? { ...block, from: block.from + delta, to: block.to + delta }
          : block,
    );
  };
  // Local edits cannot change neighboring syntax. Validate only the replacement
  // block; keep the original source and mappings for all unaffected blocks.
  if (
    localSetup !== null &&
    !delimited &&
    oldChanged.length === 1 &&
    newChanged.length === 1 &&
    // A block of another kind can join its neighbours: the window check below reads them.
    oldChanged[0]!.node.type === newChanged[0]!.type &&
    changedSource === source.slice(0, from) + replacement + source.slice(to) &&
    !isListNode(newChanged[0]) &&
    !["title", "toc"].includes(String(newChanged[0]!.attrs?.kind))
  ) {
    const parsed = projectLatexVisualDocument(replacement, 0, localSetup);
    if (
      parsed.blocks.length === 1 &&
      !isLatexBodyDefinition(parsed.blocks[0]!.node) &&
      roundTripSignature(parsed.blocks[0]!.node) === roundTripSignature(newChanged[0]!)
    ) {
      if (context?.incremental) traceLive("block", [prefix, replacement.length]);
      const parsedBlock = parsed.blocks[0]!;
      const live = adoptLatexNode(newChanged[0]!, parsedBlock.node, false);
      const blocks = replaceBlock({
        ...parsedBlock,
        id: previous[prefix]!.id,
        // The live paragraph owns the whole patch, including boundary spaces that
        // reopening trims. Otherwise undo would strand them outside the block.
        ...(live.type === "paragraph"
          ? liveRange
          : { from: from + parsedBlock.from, to: from + parsedBlock.to }),
        node: live,
        sourceNode: parsedBlock.node,
      });
      return {
        source: changedSource,
        edit,
        structural: false,
        projection: {
          ...projection,
          ...(parsed.setup && !definitions ? { setup: parsed.setup } : {}),
          source: changedSource,
          content:
            live === newChanged[0]
              ? nextContent
              : { ...nextContent, content: blocks.map((block) => block.node) },
          blocks,
          supportedBlocks:
            projection.supportedBlocks -
            Number(oldChanged[0]!.editable) +
            Number(parsed.blocks[0]!.editable),
          rawBlocks:
            projection.rawBlocks +
            Number(oldChanged[0]!.editable) -
            Number(parsed.blocks[0]!.editable),
        },
      };
    }
  }
  // Reject a transaction that the supported projection cannot round-trip.
  if (!rootEdit && !preamblePatches.length && (!definitions || readingSetups)) {
    const local = projectLocalSourceEdit(
      projection,
      changedSource,
      nextContent,
      edit.patches,
      setupSource ?? setup,
    );
    if (local)
      return {
        source: changedSource,
        edit,
        structural: oldChanged.length !== newChanged.length,
        projection: local,
      };
  }
  const projected = context?.read?.(changedSource) ?? reopen(changedSource, setupSource ?? setup);
  if (roundTripSignature(projected.content) !== roundTripSignature(nextContent)) {
    const oldBlock = oldChanged[0];
    const newBlock = newChanged[0];
    // An unsupported mark can serialize to nothing. Check the words too, allowing
    // TeX spacing, dashes and accents read back as precomposed characters.
    const printedText = (node: JSONContent) => prose(nodeText(node)).normalize("NFC").trim();
    const nonText = (node: JSONContent): JSONContent => ({
      ...node,
      ...(node.content
        ? { content: node.content.filter((child) => child.type !== "text").map(nonText) }
        : {}),
    });
    const hasMultilineText = (node: JSONContent): boolean =>
      (node.type === "text" && /[\r\n]/u.test(node.text ?? "")) ||
      (node.content?.some(hasMultilineText) ?? false);
    if (
      oldChanged.length !== 1 ||
      newChanged.length !== 1 ||
      !oldBlock?.editable ||
      !newBlock ||
      !["paragraph", "heading", "blockquote", "bulletList", "orderedList"].includes(
        newBlock.type ?? "",
      ) ||
      latexVisualNodeSignature(nonText(oldBlock.node)) !==
        latexVisualNodeSignature(nonText(newBlock)) ||
      hasMultilineText(newBlock) ||
      rootEdit ||
      changedSource !== source.slice(0, from) + replacement + source.slice(to) ||
      // The source must still contain the same commands and formulas, so text
      // joined to a control word cannot run a different macro.
      !projected.blocks.some(
        (block) =>
          block.from === from &&
          printedText(block.node) === printedText(newBlock) &&
          latexVisualNodeSignature(nonText(block.node)) ===
            latexVisualNodeSignature(nonText(newBlock)),
      )
    )
      return null;
    // Preserve the live spelling and source ranges for the next edit.
    const blocks = replaceBlock({ ...oldBlock, ...liveRange, node: newBlock });
    return {
      source: changedSource,
      edit,
      structural: false,
      projection: { ...projection, source: changedSource, content: nextContent, blocks },
    };
  }
  return {
    source: changedSource,
    edit,
    projection: adoptLatexVisualContent(changedSource, nextContent, projected),
    structural: oldChanged.length !== 1 || newChanged.length !== 1,
  };
}
