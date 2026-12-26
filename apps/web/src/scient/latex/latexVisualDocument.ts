import { liveEnabled, traceLive } from "./scientTeXSchedule";
import { isLatexListCompared } from "./latexListAttributes";
import type { JSONContent } from "@tiptap/core";
import { latexWrappingPatches } from "./latexWrappingPatches";
import { latexApostropheSeparated, latexWrittenApostrophes } from "./latexApostropheText";
import { latexWithoutEmptiedParagraphs } from "./latexEmptiedParagraphs";
import {
  latexInnerOrigins,
  latexWithInnerOrigins,
  type LatexBlockOrigins,
} from "./latexBlockOrigins";
import { latexGapDeletion, latexGapInsertion, latexSplitBodies } from "./latexGaps";
import { latexParagraphSplice } from "./latexParagraphSplice";
import {
  introducesLatexParagraphDirection,
  latexParagraphDirectionSupported,
  prepareLatexParagraphDirectionSetup,
} from "./latexParagraphDirectionSetup";
import { latexDirectionMark, latexDocumentLanguage } from "./latexLanguage";
import { unsupportedMathOption } from "./mathOptionalMacros";
import {
  latexClassCommand,
  latexDocumentOwnNames,
  latexOwnCommandMayChangeState,
} from "./latexDocumentOwnCommands";
import {
  LATEX_FRONT_MATTER_FIELD_NAMES,
  latexClassColumns,
  latexFrontMatterFields,
  type LatexFrontMatterFields,
} from "./latexFrontMatterFields";
import { latexFrontMatterRegion } from "./latexFrontMatterRegion";
import {
  declaresLetterValue,
  latexLetterDeclarations,
  type LatexLetterValues,
} from "./latexLetterValues";
import {
  type LatexSourceRange,
  latexSourceArgument,
  latexSourceCommands,
  latexCommands,
  latexWithoutComments,
  latexPreambleEnd,
  latexDocumentBoundary,
  maskLatexSource,
  composeLatexSourcePatches,
  latexCommentRanges as sourceCommentRanges,
  latexVerbatimArgumentEnd,
  latexSpacesEnd,
} from "./latexSourceSyntax";
import {
  applyDocumentSourcePatches,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";
import {
  latexOwnedSourcePatch,
  type LatexOwnedSourcePatch,
  type LatexSourceEdit,
} from "./latexSourceEditPlan";
import { setLatexEnvironmentOption } from "./latexObjectProperties";
import {
  latexTableColumns,
  latexTableColumnTypes,
  latexTableMultirow,
  latexTableWrapper,
  latexTableRowPrefix,
  latexTableRowTerminator,
  latexTableSplit,
  latexTableCaptionSlot,
  latexTableHasLiteral,
  latexTableHasUnclosedLiteral,
  latexTableSourceShape,
  type LatexTableRule,
} from "./latexTableAuthoring";
import { latexGraphicsOptions, latexGraphicsLength } from "./latexGraphics";
import { isLatexTikz, latexTikzEnd } from "./latexTikz";
import { commutativeDiagram } from "./latexCommutativeDiagram";
import {
  latexAlgorithmWordsDefined,
  parseLatexAlgorithm,
  algorithmLineSource,
  algorithmRowIdentity,
  latexAlgorithm2eOptions,
  type AlgorithmDialect,
  type AlgorithmSegment,
  algorithmBlockPairs,
  algorithmKeywords,
} from "./latexAlgorithm";
import {
  expandLatexDocumentLoop,
  documentLoopSourceRange,
  type DocumentLoopExpansion,
} from "./latexDocumentLoops";
import {
  latexDocumentColors,
  latexColorCss,
  latexColorMarkSource,
  latexColorBoxOpening,
  latexColorBoxSplit,
  expandColorBoxLoop,
} from "./latexColorBoxes";
import { latexBasicBoxOpening } from "./latexBasicBoxes";
import { latexFramedFigureOpening } from "./latexFramedFigure";
import { latexMacroLayout, latexClassPanel, scopedTextTemplate } from "./latexMacroLayouts";
import {
  latexContentWrapper,
  latexContentFloat,
  latexContentHeading,
  latexContentHeadingMacros,
  latexContentBoundary,
  latexContentDeclarations,
  latexContentCallCounts,
} from "./latexContentLayouts";
import {
  isLatexFrontMatterDeclaration,
  isLatexMaketitle,
  isLatexTitleBlockCommand,
  latexCounterLabel,
  latexDocumentCommand,
  latexLetterCommand,
  latexAttachingCommandEnd,
  latexTitleDeclarations,
  latexTitleDeclarationList,
} from "./latexDocumentStructure";
import {
  isOuterLatexDisplayEnvironment,
  isEditableLatexDisplayEnvironment,
  isFixedMathGrid,
} from "./latexDisplayMathKinds";
import {
  latexBodyDefinitionRun,
  latexBodyStatementRun,
  latexChangesNumbering,
  latexDocumentMathSetup,
  type LatexBodyDefinition,
} from "./latexDocumentMacros";
import {
  latexDefinitionSpans,
  latexWithoutNamedDefinitions,
  latexDocumentNames,
  latexUnreadEffects,
  type LatexDocumentNames,
} from "./latexDocumentRedefinitions";
import { latexHeadingSource, patchLatexHeadingSource } from "./latexHeadingSource";
import { latexNoteSource } from "./latexNoteSource";
import { latexMovesReferencedLabel } from "./latexLabelOwners";
import { latexItemOpener, type LatexItemProof } from "./latexItemOwners";
import { latexRepeatsLabel } from "./latexLabelAuthoring";
import { latexFrontMatterText, latexMathGlyphs } from "./latexFrontMatter";
import {
  latexFieldPiecesEdit,
  latexFieldPieces,
  latexFieldPiecesText,
  latexFieldPrintedText,
  latexFieldPieceSource,
  type LatexFieldPiece,
  type LatexFieldReading,
} from "./latexFieldPieces";
import { latexEnvironmentDeclarations } from "./latexEnvironmentDeclarations";
import { latexConditionalEnd, latexLeadConditionals } from "./latexConditionalSpans";
import { latexExamBodySettings } from "./latexExamBody";
import { type LatexOwnText, latexConditionalHere, latexOwnTextOf } from "./latexOwnText";
import {
  latexExamCommandSignature,
  latexExamItemCommand,
  latexExamItemMovesPlainly,
  latexExamItemOpening,
  latexExamListCounter,
  latexExamListOpening,
  latexExamNestedEnvironment,
  latexExamOpeningIdentity,
  latexExamOpeningIn,
  latexExamSetup,
  type LatexExamItem,
  type LatexExamListKind,
} from "./latexExamLists";
import {
  isLatexSlideLayout,
  isProtectedLatexBeamerNode,
  LATEX_BEAMER_ATOM,
  LATEX_BEAMER_MARK,
  latexBeamerBlockEnd,
  latexBeamerInlineAtom,
  latexBeamerLocks,
  latexBeamerLocksRetained,
  latexEmptyWrapperLocks,
  isLatexEmptyWrapper,
  latexEmptyWrapperNode,
  latexWithoutWrapperRuns,
  latexWrapperKeys,
  LATEX_SOURCE_PIECE,
  latexBeamerSetup,
  latexInlineWrapper,
  latexWrapperRuns,
  type LatexWrapperRuns,
  latexItemOpeningEnd,
  latexItemSpecificationEnd,
  latexListOverlayShown,
  latexInlineWrapperMark,
  latexInlineWrapperSource,
  parseLatexBeamerBlock,
  patchLatexBeamerBlock,
  withinLatexSlideBody,
  withLatexBeamerSetup,
  type LatexBeamerHooks,
} from "./latexBeamer";
import {
  latexSliceInsertions,
  latexWithoutEmptied,
  latexWithoutSlices,
} from "./latexWrapperSlices";
import {
  latexCodeEdit,
  latexKeptEnds,
  latexKeptPairs,
  latexKeptRunsHold,
  latexKeptStretch,
  latexFieldChange,
  latexProseEdit,
  withLatexEdit,
  type LatexCodeEdit,
  type LatexFieldChange,
} from "./latexEditRanges";
import { latexGapOutsideMarks } from "./latexGapMarks";
import {
  isLatexBlockSwitch,
  latexBlockSwitchEnd,
  latexDocumentDefines,
  latexDocumentDefinition,
  latexDocumentNamesInForce,
  withLatexDocumentDefinitions,
  withUpdatedLatexDocumentNames,
  latexBlockSwitchNode,
  latexDeclarationSwitchEnd,
  latexRedeclaredSwitchEnd,
} from "./latexBlockSwitches";
import {
  latexCounterChange,
  latexCounterChangeThen,
  latexCounterStepStyle,
  latexListPresentation,
  latexEnumerateCounter,
  withinLatexEnumerate,
} from "./latexListCounters";
import {
  latexCommandSignature,
  latexDefinitionSites,
  latexPreambleDefinedNames,
  latexFillsOpenSlot,
  readLatexSignature,
  type LatexOpenSlot,
} from "./latexCommandSignatures";
import {
  latexEnvironmentContainer,
  latexEnvironmentContainerDefinitions,
  latexEnvironmentContainerLayout,
  latexProtectedSourceKept,
} from "./latexEnvironmentContainers";
import {
  latexListBullet,
  latexListLabelPresentation,
  latexListLead,
  latexListOptionsSource,
  parseLatexListOptions,
} from "./latexListOptions";
import {
  latexPageLayoutOpening,
  latexLayoutSpacing,
  latexMinipageSeparator,
  latexLayoutLength,
} from "./latexPageLayouts";
import {
  expandLongTableRows,
  longTableSections,
  longTableVisibleBody,
  physicalLongTablePatches,
} from "./latexLongTable";
import {
  activeLatexSource,
  inlineLatexLiteral,
  inlineLatexLiteralSource,
  latexInlineLiteralLocked,
  latexLiteralFileInput,
  latexLiteralObject,
  latexLiteralBlockState,
  withLatexLiteralPlace,
  withLatexLiteralSettings,
  latexVerbatimPresentation,
  LATEX_LITERAL_BLOCK_ENVIRONMENTS,
  latexListingPresentation,
} from "./latexLiteral";
import {
  LATEX_INLINE_MARKS,
  latexFontGroupSource,
  latexMarkKey,
  latexMarkNode,
  containsLatexLegacyFontSwitch,
  latexTextDeclarationAt,
  latexTextMarkSource,
  withLatexTextMark,
} from "./latexTextFormatting";
import {
  patchNumberedMathSource,
  fixedMathGrid,
  projectMathNumbering,
  subequationAlignment,
  singleMathReferenceLabel,
  withMathReferenceLabel,
  withMathNumbering,
} from "./latexMathNumbering";
import { MATH_SYMBOLS, newMathSymbolPackages } from "./mathSymbols";
import {
  ensureLatexPackages,
  ensureLatexMenuColors,
  latexPackageInventory,
  newLatexCommandPackages,
} from "./latexPackages";
import {
  latexLengthInches,
  latexVisualLayoutProfile,
  LATEX_PAPER_SIZES,
  type LatexVisualLayoutProfile,
} from "./latexVisualLayout";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";

export { latexVisualLayoutProfile, type LatexVisualLayoutProfile } from "./latexVisualLayout";

export interface LatexVisualSourceBlock {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly node: JSONContent;
  readonly source: string;
  readonly editable: boolean;
  /**
   * The node parsed from `source`, when `node` is the live editor's node
   * kept after an edit. The live node keeps its identity and selection; its
   * source ranges still describe the source before that edit.
   */
  readonly sourceNode?: JSONContent;
}

export interface LatexVisualDocument {
  readonly source: string;
  readonly content: JSONContent;
  readonly blocks: readonly LatexVisualSourceBlock[];
  readonly supportedBlocks: number;
  readonly rawBlocks: number;
  readonly setup?: LatexVisualSetup;
  readonly generated?: {
    readonly expansion: DocumentLoopExpansion;
    readonly virtual: LatexVisualDocument;
  };
}

function protectedLatexSources(nodes: readonly JSONContent[]): string[] {
  return nodes.flatMap((node) =>
    node.type === "latexRawBlock"
      ? [String(node.attrs?.raw ?? "")]
      : protectedLatexSources(node.content ?? []),
  );
}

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
export function isLatexMovablePiece(node: JSONContent): boolean {
  return guardedAtom(node) || isLockedLatexNote(node);
}

/** The source of every movable piece in the nodes. */
function movablePieces(nodes: readonly JSONContent[]): string[] {
  return nodes.flatMap((node) =>
    isLatexMovablePiece(node) ? [String(node.attrs?.raw ?? "")] : movablePieces(node.content ?? []),
  );
}

/** A locked note or Beamer piece: an edit never changes one inside. */
export function isLatexRetainedPiece(node: JSONContent): boolean {
  return isLockedLatexNote(node) || isProtectedLatexBeamerNode(node);
}

interface LatexVisualSetup {
  /** Standalone chapter. Its declaration scan covers the body, including later blocks. */
  readonly standaloneFragment?: boolean;
  readonly contentCalls: ReturnType<typeof latexContentCallCounts>;
  readonly contentHeadings: ReturnType<typeof latexContentHeadingMacros>;
  readonly language: ReturnType<typeof latexDocumentLanguage>;
  readonly colors: Record<string, string>;
  readonly math: ReturnType<typeof latexDocumentMathSetup>;
  readonly declarations: ReturnType<typeof latexEnvironmentDeclarations>;
  readonly tableColumnTypes: ReturnType<typeof latexTableColumnTypes>;
  readonly algorithm2e: ReturnType<typeof latexAlgorithm2eOptions>;
  readonly environmentDefinitions: ReturnType<typeof latexEnvironmentContainerDefinitions>;
  readonly beamer: ReturnType<typeof latexBeamerSetup>;
  readonly letter: LatexLetterSetup | null;
  readonly exam: ReturnType<typeof latexExamSetup>;
  /** Names defined in the body that Visual never expands; set only while projecting. */
  readonly opaque?: LatexOpaqueNames;
}

interface LatexOpaqueNames {
  /** A body definition, or null for one with no known grammar or a preamble macro whose expansion mentions one. */
  readonly commands: ReadonlyMap<string, LatexBodyDefinition | null>;
  /** Names whose calls may change what follows them. */
  readonly leaky?: ReadonlySet<string>;
  /** Opaque zero-argument bodies to check for scoped font changes at a metadata call. */
  readonly styled?: ReadonlyMap<string, string>;
}

// Keyed by an owned preamble copy; `characters` is its JSON-escaped length.
const visualSetups = new Map<
  string,
  { readonly preamble: string; readonly characters: number; readonly setup: LatexVisualSetup }
>();
let visualSetupCharacters = 0;

/** What the letter class prints around each letter, from the preamble. Display only. */
type LatexLetterSetup = LatexLetterValues;

function latexLetterSetup(preamble: string): LatexLetterSetup | null {
  if (!/\\documentclass\s*(?:\[[^\]]*\])?\s*\{letter\}/u.test(latexWithoutComments(preamble)))
    return null;
  return latexLetterDeclarations(preamble, {
    known: true,
    address: null,
    signature: null,
    name: null,
    date: null,
  });
}

function visualSetup(source: string): LatexVisualSetup {
  const preamble = source.slice(0, latexPreambleEnd(source));
  const cacheable = preamble.length <= 65536;
  const cached = cacheable ? visualSetups.get(preamble) : undefined;
  if (cached) {
    visualSetups.delete(cached.preamble);
    visualSetups.set(cached.preamble, cached);
    return cached.setup;
  }
  // Own the small preamble string instead of retaining a substring of the body.
  // A fragment without a document boundary uses its complete declaration input.
  const key = cacheable ? JSON.stringify(preamble) : undefined;
  const input = key === undefined ? preamble : (JSON.parse(key) as string);
  const setup = {
    contentCalls: latexContentCallCounts(input),
    contentHeadings: latexContentHeadingMacros(input),
    language: latexDocumentLanguage(input),
    colors: latexDocumentColors(input),
    math: latexDocumentMathSetup(input),
    declarations: latexEnvironmentDeclarations(input),
    tableColumnTypes: latexTableColumnTypes(input),
    algorithm2e: latexAlgorithm2eOptions(input),
    environmentDefinitions: latexEnvironmentContainerDefinitions(input),
    beamer: latexBeamerSetup(input),
    letter: latexLetterSetup(input),
    exam: latexExamSetup(input),
  };
  if (key !== undefined && key.length <= 131072) {
    visualSetups.set(input, { preamble: input, characters: key.length, setup });
    visualSetupCharacters += key.length;
    while (visualSetups.size > 8 || visualSetupCharacters > 131072) {
      const oldest = visualSetups.values().next().value;
      if (oldest === undefined) break;
      visualSetups.delete(oldest.preamble);
      visualSetupCharacters -= oldest.characters;
    }
  }
  return setup;
}

export interface LatexVisualDocumentChange {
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

/** An explicit raw-block edit retains the block's original ownership and stale-range guard. */
export function latexVisualBlockSourceEdit(
  source: string,
  block: Pick<LatexVisualSourceBlock, "from" | "to" | "source">,
  replacement: string,
): LatexSourceEdit | null {
  if (source.slice(block.from, block.to) !== block.source) return null;
  const patch = latexOwnedSourcePatch(source, block.from, block.to, replacement);
  return { source, patches: patch ? [patch] : [] };
}

/** Use the same occurrence order and reading setup as the checked piece writer.
 * Some display pieces cannot be mapped as inline text runs. Never pick the first
 * textual match when their spelling occurs more than once. */
export function latexPieceSourceSpan(
  projection: LatexVisualDocument,
  blockIndex: number,
  occurrence: number,
  raw: string,
) {
  const block = projection.blocks[blockIndex];
  if (!block || !raw || isLatexBodyDefinition(block.node)) return null;
  const atoms = lockedAtoms(block.sourceNode ?? block.node);
  if (atoms[occurrence]?.attrs?.raw !== raw) return null;
  const definitions = projection.blocks
    .slice(0, blockIndex)
    .flatMap((item) => (isLatexBodyDefinition(item.node) ? [item.source + "\u0000"] : []))
    .join("");
  const spans = blockLockedSpans(block, blockReadingSetups(projection)[blockIndex]!, definitions);
  if (spans) return spans[occurrence] ?? null;
  const copies = atomCopies(block, atoms, occurrence);
  if (copies.length !== 1) return null;
  const from = block.from + copies[0]!;
  return { from, to: from + raw.length };
}

/**
 * The explicit edit of one locked atom: the `occurrence`-th in its block, in document
 * order, replaced by `replacement`. Null unless the atom still holds exactly `original`.
 * A `{}` keeps text after it from joining a control word before it.
 */
export function latexSourcePieceEdit(
  source: string,
  projection: LatexVisualDocument,
  blockIndex: number,
  occurrence: number,
  original: string,
  replacement: string,
): LatexSourceEdit | null {
  const block = projection.blocks[blockIndex];
  if (
    !block ||
    source !== projection.source ||
    source.slice(block.from, block.to) !== block.source ||
    isLatexBodyDefinition(block.node)
  )
    return null;
  // The live node and the node read from the source must hold the same atoms.
  const raws = (node: JSONContent) => lockedAtoms(node).map((atom) => atom.attrs?.raw);
  if (
    block.sourceNode &&
    JSON.stringify(raws(block.sourceNode)) !== JSON.stringify(raws(block.node))
  )
    return null;
  const definitions = projection.blocks
    .slice(0, blockIndex)
    .flatMap((item) => (isLatexBodyDefinition(item.node) ? [`${item.source}\u0000`] : []))
    .join("");
  const setup = blockReadingSetups(projection)[blockIndex]!;
  const atoms = lockedAtoms(block.sourceNode ?? block.node);
  const atom = atoms[occurrence];
  if (!atom || atom.attrs?.raw !== original) return null;
  if (replacement === original) return { source, patches: [] };
  const located = blockLockedSpans(block, setup, definitions);
  // Where equal bytes elsewhere hide the atom's place, every copy that may be it is tried:
  // the edit is written only when exactly one result reads as before.
  const copies = located ? [] : atomCopies(block, atoms, occurrence);
  if (copies.length > 8) return null;
  const spans = located
    ? [located[occurrence]!]
    : copies.map((at) => lockedSpan(atom, block.from + at));
  let found: LatexOwnedSourcePatch | null = null;
  for (const span of spans) {
    if (source.slice(span.from, span.to) !== original) continue;
    const before = source.slice(0, span.from);
    const after = source.slice(span.to);
    // TeX reads a letter after a control word as part of its name and skips spaces there.
    const word = /\\[A-Za-z]+$/u;
    const leading =
      replacement && word.test(before) && /^[\p{L}\p{M}]/u.test(replacement) ? "{}" : "";
    const joined = word.test(before + replacement) && /^[\p{L}\p{M}\s]/u.test(after) ? "{}" : "";
    const written = leading + replacement + joined;
    const patch = latexOwnedSourcePatch(source, span.from, span.to, written);
    if (!patch) return { source, patches: [] };
    if (!readsAsBefore(projection, blockIndex, atom, written, setup(), patch)) continue;
    if (found) return null;
    found = patch;
  }
  return found && { source, patches: [found] };
}

/**
 * Block offsets of the copies of an atom's bytes that may hold it: the k-th atom with
 * these bytes is at the k-th copy or later, leaving a copy for each later one.
 */
function atomCopies(
  block: LatexVisualSourceBlock,
  atoms: readonly JSONContent[],
  occurrence: number,
): number[] {
  const raw = String(atoms[occurrence]!.attrs?.raw ?? "");
  const equal = atoms.filter((atom) => atom.attrs?.raw === raw);
  const before = atoms.slice(0, occurrence).filter((atom) => atom.attrs?.raw === raw).length;
  const places = atomPlaces(block.source, maskLatexSource(block.source, { literals: true }), raw);
  return places.slice(before, places.length - (equal.length - before - 1));
}

/** Inline content as comparable units: graphemes, atoms and block breaks. */
function readingUnits(nodes: readonly JSONContent[], atom?: JSONContent): string[] {
  return nodes.flatMap((node): string[] => {
    if (node === atom) return ["\u0000atom"];
    // ASCII needs no grapheme iterator. Use the same signatures as mixed
    // runs so inserting a Unicode character can still merge adjacent text.
    if (
      node.type === "text" &&
      !node.marks?.length &&
      !node.attrs &&
      !node.content?.length &&
      node.text &&
      /^[\x00-\x7f]+$/u.test(node.text)
    ) {
      const units: string[] = [];
      for (const text of node.text)
        units.push(
          /\s/u.test(text)
            ? " "
            : (asciiSignatures[text.charCodeAt(0)] ??
                latexVisualNodeSignature({ type: "text", text })),
        );
      return units;
    }
    if (node.type === "text")
      return Array.from(textGraphemes.segment(node.text ?? ""), ({ segment }) =>
        /^\s+$/u.test(segment) ? " " : latexVisualNodeSignature({ ...node, text: segment }),
      );
    return node.content
      ? [...readingUnits(node.content, atom), `\u0000break:${node.type}`]
      : [latexVisualNodeSignature(node)];
  });
}

/** TeX's reading of spaces: runs collapse, and none starts or ends a block. */
function collapsedSpaces(units: readonly string[]): string[] {
  const result: string[] = [];
  for (const unit of units) {
    const edge = result.length === 0 || result.at(-1)!.startsWith("\u0000break:");
    if (unit === " " && (edge || result.at(-1) === " ")) continue;
    if (unit.startsWith("\u0000break:") && result.at(-1) === " ") result.pop();
    result.push(unit);
  }
  if (result.at(-1) === " ") result.pop();
  return result;
}

/**
 * Whether replacing one atom with `written` leaves everything else reading as before:
 * every other block is unchanged and the edited block reads as its content before and
 * after the atom, with the replacement read on its own in between.
 */
function readsAsBefore(
  projection: LatexVisualDocument,
  blockIndex: number,
  atom: JSONContent,
  written: string,
  setup: LatexVisualSetup,
  patch: LatexOwnedSourcePatch,
): boolean {
  const result = applyDocumentSourcePatches(projection.source, [patch]);
  const next = projectLatexVisualDocument(result, 0, projection.setup ?? result);
  const shift = patch.replacement.length - (patch.end - patch.start);
  if (next.blocks.length !== projection.blocks.length) return false;
  const same = next.blocks.every((block, index) => {
    if (index === blockIndex) return true;
    const previous = projection.blocks[index]!;
    return (
      block.source === previous.source &&
      block.from === previous.from + (index > blockIndex ? shift : 0) &&
      latexVisualNodeSignature(block.node) ===
        latexVisualNodeSignature(previous.sourceNode ?? previous.node)
    );
  });
  if (!same) return false;
  const previous = projection.blocks[blockIndex]!;
  const edited = next.blocks[blockIndex]!;
  const node = previous.sourceNode ?? previous.node;
  // A structure's `raw` and a list's source offsets are its source, which the patch changes;
  // its children are compared below.
  const attrs = (block: JSONContent) => {
    const omitted =
      block.type === "latexScientific" ? "raw" : isListNode(block) ? "sourceMeta" : null;
    return JSON.stringify(
      Object.fromEntries(Object.entries(block.attrs ?? {}).filter(([key]) => key !== omitted)),
    );
  };
  if (
    edited.from !== previous.from ||
    edited.node.type !== node.type ||
    attrs(edited.node) !== attrs(node)
  )
    return false;
  const inserted = parseInline(written, setup);
  if (!inserted) return false;
  const marks = atom.marks ?? [];
  const units = readingUnits([node], atom);
  const at = units.indexOf("\u0000atom");
  const expected = [
    ...units.slice(0, at),
    ...readingUnits(
      inserted.map((child) =>
        marks.length ? { ...child, marks: [...marks, ...(child.marks ?? [])] } : child,
      ),
    ),
    ...units.slice(at + 1),
  ];
  const before = collapsedSpaces(expected);
  const after = collapsedSpaces(readingUnits([edited.node]));
  return before.length === after.length && before.every((unit, index) => unit === after[index]);
}

/** `label` is a `msg()` string: resolve it with `useMessages()` where it is shown. */
export const LATEX_HEADING_STYLES = [
  { level: 6, command: "chapter", label: msg("Chapter") },
  { level: 1, command: "section", label: msg("Section") },
  { level: 2, command: "subsection", label: msg("Subsection") },
  { level: 3, command: "subsubsection", label: msg("Subsubsection") },
  { level: 4, command: "paragraph", label: msg("Paragraph heading") },
  { level: 5, command: "subparagraph", label: msg("Subparagraph heading") },
] as const;

export interface LatexVisualLayoutUpdate {
  readonly documentClass?: string;
  readonly paper: LatexVisualLayoutProfile["paper"];
  readonly baseFontPt: 10 | 11 | 12;
  readonly margin: string;
  readonly orientation?: "portrait" | "landscape";
  readonly margins?: Partial<Record<"top" | "right" | "bottom" | "left", string>>;
  readonly paragraphStyle: "indented" | "spaced";
}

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

const INLINE_ATOMS = new Set([
  "footnotemark",
  "footnotetext",
  "marginpar",
  "includegraphics",
  "proseMacro",
  "hfill",
  "columnbreak",
  "verb",
  "cite",
  "citep",
  "citet",
  "citealp",
  "citealt",
  "citenum",
  "parencite",
  "textcite",
  "autocite",
  "footcite",
  "citeauthor",
  "citeyear",
  "Citet",
  "Citep",
  "Citealt",
  "Citealp",
  "Citeauthor",
  "citeyearpar",
  "citefullauthor",
  "Textcite",
  "Parencite",
  "Autocite",
  "Footcite",
  "smartcite",
  "Smartcite",
  "supercite",
  "fullcite",
  "footfullcite",
  "ref",
  "eqref",
  "subref",
  "autoref",
  "cref",
  "Cref",
  "pageref",
  "nameref",
  "label",
  "url",
  "href",
  "hyperref",
  "hyperlink",
  "hypertarget",
  "footnote",
  "index",
  LATEX_BEAMER_ATOM,
]);
const SOURCE_ONLY_INLINE_COMMANDS = new Set([
  "begin",
  "end",
  "input",
  "include",
  "includeonly",
  "documentclass",
  "usepackage",
  "RequirePackage",
  "write",
  "openout",
  "read",
]);

export function isSupportedLatexInlineCommand(name: string): boolean {
  return (
    (INLINE_ATOMS.has(name) || name === LATEX_SOURCE_PIECE) &&
    !SOURCE_ONLY_INLINE_COMMANDS.has(name)
  );
}

export { LATEX_SOURCE_PIECE };
/** An inline code atom's `linkText` when TeX may be active in it: shown, never edited. */
export const LATEX_LOCKED_LITERAL = "locked";

/** Atoms whose bytes only an explicit source edit may change. */
export function isLatexLockedAtom(node: {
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
const STRUCTURED_MATH_ENVIRONMENTS = [
  "matrix",
  "bmatrix",
  "pmatrix",
  "vmatrix",
  "Vmatrix",
  "cases",
  "aligned",
] as const;
const STRUCTURED_MATH_ENVIRONMENT = new RegExp(
  `^(?:${STRUCTURED_MATH_ENVIRONMENTS.join("|")})$`,
  "u",
);
const ESCAPES: Readonly<Record<string, string>> = {
  "%": "%",
  "&": "&",
  _: "_",
  "#": "#",
  $: "$",
  "{": "{",
  "}": "}",
};

/**
 * A control word and where it ends. Digits end it, as in TeX. A Unicode
 * letter is part of the word under XeTeX and LuaTeX, so `\\fooא` is never
 * read as `\\foo`: such source is not a known macro call.
 */
const LATEX_CONTROL_WORD = /^\\([A-Za-z]+)(?![\p{L}\p{M}])/u;
/** Source ending in a control word; `\\\\Two` ends in a line break and a word. */
const ENDS_WITH_CONTROL_WORD = /(?:^|[^\\])(?:\\\\)*\\[A-Za-z]+$/u;
/** Text that would extend a control word written before it, or be eaten as its delimiter. */
const CONTROL_WORD_CONTINUATION = /^[\p{L}\p{M}\t\r\n ]/u;
/** Source ending in a control word and the spaces TeX skips after it. */
const ENDS_WITH_SKIPPED_SPACE =
  /(?:^|[^\\])(?:\\\\)*\\[A-Za-z]+(?:[\t ]+(?:\r?\n[\t ]*)?|\r?\n[\t ]*)$/u;

function textNode(text: string, marks: readonly string[]): JSONContent | null {
  if (!text) return null;
  return {
    type: "text",
    text,
    ...(marks.length === 0 ? {} : { marks: marks.map(latexMarkNode) }),
  };
}

export function closingBrace(source: string, opening: number): number | null {
  let depth = 1;
  for (let index = opening + 1; index < source.length; index++) {
    if (source[index] === "%") {
      const newline = source.indexOf("\n", index);
      if (newline < 0) return null;
      index = newline;
    } else if (source[index] === "\\") {
      index++;
    } else if (source[index] === "{") {
      depth++;
    } else if (source[index] === "}") {
      depth--;
      if (depth === 0) return index;
    }
  }
  return null;
}

function sourceLineEnding(source: string) {
  return source.includes("\r\n") ? "\r\n" : "\n";
}

type FieldPatch = LatexSourceRange & { value: string };

function replaceField({ from, to }: LatexSourceRange, value: string): FieldPatch {
  return { from, to, value };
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

function renameEnvironment(before: string, value: string, end: number, start = 0): FieldPatch[] {
  const name = (from: number) => ({ from, to: from + before.length, value });
  return [name(start + "\\begin{".length), name(end + "\\end{".length)];
}

/** Applies non-overlapping patches from the end, so earlier offsets stay valid. */
function applyPatches(
  source: string,
  patches: FieldPatch[],
  order = (a: FieldPatch, b: FieldPatch) => b.from - a.from,
) {
  let result = source;
  for (const { from, to, value } of patches.sort(order))
    result = result.slice(0, from) + value + result.slice(to);
  return result;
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

const LATEX_EM_DASH = String.fromCodePoint(0x2014);
const TEXT_SYMBOLS: Readonly<Record<string, string>> = {
  quad: "\u2003",
  qquad: "\u2003\u2003",
  enspace: "\u2002",
  space: " ",
  ss: "\u00df",
  SS: "\u1e9e",
  ae: "\u00e6",
  AE: "\u00c6",
  oe: "\u0153",
  OE: "\u0152",
  aa: "\u00e5",
  AA: "\u00c5",
  o: "\u00f8",
  O: "\u00d8",
  l: "\u0142",
  L: "\u0141",
  i: "\u0131",
  j: "\u0237",
  textbackslash: "\\",
  textasciitilde: "~",
  textasciicircum: "^",
  textendash: "\u2013",
  textemdash: LATEX_EM_DASH,
  textellipsis: "\u2026",
  dots: "\u2026",
  ldots: "\u2026",
  textquoteleft: "\u2018",
  textquoteright: "\u2019",
  textquotedblleft: "\u201c",
  textquotedblright: "\u201d",
  textquotesingle: "'",
  textasciigrave: "`",
  guillemotleft: "\u00ab",
  guillemotright: "\u00bb",
  guilsinglleft: "\u2039",
  guilsinglright: "\u203a",
  textless: "<",
  textgreater: ">",
  textbar: "|",
  textbraceleft: "{",
  textbraceright: "}",
  textunderscore: "_",
  textcopyright: "\u00a9",
  copyright: "\u00a9",
  textregistered: "\u00ae",
  texttrademark: "\u2122",
  textdegree: "\u00b0",
  textdagger: "\u2020",
  textdaggerdbl: "\u2021",
  dag: "\u2020",
  ddag: "\u2021",
  slash: "/",
  textquotedbl: '"',
  nobreakspace: "\u00a0",
  textbullet: "\u2022",
  textsection: "\u00a7",
  textparagraph: "\u00b6",
  S: "\u00a7",
  P: "\u00b6",
  pounds: "\u00a3",
  textsterling: "\u00a3",
  textdollar: "$",
};
const textGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const TEXT_ACCENTS: Readonly<Record<string, string>> = {
  "'": "\u0301",
  '"': "\u0308",
  "`": "\u0300",
  "^": "\u0302",
  "~": "\u0303",
  "=": "\u0304",
  ".": "\u0307",
  u: "\u0306",
  v: "\u030c",
  H: "\u030b",
  c: "\u0327",
  k: "\u0328",
  r: "\u030a",
  b: "\u0331",
  d: "\u0323",
};

function textAccent(source: string): { source: string; text: string } | null {
  const command = /^\\(['"`^~=.]|[uvHckrbd](?![A-Za-z]))/u.exec(source);
  if (!command) return null;
  const argument =
    /^(?:[\t\r\n ]*\{([A-Za-z]|\\[ij])\}|[\t\r\n ]*([A-Za-z]|\\[ij](?![A-Za-z])))/u.exec(
      source.slice(command[0].length),
    );
  if (!argument) return null;
  const base = argument[1] ?? argument[2]!;
  return {
    source: command[0] + argument[0],
    text: (
      (base === "\\i" ? "i" : base === "\\j" ? "j" : base) + TEXT_ACCENTS[command[1]!]!
    ).normalize("NFC"),
  };
}

/** TeX control words consume their delimiter spaces; an empty group ends the word. */
function inlineTextToken(
  source: string,
  marks: readonly string[],
): { source: string; text: string } | null {
  const accent = textAccent(source);
  if (accent) return accent;
  const escaped = source[0] === "\\" ? ESCAPES[source[1] ?? ""] : undefined;
  if (escaped !== undefined) return { source: source.slice(0, 2), text: escaped };
  const controlSpace = /^\\(?:[ \t](?:[\t ]*)|\r?\n)/u.exec(source);
  if (controlSpace) return { source: controlSpace[0], text: " " };
  if (source.startsWith("\\,")) return { source: "\\,", text: "\u2009" };
  const symbol = /^\\([A-Za-z]+)(?:\{\}|[\t\r\n ]*)/u.exec(source);
  if (symbol && TEXT_SYMBOLS[symbol[1]!] !== undefined)
    return { source: symbol[0], text: TEXT_SYMBOLS[symbol[1]!]! };
  if (source[0] === "~") return { source: "~", text: "\u00a0" };
  const whitespace = /^[\t\r\n ]+/u.exec(source);
  if (whitespace) return { source: whitespace[0], text: " " };
  for (const [token, text] of [
    ["---", LATEX_EM_DASH],
    ["--", "\u2013"],
    ["``", "\u201c"],
    ["''", "\u201d"],
    ["`", "\u2018"],
    ["'", "\u2019"],
  ] as const) {
    if (!marks.includes("code") && source.startsWith(token)) return { source: token, text };
  }
  if (/^[\\%{}&#^_$]/u.test(source)) return null;
  // Consume ordinary prose together rather than allocating and merging one
  // text node per character. Stop before TeX syntax, punctuation transforms,
  // collapsible whitespace, and a base followed by a combining mark. A
  // single space before a word maps exactly to one source character.
  const plain = /^(?: (?=[A-Za-z0-9])|(?![\\%{}&#^_$~\t\r\n '`-])[\x00-\x7f])+/u.exec(source)?.[0];
  if (plain) {
    let end = plain.length;
    if (/^\p{Mark}/u.test(source.slice(end))) end--;
    if (end > 0) return { source: source.slice(0, end), text: source.slice(0, end) };
  }
  // Ordinary ASCII avoids allocating a grapheme iterator for every keystroke.
  if (/^[\x00-\x7f](?!\p{Mark})/u.test(source)) return { source: source[0]!, text: source[0]! };
  const text = textGraphemes.segment(source)[Symbol.iterator]().next().value?.segment;
  return text ? { source: text, text } : null;
}

interface InlineGroup {
  readonly from: number;
  readonly to: number;
  readonly end: number;
  readonly marks: readonly string[];
  readonly prefix: string;
}

function inlineGroup(source: string, at: number, marks: readonly string[]): InlineGroup | null {
  const rest = source.slice(at);
  const command = /^\\(foreignlanguage\{(?:english|hebrew)\}|[A-Za-z]+)[\t\r\n ]*\{/u.exec(rest);
  const mark = command ? LATEX_INLINE_MARKS[command[1]!] : undefined;
  if (rest[0] !== "{" && mark === undefined) return null;
  const opening = mark === undefined ? at : at + command![0].length - 1;
  const close = closingBrace(source, opening);
  if (close === null) return null;
  let from = opening + 1;
  let nextMarks =
    mark === undefined
      ? marks
      : withLatexTextMark(
          marks,
          command?.[1] === "emph" &&
            marks.some((type) => type === "italic" || type === "latexSlanted")
            ? "latexUpright"
            : mark,
        );
  // Declarations affect the rest of this group and stop at its closing brace.
  for (;;) {
    const declaration = latexTextDeclarationAt(source.slice(from, close));
    if (declaration === null) break;
    nextMarks = withLatexTextMark(nextMarks, declaration.mark);
    from += declaration.length;
  }
  return { from, to: close, end: close + 1, marks: nextMarks, prefix: source.slice(at, from) };
}

interface InlinePiece {
  readonly end: number;
  readonly node?: JSONContent;
  readonly group?: InlineGroup;
  readonly declaration?: string;
  readonly ignored?: boolean;
}

function commentEnd(source: string, from: number): number {
  const newline = source.indexOf("\n", from);
  return newline < 0 ? source.length : newline + 1;
}

/** Comments are source trivia; percent signs in escaped or literal text are content. */
function latexCommentRanges(source: string): { from: number; to: number }[] {
  return sourceCommentRanges(source, true).map(({ from, to }) => ({
    from,
    to: source[to] === "\r" && source[to + 1] === "\n" ? to + 2 : source[to] === "\n" ? to + 1 : to,
  }));
}

function withoutVisualComments(source: string): string {
  if (!source.includes("%")) return source;
  let result = "";
  let cursor = 0;
  for (const range of latexCommentRanges(source)) {
    result += source.slice(cursor, range.from);
    cursor = range.to;
  }
  return result + source.slice(cursor);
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

// Groups flatten into text, so even a one-letter paragraph can exhaust the stack.
// Stop all inline readers at the same depth and let the block retain its source.
const MAX_INLINE_DEPTH = 64;

/** Rendering and source mapping use the same supported inline grammar. */
function inlinePiece(
  source: string,
  at: number,
  marks: readonly string[],
  scoped = false,
  depth = 0,
): InlinePiece | null {
  // Before style groups: `\emph{x}<article>` is one overlay command.
  const overlay = latexBeamerInlineAtom(source, at);
  if (overlay) return { end: overlay.end, node: overlay.node };
  const rest = source.slice(at);
  const image = /^\\includegraphics\b/u.exec(rest);
  if (image) {
    const options = latexSourceArgument(source, at + image[0].length, "[", "]");
    const path = latexSourceArgument(source, options?.end ?? at + image[0].length);
    if (
      !path ||
      !graphicsPathCell(path.value, path.from) ||
      !latexGraphicsOptions(options?.value ?? "")
    )
      return null;
    return {
      end: path.end,
      node: {
        type: "latexInlineCommand",
        attrs: {
          name: "includegraphics",
          argument: path.value,
          linkText: options?.value ?? "",
          raw: source.slice(at, path.end),
        },
      },
    };
  }
  const stretch = /^\\hfill\b/u.exec(rest);
  if (stretch)
    return {
      end: at + stretch[0].length,
      node: { type: "latexInlineCommand", attrs: { name: "hfill", argument: "", raw: stretch[0] } },
    };
  // Protection changes expansion in moving arguments, not the visible command.
  // Keep it attached to the supported command in both projection and source maps.
  const protection = /^(?:\\protect(?![A-Za-z])[\t\r\n ]*)+(?=\\[A-Za-z])/u.exec(rest);
  if (protection) {
    const prefix = protection[0];
    const piece = inlinePiece(source, at + prefix.length, marks, scoped, depth);
    if (!piece || (!piece.node && !piece.group)) return null;
    if (piece.group)
      return { ...piece, group: { ...piece.group, prefix: prefix + piece.group.prefix } };
    const node = piece.node!;
    return {
      ...piece,
      node:
        typeof node.attrs?.raw === "string"
          ? { ...node, attrs: { ...node.attrs, raw: prefix + node.attrs.raw } }
          : node,
    };
  }
  const literal = inlineLatexLiteral(source, at);
  if (literal) {
    return {
      end: literal.end,
      node: {
        type: "latexInlineCommand",
        attrs: {
          name: "verb",
          argument: literal.text,
          raw: source.slice(at, literal.end),
          ...(latexInlineLiteralLocked(literal, source.slice(at, literal.end))
            ? { linkText: LATEX_LOCKED_LITERAL }
            : {}),
        },
      },
    };
  }
  if (rest[0] === "%") {
    const end = commentEnd(source, at);
    const indentation = /^[\t ]*/u.exec(source.slice(end))![0];
    return { end: end + indentation.length, ignored: true };
  }
  const group = inlineGroup(source, at, marks);
  if (group) return { end: group.end, group };
  if (scoped) {
    const declaration = latexTextDeclarationAt(rest);
    if (declaration !== null)
      return { end: at + declaration.length, declaration: declaration.mark };
  }
  const marked = (node: JSONContent): JSONContent => ({
    ...node,
    ...(marks.length ? { marks: marks.map(latexMarkNode) } : {}),
  });
  const columnBreak = /^\\columnbreak\b(?:[\t ]*\[4\])?[\t ]*(?:\r?\n[\t ]*)?/u.exec(rest);
  if (columnBreak) {
    if (/^\s*\[/u.test(rest.slice(columnBreak[0].length))) return null;
    return {
      end: at + columnBreak[0].length,
      node: marked({
        type: "latexInlineCommand",
        attrs: { name: "columnbreak", argument: "", raw: columnBreak[0] },
      }),
    };
  }
  const math = rest.startsWith("\\(")
    ? { open: "\\(", close: "\\)", wrapper: "paren" }
    : rest.startsWith("$") && !rest.startsWith("$$")
      ? { open: "$", close: "$", wrapper: "dollar" }
      : null;
  if (math) {
    const close = findDelimiter(source, math.close, at + math.open.length);
    if (close < 0) return null;
    return {
      end: close + math.close.length,
      node: marked({
        type: "latexInlineMath",
        attrs: { tex: source.slice(at + math.open.length, close), wrapper: math.wrapper },
      }),
    };
  }
  const spaced = /^\\\\\[\s*(\d+(?:\.\d+)?)\s*pt\s*\][\t ]*(?:\r?\n[\t ]*)?/u.exec(rest);
  if (spaced && Number(spaced[1]) <= 72) {
    return {
      end: at + spaced[0].length,
      node: marked({
        type: "latexInlineCommand",
        attrs: {
          name: "spacedBreak",
          argument: spaced[1],
          raw: spaced[0],
        },
      }),
    };
  }
  const lineBreak = /^(?:\\\\|\\newline(?![A-Za-z]))[\t ]*(?:\r?\n[\t ]*)?/u.exec(rest);
  if (lineBreak) {
    // Optional lengths and starred breaks need their own layout support.
    if (/^[*[]/u.test(rest.slice(lineBreak[0].length))) return null;
    return { end: at + lineBreak[0].length, node: marked({ type: "hardBreak" }) };
  }
  const text = inlineTextToken(rest, marks);
  if (text) return { end: at + text.source.length, node: textNode(text.text, marks)! };
  const citation = latexCitationParts(rest);
  if (citation) {
    return {
      end: at + citation.end,
      node: marked({
        type: "latexInlineCommand",
        attrs: {
          name: citation.name,
          argument: citation.argument,
          raw: rest.slice(0, citation.end),
        },
      }),
    };
  }
  // A numbered footnote edits like \footnote; marks and separate note texts
  // are kept whole, so their paragraph stays editable around them.
  const note = latexNoteSource(source, at);
  if (note)
    return {
      end: note.end,
      node: marked({
        type: "latexInlineCommand",
        attrs: {
          name: note.name,
          argument: note.text ? source.slice(note.text.from, note.text.to) : (note.option ?? ""),
          raw: source.slice(at, note.end),
        },
      }),
    };
  const atomCommand = /^\\([A-Za-z]+)[\t\r\n ]*(\{|\[)/u.exec(rest);
  if (!atomCommand || !INLINE_ATOMS.has(atomCommand[1]!) || atomCommand[1] === "proseMacro")
    return null;
  const name = atomCommand[1]!;
  if ((name === "hyperref") !== (atomCommand[2] === "[")) return null;
  const opening = at + atomCommand[0].length - 1;
  const close =
    name === "hyperref"
      ? source.indexOf("]", opening + 1)
      : name === "url" && !scoped && !marks.length
        ? latexVerbatimArgumentEnd(source, opening)
        : closingBrace(source, opening);
  if (close === null || close < 0) return null;
  const argument = source.slice(opening + 1, close);
  if (name === "hyperref" && /[{}\\%\s[\]]/u.test(argument)) return null;
  let end = close + 1;
  let linkText: string | undefined;
  if (["href", "hyperref", "hyperlink", "hypertarget"].includes(name)) {
    const gap = /^[\t\r\n ]*/u.exec(source.slice(end))![0];
    const textOpening = end + gap.length;
    if (source[textOpening] !== "{") return null;
    const textEnd = closingBrace(source, textOpening);
    if (textEnd === null) return null;
    linkText = source.slice(textOpening + 1, textEnd);
    if (parseInline(linkText, undefined, depth + 1) === null) return null;
    end = textEnd + 1;
  }
  return {
    end,
    node: marked({
      type: "latexInlineCommand",
      attrs: {
        name,
        argument,
        ...(linkText === undefined ? {} : { linkText }),
        raw: source.slice(at, end),
      },
    }),
  };
}

function sourcePieceNode(
  raw: string,
  label: string,
  args: string,
  marks: readonly string[],
): JSONContent {
  return {
    type: "latexInlineCommand",
    attrs: { name: LATEX_SOURCE_PIECE, argument: label, linkText: args, raw },
    ...(marks.length ? { marks: marks.map(latexMarkNode) } : {}),
  };
}

// Calls whose arguments are units or lengths: argument-free names there are units or
// registers the package reads, not commands that run.
const UNIT_ARGUMENT_COMMANDS = new Set(
  "SI si num unit ang qty numrange qtyrange SIrange hspace vspace".split(" "),
);

/**
 * Reads comment-masked source in order and tells, for increasing offsets, whether a
 * definition there is at the top level: outside braces, groups, environments and
 * conditionals.
 */
function latexTopLevelReader(masked: string): (offset: number) => boolean {
  let at = 0;
  let braces = 0;
  let groups = 0;
  let conditionals = 0;
  let previous = "";
  let prior = "";
  return (offset) => {
    for (; at < offset && at < masked.length; at++) {
      const character = masked[at]!;
      if (character === "{") braces++;
      else if (character === "}") braces--;
      else if (character === "\\") {
        const word = /^[A-Za-z@]+/u.exec(masked.slice(at + 1))?.[0];
        if (!word) {
          at++;
          continue;
        }
        // Text a definition stores, in braces or as what \let copies, opens and closes nothing.
        const stored = braces > 0 || prior === "let" || previous === "let";
        // An environment is a group too: a definition inside it ends with it.
        if (stored) {
          // Neither a group nor a conditional.
        } else if (word === "begingroup" || word === "bgroup" || word === "begin") groups++;
        else if (word === "endgroup" || word === "egroup" || word === "end") groups--;
        else if (word === "fi") conditionals--;
        // \newif\ifdraft and \def\ifx… name a conditional; they do not open one.
        else if (
          /^if/u.test(word) &&
          word !== "ifthenelse" &&
          !/^(?:newif|[egx]?def|let|(?:re|provide|new)command)$/u.test(previous)
        )
          conditionals++;
        prior = previous;
        previous = word;
        at += word.length;
      }
    }
    return braces === 0 && groups === 0 && conditionals === 0;
  };
}

const preambleDefinitions = new WeakMap<object, ReadonlyMap<string, LatexBodyDefinition | null>>();

/**
 * Preamble command definitions by name: the literal definition when it is the name's
 * only one and `latexBodyDefinitionRun` reads it, otherwise null.
 */
function preambleLiteralDefinitions(
  setup: LatexVisualSetup,
): ReadonlyMap<string, LatexBodyDefinition | null> {
  const cached = preambleDefinitions.get(setup.math);
  if (cached) return cached;
  const masked = setup.math.packages.preamble;
  const definitions = new Map<string, LatexBodyDefinition | null>();
  for (const name of latexPreambleDefinedNames(masked)) definitions.set(name, null);
  const counts = new Map<string, number>();
  const topLevel = latexTopLevelReader(masked);
  for (const match of masked.matchAll(/\\(?:newcommand|renewcommand|def)(?![A-Za-z])/gu)) {
    const definition = latexBodyDefinitionRun(masked, match.index, 1)?.definitions[0];
    if (!definition) {
      // A definition Visual cannot read still replaces any earlier one: the name is unknown.
      const name = /^\\[A-Za-z]+\*?\s*\{?\s*\\([A-Za-z@]+)/u.exec(masked.slice(match.index))?.[1];
      if (name) {
        counts.set(name, 2);
        definitions.set(name, null);
      }
      continue;
    }
    // A definition in a group or a conditional may not hold at the call: its name is unknown.
    const active = topLevel(match.index);
    counts.set(definition.name, (counts.get(definition.name) ?? 0) + (active ? 1 : 2));
    definitions.set(definition.name, counts.get(definition.name) === 1 ? definition : null);
  }
  // Any other definer of the same name, such as \providecommand or \let, leaves it unknown.
  for (const match of masked.matchAll(
    /\\(?![A-Za-z]*(?:newcommand|renewcommand)\b|def\b)[A-Za-z]+\*?\s*\{?\s*\\([A-Za-z@]+)/gu,
  ))
    if (latexPreambleDefinedNames(match[0]).size) definitions.set(match[1]!, null);
  // A name with another definition of any form, `\csdef{name}` or a hook included, is unknown.
  const names = latexDocumentNames(masked, "");
  for (const [name, definition] of definitions)
    if (definition && names.count(name) !== 1) definitions.set(name, null);
  preambleDefinitions.set(setup.math, definitions);
  return definitions;
}

/**
 * Whether the document defines `name` itself, in its preamble or anywhere in its body: a
 * built-in reader never stands in for it. Body names are known while a document is read.
 */
function documentDefines(name: string, setup: LatexVisualSetup | undefined): boolean {
  return latexDocumentDefines(name) || (!!setup && preambleLiteralDefinitions(setup).has(name));
}

const DEFINED_NAME =
  /\\(?:(?:renew|provide|new)command|DeclareRobustCommand|[gex]?def|let)\*?\s*\{?\s*\\[A-Za-z@]+/gu;

/**
 * Whether `source` calls a command the document defines that may step or set a counter, change
 * a label or open a condition, followed through the document's own definitions.
 */
function callsStatefulOwnCommand(source: string, setup: LatexVisualSetup): boolean {
  const definitionOf = (name: string) => {
    if (!documentDefines(name, setup)) return undefined;
    const definition =
      latexDocumentDefinition(name) ??
      (latexDocumentDefines(name) ? null : preambleLiteralDefinitions(setup).get(name));
    if (definition) return definition;
    // A math operator only prints its name.
    const operator = new RegExp(
      `\\\\DeclareMathOperator\\*?\\s*\\{?\\s*\\\\${name}(?![A-Za-z@])`,
      "u",
    );
    return operator.test(setup.math.packages.preamble) ? { body: "" } : null;
  };
  // Naming a command in a definition does not run it.
  const calls = maskLatexSource(source, { literals: true }).replace(DEFINED_NAME, "");
  return [...calls.matchAll(/\\([A-Za-z@]+)/gu)].some((call) =>
    latexOwnCommandMayChangeState(call[1]!, definitionOf),
  );
}

type DocumentBoundary = ReturnType<typeof latexDocumentBoundary>;
const ownDefinitionsCache: ReturnType<typeof documentOwnDefinitions>[] = [];

/** The text between `\begin{document}` and `\end{document}`, or the whole of a fragment. */
function documentBody(source: string, boundary = latexDocumentBoundary(source)): string {
  return boundary ? source.slice(boundary.bodyFrom, boundary.bodyTo) : source;
}

// Derived only from the immutable projection. No ownership, history or
// serialization state. The original setup is shared by worker projections.
interface DefinitionContext {
  readonly setup: LatexVisualSetup;
  readonly bodyFrom: number;
  readonly names: LatexDocumentNames;
  readonly own: ReturnType<typeof documentOwnDefinitions>;
  readonly plainFrom: number;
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
  // Only carry a context past edits in plain paragraphs following the
  // final control sequence and group. No definitions or offsets can move.
  let plainFrom = Infinity;
  if (boundary && !names.hasLocalSites && !setup.opaque && !doc.generated) {
    let i = body.length;
    // Cap cold discovery even in all-prose files. Earlier edits widen.
    const limit = Math.max(0, i - 32768);
    while (i > limit && /[A-Za-z0-9 .,!?\r\n\t]/u.test(body[i - 1]!)) i--;
    const separation = /\r?\n[ \t]*\r?\n/u.exec(body.slice(i));
    if (separation) plainFrom = bodyFrom + i + separation.index + separation[0].length;
  }
  const context: DefinitionContext = {
    setup,
    bodyFrom,
    names,
    plainFrom,
    own: documentOwnDefinitions(doc.source, setup),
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
  if (
    patch.expected === undefined ||
    patch.start < context.plainFrom ||
    end > body.length ||
    !/^[A-Za-z0-9 ]*$/u.test(patch.replacement) ||
    !/^[A-Za-z0-9 ]*$/u.test(patch.expected) ||
    body.slice(start, end) !== patch.expected
  )
    return;
  traceLive("definition-reuse", [after.blocks.length, context.names.names.size]);
  definitionContexts.set(after, {
    ...context,
    names: { ...context.names, body: body.slice(0, start) + patch.replacement + body.slice(end) },
  });
}

/** Read the same sites as the scoped lookup, without touching any math fields. */
export function visualDefinitionReading(doc: LatexVisualDocument) {
  if (!doc.setup || doc.generated || doc.setup.standaloneFragment || doc.setup.opaque) return null;
  const { names, bodyFrom } = definitionContext(doc, doc.setup);
  return { names, bodyFrom };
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

/** The document's own definitions and the meaning of each name by place, for one reading. */
function withDocumentDefinitions<T>(
  source: string,
  setup: LatexVisualSetup,
  read: (boundary: DocumentBoundary) => T,
): T {
  const preamble = setup.math.packages.preamble;
  const outer = setup.opaque?.commands;
  const cached = ownDefinitionsCache.find(
    (entry) => entry.source === source && entry.preamble === preamble && entry.outer === outer,
  );
  const reading = cached ?? documentOwnDefinitions(source, setup);
  if (!cached) {
    ownDefinitionsCache.unshift(reading);
    if (ownDefinitionsCache.length > 8) ownDefinitionsCache.pop();
  }
  return withLatexDocumentDefinitions(
    reading.definitions,
    () => read(reading.boundary),
    reading.names,
  );
}

/**
 * Every command the document defines itself, in its preamble, this body or an outer body,
 * with its definition when each definition of the name is a literal one that reads the same.
 */
function documentOwnDefinitions(source: string, setup: LatexVisualSetup) {
  const preamble = setup.math.packages.preamble;
  const outer = setup.opaque?.commands;
  const definitions = new Map<string, LatexBodyDefinition | null>();
  const record = (name: string, definition: LatexBodyDefinition | null | undefined) => {
    const known = definitions.get(name);
    const same =
      known === undefined ||
      (!!known && !!definition && known.args === definition.args && known.body === definition.body);
    definitions.set(name, same && definition?.name === name ? definition : null);
  };
  // The preamble is read as the setup masks it; written files and verbatim text never run.
  const boundary = latexDocumentBoundary(source);
  const body = maskLatexSource(boundary ? source.slice(boundary.from) : source, { literals: true });
  for (const masked of [setup.math.packages.preamble, body])
    for (const site of latexDefinitionSites(masked))
      record(site.name, latexBodyDefinitionRun(masked, site.index, 1)?.definitions[0]);
  // Rule T: a name the text can redefine anywhere is the document's own everywhere, and one
  // with a definition out of place has no meaning Visual can read.
  const names = latexDocumentNames(preamble, documentBody(source, boundary));
  for (const [name, statement] of names.names)
    if (!statement || !definitions.has(name)) definitions.set(name, null);
  for (const [name, definition] of outer ?? []) record(name, definition);
  for (const name of documentOwnNames(source, setup))
    if (!definitions.has(name)) definitions.set(name, null);
  return { source, preamble, outer, definitions, names, boundary };
}

/**
 * The argument grammar of a command Visual shows as an exact source piece: a body
 * definition's or an inert preamble macro's arity, then a package signature. Null when
 * the grammar is unknown, including any other preamble definition of the name.
 */
function sourcePieceArguments(name: string, setup: LatexVisualSetup): string | null {
  const opaque = setup.opaque?.commands ?? new Map<string, LatexBodyDefinition | null>();
  const body = opaque.get(name);
  if (body) return "m".repeat(body.args);
  const preamble = preambleLiteralDefinitions(setup);
  if (preamble.has(name)) {
    const definition = preamble.get(name);
    if (!definition) return null;
    if (inertReplacement(definition.body, setup, opaque)) return "m".repeat(definition.args);
    return definition.args === 1 &&
      definition.body.startsWith("{") &&
      scopedTextTemplate(name, layoutContext(setup))
      ? "m"
      : null;
  }
  if (opaque.has(name)) return null;
  // A name the document defines elsewhere reads with its own definition, never a package's.
  if (latexDocumentDefines(name)) {
    const definition = latexDocumentDefinition(name);
    return definition && inertReplacement(definition.body, setup, opaque)
      ? "m".repeat(definition.args)
      : null;
  }
  if (name === "qedhere" && signaturePackages(setup).has("amsthm")) return "";
  return (
    latexCommandSignature(name, signaturePackages(setup)) ??
    latexExamCommandSignature(name, setup.exam)
  );
}

const classPackages = new WeakMap<object, ReadonlySet<string>>();

/** The loaded packages and the document class, which defines commands as a package does. */
function signaturePackages(setup: LatexVisualSetup): ReadonlySet<string> {
  const { packages } = setup.math;
  const cached = classPackages.get(packages);
  if (cached) return cached;
  const documentClass = /^\\documentclass\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/u.exec(
    packages.preamble.slice(packages.documentClass ?? packages.preamble.length),
  )?.[1];
  const loaded = documentClass
    ? new Set([...packages.loaded, documentClass.trim()])
    : packages.loaded;
  classPackages.set(packages, loaded);
  return loaded;
}

/** Whether a macro's replacement draws as prose a small preview can show. */
const drawableProse = (nodes: readonly JSONContent[]) =>
  nodes.every(
    (part) =>
      ["text", "hardBreak", "latexInlineMath"].includes(String(part.type)) ||
      (part.type === "latexInlineCommand" && ["ref", "eqref"].includes(String(part.attrs?.name))),
  );

/**
 * A call of a preamble macro with arguments whose replacement only wraps them in text,
 * formatting or direction Visual reads, such as `\\newcommand{\\en}[1]{\\lr{#1}}`: drawn
 * from its replacement as locked text.
 */
function drawnMacroAt(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
  depth: number,
): InlinePiece | null {
  const call = LATEX_CONTROL_WORD.exec(source.slice(at));
  const opaque = setup.opaque?.commands ?? new Map<string, LatexBodyDefinition | null>();
  if (!call || opaque.has(call[1]!)) return null;
  const definition = preambleLiteralDefinitions(setup).get(call[1]!);
  // A line break in the read (comment-masked) body may be a comment that joins the lines.
  if (!definition?.args || definition.body.length > 16_384 || /[\r\n]/u.test(definition.body))
    return null;
  const read = readLatexSignature(source, at + call[0].length, "m".repeat(definition.args));
  if (!read) return null;
  const raw = source.slice(at, read.end);
  if (maskLatexSource(raw, { literals: true }) !== raw || /\\verb|\\(?:begin|end)\b/u.test(raw))
    return null;
  // A literal internal-link wrapper prints its label, never its target. Only
  // interpolate a simple key and keep the complete invocation as the source atom.
  const link =
    definition.args === 1 &&
    /^\\hyperlink\{[\w:-]*#1\}\{(\\textcolor\{[\w-]+\}\{\\textbf\{\[#1\]\}\}|\[#1\])\}$/u.exec(
      definition.body,
    );
  let template = link ? link[1]! : definition.body;
  if (!link && !inertReplacement(definition.body, setup, opaque)) {
    const scoped =
      definition.args === 1 &&
      definition.body.startsWith("{") &&
      scopedTextTemplate(call[1]!, layoutContext(setup));
    if (!scoped || !scoped.preview || !inertReplacement(raw.slice(call[0].length), setup, opaque))
      return null;
    template = scoped.preview;
  }
  const values: string[] = [];
  for (let cursor = at + call[0].length; values.length < definition.args;) {
    const argument = latexSourceArgument(source, cursor);
    if (!argument) return null;
    values.push(argument.value);
    cursor = argument.end;
  }
  // Substitution is text joining: every join between the body's parts and the arguments
  // must keep TeX's tokens, or the call stays a piece. A control word before a letter or a
  // space would read on or swallow it, and a lone backslash would start a new command.
  if (definition.body.includes("##")) return null;
  let expansion = "";
  if (link && !/^[A-Za-z0-9:-]+$/u.test(values[0]!)) return null;
  for (const part of template.split(/(#[1-9])/u)) {
    const value = /^#[1-9]$/u.test(part) ? values[Number(part[1]) - 1]! : part;
    if (!value) continue;
    if (
      (ENDS_WITH_CONTROL_WORD.test(expansion) && /^[\p{L}\p{M}\s]/u.test(value)) ||
      (/\\+$/u.exec(expansion)?.[0].length ?? 0) % 2
    )
      return null;
    expansion += value;
  }
  const content = parseInline(expansion, setup, depth + 1);
  if (!content || !drawableProse(content)) return null;
  return {
    end: read.end,
    node: {
      type: "latexInlineCommand",
      attrs: { name: "proseMacro", argument: call[1], raw, linkText: expansion },
      ...(marks.length ? { marks: marks.map(latexMarkNode) } : {}),
    },
  };
}

// Names the standard classes print in English; babel and other languages change them.
const LATEX_ENGLISH_NAMES: Readonly<Record<string, string>> = {
  figurename: "Figure",
  tablename: "Table",
  contentsname: "Contents",
  listfigurename: "List of Figures",
  listtablename: "List of Tables",
  abstractname: "Abstract",
  appendixname: "Appendix",
  chaptername: "Chapter",
  partname: "Part",
  indexname: "Index",
};
// Logos, and control symbols that print nothing where they stand (`\@` spacing, `\/`
// italic correction, `\-` a hyphenation point).
const LATEX_KERNEL_TEXT: Readonly<Record<string, string>> = {
  TeX: "TeX",
  LaTeX: "LaTeX",
  LaTeXe: "LaTeX2\u03b5",
  "@": "",
  "/": "",
  "-": "",
};
const ENGLISH_LANGUAGE =
  /^(?:english|american|british|USenglish|UKenglish|canadian|australian|newzealand)$/u;
// Packages and classes that print the names in another language.
const LOCALIZING_PACKAGES = /^(?:xepersian|arabxetex|ctex|ctexart|ctexrep|ctexbook|xeCJK|kotex)$/u;

/**
 * A kernel name or logo the document does not define itself, drawn as locked text (only
 * an explicit source edit changes it). A name in another language stays a source piece.
 */
function kernelTextAt(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
): InlinePiece | null {
  const call = /^\\(?:([A-Za-z]+)(?![\p{L}\p{M}])|([@/-]))/u.exec(source.slice(at));
  const name = call?.[1] ?? call?.[2];
  if (!call || !name || setup.opaque?.commands.has(name)) return null;
  // A control word's atom holds the spaces TeX skips, so the text after it reads as printed.
  const end = call[1] ? skippedSpacesEnd(source, at + call[0].length) : at + call[0].length;
  const raw = source.slice(at, end);
  if (preambleLiteralDefinitions(setup).has(name) || setup.math.macros[name]) return null;
  let text = Object.hasOwn(LATEX_KERNEL_TEXT, name) ? LATEX_KERNEL_TEXT[name] : undefined;
  if (text === undefined && Object.hasOwn(LATEX_ENGLISH_NAMES, name)) {
    if (
      // Any other declared language can be switched to (\selectlanguage, otherlanguage).
      ![...setup.language.languages].every((language) => ENGLISH_LANGUAGE.test(language)) ||
      [...signaturePackages(setup)].some((loaded) => LOCALIZING_PACKAGES.test(loaded))
    )
      return { end, node: sourcePieceNode(raw, call[0], "", marks) };
    text = LATEX_ENGLISH_NAMES[name];
  }
  if (text === undefined) return null;
  return {
    end,
    node: {
      type: "latexInlineCommand",
      attrs: { name: "proseMacro", argument: name, raw, linkText: text },
      ...(marks.length ? { marks: marks.map(latexMarkNode) } : {}),
    },
  };
}

/** `\\url|…|`, read like `\\verb` up to the same character on its line: a source piece. */
function delimitedUrlAt(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
): InlinePiece | null {
  const call = /^\\url([^\sA-Za-z{\\%])/u.exec(source.slice(at));
  if (
    !call ||
    !setup.math.packages.loaded.has("url") ||
    preambleLiteralDefinitions(setup).has("url")
  )
    return null;
  const close = source.indexOf(call[1]!, at + call[0].length);
  if (close < 0 || /[\r\n]/u.test(source.slice(at, close))) return null;
  const raw = source.slice(at, close + 1);
  return { end: close + 1, node: sourcePieceNode(raw, "\\url", "", marks) };
}

/** Where TeX resumes after the spaces and one line end it skips past a control word. */
function skippedSpacesEnd(source: string, at: number) {
  return at + /^[\t ]*(?:\r?\n[\t ]*)?/u.exec(source.slice(at))![0].length;
}

// Recognize only literal, one-argument wrappers. Keep their calls intact so
// a paragraph can be edited without expanding a publisher's macros.
function retainedProseCall(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
): InlinePiece | null {
  const call = LATEX_CONTROL_WORD.exec(source.slice(at));
  if (!call) return null;
  const name = call[1]!;
  if (setup.opaque?.commands.has(name)) return null;
  const definition = preambleLiteralDefinitions(setup).get(name);
  const body = definition?.args === 1 ? definition.body : "";
  const note = body === "\\endnote{#1}";
  const label = /^\\label\{[A-Za-z0-9:.-]*#1\}$/u.test(body);
  const font = /^\{\\protect\\([A-Za-z]+?)(?:\\bslash)?#1\}$/u.exec(body)?.[1];
  const code =
    font && preambleLiteralDefinitions(setup).get(font)?.body === "\\normalfont\\ttfamily";
  const margin =
    name === "footnote" &&
    latexDocumentNamesInForce()?.count(name) === 1 &&
    /\\renewcommand\s*\{\\footnote\}\[1\]\{\\refstepcounter\{([A-Za-z]+)\}\\textsuperscript\{\\the\1\}\\marginpar\{(?:\\color\{[A-Za-z]+\})?\\raggedright\\footnotesize\\textsuperscript\{\\the\1\}#1\}\}/u.test(
      setup.math.packages.preamble,
    );
  if (!note && !label && !code && !margin) return null;
  const arg = latexSourceArgument(source, at + call[0].length);
  if (
    !arg ||
    (label && !/^[A-Za-z0-9:._-]+$/u.test(arg.value)) ||
    (code && !/^[A-Za-z0-9.*@_-]+$/u.test(arg.value)) ||
    /\\(?:verb|begin|end|input|include|catcode|global|[egx]?def|let|newcommand|renewcommand)\b/u.test(
      arg.value,
    )
  )
    return null;
  const raw = source.slice(at, arg.end);
  return { end: arg.end, node: sourcePieceNode(raw, call[0], "m", marks) };
}

// Pandoc templates replace these readers to wrap long code and links. Keep
// the complete call protected instead of interpreting it as standard markup.
function wrappedProseCall(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
): InlinePiece | null {
  const link = source.startsWith("\\href{", at);
  if (!link && !source.startsWith("\\texttt{", at)) return null;
  const name = link ? "href" : "texttt";
  if (setup.opaque?.commands.has(name)) return null;
  const { preamble, loaded } = setup.math.packages;
  const template = link
    ? /\\def\s*\\href#1#2\{\s*\\IfBeginWith\{#1\}\{https:\/\/doi\.org\}\s*\{\\href@Urllike\{#1\}\{#2\}\}\{\\href@Notdoi\{#1\}\{#2\}\}\}/u
    : /\\def\s*\\texttt#1\{\s*\\expandafter\\textttOrig\{\\seqsplit\{#1\}\}\s*\}/u;
  if (!loaded.has(link ? "hyperref" : "seqsplit") || !template.test(preamble)) return null;
  const first = latexSourceArgument(source, at + name.length + 1);
  const last = link && first ? latexSourceArgument(source, first.end) : first;
  if (
    !first ||
    !last ||
    !/^[^\\{}%$\r\n]+$/u.test(first.value) ||
    !/^[^\\{}%$\r\n]+$/u.test(last.value.replace(/\\texttt\{[^\\{}%$\r\n]+\}/gu, "X"))
  )
    return null;
  return {
    end: last.end,
    node: sourcePieceNode(source.slice(at, last.end), "\\" + name, link ? "mm" : "m", marks),
  };
}

/** A call with a known argument grammar, kept as an exact source piece. */
function sourcePieceAt(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
): InlinePiece | null {
  const call = LATEX_CONTROL_WORD.exec(source.slice(at));
  if (!call) return null;
  const args = sourcePieceArguments(call[1]!, setup);
  if (args === null) return null;
  const after = at + call[0].length;
  const read = readLatexSignature(source, after, args);
  if (!read) return null;
  // TeX skips the spaces after a control word, and while looking for an optional argument.
  const end =
    read.end === after || read.open.some((slot) => !slot.adjacent)
      ? skippedSpacesEnd(source, read.end)
      : read.end;
  // An argument TeX would still read, past a comment, is one Visual cannot prove.
  if (latexFillsOpenSlot(source.slice(end), read.open)) return null;
  const raw = source.slice(at, end);
  // Comments and verbatim text inside arguments change how their braces read.
  if (maskLatexSource(raw, { literals: true }) !== raw || /\\verb|\\(?:begin|end)\b/u.test(raw))
    return null;
  // A call runs its arguments: they must be as inert as a definition's replacement. Unit
  // and length arguments may also name units and registers, never a call with arguments.
  const opaque = setup.opaque?.commands ?? new Map<string, LatexBodyDefinition | null>();
  const measured =
    UNIT_ARGUMENT_COMMANDS.has(call[1]!) &&
    !opaque.has(call[1]!) &&
    !preambleLiteralDefinitions(setup).has(call[1]!);
  const argumentsSource = raw
    .slice(call[0].length)
    .replace(measured ? /\\[A-Za-z]+(?![A-Za-z])(?!\s*[{[])/gu : /(?!)/u, "");
  if (!inertReplacement(argumentsSource, setup, opaque)) return null;
  return { end, node: sourcePieceNode(raw, call[0], args, marks) };
}

/** A conditional's whole `\if…\fi` span, kept as one exact source piece: which branch runs
 * is not drawn. */
function conditionalPieceAt(
  source: string,
  at: number,
  setup: LatexVisualSetup | undefined,
  marks: readonly string[],
): InlinePiece | null {
  const call = LATEX_CONTROL_WORD.exec(source.slice(at));
  const own = setup
    ? ownText(setup, source)
    : documentOwn
      ? ownTextAt(documentOwn.place)
      : latexOwnTextOf(() => source);
  // One not proved a conditional here is kept as written too.
  if (!call || latexConditionalHere(call[1]!, source, at + call[0].length, own) === false)
    return null;
  const end = latexConditionalEnd(source, at, own);
  return end === null
    ? null
    : { end, node: sourcePieceNode(source.slice(at, end), call[0], "", marks) };
}

// A TeX drawing inside math is not a MathLive formula. Keep its delimiters
// and arguments together so that Source can still open the original call.
const picture = /\\(?:tikz(?![A-Za-z])|begin\s*\{(?:tikzpicture|pgfpicture)\})/u;
const drawingMacros = new WeakMap<object, Set<string>>();
function containsMathDrawing(source: string, setup: LatexVisualSetup): boolean {
  if (picture.test(source)) return true;
  if (!source.includes("\\")) return false;
  let names = drawingMacros.get(setup.math);
  if (!names) {
    names = new Set<string>();
    if (picture.test(setup.math.packages.preamble))
      for (const [name, definition] of preambleLiteralDefinitions(setup))
        if (definition && picture.test(definition.body)) names.add(name);
    drawingMacros.set(setup.math, names);
  }
  if (!names.size) return false;
  for (const call of source.matchAll(/\\([A-Za-z@]+)/gu)) {
    if (names.has(call[1]!)) return true;
  }
  return false;
}

function parseInline(source: string, setup?: LatexVisualSetup, depth = 0): JSONContent[] | null {
  return readInline(source, setup, depth) ?? null;
}

/** Projection and source mapping put the same outer mark on each child. An empty
 * wrapper owns a zero-width piece carrying the surrounding text marks. */
function wrappedInlineNode(
  wrapper: NonNullable<ReturnType<typeof latexInlineWrapper>>,
  marks: readonly string[],
  child?: JSONContent,
): JSONContent {
  const mark = { type: latexInlineWrapperMark(wrapper.attrs), attrs: wrapper.attrs };
  return child
    ? { ...child, marks: [mark, ...(child.marks ?? [])] }
    : latexEmptyWrapperNode(mark, marks.map(latexMarkNode));
}

// Only a syntax miss (null) can be retried as a layout wrapper. On exhaustion
// (undefined), peeling off one group and trying again would restart the same work.
function readInline(
  source: string,
  setup?: LatexVisualSetup,
  depth = 0,
  marks: readonly string[] = [],
  scoped = false,
  runs: LatexWrapperRuns = new Map(),
): JSONContent[] | null | undefined {
  if (depth > MAX_INLINE_DEPTH) return undefined;
  const nodes: JSONContent[] = [];
  let currentMarks = marks;
  for (let at = 0; at < source.length;) {
    // A name the document defines, called here or opening a group here, means what the
    // document says: no built-in reader or wrapper reads it, only the document's own
    // definition or a source piece; otherwise the text stays source.
    const own = documentDefines(
      LATEX_CONTROL_WORD.exec(source.slice(source[at] === "{" ? at + 1 : at))?.[1] ?? "",
      setup,
    );
    const wrapper = own ? null : latexInlineWrapper(source, at, runs);
    if (wrapper) {
      const { value, end } = wrapper.body;
      if (!value) nodes.push(wrappedInlineNode(wrapper, currentMarks));
      else {
        const content = readInline(value, setup, depth + 1, currentMarks, scoped, runs);
        if (!content) return content;
        for (const child of content) nodes.push(wrappedInlineNode(wrapper, currentMarks, child));
      }
      at = end;
      continue;
    }
    let piece = own ? null : inlinePiece(source, at, currentMarks, scoped, depth);
    if (
      setup &&
      piece?.node?.type === "latexInlineMath" &&
      (unsupportedMathOption(source.slice(at, piece.end), setup.math.macros) ||
        usesOpaqueName(source.slice(at, piece.end), setup) ||
        containsMathDrawing(source.slice(at, piece.end), setup))
    )
      piece = {
        end: piece.end,
        node: sourcePieceNode(source.slice(at, piece.end), "", "", currentMarks),
      };
    if (!piece) piece = conditionalPieceAt(source, at, setup, currentMarks);
    if (!piece && setup) {
      const call = LATEX_CONTROL_WORD.exec(source.slice(at));
      const macro =
        call && !setup.opaque?.commands.has(call[1]!) ? setup.math.macros[call[1]!] : undefined;
      const body =
        macro?.args === 0 && macro.def.length <= 16_384
          ? parseInline(macro.def, undefined, depth + 1)
          : null;
      if (call && macro && body && drawableProse(body)) {
        // TeX prints `\foo test` as "Footest": the skipped spaces belong to the atom.
        const end = skippedSpacesEnd(source, at + call[0].length);
        piece = {
          end,
          node: {
            type: "latexInlineCommand",
            attrs: {
              name: "proseMacro",
              argument: call[1],
              raw: source.slice(at, end),
              linkText: macro.def,
            },
          },
        };
      }
    }
    if (!piece && setup) piece = drawnMacroAt(source, at, setup, currentMarks, depth);
    if (!piece && setup && !own) piece = kernelTextAt(source, at, setup, currentMarks);
    if (!piece && setup && !own) piece = delimitedUrlAt(source, at, setup, currentMarks);
    if (!piece && setup && own)
      piece =
        retainedProseCall(source, at, setup, currentMarks) ??
        wrappedProseCall(source, at, setup, currentMarks);
    if (!piece && setup) piece = sourcePieceAt(source, at, setup, currentMarks);
    if (!piece) return null;
    if (piece.ignored) {
      at = piece.end;
      continue;
    }
    if (piece.declaration) {
      currentMarks = withLatexTextMark(currentMarks, piece.declaration);
      at = piece.end;
      continue;
    }
    const children = piece.group
      ? readInline(
          source.slice(piece.group.from, piece.group.to),
          setup,
          depth + 1,
          piece.group.marks,
          true,
          runs,
        )
      : [piece.node!];
    if (!children) return children;
    for (const node of children) {
      const previous = nodes.at(-1);
      if (
        node.type === "text" &&
        previous?.type === "text" &&
        JSON.stringify(node.marks ?? []) === JSON.stringify(previous.marks ?? [])
      )
        nodes[nodes.length - 1] = { ...previous, text: previous.text! + node.text! };
      else nodes.push(node);
    }
    at = piece.end;
  }
  return nodes;
}

function sourceId(index: number): string {
  return `latex-block-${index}`;
}

function withSourceId(node: JSONContent, id: string): JSONContent {
  return { ...node, attrs: { ...node.attrs, sourceId: id } };
}

function parseHeading(source: string): JSONContent | null {
  const heading = latexHeadingSource(source);
  if (!heading || source.slice(heading.end).trim()) return null;
  // `\section*[Short]{Long}` does not print as a heading in standard classes.
  if (heading.starred && heading.shortTitle) return null;
  const content = parseInline(source.slice(heading.title.from, heading.title.to));
  if (content === null) return null;
  const level = LATEX_HEADING_STYLES.find((style) => style.command === heading.command)!.level;
  const node: JSONContent = {
    type: "heading",
    attrs: {
      level,
      latexCommand: heading.command,
      unnumbered: heading.starred,
      referenceLabel: heading.label?.value ?? null,
    },
    content,
  };
  // Bytes the heading model cannot hold (a short title, separators) travel
  // with the heading through copy, cut and paste.
  const authored = source.slice(0, heading.end);
  if (serializeLatexVisualBlock(node) !== authored) node.attrs!.latexSource = authored;
  return node;
}

interface LatexListItemSource {
  readonly from: number;
  readonly to: number;
  readonly bodyFrom: number;
  readonly bodyTo: number;
  readonly blocks: readonly LatexVisualSourceBlock[];
}
interface LatexListSource {
  readonly raw: string;
  readonly bodyFrom: number;
  readonly close: number;
  readonly environment: string;
  readonly items: readonly LatexListItemSource[];
}

/** The empty first line of an item that opens with a formula or a box writes nothing. */
const ITEM_LEAD: LatexVisualSourceBlock = {
  id: "exam-item-lead",
  from: 0,
  to: 0,
  node: { type: "paragraph" },
  source: "",
  editable: true,
};

const LATEX_ITEM_SLOT: LatexVisualSourceBlock = {
  id: "item-slot",
  from: 0,
  to: 0,
  node: { type: "paragraph" },
  source: "",
  editable: true,
};
const LATEX_ITEM_SLOT_GAP = /^[\t ]*\r?\n[\t ]*\r?\n/u;

/** An item's body as Visual reads it: one starting with a blank line has an empty first slot. */
function projectLatexItemBody(
  body: string,
  depth: number,
  setup: LatexVisualSetup,
  environment: string,
): LatexVisualDocument {
  const projected =
    environment === "enumerate"
      ? withinLatexEnumerate(() => projectLatexVisualDocument(body, depth, setup))
      : projectLatexVisualDocument(body, depth, setup);
  // A leading \par before another paragraph separates the empty first slot
  // from the next one. Filling the slot must leave that separator in the gap.
  if (
    projected.blocks.length > 1 &&
    projected.blocks[0]?.source === "\\par" &&
    body.startsWith("\\par")
  )
    return { ...projected, blocks: [LATEX_ITEM_SLOT, ...projected.blocks.slice(1)] };
  if (!LATEX_ITEM_SLOT_GAP.test(body) || !projected.blocks.length) return projected;
  return {
    ...projected,
    blocks: [LATEX_ITEM_SLOT, ...projected.blocks],
    content: {
      ...projected.content,
      content: [LATEX_ITEM_SLOT.node, ...(projected.content.content ?? [])],
    },
  };
}

function parseList(
  source: string,
  depth: number,
  setup: LatexVisualSetup,
  sourceRanges?: { from: number; to: number }[],
): JSONContent | null {
  if (depth > 32) return null;
  // The exam class's questions, parts and choices are ordered lists with their own items.
  const exam = latexExamListOpening(source, setup.exam);
  const opening = exam ? null : /^\\begin\{(itemize|enumerate)\}/u.exec(source);
  if (!opening && !exam) return null;
  const environment = exam?.kind ?? opening![1]!;
  const optionRange = exam ? null : optionalArgumentRange(source, opening![0].length);
  const options = parseLatexListOptions(optionRange?.source ?? "");
  // Beamer's default overlay for the items (`[<+->]`) must leave them printed in this mode.
  const overlay = /^\s*</u.test(optionRange?.source ?? "");
  if (
    !options ||
    (overlay && !latexListOverlayShown(optionRange!.source, setup.beamer)) ||
    (environment === "enumerate"
      ? options.label !== null && !latexListLabelPresentation(options.label)
      : (options.label !== null && latexListBullet(options.label) === null) ||
        options.resume ||
        options.start !== 1)
  )
    return null;
  const bodyFrom = optionRange?.end ?? exam?.length ?? opening![0].length;
  const closing = `\\end{${environment}}`;
  const close = source.lastIndexOf(closing);
  if (close < bodyFrom || source.slice(close + closing.length).trim() !== "") return null;
  const body = source.slice(bodyFrom, close);
  const matches: {
    index: number;
    length: number;
    label: string | null;
    exam?: LatexExamItem | null;
  }[] = [];
  // Comments and literal text (`\verb`, verbatim) never open an item.
  const scan = maskLatexSource(body, { literals: true });
  // An opener inside a conditional may not run: it opens no item, and what it would count is
  // not proved.
  let conditionals = 0;
  const hidden: number[] = [];
  const own = ownText(setup, source);
  for (let cursor = 0; cursor < body.length; cursor++) {
    const word =
      scan[cursor] === "\\" ? /^\\([A-Za-z@]+)/u.exec(scan.slice(cursor, cursor + 96)) : null;
    const opens =
      word && word[1] !== "fi" && word[1] !== "newif"
        ? latexConditionalHere(word[1]!, body, cursor + word[0].length, own)
        : false;
    // A name declared only here or later is not proved a conditional: the list stays as written.
    if (opens === "unknown") return null;
    if (word && (word[1] === "fi" || word[1] === "newif" || opens)) {
      cursor += word[0].length - 1;
      if (word[1] === "fi") conditionals = Math.max(0, conditionals - 1);
      else if (word[1] !== "newif") conditionals++;
      // `\newif\iffoo` declares a conditional; it opens none.
      else cursor += /^\s*\\[A-Za-z@]+/u.exec(scan.slice(cursor + 1))?.[0].length ?? 0;
    } else if (scan[cursor] === "{") {
      const close = closingBrace(scan, cursor);
      if (close === null) return null;
      cursor = close;
    } else if (scan.startsWith("\\begin{", cursor)) {
      const close = matchingEnvironmentEnd(body, cursor);
      if (close === null) return null;
      cursor = close - 1;
    } else if (conditionals > 0 && scan[cursor] === "\\") {
      const opener = exam
        ? latexExamItemOpening(body.slice(cursor), exam.kind, setup.exam!)
        : latexItemOpeningEnd(body.slice(cursor));
      if (opener !== null) hidden.push(cursor);
      cursor += word ? word[0].length - 1 : 1;
    } else if (exam && scan[cursor] === "\\") {
      const item = latexExamItemOpening(body.slice(cursor), exam.kind, setup.exam!);
      if (item === "refused") return null;
      if (item) {
        matches.push({ index: cursor, length: item.length, label: null, exam: item.item });
        cursor += item.length - 1;
      } else cursor++;
    } else if (scan[cursor] === "\\") {
      const item = itemOpening(body, cursor);
      if (item === "unread") return null;
      if (item) {
        matches.push({ index: cursor, ...item });
        cursor += item.length - 1;
      } else cursor++;
    }
  }
  if (matches.length === 0) return null;
  // Setup before the first item (spacing, the counter) keeps its bytes and is drawn; a
  // conditional there keeps its bytes too, drawn as its source.
  const lead = body.slice(0, matches[0]!.index);
  const leadParts = latexLeadConditionals(lead, own);
  if (!leadParts || !latexListLead(leadParts.rest)) return null;
  // Counter commands before an item or in one number the items after them.
  const counter = exam
    ? latexExamListCounter(exam.kind)
    : environment === "enumerate"
      ? { name: latexEnumerateCounter() ?? "", css: "list-item" }
      : null;
  const leading =
    hidden[0]! < matches[0]!.index ||
    leadParts.pieces.length > 0 ||
    (counter && callsStatefulOwnCommand(lead, setup))
      ? "unknown"
      : counter?.name
        ? latexCounterChange(lead, counter.name)
        : null;
  // Numbers are withheld from where an unread change stands, the lead included, until a
  // readable `\setcounter`.
  let numbersKnown = leading !== "unknown";
  let carried = leading === "unknown" ? null : leading;
  const items: JSONContent[] = [];
  const itemRanges: LatexListItemSource[] = [];
  for (let index = 0; index < matches.length; index++) {
    const start = matches[index]!.index + matches[index]!.length;
    const end = index + 1 < matches.length ? matches[index + 1]!.index! : body.length;
    let [trimFrom, trimTo] = trimSourceRange(body, start, end);
    // Comment lines closing an item stay after its text, with the line ends they keep.
    for (let line; (line = /\n[\t ]*%[^\n]*$/u.exec(body.slice(trimFrom, trimTo)));)
      [trimFrom, trimTo] = trimSourceRange(body, trimFrom, trimFrom + line.index);
    // Text after a blank line leaves the item's first slot empty: the body starts at its line end.
    const slot = /(\r?\n[\t ]*\r?\n\s*)$/u.exec(body.slice(matches[index]!.index, trimFrom));
    if (!exam && slot) trimFrom -= slot[1]!.length;
    const item = body.slice(trimFrom, trimTo);
    sourceRanges?.push({ from: bodyFrom + trimFrom, to: bodyFrom + trimTo });
    const projected = projectLatexItemBody(item, depth + 1, setup, environment);
    // An exam item keeps what Visual cannot draw locked in place, not its whole list raw. One
    // that opens with a formula or a box gets an empty first line, which writes nothing.
    const firstType = projected.blocks[0]?.node.type;
    const lead = firstType === "latexDisplayMath" || (!!exam && firstType !== "paragraph");
    if (
      (projected.rawBlocks > 0 && !exam) ||
      (!lead && projected.blocks[0]?.node.type !== "paragraph")
    )
      return null;
    const range: LatexListItemSource = {
      from: bodyFrom + matches[index]!.index,
      to: bodyFrom + end,
      bodyFrom: bodyFrom + trimFrom,
      bodyTo: bodyFrom + trimTo,
      blocks: lead ? [ITEM_LEAD, ...projected.blocks] : projected.blocks,
    };
    itemRanges.push(range);
    const label = matches[index]!.label;
    const examItem = matches[index]!.exam;
    // `\item[label]` does not step the counter: a change waits for the next numbered item.
    const step =
      numbersKnown && carried && label === null
        ? latexCounterStepStyle(carried, counter!.css)
        : null;
    if (step) carried = null;
    const own =
      hidden.some((at) => at >= start && at < end) ||
      (counter && callsStatefulOwnCommand(item, setup))
        ? "unknown"
        : counter?.name
          ? latexCounterChange(item, counter.name)
          : null;
    const withheld = !numbersKnown && label === null;
    if (own === "unknown") {
      numbersKnown = false;
      carried = null;
    } else {
      carried = latexCounterChangeThen(carried, own);
      if (carried?.set !== null && carried?.set !== undefined) numbersKnown = true;
    }
    items.push({
      type: "listItem",
      attrs: {
        ...(examItem ? { latexExamItem: examItem } : {}),
        ...(step ? { latexCounterStep: step } : {}),
        ...(withheld ? { latexItemNumbers: "unknown" } : {}),
        sourceMeta: {
          from: range.from,
          // The item's authored bytes (marker, body, comments, line end) travel
          // with it into other lists.
          source: body.slice(matches[index]!.index, end),
          ...(label === null ? {} : { itemLabel: latexItemLabelText(label), itemSource: label }),
        },
      },
      content: [...(lead ? [ITEM_LEAD.node] : []), ...(projected.content.content ?? [])],
    });
  }
  return {
    type: environment === "itemize" ? "bulletList" : "orderedList",
    attrs: {
      sourceMeta: {
        raw: source,
        bodyFrom,
        close,
        environment,
        items: itemRanges,
      } satisfies LatexListSource,
      ...(options.resume ? { resume: true } : {}),
      ...(options.start !== 1 ? { start: options.start } : {}),
      ...(optionRange ? { latexListOptions: optionRange.source } : {}),
      ...(lead.trim() ? { latexListLead: lead } : {}),
      ...(leadParts.pieces.length ? { latexListLeadPieces: leadParts.pieces } : {}),
      // Resuming a list Visual does not read here leaves its numbers out: its start is not proved.
      ...(options.resume ? { latexListNumbers: "resumed" } : {}),
      ...(exam ? { latexExamList: setup.exam!.lists[exam.kind] } : {}),
    },
    content: items,
  };
}

/** The marker text of `\item[label]`, as plain text for the list marker. */
function latexItemLabelText(label: string): string {
  const text = metadataText(label);
  if (text !== null) return text;
  return latexMathGlyphs(label.replace(/\\(?:ref|eqref|cref|Cref|autoref)\{[^{}]*\}/gu, "??"))
    .replace(/\\[A-Za-z@]+\*?/gu, "")
    .replace(/[{}$_^~]/gu, (character) => (character === "~" ? "\u00a0" : ""))
    .trim();
}

export interface LatexVisualMathAttributes {
  readonly tex: string;
  readonly environment?: string | null;
  readonly wrapper?: "paren" | "dollar" | "bracket" | "double-dollar";
  readonly numbering?: readonly (readonly string[])[] | null;
  readonly numberingSource?: string | null;
  /** Exact source of a display the math field draws but cannot edit; it is saved unchanged. */
  readonly lockedSource?: string | null;
  /** The shared label of a `subequations` group, read when the group was parsed. */
  readonly groupLabel?: string | null;
}

export function latexVisualMathSource(
  attributes: LatexVisualMathAttributes,
  display: boolean,
): string {
  if (display && attributes.lockedSource) return attributes.lockedSource;
  if (display && attributes.numberingSource)
    return (
      patchDisplaySource(attributes.numberingSource, attributes.tex) ?? attributes.numberingSource
    );
  const tex = attributes.tex;
  // An empty body is one line break: a blank line inside a display does not build.
  const body = tex.trim() ? `\n${tex}\n` : "\n";
  if (display && attributes.environment)
    return `\\begin{${attributes.environment}}${body}\\end{${attributes.environment}}`;
  if (display && attributes.wrapper === "double-dollar") return `$$${body}$$`;
  if (display) return `\\[${body}\\]`;
  if (attributes.wrapper === "dollar") return `$${tex}$`;
  return `\\(${tex}\\)`;
}

export function parseLatexVisualMathSource(
  source: string,
  display: boolean,
): LatexVisualMathAttributes | null {
  const trimmed = source.trim();
  if (/\\(?:newcommand|renewcommand|def|catcode)\b/u.test(trimmed)) return null;
  if (!display) {
    if (/\\(?:label|tag|notag|nonumber)\b/u.test(trimmed)) return null;
    if (
      trimmed.startsWith("\\(") &&
      findDelimiter(trimmed, "\\)", 2) === trimmed.length - 2 &&
      trimmed.length >= 4
    )
      return { tex: trimmed.slice(2, -2), wrapper: "paren" };
    if (
      trimmed.startsWith("$") &&
      !trimmed.startsWith("$$") &&
      trimmed.length >= 2 &&
      findDelimiter(trimmed, "$", 1) === trimmed.length - 1 &&
      !trimmed.endsWith("$$")
    )
      return { tex: trimmed.slice(1, -1), wrapper: "dollar" };
    return null;
  }
  const project = (attributes: LatexVisualMathAttributes): LatexVisualMathAttributes | null => {
    if (!/\\(?:label|tag|notag|nonumber|qedhere)\b/u.test(attributes.tex)) return attributes;
    const numbered = projectMathNumbering(attributes.tex);
    if (!numbered) return null;
    if (!numbered.commands.some((row) => row.length > 0)) return attributes;
    return {
      ...attributes,
      tex: numbered.tex,
      numbering: numbered.commands,
      numberingSource: trimmed,
    };
  };
  if (
    trimmed.startsWith("\\[") &&
    trimmed.length >= 4 &&
    findDelimiter(trimmed, "\\]", 2) === trimmed.length - 2
  ) {
    return project({ tex: trimmed.slice(2, -2).trim(), wrapper: "bracket" });
  }
  if (
    trimmed.startsWith("$$") &&
    trimmed.length >= 4 &&
    findDelimiter(trimmed, "$$", 2) === trimmed.length - 2
  ) {
    return project({ tex: trimmed.slice(2, -2).trim(), wrapper: "double-dollar" });
  }
  const environment = /^\\begin\{([^}]+)\}([\s\S]*)\\end\{\1\}$/u.exec(trimmed);
  if (!environment || !isEditableLatexDisplayEnvironment(environment[1]!)) return null;
  // `\begin{equation}a\end{equation}\begin{equation}b\end{equation}` is two displays.
  if (matchingEnvironmentEnd(trimmed, 0) !== trimmed.length) return null;
  return project({
    tex: environment[2]!.trim(),
    environment: environment[1]!,
  });
}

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
    // including one with a label. Tags and per-row metadata stay protected.
    const switched = withMathNumbering(source, attributes.environment === "equation");
    if (switched === null) return null;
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

/**
 * Some displays have a wrapper or hidden material outside the field's editable rows.
 * Reuse the numbered-row patcher on their drawing, then map back to physical text.
 */
const WRAPPED_DISPLAY_MATH = /^\\begin\{([A-Za-z]+\*?)\}/u;

interface DrawingGap {
  from: number;
  to: number;
  originalLength: number;
}

/**
 * A display with its comments removed as TeX reads it: a comment also ends its line and the next
 * line's indentation, and a control word before it stays apart from the next letter.
 */
function mathDrawingSource(source: string, gaps?: DrawingGap[]): string {
  let result = "";
  let cursor = 0;
  for (const range of latexCommentRanges(source)) {
    result += source.slice(cursor, range.from);
    cursor = range.to;
    while (source[cursor] === " " || source[cursor] === "\t") cursor++;
    const from = result.length;
    if (/\\[A-Za-z]+$/u.test(result)) result += " ";
    gaps?.push({ from, to: result.length, originalLength: cursor - range.from });
  }
  return result + source.slice(cursor);
}

/**
 * amsmath's `\intertext{…}` ends a row and sets its prose between rows. The drawing gives the
 * prose its own unnumbered row, so the rows around it keep their numbers. Null: none present.
 */
function interjectedRowsSource(source: string, gaps?: DrawingGap[]): string | null {
  if (!/\\(?:short)?intertext\b/u.test(source)) return null;
  let result = "";
  let cursor = 0;
  let depth = 0;
  let environments = 0;
  const outer = subequationAlignment(source) ? 2 : 1;
  for (let at = 0; at < source.length; at++) {
    const char = source[at];
    if (char === "{") depth++;
    else if (char === "}") depth--;
    if (char !== "\\") continue;
    const rest = source.slice(at);
    const environment = /^\\(begin|end)\s*\{[^{}]*\}/u.exec(rest);
    if (environment) {
      environments += environment[1] === "begin" ? 1 : -1;
      at += environment[0].length - 1;
      continue;
    }
    const command = /^\\(?:short)?intertext\b\s*/u.exec(rest);
    if (!command) {
      at++;
      continue;
    }
    if (depth !== 0 || environments !== outer) return null;
    const argument = at + command[0].length;
    const end = source[argument] === "{" ? closingBrace(source, argument) : null;
    if (end === null) return null;
    const before = source.slice(cursor, at);
    const start = cursor + before.trimEnd().length;
    const from = result.length + before.trimEnd().length;
    const broken = /\\\\\*?(?:\s*\[[^[\]]*\])?\s*$/u.test(before);
    result += `${before.trimEnd()}${broken ? "" : " \\\\"}\n\\text${source.slice(argument, end + 1)}\\notag \\\\\n`;
    cursor = end + 1;
    while (/\s/u.test(source[cursor] ?? "")) cursor++;
    gaps?.push({ from, to: result.length, originalLength: cursor - start });
    at = cursor - 1;
  }
  return result + source.slice(cursor);
}

function hasDisplayDrawingEdits(source: string) {
  return (
    source.includes("%") ||
    /\\(?:short)?intertext\b/u.test(source) ||
    (source.includes("\\substack") && source.includes("\\vspace"))
  );
}

// A literal row-spacing adjustment in a substack affects print layout only.
// Keep it in the source map, never consume general lengths or other uses of \vspace.
function stackDrawingSource(source: string, gaps?: DrawingGap[]) {
  if (!source.includes("\\vspace") || !source.includes("\\substack")) return source;
  let cursor = 0;
  let result = "";
  let end = -1;
  for (const match of source.matchAll(/\\(?:[A-Za-z]+|[^\r\n])/gu)) {
    const at = match.index;
    if (match[0] === "\\substack" && at >= end) {
      end = latexSourceArgument(source, at + match[0].length)?.to ?? -1;
    } else if (match[0] === "\\vspace" && at < end) {
      const length = /^\\vspace\s*\{[+-]?\d+(?:\.\d+)?(?:pt|em|ex)\}(?=\s*\\\\)/u.exec(
        source.slice(at, end),
      );
      if (!length) continue;
      result += source.slice(cursor, at);
      gaps?.push({ from: result.length, to: result.length, originalLength: length[0].length });
      cursor = at + length[0].length;
    }
  }
  return result + source.slice(cursor);
}

// Only an edit within a continuous, authored slice can pass hidden layout,
// comments or interjected prose. Never write synthetic commands.
function patchDisplaySource(source: string, tex: string): string | null {
  if (source.includes("\\begin{tikzcd}")) return commutativeDiagram(source)?.patch(tex) ?? null;
  if (!hasDisplayDrawingEdits(source)) return patchNumberedMathSource(source, tex);
  const comments: DrawingGap[] = [];
  const spacing: DrawingGap[] = [];
  const prose: DrawingGap[] = [];
  const clean = stackDrawingSource(mathDrawingSource(source, comments), spacing);
  const plain = interjectedRowsSource(clean, prose) ?? clean;
  const edited = patchNumberedMathSource(plain, tex);
  if (edited === null || edited === plain) return edited === null ? null : source;
  let from = 0;
  while (from < plain.length && plain[from] === edited[from]) from++;
  let to = plain.length;
  let end = edited.length;
  while (to > from && end > from && plain[to - 1] === edited[end - 1]) {
    to--;
    end--;
  }
  const insert = edited.slice(from, end);
  for (const gaps of [prose, spacing, comments]) {
    let shift = 0;
    for (const gap of gaps) {
      if (to <= gap.from) break;
      if (from < gap.to) return null;
      shift += gap.originalLength - (gap.to - gap.from);
    }
    from += shift;
    to += shift;
  }
  const result = source.slice(0, from) + insert + source.slice(to);
  const check = stackDrawingSource(mathDrawingSource(result));
  return (interjectedRowsSource(check) ?? check) === edited ? result : null;
}

/** Any display maths source: editable when Visual can keep its bytes, locked otherwise. */
export function parseLatexVisualDisplayMath(source: string): LatexVisualMathAttributes | null {
  if (source.includes("\\begin{tikzcd}")) {
    const raw = source.trim();
    if (latexCommentRanges(raw).length) return parseWrappedDisplayMath(raw);
    const display = parseLatexVisualMathSource(raw, true);
    if (!display) return parseWrappedDisplayMath(raw);
    const diagram = commutativeDiagram(raw);
    return diagram
      ? { ...display, tex: diagram.tex, numberingSource: raw }
      : { ...display, lockedSource: raw };
  }
  if (
    latexCommentRanges(source).length ||
    /\\(?:short)?intertext\b/u.test(source) ||
    stackDrawingSource(source) !== source
  )
    return parseWrappedDisplayMath(source);
  return parseLatexVisualMathSource(source, true) ?? parseWrappedDisplayMath(source);
}

function parseWrappedDisplayMath(source: string): LatexVisualMathAttributes | null {
  const trimmed = source.trim();
  const uncommented = stackDrawingSource(mathDrawingSource(trimmed));
  const plain = interjectedRowsSource(uncommented) ?? uncommented;
  if (plain !== trimmed) {
    const display = parseLatexVisualMathSource(plain, true) ?? parseWrappedDisplayMath(plain);
    if (display && !display.lockedSource && patchDisplaySource(trimmed, display.tex) === trimmed)
      return { ...display, numberingSource: trimmed };
    return display && { ...display, numberingSource: null, lockedSource: trimmed };
  }
  const opening = WRAPPED_DISPLAY_MATH.exec(trimmed);
  const name = opening?.[1];
  if (
    !opening ||
    !name ||
    (name !== "subequations" && !isFixedMathGrid(name)) ||
    /\\(?:newcommand|renewcommand|def|catcode)\b/u.test(trimmed)
  )
    return null;
  if (matchingEnvironmentEnd(trimmed, 0) !== trimmed.length) return null;
  const grid = fixedMathGrid(trimmed);
  if (name !== "subequations" && !grid) return null;
  const body = trimmed.slice(grid?.head.length ?? opening[0].length, -`\\end{${name}}`.length);
  if (name === "subequations") {
    const group = subequationAlignment(trimmed);
    if (group && !/\\(?:short)?intertext\b/u.test(group.inner)) {
      // Require one complete, independently editable display. Keep the outer
      // wrapper in the same lossless source path used for individual row labels.
      const aligned = fixedMathGrid(group.inner)
        ? parseWrappedDisplayMath(group.inner)
        : parseLatexVisualMathSource(group.inner, true);
      if (
        aligned &&
        !aligned.lockedSource &&
        patchNumberedMathSource(group.inner, aligned.tex) === group.inner
      )
        return { ...aligned, numberingSource: trimmed, groupLabel: group.label };
    }
    // One labelled display; its rows take the letters of the shared number.
    const label = /^\s*(?:\\label\{([^{}\\%\s]+)\}\s*)?/u.exec(body)!;
    const inner = body.slice(label[0].length).trim();
    // The inner display is read as a display of its own, `\intertext` rows included.
    const display = /^\\begin\{subequations\}/u.test(inner)
      ? null
      : parseLatexVisualDisplayMath(inner);
    if (!display?.environment) return null;
    return {
      ...display,
      numberingSource: null,
      lockedSource: trimmed,
      groupLabel: label[1] ?? null,
    };
  }
  const tex = body.trim();
  const commands = /\\(?:label|tag|notag|nonumber|qedhere)\b/u.test(tex);
  const numbered = commands ? projectMathNumbering(tex) : null;
  if (commands && numbered === null) return null;
  return {
    tex: numbered?.tex ?? tex,
    environment: name,
    ...(numbered ? { numbering: numbered.commands } : {}),
    ...(patchNumberedMathSource(trimmed, numbered?.tex ?? tex) === trimmed
      ? { numberingSource: trimmed }
      : { lockedSource: trimmed }),
  };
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
 * Where a display's body sits between its own opening and closing delimiters, and `inner`,
 * everything between them with the spacing around the body.
 */
export function displayMathBodyRange(
  source: string,
): { from: number; to: number; inner: { from: number; to: number } } | null {
  const lead = source.length - source.trimStart().length;
  const raw = source.trim();
  const environment = /^\\begin\{([^{}]+)\}/u.exec(raw);
  const head =
    environment?.[0] ?? (raw.startsWith("\\[") ? "\\[" : raw.startsWith("$$") ? "$$" : null);
  const tail = environment ? `\\end{${environment[1]}}` : head === "\\[" ? "\\]" : "$$";
  if (!head || raw.length < head.length + tail.length || !raw.endsWith(tail)) return null;
  const inner = raw.slice(head.length, raw.length - tail.length);
  const start = lead + head.length;
  const from = start + (inner.length - inner.trimStart().length);
  return {
    from,
    to: Math.max(from, start + inner.trimEnd().length),
    inner: { from: start, to: start + inner.length },
  };
}

/** An environment is its own wrapper; editor nodes carry the schema's default otherwise. */
function displayMathWrapper(node: JSONContent): string {
  return node.attrs?.environment
    ? `environment:${node.attrs.environment}`
    : String(node.attrs?.wrapper ?? "bracket");
}

/**
 * An edited display with the same wrapper keeps every byte outside its body: the opening and
 * closing lines, their spacing and line endings. Toggling numbering by the environment's star
 * changes the two stars and nothing else. Numbered and locked displays have their own
 * writers. Undefined: not this kind of change.
 */
function patchedDisplayMathBody(
  previous: { readonly node: JSONContent; readonly source: string },
  node: JSONContent,
): string | null | undefined {
  if (previous.node.type !== "latexDisplayMath" || node.type !== "latexDisplayMath")
    return undefined;
  const before = String(previous.node.attrs?.environment ?? "");
  const after = String(node.attrs?.environment ?? "");
  const star = before !== after && before.replace(/\*$/u, "") === after.replace(/\*$/u, "");
  if (
    previous.node.attrs?.numberingSource ||
    previous.node.attrs?.lockedSource ||
    node.attrs?.numberingSource ||
    (displayMathWrapper(previous.node) !== displayMathWrapper(node) && !star) ||
    typeof node.attrs?.tex !== "string"
  )
    return undefined;
  const range = displayMathBodyRange(previous.source);
  if (
    !range ||
    previous.source.slice(range.from, range.to) !== String(previous.node.attrs?.tex ?? "")
  )
    return undefined;
  // A body that was or becomes empty has no spacing of its own to keep. Written between the
  // line breaks of an empty display it would leave a blank line, which does not build.
  const emptied = !String(previous.node.attrs?.tex ?? "").trim() || !node.attrs.tex.trim();
  const eol = /\r?\n/u.exec(previous.source.slice(range.inner.from, range.inner.to))?.[0] ?? "";
  const body = emptied
    ? replaceField(range.inner, node.attrs.tex.trim() ? eol + node.attrs.tex + eol : eol)
    : replaceField(range, node.attrs.tex);
  if (!star) return applyPatches(previous.source, [body]);
  const open = previous.source.slice(0, range.from).indexOf(`\\begin{${before}}`);
  const close = previous.source.slice(range.to).lastIndexOf(`\\end{${before}}`);
  return open < 0 || close < 0
    ? null
    : applyPatches(previous.source, [
        body,
        ...renameEnvironment(before, after, range.to + close, open),
      ]);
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

function parseDisplayMath(source: string): JSONContent | null {
  const attributes = parseLatexVisualDisplayMath(source);
  return attributes === null ? null : { type: "latexDisplayMath", attrs: attributes };
}

export function parseStructuredMathEnvironment(source: string): string | null {
  const trimmed = source.trim();
  const environment = /^\\begin\{([^}]+)\}([\s\S]*)\\end\{\1\}$/u.exec(trimmed);
  if (
    !environment ||
    !STRUCTURED_MATH_ENVIRONMENT.test(environment[1]!) ||
    matchingEnvironmentEnd(trimmed, 0) !== trimmed.length
  )
    return null;
  if (/\\(?:label|tag|newcommand|renewcommand|def|catcode)\b/u.test(trimmed)) return null;
  return trimmed;
}

function matchingEnvironmentEnd(source: string, from: number, depth = 0): number | null {
  if (depth > 64) return null;
  const opening = /^\\begin\{([^}]+)\}/u.exec(source.slice(from));
  if (!opening) return null;
  const name = opening[1]!;
  const closing = `\\end{${name}}`;
  if (LATEX_LITERAL_BLOCK_ENVIRONMENTS.has(name)) {
    for (let cursor = from + opening[0].length; cursor < source.length;) {
      const newline = source.indexOf("\n", cursor);
      if (newline < 0) return null;
      const lineStart = newline + 1;
      const next = source.indexOf("\n", lineStart);
      const line = source.slice(lineStart, next < 0 ? source.length : next);
      if (line.trim() === closing) return lineStart + line.indexOf(closing) + closing.length;
      cursor = lineStart;
    }
    return null;
  }
  for (let cursor = from + opening[0].length; cursor < source.length; cursor++) {
    const literal = inlineLatexLiteral(source, cursor);
    if (literal) {
      cursor = literal.end - 1;
      continue;
    }
    if (source[cursor] === "%") {
      const newline = source.indexOf("\n", cursor);
      if (newline < 0) return null;
      cursor = newline;
    } else if (source.startsWith(closing, cursor)) return cursor + closing.length;
    else if (source.startsWith("\\begin{", cursor)) {
      const end = matchingEnvironmentEnd(source, cursor, depth + 1);
      if (end === null) return null;
      cursor = end - 1;
    } else if (source[cursor] === "\\") cursor++;
  }
  return null;
}

function findDelimiter(source: string, delimiter: string, from: number): number {
  if (delimiter === "\\begin{document}") {
    const at = latexDocumentBoundary(source)?.from ?? -1;
    return at >= from ? at : -1;
  }
  for (let index = from; index < source.length; index++) {
    if (source[index] === "%") {
      const end = source.indexOf("\n", index);
      if (end < 0) return -1;
      index = end;
      continue;
    }
    if (source.startsWith(delimiter, index)) return index;
    if (source[index] === "\\") index++;
  }
  return -1;
}

/** Names the document defines itself, in the preamble, this body or an outer body. */
function documentOwnNames(body: string, setup?: LatexVisualSetup): ReadonlySet<string> {
  const preamble = latexDocumentOwnNames(setup?.math.packages.preamble ?? "");
  const outer = setup?.opaque?.commands;
  return new Set([...preamble, ...latexDocumentOwnNames(body), ...(outer?.keys() ?? [])]);
}

/**
 * Whether a project macro call that ends its line is drawn inline as prose: its definition is
 * literal and inert, so it prints text and starts no block, and TeX reads the line end after
 * it as a space. A heading-style macro is never such a call.
 */
function drawnInlineCall(
  body: string,
  at: number,
  length: number,
  setup: LatexVisualSetup | undefined,
): boolean {
  const name = LATEX_CONTROL_WORD.exec(body.slice(at))?.[1];
  if (!setup || !name || setup.contentHeadings.has(name) || !setup.contentCalls.has(name))
    return false;
  const nodes = parseInline(body.slice(at, at + length), setup);
  return nodes?.length === 1 && nodes[0]!.attrs?.name === "proseMacro";
}

// TeX skips an inactive branch by tokens, irrespective of brace depth. A stray
// opening group around an otherwise complete environment can swallow the rest
// of the document. Keep that branch as source. Only recover at a standalone
// terminator with one literal environment and no other executable material.
function isolatedConditionalEnd(source: string, own: ReadonlySet<string>): number | null {
  const start = /^\\(if[A-Za-z]+)(?![A-Za-z@])/u.exec(source);
  if (
    !start ||
    /^(?:iff|iftrue|ifcase|ifnum|ifdim|ifcat|ifx|ifdefined|ifcsname)$/u.test(start[1]!) ||
    own.has(start[1]!) ||
    own.has("fi")
  )
    return null;
  const end = /^\\fi[\t ]*(?=%|\r?$)/mu.exec(source);
  if (!end) return null;
  const branch = withoutVisualComments(source.slice(start[0].length, end.index));
  const match = /^\s*\{\s*\\begin\{([A-Za-z]+)\}([^{}]*)\\end\{\1\}\s*$/u.exec(branch);
  if (!match || match[1] === "document" || own.has(match[1]!)) return null;
  const text = match[2]!;
  if (/[#$&^_]/u.test(text) || /\\(?![A-Za-z]+| )/u.test(text)) return null;
  for (const name of calledNames(text))
    if (!name || (name !== " " && (!Object.hasOwn(TEXT_SYMBOLS, name) || own.has(name))))
      return null;
  return end.index + end[0].length;
}

function nextBlockEnd(
  body: string,
  from: number,
  setup: LatexVisualSetup,
  own: ReadonlySet<string>,
): number {
  if (body[from] === "%") {
    const end = body.indexOf("\n", from);
    return end < 0 ? body.length : end;
  }
  const declarations = latexContentDeclarations(body.slice(from));
  if (declarations.from > 0 && Object.keys(declarations.style).length > 0) {
    const end = findDelimiter(body, "\\end{document}", from);
    return end < 0 ? body.length : end;
  }
  if (body[from] === "\\" && setup) {
    const panel = latexClassPanel(body.slice(from), signaturePackages(setup));
    if (panel && !own.has(panel.name) && !(panel.column && own.has(panel.column)))
      return from + panel.end;
  }
  const contentBoundary = latexContentBoundary(
    body.slice(from),
    setup?.contentHeadings,
    setup?.contentCalls,
  );
  if (
    contentBoundary !== undefined &&
    contentBoundary !== null &&
    !drawnInlineCall(body, from, contentBoundary, setup)
  )
    return from + contentBoundary;
  const minipages = minipageRowRanges(body.slice(from));
  if (minipages) return from + minipages.at(-1)!.to;
  const beamerEnd = setup ? latexBeamerBlockEnd(body, from, setup.beamer) : null;
  if (beamerEnd !== null) return beamerEnd;
  if (body.startsWith("\\begin{comment}", from)) return commentEnvironmentEnd(body, from, setup);
  if (body.startsWith("\\begin{", from)) return matchingEnvironmentEnd(body, from) ?? body.length;
  if (body.startsWith("\\[", from)) {
    const close = findDelimiter(body, "\\]", from + 2);
    return close < 0 ? body.length : close + 2;
  }
  if (body.startsWith("$$", from)) {
    const close = findDelimiter(body, "$$", from + 2);
    return close < 0 ? body.length : close + 2;
  }
  const columnBreak = /^\\columnbreak\b(?:[\t ]*\[4\])?/u.exec(body.slice(from));
  if (columnBreak && !/^\s*\[/u.test(body.slice(from + columnBreak[0].length)))
    return from + columnBreak[0].length;
  // A command's option and star are the command's own (`\maketitle[3]`, memoir's
  // `\tableofcontents*`), also past a line end or comment.
  const attaching = latexAttachingCommandEnd(body, from);
  if (attaching !== null) {
    const name = LATEX_CONTROL_WORD.exec(body.slice(from, attaching))?.[1];
    if (name && builtInAt(body, from, name)) return attaching;
  }
  // An empty group right after the name only ends it: it is the command's too.
  const standalone =
    /^\\(?:newpage|clearpage|par|smallskip|medskip|bigskip|vfill|hfill)(?![A-Za-z@])(?:\{\})?/u.exec(
      body.slice(from),
    );
  if (standalone && builtInAt(body, from, standalone[0].slice(1).replace(/\{\}$/u, "")))
    return from + standalone[0].length;
  const documentCommand = latexClassCommand(
    latexDocumentCommand(body, from) ?? (setup?.letter ? latexLetterCommand(body, from) : null),
    own,
  );
  if (documentCommand) return documentCommand.end;
  const bibliography =
    /^\\(?:bibliography\s*\{[^{}]+\}|printbibliography(?![A-Za-z@])(?![\t ]*\[))/u.exec(
      body.slice(from),
    );
  if (bibliography) return from + bibliography[0].length;
  const codeFile = latexLiteralFileInput(body, from);
  if (codeFile) return codeFile.end;
  const contentsEntry = contentsEntryRange(body, from);
  if (contentsEntry) return contentsEntry.end;
  const heading = latexHeadingSource(body, from);
  if (heading) return heading.end;
  if (
    /^\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\{/u.test(
      body.slice(from),
    )
  ) {
    const opening = body.indexOf("{", from);
    const close = closingBrace(body, opening);
    if (close === null) return body.length;
    const label = /^\s*\\label\{[^{}\\%\s]+\}/u.exec(body.slice(close + 1));
    return close + 1 + (label?.[0].length ?? 0);
  }
  let depth = 0;
  // Where the last inline formula ended: a `$` right there opens the next one (`$a$$=b$`).
  let formulaEnd = -1;
  for (let index = from; index < body.length; index++) {
    const literal = inlineLatexLiteral(body, index);
    if (literal) {
      index = literal.end - 1;
      continue;
    }
    if (body[index] === "%") {
      const end = body.indexOf("\n", index);
      if (end < 0) return body.length;
      index = end - 1;
      continue;
    }
    // Inline formulas are one paragraph atom. Their environments, row breaks
    // and spacing commands must not become document-level block boundaries.
    if (
      body.startsWith("\\(", index) ||
      (body[index] === "$" &&
        (body[index - 1] !== "$" || index === formulaEnd) &&
        body[index + 1] !== "$")
    ) {
      const math = inlinePiece(body, index, []);
      if (math?.node?.type === "latexInlineMath") {
        formulaEnd = math.end;
        index = math.end - 1;
        continue;
      }
    }
    if (depth === 0 && index > from) {
      if (setup && body[index] === "\\" && /\n[\t ]*$/u.test(body.slice(from, index))) {
        const panel = latexClassPanel(body.slice(index), signaturePackages(setup));
        if (panel && !own.has(panel.name) && !(panel.column && own.has(panel.column))) return index;
      }
      const call = latexContentBoundary(
        body.slice(index),
        setup?.contentHeadings,
        setup?.contentCalls,
      );
      if (call != null && !drawnInlineCall(body, index, call, setup)) return index;
      // Code included from a file on its own line is a block of its own.
      if (
        body[index] === "\\" &&
        /\n[\t ]*$/u.test(body.slice(from, index)) &&
        latexLiteralFileInput(body, index)
      )
        return index;
      if (
        (body[index] === "\\" &&
          Object.keys(latexContentDeclarations(body.slice(index)).style).length > 0) ||
        latexClassCommand(latexDocumentCommand(body, index), own) ||
        (setup?.letter && latexClassCommand(latexLetterCommand(body, index), own)) ||
        /^\\(?:listoffigures|listoftables|bibliography|printbibliography)\b/u.test(
          body.slice(index),
        )
      )
        return index;
      if (body.startsWith("\\end{document}", index)) return index;
      // The next frame or note on its own line is a block of its own.
      if (
        setup &&
        body[index] === "\\" &&
        latexBeamerBlockEnd(body, index, setup.beamer) !== null &&
        /\n[\t ]*$/u.test(body.slice(from, index))
      )
        return index;
      // `$$` display maths inside a paragraph is its own block, like `\[`, once it closes in
      // the same paragraph. The scan below already steps over escaped characters.
      if (body.startsWith("$$", index)) {
        const close = findDelimiter(body, "$$", index + 2);
        if (close >= 0 && !/\r?\n[\t ]*\r?\n/u.test(body.slice(index, close))) return index;
      }
      if (/^\r?\n[\t ]*\r?\n/u.test(body.slice(index))) return index;
      if (body[index] === "\\" && latexHeadingSource(body, index)) return index;
      const structure =
        /^\\(?:begin\{|\[|maketitle\b|tableofcontents\b|newpage\b|clearpage\b|par\b|smallskip\b|medskip\b|bigskip\b|vfill\b|addcontentsline\b|(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\{)/u.exec(
          body.slice(index),
        );
      const word = structure && /^\\([A-Za-z]+)/u.exec(structure[0])?.[1];
      if (structure && (!word || word === "begin" || builtInAt(body, index, word))) return index;
    }
    if (body[index] === "\\") index++;
    else if (body[index] === "{") depth++;
    else if (body[index] === "}") depth--;
  }
  return body.length;
}

/** Whether `name` keeps its built-in meaning at `at` in `body`: a reader may assume it there. */
function builtInAt(body: string, at: number, name: string): boolean {
  const names = latexDocumentNamesInForce();
  return !names || names.meaning(name, names.body === body ? at : null, body).kind === "builtin";
}

function contentsEntryRange(source: string, from: number) {
  const command = /^\\addcontentsline(?![A-Za-z])/u.exec(source.slice(from));
  if (!command) return null;
  const arguments_: string[] = [];
  let end = from + command[0].length;
  for (let index = 0; index < 3; index++) {
    while (/\s/u.test(source[end] ?? "")) end++;
    if (source[end] !== "{") return null;
    const close = closingBrace(source, end);
    if (close === null) return null;
    arguments_.push(source.slice(end + 1, close));
    end = close + 1;
  }
  return { end, file: arguments_[0]!, kind: arguments_[1]!, title: arguments_[2]! };
}

function contentsEntry(source: string, from: number) {
  const range = contentsEntryRange(source, from);
  if (!range || range.file !== "toc") return null;
  const heading = LATEX_HEADING_STYLES.find((style) => style.command === range.kind);
  if (!heading && range.kind !== "part") return null;
  const content = parseInline(range.title);
  if (!content) return null;
  return {
    ...range,
    level: heading?.level === 6 || range.kind === "part" ? 0 : heading!.level,
    display: content
      .map((node) => node.text ?? String(node.attrs?.tex ?? node.attrs?.argument ?? ""))
      .join(""),
  };
}

/** Unsupported metadata stays visibly exact; it is never stripped into prose. */
function exactMetadataSource(source: string): string {
  return source;
}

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

// Read metadata from earlier candidates without writing new private comments.
const HIDDEN_AUTHOR_COMMENT = /^% scient-hidden-author: (.*)(?:\r?\n|$)/mu;

function hiddenAuthor(source: string): string {
  const begin = findDelimiter(source, "\\begin{document}", 0);
  const match = HIDDEN_AUTHOR_COMMENT.exec(begin < 0 ? source : source.slice(0, begin));
  if (!match) return "";
  try {
    const value: unknown = JSON.parse(match[1]!);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

function textWithBreaks(nodes: readonly JSONContent[]) {
  return nodes.map((node) => (node.type === "hardBreak" ? "\n" : (node.text ?? ""))).join("");
}

function plainInlineText(source: string, allowMarks = false) {
  const nodes = parseInline(source);
  if (
    !nodes ||
    nodes.some(
      (node) =>
        (node.type !== "text" && node.type !== "hardBreak") || (!allowMarks && node.marks?.length),
    )
  )
    return null;
  return textWithBreaks(nodes);
}

/** Decode editable metadata without treating escaped percent signs as comments. */
export function metadataText(value: string): string | null {
  // Plain text cannot carry a comment back to its source.
  if (hasLatexComment(value)) return null;
  return plainInlineText(value);
}

/** The names a document defines itself, read the same way by a fragment's view and writer. */
function frontMatterOwnNames(source: string, setup = ""): ReadonlySet<string> {
  const begin = findDelimiter(source, "\\begin{document}", 0);
  // A name the text may define anywhere is the document's own in a field too (Rule T).
  const names = latexDocumentNames(
    setup || (begin < 0 ? source : source.slice(0, begin)),
    documentBody(source),
  ).names.keys();
  return new Set([...latexDocumentOwnNames(setup), ...latexDocumentOwnNames(source), ...names]);
}

/**
 * The title block's declarations before `\maketitle`, in source order: the document's own
 * (`index` among them), or ones its document's preamble makes for a part of it (-1). A keyword
 * list or concept in the body joins them only when it stands among them.
 */
function frontMatterDeclarations(
  source: string,
  setupPreamble: string,
  fields: LatexFrontMatterFields,
) {
  const names = frontMatterOwnNames(source, setupPreamble);
  const begin = findDelimiter(source, "\\begin{document}", 0);
  const inherited =
    begin < 0 && setupPreamble
      ? latexTitleDeclarationList(setupPreamble, names).all.map((command) => ({
          command,
          index: -1,
        }))
      : [];
  const own = latexTitleDeclarationList(source, names).all.map((command, index) => ({
    command,
    index,
  }));
  const last = own.findLast(({ command }) => fields.titleBlock.has(command.name));
  return [...inherited, ...own].filter(
    ({ command, index }) =>
      fields.titleBlock.has(command.name) ||
      (fields.ownPlace.has(command.name) &&
        (index < 0 || (begin >= 0 && command.from < begin) || index < (last?.index ?? -1))),
  );
}

/** One declared front-matter field, drawn under the title in source order. */
export interface LatexFrontMatterEntry {
  readonly name: string;
  /** Its text fields and, between them, its locked pieces. */
  readonly pieces: readonly LatexFieldPiece[];
  /** The declaration's place among the document's own, or -1 for one another file makes. */
  readonly index: number;
  /** authblk's label, printed as written beside the text and never part of it. */
  readonly mark?: string;
  /** The mark follows the text (an author's), instead of leading it (an affiliation's). */
  readonly markAfter?: boolean;
}

function fieldReading(
  own: ReadonlySet<string>,
  fields: LatexFrontMatterFields,
  field: string,
): LatexFieldReading {
  return {
    own,
    plain: metadataText,
    escape: escapeText,
    documentClass: fields.documentClass,
    field,
  };
}

/**
 * The title block's attributes: every declaration as an entry, in source order, and, for a
 * title, author or date the document does not declare, the text of the field that adds it
 * (null when it is declared, or declared in a way Visual cannot read).
 */
function titleMetadata(source: string, setupPreamble = "") {
  const begin = findDelimiter(source, "\\begin{document}", 0);
  const preamble = begin < 0 ? source : source.slice(0, begin);
  const { unread } = latexTitleDeclarationList(
    setupPreamble ? `${setupPreamble}\n${source}` : source,
  );
  const fields = latexFrontMatterFields(setupPreamble || preamble);
  const own = frontMatterOwnNames(source, setupPreamble);
  const declared = frontMatterDeclarations(source, setupPreamble, fields);
  const frontMatter = declared.map(({ command, index }): LatexFrontMatterEntry => {
    // A switch (`\noaffiliation`) has no text, and a locked declaration none Visual may edit:
    // each is shown as written.
    const read =
      "switch" in command
        ? [{ text: `\\${command.name}`, editable: false }]
        : "locked" in command
          ? [{ text: command.raw, editable: false }]
          : latexFieldPieces(command.value, fieldReading(own, fields, command.name));
    const label =
      fields.literalLabels && ["author", "affil"].includes(command.name) ? command.option : null;
    return {
      name: command.name,
      // Another file's declaration is drawn but locked: only its own file can be patched.
      pieces: index < 0 ? read.map((piece) => ({ ...piece, editable: false })) : read,
      index,
      ...(label ? { mark: label, markAfter: command.name === "author" } : {}),
    };
  });
  const missing = (name: string, text = "") =>
    unread.has(name) || frontMatter.some((entry) => entry.name === name) ? null : text;
  return {
    title: missing("title"),
    author: missing("author", hiddenAuthor(preamble)),
    date: missing("date"),
    frontMatter,
  };
}

/**
 * Where a title block's text field stands in the document: the `piece` of the declaration at
 * `index` among those the block was read from, its Elsevier `frontmatter` or the document.
 */
export function latexFrontMatterPieceRange(
  documentSource: string,
  index: number,
  piece: number,
): { from: number; to: number } | null {
  const begin = findDelimiter(documentSource, "\\begin{document}", 0);
  const preamble = begin < 0 ? documentSource : documentSource.slice(0, begin);
  const fields = latexFrontMatterFields(preamble);
  const masked = maskLatexSource(documentSource, { literals: true });
  const opening = ["elsarticle", "cas-sc", "cas-dc"].includes(fields.documentClass)
    ? masked.indexOf("\\begin{frontmatter}")
    : -1;
  const closing = opening < 0 ? -1 : masked.indexOf("\\end{frontmatter}", opening);
  const base = closing < 0 ? 0 : opening + "\\begin{frontmatter}".length;
  const source = documentSource.slice(base, closing < 0 ? undefined : closing);
  const own = frontMatterOwnNames(source, base ? preamble : "");
  const declaration = latexTitleDeclarationList(source, own).all[index];
  if (!declaration || "switch" in declaration || "locked" in declaration) return null;
  const range = latexFieldPieceSource(
    declaration.value,
    fieldReading(own, fields, declaration.name),
    piece,
  );
  return range
    ? { from: base + declaration.from + range.from, to: base + declaration.from + range.to }
    : null;
}

/**
 * The title block is drawn at the first declaration of the front matter that ends at
 * `\maketitle` (`latexFrontMatterRegion`), or at the start of Elsevier's `frontmatter`
 * environment (`frontmatter`); `\maketitle` then prints nothing more, and a keyword list it
 * draws is not drawn again. Every other block keeps its own source and place.
 */
function anchorTitleBlock(
  blocks: LatexVisualSourceBlock[],
  source: string,
  setupPreamble: string,
  frontmatter: boolean,
) {
  const hidden = (block: LatexVisualSourceBlock, environment: string) => ({
    ...block,
    node: {
      type: "latexRichPreview",
      attrs: {
        kind: "documentCommand",
        environment,
        raw: block.source,
        body: "",
        editable: true,
        sourceId: block.id,
      },
    },
  });
  const fields = latexFrontMatterFields(setupPreamble || source);
  // Elsevier's frontmatter environment prints the title block of the declarations in force.
  const elsevier = frontmatter && ["elsarticle", "cas-sc", "cas-dc"].includes(fields.documentClass);
  const isDeclaration = (block: { node: JSONContent }) =>
    block.node.type === "latexRichPreview" &&
    block.node.attrs?.kind === "documentCommand" &&
    isLatexTitleBlockCommand(String(block.node.attrs.environment));
  const region = latexFrontMatterRegion(blocks, isDeclaration);
  // A keyword list or concept among the title block's declarations is drawn in it.
  const entries = frontMatterDeclarations(source, setupPreamble, fields).flatMap(
    ({ command, index }) => (index < 0 ? [] : [command.from]),
  );
  if (!elsevier)
    for (const [index, block] of blocks.slice(0, Math.max(region.maketitle, 0)).entries())
      if (
        Array.isArray(block.node.attrs?.pieces) &&
        entries.some((from) => from >= block.from && from < block.to)
      )
        blocks[index] = hidden(block, "titleBlockEntry");
  const start = elsevier ? 0 : region.start;
  if (start < 0 || (!elsevier && start === region.maketitle)) return;
  const attrs = elsevier
    ? { kind: "title", ...titleMetadata(source, setupPreamble), editable: true }
    : blocks[region.maketitle]!.node.attrs!;
  const anchor = blocks[start];
  // A declaration that prints nothing where it stands hosts the title block; otherwise the
  // block is drawn before the region, from no source of its own.
  if (anchor && isDeclaration(anchor))
    blocks[start] = {
      ...anchor,
      node: {
        type: "latexRichPreview",
        attrs: { ...attrs, raw: anchor.source, sourceId: anchor.id },
      },
    };
  else {
    const from = anchor?.from ?? 0;
    const id = `latex-title-${from}`;
    blocks.splice(start, 0, {
      id,
      from,
      to: from,
      source: "",
      editable: true,
      node: { type: "latexRichPreview", attrs: { ...attrs, raw: "", sourceId: id } },
    });
  }
  if (elsevier) return;
  const maketitle = region.maketitle + (anchor && isDeclaration(anchor) ? 0 : 1);
  blocks[maketitle] = hidden(blocks[maketitle]!, "maketitle");
}

/** A keyword environment's text, without the space around it: the range an edit may change. */
function latexKeywordEnvironment(source: string) {
  const opening = /^\\begin\{(keyword|keywords|IEEEkeywords)\}/u.exec(source);
  const closing = opening && `\\end{${opening[1]}}`;
  if (!opening || !closing || !source.endsWith(closing)) return null;
  const inner = source.slice(opening[0].length, source.length - closing.length);
  if (inner.includes(closing) || inner.includes(`\\begin{${opening[1]}}`)) return null;
  // An empty list has an empty field after its opening line; a comment keeps its line end.
  let lead = /^\s*/u.exec(inner)![0].length;
  // After clearing the first keyword, the space before the separator still follows it.
  if (inner[lead - 1] === " " && /^\\sep(?![A-Za-z@])/u.test(inner.slice(lead))) lead--;
  let end = inner.trimEnd().length;
  if (end === 0) end = /^[\t ]*(?:\r?\n)?/u.exec(inner)![0].length;
  else if (hasLatexComment(inner.slice(inner.lastIndexOf("\n", end - 1) + 1, end)))
    end += /^[\t ]*\r?\n/u.exec(inner.slice(end))?.[0].length ?? 0;
  // The spaces that end a last bare command (`\sep `) are the command's.
  else if (/(?<!\\)(?:\\\\)*\\[A-Za-z@]+$/u.test(inner.slice(0, end)))
    end += /^[\t ]*/u.exec(inner.slice(end))![0].length;
  const from = opening[0].length + Math.min(lead, end);
  const to = opening[0].length + end;
  return { from, to, value: source.slice(from, to), environment: opening[1]! };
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

function parseDocumentFrontMatter(
  source: string,
  documentSource: string,
  setupPreamble = "",
): JSONContent | null {
  const preview = (attrs: Record<string, unknown>) => ({
    type: "latexRichPreview",
    attrs: { ...attrs, editable: true },
  });
  const documentCommand = (environment: string, body = "", pieces?: readonly LatexFieldPiece[]) =>
    preview({
      kind: "documentCommand",
      raw: source,
      environment,
      body,
      ...(pieces ? { pieces } : {}),
    });
  const declaration = latexContentDeclarations(source);
  if (declaration.from === source.trimEnd().length && Object.keys(declaration.style).length > 0)
    return preview({ kind: "documentCommand", environment: "declaration", raw: source, body: "" });
  // Ordinary body text needs no preamble lookup. Only a declaration,
  // keyword environment or title command can depend on the class here.
  const candidate = latexDocumentCommand(source.trim());
  const keywordList = latexKeywordEnvironment(source.trim());
  if (candidate || keywordList || isLatexMaketitle(source)) {
    const own =
      candidate || keywordList
        ? frontMatterOwnNames(documentSource, setupPreamble)
        : new Set<string>();
    const command = latexClassCommand(candidate, own);
    // A front-matter declaration is drawn only where the class declares that field.
    const begin = setupPreamble ? -1 : findDelimiter(documentSource, "\\begin{document}", 0);
    const fields = latexFrontMatterFields(
      setupPreamble || (begin < 0 ? documentSource : documentSource.slice(0, begin)),
    );
    const field = (name: string) =>
      !isLatexFrontMatterDeclaration(name) ||
      fields.titleBlock.has(name) ||
      fields.ownPlace.has(name);
    // A keyword list or CCS concept is drawn as its pieces, each text field patched in place.
    const list = (environment: string, value: string) => {
      const pieces = latexFieldPieces(value, fieldReading(own, fields, environment));
      return documentCommand(environment, latexFieldPiecesText(pieces), pieces);
    };
    if (command && command.end === source.trim().length && field(command.name)) {
      if (command.name === "keywords" || command.name === "ccsdesc")
        return list(command.name, command.value);
      return documentCommand(
        command.name,
        ["pagenumbering", "thispagestyle"].includes(command.name) ? command.value : "",
      );
    }
    // Keyword environments (Elsevier's, IEEE's) print a keyword line, like `\keywords`.
    if (keywordList && fields.keywordEnvironments.has(keywordList.environment))
      return list("keywords", keywordList.value);
    if (isLatexMaketitle(source, fields.documentClass))
      return preview({
        kind: "title",
        raw: source,
        ...titleMetadata(documentSource, setupPreamble),
      });
  }
  // acmart's CCS XML prints nothing; it stays a small locked piece.
  if (/^\\begin\{CCSXML\}[\s\S]*\\end\{CCSXML\}$/u.test(source.trim()))
    return documentCommand("CCSXML");
  const toc = /^\\(tableofcontents|listoffigures|listoftables)\*?$/u.exec(source.trim());
  if (toc) return preview({ kind: "toc", environment: toc[1], raw: source });
  if (/^\\(?:newpage|clearpage|cleardoublepage)(?:\{\})?$/u.test(source.trim()))
    return preview({ kind: "pagebreak", raw: source });
  const opening = /^\\begin\{abstract\}/u.exec(source);
  const ending = source.lastIndexOf("\\end{abstract}");
  if (!opening || ending < opening[0].length) return null;
  const body = editableTableCell(source.slice(opening[0].length, ending), opening[0].length);
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "abstract",
      raw: source,
      body: body?.display ?? exactMetadataSource(source.slice(opening[0].length, ending)),
      editable: body !== null,
      sourceMeta: body ? { bodyRange: fieldRange(body) } : null,
    },
  };
}

const SIMPLE_LAYOUT_ENVIRONMENTS = new Set([
  "quotation",
  "verse",
  "alltt",
  ...LATEX_LITERAL_BLOCK_ENVIRONMENTS,
  "flushleft",
  "flushright",
]);

/** A caption the text mapper cannot edit stays visible as its source, locked. */
function listingCaption(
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

export function latexRomanNumber(value: number): string {
  let remaining = value;
  let result = "";
  for (const [amount, numeral] of [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ] as const) {
    while (remaining >= amount) {
      result += numeral;
      remaining -= amount;
    }
  }
  return result;
}

interface BibliographyEntry {
  key: string;
  displayLabel: string | null;
  body: string;
  source: string;
  bodyFrom: number;
  bodyTo: number;
  editable: boolean;
}

function parseBibliographyPreview(source: string): JSONContent | null {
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
  const opening = /^\\begin\{thebibliography\}\{([^{}]*)\}/u.exec(source);
  const closing = "\\end{thebibliography}";
  if (!opening || !source.endsWith(closing)) return null;
  const body = source.slice(opening[0].length, -closing.length);
  // Comments are kept as written: they never hide an entry or start one.
  const masked = maskLatexSource(body);
  const matches = [...masked.matchAll(/\\bibitem\s*(?:\[([^[\]]*)\]\s*)?\{([^{}\\\s]+)\}/gu)];
  if (matches.length > 100) return null;
  const firstEntry = matches[0]?.index ?? body.length;
  const entries: BibliographyEntry[] = matches.map((match, index) => {
    const start = match.index + match[0].length;
    const end = matches[index + 1]?.index ?? body.length;
    const text = masked.slice(start, end);
    // An entry's text: leading spacing and trailing spacing or comment lines stay as they are.
    const from = start + text.length - text.trimStart().length;
    const to = Math.max(from, start + text.trimEnd().length);
    const raw = body.slice(from, to);
    const displayLabel = match[1] === undefined ? null : metadataText(match[1]);
    return {
      key: match[2]!,
      displayLabel,
      body: raw,
      source: body.slice(match.index, end),
      bodyFrom: from - match.index,
      bodyTo: to - match.index,
      // A comment inside an entry's text, or content its field cannot hold, keeps it locked.
      editable:
        latexInlineFieldContent(raw) !== null && (match[1] === undefined || displayLabel !== null),
    };
  });
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "bibliography",
      raw: source,
      items: entries.map((entry) => ({ label: entry.key, body: entry.body })),
      widestLabel: opening[1],
      editable:
        /^(?:\s|\\(?:raggedright|small|footnotesize)(?![A-Za-z@])|\\markright\{[^{}\\%]*\})*$/u.test(
          masked.slice(0, firstEntry),
        ),
      sourceMeta: {
        bibliographySource: true,
        header: source.slice(0, opening[0].length) + body.slice(0, firstEntry),
        entries,
      },
    },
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

/**
 * The first use of `\\command{` that TeX reads: one in a comment or in
 * literal text (\\verb, verbatim) is not the command, so a commented-out
 * \\caption never stands in for the live one.
 */
function liveCommandMatch(source: string, command: string): RegExpExecArray | null {
  const pattern = new RegExp(`\\\\${command}\\s*\\{`, "u");
  if (!pattern.test(source)) return null;
  return pattern.exec(maskLatexSource(source, { literals: true }));
}

function commandArgument(source: string, command: string): string | null {
  const match = liveCommandMatch(source, command);
  if (!match) return null;
  const opening = match.index + match[0].lastIndexOf("{");
  const close = closingBrace(source, opening);
  return close === null ? null : source.slice(opening + 1, close);
}

interface TabularBody {
  readonly source: string;
  readonly from: number;
  readonly to: number;
  readonly environment: string;
  readonly openingFrom: number;
  readonly openingTo: number;
  readonly endingFrom: number;
  readonly endingTo: number;
  readonly columnSpec: string;
  readonly width: string | null;
  readonly long: boolean;
}

function requiredArgument(
  source: string,
  cursor: number,
): { source: string; from: number; to: number; next: number } | null {
  while (/\s/u.test(source[cursor] ?? "")) cursor++;
  if (source[cursor] !== "{") return null;
  const close = closingBrace(source, cursor);
  return close === null
    ? null
    : { source: source.slice(cursor + 1, close), from: cursor + 1, to: close, next: close + 1 };
}

function tabularBody(
  source: string,
  types?: LatexVisualSetup["tableColumnTypes"],
): TabularBody | null {
  const shape = latexTableSourceShape(source, types);
  if (!shape) return null;
  return {
    source: source.slice(shape.from, shape.to),
    from: shape.from,
    to: shape.to,
    environment: shape.environment,
    openingFrom: shape.openingFrom,
    openingTo: shape.from,
    endingFrom: shape.to,
    endingTo: shape.endingTo,
    columnSpec: shape.spec.value,
    width: shape.width,
    long: shape.long,
  };
}

type TableAlignment = "left" | "center" | "right";

/** Live caption edits take precedence over the preserved source snapshot. */
export function latexVisualFloatHasCaption(node: JSONContent) {
  return (
    node.attrs?.captionRemoved !== true &&
    (String(node.attrs?.caption ?? "") !== "" ||
      /\\caption\b/u.test(latexWithoutComments(String(node.attrs?.raw ?? ""))))
  );
}

/** Read presentation from the preserved table source; never serialize it as edits. */
export function latexVisualTablePresentation(source: string, rootSource = "") {
  const types = latexTableColumnTypes(rootSource.slice(0, latexPreambleEnd(rootSource)));
  const body = tabularBody(source, types);
  const prefix = body ? source.slice(0, body.openingFrom) : "";
  const declarations = latexWithoutComments(
    rootSource.slice(0, latexPreambleEnd(rootSource)) + "\n" + prefix,
  );
  const arrayStretch = Number(
    [
      ...declarations.matchAll(
        /\\(?:renewcommand\s*\*?\s*\{?\s*\\arraystretch\s*\}?|def\s*\\arraystretch)\s*\{\s*([\d.]+)\s*\}/gu,
      ),
    ].at(-1)?.[1] ?? "1",
  );
  const dimension = (name: string, fallback: string) => {
    const pattern = new RegExp(
      String.raw`\\setlength\s*\{?\s*\\` + name + String.raw`\s*\}?\s*\{\s*([^{}]+)\s*\}`,
      "gu",
    );
    const value = [...declarations.matchAll(pattern)].at(-1)?.[1] ?? fallback;
    const inches = latexLengthInches(value);
    if (inches !== null && inches >= 0 && inches <= 1) return inches + "in";
    return /^(?:\d+(?:\.\d*)?|\.\d+)\s*(?:em|ex)$/u.test(value.trim()) ? value.trim() : fallback;
  };
  const declaredSize = [
    ...prefix.matchAll(/\\(?:begin\{)?(tiny|scriptsize|footnotesize|small|normalsize)\b/gu),
  ].at(-1)?.[1];
  const size = declaredSize ?? "normalsize";
  const spec = body?.columnSpec ?? "";
  const columns = latexTableColumns(spec, types) ?? [];
  const columnWidths = columns.map((column) =>
    "pmbwW".includes(column.kind) ? latexLengthInches(column.width) : null,
  );
  const columnKinds = columns.map((column) =>
    "pmbwW".includes(column.kind) ? "fixed" : column.kind === "X" ? "flexible" : "natural",
  );
  const caption = commandFullRange(source, "caption")?.argument ?? null;
  const relativeWidth =
    /^((?:\d+(?:\.\d*)?|\.\d+)?)\s*\\(?:textwidth|linewidth|columnwidth)$/u.exec(
      body?.width?.trim() ?? "",
    );
  const absoluteWidth = body?.width ? latexLengthInches(body.width) : null;
  return {
    size,
    explicitSize: declaredSize !== undefined,
    arrayStretch:
      Number.isFinite(arrayStretch) && arrayStretch > 0 && arrayStretch <= 10 ? arrayStretch : 1,
    tabColSep: dimension("tabcolsep", "6pt"),
    extraRowHeight: dimension("extrarowheight", "0pt"),
    columnWidths,
    columnKinds,
    columnJustified: columns.map((column) => column.justified),
    captionAfter: caption !== null && body !== null && caption.from > body.to,
    hasCaption: caption !== null,
    hasFloat: /\\begin\{(?:table|sidewaystable|wraptable)\*?\}/u.test(source),
    notes: body
      ? (latexTableWrapper(
          latexWithoutComments(source.slice(0, body.openingFrom) + source.slice(body.endingTo)),
        )?.notes ?? [])
      : [],
    width: relativeWidth
      ? `${Number(relativeWidth[1] || "1") * 100}%`
      : absoluteWidth !== null
        ? `${absoluteWidth}in`
        : undefined,
    trimLeft: /^\s*@\{\}/u.test(spec),
    trimRight: /@\{\}\s*$/u.test(spec),
  };
}

/** A header rule establishes structure, not bold text. Keep cell formatting source-derived. */
export function latexVisualTableFormatting(node: JSONContent) {
  const rows = tableRows(node.attrs?.rows);
  if (!rows) return [];
  return preservedTableCells(node, rows).map((row) =>
    row.map((raw) => {
      const format = {
        bold: false,
        italic: false,
        monospace: false,
        smallCaps: false,
        underline: false,
      };
      for (let depth = 0; depth < 8; depth++) {
        const command =
          /^\s*\\(textbf|textit|emph|texttt|textsc|underline|mbox|multicolumn|multirow)\b/u.exec(
            raw,
          );
        if (!command) break;
        let value = requiredArgument(raw, command[0].length);
        if (command[1] === "multicolumn") {
          value = value && requiredArgument(raw, value.next);
          value = value && requiredArgument(raw, value.next);
        } else if (command[1] === "multirow") {
          const span = latexTableMultirow(raw, command[0].length - "\\multirow".length);
          value = span && {
            source: raw.slice(span.from, span.to),
            from: span.from,
            to: span.to,
            next: span.end,
          };
        }
        if (!value || raw.slice(value.next).trim()) break;
        if (command[1] === "textbf") format.bold = true;
        if (command[1] === "textit" || command[1] === "emph") format.italic = true;
        if (command[1] === "texttt") format.monospace = true;
        if (command[1] === "textsc") format.smallCaps = true;
        if (command[1] === "underline") format.underline = true;
        raw = value.source;
      }
      return format;
    }),
  );
}

interface TableSourceSlice {
  readonly source: string;
  readonly from: number;
  readonly to: number;
  /** The end of the row terminator (with its option), or `to` for the last slice. */
  readonly next: number;
}

interface EditableTableCell {
  readonly display: string;
  readonly from: number;
  readonly to: number;
}

/** Source offsets and the value shown before editing a cell, caption or other field. */
type FieldRange = { from: number; to: number; original: string };

function fieldRange({ from, to, display }: EditableTableCell): FieldRange {
  return { from, to, original: display };
}

function splitTable(source: string, delimiter: "row" | "cell"): TableSourceSlice[] {
  return latexTableSplit(source, delimiter === "row" ? "row" : "&").map((slice) => ({
    ...slice,
    source: source.slice(slice.from, slice.to),
  }));
}

const TABLE_CELL_WRAPPER = /^(?:\\(?:textbf|textit|emph|texttt|textsc|underline|mbox))\s*\{/u;
const TABLE_RULE_PREFIX = /^(?:\\(?:toprule|midrule|bottomrule|hline)\b\s*)+/u;
const TABLE_RULE_SUFFIX = /(?:\s*\\(?:toprule|midrule|bottomrule|hline)\b)+\s*$/u;

function trimSourceRange(source: string, from: number, to: number): [number, number] {
  while (from < to && /\s/u.test(source[from]!)) from++;
  while (to > from && /\s/u.test(source[to - 1]!)) {
    // A space after an odd run of backslashes is a control space: part of its command.
    let slashes = 0;
    while (to - 2 - slashes >= from && source[to - 2 - slashes] === "\\") slashes++;
    if (slashes % 2) break;
    to--;
  }
  return [from, to];
}

/**
 * Comments at a field's edges stay outside its editable range, so editing the
 * field leaves them in place. A comment inside the range is rejected by the
 * field's content check: a one-line field cannot hold it.
 */
function trimFieldComments(source: string, from: number, to: number): [number, number] {
  [from, to] = trimSourceRange(source, from, to);
  if (!source.includes("%")) return [from, to];
  const comments = latexCommentRanges(source);
  for (let changed = true; changed;) {
    changed = false;
    for (const comment of comments) {
      if (comment.from === from && from < source.length) {
        from = comment.to;
        to = Math.max(from, to);
      } else if (comment.from > from && comment.from < to && comment.to >= to) {
        to = comment.from;
      } else continue;
      [from, to] = trimSourceRange(source, from, to);
      changed = true;
    }
  }
  return [from, to];
}

function hasLatexComment(source: string): boolean {
  return source.includes("%") && latexCommentRanges(source).length > 0;
}

/** The one comment at the end of `source`, from its `%`; null for any other comment. */
function latexTrailingComment(source: string): string | null {
  const ranges = source.includes("%") ? latexCommentRanges(source) : [];
  const last = ranges.at(-1);
  return ranges.length === 1 && last && !source.slice(last.to).trim()
    ? source.slice(last.from)
    : null;
}

export function latexTableInlineContent(source: string): JSONContent[] | null {
  // The nested field drops comments when it writes its content back.
  if (hasLatexComment(source)) return null;
  const content = parseInline(source);
  return content?.every((node) =>
    ["text", "latexInlineMath", "latexInlineCommand"].includes(node.type ?? ""),
  )
    ? content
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
function numericCellRefuses(
  columnKinds: readonly string[] | undefined,
  column: number,
  source: string,
  range: { readonly from: number; readonly to: number },
  value: string,
): boolean {
  if (columnKinds?.[column] !== "S") return false;
  if (source[range.from - 1] === "{" && source[range.to] === "}") return false;
  if (/^\s*\{[\s\S]*\}\s*$/u.test(value)) return false;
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

function editableTableCell(
  source: string,
  offset: number,
  allowMath = false,
  previous?: { source: string; display: string } | null,
): EditableTableCell | null {
  let [from, to] = trimFieldComments(source, 0, source.length);
  // Retain whitespace after a rule when the first cell is empty. Trimming the
  // right edge before consuming it puts the insertion point inside the TeX
  // control word: typing "a" would turn \hline into \hlinea.
  const prefix = TABLE_RULE_PREFIX.exec(source.slice(from));
  if (prefix) {
    const start = from + prefix[0].length;
    [from, to] = trimFieldComments(source, start, Math.max(start, to));
  }
  const suffix = TABLE_RULE_SUFFIX.exec(source.slice(from, to));
  if (suffix) [from, to] = trimSourceRange(source, from, from + suffix.index);

  for (let depth = 0; depth < 8; depth++) {
    if (allowMath) break;
    const wrapper = TABLE_CELL_WRAPPER.exec(source.slice(from, to));
    if (!wrapper) break;
    const opening = from + wrapper[0].lastIndexOf("{");
    const close = closingBrace(source, opening);
    if (close === null || close !== to - 1) return null;
    [from, to] = trimSourceRange(source, opening + 1, close);
  }

  const core = source.slice(from, to);
  // Literal code keeps its exact bytes: it is shown, never edited as text.
  if (latexTableHasLiteral(core)) return null;
  const display = allowMath
    ? previous?.source === core
      ? previous.display
      : latexTableInlineContent(core)
        ? foldedInlineSource(core)
        : null
    : metadataText(core);
  if (display === null || (!allowMath && display.includes("\n"))) return null;
  return {
    // Collapse source whitespace only. The range is already trimmed, so a
    // space left at an edge is decoded content (\quad, \,, ~, a control
    // space) that an edit must keep.
    display: allowMath ? display : display.replace(/[\t\n\v\f\r ]+/gu, " "),
    from: offset + from,
    to: offset + to,
  };
}

/**
 * Inline source for a nested rich field: runs of ordinary whitespace become
 * one space, as they display. Literal text, commands' own arguments and
 * everything else keep their exact bytes.
 */
function foldedInlineSource(source: string): string | null {
  const units = inlineSourceUnits(source);
  if (!units) return null;
  let result = "";
  let cursor = 0;
  for (const unit of units) {
    const raw = source.slice(unit.from, unit.to);
    if (unit.node.type !== "text" || unit.node.text !== " " || raw === " ") continue;
    if (!/^[\t\n\v\f\r ]+$/u.test(raw)) continue;
    result += source.slice(cursor, unit.from) + " ";
    cursor = unit.to;
  }
  return result + source.slice(cursor);
}

/**
 * A literal argument, a file path or a `\label` key, is its exact bytes, as TeX and `\ref` read
 * them: `fig:v_r` keeps its underscore, so the label rename finds the key it shows. One TeX would
 * expand, end early or comment out (a command, brace, `%`, `#`, `$` or line break) is not read.
 */
function literalArgumentCell(source: string, offset: number): EditableTableCell | null {
  const [from, to] = trimSourceRange(source, 0, source.length);
  const display = source.slice(from, to);
  return /[\\{}%#$\r\n]/u.test(display) ? null : { display, from: offset + from, to: offset + to };
}

function graphicsPathCell(source: string, offset: number): EditableTableCell | null {
  const cell = literalArgumentCell(source, offset);
  return cell?.display ? cell : null;
}

/**
 * A key with TeX in it (`fig:\_a`, an edge comment) keeps its text reading, as before: the
 * figure stays editable and the key keeps its bytes until it is renamed.
 */
function labelKeyCell(source: string, offset: number): EditableTableCell | null {
  return literalArgumentCell(source, offset) ?? editableTableCell(source, offset);
}

export interface LatexTableCellLayout {
  row: number;
  column: number;
  rowSpan: number;
  colSpan: number;
  alignment: "left" | "center" | "right";
  top: boolean;
  bottom: boolean;
  left: boolean;
  right: boolean;
  background: string | null;
  ruleColor?: string;
  topColor?: string;
  bottomColor?: string;
  topRule?: LatexTableRule;
  bottomRule?: LatexTableRule;
  /** A rule width written in the source, such as `\toprule[2pt]`. */
  topWidth?: string;
  bottomWidth?: string;
  justified?: boolean;
  /** An upward `\multirow{-n}` is written in the span's last row, not its first. */
  sourceRow?: number;
}

export function latexTableSelectionBounds(
  layout: readonly (readonly (LatexTableCellLayout | null)[])[],
  firstRow: number,
  lastRow: number,
  firstColumn: number,
  lastColumn: number,
) {
  const owners = layout.flat().filter((cell): cell is LatexTableCellLayout => cell !== null);
  for (let pass = 0; pass <= owners.length; pass++) {
    let changed = false;
    for (const cell of owners) {
      const bottom = cell.row + cell.rowSpan - 1;
      const right = cell.column + cell.colSpan - 1;
      if (
        cell.row > lastRow ||
        bottom < firstRow ||
        cell.column > lastColumn ||
        right < firstColumn
      )
        continue;
      if (
        cell.row < firstRow ||
        bottom > lastRow ||
        cell.column < firstColumn ||
        right > lastColumn
      )
        changed = true;
      firstRow = Math.min(firstRow, cell.row);
      lastRow = Math.max(lastRow, bottom);
      firstColumn = Math.min(firstColumn, cell.column);
      lastColumn = Math.max(lastColumn, right);
    }
    if (!changed) break;
  }
  return { firstRow, lastRow, firstColumn, lastColumn };
}

/** Literal spans, colors and rules keep their source; only cell bodies are editable. */
function parseSpannedTable(
  body: TabularBody,
  columns: ReturnType<typeof latexTableColumns>,
  { colors: documentColors, tableColumnTypes: types }: LatexVisualSetup,
) {
  if (!columns) return null;
  const width = columns.length;
  const slices = splitTable(body.source, "row");
  const count = slices.filter((slice) => {
    if (slice.to < body.source.length) return true;
    const prefix = latexTableRowPrefix(slice.source, 0);
    return !prefix || slice.source.slice(prefix.end).trim() !== "";
  }).length;
  if (!width || width > 20 || !count || count * width > 20_000) return null;
  const layout: (LatexTableCellLayout | null)[][] = Array.from({ length: count }, () =>
    Array.from({ length: width }, () => null),
  );
  const rows = Array.from({ length: count }, () => Array.from({ length: width }, () => ""));
  const ranges: (FieldRange | null)[][] = rows.map((row) => row.map(() => null));
  const sources: ({ raw: string; display: string; from: number; to: number } | null)[][] = rows.map(
    (row) => row.map(() => null),
  );
  // A cell the one-line field cannot hold opens locked; its source is never rewritten.
  const locked: (string | null)[][] = rows.map((row) => row.map(() => null));
  const rules = Array.from({ length: count + 1 }, () => Array.from({ length: width }, () => false));
  const ruleKinds = Array.from({ length: count + 1 }, () =>
    Array.from({ length: width }, () => undefined as LatexTableRule | undefined),
  );
  const ruleWidths = Array.from({ length: count + 1 }, () =>
    Array.from({ length: width }, () => undefined as string | undefined),
  );
  const colors: (string | null)[] = Array.from({ length: count }, () => null);
  let ruleColor = "currentColor";
  const ruleColors = Array.from({ length: count + 1 }, () => ruleColor);
  for (const [rowIndex, slice] of slices.entries()) {
    const rowPrefix = latexTableRowPrefix(slice.source, 0);
    if (!rowPrefix) return null;
    const prefix = rowPrefix.end;
    for (const rule of rowPrefix.rules) {
      if (rowIndex > count) return null;
      if (rule.kind === "full" || rule.kind === "partial" || rule.kind === "columns") {
        const covered =
          rule.kind === "full"
            ? Array.from({ length: width }, () => true)
            : rule.kind === "columns"
              ? rule.covered
              : Array.from(
                  { length: width },
                  (_, column) => column >= rule.first && column <= rule.last,
                );
        if (
          rule.kind === "partial" &&
          (rule.first < 0 || rule.last >= width || rule.first > rule.last)
        )
          return null;
        if (covered.length > width) return null;
        for (const [column, drawn] of covered.entries()) {
          if (!drawn) continue;
          rules[rowIndex]![column] = true;
          ruleKinds[rowIndex]![column] = rule.rule;
          ruleWidths[rowIndex]![column] = rule.kind === "columns" ? undefined : rule.width;
        }
      } else if (rule.kind === "arrayrulecolor") {
        const color = latexColorCss(rule.color, documentColors);
        if (!color) return null;
        ruleColor = color;
      } else {
        const color = latexColorCss(rule.color, documentColors);
        if (!color || rowIndex === count || colors[rowIndex]) return null;
        colors[rowIndex] = color;
      }
    }
    ruleColors[rowIndex] = ruleColor;
    if (rowIndex === count) {
      if (slice.source.slice(prefix).trim()) return null;
      continue;
    }
    let column = 0;
    for (const cell of splitTable(slice.source.slice(prefix), "cell")) {
      if (column >= width) return null;
      const raw = cell.source.trim();
      const rawOffset = prefix + cell.from + cell.source.indexOf(raw);
      const occupied = layout[rowIndex]![column];
      if (occupied) {
        // A row under a span holds an empty cell, or an empty `\multicolumn` placeholder.
        const placeholder = /^\\multicolumn\s*\{\s*(\d+)\s*\}/u.exec(raw);
        const format = placeholder && requiredArgument(raw, placeholder[0].length);
        const content = format && requiredArgument(raw, format.next);
        const skip =
          content && !content.source.trim() && !raw.slice(content.next).trim()
            ? Number(placeholder![1])
            : raw
              ? 0
              : 1;
        if (!skip || occupied.row === rowIndex || column + skip > width) return null;
        column += skip;
        continue;
      }
      let from = 0;
      let to = raw.length;
      let colSpan = 1;
      let rowSpan = 1;
      let justified = columns[column]!.justified;
      let alignment =
        columns[column]!.alignment === "center"
          ? "c"
          : columns[column]!.alignment === "right"
            ? "r"
            : "l";
      let left = columns[column]!.left;
      let right = columns[column]!.right;
      if (/^\\multicolumn\b/u.test(raw)) {
        const span = requiredArgument(raw, "\\multicolumn".length);
        const format = span && requiredArgument(raw, span.next);
        const content = format && requiredArgument(raw, format.next);
        // The span's own column format is any single column of the table grammar.
        const own = format ? latexTableColumns(format.source, types) : null;
        if (
          !span ||
          !content ||
          own?.length !== 1 ||
          raw.slice(content.next).trim() ||
          !/^\s*\d+\s*$/u.test(span.source)
        )
          return null;
        colSpan = Number(span.source);
        justified = own[0]!.justified;
        alignment =
          own[0]!.alignment === "center" ? "c" : own[0]!.alignment === "right" ? "r" : "l";
        left = own[0]!.left;
        right = own[0]!.right;
        from = content.from;
        to = content.to;
      }
      let background =
        colors[rowIndex] ??
        (columns[column]!.background
          ? latexColorCss(columns[column]!.background, documentColors)
          : null);
      let upward = false;
      for (let prefixes = 0; prefixes < 3; prefixes++) {
        [from, to] = trimSourceRange(raw, from, to);
        const cellColor = /^\\cellcolor\b/u.exec(raw.slice(from, to));
        if (cellColor) {
          const option = latexSourceArgument(raw, from + cellColor[0].length, "[", "]");
          const color = requiredArgument(raw, option?.end ?? from + cellColor[0].length);
          if (!color || !latexColorCss(color.source, documentColors)) return null;
          background = latexColorCss(color.source, documentColors);
          from = color.next;
          continue;
        }
        const multirow = rowSpan === 1 ? latexTableMultirow(raw, from) : null;
        if (!multirow) break;
        if (raw.slice(multirow.end, to).trim()) return null;
        rowSpan = Math.abs(multirow.rows);
        upward = multirow.rows < 0;
        from = multirow.from;
        to = multirow.to;
      }
      // `\multirow{-n}` writes its text in the last row of the span it draws upward.
      const ownerRow = upward ? rowIndex - rowSpan + 1 : rowIndex;
      if (upward) {
        if (ownerRow < 0) return null;
        for (let r = ownerRow; r < rowIndex; r++)
          for (let c = column; c < column + colSpan; c++) {
            const above = layout[r]![c];
            if (
              !above ||
              above.rowSpan !== 1 ||
              above.column < column ||
              above.column + above.colSpan > column + colSpan ||
              rows[r]![above.column] !== ""
            )
              return null;
            layout[r]![c] = null;
            ranges[r]![above.column] = null;
            locked[r]![above.column] = null;
          }
      }
      if (colSpan < 1 || column + colSpan > width || ownerRow + rowSpan > count) return null;
      const editable =
        editableTableCell(raw.slice(from, to), from, true) ??
        ({ display: raw.slice(from, to).trim(), from, to, locked: true } as const);
      const geometry: LatexTableCellLayout = {
        row: ownerRow,
        column,
        rowSpan,
        colSpan,
        alignment: alignment === "c" ? "center" : alignment === "r" ? "right" : "left",
        top: false,
        bottom: false,
        left,
        right,
        background,
        ruleColor,
        justified,
        ...(upward ? { sourceRow: rowIndex } : {}),
      };
      for (let r = ownerRow; r < ownerRow + rowSpan; r++) {
        for (let c = column; c < column + colSpan; c++) {
          if (layout[r]![c]) return null;
          layout[r]![c] = geometry;
        }
      }
      rows[ownerRow]![column] = editable.display;
      const offset = body.from + slice.from + rawOffset;
      if ("locked" in editable) locked[ownerRow]![column] = editable.display;
      else
        ranges[ownerRow]![column] = {
          from: offset + editable.from,
          to: offset + editable.to,
          original: editable.display,
        };
      sources[ownerRow]![column] = {
        raw,
        display: editable.display,
        from: editable.from,
        to: editable.to,
      };
      column += colSpan;
    }
    // TeX leaves the missing cells of a short row empty. They stay empty here:
    // filling one would need a new separator.
    for (; column < width; column++) {
      if (layout[rowIndex]![column]) continue;
      layout[rowIndex]![column] = {
        row: rowIndex,
        column,
        rowSpan: 1,
        colSpan: 1,
        alignment: columns[column]!.alignment,
        top: false,
        bottom: false,
        left: columns[column]!.left,
        right: columns[column]!.right,
        background: colors[rowIndex] ?? null,
        ruleColor,
        justified: columns[column]!.justified,
      };
      locked[rowIndex]![column] = "";
    }
  }
  for (const [rowIndex, row] of layout.entries()) {
    for (const [column, cell] of row.entries()) {
      if (!cell) return null;
      if (cell.row !== rowIndex || cell.column !== column) continue;
      // The grid cannot draw a rule through part of a merged cell: keep that table as source.
      for (let line = rowIndex; line <= rowIndex + cell.rowSpan; line++) {
        const drawn = rules[line]!.slice(column, column + cell.colSpan);
        const inside = line > rowIndex && line < rowIndex + cell.rowSpan;
        if (inside ? drawn.some(Boolean) : drawn.some(Boolean) && !drawn.every(Boolean))
          return null;
      }
      cell.top = rules[rowIndex]![column]!;
      cell.bottom = rules[rowIndex + cell.rowSpan]![column]!;
      cell.topColor = ruleColors[rowIndex]!;
      cell.bottomColor = ruleColors[rowIndex + cell.rowSpan]!;
      const topRule = ruleKinds[rowIndex]![column];
      const bottomRule = ruleKinds[rowIndex + cell.rowSpan]![column];
      if (topRule) cell.topRule = topRule;
      if (bottomRule) cell.bottomRule = bottomRule;
      const topWidth = ruleWidths[rowIndex]![column];
      const bottomWidth = ruleWidths[rowIndex + cell.rowSpan]![column];
      if (topWidth) cell.topWidth = topWidth;
      if (bottomWidth) cell.bottomWidth = bottomWidth;
    }
  }
  return {
    layout,
    locked: locked.some((row) => row.some((cell) => cell !== null)) ? locked : null,
    parsedRows: rows.map((row, index) => ({
      rows: row,
      ranges: ranges[index]!,
      sources: sources[index]!,
      end: body.from + slices[index]!.next,
      terminated: true,
    })),
  };
}

const TABLE_STRUCTURE_ATTRIBUTES = [
  "rowIds",
  "columnIds",
  "columnAlignments",
  "tableStyle",
  "tableKind",
  "hasHeader",
] as const;

/** A short fingerprint tying table metadata to the exact source it was read from. */
function tableSourceDigest(source: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index++) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${source.length}:${(hash >>> 0).toString(36)}`;
}

function parseLongTablePreview(
  source: string,
  body: TabularBody,
  setup: LatexVisualSetup,
): JSONContent | null {
  const originalParts = longTableSections(source, body.from, body.to);
  if (!originalParts) return null;
  const expanded = expandLongTableRows(source, originalParts.bodyFrom, body.to, setup.math.macros);
  if (!expanded) return null;
  const virtualBody = tabularBody(expanded.virtual);
  if (!virtualBody) return null;
  const parts = longTableSections(expanded.virtual, virtualBody.from, virtualBody.to);
  if (!parts) return null;
  const visible = longTableVisibleBody(expanded.virtual, virtualBody.from, virtualBody.to, parts);
  if (visible === null) return null;
  const table = parseTablePreview(expanded.virtual, setup, { ...virtualBody, source: visible });
  if (!table?.attrs?.editable) return null;
  const band = (key: string) => {
    const range = parts.sections.get(key);
    if (!range) return { rows: [], layout: [], rule: false, sizes: [] };
    const raw = expanded.virtual.slice(range.from, range.to);
    const sizes = splitTable(raw, "row").map(
      (row) => /\\(tiny|scriptsize|footnotesize|small|normalsize)\b/u.exec(row.source)?.[1] ?? "",
    );
    const rendered = raw
      .replace(/\\thetable\s*(?:\{\})?/gu, "SCIENTTABLENUMBER")
      .replace(/\\(?:tiny|scriptsize|footnotesize|small|normalsize)\b\s*/gu, "");
    if (
      !splitTable(rendered.replace(/\\arrayrulecolor\{[^{}]+\}/gu, ""), "row").some((row) =>
        row.source.replace(TABLE_RULE_PREFIX, "").replace(TABLE_RULE_SUFFIX, "").trim(),
      )
    )
      return {
        rows: [],
        layout: [],
        rule: /\\(?:toprule|midrule|bottomrule|hline)\b/u.test(raw),
        sizes,
      };
    const preview = parseTablePreview(
      `\\begin{tabular}{${body.columnSpec}}${rendered}\\end{tabular}`,
      setup,
    );
    if (!preview?.attrs?.editable) return null;
    return {
      rows: preview.attrs.rows,
      layout: preview.attrs.sourceMeta?.tableLayout ?? [],
      rule: /\\(?:toprule|midrule|bottomrule|hline)\b/u.test(raw),
      sizes,
    };
  };
  const head = band("head"),
    foot = band("foot"),
    lastFoot = band(parts.sections.has("lastfoot") ? "lastfoot" : "foot");
  if (!head || !foot || !lastFoot) return null;
  table.attrs.raw = source;
  table.attrs.sourceMeta = {
    ...table.attrs.sourceMeta,
    preserveStructure: true,
    longtable: {
      virtualRaw: expanded.virtual,
      expansions: expanded.expansions,
      head,
      foot,
      lastFoot,
      originalAttributes: Object.fromEntries(
        TABLE_STRUCTURE_ATTRIBUTES.map((key) => [key, table.attrs![key]]),
      ),
    },
  };
  return table;
}

/** AASTeX uses named delimiters around ordinary table cells. Keep their
 * offsets in the float, including the braces of each column heading. */
function parseDeluxeTable(source: string, setup: LatexVisualSetup): JSONContent | null {
  const open =
    /^\\begin\{floattable\}\s*\\begin\{deluxetable\}\{([lcr]{1,20})\}\s*\\tablecaption/u.exec(
      source,
    );
  if (!open || source.length > 100_000) return null;
  const title = latexSourceArgument(source, open[0].length);
  if (!title) return null;
  const label = /\\label\{[^{}\\\s]+\}\s*$/u.exec(title.value);
  const caption = editableTableCell(title.value.slice(0, label?.index), title.from);
  const head = /^\s*\\tablehead/u.exec(source.slice(title.end));
  if (!caption || !head) return null;
  const fields = latexSourceArgument(source, title.end + head[0].length);
  if (!fields) return null;
  const start = /^\s*\\startdata(?![A-Za-z@])/u.exec(source.slice(fields.end));
  const end = /\\enddata\s*\\end\{deluxetable\}\s*\\end\{floattable\}$/u.exec(source);
  if (!start || !end || end.index <= fields.end + start[0].length) return null;
  const data = source.slice(fields.end + start[0].length, end.index);
  if (/\\(?:startdata|enddata|tablehead|caption|label|begin|end)\b/u.test(data) || /%/u.test(data))
    return null;
  const headings = splitTable(fields.value, "cell");
  if (headings.length !== open[1]!.length) return null;
  let header = "";
  for (const field of headings) {
    const match = /^(\s*\\colhead\{)([^{}&%\\]+)(\}\s*)$/u.exec(field.source);
    if (!match || !match[2]!.trim()) return null;
    if (header) header += "&";
    header += " ".repeat(match[1]!.length) + match[2] + " ".repeat(match[3]!.length);
  }
  // Substitute spaces for wrapper bytes and a row terminator for the
  // boundary. Every cell in this view still points into the physical source.
  const grid = header + "\\\\".padEnd(start[0].length + 1) + data;
  const table = parseTablePreview(source, setup, {
    environment: "deluxetable",
    columnSpec: open[1]!,
    width: null,
    long: false,
    from: fields.from,
    to: end.index,
    source: grid,
    openingFrom: 0,
    openingTo: fields.from,
    endingFrom: end.index,
    endingTo: source.length,
  });
  const attrs = table?.attrs;
  if (!attrs?.editable || !attrs.sourceMeta || attrs.rows.length < 2) return null;
  attrs.hasHeader = true;
  attrs.caption = caption.display;
  attrs.sourceMeta = {
    ...attrs.sourceMeta,
    preserveStructure: true,
    originalHasHeader: true,
    rawDigest: tableSourceDigest(source),
    originalAttributes: Object.fromEntries(
      TABLE_STRUCTURE_ATTRIBUTES.map((key) => [key, attrs[key]]),
    ),
    captionRange: { from: caption.from, to: caption.to, original: caption.display },
  };
  return table;
}

function parseTablePreview(
  source: string,
  setup = visualSetup(source),
  preparedBody?: TabularBody,
): JSONContent | null {
  if (
    !preparedBody &&
    !/\\begin\{(?:table\*?|tabular[*xy]?|longtable|xltabular|(?:mp)?supertabular\*?)\}/u.test(
      source,
    )
  )
    return null;
  const body = preparedBody ?? tabularBody(source, setup.tableColumnTypes);
  if (body === null || body.source.length > 100_000) return null;
  // An unclosed literal changes how TeX reads the rest of the grid.
  if (latexTableHasUnclosedLiteral(body.source)) return null;
  // A table grid owns the floats, centering, boxes and declarations around it,
  // but not arbitrary prose or artwork: a compositional float renders those.
  const outside = source.slice(0, body.openingFrom) + source.slice(body.endingTo);
  if (!latexTableWrapper(latexWithoutComments(outside))) return null;
  if (body.long && !preparedBody) return parseLongTablePreview(source, body, setup);
  // Partial rules, spacing and colors are read by the source-preserving grid.
  const needsSpans =
    /\\(?:multicolumn|multirow|rowcolor|cellcolor|cline|cmidrule|morecmidrules|addlinespace|specialrule|hhline|noalign|arrayrulecolor)\b|\\(?:toprule|midrule|bottomrule)\s*\[/u.test(
      body.source,
    ) || /\\columncolor\b/u.test(body.columnSpec);
  // Resolve the document's column definitions once for geometry, editing and validation.
  const columns = latexTableColumns(body.columnSpec, setup.tableColumnTypes);
  let spanned = needsSpans ? parseSpannedTable(body, columns, setup) : null;
  if (needsSpans && !spanned) return null;
  const plainRows = spanned
    ? null
    : splitTable(body.source, "row")
        .map((row) => {
          const cells = splitTable(row.source, "cell").map((cell) => {
            const offset = body.from + row.from + cell.from;
            const field = editableTableCell(cell.source, offset, true);
            const clean = cell.source
              .trim()
              .replace(TABLE_RULE_PREFIX, "")
              .replace(TABLE_RULE_SUFFIX, "")
              .trim();
            // Structural rewrites need offsets in the clean cell. Resolve them separately,
            // sharing the inline reading only when both ranges hold identical bytes.
            const core = editableTableCell(
              clean,
              0,
              true,
              field && {
                source: cell.source.slice(field.from - offset, field.to - offset),
                display: field.display,
              },
            );
            return {
              text: field?.display ?? exactMetadataSource(cell.source),
              range: field ? fieldRange(field) : null,
              source: core ? { raw: clean, ...core } : null,
            };
          });
          return {
            rows: cells.map((cell) => cell.text),
            sources: cells.map((cell) => cell.source),
            ranges: cells.map((cell) => cell.range),
            end: body.from + row.next,
            terminated: row.to < body.source.length,
          };
        })
        // Space after the last \\ is no row; a last row written with & is one, empty or not.
        .filter((row) => row.terminated || row.rows.length > 1 || row.rows.some(Boolean));
  // A plain grid with a cell the field cannot hold, or with a short row, opens
  // with only those cells locked.
  // A defined letter can stand for several columns: rows are as wide as the
  // resolved spec, not as each other.
  if (
    plainRows &&
    !plainRows.every(
      (row) =>
        row.rows.length === (columns?.length ?? plainRows[0]!.rows.length) &&
        row.ranges.every((cell) => cell !== null),
    )
  )
    spanned = parseSpannedTable(body, columns, setup);
  const parsedRows = spanned?.parsedRows ?? plainRows!;
  const rows = parsedRows.map((row) => row.rows);
  const width = Math.max(0, ...rows.map((row) => row.length));
  if (rows.length === 0 || width === 0 || width > 20 || rows.length * width > 20_000) return null;
  const editable =
    rows.every((row) => row.length === width) &&
    (spanned !== null || parsedRows.every((row) => row.ranges.every((cell) => cell !== null)));
  const commands = latexSourceCommands(source);
  const captionArgument = commandFullRange(source, "caption", commands)?.argument;
  const captionCell = captionArgument
    ? editableTableCell(captionArgument.source, captionArgument.from)
    : null;
  const labelArgument = commandFullRange(source, "label", commands)?.argument;
  const labelCell =
    labelArgument && safeLatexLabel(labelArgument.source) !== null
      ? { display: labelArgument.source, from: labelArgument.from, to: labelArgument.to }
      : null;
  const hasFloat = /\\begin\{(?:table|sidewaystable|wraptable)\*?\}/u.test(source);
  const hasHeader =
    /\\midrule\b/u.test(body.source) ||
    Boolean(
      rows[0]?.length &&
      rows[0].every((cell) => {
        const content = latexTableInlineContent(cell);
        return (
          content?.length &&
          content.every(
            (part) => part.type === "text" && part.marks?.some((mark) => mark.type === "bold"),
          )
        );
      }),
    );
  const tableStyle = /\\(?:toprule|midrule|bottomrule)\b/u.test(body.source)
    ? "booktabs"
    : /\\hline\b/u.test(body.source) || body.columnSpec.includes("|")
      ? "grid"
      : "plain";
  const tableKind =
    body.environment === "tabularx" || body.environment === "tabulary"
      ? "stretch"
      : body.long
        ? "long"
        : "fixed";
  const structure = {
    rowIds: rows.map((_, index) => `table-row-${index}`),
    columnIds: Array.from({ length: width }, (_, index) => `table-column-${index}`),
    columnAlignments: Array.from(
      { length: width },
      (_, index) => columns?.[index]?.alignment ?? "left",
    ),
    tableStyle,
    tableKind,
    hasHeader,
  };
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "table",
      raw: source,
      caption:
        captionCell?.display ?? exactMetadataSource(commandArgument(source, "caption") ?? ""),
      label: labelCell?.display ?? exactMetadataSource(commandArgument(source, "label") ?? ""),
      rows,
      cellRanges: editable ? parsedRows.map((row) => row.ranges) : null,
      ...structure,
      tableCanonical: false,
      sourceMeta: editable
        ? {
            preserveStructure: spanned !== null,
            ...(spanned
              ? { originalAttributes: structure, rawDigest: tableSourceDigest(source) }
              : {}),
            tableLayout: spanned?.layout ?? null,
            lockedCells: spanned?.locked ?? null,
            // Read with the document's column types: a defined S column checks numbers too.
            columnKinds: columns?.map((column) => column.kind) ?? null,
            originalCells: parsedRows.map((row) => row.sources),
            originalHasHeader: hasHeader,
            captionRange: captionCell ? fieldRange(captionCell) : null,
            insertAt: parsedRows.at(-1)!.end,
            originalRowCount: rows.length,
            bodyFrom: body.from,
            bodyTo: body.to,
            openingFrom: body.openingFrom,
            openingTo: body.openingTo,
            endingFrom: body.endingFrom,
            endingTo: body.endingTo,
            hasFloat,
            // A new caption goes outside any box around the grid, or nowhere.
            outerInsertAt: latexTableCaptionSlot(source, body, null)?.before ?? null,
            labelRange: labelCell ? fieldRange(labelCell) : null,
          }
        : null,
      editable,
      items: null,
    },
  };
}

const SCIENTIFIC_ENVIRONMENTS = new Set([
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

interface OptionalArgumentRange {
  readonly source: string;
  readonly from: number;
  readonly to: number;
  readonly end: number;
}

function optionalArgumentRange(source: string, cursor: number): OptionalArgumentRange | null {
  const value = latexSourceArgument(source, cursor, "[", "]");
  return value ? { source: value.value, from: value.from, to: value.to, end: value.end } : null;
}

/**
 * The first live `\command{…}`, or `\command[short]{…}`: a short caption keeps
 * its bytes outside the argument range. Starred and longer names never match.
 * Null when the first live command cannot be read; see `hasLiveCommand`.
 */
function commandFullRange(
  source: string,
  command: string,
  commands = latexSourceCommands(source),
): { source: string; from: number; to: number; argument: OptionalArgumentRange } | null {
  const found = commands.find((item) => item.name === command);
  if (!found || source[found.to] === "*") return null;
  const short = /^[\t ]*\[/u.test(source.slice(found.to))
    ? latexSourceArgument(source, found.to, "[", "]")
    : null;
  if (short && hasLatexComment(short.value)) return null;
  const argument = latexSourceArgument(source, short?.end ?? found.to);
  if (!argument || hasLatexComment(source.slice(short?.end ?? found.to, argument.open)))
    return null;
  return {
    source: source.slice(found.from, argument.end),
    from: found.from,
    to: argument.end,
    argument: { source: argument.value, from: argument.from, to: argument.to, end: argument.end },
  };
}

/** Whether `source` has a live `\command`, readable or not. */
function hasLiveCommand(source: string, command: string): boolean {
  return latexSourceCommands(source).some((item) => item.name === command);
}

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

/** The width as the options parser reads it: spaces beside `=` and the value trimmed. */
function graphicsWidth(options: string): string {
  return latexGraphicsOptions(options)?.width ?? "";
}

export interface LatexFigureArtwork {
  tikz?: boolean;
  graphicsOptions?: string;
  frame: boolean;
  width: string | null;
  height: string | null;
  vertical: "center" | "bottom";
  angle: number;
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

function figureField(name: string, argument: { source: string; from: number }, offset = 0) {
  const cell =
    name === "label"
      ? labelKeyCell(argument.source, offset + argument.from)
      : editableTableCell(argument.source, offset + argument.from);
  if (!cell || (name === "label" && safeLatexLabel(cell.display) === null)) return null;
  return fieldRange(cell);
}

/** Boxes and panels are a bounded source projection, never arbitrary TeX execution. */
function parseFigureLayout(source: string, setup: LatexVisualSetup): JSONContent | null {
  const opening = /^\\begin\{(figure\*?)\}(?:\[[^\]]*\])?/u.exec(source);
  if (!opening || source.length > 100_000) return null;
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
      const range = figureField(command[1]!, argument);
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
      if (paired && !cell && name === "caption") {
        const from = cursor + range.argument.from;
        outer.captionRange = {
          from,
          to: from + range.argument.source.length,
          original: range.argument.source,
        };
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
        const from = cursor + range.argument.from;
        outer.captionRange = {
          from,
          to: from + range.argument.source.length,
          original: range.argument.source,
        };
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
    if (!patch(panel.captionRange, item.caption) || !patch(panel.labelRange, item.label, "label"))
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

interface ImageAlias {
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

function parseFigurePreview(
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

export function latexVisualScientificSource(environment: string): string | null {
  if (!SCIENTIFIC_ENVIRONMENTS.has(environment)) return null;
  return `\\begin{${environment}}\n\n\\end{${environment}}`;
}

/**
 * Where a `comment` environment ends. comment.sty ends it only at a line of its own;
 * verbatim.sty at the next `\\end{comment}` anywhere, which never comes later, and it
 * discards the rest of that line. With verbatim alone the earlier close is the real one;
 * otherwise the line of its own is.
 */
function commentEnvironmentEnd(body: string, from: number, setup?: LatexVisualSetup): number {
  const loaded = setup?.math.packages.loaded;
  const closing =
    loaded?.has("verbatim") && !loaded.has("comment")
      ? /\\end\{comment\}[^\n]*/u.exec(body.slice(from))
      : /\n\\end\{comment\}[\t ]*(?=\r?\n|$)/u.exec(body.slice(from));
  return closing ? from + closing.index + closing[0].length : body.length;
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

/**
 * A letter's opening, closing and notes, drawn as the letter class prints them; plain text
 * edits in place, and the closing shows the letter's signer (see `environmentContainerLayout`).
 */
function parseLetterLine(source: string, setup: LatexVisualSetup): JSONContent | null {
  const line = setup.letter
    ? latexClassCommand(latexLetterCommand(source.trim()), documentOwnNames(source, setup))
    : null;
  if (!line || line.end !== source.trim().length) return null;
  const plain = metadataText(line.value);
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "documentCommand",
      raw: source,
      environment: line.name,
      body: plain ?? latexFrontMatterText(line.value),
      sourceMeta: plain === null ? {} : { bodyEditable: true },
      editable: true,
    },
  };
}

function parseRichPreview(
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
    parseBibliographyPreview(source) ??
    parseDescriptionPreview(source) ??
    parseDeluxeTable(source, setup) ??
    parseTablePreview(source, setup) ??
    parseTikzPreview(source, setup) ??
    parseFigureLayout(source, setup) ??
    parseFigurePreview(source, setup) ??
    parseScientificEnvironment(source)
  );
}

/** A centered grid is one table, with its declarations, rather than a layout around one. */
function centeredTablePreview(source: string, setup: LatexVisualSetup): JSONContent | null {
  if (!/^\s*\\begin\{center\}/u.test(source)) return null;
  const table = parseTablePreview(source, setup);
  return table?.attrs?.editable === true ? table : null;
}

function parseTikzPreview(source: string, setup: LatexVisualSetup): JSONContent | null {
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

/** The plain title field cannot round-trip formulas or citation commands. */
export function protectedStatementTitle(source: string) {
  return (
    hasLiveCommand(source, "cite") ||
    (/[\\$]/u.test(source) &&
      !!parseInline(source)?.some((node) => node.type === "latexInlineMath"))
  );
}

function scientificSourceRanges(source: string, setup: LatexVisualSetup) {
  // The command form of an abstract (sn-jnl and many thesis classes): only its argument changes.
  const command = /^\\abstract(?![A-Za-z@*])[\t ]*/u.exec(source);
  if (command) {
    const argument = latexSourceArgument(source, command[0].length);
    if (!argument || argument.open !== command[0].length || source.slice(argument.end).trim())
      return null;
    const { from, to } = argument;
    return {
      environment: "abstract",
      title: null,
      titleRange: null,
      openingTo: from,
      from,
      to,
      command: true,
    };
  }
  const opening = /^\\begin\{([A-Za-z*]+)\}/u.exec(source);
  const environment = opening?.[1] ?? "";
  const declaration = setup.declarations.environments.get(environment);
  if (
    !opening ||
    setup.declarations.unsupported.has(environment) ||
    (!SCIENTIFIC_ENVIRONMENTS.has(environment) && !declaration)
  )
    return null;
  const titleRange = optionalArgumentRange(source, opening[0].length);
  if (titleRange && declaration?.kind === "quote") return null;
  const titleContent = titleRange ? parseInline(titleRange.source) : null;
  const richTitle = titleContent?.every(
    (node) =>
      node.type === "text" ||
      node.type === "latexInlineMath" ||
      node.type === "hardBreak" ||
      (node.type === "latexInlineCommand" &&
        (["ref", "eqref"].includes(String(node.attrs?.name)) ||
          (node.attrs?.name === "cite" && /^\\cite\{[^{}]+\}$/u.test(String(node.attrs.raw))))),
  );
  const title = titleRange
    ? (editableTableCell(titleRange.source, titleRange.from) ??
      (richTitle
        ? {
            from: titleRange.from,
            to: titleRange.to,
            display: titleContent!
              .map(
                (node) =>
                  node.text ??
                  (node.type === "hardBreak"
                    ? " "
                    : node.type === "latexInlineMath"
                      ? latexMathGlyphs(String(node.attrs?.tex ?? "")) ||
                        String(node.attrs?.tex ?? "")
                      : `[${String(node.attrs?.argument)}]`),
              )
              .join(""),
          }
        : null))
    : null;
  if (titleRange && !title) return null;
  const afterTitle = titleRange?.end ?? opening[0].length;
  // Keep the line-start instruction before a theorem's list in its original header.
  const lead = /^\s*\\leavevmode(?=\s*\\begin\{(?:enumerate|itemize)\})/u.exec(
    source.slice(afterTitle),
  );
  const from =
    lead && !documentDefines("leavevmode", setup) ? afterTitle + lead[0].length : afterTitle;
  const to = source.lastIndexOf("\\end{" + environment + "}");
  if (to < from || source.slice(to + environment.length + 6).trim()) return null;
  return { environment, title, titleRange, openingTo: opening[0].length, from, to, command: false };
}

const scientificMathCommands = new Set([
  // These formatting commands are round-tripped by the math field, including in macro bodies.
  "bm",
  "boldsymbol",
  "mathbf",
  "rightarrow",
  "leftarrow",
  "hookrightarrow",
  "hookleftarrow",
  "uparrow",
  "downarrow",
  "allowbreak",
  ...MATH_SYMBOLS.flatMap((symbol) => latexCommands(symbol.latex).map((match) => match[1]!)),
  "le",
  "ge",
  "to",
  "text",
  "textrm",
  "textsf",
  "texttt",
  "textbf",
  "textit",
  "textnormal",
  "texthebrew",
  "textenglish",
  "color",
  "textcolor",
  "colorbox",
  "fcolorbox",
  "operatorname",
  "limits",
  "nolimits",
  "displaylimits",
  "substack",
  "lhd",
  "rhd",
  "unlhd",
  "unrhd",
  "gtrsim",
  "lesssim",
  "overset",
  "underset",
  "mathop",
  "mathbin",
  "mathrel",
  "mathord",
  "mathopen",
  "mathclose",
  "mathpunct",
  "mathinner",
  // Scoped legacy notation is adapted at the MathLive boundary; source stays intact.
  "rm",
  "bf",
  "it",
  "sf",
  "tt",
  "cal",
  "bigl",
  "vert",
  "Vert",
  "big",
  "Big",
  "bigg",
  "Bigg",
  "bigr",
  "bigm",
  "Bigl",
  "Bigr",
  "Bigm",
  "biggl",
  "biggr",
  "biggm",
  "Biggl",
  "Biggr",
  "Biggm",
]);

function supportedScientificMath(node: JSONContent, setup: LatexVisualSetup): boolean {
  const supportedEnvironments = (tex: string) =>
    [...tex.matchAll(/\\(?:begin|end)\{([^}]+)\}/gu)].every(
      (match) =>
        STRUCTURED_MATH_ENVIRONMENT.test(match[1]!) || /^(?:split|smallmatrix)$/u.test(match[1]!),
    );
  const supportedCommand = (name: string, depth = 0): boolean => {
    const macro = Object.hasOwn(setup.math.macros, name) ? setup.math.macros[name] : undefined;
    if (!macro) return !setup.math.unsupported.includes(name) && scientificMathCommands.has(name);
    if (macro.nativeSymbol || macro.unit || macro.quantity) return true;
    return (
      depth < 32 &&
      supportedEnvironments(macro.def) &&
      latexCommands(macro.def).every(
        (match) => !/^[A-Za-z]/u.test(match[1]!) || supportedCommand(match[1]!, depth + 1),
      )
    );
  };
  if (node.type === "latexInlineMath" || node.type === "latexDisplayMath") {
    const tex = String(node.attrs?.tex ?? "");
    if (
      latexCommands(tex).some(
        (match) => /^[A-Za-z]/u.test(match[1]!) && !supportedCommand(match[1]!),
      )
    )
      return false;
    if (!supportedEnvironments(tex)) return false;
  }
  return node.content?.every((child) => supportedScientificMath(child, setup)) ?? true;
}

/** Adjacent minipages share one editable row and retain their exact glue/comments. */
function minipageRowRanges(source: string) {
  if (!source.startsWith("\\begin{minipage}")) return null;
  const ranges: { from: number; to: number; gap: string }[] = [];
  let from = 0;
  let gap = "0px";
  for (let count = 0; count < 16; count++) {
    const to = matchingEnvironmentEnd(source, from);
    if (to === null) return null;
    ranges.push({ from, to, gap });
    const separator = latexMinipageSeparator(source.slice(to));
    if (!separator) break;
    gap = separator.gap;
    from = to + separator.end;
  }
  return ranges.length > 1 ? ranges : null;
}

/** The optional top-alignment spacer belongs to the minipage, outside its editable body. */
function pageLayoutBody(source: string, setup: LatexVisualSetup) {
  const opening = latexPageLayoutOpening(source, setup.language);
  if (!opening) return null;
  const end = matchingEnvironmentEnd(source, 0);
  if (end !== source.length) return null;
  const to = end - `\\end{${opening.environment}}`.length;
  const zeroSpace =
    opening.layout.kind === "minipage"
      ? /^\s*\\vspace\{0pt\}\s*/u.exec(source.slice(opening.from, to))
      : null;
  const bodyFrom = opening.from + (zeroSpace?.[0].length ?? 0);
  return { ...opening, from: bodyFrom, to };
}

/** A layout keeps its own wrapper source and the projection of its inner blocks. */
function layoutBlock(
  raw: string,
  environment: string,
  layout: object,
  body: LatexVisualDocument,
): JSONContent {
  return {
    type: "latexScientific",
    attrs: { environment, title: "", raw, layout },
    content: body.content.content ?? [{ type: "paragraph" }],
  };
}

function readMacroLayout(source: string, setup: LatexVisualSetup) {
  const name = LATEX_CONTROL_WORD.exec(source)?.[1];
  if (!name) return null;
  if (name === "begin") {
    const env = /^\\begin\{([A-Za-z]+)\}/u.exec(source)?.[1];
    if (
      !env ||
      (!setup.declarations.unsupported.has(env) &&
        !(setup.contentCalls.size && (env === "tabular" || env === "tabularx")))
    )
      return null;
  } else if ((setup.contentCalls.get(name) ?? 0) < 2) {
    const panel = latexClassPanel(source, signaturePackages(setup));
    if (!panel || panel.end !== source.length) return null;
    const ctx = layoutContext(setup);
    return [name, panel.name].some((key) => ctx.uncertain(key) || ctx.definitions.has(key))
      ? null
      : panel.template;
  }
  return latexMacroLayout(source, layoutContext(setup));
}

function layoutContext(setup: LatexVisualSetup) {
  const preamble = setup.math.packages.preamble;
  const names = latexDocumentNamesInForce();
  return {
    uncertain: (key: string) => {
      if (setup.opaque?.commands.has(key)) return true;
      const meaning = names?.meaning(key, null);
      if (meaning?.kind === "unknown" || (names?.count(key) ?? 0) > 1) return true;
      return (
        meaning?.kind === "defined" &&
        (!meaning.created || !preambleLiteralDefinitions(setup).get(key))
      );
    },
    preamble,
    definitions: preambleLiteralDefinitions(setup),
    colors: setup.colors,
    columns: setup.tableColumnTypes,
    topLevel: latexTopLevelReader(preamble),
  };
}

function parsePageLayoutStructure(
  source: string,
  depth: number,
  setup: LatexVisualSetup,
): JSONContent | null {
  if (depth >= 32) return null;
  const projectBody = ({ from, to }: { from: number; to: number }) =>
    projectLatexVisualDocument(source.slice(from, to), depth + 1, setup);
  const plainSource = source.replace(/^\\noindent\b\s*/u, "");
  const heading = latexContentHeading(source, setup.contentHeadings);
  const wrapper = heading ? null : latexContentWrapper(source);
  const owned = heading ?? (wrapper && readInline(plainSource) === null ? wrapper : null);
  if (owned) {
    if ("color" in owned.layout && !latexColorCss(String(owned.layout.color), setup.colors))
      return null;
    return layoutBlock(source, owned.layout.kind, owned.layout, projectBody(owned));
  }
  const template = readMacroLayout(source, setup);
  if (template) {
    const content = template.fields.map(({ range, style }, index) =>
      layoutBlock(
        source.slice(range.open, range.end),
        "macroField",
        { kind: "macroField", index, ...style },
        projectBody(range),
      ),
    );
    return {
      type: "latexScientific",
      attrs: { environment: "macroLayout", title: "", raw: source, layout: template.layout },
      content,
    };
  }
  const figure = latexFramedFigureOpening(source);
  if (figure) {
    const body = projectBody(figure);
    const caption = figure.caption ? metadataText(figure.caption.value) : "";
    if (body.rawBlocks || caption === null) return null;
    return {
      type: "latexScientific",
      attrs: {
        environment: figure.environment,
        raw: source,
        title: "",
        caption,
        label: figure.label?.value ?? "",
        layout: { kind: "framedFigure", captioned: !!figure.caption },
      },
      content: body.content.content ?? [{ type: "paragraph" }],
    };
  }
  const float = latexContentFloat(source);
  if (
    float &&
    !(
      float.layout.floatType === "table"
        ? parseTablePreview(source, setup)
        : (parseFigureLayout(source, setup) ?? parseFigurePreview(source, setup))
    )?.attrs?.editable
  ) {
    const caption = float.caption ? metadataText(float.caption.value) : "";
    if (caption === null || (float.label && !safeLatexLabel(float.label.value))) return null;
    const body = projectBody(float);
    return {
      type: "latexScientific",
      attrs: {
        environment: float.environment,
        title: "",
        raw: source,
        caption,
        label: float.label?.value ?? "",
        layout: float.layout,
      },
      content: body.content.content ?? [{ type: "paragraph" }],
    };
  }
  const basicBox = latexBasicBoxOpening(source);
  if (basicBox) {
    if (
      ![basicBox.layout.color, basicBox.layout.background]
        .filter(Boolean)
        .every((color) => latexColorCss(color, setup.colors))
    )
      return null;
    return layoutBlock(source, basicBox.layout.command, basicBox.layout, projectBody(basicBox));
  }
  const algorithm = latexAlgorithmWordsDefined(documentOwnNames(source, setup), setup.algorithm2e)
    ? null
    : parseLatexAlgorithm(source, setup.algorithm2e);
  // TikZ marks and overlays depend on the complete algorithm's TeX layout.
  if (
    !algorithm &&
    /^\\begin\{algorithm\}(?:\[[htbpH!]+\])?/u.test(source) &&
    source.endsWith("\\end{algorithm}") &&
    source.includes("\\begin{tikzpicture}") &&
    matchingEnvironmentEnd(source, 0) === source.length
  ) {
    const commands = latexSourceCommands(source);
    const caption = commands.find((command) => command.name === "caption");
    const label = commands.find((command) => command.name === "label");
    return {
      type: "latexRichPreview",
      attrs: {
        kind: "compiledAlgorithm",
        environment: "algorithm",
        raw: source,
        editable: false,
        items: [],
        sourceMeta: {
          captioned: caption !== undefined,
          label: label ? (latexSourceArgument(source, label.to)?.value ?? "") : "",
        },
      },
    };
  }
  if (algorithm) {
    const content = algorithmContent(algorithm, source);
    const title = algorithm.caption ? metadataText(algorithm.caption.value) : "";
    if (!content || title === null) return null;
    return {
      type: "latexScientific",
      attrs: {
        environment: algorithm.layout.floating === false ? "algorithmic" : "algorithm",
        title,
        raw: source,
        layout: algorithm.layout,
      },
      content,
    };
  }
  const box = latexColorBoxOpening(source);
  if (box) {
    const title = plainInlineText(box.title, true);
    if (title === null) return null;
    if (
      ![
        box.layout.colback,
        box.layout.colframe,
        box.layout.coltitle,
        box.layout.colbacklower,
        box.layout.borderColor,
      ]
        .filter(Boolean)
        .every((color) => latexColorCss(color, setup.colors))
    )
      return null;
    const expanded = expandColorBoxLoop(source.slice(box.from, box.to));
    if (!expanded) return null;
    const split = latexColorBoxSplit(expanded.source);
    const parts = split
      ? [expanded.source.slice(0, split.from), expanded.source.slice(split.to)]
      : [expanded.source];
    const bodies = parts.map((part) => projectLatexVisualDocument(part, depth + 1, setup));
    if (bodies.some((body) => body.rawBlocks > 0)) return null;
    const content = split
      ? bodies.map((body, index) =>
          layoutBlock(
            parts[index]!,
            index ? "tcblower" : "tcbupper",
            {
              kind: "boxRegion",
              background: index
                ? box.layout.colbacklower || box.layout.colback
                : box.layout.colback,
            },
            body,
          ),
        )
      : (bodies[0]!.content.content ?? [{ type: "paragraph" }]);
    return {
      type: "latexScientific",
      attrs: {
        environment: "tcolorbox",
        title,
        titleSource: box.title,
        raw: source,
        layout: box.layout,
      },
      content,
    };
  }
  const row = minipageRowRanges(source);
  if (row && row.at(-1)!.to === source.length) {
    const content = row.map((range) => {
      const node = parsePageLayoutStructure(source.slice(range.from, range.to), depth + 1, setup);
      return node ? { ...node, attrs: { ...node.attrs, layoutGap: range.gap } } : null;
    });
    if (content.some((node) => node === null)) return null;
    return {
      type: "latexScientific",
      attrs: { environment: "minipagerow", title: "", raw: source, layout: { kind: "row" } },
      content: content as JSONContent[],
    };
  }
  const opening = pageLayoutBody(source, setup);
  if (!opening) return null;
  const body = projectBody(opening);
  // Minipage footnotes have independent numbering and placement, not page footnotes.
  const containsFootnote = (node: JSONContent): boolean =>
    (node.type === "latexInlineCommand" && node.attrs?.name === "footnote") ||
    (node.content?.some(containsFootnote) ?? false);
  if (opening.layout.kind === "minipage" && containsFootnote(body.content)) return null;
  return layoutBlock(source, opening.environment, opening.layout, body);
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
    for (const [index, { range }] of template.fields.entries()) {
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
      if (value === null) return null;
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

/** A letter also shows what the class prints above it: the sender, the date and the recipient. */
function environmentContainerLayout(
  source: string,
  range: NonNullable<ReturnType<typeof latexEnvironmentContainer>>,
  setup: LatexVisualSetup,
  before: LatexLetterValues | null = setup.letter,
  own = documentOwnNames(source, setup),
) {
  const layout = latexEnvironmentContainerLayout(source, range);
  if (range.environment !== "letter" || !before) return layout;
  const recipient = latexSourceArgument(source, "\\begin{letter}".length);
  // The values current at \opening and \closing, the letter's own declarations included.
  const masked = maskLatexSource(source, { literals: true });
  const at = (command: string) => {
    const found = new RegExp(`\\\\${command}(?![A-Za-z@])`, "u").exec(masked);
    return found ? found.index : source.length;
  };
  // The head is what the letter class's \opening prints: none for one the document redefines.
  if (own.has("opening") || at("opening") === source.length) return layout;
  const opening = latexLetterDeclarations(source, before, at("opening"));
  const closing = latexLetterDeclarations(source, before, at("closing"));
  return {
    ...layout,
    letter: {
      known: opening.known,
      address: opening.address,
      date: opening.date,
      recipient: recipient ? latexFrontMatterText(recipient.value) : "",
      signature: closing.known ? (closing.signature ?? closing.name) : null,
    },
  };
}

/** Letters read the sender and signer current where they stand, after body declarations. */
function resolveLetterValues(
  blocks: LatexVisualSourceBlock[],
  setup: LatexVisualSetup,
  documentSource: string,
) {
  let current = setup.letter;
  if (!current) return;
  const own = documentOwnNames(documentSource, setup);
  for (const [index, block] of blocks.entries()) {
    const range =
      block.node.type === "latexScientific" && block.node.attrs?.environment === "letter"
        ? latexEnvironmentContainer(
            block.source,
            setup.environmentDefinitions,
            setup.exam,
            signaturePackages(setup),
          )
        : null;
    if (range) {
      blocks[index] = {
        ...block,
        node: {
          ...block.node,
          attrs: {
            ...block.node.attrs,
            layout: environmentContainerLayout(block.source, range, setup, current, own),
          },
        },
      };
    } else if (declaresLetterValue(block.source))
      current = latexLetterDeclarations(block.source, current);
  }
}

/** The depth of the `frontmatter` environment's body being read or written, or -1. */
let frontmatterBodyDepth = -1;

/** Runs `read` with the body at `depth` read as Elsevier's `frontmatter`, or as no such body. */
function withFrontmatterBody<T>(frontmatter: boolean, depth: number, read: () => T): T {
  const outer = frontmatterBodyDepth;
  frontmatterBodyDepth = frontmatter ? depth : -1;
  try {
    return read();
  } finally {
    frontmatterBodyDepth = outer;
  }
}

/** An environment with no rule of its own: protected wrapper lines around ordinary blocks. */
function parseEnvironmentContainer(
  source: string,
  depth: number,
  setup: LatexVisualSetup,
): JSONContent | null {
  if (depth >= 32) return null;
  const range = latexEnvironmentContainer(
    source,
    setup.environmentDefinitions,
    setup.exam,
    signaturePackages(setup),
  );
  if (
    !range ||
    SCIENTIFIC_ENVIRONMENTS.has(range.environment) ||
    setup.declarations.environments.has(range.environment)
  )
    return null;
  const body = withFrontmatterBody(range.environment === "frontmatter", depth + 1, () =>
    projectLatexVisualDocument(source.slice(range.from, range.to), depth + 1, setup),
  );
  // A body that opens only as source gains nothing from a container around it.
  if (!body.blocks.some((block) => block.editable)) return null;
  return layoutBlock(
    source,
    range.environment,
    environmentContainerLayout(source, range, setup),
    body,
  );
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

function parseScientificStructure(
  source: string,
  depth: number,
  setup: LatexVisualSetup,
): JSONContent | null {
  if (depth >= 32) return null;
  const ranges = scientificSourceRanges(source, setup);
  if (!ranges) return null;
  const body = projectLatexVisualDocument(source.slice(ranges.from, ranges.to), depth + 1, setup);
  // A self-contained, protected subenvironment need not lock its siblings.
  // Unbound fragments still make the statement ambiguous. The nested edit
  // checks the sequence of protected sources before accepting a patch.
  if (
    body.rawBlocks > 0 &&
    (!body.blocks.some((block) => block.editable) ||
      protectedLatexSources(body.content.content ?? []).some(
        (raw) =>
          !/^\\begin\{(tikzpicture|verbatim\*?|lstlisting|minted)\}[\s\S]*\\end\{\1\}$/u.test(raw),
      ))
  )
    return null;
  return {
    type: "latexScientific",
    attrs: {
      environment: ranges.environment,
      title: ranges.title?.display ?? "",
      titleSource: ranges.titleRange?.source ?? null,
      raw: source,
    },
    content: lockUnsupportedMath(body.content.content ?? [{ type: "paragraph" }], setup, body),
  };
}

/**
 * A statement formula using a command outside the editor's set renders as usual but is locked:
 * only Source changes it, and the rest of the statement stays editable. A locked display keeps
 * its source as written, so copying it gives those bytes.
 */
function lockUnsupportedMath(
  nodes: JSONContent[],
  setup: LatexVisualSetup,
  body: LatexVisualDocument,
): JSONContent[] {
  return nodes.map((node) =>
    (node.type === "latexInlineMath" || node.type === "latexDisplayMath") &&
    !supportedScientificMath(node, setup)
      ? { ...node, attrs: { ...node.attrs, locked: true, ...writtenDisplay(node, body) } }
      : node.content && node.type !== "latexScientific"
        ? { ...node, content: lockUnsupportedMath(node.content, setup, body) }
        : node,
  );
}

function writtenDisplay(node: JSONContent, body: LatexVisualDocument): { lockedSource?: string } {
  if (node.type !== "latexDisplayMath" || node.attrs?.lockedSource) return {};
  const block = body.blocks.find((candidate) => candidate.id === node.attrs?.sourceId);
  const source = block?.node.type === "latexDisplayMath" ? block.source.trim() : "";
  return source && parseLatexVisualDisplayMath(source)?.tex === node.attrs?.tex
    ? { lockedSource: source }
    : {};
}

/** Review may target literal prose in a statement with locked math siblings.
 * Reproduce the statement reader's locks before comparing the entire body.
 * Only the unmodified paragraph reader determines the character offsets. */
export function statementReviewRange(
  block: LatexVisualSourceBlock,
  from: number,
  to: number,
  setup: LatexVisualSetup,
) {
  if (block.node.type !== "latexScientific" || block.node.attrs?.layout) return null;
  const range = scientificSourceRanges(block.source, setup);
  if (!range) return null;
  const body = projectLatexVisualDocument(block.source.slice(range.from, range.to), 1, setup);
  const locked = lockUnsupportedMath(body.content.content ?? [], setup, body);
  const nodes = block.node.content;
  if (
    body.rawBlocks ||
    !nodes ||
    nodes.length !== body.blocks.length ||
    locked.length !== nodes.length ||
    nodes.some((node, i) => latexVisualNodeSignature(node) !== latexVisualNodeSignature(locked[i]!))
  )
    return null;
  const paragraph = body.blocks[0];
  if (nodes.length !== 1 || !paragraph || paragraph.node.type !== "paragraph") return null;
  const start = block.from + range.from;
  return latexVisualNodeSourceRange(
    { ...paragraph, from: start + paragraph.from, to: start + paragraph.to },
    from - 1,
    to - 1,
    setup,
    1,
  );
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

// Commands that change how TeX reads what follows, and definitions Visual must read in place.
const FOLLOWING_SYNTAX = new Set(
  (
    "catcode obeylines obeyspaces obeycr obeytabs endlinechar everypar def gdef edef xdef let " +
    "newcommand renewcommand providecommand DeclareRobustCommand NewDocumentCommand " +
    "RenewDocumentCommand ProvideDocumentCommand DeclareDocumentCommand newenvironment " +
    "renewenvironment"
  ).split(" "),
);

/**
 * Whether source changes what follows from its top level: a syntax change or a definition
 * standing as a statement. A definition nested anywhere makes its name the document's own
 * everywhere (Rule T); a nested syntax change is placed by Rule U.
 */
function changesFollowingSyntax(source: string): boolean {
  let environments = 0;
  let global = false;
  for (const command of latexSourceCommands(activeLatexSource(source))) {
    if (command.name === "global") {
      global = true;
      continue;
    }
    if (command.depth === 0) {
      if (["begin", "begingroup"].includes(command.name)) environments++;
      if (["end", "endgroup"].includes(command.name)) environments = Math.max(0, environments - 1);
    }
    if (
      FOLLOWING_SYNTAX.has(command.name) &&
      command.depth === 0 &&
      (environments === 0 || (global && !/def|let|command|environment/u.test(command.name)))
    )
      return true;
    global = false;
  }
  return false;
}

// Commands that adapters read directly or that shape what they draw. Redefining one in
// the body keeps today's rule: every later block shows as source.
const VISUAL_STRUCTURE_COMMANDS = new Set(
  (
    "part chapter section subsection subsubsection paragraph subparagraph item begin end " +
    "par newline linebreak maketitle title author date and thanks caption captionof " +
    "subcaption centering noindent indent vspace hspace rule newpage clearpage " +
    "cleardoublepage pagebreak appendix tableofcontents listoffigures listoftables " +
    "bibliography bibliographystyle printbibliography addbibresource bibitem textcolor " +
    "colorbox fcolorbox color protect onecolumn twocolumn addcontentsline footnotemark " +
    "footnotetext multicolumn multirow hline cline toprule midrule bottomrule cmidrule " +
    "arraystretch tabcolsep tabularnewline arraybackslash raggedright raggedleft today " +
    "LaTeX TeX frontmatter mainmatter backmatter pagenumbering pagestyle thispagestyle " +
    "hypersetup newtheorem theoremstyle lstinline mintinline text mathrm mathbf mathit " +
    "mathbb mathcal operatorname displaystyle smallskip medskip bigskip vfill normalfont " +
    "selectfont fontsize linespread setlength setcounter addtocounter stepcounter " +
    "refstepcounter value arabic roman Roman alph Alph fnsymbol State If Else ElsIf EndIf " +
    "For EndFor While EndWhile Require Ensure Return Comment Procedure EndProcedure " +
    "Function EndFunction subfile import subimport"
  ).split(" "),
);
let mathCommandNames: ReadonlySet<string> | undefined;
function visualMathCommandNames(): ReadonlySet<string> {
  return (mathCommandNames ??= new Set(
    MATH_SYMBOLS.flatMap((symbol) => /^\\([A-Za-z]+)/u.exec(symbol.command)?.[1] ?? []),
  ));
}

/** Names whose meaning Visual reads, directly or through what it draws. */
/** Whether a reader has a built-in reading of a command: its tables, patterns and structure. */
function readerKnowsCommand(name: string): boolean {
  return (
    visualInterpretsCommand(name) ||
    Object.hasOwn(algorithmKeywords, name) ||
    Object.entries(algorithmBlockPairs).flat().includes(name) ||
    LATEX_FRONT_MATTER_FIELD_NAMES.has(name)
  );
}

function visualInterpretsCommand(name: string, dimension = false): boolean {
  return (
    VISUAL_STRUCTURE_COMMANDS.has(name) ||
    INLINE_ATOMS.has(name) ||
    SOURCE_ONLY_INLINE_COMMANDS.has(name) ||
    Object.hasOwn(LATEX_INLINE_MARKS, name) ||
    Object.hasOwn(TEXT_SYMBOLS, name) ||
    Object.hasOwn(TEXT_ACCENTS, name) ||
    visualMathCommandNames().has(name) ||
    latexTextDeclarationAt(`\\${name} `) !== null ||
    latexCitationParts(`\\${name}{x}`) !== null ||
    // Counter formats, list labels, fixed names and font defaults shape drawn output.
    /^(?:the|label)[A-Za-z]|(?:name|default|stretch|style|font|sep|skip)$/u.test(name) ||
    (!dimension && /(?:width|height)$/u.test(name))
  );
}

// Commands a replacement may use and still end with its call: arguments, symbols and
// self-contained formatting. Declarations such as `\\bfseries` reach past the call.
const INERT_REPLACEMENT_COMMANDS = new Set(
  (
    "mathbb mathcal mathbf mathrm mathit mathsf mathtt mathfrak mathscr boldsymbol bm " +
    "operatorname ensuremath text mbox xspace ref eqref cref Cref autoref pageref cite " +
    "citep citet url frac dfrac tfrac sqrt left right middle ldots dots cdots vdots ddots " +
    "quad qquad arabic roman Roman alph Alph fnsymbol clearpage cleardoublepage newpage"
  ).split(" "),
);

// Inert commands that read braced arguments, and how many.
const INERT_ARGUMENT_COUNTS: Readonly<Record<string, number>> = {
  ...Object.fromEntries(
    (
      "mathbb mathcal mathbf mathrm mathit mathsf mathtt mathfrak mathscr boldsymbol bm " +
      "operatorname ensuremath text mbox ref eqref cref Cref autoref pageref cite citep " +
      "citet url sqrt arabic roman Roman alph Alph fnsymbol"
    )
      .split(" ")
      .map((name) => [name, 1]),
  ),
  frac: 2,
  textcolor: 2,
  dfrac: 2,
  tfrac: 2,
};

/** A kernel, class or package grammar, unless the document defines the name itself. */
function packageSignature(
  name: string,
  setup: LatexVisualSetup,
  definitions: ReadonlyMap<string, LatexBodyDefinition | null>,
): string | null {
  return definitions.has(name) || preambleLiteralDefinitions(setup).has(name)
    ? null
    : latexCommandSignature(name, signaturePackages(setup));
}

/** Whether the command used at `after` finds the arguments it reads within `masked`. */
function suppliesArguments(
  masked: string,
  after: number,
  name: string,
  setup: LatexVisualSetup,
  definitions: ReadonlyMap<string, LatexBodyDefinition | null>,
): boolean {
  const rest = masked.slice(after).trimStart();
  const signature = packageSignature(name, setup, definitions);
  if (signature !== null) {
    const read = readLatexSignature(masked, after, signature);
    // An optional slot left open at the end would read the text after the call.
    return read !== null && !(read.open.length && !masked.slice(read.end).trim());
  }
  // An accent or a delimiter reads the next token.
  if (Object.hasOwn(TEXT_ACCENTS, name) || ["left", "right", "middle"].includes(name))
    return rest.length > 0;
  const count =
    definitions.get(name)?.args ??
    (Object.hasOwn(LATEX_INLINE_MARKS, name) ? 1 : INERT_ARGUMENT_COUNTS[name]) ??
    preambleLiteralDefinitions(setup).get(name)?.args ??
    0;
  let at = after;
  for (let index = 0; index < count; index++) {
    at += /^\s*/u.exec(masked.slice(at))![0].length;
    if (index === 0 && masked[at] === "[") {
      const close = masked.indexOf("]", at);
      if (close < 0) return false;
      at = close + 1 + /^\s*/u.exec(masked.slice(close + 1))![0].length;
    }
    if (masked[at] !== "{") return false;
    const close = closingBrace(masked, at);
    if (close === null) return false;
    at = close + 1;
  }
  return true;
}

/** Whether a replacement only produces output at its call, with no lasting effect. */
function inertReplacement(
  body: string,
  setup: LatexVisualSetup,
  definitions: ReadonlyMap<string, LatexBodyDefinition | null>,
  seen: Set<string> = new Set(),
): boolean {
  const masked = maskLatexSource(body, { literals: true });
  if ((masked.match(/(?<!\\)\$/gu)?.length ?? 0) % 2) return false;
  for (const use of masked.matchAll(/\\([A-Za-z]+|[^\r\n])/gu)) {
    const name = use[1]!;
    // A command must find its arguments inside the replacement, or it reads the text
    // after the call: `\newcommand{\strong}{\textbf}` makes `\strong{Next}` bold.
    if (!suppliesArguments(masked, use.index + use[0].length, name, setup, definitions))
      return false;
    if (!/^[A-Za-z]/u.test(name)) {
      // Opening display or inline math reaches past the call.
      if ("()[]".includes(name)) return false;
      continue;
    }
    if (definitions.get(name)) continue;
    if (latexTextDeclarationAt(`\\${name} `) !== null) return false;
    if (
      INERT_REPLACEMENT_COMMANDS.has(name) ||
      ((name === "TeX" || name === "LaTeX") &&
        !definitions.has(name) &&
        !preambleLiteralDefinitions(setup).has(name)) ||
      (name === "textcolor" &&
        !definitions.has(name) &&
        !preambleLiteralDefinitions(setup).has(name)) ||
      packageSignature(name, setup, definitions) !== null ||
      Object.hasOwn(LATEX_INLINE_MARKS, name) ||
      Object.hasOwn(TEXT_SYMBOLS, name) ||
      Object.hasOwn(TEXT_ACCENTS, name)
    )
      continue;
    if (
      visualMathCommandNames().has(name) &&
      !/style$|^(?:begin|end|color|over|atop|choose)$/u.test(name)
    )
      continue;
    const macro = preambleLiteralDefinitions(setup).get(name);
    if (macro && !seen.has(name)) {
      seen.add(name);
      if (inertReplacement(macro.body, setup, definitions, seen)) continue;
    }
    return false;
  }
  return true;
}

// The definers and primitives Visual's reader relies on to read declarations literally.
const READER_PRIMITIVES = new Set(
  (
    "def gdef edef xdef let futurelet global long outer protected newcommand renewcommand " +
    "providecommand DeclareRobustCommand NewDocumentCommand RenewDocumentCommand " +
    "ProvideDocumentCommand DeclareDocumentCommand newenvironment renewenvironment catcode " +
    "makeatletter makeatother relax csname endcsname expandafter noexpand string begingroup " +
    "endgroup bgroup egroup input include"
  ).split(" "),
);

// Names Visual reads only for how its own drawing looks or is numbered: printed counters,
// fixed names, list labels, running heads, page styles, bookmark levels, page breaks,
// lengths and fonts.
// Redefining one changes no reading of later source.
const PRESENTATION_NAMES =
  /^(?:the[A-Za-z]+|p@[A-Za-z]+|[A-Za-z]+name|label(?:enum|item)[iv]+|(?:part|chapter|section|subsection|subsubsection)mark|[A-Za-z]*(?:font|stretch|sep|skip|width|height|default)|ps@[A-Za-z]+|toclevel@[A-Za-z]+|@(?:odd|even)(?:head|foot)|@mkboth|clearpage|cleardoublepage|newpage)$/u;

// Kernel internals the built-in commands readers draw are made of: headings, captions, lists,
// titles, footnotes, theorems, citations, contents and printed counters.
const READER_INTERNALS = new Set(
  (
    "@startsection @sect @ssect @xsect @seccntformat @svsec @hangfrom @afterheading " +
    "@makechapterhead @makeschapterhead @chapter @schapter @part @spart @endpart " +
    "@caption @makecaption @float @dblfloat @xfloat fnum@figure fnum@table " +
    "@item @itemlabel @mklab @trivlist @listi @listii @listiii @listiv @listv @listvi " +
    "@maketitle @title @author @date @thanks @footnotetext @makefntext @makefnmark " +
    "@thefnmark @footnotemark @mpfootnotetext @begintheorem @opargbegintheorem @thm " +
    "@xthm @ythm @endtheorem @biblabel @cite @bibitem @lbibitem @starttoc @dottedtocline " +
    "@arabic @roman @Roman @alph @Alph @fnsymbol"
  ).split(" "),
);

// Names whose own words say they count, define, measure or read.
const STATE_WORDS =
  /counter|def|let|global|code|advance|multiply|divide|length|skip|box|toks|csname|expandafter|input|write|group|after/iu;

/** Whether a copy of `original` changes nothing when called: no reader draws it, nor does it change state. */
function quietOriginal(original: string, names: LatexDocumentNames): boolean {
  return !builtInReading(original) && !STATE_WORDS.test(original) && !names.changesState(original);
}

// TeX registers and primitives the kernel's own commands read: redefining one may change any call.
const KERNEL_PRIMITIVES = new Set(
  (
    "count dimen skip muskip toks box setbox hbox vbox vtop advance multiply divide number " +
    "romannumeral the if ifx ifnum ifdim ifcase ifcat else or fi ignorespaces unskip"
  ).split(" "),
);

// A line that starts a run of body definitions or counter changes.
const BODY_STATEMENT_LINE =
  /(?:^|\n)([\t ]*)(?=(?:\\(?:long|protected)\s*)*\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|def|gdef|edef|let|setcounter|addtocounter|stepcounter|refstepcounter|makeatletter)(?![A-Za-z@]))/gu;

/** The meaning `\let` gives a name: a copy of a body definition, nothing, or the command. */
function copiedDefinition(
  name: string,
  copies: string,
  commands: ReadonlyMap<string, LatexBodyDefinition | null>,
): LatexBodyDefinition {
  const original = commands.get(copies);
  return original
    ? { ...original, name }
    : { name, args: 0, body: copies === "relax" ? "" : `\\${copies}` };
}

/**
 * The first run of definitions and counter changes on lines of its own in a block, and the
 * setup with its names opaque; `leaky` names, whose effect Visual cannot bound, end the drawing
 * at their first use. A name the table gives its built-in meaning after the run is restored.
 */
function bodyDefinitionSpan(
  source: string,
  depth: number,
  setup: LatexVisualSetup,
  place: { readonly names: LatexDocumentNames; readonly at: number } | null = null,
): { readonly from: number; readonly to: number; readonly setup: LatexVisualSetup } | null {
  const masked = maskLatexSource(source);
  // With a definer or a primitive redefined, no declaration reads literally.
  for (const name of latexPreambleDefinedNames(setup.math.packages.preamble))
    if (READER_PRIMITIVES.has(name)) return null;
  for (const line of masked.matchAll(BODY_STATEMENT_LINE)) {
    const from = line.index + line[0].length;
    // A definition inside a group or an environment of the block is local to it.
    if (groupDepth(masked, from) !== 0) continue;
    const before = source.slice(0, from).replace(/\s+$/u, "");
    // Earlier syntax changes, or a paragraph the definition sits inside, keep today's rule.
    if (
      before &&
      (changesFollowingSyntax(before) || classifyBlock(before, depth, setup)?.type === "paragraph")
    )
      return null;
    const run = latexBodyStatementRun(masked, from);
    if (!run || !/^[\t ]*(?:\r?\n|$)/u.test(masked.slice(run.end))) return null;
    const span = { from: from - (line[1]?.length ?? 0), to: run.end };
    if (run.statements.every((statement) => statement.name === null)) return { ...span, setup };
    const commands = new Map(setup.opaque?.commands);
    const leaky = new Set(setup.opaque?.leaky);
    const styled = new Map(setup.opaque?.styled);
    for (const {
      name,
      definition,
      copies,
      replacement,
      created,
      counterSnapshot,
      dimension,
    } of run.statements) {
      if (name === null) continue;
      styled.delete(name);
      if (
        counterSnapshot &&
        (!place ||
          ["arabic", "@arabic", "number", "c@" + counterSnapshot].some(
            (key) => commands.has(key) || place.names.names.has(key),
          ))
      )
        return null;
      if (place?.names.meaning(name, place.at + span.to).kind === "builtin") {
        commands.delete(name);
        leaky.delete(name);
        continue;
      }
      // Creating a name a reader knows is an error in TeX, and a changed primitive or internal
      // of the drawn commands changes every later reading: what follows is not read.
      if (
        READER_PRIMITIVES.has(name) ||
        KERNEL_PRIMITIVES.has(name) ||
        READER_INTERNALS.has(name) ||
        name === "par" ||
        (created && visualInterpretsCommand(name, dimension))
      )
        return null;
      const presentation = PRESENTATION_NAMES.test(name);
      if (counterSnapshot) {
        commands.set(name, null);
        leaky.delete(name);
        continue;
      }
      if (copies !== undefined && commands.get(copies) === null) {
        commands.set(name, null);
        if (leaky.has(copies)) leaky.add(name);
        else leaky.delete(name);
        continue;
      }
      const meaning =
        definition ?? (copies === undefined ? null : copiedDefinition(name, copies, commands));
      if (meaning && inertReplacement(meaning.body, setup, commands)) {
        commands.set(name, meaning);
        leaky.delete(name);
        continue;
      }
      commands.set(name, null);
      // Definitions inside the replacement only make names the document's own; a replacement
      // that otherwise changes nothing, or is held whole in pictures or boxes, ends at its call.
      const runs = latexWithoutNamedDefinitions(
        definition?.body ?? replacement ?? `\\${copies ?? "relax"}`,
      );
      if (
        (!presentation &&
          definition?.args === 0 &&
          (inertReplacement(runs, setup, commands) || boundedReplacement(runs, setup, commands))) ||
        (copies !== undefined && !!place && quietOriginal(copies, place.names))
      )
        leaky.delete(name);
      else {
        leaky.add(name);
        if (definition?.args === 0 && !presentation) styled.set(name, definition.body);
      }
    }
    // A macro reads what its names mean when it is called: one that refers to a changed
    // name, its arguments or delimiters included, is read again.
    for (let changed = true; changed;) {
      changed = false;
      for (const [name, meaning] of commands)
        if (meaning && !inertReplacement(meaning.body, setup, commands)) {
          commands.set(name, null);
          leaky.add(name);
          changed = true;
        }
    }
    // A preamble macro that expands to an opaque name no longer has a known expansion, and
    // one that expands to a leaky name may change what follows its call.
    const literal = preambleLiteralDefinitions(setup);
    const macros = [
      ...Object.entries(setup.math.macros).map(([name, macro]) => [name, macro.def] as const),
      ...[...literal].flatMap(([name, macro]) => (macro ? [[name, macro.body] as const] : [])),
    ];
    for (let changed = true; changed;) {
      changed = false;
      for (const [name, body] of macros) {
        const uses = latexCommands(body).map((use) => use[1]!);
        if (!commands.has(name) && uses.some((use) => commands.has(use))) {
          commands.set(name, null);
          changed = true;
        }
        if (!leaky.has(name) && uses.some((use) => leaky.has(use))) {
          leaky.add(name);
          changed = true;
        }
      }
    }
    // A preamble definition Visual cannot read may call a leaky name anywhere.
    for (const use of latexCommands(activeLatexSource(setup.math.packages.preamble)))
      if (leaky.has(use[1]!) && !PRESENTATION_NAMES.test(use[1]!) && !literal.has(use[1]!))
        return null;
    return { ...span, setup: { ...setup, opaque: { commands, leaky, styled } } };
  }
  return null;
}

const BOXES =
  "raisebox|mbox|makebox|fbox|framebox|parbox|textcolor|colorbox|fcolorbox|includegraphics|scalebox|resizebox|rotatebox";
const BOX_COMMAND = new RegExp(String.raw`^\\(?:${BOXES})\*?(?![A-Za-z@])`, "u");
// The built-ins a bounded replacement may call: boxes, pictures and what draws inside them.
const BOUNDED_CALLS = new Set([
  ...BOXES.split("|"),
  ..."begin end tikzpicture endtikzpicture pgfpicture endpgfpicture draw node fill filldraw path coordinate".split(
    " ",
  ),
]);

/**
 * Whether a replacement is only pictures, boxes and brace groups, TeX groups that end at the
 * call, calling only built-ins no definition in the document has changed.
 */
function boundedReplacement(
  body: string,
  setup: LatexVisualSetup,
  commands: ReadonlyMap<string, LatexBodyDefinition | null>,
): boolean {
  const defined = latexPreambleDefinedNames(setup.math.packages.preamble);
  const builtIn = (name: string | null) =>
    name !== null && BOUNDED_CALLS.has(name) && !commands.has(name) && !defined.has(name);
  if (!calledNames(body).every(builtIn)) return false;
  const masked = maskLatexSource(body);
  for (let at = 0; ;) {
    at += /^\s*/u.exec(masked.slice(at))![0].length;
    if (at >= masked.length) return true;
    const rest = masked.slice(at);
    if (/^\\begin\{(?:tikzpicture|pgfpicture)\}/u.test(rest)) {
      const end = matchingEnvironmentEnd(masked, at);
      if (end === null) return false;
      at = end;
    } else if (rest[0] === "{") {
      const group = latexSourceArgument(masked, at);
      if (!group) return false;
      at = group.end;
    } else {
      const box = BOX_COMMAND.exec(rest);
      if (!box) return false;
      at += box[0].length;
      for (
        let argument = latexSourceArgument(masked, at, "[", "]") ?? latexSourceArgument(masked, at);
        argument;
        argument = latexSourceArgument(masked, at, "[", "]") ?? latexSourceArgument(masked, at)
      )
        at = argument.end;
    }
  }
}

// An input the project did not expand may call any name.
const UNREAD_INPUT =
  /^(?:(?:sub)?(?:input|include|import)(?:from)?|subfile(?:include)?|InputIfFileExists|@@?input|@iinput)$/u;
const mayCallAny = (name: string | null) => name === null || UNREAD_INPUT.test(name);

/** How many groups and environments are open at `to` in comment-masked source. */
function groupDepth(masked: string, to: number): number {
  let depth = 0;
  for (const token of masked
    .slice(0, to)
    .matchAll(/\\(begin|begingroup|bgroup|end|endgroup|egroup)(?![A-Za-z@])|\\[\s\S]|[{}]/gu)) {
    const name = token[1] ?? "";
    if (token[0] === "{" || ["begin", "begingroup", "bgroup"].includes(name)) depth++;
    else if (token[0] === "}" || ["end", "endgroup", "egroup"].includes(name)) depth--;
  }
  return depth;
}

/** Whether active source uses a body definition whose effect Visual cannot bound. */
function usesLeakyName(source: string, setup: LatexVisualSetup): boolean {
  const leaky = setup.opaque?.leaky;
  if (!leaky?.size) return false;
  // The kernel typesets title metadata inside a group. A font switch in a
  // title can escape the replacement, but not that group. Keep the metadata
  // opaque and require a fresh proof with the definitions at this call.
  const field = /^\\(title|author|date)\s*\{\s*\\([A-Za-z]+)\s*\}\s*$/u.exec(source);
  if (field && setup.opaque?.styled?.size) {
    const commands = setup.opaque.commands;
    const replacement = setup.opaque.styled.get(field[2]!);
    const defined = latexPreambleDefinedNames(setup.math.packages.preamble);
    const builtin = (name: string) => !commands.has(name) && !defined.has(name);
    if (replacement && builtin(field[1]!)) {
      const plain = replacement.replace(
        /\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|bfseries|itshape|rmfamily|sffamily)(?![A-Za-z@])/gu,
        (call, name: string) => (builtin(name) ? " " : call),
      );
      if (plain !== replacement && inertReplacement(plain, setup, commands)) return false;
    }
  }
  return calledNames(source).some((name) => mayCallAny(name) || leaky.has(name!));
}

/**
 * The commands active source runs: control words, the commands `\begin` and `\end` run
 * for an environment, and names built with `\csname` or `\@nameuse`; null for one Visual cannot read.
 */
function calledNames(source: string): (string | null)[] {
  const masked = maskLatexSource(source, { literals: true });
  return [
    ...latexCommands(source).map((use) => use[1]!),
    ...Array.from(masked.matchAll(/\\(begin|end)\s*\{([^{}]*)\}/gu), (use) =>
      use[1] === "end" ? `end${use[2]!.trim()}` : use[2]!.trim(),
    ),
    ...Array.from(
      masked.matchAll(
        /\\(?:(?:if)?csname(?![A-Za-z@])([\s\S]*?)(?:\\endcsname|$)|(?:@nameuse|@namedef|@ifundefined|csuse|csdef|csgdef|cslet|ifcsdef|ifcsundef)(?![A-Za-z@])\s*(?:\{([^{}]*)\})?)/gu,
      ),
      (use) => {
        const name = use[1] ?? use[2] ?? "";
        return /^\s*[A-Za-z@]+\s*$/u.test(name) ? name.trim() : null;
      },
    ),
  ];
}

/** Exact source pieces in document order. */
function sourcePieceRaws(node: JSONContent): string[] {
  return node.type === "latexInlineCommand" && node.attrs?.name === LATEX_SOURCE_PIECE
    ? [String(node.attrs.raw ?? "")]
    : (node.content ?? []).flatMap(sourcePieceRaws);
}

/** Whether every opaque name `source` uses lies inside one of the node's source pieces. */
function opaqueUsesInPieces(source: string, node: JSONContent, setup: LatexVisualSetup): boolean {
  let rest = maskLatexSource(source, { literals: true });
  let cursor = 0;
  for (const raw of sourcePieceRaws(node)) {
    const at = rest.indexOf(raw, cursor);
    if (at < 0) return false;
    rest = rest.slice(0, at) + " ".repeat(raw.length) + rest.slice(at + raw.length);
    cursor = at + raw.length;
  }
  return !usesOpaqueName(rest, setup);
}

// Math environments: their formulas are the math reader's, kept as written.
const MATH_TEXT =
  /\\begin\s*\{((?:equation|align|alignat|flalign|gather|multline|eqnarray|displaymath|math)\*?)\}([\s\S]*?)\\end\s*\{\1\}|\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<!\\)\$(?:\\.|[^$\\])*\$/gu;

/** Calls in masked source: control words, environments begun and ended, literal built names. */
function namedCalls(
  masked: string,
  drawn: (name: string) => boolean,
): { readonly name: string; readonly at: number; readonly environment?: true }[] {
  // A command is checked where a reader may draw it; an environment always, its begin and end
  // commands run by every container reader.
  const commands = [
    ...Array.from(masked.matchAll(/\\([A-Za-z@]+)/gu), (call) => [call[1]!, call.index] as const),
    ...Array.from(
      masked.matchAll(
        /\\(?:csname(?![A-Za-z@])\s*([A-Za-z@]+)\s*\\endcsname|(?:UseName|use:c|@nameuse|csuse)(?![A-Za-z@:_])\s*\{\s*([A-Za-z@]+)\s*\})/gu,
      ),
      (call) => [(call[1] ?? call[2])!, call.index] as const,
    ),
  ];
  return [
    ...commands.filter(([name]) => drawn(name)).map(([name, at]) => ({ name, at })),
    ...Array.from(masked.matchAll(/\\(begin|end)\s*\{([^{}]*)\}/gu), (call) => ({
      name: `${call[1] === "end" ? "end" : ""}${call[2]!.trim()}`,
      at: call.index,
      environment: true as const,
    })),
  ];
}

/** Source with comments and literal text masked, keeping the names literal environments call. */
function callMask(raw: string): string {
  let masked = maskLatexSource(raw, { literals: true });
  for (const head of maskLatexSource(raw).matchAll(/\\(?:begin|end)\s*\{([^{}]*)\}/gu)) {
    const end = head.index + head[0].length;
    if (
      LATEX_LITERAL_BLOCK_ENVIRONMENTS.has(head[1]!.trim()) &&
      !masked.slice(head.index, end).trim()
    )
      masked = masked.slice(0, head.index) + head[0] + masked.slice(end);
  }
  return masked;
}

/**
 * The block's masked source without what its node keeps as written, or draws from the
 * document's own proved definition: source pieces, raw blocks, formulas, definitions, and the
 * document's macros, headings and environments.
 */
function unaccountedSource(
  raw: string,
  node: JSONContent,
  proved: (name: string, at: number, literal?: string) => boolean,
  forwardsHeading: (name: string, short?: boolean) => boolean,
): string {
  // Formulas are drawn by the math reader with the document's macros, and kept as written.
  let masked = callMask(raw).replace(MATH_TEXT, (math, environment?: string) => {
    if (!environment) return " ".repeat(math.length);
    const open = /^\\begin\s*\{[^{}]*\}/u.exec(math)![0];
    const close = /\\end\s*\{[^{}]*\}$/u.exec(math)![0];
    return open + " ".repeat(math.length - open.length - close.length) + close;
  });
  let cursor = 0;
  const blank = (text: string, keep?: (at: number) => boolean) => {
    const at = text ? raw.indexOf(text, cursor) : -1;
    if (at < 0 || (keep && !keep(at))) return;
    masked = masked.slice(0, at) + " ".repeat(text.length) + masked.slice(at + text.length);
    cursor = at + text.length;
  };
  const visit = (item: JSONContent) => {
    const attrs = item.attrs ?? {};
    const name = String(attrs.name ?? "");
    const itemRaw = String(attrs.raw ?? "");
    if (
      item.type === "heading" &&
      typeof attrs.latexCommand === "string" &&
      forwardsHeading(
        attrs.latexCommand,
        !!latexHeadingSource(String(attrs.latexSource ?? ""))?.shortTitle,
      )
    ) {
      blank(
        "\\" + attrs.latexCommand,
        (at) => !/[A-Za-z@]/u.test(raw[at + attrs.latexCommand.length + 1] ?? ""),
      );
    }
    if (item.type === "latexInlineCommand" && name === LATEX_SOURCE_PIECE) return blank(itemRaw);
    if (item.type === "latexInlineCommand" && name === "proseMacro") {
      const call = LATEX_CONTROL_WORD.exec(itemRaw)?.[1] ?? "";
      const literal =
        itemRaw.trimEnd() === `\\${call}` && typeof attrs.linkText === "string"
          ? attrs.linkText
          : undefined;
      return blank(itemRaw, (at) => proved(call, at, literal));
    }
    if (item.type === "latexRawBlock" || isLatexBodyDefinition(item)) return blank(itemRaw);
    // A caption Visual cannot draw is shown as written, unless the image was read from it.
    const meta = attrs.sourceMeta as { captionLocked?: boolean; includeFrom?: number } | undefined;
    const caption = String(attrs.caption ?? "");
    const captionAt = itemRaw.indexOf(caption);
    const include = meta?.includeFrom ?? -1;
    if (meta?.captionLocked && !(include >= captionAt && include < captionAt + caption.length))
      blank(caption);
    const layout = attrs.layout as { kind?: string; environment?: string } | undefined;
    const head = /^\s*\\([A-Za-z@]+)/u.exec(raw.slice(cursor));
    if (item.type === "latexScientific" && layout?.kind === "macroHeading" && head)
      blank(`\\${head[1]!}`, (at) => proved(head[1]!, at));
    const opening = /^\s*\\begin\s*\{([^{}]+)\}/u.exec(raw.slice(cursor));
    const environment = layout?.kind === "environment" ? opening?.[1]?.trim() : undefined;
    if (environment) blank(opening![0].trim(), (at) => proved(environment, at));
    for (const child of item.content ?? []) visit(child);
    if (environment) blank(`\\end{${environment}}`, (at) => proved(`end${environment}`, at));
  };
  visit(node);
  return masked;
}

/**
 * Whether a block reads a name with a meaning Visual has not proved: one the document may
 * define, called outside what `node` keeps as written, with a meaning at the call other than
 * the built-in one (Rule T). `block` is the block's body offset, null where it is not known.
 */
function readsUnprovedName(raw: string, node: JSONContent | null, block: number | null): boolean {
  const names = latexDocumentNamesInForce();
  if (!names) return false;
  const meaning = (name: string, at: number) =>
    names.meaning(name, block === null ? null : block + at, raw);
  const proved = (name: string, at: number, literal?: string) => {
    const current = meaning(name, at);
    if (current.kind !== "defined") return false;
    if (names.count(name) === 1) return true;
    // A later statement may replace a label. Keep an earlier preview only when it shows
    // exactly the literal text of the zero-argument definition in force at this call.
    return (
      current.definition?.args === 0 &&
      current.definition.body === literal &&
      !/[\\{}#$%&^_~\r\n]/u.test(literal)
    );
  };
  const masked = node ? unaccountedSource(raw, node, proved, names.forwardsHeading) : callMask(raw);
  // A name only ever created by the document has no built-in meaning for a reader to assume.
  // A reader draws a name from its built-in reading or from the document's lasting definition.
  const drawn = (name: string) => readerKnowsCommand(name) || names.names.has(name);
  // One definition in force is the meaning of a name it creates, or of a command no reader
  // or kernel reads as its own; every environment has a container reader.
  const unproved = namedCalls(masked, drawn).filter((call) => {
    if (
      call.environment &&
      call.name === "figure" &&
      (node?.attrs?.kind === "figure" || node?.attrs?.sourceMeta?.pairedImages) &&
      names.forwardsFigure()
    )
      return false;
    const found = meaning(call.name, call.at);
    return (
      found.kind === "unknown" ||
      (found.kind === "defined" &&
        !(
          (found.created || (!call.environment && !builtInReading(call.name))) &&
          names.count(call.name) === 1
        ))
    );
  });
  if (!unproved.length) return false;
  // A definition in the block names what it defines and stores text it does not run there.
  const spans = latexDefinitionSpans(masked);
  return unproved.some((call) => !spans.some(([from, to]) => from <= call.at && call.at < to));
}

/** Whether a reader or the kernel gives `name` a meaning of its own. */
function builtInReading(name: string): boolean {
  return (
    readerKnowsCommand(name) ||
    READER_PRIMITIVES.has(name) ||
    KERNEL_PRIMITIVES.has(name) ||
    READER_INTERNALS.has(name)
  );
}

/** Whether active source (not comments or literal text) mentions an opaque name. */
function usesOpaqueName(source: string, setup: LatexVisualSetup): boolean {
  const commands = setup.opaque?.commands;
  return (
    !!commands?.size && calledNames(source).some((name) => name === null || commands.has(name))
  );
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

function classifyBlock(
  source: string,
  depth: number,
  setup = visualSetup(source),
): JSONContent | null {
  if (/^\\par(?:\{\})?$/u.test(source.trim())) return { type: "paragraph", content: [] };
  const length = /^\\(vspace\*?|rule)\s*/u.exec(source);
  if (length) {
    const first = latexSourceArgument(source, length[0].length);
    const second = first && length[1] === "rule" ? latexSourceArgument(source, first.end) : null;
    const end = second?.end ?? first?.end;
    const width = first && latexLayoutLength(first.value),
      height = second && latexLayoutLength(second.value);
    if (end && !source.slice(end).trim() && width && (length[1] !== "rule" || height))
      return {
        type: "latexRichPreview",
        attrs: {
          kind: length[1] === "rule" ? "rule" : "spacing",
          environment: "vspace",
          raw: source,
          editable: true,
          sourceMeta: length[1] === "rule" ? { width, height } : { height: width },
        },
      };
  }
  if (/^\\(?:onecolumn|twocolumn)\s*$/u.test(source))
    return { type: "latexRichPreview", attrs: { kind: "columnMode", raw: source, editable: true } };
  const spacing = latexLayoutSpacing(source);
  if (spacing)
    return {
      type: "latexRichPreview",
      attrs: { kind: "spacing", environment: spacing, raw: source, editable: true },
    };
  const switchEnd = latexBlockSwitchEnd(source);
  if (switchEnd !== null && !withoutVisualComments(source.slice(switchEnd)).trim())
    return latexBlockSwitchNode(source);
  return (
    centeredTablePreview(source, setup) ??
    parseLatexBeamerBlock(source, depth, setup.beamer, beamerHooks(depth, setup, null)) ??
    parsePageLayoutStructure(source, depth, setup) ??
    parseScientificStructure(source, depth, setup) ??
    parseHeading(source) ??
    parseList(source, depth, setup) ??
    (() => {
      if (depth > 32 || !source.startsWith("\\begin{quote}") || !source.endsWith("\\end{quote}"))
        return null;
      const inner = projectLatexVisualDocument(source.slice(13, -11), depth + 1, setup);
      return inner.rawBlocks === 0
        ? { type: "blockquote", content: inner.content.content ?? [] }
        : null;
    })() ??
    parseDisplayMath(source) ??
    (() => {
      const trimmed = source.trim();
      const prefix = /^\\noindent\b\s*/u.exec(trimmed);
      const content = parseInline(prefix ? trimmed.slice(prefix[0].length) : trimmed, setup);
      return content === null
        ? null
        : { type: "paragraph", ...(prefix ? { attrs: { latexNoIndent: true } } : {}), content };
    })()
  );
}

// The document's own text, read once for a whole projection: its setup's preamble and its body;
// where the projection's source starts in it, and the place of the block being read.
let documentOwn: {
  readonly source: string;
  readonly text: () => string;
  readonly offset: number;
  place: number;
  declarations?: readonly number[];
  readonly cuts: Map<number, string>;
} | null = null;

// The statements that can declare a name. One Visual does not list here leaves a later block
// with the cut of an earlier one: the name then reads as not proved there, never as declared.
const OWN_DECLARATION =
  /\\(?:newif|let|[gex]?def|(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)(?:Document|Expandable)Command|(?:re)?newenvironment|(?:New|Renew|Provide|Declare)DocumentEnvironment|newbool|providebool|newtoggle|providetoggle)(?![A-Za-z@])/gu;

/**
 * The own text as the block at `from` in the projected source sees it: before it, the text up
 * to the block; cut once for each count of declarations before, so a block after no new
 * declaration reads what the one before it read.
 */
function ownTextAt(from: number): LatexOwnText {
  const own = documentOwn!;
  const before = () => {
    const text = own.text();
    const at = Math.max(0, Math.min(text.length, own.offset + from));
    own.declarations ??= Array.from(text.matchAll(OWN_DECLARATION), (match) => match.index);
    let count = 0;
    for (let high = own.declarations.length; count < high;) {
      const middle = (count + high) >> 1;
      if (own.declarations[middle]! < at) count = middle + 1;
      else high = middle;
    }
    let cut = own.cuts.get(count);
    if (cut === undefined) own.cuts.set(count, (cut = text.slice(0, at)));
    return cut;
  };
  return { before, all: own.text };
}

/** The text that says which names the document declares itself, as the block read now sees it. */
function ownText(setup: LatexVisualSetup, source: string): LatexOwnText {
  return documentOwn
    ? ownTextAt(documentOwn.place)
    : latexOwnTextOf(() => `${setup.math.packages.preamble}\n${source}`);
}

export function projectLatexVisualDocument(
  source: string,
  depth = 0,
  root: string | LatexVisualSetup = source,
): LatexVisualDocument {
  const setup = typeof root === "string" ? visualSetup(root) : root;
  if (documentOwn) return projectWithSettings(source, depth, root, setup);
  let text: string | undefined;
  const preamble = setup.math.packages.preamble;
  const body = literalSettingsBody(source, typeof root === "string" ? root : null);
  // The projected source's own part of that body, and where it starts in the source.
  const end = latexPreambleEnd(source);
  const sliced = root === source || end < source.length;
  const part = sliced ? source.length - end : source.length;
  documentOwn = {
    source,
    text: () => (text ??= `${preamble}\n${maskLatexSource(body, { literals: true })}`),
    offset: preamble.length + 1 + body.length - part - (sliced ? end : 0),
    place: sliced ? end : 0,
    cuts: new Map(),
  };
  try {
    return projectWithSettings(source, depth, root, setup);
  } finally {
    documentOwn = null;
  }
}

/** A restored ScientTeX tree owns only parsed blocks. Rebuild the setup
 * from the current inputs, including Maps, Sets and fragment semantics. */
export function bindCompiledLatexBlocks(
  source: string,
  root: string,
  blocks: LatexVisualSourceBlock[],
): LatexVisualDocument {
  const setup = visualSetup(root);
  return documentFromBlocks(
    source,
    root === source && !latexDocumentBoundary(source)
      ? { ...setup, standaloneFragment: true }
      : setup,
    blocks,
  );
}

function projectWithSettings(
  source: string,
  depth: number,
  root: string | LatexVisualSetup,
  setup: LatexVisualSetup,
): LatexVisualDocument {
  return withLatexBeamerSetup(setup.beamer, () =>
    withDocumentDefinitions(source, setup, (boundary) =>
      withLatexLiteralSettings(
        setup.math.packages.preamble,
        literalSettingsBody(source, typeof root === "string" ? root : null),
        () => projectWithSetup(source, depth, setup, root === source, boundary),
        root === source ? { source, offset: latexPreambleEnd(source) } : undefined,
      ),
    ),
  );
}

/**
 * The text whose code settings count wherever they stand: the document's body, and for a
 * fragment read with another file's preamble, that file's body and the whole fragment.
 */
function literalSettingsBody(source: string, root: string | null) {
  const end = latexPreambleEnd(source);
  if (root === source) return source.slice(end);
  const own = end < source.length ? source.slice(end) : source;
  return root === null ? own : `${root.slice(latexPreambleEnd(root))}\n${own}`;
}

function projectWithSetup(
  source: string,
  depth: number,
  setup: LatexVisualSetup,
  ownSetup: boolean,
  boundary: DocumentBoundary,
): LatexVisualDocument {
  const expansion = depth === 0 ? expandLatexDocumentLoop(source, setup.math.macros) : null;
  if (expansion) {
    const expandedSource =
      source.slice(0, expansion.from) + expansion.expanded + source.slice(expansion.to);
    const virtual = projectLatexVisualDocument(expandedSource, 0, setup);
    const generatedBlocks = virtual.blocks.filter(
      (block) =>
        block.from < expansion.from + expansion.expanded.length && block.to > expansion.from,
    );
    // Do not expose a partly expanded program or writable virtual source fallbacks.
    if (
      !virtual.generated &&
      generatedBlocks.length > 0 &&
      generatedBlocks.every((block) => block.editable)
    )
      return {
        ...virtual,
        source,
        generated: { expansion, virtual },
        blocks: virtual.blocks.map((block) => {
          const range = documentLoopSourceRange(expansion, block.from, block.to);
          return { ...block, ...range, source: source.slice(range.from, range.to) };
        }),
      };
  }
  const bodyFrom = boundary?.bodyFrom ?? 0;
  let body = source.slice(bodyFrom, boundary?.bodyTo);
  const blocks: LatexVisualSourceBlock[] = [];
  const manualContents: { from: number; level: number; number: string; title: string }[] = [];
  // The meanings of the document's own names by place, when they were read from this body.
  const names = latexDocumentNamesInForce();
  // Effects the text cannot name stop drawing where they are set up or first used (Rule U).
  // For a standalone chapter, visualSetup scans the entire fragment for declarations.
  // Its body still runs only once. A later input cannot affect prose before it.
  if (ownSetup && !boundary) setup = { ...setup, standaloneFragment: true };
  const preamble = setup.standaloneFragment ? "" : setup.math.packages.preamble;
  const unread = depth === 0 ? latexUnreadEffects(preamble, body) : null;
  let dynamicSyntax =
    !!unread?.preamble ||
    (bodyFrom > 0 &&
      /\\catcode\b/u.test(withoutVisualComments(source.slice(0, bodyFrom))) &&
      maskLatexSource(source.slice(0, boundary?.from)) !== maskLatexSource(preamble));
  // Body definitions extend this copy; the returned setup stays the preamble's.
  let blockSetup: LatexVisualSetup = unread?.firstUse.size
    ? {
        ...setup,
        opaque: {
          commands: setup.opaque?.commands ?? new Map(),
          leaky: new Set([...(setup.opaque?.leaky ?? []), ...unread.firstUse]),
        },
      }
    : setup;
  // The names are the same for every block. Nested fragments can evict
  // this large body from the small shared name cache during a single read.
  const blockNames = documentOwnNames(body, setup);
  let cursor = 0;
  while (cursor < body.length) {
    const whitespace = /^\s+/u.exec(body.slice(cursor));
    if (whitespace) cursor += whitespace[0].length;
    if (cursor >= body.length) break;
    if (body[cursor] === "%") {
      cursor = commentEnd(body, cursor);
      continue;
    }
    // The block read now is where the document's own text is cut for what TeX read before it.
    if (depth === 0 && documentOwn?.source === source) documentOwn.place = bodyFrom + cursor;
    // Nested structures must retain commands in their own serialization path.
    const entry = dynamicSyntax || depth > 0 ? null : contentsEntry(body, cursor);
    // An entry whose command the document may define is the block check's, not the contents'.
    if (
      entry &&
      !readsUnprovedName(body.slice(cursor, entry.end), null, names?.body === body ? cursor : null)
    ) {
      manualContents.push({
        from: bodyFrom + cursor,
        level: entry.level,
        number: "",
        title: entry.display,
      });
      cursor = entry.end;
      continue;
    }
    let conditional =
      depth === 0 &&
      !dynamicSyntax &&
      boundary?.bodyTo === source.length &&
      body.startsWith("\\if", cursor)
        ? isolatedConditionalEnd(body.slice(cursor), blockNames)
        : null;
    if (conditional !== null) {
      // The skipped branch left the original scanner at the wrong brace
      // depth. Resume at depth zero and bound even a paragraph that runs
      // directly into the terminator. Comments and literals cannot end it.
      const start = cursor + conditional;
      const opener = "\\begin{document}";
      const suffix = opener + body.slice(start);
      const end = latexDocumentBoundary(suffix)?.bodyTo;
      if (end === undefined || end === suffix.length) conditional = null;
      else body = body.slice(0, start + end - opener.length);
    }
    let relativeEnd =
      conditional === null ? nextBlockEnd(body, cursor, setup, blockNames) : cursor + conditional;
    // A run of definitions holds together even where one of its lines, such as `\clearpage`,
    // would end a block.
    if (
      !dynamicSyntax &&
      depth === 0 &&
      body.slice(cursor, cursor + 256).search(BODY_STATEMENT_LINE) === 0
    ) {
      const run = latexBodyStatementRun(maskLatexSource(body.slice(cursor, cursor + 65_536)));
      if (run) relativeEnd = Math.max(relativeEnd, cursor + run.end);
    }
    let rawEnd = Math.max(cursor + 1, relativeEnd);
    let raw = body.slice(cursor, rawEnd).replace(/[\r\n]+$/u, "");
    if (!dynamicSyntax && unread?.stops.some((stop) => stop < rawEnd)) dynamicSyntax = true;
    const from = bodyFrom + cursor;
    let to = from + raw.length;
    // A paragraph terminator after content does not itself produce an empty
    // paragraph in TeX. Keep it in the source gap, while retaining isolated
    // empty paragraphs (including those inserted by Enter) as editable nodes.
    const previous = blocks.at(-1);
    if (
      /^\\par(?:\{\})?$/u.test(raw.trim()) &&
      previous &&
      !/^\\par(?:\{\})?$/u.test(previous.source.trim()) &&
      /^[\t ]*(?:\r?\n[\t ]*)?$/u.test(source.slice(previous.to, from))
    ) {
      cursor = rawEnd;
      continue;
    }
    const id = sourceId(blocks.length);
    // A switch heading a block that would make the rest of the document source-only, such as a
    // declaration running to the end, stays a protected piece; what follows opens on its own.
    const keepSwitch = (end: number) => {
      const piece = raw.slice(0, end);
      blocks.push({
        id,
        from,
        to: from + piece.length,
        node: withSourceId(latexBlockSwitchNode(piece), id),
        source: piece,
        editable: true,
      });
      cursor += end;
    };
    // A use of a body definition whose effect Visual cannot bound changes what follows it;
    // a definition that copies or mentions the name does not run it.
    const statements =
      raw.search(BODY_STATEMENT_LINE) === 0
        ? (latexBodyStatementRun(maskLatexSource(raw))?.end ?? 0)
        : 0;
    if (!dynamicSyntax && usesLeakyName(raw.slice(statements), blockSetup)) dynamicSyntax = true;
    // A leading declaration would hold the rest of the paper or a container, title and headings
    // too, as one group whose edits cannot be read back; it stays a piece before ordinary blocks.
    // A shape stays a group: drawn upright, the text around \emph would invert its emphasis.
    const leadingStyle =
      !dynamicSyntax && rawEnd >= body.length ? latexContentDeclarations(raw).style : {};
    const layoutEnd =
      Object.keys(leadingStyle).length > 0 && !("fontStyle" in leadingStyle)
        ? latexBlockSwitchEnd(raw)
        : null;
    if (
      layoutEnd !== null &&
      /\\(?:maketitle|part|chapter|section|subsection|subsubsection)(?![A-Za-z@])/u.test(
        withoutVisualComments(raw.slice(layoutEnd)),
      )
    ) {
      keepSwitch(layoutEnd);
      continue;
    }
    if (!dynamicSyntax && changesFollowingSyntax(raw)) {
      const leadingSwitch = latexDeclarationSwitchEnd(raw);
      if (leadingSwitch !== null && !changesFollowingSyntax(raw.slice(0, leadingSwitch))) {
        keepSwitch(leadingSwitch);
        continue;
      }
    }
    const redeclared = dynamicSyntax ? null : latexRedeclaredSwitchEnd(raw);
    if (redeclared !== null) {
      keepSwitch(redeclared);
      continue;
    }
    const followingSyntax = !dynamicSyntax && changesFollowingSyntax(raw);
    if (
      followingSyntax ||
      (!dynamicSyntax && depth === 0 && raw.search(BODY_STATEMENT_LINE) >= 0)
    ) {
      // Nested bodies keep today's rule: their container falls back whole.
      const definition =
        depth === 0
          ? bodyDefinitionSpan(
              raw,
              depth,
              blockSetup,
              names?.body === body ? { names, at: cursor } : null,
            )
          : null;
      if (definition?.from === 0) {
        const span = raw.slice(0, definition.to);
        blockSetup = definition.setup;
        blocks.push({
          id,
          from,
          to: from + span.length,
          source: span,
          editable: true,
          node: withSourceId(
            {
              type: "latexRichPreview",
              attrs: {
                kind: "documentCommand",
                environment: "definition",
                raw: span,
                body: "",
                editable: true,
              },
            },
            id,
          ),
        });
        cursor += definition.to;
        continue;
      }
      if (definition) {
        // Lines before the definition form their own block; the definition comes next.
        raw = raw.slice(0, definition.from).replace(/\s+$/u, "");
        to = from + raw.length;
        rawEnd = cursor + raw.length;
      } else if (followingSyntax) dynamicSyntax = true;
    }
    // Code settings in the body count for this block's code up to its end.
    const atPlace = <T>(read: () => T) => withLatexLiteralPlace(source, to, read);
    let classified =
      dynamicSyntax || conditional !== null
        ? null
        : atPlace(() => classifyBlock(raw, depth, blockSetup));
    if (
      classified?.type === "latexDisplayMath" &&
      unsupportedMathOption(raw, blockSetup.math.macros)
    )
      classified = {
        ...classified,
        attrs: { ...classified.attrs, locked: true, lockedSource: raw },
      };
    if (classified?.type === "latexDisplayMath" && containsMathDrawing(raw, blockSetup))
      classified = { type: "paragraph", content: [sourcePieceNode(raw, "", "", [])] };
    // A use of a body definition stays only inside an exact source piece; a name the
    // document overrides only there or drawn by its own definition, never by a built-in reader.
    let opaqueUse =
      !dynamicSyntax &&
      usesOpaqueName(raw, blockSetup) &&
      !(classified?.type === "paragraph" && opaqueUsesInPieces(raw, classified, blockSetup));
    // No reader draws a name the document may define from its built-in meaning (Rule T).
    const place = names?.body === body ? cursor : null;
    if (!opaqueUse && classified && readsUnprovedName(raw, classified, place)) opaqueUse = true;
    if (opaqueUse) classified = null;
    const supportedColors = (node: JSONContent): boolean =>
      (node.marks ?? []).every(
        (mark) =>
          !["latexColor", "latexBackground"].includes(mark.type) ||
          (latexColorCss(String(mark.attrs?.color ?? ""), setup.colors) !== null &&
            (mark.attrs?.command !== "fcolorbox" ||
              latexColorCss(String(mark.attrs?.background ?? ""), setup.colors) !== null)),
      ) && (node.content ?? []).every(supportedColors);
    if (classified && !supportedColors(classified)) classified = null;
    const environment = /^\\begin\{([A-Za-z*]+)\}/u.exec(raw)?.[1];
    const candidate =
      classified === null &&
      !dynamicSyntax &&
      !opaqueUse &&
      !(environment && setup.declarations.unsupported.has(environment))
        ? atPlace(() => parseRichPreview(raw, source, blockSetup))
        : null;
    let preview = candidate?.attrs?.editable === true ? candidate : null;
    let container =
      classified === null &&
      candidate === null &&
      !dynamicSyntax &&
      !(environment && blockSetup.opaque?.commands?.has(environment))
        ? atPlace(() => parseEnvironmentContainer(raw, depth, blockSetup))
        : null;
    if ((preview ?? container) && readsUnprovedName(raw, preview ?? container, place)) {
      preview = container = null;
      opaqueUse = true;
    }
    // The grid's cell previews have their own math reader. A drawing macro
    // there can expand to an arbitrarily wide formula. Keep the grid, wrappers
    // and layout commands together in a single, explicitly editable source atom.
    if ((classified ?? preview)?.attrs?.kind === "table" && containsMathDrawing(raw, blockSetup)) {
      classified = {
        type: "paragraph",
        content: [sourcePieceNode(raw, "", "drawing-table", [])],
      };
    }
    // A bare switch in front of content that would otherwise open as source stays a small
    // protected piece; what follows it is projected on its own.
    const switchEnd =
      classified === null && preview === null && container === null && !dynamicSyntax
        ? latexBlockSwitchEnd(raw)
        : null;
    if (switchEnd !== null) {
      keepSwitch(switchEnd);
      continue;
    }
    const node = withSourceId(
      classified ??
        preview ??
        container ?? {
          type: "latexRawBlock",
          attrs: {
            raw,
            // oxlint-disable-next-line t3code/no-untranslated-copy -- a node attribute that is never shown
            label: "Raw LaTeX",
            // A `msg()` string: the raw block view resolves it where it is shown.
            reason:
              dynamicSyntax || opaqueUse
                ? msg("Visual cannot evaluate commands that change TeX syntax or definitions.")
                : environment && setup.declarations.unsupported.has(environment)
                  ? msg`The definition of ${{ environment }} needs TeX evaluation.`
                  : environment
                    ? msg`Visual does not yet support this ${{ environment }} structure or its nested commands.`
                    : msg(
                        "This block contains commands or options that Visual cannot safely render. Open Source or PDF to view it.",
                      ),
          },
        },
      id,
    );
    blocks.push({
      id,
      from,
      to,
      node,
      source: raw,
      editable: classified !== null || preview?.attrs?.editable === true || container !== null,
    });
    cursor = rawEnd;
  }
  let section = 0;
  let subsection = 0;
  let subsubsection = 0;
  let chapter = 0;
  let part = 0;
  let appendix = false;
  const chapters =
    /\\documentclass(?:\[[^\]]*\])?\{(?:book|report|memoir|scrbook|scrreprt)\}/u.test(source);
  // A counter changed in source Visual does not read makes every later number unknown. A
  // list's own counters only number its items.
  let countersKnown = true;
  const numberedContents = blocks.flatMap((block) => {
    if (
      (!isLatexBodyDefinition(block.node) &&
        /\\(?:setcounter|addtocounter|stepcounter|refstepcounter)(?![A-Za-z@])(?!\s*\{\s*(?:enumi{1,3}|enumiv|question|partno|subpart|subsubpart|choice|page)\s*\})/u.test(
          withoutVisualComments(block.source),
        )) ||
      (isLatexBodyDefinition(block.node) && latexChangesNumbering(block.source))
    )
      countersKnown = false;
    if (
      block.node.type === "latexRichPreview" &&
      block.node.attrs?.kind === "documentCommand" &&
      block.node.attrs.environment === "appendix"
    ) {
      appendix = true;
      chapter = section = subsection = subsubsection = 0;
      return [];
    }
    if (block.node.type === "latexRichPreview" && block.node.attrs?.kind === "part") {
      if (block.node.attrs.unnumbered === true) return [];
      part += 1;
      return [
        {
          from: block.from,
          level: 0,
          number: countersKnown ? latexRomanNumber(part) : "",
          title: String(block.node.attrs.title ?? ""),
        },
      ];
    }
    if (block.node.type !== "heading" || block.node.attrs?.unnumbered === true) return [];
    const level = Number(block.node.attrs?.level ?? 1);
    // The standard classes omit run-in headings from the contents by default.
    if (level === 4 || level === 5) return [];
    if (level === 6) {
      chapter += 1;
      section = 0;
      subsection = 0;
      subsubsection = 0;
    } else if (level === 1) {
      section += 1;
      subsection = 0;
      subsubsection = 0;
    } else if (level === 2) {
      subsection += 1;
      subsubsection = 0;
    } else subsubsection += 1;
    const sectionNumber = latexCounterLabel(section, appendix && !chapters ? "Alph" : "arabic");
    const localNumber =
      level === 1
        ? sectionNumber
        : level === 2
          ? `${sectionNumber}.${subsection}`
          : `${sectionNumber}.${subsection}.${subsubsection}`;
    const chapterNumber = latexCounterLabel(chapter, appendix ? "Alph" : "arabic");
    const number =
      level === 6 ? chapterNumber : (chapters ? `${chapterNumber}.` : "") + localNumber;
    const title = (block.node.content ?? [])
      .map((child) =>
        child.type === "text"
          ? (child.text ?? "")
          : child.type === "latexInlineMath"
            ? String(child.attrs?.tex ?? "")
            : String(child.attrs?.argument ?? ""),
      )
      .join("");
    return [
      {
        from: block.from,
        level: level === 6 ? 0 : level,
        number: countersKnown ? number : "",
        title,
      },
    ];
  });
  const tocEntries = [...numberedContents, ...manualContents]
    .sort((left, right) => left.from - right.from)
    .map(({ from, level, number, title }) => ({
      level,
      number,
      title,
      targetSourceId: [...blocks].reverse().find((block) => block.from <= from)?.id ?? null,
    }));
  for (const [index, block] of blocks.entries()) {
    if (
      block.node.type !== "latexRichPreview" ||
      block.node.attrs?.kind !== "toc" ||
      block.node.attrs.environment !== "tableofcontents"
    )
      continue;
    blocks[index] = {
      ...block,
      node: { ...block.node, attrs: { ...block.node.attrs, tocEntries } },
    };
  }
  anchorTitleBlock(blocks, source, setup.math.packages.preamble, depth === frontmatterBodyDepth);
  if (depth === 0) resolveLetterValues(blocks, setup, source);
  if (blocks.length === 0) {
    const id = sourceId(0);
    blocks.push({
      id,
      from: bodyFrom + cursor,
      to: bodyFrom + cursor,
      source: "",
      editable: true,
      node: { type: "paragraph", attrs: { sourceId: id }, content: [] },
    });
  }
  const classColumns = latexClassColumns(source.slice(0, bodyFrom));
  if (
    depth === 0 &&
    boundary !== null &&
    (classColumns === 2 ||
      blocks.some((block) => /^\\(?:onecolumn|twocolumn)\b/u.test(block.source)))
  ) {
    let columns: number = classColumns;
    // The title block, and an environment that holds it (`frontmatter`), spans the columns.
    const header = (node: JSONContent): boolean =>
      node.attrs?.kind === "title" || (node.content ?? []).some(header);
    const composed: LatexVisualSourceBlock[] = [];
    let group: LatexVisualSourceBlock[] = [];
    const flush = () => {
      if (!group.length) return;
      if (columns === 1) composed.push(...group);
      else {
        const from = group[0]!.from,
          to = group.at(-1)!.to;
        const raw = source.slice(from, to);
        const id = `latex-columns-${composed.length}`;
        composed.push({
          id,
          from,
          to,
          source: raw,
          editable: true,
          node: {
            type: "latexScientific",
            attrs: {
              sourceId: id,
              environment: "sourceColumns",
              raw,
              title: "",
              layout: { kind: "sourceColumns", columns },
            },
            content: group.map((block) => block.node),
          },
        });
      }
      group = [];
    };
    // A title block drawn at its first declaration spans both columns up to `\maketitle`.
    let titleArea = false;
    for (const block of blocks) {
      if (/^\\(?:onecolumn|twocolumn)\b/u.test(block.source)) {
        flush();
        composed.push(block);
        columns = block.source.startsWith("\\onecolumn") ? 1 : 2;
      } else if (
        block.node.attrs?.kind === "pagebreak" ||
        // \maketitle sets the title across both columns in twocolumn mode.
        (columns === 2 && header(block.node))
      ) {
        flush();
        composed.push(block);
        titleArea = block.node.attrs?.kind === "title" && !isLatexMaketitle(block.source);
      } else if (titleArea) {
        composed.push(block);
        titleArea = block.node.attrs?.environment !== "maketitle";
      } else group.push(block);
    }
    flush();
    blocks.splice(0, blocks.length, ...composed);
  }
  if (depth === 0 && setup.exam)
    blocks.splice(
      0,
      blocks.length,
      ...latexExamBodySettings(blocks, setup.exam, (from) =>
        documentOwn?.source === source ? ownTextAt(from) : ownText(setup, source),
      ),
    );
  return documentFromBlocks(source, setup, blocks);
}

function documentFromBlocks(
  source: string,
  setup: LatexVisualSetup,
  blocks: LatexVisualSourceBlock[],
): LatexVisualDocument {
  return {
    source,
    setup,
    content: { type: "doc", content: blocks.map((block) => block.node) },
    blocks,
    supportedBlocks: blocks.filter((block) => block.editable).length,
    rawBlocks: protectedLatexSources(blocks.map((block) => block.node)).length,
  };
}

/** `text` as TeX source; in prose (not `code`) an apostrophe is written as `'`. */
export function escapeText(text: string, code = false): string {
  const escapes: Readonly<Record<string, string>> = {
    "\\": "\\textbackslash{}",
    "%": "\\%",
    "&": "\\&",
    _: "\\_",
    "#": "\\#",
    $: "\\$",
    "{": "\\{",
    "}": "\\}",
    "~": "\\textasciitilde{}",
    "^": "\\textasciicircum{}",
    "\u00a0": "~",
    "\u2009": "\\,",
    "\u2002": "\\enspace{}",
    "\u2003": "\\quad{}",
    "'": "\\textquotesingle{}",
    "`": "\\textasciigrave{}",
  };
  const escaped = text.replace(
    /[\\%&_#${}~^'`\u00a0\u2002\u2003\u2009]/gu,
    (character) => escapes[character]!,
  );
  // TeX engines need accent commands for graphemes without a precomposed letter.
  return (code ? escaped : latexWrittenApostrophes(escaped)).replace(
    /([A-Za-z])([\u0300-\u036f])/gu,
    (grapheme, base: string, accent: string) => {
      const command = Object.entries(TEXT_ACCENTS).find(([, mark]) => mark === accent)?.[0];
      return command ? `\\${command}{${base}}` : grapheme;
    },
  );
}

/** Bounded citation syntax; retain notes verbatim when editing the citation keys. */
export function latexCitationParts(source: string) {
  // natbib and biblatex forms, starred or not. Both packages give \cite a
  // prenote and a postnote; plain LaTeX reads one note, kept verbatim either way.
  const command =
    /^\\(cite|citep|citet|citealp|citealt|citenum|parencite|textcite|autocite|footcite|citeauthor|citeyear|Citet|Citep|Citealt|Citealp|Citeauthor|citeyearpar|citefullauthor|Textcite|Parencite|Autocite|Footcite|smartcite|Smartcite|supercite|fullcite|footfullcite)\b(\*?)\s*/u.exec(
      source,
    );
  if (!command) return null;
  let cursor = command[0].length;
  const notes: string[] = [];
  const noteRanges: OptionalArgumentRange[] = [];
  while (source[cursor] === "[") {
    if (notes.length >= 2) return null;
    const optional = optionalArgumentRange(source, cursor);
    if (!optional || metadataText(optional.source) === null) return null;
    notes.push(optional.source);
    noteRanges.push(optional);
    cursor = optional.end;
    cursor += /^[\t\r\n ]*/u.exec(source.slice(cursor))![0].length;
  }
  const argument = requiredArgument(source, cursor);
  if (!argument || /[{}\\%]/u.test(argument.source)) return null;
  return {
    name: command[1]!,
    /** End of the command word and its star, before any gap. */
    commandEnd: 1 + command[1]!.length + command[2]!.length,
    argument: argument.source,
    argumentFrom: argument.from,
    notes,
    noteRanges,
    prefix: source.slice(0, argument.from - 1),
    end: argument.next,
  };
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
export function latexCitationSource(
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
export const LATEX_REFERENCE_COMMANDS: ReadonlySet<string> = new Set([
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
export function latexReferenceRetargetable(raw: string): boolean {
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

/**
 * A footnote after its field changes, or null when its text cannot change
 * exactly: the field then keeps its previous value.
 */
export function latexFootnoteSource(
  raw: string,
  argument: string,
  change: LatexFieldChange | null = null,
): string | null {
  if (!/^\\footnote(?![A-Za-z*])/u.test(raw)) return null;
  // A numbered note keeps its number: the text follows `[2]`.
  const note = latexNoteSource(raw, 0);
  const previous = note?.text
    ? { ...note.text, source: raw.slice(note.text.from, note.text.to), next: note.end }
    : requiredArgument(raw, "\\footnote".length);
  if (!previous || previous.next !== raw.length) return null;
  // Whitespace typed at an edge changes the edges: the field's bytes are the note's text.
  const [before, after] = [sourceEdges(previous.source), sourceEdges(argument)];
  if (
    (before.lead !== after.lead || before.trail !== after.trail) &&
    latexTableInlineContent(argument) !== null
  )
    return raw.slice(0, previous.from) + argument + raw.slice(previous.to);
  const patched = editedField(previous.source, argument, change, () => argument);
  return patched === null ? null : raw.slice(0, previous.from) + patched + raw.slice(previous.to);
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

/** Keywords and text the mapper cannot edit exactly are locked atoms that keep their source. */
const ALGORITHM_ATOM = "algorithmKeyword";
const algorithmAtom = (node: JSONContent | undefined) =>
  node?.type === "latexInlineCommand" &&
  node.attrs?.name === "proseMacro" &&
  node.attrs.argument === ALGORITHM_ATOM;

/** Text segments between atoms, including empty insertion points at the edges. */
function algorithmTextSlots(segments: readonly AlgorithmSegment[]) {
  const slots: { from: number; to: number; display?: string }[] = [];
  for (const segment of segments) {
    const afterText = slots.length > 0 && slots.at(-1)!.display === undefined;
    if (segment.display !== undefined && !afterText)
      slots.push({ from: segment.from, to: segment.from });
    slots.push(segment);
  }
  const last = slots.at(-1);
  if (last?.display !== undefined && last) slots.push({ from: last.to, to: last.to });
  return slots;
}

function algorithmRowContent(source: string, segments: readonly AlgorithmSegment[]) {
  return algorithmTextSlots(segments).flatMap((segment): JSONContent[] => {
    const text = source.slice(segment.from, segment.to);
    const parsed = segment.display === undefined ? parseInline(text) : null;
    return (
      parsed ?? [
        {
          type: "latexInlineCommand",
          attrs: {
            name: "proseMacro",
            argument: ALGORITHM_ATOM,
            raw: text,
            linkText: segment.display ?? text,
          },
        },
      ]
    );
  });
}

function algorithmContent(
  algorithm: NonNullable<ReturnType<typeof parseLatexAlgorithm>>,
  source: string,
): JSONContent[] {
  return algorithm.rows.map((row) => {
    const content = algorithmRowContent(source, row.segments);
    if (row.commentRange)
      content.push({
        type: "latexAlgorithmComment",
        attrs: { kind: row.commentKind === "tcc" ? "tcc" : null },
        content: algorithmRowContent(source, [row.commentRange]),
      });
    return { type: "latexAlgorithmLine", attrs: { command: row.command, source: null }, content };
  });
}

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

export type LatexVisualTablePreset = "plain" | "booktabs" | "grid" | "stretch";

/** An empty table, or one holding `cells` (LaTeX, one row each) with no header row. */
export function latexVisualTableSource(
  rowCount: number,
  columnCount: number,
  preset: LatexVisualTablePreset,
  cells?: readonly (readonly string[])[],
): string {
  const safeRows = Math.max(1, Math.min(20, Math.trunc(rowCount)));
  const safeColumns = Math.max(1, Math.min(12, Math.trunc(columnCount)));
  const rows =
    cells ?? Array.from({ length: safeRows }, () => Array.from({ length: safeColumns }, () => ""));
  const kind = preset === "stretch" ? "stretch" : "fixed";
  const style = preset === "stretch" ? "booktabs" : preset;
  const alignments = Array.from({ length: rows[0]!.length }, () => "left" as const);
  const { opening, ending } = canonicalTableWrapper(alignments, kind, style);
  return [
    "\\begin{table}[htbp]",
    "\\centering",
    opening,
    canonicalTableBody(rows, style, !cells, "\n").trim(),
    ending,
    "\\end{table}",
  ].join("\n");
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
    if (!Number.isInteger(at) || at < 0 || at > source.length) return null;
    const reference = addLabel ? `\\label{${label}}` : "";
    patches.push({
      from: at,
      to: at,
      value: `${eol}\\caption{${escapeText(caption)}}${reference}${meta.longtable ? "\\\\" : ""}${eol}`,
      outsideExpansion: true,
    });
  } else if (addLabel) {
    const at = meta.captionRange?.to + 1;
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

function safeLatexArgument(value: unknown): string | null {
  if (typeof value !== "string" || /[{}%\r\n]/u.test(value)) return null;
  return value.trim();
}

function safeLatexLabel(value: unknown): string | null {
  const argument = safeLatexArgument(value);
  return argument !== null && !/[\s\\]/u.test(argument) ? argument : null;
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

const FIGURE_APPEARANCE = [
  "figureWidth",
  "figurePlacement",
  "figureAlignment",
  "figureStarred",
] as const;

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
  if (path === null || label === null || typeof caption !== "string") return null;
  // A label written inside the caption is part of the caption's text: renaming it is a source edit.
  if (meta.labelInCaption && label !== original.label) return null;
  type Field = [FieldRange | null, string, boolean];
  const fields: Field[] = [
    [meta.pathRange, path, false],
    [meta.labelRange, label, false],
  ];
  if (!removeCaption && !locked) fields.push([meta.captionRange, caption, true]);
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
  if (labelChanged && original.sourceMeta.labelInCaption) return null;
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
  if (original?.attrs?.editable && original.attrs.sourceMeta) {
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
    if (!original?.editable) return null;
    const retained = original.sourceMeta.entries as BibliographyEntry[];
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

interface ComparableVisualNode {
  readonly type?: string;
  readonly text?: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly marks?: readonly ComparableVisualNode[];
  readonly content?: readonly ComparableVisualNode[];
}

/**
 * `suffix` without the spaces it starts with when `text` ends in spaces: an item's source range
 * ends before its trailing spaces, and live text that keeps them writes them once.
 */
function ownTrailingSpaces(text: string, suffix: string): string {
  return /[ \t]$/u.test(text) ? suffix.replace(/^[ \t]+/u, "") : suffix;
}

/**
 * An exam list's attributes with a lone `\setcounter` of its own counter before the first item
 * read as its start: the way the editor writes a start the class has no option for.
 */
function examListStartAttributes(node: JSONContent): Record<string, unknown> | undefined {
  const kind = (node.attrs?.latexExamList as { kind?: LatexExamListKind } | undefined)?.kind;
  const lead = node.attrs?.latexListLead;
  if (node.type !== "orderedList" || !kind || typeof lead !== "string") return node.attrs;
  const set = /^\s*\\setcounter\s*\{\s*([A-Za-z]+)\s*\}\s*\{\s*(\d+)\s*\}\s*$/u.exec(lead);
  if (!set || set[1] !== latexExamListCounter(kind).name || Number(node.attrs?.start ?? 1) !== 1)
    return node.attrs;
  return { ...node.attrs, latexListLead: null, start: Number(set[2]) + 1 };
}

// A preview shares its schema with other kinds. Ignore their defaults and values
// derived on read (including header status and the unparsed graphics options).
const PREVIEW_DERIVED = new Set([
  "raw",
  "cellRanges",
  "editable",
  "sourceMeta",
  "tocEntries",
  "itemIds",
  "rowIds",
  "columnIds",
  "tableCanonical",
  "hasHeader",
  "figureOptions",
]);

const FIGURE_FIELDS = new Set(["path", "figureCaptionPosition", ...FIGURE_APPEARANCE]);

function previewCompares(attrs: NonNullable<JSONContent["attrs"]>, key: string) {
  const { kind } = attrs;
  if (PREVIEW_DERIVED.has(key)) return false;
  if (key === "environment")
    return ["scientific", "simple", "spacing", "toc", "documentCommand"].includes(String(kind));
  if (key === "title")
    return (
      ["scientific", "title", "part"].includes(String(kind)) ||
      (kind === "simple" && attrs.environment === "tcblisting")
    );
  if (key === "body")
    return ["scientific", "abstract", "simple", "documentCommand"].includes(String(kind));
  if (key === "widestLabel") return kind === "bibliography";
  if (["author", "date", "frontMatter"].includes(key)) return kind === "title";
  if (["descriptionStyle", "descriptionLeftMargin"].includes(key)) return kind === "description";
  if (["columnAlignments", "tableStyle", "tableKind"].includes(key)) return kind === "table";
  if (FIGURE_FIELDS.has(key)) return kind === "figure";
  return true;
}

const FALSE_BY_DEFAULT = new Set([
  "unnumbered",
  "resume",
  "latexNoIndent",
  "captionRemoved",
  "titleRemoved",
]);

/** The authored part of an attribute, or null for a default or a source location. */
function comparableAttribute(node: JSONContent, key: string, value: unknown): unknown {
  const { type, attrs } = node;
  if (key === "sourceId" || key === "examAnswerSetting" || key === "latexCommand") return null;
  if (!isLatexListCompared(type, key)) return null;
  if (type === "latexRichPreview" && !previewCompares(attrs!, key)) return null;
  if (type === "heading" && key === "latexSource") return null;
  if (type === "latexDisplayMath" && key === "numberingSource") return null;
  if (type === "latexScientific") {
    if (key === "raw" || key === "titleSource") return null;
    // Solution visibility depends on settings elsewhere in the document.
    if (key === "layout" && value) return { ...(value as object), hidden: undefined };
  }
  if (type === "latexInlineCommand" && key === "raw") return null;
  if (key === "argument") {
    if (isLatexEmptyWrapper(node)) return null;
    // The note's field and its source spell the same text differently (– and --).
    if (type === "latexInlineCommand" && attrs?.name === "footnote")
      return latexTableInlineContent(String(value ?? "")) ?? value;
  }
  if (key === "sourceMeta") {
    if (type === "bulletList" || type === "orderedList") return null;
    // An item's own marker is content; its source offsets are not.
    if (type === "listItem") return (value as { itemLabel?: unknown } | null)?.itemLabel;
  }
  if (key === "latexListOptions") return parseLatexListOptions(String(value ?? ""))?.label;
  if (key === "latexExamList") return (value as { kind?: unknown } | null)?.kind;
  if (key === "latexExamItem" && value) {
    // The opening determines how the points and title print.
    const item = value as { opening?: unknown };
    return {
      ...item,
      points: undefined,
      title: undefined,
      opening: latexExamOpeningIdentity(item.opening),
    };
  }
  if (value === false && FALSE_BY_DEFAULT.has(key)) return null;
  if (key === "referenceLabel" && value === "") return null;
  if (key === "start" && value === 1) return null;
  if (key === "wrapper" && (value === "paren" || value === "bracket")) return null;
  return value;
}

function comparableNode(node: JSONContent): ComparableVisualNode {
  const attrs = Object.fromEntries(
    Object.entries(examListStartAttributes(node) ?? {})
      .map(([key, value]) => [key, comparableAttribute(node, key, value)] as const)
      .filter(([, value]) => value != null)
      .sort(([left], [right]) => left.localeCompare(right)),
  );
  const content: ComparableVisualNode[] = [];
  for (const child of node.content ?? []) {
    const item = comparableNode(child);
    const last = content.at(-1);
    if (
      last?.type === "text" &&
      item.type === "text" &&
      JSON.stringify(last.marks) === JSON.stringify(item.marks)
    ) {
      content[content.length - 1] = { ...last, text: (last.text ?? "") + (item.text ?? "") };
    } else content.push(item);
  }
  const marks =
    node.marks?.map(comparableNode).sort((a, b) => (a.type ?? "").localeCompare(b.type ?? "")) ??
    [];
  return {
    ...(node.type === undefined ? {} : { type: node.type }),
    ...(node.text === undefined ? {} : { text: node.text }),
    ...(Object.keys(attrs).length === 0 ? {} : { attrs }),
    ...(marks.length === 0 ? {} : { marks }),
    ...(content.length === 0 ? {} : { content }),
  };
}

const nodeSignatures = new WeakMap<JSONContent, string>();
/**
 * Retained source also owns properties which do not change visible text: colors, spans, caption
 * position, listing options and citation notes. Ordinary field edits keep that snapshot;
 * explicit property operations replace it.
 */
function retainedSource(value: JSONContent): unknown {
  return [
    ["latexRichPreview", "latexScientific", "latexInlineCommand"].includes(value.type ?? "")
      ? (value.attrs?.raw ?? null)
      : null,
    // ProseMirror coalesces adjacent text runs with equal marks. Their
    // contents are compared above and they carry no retained command bytes.
    value.content?.filter((child) => child.type !== "text").map(retainedSource) ?? [],
  ];
}

// Source maps create a fresh node for every grapheme. Reuse the same
// comparison for plain ASCII without retaining document text or formatting.
const asciiSignatures: string[] = [];
export function latexVisualNodeSignature(node: JSONContent): string {
  if (
    node.type === "text" &&
    node.text?.length === 1 &&
    !node.attrs &&
    !node.marks?.length &&
    !node.content?.length
  ) {
    const code = node.text.charCodeAt(0);
    if (code < 128)
      return (asciiSignatures[code] ??= JSON.stringify([
        comparableNode(node),
        retainedSource(node),
      ]));
  }
  const cached = nodeSignatures.get(node);
  if (cached !== undefined) return cached;
  const signature = JSON.stringify([comparableNode(node), retainedSource(node)]);
  nodeSignatures.set(node, signature);
  return signature;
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

/** Whether two nodes print alike as TeX reads them (a run of spaces is one) from the same retained source. */
export function latexVisualPrintsAlike(a: JSONContent, b: JSONContent): boolean {
  return (
    roundTripSignature(a) === roundTripSignature(b) &&
    JSON.stringify(retainedSource(a)) === JSON.stringify(retainedSource(b))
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
    const result = { ...attrs };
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

export function adoptLatexVisualContent(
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

interface InlineSourceUnit {
  key: string;
  node: JSONContent;
  from: number;
  to: number;
  marks: readonly string[];
  wrappers: readonly string[];
  /** The one source span shared by every grapheme a command prints, such as `\qquad`. */
  command?: { readonly from: number; readonly to: number };
}

export interface LatexInlineEditingScope {
  readonly from: number;
  readonly to: number;
  readonly mark: string;
  readonly attrs?: Record<string, unknown>;
  readonly depth: number;
}

/** Read authored wrapper boundaries without adding editor metadata to the source. */
export function latexInlineEditingScopes(
  source: string,
): readonly LatexInlineEditingScope[] | null {
  const scopes: LatexInlineEditingScope[] = [];
  return inlineSourceUnits(source, { scopes }) ? scopes : null;
}

/** Walk nested groups once. Scopes count editor positions. Source units count physical
 * bytes and retain each enclosing wrapper, including empty wrappers at zero width. */
function inlineSourceUnits(
  source: string,
  {
    offset = 0,
    literalSpaces = false,
    retainedAtoms = new Map(),
    scopes,
  }: {
    offset?: number;
    literalSpaces?: boolean;
    retainedAtoms?: ReadonlyMap<string, readonly JSONContent[]>;
    scopes?: LatexInlineEditingScope[];
  } = {},
): InlineSourceUnit[] | null {
  const runs: LatexWrapperRuns = new Map();
  const units: InlineSourceUnit[] = [];
  const outer: NonNullable<JSONContent["marks"]> = [];
  let position = 0;

  const read = (
    text: string,
    base: number,
    marks: readonly string[],
    wrappers: readonly string[],
    scoped: boolean,
  ): boolean => {
    const depth = wrappers.length;
    if (depth > MAX_INLINE_DEPTH) return false;
    const append = (
      node: JSONContent,
      from: number,
      to: number,
      command?: InlineSourceUnit["command"],
    ) => {
      if (outer.length) node = { ...node, marks: [...outer, ...(node.marks ?? [])] };
      units.push({
        key: latexVisualNodeSignature(node),
        node,
        from: base + from,
        to: base + to,
        marks: outer.length ? [...outer.map((mark) => mark.type), ...marks] : marks,
        wrappers,
        ...(command ? { command } : {}),
      });
    };
    const nested = (group: InlineGroup, mark?: string, attrs?: Record<string, unknown>) => {
      // Open scopes before their children, even when all are empty.
      const scope =
        scopes && mark
          ? { from: position, to: position, mark, ...(attrs ? { attrs } : {}), depth }
          : null;
      if (scope) scopes!.push(scope);
      if (attrs) outer.push({ type: mark!, attrs });
      const ok = read(
        text.slice(group.from, group.to),
        base + group.from,
        group.marks,
        [...wrappers, group.prefix],
        attrs ? scoped : true,
      );
      if (attrs) outer.pop();
      if (scope) scope.to = position;
      return ok;
    };
    for (let at = 0; at < text.length;) {
      const wrapper = latexInlineWrapper(text, at, runs);
      if (wrapper) {
        const { body, attrs } = wrapper;
        const type = latexInlineWrapperMark(attrs);
        const prefix = text.slice(at, body.from);
        if (!body.value && !scopes) {
          const node = wrappedInlineNode(wrapper, marks);
          const place = base + body.from;
          const wrapped = outer.length ? { ...node, marks: [...outer, ...node.marks!] } : node;
          units.push({
            key: latexVisualNodeSignature(wrapped),
            node: wrapped,
            from: place,
            to: place,
            marks: [...outer.map((mark) => mark.type), type, ...marks],
            wrappers: [...wrappers, prefix],
          });
        } else if (!nested({ ...body, marks, prefix }, type, attrs)) return false;
        at = body.end;
        continue;
      }
      const piece =
        retainedPiece(text, at, marks, retainedAtoms) ??
        inlinePiece(text, at, marks, scoped, depth);
      if (!piece) return false;
      if (piece.declaration) {
        marks = withLatexTextMark(marks, piece.declaration);
        wrappers = [...wrappers.slice(0, -1), wrappers.at(-1)! + text.slice(at, piece.end)];
      } else if (piece.group) {
        const group = piece.group;
        const command = scopes && /^\\([A-Za-z]+)/u.exec(group.prefix)?.[1];
        const mark =
          scopes &&
          (command
            ? LATEX_INLINE_MARKS[command]
            : group.marks.find((name) => !marks.includes(name)));
        if (!nested(group, mark)) return false;
      } else if (piece.node) {
        const node = piece.node;
        if (scopes) position += node.type === "text" ? (node.text?.length ?? 0) : 1;
        else {
          const raw = text.slice(at, piece.end);
          // ASCII runs map directly. One command printing several graphemes shares a
          // single span: only the first grapheme owns the bytes.
          if (
            node.type === "text" &&
            raw.length > 1 &&
            (raw === node.text || (literalSpaces && node.text === " " && /^ +$/u.test(raw))) &&
            /^\p{ASCII}+$/u.test(raw)
          ) {
            for (let i = 0; i < raw.length; i++)
              append({ ...node, text: raw[i]! }, at + i, at + i + 1);
          } else {
            const graphemes =
              node.type === "text"
                ? Array.from(textGraphemes.segment(node.text ?? ""), (item) => item.segment)
                : [];
            if (graphemes.length > 1) {
              const command = { from: base + at, to: base + piece.end };
              graphemes.forEach((text, i) =>
                append({ ...node, text }, i ? piece.end : at, piece.end, command),
              );
            } else append(node, at, piece.end);
          }
        }
      }
      at = piece.end;
    }
    return true;
  };
  return read(source, offset, [], [], false) ? units : null;
}

/** The longest retained call, including its arguments, takes precedence over native syntax. */
function retainedPiece(
  source: string,
  at: number,
  marks: readonly string[],
  atoms: ReadonlyMap<string, readonly JSONContent[]>,
): InlinePiece | null {
  if (!atoms.size) return null;
  const token = LATEX_CONTROL_WORD.exec(source.slice(at))?.[0];
  let node = token ? retainedAtom(atoms.get(token), marks) : undefined;
  let length = token?.length ?? 0;
  for (const [raw, nodes] of atoms)
    if (
      raw.length > length &&
      /^(?:\\[A-Za-z@/-]|\$|\\\()/u.test(raw) &&
      source.startsWith(raw, at)
    ) {
      node = retainedAtom(nodes, marks);
      length = raw.length;
    }
  return node ? { end: at + length, node } : null;
}

/** The same source can be retained with different marks, as `\/` inside and after `{\it …}`. */
function retainedAtom(nodes: readonly JSONContent[] | undefined, marks: readonly string[]) {
  return (
    nodes?.find((node) => {
      const types = (node.marks ?? []).map((mark) => mark.type);
      return types.length === marks.length && types.every((type, index) => type === marks[index]);
    }) ?? nodes?.at(-1)
  );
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
export const latexProseEditBase = (content: readonly JSONContent[]) =>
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
export function latexVisualInlineSourceRange(
  block: LatexVisualSourceBlock,
  from: number,
  to: number,
) {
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
  return (from: number, to: number) => {
    if (from < 0 || to < from) return null;
    let position = 0;
    let first: InlineSourceUnit | undefined;
    let last: InlineSourceUnit | undefined;
    for (const unit of matched) {
      const start = position;
      position += unit.node.type === "text" ? (unit.node.text?.length ?? 0) : 1;
      if (position <= from) continue;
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
export function latexAuthoredHeadingSource(node: JSONContent): string | null {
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
 * The item opening at `cursor`: `\item`, its overlay specification, its marker and the spaces
 * after them; null when none starts there, "unread" when Visual cannot read it.
 */
function itemOpening(
  body: string,
  cursor: number,
): { length: number; label: string | null } | null | "unread" {
  const item = latexItemOpeningEnd(body.slice(cursor));
  if (item === null) return null;
  // TeX reads a marker after a comment too.
  if (/^(?:%[^\n]*\n\s*)+\[/u.test(body.slice(cursor + item))) return "unread";
  if (body[cursor + item] !== "[") return { length: item, label: null };
  // A custom marker keeps its authored bytes in the item's prefix.
  const argument = optionalArgumentRange(body, cursor + item);
  if (!argument || hasLatexComment(argument.source)) return "unread";
  const end =
    latexItemSpecificationEnd(body, argument.end) ??
    argument.end + /^\s*/u.exec(body.slice(argument.end))![0].length;
  return { length: end - cursor, label: argument.source };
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
    const matches = (byOffset.get(item.attrs?.sourceMeta?.from) ?? []).filter((at) =>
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

/**
 * A table cell or caption after an edit: only the edited bytes of its authored source change.
 * Null when that cannot be done without modernizing legacy font groups.
 */
/** Whitespace at the edges of a field's source; a control space `\\ ` is text. */
function sourceEdges(source: string) {
  const lead = /^\s+/u.exec(source)?.[0] ?? "";
  let trail = lead.length < source.length ? (/\s+$/u.exec(source)?.[0] ?? "") : "";
  if (/\\*$/u.exec(source.slice(0, source.length - trail.length))![0].length % 2 === 1) trail = "";
  return { lead, trail };
}

/** Drops the one space each source edge shows, where the content still shows it. */
function withoutEdgeSpaces(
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

/** The whitespace at a field source's edges, which its field shows as nothing. */
export function latexInlineFieldEdges(source: string): LatexInlineFieldEdges {
  return sourceEdges(source);
}

export interface LatexInlineFieldEdges {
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

export function patchLatexInlineSource(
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
  const title = next.attrs?.title;
  if (typeof title !== "string") return null;
  if (
    (title !== original.attrs.title || next.attrs?.titleRemoved === true) &&
    !writeStatementTitle(
      patches,
      block.source,
      meta.openingTo,
      meta.titleRange,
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

/** A body definition block shown as a zero-height control (see `withBodyDefinitions`). */
export function isLatexBodyDefinition(node: {
  type?: string | { name: string } | undefined;
  attrs?: Record<string, unknown> | null | undefined;
}): boolean {
  const type = typeof node.type === "string" ? node.type : node.type?.name;
  return (
    type === "latexRichPreview" &&
    node.attrs?.kind === "documentCommand" &&
    node.attrs.environment === "definition"
  );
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

/** Whether only an explicit source edit may change this atom's bytes. */
export function isLatexGuardedAtom(node: {
  type?: string | { name: string } | undefined;
  attrs?: Record<string, unknown> | null | undefined;
}): boolean {
  return guardedAtom(node as JSONContent);
}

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
  const context =
    definitionContexts.get(projection) ??
    (projection.setup &&
    !projection.generated &&
    !projection.setup.standaloneFragment &&
    !projection.setup.opaque &&
    liveEnabled() &&
    projection.blocks.some((b) => isLatexBodyDefinition(b.node))
      ? definitionContext(projection, projection.setup)
      : null);
  if (context?.readings) {
    traceLive("definition-readings-hit", [context.readings.length]);
    return context.readings;
  }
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
function lockedSourceSpans(projection: LatexVisualDocument): LatexLockedSpan[] {
  const setups = blockReadingSetups(projection);
  let definitions = "";
  return projection.blocks.flatMap((block, index): LatexLockedSpan[] => {
    const whole = { from: block.from, to: block.to, raw: block.source, word: false, open: [] };
    if (isLatexBodyDefinition(block.node)) {
      definitions += `${block.source}\u0000`;
      return [whole];
    }
    return [
      ...(blockLockedSpans(block, setups[index]!, definitions) ??
        blockCopySpans(block, lockedAtoms) ?? [whole]),
      ...lockedCaptionSpans(block),
    ];
  });
}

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
      node.attrs.sourceMeta?.captionLocked,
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

// Evidence about one immutable reading, never about a source string or a
// block ID alone. A worker delta preserves the untouched content references.
// A full transfer must establish these facts again.
const plainReadings = new WeakMap<LatexVisualDocument, boolean>();

function plainParagraph(node: JSONContent) {
  return (
    node.type === "paragraph" &&
    !node.attrs?.lockedSource &&
    !!node.content?.length &&
    node.content.every(
      (part) =>
        (part.type === "text" || part.type === "latexInlineMath") &&
        !part.marks?.length &&
        !part.content?.length &&
        !guardedAtom(part),
    )
  );
}

function plainBlock(block: LatexVisualSourceBlock) {
  return (
    block.editable &&
    plainParagraph(block.node) &&
    (!block.sourceNode || plainParagraph(block.sourceNode))
  );
}

// A positive result proves there is no emptied paragraph to normalize,
// no body definition, no locked atom and no caption anywhere in this base.
// Still run the ordinary writer, scope, label and command-boundary checks.
// Only the writer can determine the changed block or approve a source patch.
function plainReading(
  before: LatexVisualDocument,
  content: JSONContent,
  context: NonNullable<Parameters<typeof planLatexVisualDocumentChange>[4]>,
) {
  const { source, blocks } = before;
  const { rootSource: root, origins } = context;
  if (
    !context.localRoot ||
    !root ||
    context.setupSource !== source ||
    !root.startsWith(source) ||
    !/^[\r\n]*$/u.test(root.slice(source.length)) ||
    before.generated ||
    before.setup?.standaloneFragment ||
    before.setup?.opaque
  )
    return "unverified owner, setup or assembly";
  const next = content.content;
  // MathLive supplies an empty list proof even outside a list.
  if (
    context.pasted ||
    context.read ||
    context.items?.removed.length ||
    context.items?.edited.size ||
    !next?.length ||
    next.length !== blocks.length ||
    (origins &&
      (origins.at.length !== blocks.length ||
        origins.inner.length !== blocks.length ||
        origins.place.length !== blocks.length))
  )
    return "structure or transaction";
  // The submitted JSON and parsed block nodes may differ after adoption.
  // Reuse submitted nodes only when that exact array was checked.
  const submitted = plainReadings.get(before);
  const warm = submitted !== undefined;
  if (
    !warm &&
    /\\(?:[egx]?def|(?:re)?newcommand|providecommand|let|input|include|global|csname|catcode|[a-zA-Z@]*(?:counter|ref|cite|label))/iu.test(
      source,
    )
  )
    return "scope, binding, counter or reference";
  let checked = 0;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (origins?.inner[i] != null || (origins && origins.place[i] !== i))
      return "changed correspondence";
    if (!warm && !plainBlock(block)) return "nonliteral or protected block";
    if (next[i] !== block.node && !(submitted && next[i] === before.content.content?.[i])) {
      if (!plainParagraph(next[i]!)) return "empty or structured paragraph";
      checked++;
    }
  }
  context.onCompile?.("validation", blocks.length, warm ? 0 : blocks.length, checked);
  return warm ? "retained" : "checked";
}

export function applyLatexVisualDocumentChange(
  source: string,
  projection: LatexVisualDocument,
  nextContent: JSONContent,
  context?: Parameters<typeof planLatexVisualDocumentChange>[4],
): LatexVisualDocumentChange | null {
  // A list item's body, read its own way, always has its first slot.
  const live = import.meta.env.DEV && context && (context.liveDefinitions ?? liveEnabled());
  // A stable reading may prove plain prose, independently of the live
  // experiment's definition cache and empty-paragraph normalization.
  const checkPlain = live || (import.meta.env.DEV && context?.stableLocalBase);
  const reason =
    checkPlain && context && source === projection.source
      ? plainReading(projection, nextContent, context)
      : null;
  const plain = reason === "checked" || reason === "retained";
  if (reason) context?.onCompile?.(reason);
  if (!plain) {
    const emptied = latexWithoutEmptiedParagraphs(
      nextContent,
      projection.content,
      !!context?.read,
      context?.origins ?? null,
    );
    nextContent = emptied.content;
    if (context?.origins) context = { ...context, origins: emptied.origins };
  }
  const declarations = context?.setupSource ?? context?.rootSource;
  const setup = declarations
    ? visualSetup(declarations)
    : (projection.setup ?? visualSetup(source));
  const scoped =
    source === projection.source &&
    setup === projection.setup &&
    !projection.generated &&
    !setup.standaloneFragment &&
    !setup.opaque &&
    (context?.liveDefinitions ?? liveEnabled())
      ? definitionContext(projection, setup)
      : null;
  const read = (run: (boundary: DocumentBoundary) => LatexVisualDocumentChange | null) =>
    scoped
      ? withLatexDocumentDefinitions(
          scoped.own.definitions,
          () => run(latexDocumentBoundary(source)),
          scoped.names,
        )
      : withDocumentDefinitions(source, setup, run);
  // Inline readers do not carry the document setup: the deck and code settings are set for this run.
  const result = withLatexBeamerSetup(setup.beamer, () =>
    read((boundary) =>
      withLatexLiteralSettings(
        setup.math.packages.preamble,
        literalSettingsBody(source, declarations ?? source),
        () => {
          const start = context?.onCompile ? performance.now() : 0;
          let single = -1;
          const change = planLatexVisualDocumentChange(
            source,
            projection,
            nextContent,
            boundary,
            context,
            (index) => {
              single = index;
            },
          );
          context?.onCompile?.("plan", performance.now() - start, !!change);
          if (!change) return null;
          if (
            plain &&
            single >= 0 &&
            !change.edit.root &&
            !change.edit.physical &&
            change.edit.patches.length === 1 &&
            change.projection.blocks.length === projection.blocks.length &&
            plainBlock(change.projection.blocks[single]!)
          ) {
            const patch = change.edit.patches[0]!;
            const block = projection.blocks[single]!;
            if (
              patch.start >= block.from &&
              patch.end <= block.to &&
              patch.expected !== undefined &&
              /^[\p{L}\p{M}\d .,!?]*$/u.test(patch.expected) &&
              /^[\p{L}\p{M}\d .,!?]*$/u.test(patch.replacement)
            ) {
              plainReadings.set(
                change.projection,
                change.projection.content.content === nextContent.content,
              );
              context?.onCompile?.("carry", single);
            }
          }
          const patches =
            !plain && change.edit.source === projection.source
              ? splitAroundLockedCaptions(projection, change.edit.patches)
              : change.edit.patches;
          if (
            !plain &&
            !keepsLockedSpans(lockedSourceSpans(projection), patches, source, change.source, true)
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
  if (scoped && result) carryDefinitionContext(projection, result, scoped);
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
    onMissingRequirement?: (message: string) => void;
    localRoot?: boolean;
    stableLocalBase?: boolean;
    onCompile?: (...detail: (string | number | boolean)[]) => void;
    /** Dedicated workers cannot read the renderer's opt-in setting. */
    liveDefinitions?: boolean;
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
  singleBlock?: (index: number) => void,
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
        m(
          msg(
            "Choose the root document before inserting content that needs LaTeX packages or declarations.",
          ),
        ),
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
      singleBlock?.(prefix);
      context?.onCompile?.("single", prefix);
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
    context?.onCompile?.(local ? "window" : "reopen", prefix);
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
