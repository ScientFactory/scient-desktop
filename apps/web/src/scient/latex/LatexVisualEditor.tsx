import { GapCursor } from "@tiptap/pm/gapcursor";
import { fieldNavigation } from "./latexFieldNavigation";
import { LatexResultFileDigests, latexPlacedImageUrl } from "./latexResultFileDigests";
import { m } from "~/scient/bidi/englishInterfaceMessages";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import type { PagedTableLayout } from "./latexPagedGeometry";
import { resolvedLatexFontSize } from "./latexVisualLayout";
import { useDocumentQuoteTarget } from "../annotations/documentQuoteTargets";
import { latexQuote } from "../annotations/quoteFormat";
import {
  LATEX_PASTE_MARKER,
  latexClipboardBlocks,
  latexClipboardContent,
  latexExactPasteEdit,
  latexMathClipboardSource,
  latexMathNodeSource,
  latexPastedSliceWithSpaces,
  latexSelectedBlocksSource,
  latexSelectionClipboard,
  latexSelectionHoldsProtectedSource,
} from "./latexClipboard";
import { LatexEnterSpaces } from "./latexEnterSpaces";
import { LatexExamItemEnter } from "./latexExamItemKeys";
import { catalogueFont } from "@scientfactory/scient-markdown/fonts";
import { FontControls } from "../writing/FontControls";
import { latexCaretBlockPlugin } from "./latexCaretBlock";
import {
  isTextTarget,
  moveFocus,
  openFieldNow,
  selectingField,
  WRITING_COMMAND_RAN,
  WRITING_COMMAND_STARTS,
} from "../writing/menuCommand";
import { TextMenu, TextMenuItems } from "../writing/TextMenu";
import {
  latexFontAvailable,
  latexFontEngine,
  setLatexFontFamily,
  setLatexFontSize,
  stepLatexFontSize,
} from "./latexFontCommands";
import { LatexDirectionMenuItems } from "./LatexDirectionMenuItems";
import { mathColorSource } from "./mathColorSyntax";
import { LatexStructuredSelection } from "./latexStructuredSelection";
import { latexSelectionCommand, runLatexSelectionCommand } from "./latexSelectionSession";
import { installLatexTextSelectionSession } from "./latexTextSelectionSession";
import { LatexCitationActions } from "./LatexCitationActions";
import { useLatexSourceNavigation } from "./useLatexSourceNavigation";
import type { LatexVisualNavigation } from "./latexSourceNavigation";
import {
  captureLatexVisualSelection,
  type ResolveLatexSourceOwner,
  type LatexSourceOwner,
} from "./latexVisualSelection";
import type { CitationItem } from "@scientfactory/scient-sources";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { MarkdownCiteHandler } from "../markdownEditor/markdownCitation";
import { latexVisualNodeSignature } from "./latexVisualDocument";
import { randomUUID } from "~/lib/utils";
import { LatexMathMenuItems, LATEX_CASES_TEMPLATE } from "./LatexMathMenuItems";
import { LatexLongTableBand, type LongTableBand } from "./LatexLongTableBand";
import {
  activateLatexContext,
  isLatexEditingMenuEvent,
  latexContextRoot,
  latexSelectEventOwner,
} from "./latexContextEvents";
import type { JSONContent } from "@tiptap/core";
import { matrixEdit, type MatrixAction, type MatrixEnvironment } from "../math/input/matrix";
import { customMathEdit } from "../keyboard/customMath";
import { attachShortcutHost } from "../keyboard/host";
import {
  commandKeys,
  getKeyboardPreferences,
  subscribeKeyboardPreferences,
} from "../keyboard/preferences";
import { labelKeys } from "../keyboard/keys";
import { commandEdit, mathCommand } from "../math/input/catalog";
import { WritingShortcutsDialog } from "../keyboard/WritingShortcutsDialog";
import { Extension, Mark, Node, type Editor, type NodeViewRenderer } from "@tiptap/core";
import {
  NodeViewWrapper,
  NodeViewContent,
  ReactNodeViewRenderer,
  EditorContent,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Code from "@tiptap/extension-code";
import Blockquote from "@tiptap/extension-blockquote";
import { LATEX_CANVAS_TEXT_MARKS, latexConflictingTextMarks } from "./latexTextFormatting";
import {
  LATEX_DIRECTION_MARKS,
  latexDocumentLanguage,
  latexLanguageFont,
  latexLanguageLabels,
} from "./latexLanguage";
import { LatexLanguageContext } from "./LatexLanguageContext";
import { LatexFieldPiecesView } from "./LatexFieldPiecesView";
import { LATEX_RUNNING_FRONT_MATTER } from "./latexDocumentStructure";
import "./latexDirection.css";
import type { NodeViewProps } from "@tiptap/react";
import {
  scientificStatementNodeView,
  statementReferenceLabels,
  type ScientificStatementViewProps,
} from "./scientificStatementNodeView";
import { LatexDocumentPreparation } from "./latexOpeningPresentation";
import {
  LatexPageMarkers,
  latexPageAt,
  latexPagesAt,
  latexPageCount,
  latexPageMarkersFromSource,
  latexPageMarkersKey,
  setLatexPageMarkers,
  type LatexSourcePageAnchors,
} from "./latexPageMarkers";
import { anchorLatexReadingLine, LatexReadingAnchor } from "./latexReadingAnchor";
import { LatexColumnBreaks } from "./latexColumnBreaks";
import {
  LatexPagedPresentation,
  latexPagedKey,
  visualPageAt,
  type LatexScreenPage,
} from "./latexPagedPresentation";
import { latexBlockNeighbours } from "./latexBlockNeighbours";
import { LatexFootnotes } from "./latexFootnotes";
import { latexLayoutLength } from "./latexPageLayouts";
import { observeResize } from "~/lib/observeResize";
import { useLatexReferenceState } from "./useLatexReferenceState";
import {
  isLatexVisualLoading,
  latexOpeningPlan,
  loadLatexVisualDocument,
  type LatexOpeningPlan,
} from "./latexProgressiveLoading";
import {
  cancelLatexReadingPosition,
  rememberLatexReadingPosition,
  rememberedLatexReadingBlock,
  restoreLatexReadingPosition,
} from "./latexReadingPosition";
import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ComponentProps,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { AssetResource, EnvironmentId } from "@t3tools/contracts";
import { refreshProjectEntriesQuery } from "~/components/files/projectFilesQueryState";
import type { MarkdownPersistenceLease } from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";

import {
  EditorState,
  Plugin,
  NodeSelection,
  Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import {
  Fragment as ProseMirrorFragment,
  Slice,
  type Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import { closeHistory, isHistoryTransaction, undoDepth } from "@tiptap/pm/history";
import {
  LatexSourceStep,
  composeLatexSourceEdits,
  type LatexSourceHistory,
} from "./LatexSourceStep";
import type {
  LatexEditorSourceSnapshot,
  LatexSourceEdit,
  LatexVisualEditRequest,
  LatexVisualEditOutcome,
} from "./latexSourceEditPlan";
import { latexOwnedSourcePatch } from "./latexSourceEditPlan";
import { Dialog, DialogPopup, DialogTitle, DialogDescription } from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { LatexReferenceLabelControl } from "./LatexReferenceLabelControl";
import { LatexSourceResizeHandle } from "./LatexSourceResizeHandle";
import { ChevronDown, ChevronUp, CodeXml } from "lucide-react";
import type { EditorView } from "@tiptap/pm/view";
import { LatexInsertMenu, LatexInsertMenuContent, type LatexInsertAction } from "./LatexInsertMenu";
import {
  LatexBeamerAtomView,
  LatexBeamerMark,
  LatexBeamerPieceView,
  LatexSlideCaret,
  LatexSlideView,
} from "./LatexSlideView";
import { LATEX_BEAMER_ATOM, isLatexSlideLayout } from "./latexBeamer";
import { LatexDocumentSettings, type LatexDocumentSettingsSection } from "./LatexDocumentSettings";
import { updateLatexDocumentSettingsSource } from "./latexDocumentSettingsSource";
import { LatexContextTools } from "./LatexContextTools";
import { DocumentReaderControls, type ReaderSearch } from "../writing/DocumentReaderControls";
import { ScientFindBar } from "../writing/ScientFindBar";
import { ReaderBarHostContext, useHostedReaderShortcuts } from "../writing/readerBarHost";
import { DocumentFooter } from "../writing/DocumentFooter";
import { countLatexWords } from "./latexWordCount";
import { commandShortcut, menuShortcut } from "../keyboard/presentation";
import { WritingCommandIcon } from "../writing/commandIcons";
import { WRITING_COMMAND_LABELS, type WritingCommandId } from "../writing/commandNames";
import { scientMarkdownShortcut } from "../markdownEditor/shortcuts";
import {
  DockButton,
  DockOverflowRow,
  DockDivider,
  MenuRow,
  DockMenu,
  DockCommandItem,
  dockButtonClass,
  DockCommandRadioItem,
  DockCommandCheckboxItem,
} from "../writing/dockChrome";
import { useFormattingRowVisible } from "../writing/formattingRowPreference";
import {
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
  MenuRadioGroup,
  MenuCheckboxItem,
  MenuSeparator,
  MenuShortcut,
} from "~/components/ui/menu";
import "../markdownEditor/scient-markdown-editor.css";
import { LatexReferenceDialog } from "./LatexReferenceDialog";
import { useLatexCitationSuggestions } from "./useLatexCitationSuggestions";
import { useLatexCitationOpener, type LatexCitationOpener } from "./useLatexCitationOpener";
import { isCitationOpenClick, latexCitationOpenItems, latexQuoteBefore } from "./latexCitationOpen";
import { bibliographyChangePublished, mergeBibliographySourceEdit } from "./latexBibliographyModel";
import {
  LatexReferencesPanel,
  type BibliographyDetails,
  type BibliographyDocument,
  type ReferenceFileCallbacks,
} from "./LatexReferencesPanel";
import { LatexFigureInsertDialog } from "./LatexFigureInsertDialog";
import { LatexResultPicker } from "../results/LatexResultPicker";
import { LatexFigureArtwork } from "./LatexFigureArtwork";
import { LatexTikzArtwork } from "./LatexTikzView";
import { LatexColorBoxView } from "./LatexColorBoxView";
import {
  LatexAlgorithmView,
  LatexAlgorithmLine,
  LatexAlgorithmComment,
} from "./LatexAlgorithmView";
import {
  LatexBlockSwitchView,
  LatexEnvironmentContainerView,
} from "./LatexEnvironmentContainerView";
import { latexColorCss, latexDocumentColors, latexColorBoxOpening } from "./latexColorBoxes";
import { LatexInlineField } from "./LatexInlineField";
import {
  latexEditingTarget,
  LatexInlineOwnerContext,
  useLatexEditingPresentation,
} from "./latexEditingTarget";
import { LatexWritingKeys } from "./latexWritingKeys";
import { LatexSourcePieceKeys, registerLatexSourcePieceApply } from "./latexSourcePieces";
import { LatexSourcePieceContext, LatexSourcePieceView } from "./LatexSourcePiece";
import { LatexProseCompletion } from "./latexProseCompletion";
import { LatexCommandContext } from "./LatexCompletionContext";
import { LatexProsePreview } from "./LatexProsePreview";
import { latexFigureSource } from "./figureSource";
import { uploadLatexImage } from "./imageUpload";
import {
  addLatexImageUpload,
  latexImageUploadBookmark,
  latexImageUploads,
  removeLatexImageUpload,
} from "./latexImageUploads";
import { hasLatexGuidance, latexGuidancePlaceholders } from "./latexGuidance";
import { LatexMathField, type LatexMathFieldHandle } from "./LatexMathField";
import {
  LATEX_OPEN_MATH,
  mathReadingNodeView,
  refreshMathReadingContext,
  type MathReadingNodeOptions,
} from "./mathReadingNodeView";
import { LatexMathPalette } from "./LatexMathPalette";
import { LatexMatrixDialog } from "./LatexMatrixDialog";
import type { MathSymbol } from "./mathSymbols";
import { LatexTextField, LatexDraftContext, replaceLatexFieldDraft } from "./LatexTextField";
import { LatexLiteralCodeView, LatexLiteralFileView } from "./LatexLiteralCodeView";
import {
  inlineLatexLiteralOutsideArguments as inlineLiteralOutsideArguments,
  inlineLatexLiteralSource,
  latexListingDefaults,
  type LatexListingPresentation,
} from "./latexLiteral";
import { useLatexTableSelection, tableSelectionContains } from "./useLatexTableSelection";
import { installLatexTableEditingGuides } from "./latexTableEditingGuides";
import { latexDocumentObjectSelection } from "./latexDocumentObjectSelection";
import {
  captureLatexObjectDrag,
  latexObjectSelectionAtPointer,
  pointerInsideLatexObject,
  setLatexObjectDragSelection,
  selectionIncludingLatexObject,
} from "./latexObjectSelection";
import { afterEditorPaint } from "./afterEditorPaint";
import { observeLatexWidth } from "./observeLatexWidth";
import { createEditorBackgroundTask } from "./editorBackgroundTask";
import { processVisualDocument } from "./visualProcessing";
import { LatexInputPriority } from "./latexInputPriority";
import { LatexFocusNow } from "./latexFocusNow";
import { createVisualTypingJournal, prepareVisualTypingRecovery } from "./visualTypingJournal";
import { visualDocumentJson } from "./visualDocumentJson";
import { latexWrapperTypingPlugin, pasteInsideLatexWrapper } from "./latexWrapperTyping";
import type { LatexFieldChange } from "./latexEditRanges";
import {
  LATEX_FIELD_EDIT,
  latexUpdateFieldAttributes,
  trackLatexFieldHistory,
  type LatexFieldHistory,
  latexEditedContent,
  latexEditsAccepted,
  latexEditsAfter,
  latexEditsQueued,
  latexQueuedEditsAfter,
  type LatexEditTracker,
  type LatexQueuedEdits,
} from "./latexEditTracker";
import { createVisualProjectionCache, visualProjectionCache } from "./visualProjectionCache";
import { latexNavigationEntries } from "./latexNavigationEntries";
import {
  enterLatexObjectBody,
  handleLatexObjectClick,
  preserveLatexCaret,
} from "./latexObjectCaret";
import {
  projectMathNumbering,
  singleMathReferenceLabel,
  withMathReferenceLabel,
  withMathNumbering,
} from "./latexMathNumbering";
import {
  alignedMathBody,
  isAlignedMath,
  mathEnvironmentBody,
  mathFieldSource,
  mathPlacementAttributes,
} from "./latexMathLayout";
import { LatexVisualRecoveryBar } from "./LatexVisualRecovery";
import {
  canApplyRecovery,
  isRecoveryStored,
  journalAppliedRecovery,
  parkUninstalledTypingDraft,
  parkUnpublishedSource,
  parkUnappliedInput,
  parkVisualFieldDrafts,
  readStartupRecovery,
  readStoredRecovery,
  removeRecovery,
  type LatexVisualRecovery,
  type ProjectRecovery,
} from "./visualRecovery";
import {
  discardTypingDraft,
  isSourceOwnedTyping,
  retainTypingDraft,
  rebindVisualTypingContent,
  reconcileVisualPendingContent,
} from "./visualTyping";
import { latexProjectionSelection } from "./latexProjectionSelection";
import { LatexObjectToolbar } from "./LatexObjectToolbar";
import { ReplacementImages } from "./LatexFigureToolbar";
import { relativeLatexImagePath } from "./figureSource";
import { latexProseCaretOffset } from "./latexProseCaret";
import { LatexFooterLabel } from "./LatexFooterLabel";
import { LatexLinkAddress } from "./LatexLinkAddress";
import { LatexCitationControls } from "./LatexCitationControls";
import { LatexCrossReferenceControl } from "./LatexCrossReferenceControl";
import { LatexStatementToolbar } from "./LatexStatementToolbar";
import { LatexStatementTitle } from "./LatexStatementTitle";
import { mathStructureCommandReason, type MathArrayContext } from "./mathLiveSelection";
import { LatexHeadingToolbar } from "./LatexHeadingToolbar";
import { LatexHeadingNumberButton } from "./LatexHeadingNumberButton";
import { changeLatexList, selectedLatexListType, type LatexListType } from "./latexListEditing";
import {
  latexDocumentHeadingStyles,
  latexTypingShortcutFormat,
  latexTypingShortcutKey,
  latexTypingShortcutPlugin,
  type LatexTypingShortcutHost,
} from "./latexTypingShortcuts";
import {
  latexBlockStart,
  latexBlockTarget,
  latexBlockUnwrapEdit,
  latexBlockUnwrapPlan,
  latexParagraphFormatChoices,
  latexParagraphFormatEdit,
  latexParagraphSelection,
  type LatexBlockSource,
  type LatexBlockTarget,
  type LatexParagraphFormat,
} from "./latexBlockConversion";
import {
  latexTextBlockChoices,
  latexTextBlockEnvironmentEdit,
  latexTextBlockSelection,
  type LatexTextBlockEnvironment,
} from "./latexTextBlockEnvironments";
import {
  latexListBullet,
  latexListLabelPresentation,
  latexListLead,
  parseLatexListOptions,
} from "./latexListOptions";
import {
  latexEquationReferences,
  latexEquationReferencesKey,
  navigateToEquation,
  navigateToFootnote,
} from "./latexEquationReferences";
import { positionEquationNumbers } from "./mathEquationNumbers";
import { latexDocumentMathSetup } from "./latexDocumentMacros";
import { latexEnvironmentDeclarations } from "./latexEnvironmentDeclarations";
import {
  latexExamItemAttributes,
  latexExamItemFromElement,
  latexExamListAttributes,
  latexExamHereAttributes,
} from "./latexExamLists";
import { latexCounterStepAttributes } from "./latexListCounters";
import { LatexDocumentMathContext } from "./LatexDocumentMathContext";
import { latexDisplayMathKind } from "./latexDisplayMathKinds";
import { mathFieldKeptInside, narrowMathFieldEdit } from "./latexMathFieldEdit";
import { latexPreambleEnd, latexWithoutComments } from "./latexSourceSyntax";
import { LatexTitleView } from "./LatexTitleView";
import { LatexTableToolbar } from "./LatexTableToolbar";
import { LatexFigureToolbar } from "./LatexFigureToolbar";
import { LatexLayoutControls } from "./LatexLayoutControls";
import { LatexCodeControls } from "./LatexCodeControls";
import { LatexListControls } from "./LatexListControls";
import { renameLatexLabel } from "./latexLabelAuthoring";
import { latexDisplayWithoutComments } from "./latexFrontMatter";
import {
  editLatexTable,
  latexTableColumnTypes,
  latexTableRulePresentation,
} from "./latexTableAuthoring";
import {
  LatexAuthoringContext,
  LatexDocumentAuthoring,
  editLatexObjectSource,
  useLatexActionNotice,
} from "./latexObjectAuthoring";
import { insertLatexBlock, latexHrefNode } from "./latexInsertion";
import {
  latexAdmittedHtml,
  latexPastedTables,
  latexVisualCopyHtml,
  latexWriteVisualCopy,
} from "./latexPasteAdmission";
import { latexRecoveryEdit } from "./latexRecoveryEdit";
import {
  latexContinuedNumbering,
  latexKeyboardLiftChange,
  latexNestedLiftContent,
} from "./latexKeyboardLift";
import { latexItemOpenersKept } from "./latexItemOwners";
import { latexMovesReferencedLabel } from "./latexLabelOwners";
import { latexKeyWithoutComments, latexRepeatsLabel } from "./latexLabelAuthoring";
import {
  LATEX_ITEMS_CLIPBOARD,
  latexCarriedItemsEdit,
  latexCutMovesOpener,
  latexItemEdgesAsText,
  latexItemPlace,
  latexSelectedItems,
  latexWriteItems,
  type LatexCarriedItems,
  type LatexItemsPut,
} from "./latexCarriedItems";
import {
  LATEX_PIECE_MARKERS,
  latexCarriedPiece,
  latexCarriedPieceEdit,
  latexPasteAtCut,
  type LatexCutPlace,
} from "./latexCarriedPieces";
import { LatexBibliographyDialog } from "./LatexBibliographyDialog";
import { LatexLinkDialog } from "./LatexLinkDialog";
import { bibliographyPaths, withoutComments } from "./latexAuthoringModel";
import {
  LATEX_PROJECTION_METADATA_REPAIR,
  LatexVisualSearch,
  useLatexVisualSearch,
} from "./useLatexVisualSearch";
import {
  clampPdfPage,
  applyPdfZoomStep,
  pdfFitWidthScale,
  PDF_FIT_WIDTH_PADDING,
} from "../pdf/pdfReaderModel";
import { useLatexPinchZoom } from "./useLatexPinchZoom";
import { isLatexSmallPiece } from "./latexLockedPieces";
import { latexUrlAddressFits } from "./latexUrlAddress";
import { latexListLabelStyle } from "./latexListLabels";
import {
  latexProjectionBlockIndex,
  latexShownBlocks,
  withLatexPendingParagraphs,
  withoutLatexPendingParagraphs,
  keepLatexPendingShown,
} from "./latexPendingParagraphs";
import { LatexPendingMarks, latexPendingMarksAfter } from "./latexPendingMarks";
import { createLatexRestoredBytes } from "./latexRestoredBytes";
import { latexBlockOrigins } from "./latexBlockOrigins";
import { latexProseField } from "./latexProseInput";
import { isLatexEmptyBlockRemark } from "./latexEmptyBlockRemark";
import { Heading1, Heading2, Heading3, Heading4, Heading5, Heading6, FileText } from "lucide-react";
import type { LatexSourceChoice } from "./latexCommandCompletion";
import { installLatexTextareaCompletion } from "./latexTextCompletion";
import {
  CSS_PIXELS_PER_INCH,
  TEX_POINTS_PER_INCH,
  latexVisualFontMetrics,
} from "./latexVisualLayout";
import "katex/dist/katex-swap.min.css";
import { ScientTooltip } from "~/scient/presentation/ScientTooltip";
import { latexGraphicsOptions, latexGraphicsLength, latexGraphicsPaths } from "./latexGraphics";
import { latexDocumentLinkColors } from "./latexDocumentLinks";
import { pagedSheetAt, pagedSheetTop } from "./latexPagedSheets";
import { readLatexGraphicsPhysicalSize } from "./latexGraphicsImage";
import { useAssetUrlState } from "~/assets/assetUrls";
import {
  checkpointVisualDraft,
  flushVisualDraft,
  readVisualDraftForSource,
  type VisualCheckpoint,
} from "./visualDrafts";
import type { LatexInputState } from "./latexDocumentInputs";

import {
  applyLatexVisualDocumentChange,
  escapeText,
  latexInlineCommandSource,
  latexCitationParts,
  latexCitationSource,
  latexFootnoteSource,
  latexReferenceRetargetable,
  LATEX_REFERENCE_COMMANDS,
  metadataText,
  latexTableInlineContent,
  latexVisualLayoutProfile,
  latexVisualScientificSource,
  latexVisualTableSource,
  latexVisualTablePresentation,
  latexVisualFloatHasCaption,
  latexVisualTableFormatting,
  latexTableSelectionBounds,
  latexVisualMathSource,
  serializeLatexVisualBlock,
  latexVisualTableCellsClipboard,
  parseLatexVisualMathSource,
  parseStructuredMathEnvironment,
  projectLatexVisualDocument,
  prepareLatexDocumentTitle,
  projectLatexSourceEdit,
  latexVisualBlockSourceEdit,
  latexSourceEditKeepsLocks,
  latexSourcePieceEdit,
  isLatexGuardedAtom,
  LATEX_SOURCE_PIECE,
  LATEX_LOCKED_LITERAL,
  latexRomanNumber,
  LATEX_HEADING_STYLES,
  type LatexTableCellLayout,
  type LatexFigurePanel,
  type LatexVisualDocument,
  type LatexVisualMathAttributes,
  type LatexVisualDocumentChange,
} from "./latexVisualDocument";

const LatexSourceAttributes = Extension.create({
  name: "latexSourceAttributes",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph"],
        attributes: {
          latexNoIndent: {
            default: false,
            parseHTML: (element) => element.hasAttribute("data-latex-noindent"),
            renderHTML: (attrs) => (attrs.latexNoIndent ? { "data-latex-noindent": "true" } : {}),
          },
        },
      },
      {
        types: ["heading"],
        // A heading's authored source for copy and paste; a split part cannot claim it.
        attributes: { latexSource: { default: null, rendered: false, keepOnSplit: false } },
      },
      {
        types: ["paragraph", "heading", "bulletList", "orderedList", "blockquote"],
        attributes: {
          referenceLabel: { default: null, rendered: false },
          sourceId: { default: null, rendered: false },
          latexCommand: {
            default: null,
            renderHTML: (attributes: Record<string, unknown>) => {
              // Live conversions have no parsed command, and changing a heading
              // level can retain its old one. Render the level saved to LaTeX.
              const command = LATEX_HEADING_STYLES.find(
                (style) => style.level === attributes.level,
              )?.command;
              return command ? { "data-latex-command": command } : {};
            },
          },
          unnumbered: {
            default: false,
            rendered: true,
            renderHTML: (attributes: Record<string, unknown>) =>
              attributes.unnumbered === true ? { "data-latex-unnumbered": "" } : {},
          },
        },
      },
      {
        types: ["bulletList", "orderedList"],
        attributes: { sourceMeta: { default: null, rendered: false } },
      },
      {
        types: ["listItem"],
        attributes: {
          sourceMeta: {
            default: null,
            // \item[label] shows its authored marker instead of a bullet or number.
            renderHTML: (attributes: Record<string, unknown>) => {
              const label = (attributes.sourceMeta as { itemLabel?: unknown } | null)?.itemLabel;
              return typeof label === "string" ? { "data-latex-item-label": label } : {};
            },
          },
        },
      },
      {
        // The exam class's questions, parts and choices: their labels and points.
        types: ["orderedList"],
        attributes: {
          latexExamList: {
            default: null,
            renderHTML: (attributes: Record<string, unknown>) =>
              latexExamListAttributes(attributes.latexExamList),
          },
          // Numbers that are not proved (an unread counter value, a resumed list) are left out.
          latexListNumbers: {
            default: null,
            renderHTML: (attributes: Record<string, unknown>) =>
              typeof attributes.latexListNumbers === "string"
                ? { "data-latex-list-numbers": attributes.latexListNumbers }
                : {},
          },
        },
      },
      {
        types: ["listItem"],
        attributes: {
          latexExamItem: {
            default: null,
            // A new item made by splitting one has no points or correct answer of its own.
            keepOnSplit: false,
            parseHTML: latexExamItemFromElement,
            renderHTML: (attributes: Record<string, unknown>) =>
              latexExamItemAttributes(attributes.latexExamItem),
          },
          // A counter command before the item numbers it as TeX does.
          latexCounterStep: {
            default: null,
            keepOnSplit: false,
            renderHTML: (attributes: Record<string, unknown>) =>
              latexCounterStepAttributes(attributes.latexCounterStep),
          },
          // Labels and answers that hold at this item's opener but not where its list opens,
          // and numbers not proved from this item on.
          latexExamHere: {
            default: null,
            keepOnSplit: false,
            renderHTML: (attributes: Record<string, unknown>) =>
              latexExamHereAttributes(attributes.latexExamHere),
          },
          latexItemNumbers: {
            default: null,
            keepOnSplit: false,
            renderHTML: (attributes: Record<string, unknown>) =>
              attributes.latexItemNumbers ? { "data-latex-item-numbers": "unknown" } : {},
          },
        },
      },
      {
        types: ["orderedList", "bulletList"],
        attributes: {
          resume: { default: false, rendered: false },
          latexListOptions: {
            default: null,
            renderHTML: (attributes: Record<string, unknown>) => {
              const options = parseLatexListOptions(String(attributes.latexListOptions ?? ""));
              const label = options?.label ? latexListLabelPresentation(options.label) : null;
              const bullet = options?.label && !label ? latexListBullet(options.label) : null;
              const spacing = Object.entries(options?.layout ?? {})
                .map(([key, value]) => `--scient-latex-local-${key}: ${latexLayoutLength(value)}`)
                .join("; ");
              return {
                ...(label ? { "data-latex-list-style": label.style } : {}),
                ...(label?.font ? { "data-latex-list-font": label.font } : {}),
                ...(bullet === null ? {} : { "data-latex-list-marker": "" }),
                style: [
                  spacing,
                  label
                    ? `--scient-latex-list-prefix: ${JSON.stringify(label.prefix)}; --scient-latex-list-suffix: ${JSON.stringify(label.suffix)}`
                    : "",
                  bullet === null ? "" : `--scient-latex-list-marker: ${JSON.stringify(bullet)}`,
                ]
                  .filter(Boolean)
                  .join("; "),
              };
            },
          },
          // A conditional before the first item, drawn as its own source above the items.
          latexListLeadPieces: {
            default: null,
            renderHTML: (attributes: Record<string, unknown>) =>
              Array.isArray(attributes.latexListLeadPieces)
                ? { "data-latex-list-lead-source": attributes.latexListLeadPieces.join("\n") }
                : {},
          },
          // Setup before the first item runs after the options: its spacing wins. Its counter
          // commands number the first item (`latexCounterStep`).
          latexListLead: {
            default: null,
            renderHTML: (attributes: Record<string, unknown>) => {
              const pieces = (attributes.latexListLeadPieces as string[] | null) ?? [];
              const lead = latexListLead(
                pieces.reduce(
                  (rest, piece) => rest.replace(piece, ""),
                  String(attributes.latexListLead ?? ""),
                ),
              );
              if (!lead) return {};
              return {
                style: Object.entries(lead.layout)
                  .map(([key, value]) => `--scient-latex-local-${key}: ${latexLayoutLength(value)}`)
                  .join("; "),
              };
            },
          },
        },
      },
    ];
  },
});

/** The letter class's lines in a letter, drawn where they stand. */
const LATEX_LETTER_LINES = new Set(["opening", "closing", "cc", "encl", "ps"]);

function useEditorEditable(editor: Editor): boolean {
  const subscribe = (changed: () => void) => {
    editor.on("update", changed);
    return () => {
      editor.off("update", changed);
    };
  };
  return useSyncExternalStore(
    subscribe,
    () => editor.isEditable,
    () => false,
  );
}

interface ActiveMathEditor {
  id: string;
  insert: (tex: string) => void;
  changeType: (type: string) => void;
  command: LatexMathFieldHandle["command"];
  toggleTextFormat: LatexMathFieldHandle["toggleTextFormat"];
  textFormatActive: LatexMathFieldHandle["textFormatActive"];
  formattingAvailable: boolean;
  flush: () => boolean;
  dismiss: (keepDocumentSelection?: boolean) => void;
  focus: () => void;
  symbols: () => void;
  undo: (redo: boolean) => void;
}
/**
 * An object that knows where the caret is inside it (a table knows its cell)
 * tells the footer, which otherwise sees only that the object is selected.
 */
const LatexFooterPositionContext = createContext<(position: string | null) => void>(() => {});
const LatexMathEditingContext = createContext<{
  draftKey: string;
  get: () => ActiveMathEditor | null;
  activate: (controls: ActiveMathEditor) => void;
  update: (controls: ActiveMathEditor) => void;
  formatChanged: (id: string, state: string) => void;
  setupSource: () => string;
  deactivate: (id: string) => void;
} | null>(null);

function insertVisualMath(
  editor: Editor,
  display: boolean,
  tex = "",
  pastedAttributes?: LatexVisualMathAttributes,
): boolean {
  if (!editor.isEditable) return false;
  const type = display ? "latexDisplayMath" : "latexInlineMath";
  return editor
    .chain()
    .focus()
    .insertContent({
      type,
      attrs: pastedAttributes ?? { tex, wrapper: display ? "bracket" : "paren" },
    })
    .command(({ tr }) => {
      const caret = tr.selection.from;
      let nearestPosition = -1;
      let nearestDistance = Infinity;
      tr.doc.descendants((candidate, position) => {
        if (
          candidate.type.name !== type ||
          candidate.attrs.sourceId != null ||
          candidate.attrs.tex !== tex
        )
          return;
        const distance = Math.abs(position + candidate.nodeSize - caret);
        if (distance < nearestDistance) {
          nearestPosition = position;
          nearestDistance = distance;
        }
      });
      if (nearestPosition >= 0) tr.setSelection(NodeSelection.create(tr.doc, nearestPosition));
      return true;
    })
    .run();
}

/** Inserts a formula and opens its field in this task, so the next keys type into it. */
function insertOpenedMath(
  editor: Editor,
  display: boolean,
  tex = "",
  attributes?: LatexVisualMathAttributes,
): boolean {
  if (!insertVisualMath(editor, display, tex, attributes)) return false;
  withSelectedNodeView(editor, MATH_VIEW, (math) => math.dispatchEvent(new Event(LATEX_OPEN_MATH)));
  return true;
}

function LatexMathView({
  node,
  updateAttributes,
  editor,
  getPos,
  selected,
  decorations,
}: NodeViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const mathSaveRefusal = gt`Not saved yet. Your input is kept here.`;
  const activeMath = useContext(LatexMathEditingContext)!;
  const selectedByDocument = decorations.some(
    (decoration) => decoration.spec.latexDocumentSelected === true,
  );
  const controls = useRef<ActiveMathEditor | null>(null);
  const display = node.type.name === "latexDisplayMath";
  // A locked formula is drawn like any other but only Source can change it.
  const editable = useEditorEditable(editor) && !node.attrs.lockedSource && !node.attrs.locked;
  const mathField = useRef<LatexMathFieldHandle>(null);
  const sourceEditor = useRef<HTMLTextAreaElement>(null);
  const activationId = useId();
  const mathRoot = useRef<HTMLDivElement>(null);
  const equationRows = useLatexReferenceState(display ? editor : null, (current) => {
    const position = getPos();
    return current && typeof position === "number"
      ? (latexEquationReferencesKey.getState(current.state)?.equations.get(position) ?? null)
      : null;
  });
  const hasEquationNumbers = display && equationRows?.some((row) => row.display !== null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- positions equation number DOM nodes in the math root while display rows exist
  useEffect(() => {
    const root = mathRoot.current;
    if (!root || !hasEquationNumbers || !equationRows) return;
    return positionEquationNumbers(root, equationRows.length);
  }, [hasEquationNumbers, equationRows]);
  const mathBar = useRef<HTMLDivElement>(null);
  const stopPointerSelection = useRef<(() => void) | null>(null);
  const mathPointerId = useRef<number | null>(null);
  const externalSelection = useRef<{ id: number; anchor: number } | null>(null);
  const stopExternalSelection = useRef<(() => void) | null>(null);
  const suppressSelectedActivation = useRef(false);
  const attributes = {
    tex: String(node.attrs.tex ?? ""),
    environment: node.attrs.environment ? String(node.attrs.environment) : null,
    wrapper: node.attrs.wrapper,
    numbering: node.attrs.numbering,
    numberingSource:
      typeof node.attrs.numberingSource === "string" ? node.attrs.numberingSource : null,
  } as const;
  const [editing, setEditing] = useState(false);
  const [dragOutside, setDragOutside] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [paletteRequest, setPaletteRequest] = useState(0);
  const [mathContext, setMathContext] = useState<MathArrayContext | null>(null);
  const setShortcutHint = useLatexActionNotice();
  const [draft, setDraft] = useState(attributes.tex);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const documentSaveError = useContext(LatexDraftContext).saveError;
  const displayedSourceError =
    sourceError === mathSaveRefusal ? (documentSaveError ?? sourceError) : sourceError;
  const sourceDraftEdited = useRef(false);
  const commandContext = useContext(LatexCommandContext);
  const completionContext = useRef(commandContext);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the command context for the math field to read
  useLayoutEffect(() => {
    completionContext.current = commandContext;
  }, [commandContext]);

  const dismiss = (keepDocumentSelection = false) => {
    mathField.current?.clearSelection();
    if (!keepDocumentSelection && !editor.isDestroyed && activeMath.get()?.id === activationId) {
      const position = getPos();
      const selection = editor.state.selection;
      // Activation uses a node selection as the math field's edit anchor.
      // Release only that anchor, never a range made by dragging out of math.
      if (selection instanceof NodeSelection && selection.from === position)
        preserveLatexCaret(editor.view);
    }
    setEditing(false);
    setSourceOpen(false);
    setPaletteRequest(0);
    activeMath.deactivate(activationId);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for context-activate events on the latex context root DOM scope until unmount
  useEffect(() => {
    const deactivate = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== activationId) dismiss();
    };
    const scope = latexContextRoot(editor.view.dom);
    scope.addEventListener("scient-latex-context-activate", deactivate);
    return () => scope.removeEventListener("scient-latex-context-activate", deactivate);
  }, [editor, activationId, dismiss]);

  const focusOnOpen = useRef(false);
  const activate = (focus = true) => {
    if (!editable) return;
    const position = getPos();
    if (typeof position === "number" && editor.state.doc.nodeAt(position)) {
      const selection = editor.state.selection;
      if (!(selection instanceof NodeSelection && selection.from === position)) {
        suppressSelectedActivation.current = true;
        editor.view.dispatch(
          editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position)),
        );
      }
    }
    activateLatexContext(editor.view.dom, activationId);
    setSourceOpen(false);
    setDraft(attributes.tex);
    setSourceError(null);
    sourceDraftEdited.current = false;
    setEditing(true);
    if (controls.current) activeMath.activate(controls.current);
    if (!focus) return;
    if (editing) mathField.current?.focus();
    else focusOnOpen.current = true;
  };

  const activateRef = useRef(activate);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the activate callback for selection effects to call
  useLayoutEffect(() => {
    activateRef.current = activate;
  });
  // The field takes focus as the open state commits, not a frame later, when a key
  // or an Escape may already have moved on.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the math field in the commit that opened it
  useLayoutEffect(() => {
    if (!focusOnOpen.current || !editing) return;
    focusOnOpen.current = false;
    mathField.current?.focus();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for a math insert asking the new formula to open its field
  useLayoutEffect(() => {
    const element = mathRoot.current;
    if (!element) return;
    const open = () => flushSync(() => activateRef.current());
    element.addEventListener(LATEX_OPEN_MATH, open);
    return () => element.removeEventListener(LATEX_OPEN_MATH, open);
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- activates the math field when the node becomes selected and editable
  useEffect(() => {
    if (suppressSelectedActivation.current) {
      suppressSelectedActivation.current = false;
      return;
    }
    // Pointer interaction already belongs to MathLive; never replay focus after
    // it has placed the native caret or started a drag selection.
    if (selected && editable && !mathRoot.current?.contains(document.activeElement))
      activateRef.current();
  }, [selected, editable]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for outside pointer and focus events on the document while editing
  useEffect(() => {
    if (!editing) return;
    const outside = (event: Event) => {
      // Document focus is also used to extend a deliberate drag selection.
      if (
        event.type === "focusin" &&
        (event.target === editor.view.dom ||
          mathPointerId.current !== null ||
          externalSelection.current !== null)
      )
        return;
      const path = event.composedPath();
      const completionOwner = latexSelectEventOwner(event);
      if (
        path.includes(mathRoot.current!) ||
        path.includes(mathBar.current!) ||
        (completionOwner && mathRoot.current?.contains(completionOwner)) ||
        isLatexEditingMenuEvent(event, editor.view.dom)
      )
        return;
      // MathLive mounts command suggestions on document.body, outside the node.
      if (
        path.some(
          (target) => target instanceof Element && target.id === "mathlive-suggestion-popover",
        )
      )
        return;
      dismiss(
        event instanceof PointerEvent &&
          event.shiftKey &&
          event.target instanceof Element &&
          editor.view.dom.contains(event.target),
      );
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [editing, editor, dismiss]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases pointer selection, external selection, and the active-math registration on unmount
  useEffect(
    () => () => {
      stopPointerSelection.current?.();
      stopExternalSelection.current?.();
      activeMath.deactivate(activationId);
    },
    [activeMath, activationId],
  );

  const finish = (direction: -1 | 1 = 1) => {
    if (!mathField.current?.flush()) return;
    mathField.current.clearSelection();
    activeMath.deactivate(activationId);
    setEditing(false);
    setSourceOpen(false);
    setPaletteRequest(0);
    const position = getPos();
    if (position === undefined || editor.isDestroyed) return;
    const current = editor.state.doc.nodeAt(position);
    if (!current) return;
    const boundary = direction > 0 ? position + current.nodeSize : position;
    const transaction = editor.state.tr;
    const adjacent =
      direction > 0
        ? transaction.doc.resolve(boundary).nodeAfter
        : transaction.doc.resolve(boundary).nodeBefore;
    if (display && !adjacent?.isTextblock && editor.isEditable) {
      const paragraph = editor.schema.nodes.paragraph!.create();
      transaction.insert(boundary, paragraph);
      transaction.setSelection(TextSelection.create(transaction.doc, boundary + 1));
    } else {
      transaction.setSelection(Selection.near(transaction.doc.resolve(boundary), direction));
    }
    editor.view.dispatch(transaction.scrollIntoView());
    moveFocus(() => (editor.isDestroyed ? null : editor.view));
  };

  const extendOutside = (direction: -1 | 1) => {
    const position = getPos();
    if (position === undefined || editor.isDestroyed) return false;
    const doc = editor.state.doc;
    const current = doc.nodeAt(position);
    if (!current) return false;
    const end = position + current.nodeSize;
    const anchor = direction > 0 ? position : end;
    const head = direction > 0 ? end : position;
    const nextSelection = selectionIncludingLatexObject(doc, position, anchor, head, direction);
    suppressSelectedActivation.current = nextSelection instanceof NodeSelection;
    mathField.current?.clearSelection();
    editor.view.dispatch(editor.state.tr.setSelection(nextSelection));
    activeMath.deactivate(activationId);
    setEditing(false);
    setPaletteRequest(0);
    moveFocus(() => (editor.isDestroyed ? null : editor.view));
    return true;
  };

  const startPointerSelection = (event: ReactPointerEvent<HTMLElement>) => {
    if (
      event.button !== 0 ||
      !editable ||
      !event.nativeEvent
        .composedPath()
        .some((target) => target instanceof Element && target.tagName === "MATH-FIELD")
    )
      return;
    stopPointerSelection.current?.();
    mathPointerId.current = event.pointerId;
    const pointerId = event.pointerId;
    let outside = false;
    const move = (movement: PointerEvent) => {
      const field = mathRoot.current?.querySelector("math-field");
      const rect = field?.getBoundingClientRect();
      if (!rect) return;
      if (pointerInsideLatexObject(movement, rect)) {
        setLatexObjectDragSelection(editor.view, null);
        if (outside) {
          outside = false;
          setDragOutside(false);
          // The math field still owns the original drag anchor. Restoring its
          // focus lets its pointer handler derive the smaller selection again.
          mathField.current?.focus();
        }
        return;
      }
      const position = getPos();
      if (position === undefined || editor.isDestroyed) return;
      const nextSelection = latexObjectSelectionAtPointer(editor.view, position, movement, rect);
      if (!nextSelection) return;
      suppressSelectedActivation.current = nextSelection instanceof NodeSelection;
      if (!outside) {
        outside = true;
        setDragOutside(true);
        mathField.current?.clearSelection();
        editor.view.focus();
      }
      movement.preventDefault();
      // Once the drag leaves the field, document selection owns the gesture;
      // the field's selection handler must not repaint a partial formula over it.
      movement.stopImmediatePropagation();
      setLatexObjectDragSelection(editor.view, nextSelection);
      editor.view.dispatch(editor.state.tr.setSelection(nextSelection).setMeta("pointer", true));
    };
    const stop = () => {
      const endedOutside = outside;
      stopPointerSelection.current = null;
      mathPointerId.current = null;
      if (endedOutside) {
        mathField.current?.cancelPointerSelection();
        mathField.current?.clearSelection();
        setDragOutside(false);
        activeMath.deactivate(activationId);
        setEditing(false);
        setPaletteRequest(0);
        editor.view.focus();
      }
    };
    const release = captureLatexObjectDrag(pointerId, move, stop);
    stopPointerSelection.current = () => {
      release();
      mathPointerId.current = null;
      setDragOutside(false);
    };
  };

  const selectThroughMath = (anchor: number) => {
    const position = getPos();
    if (typeof position !== "number" || editor.isDestroyed) return;
    const doc = editor.state.doc;
    const current = doc.nodeAt(position);
    if (!current) return;
    const end = position + current.nodeSize;
    if (anchor >= position && anchor <= end) return;
    const head = anchor < position ? end : position;
    const selection = selectionIncludingLatexObject(
      doc,
      position,
      anchor,
      head,
      anchor < position ? 1 : -1,
    );
    if (selection.from <= position && selection.to >= end && !editor.state.selection.eq(selection))
      editor.view.dispatch(editor.state.tr.setSelection(selection));
  };

  const extendExternalSelection = (event: ReactPointerEvent<HTMLElement>) => {
    if (!(event.buttons & 1) || event.pointerId === mathPointerId.current) return;
    if (externalSelection.current && externalSelection.current.id !== event.pointerId)
      stopExternalSelection.current?.();
    const position = getPos();
    if (typeof position !== "number") return;
    const anchor =
      externalSelection.current?.id === event.pointerId
        ? externalSelection.current.anchor
        : editor.state.selection.anchor;
    if (anchor >= position && anchor <= position + node.nodeSize) return;
    if (!externalSelection.current) {
      const pointerId = event.pointerId;
      const release = (finished: PointerEvent) => {
        if (finished.pointerId !== pointerId) return;
        const pending = externalSelection.current;
        stopExternalSelection.current?.();
        if (!pending || finished.type !== "pointerup") return;
        const bounds = mathRoot.current?.getBoundingClientRect();
        if (
          bounds &&
          finished.clientX >= bounds.left &&
          finished.clientX <= bounds.right &&
          finished.clientY >= bounds.top &&
          finished.clientY <= bounds.bottom
        )
          queueMicrotask(() => selectThroughMath(pending.anchor));
      };
      stopExternalSelection.current = () => {
        document.removeEventListener("pointerup", release, true);
        document.removeEventListener("pointercancel", release, true);
        externalSelection.current = null;
        stopExternalSelection.current = null;
      };
      document.addEventListener("pointerup", release, true);
      document.addEventListener("pointercancel", release, true);
    }
    if (!externalSelection.current) {
      mathField.current?.clearSelection();
      activeMath.deactivate(activationId);
      setEditing(false);
      setPaletteRequest(0);
      editor.view.focus();
    }
    externalSelection.current = { id: event.pointerId, anchor };
    selectThroughMath(anchor);
    event.preventDefault();
    event.stopPropagation();
  };

  const publishSource = (value: string) => {
    if (!editor.isEditable) return;
    sourceDraftEdited.current = true;
    const tex = mathColorSource(
      display ? value.trim() : value,
      commandContext.macros,
      commandContext.source,
    );
    const parsed = parseLatexVisualMathSource(
      latexVisualMathSource({ ...attributes, tex }, display),
      display,
    );
    if (!parsed) {
      setSourceError(
        gt`Not saved: numbering, labels and command definitions belong in the document source.`,
      );
      return;
    }
    // Keep half-typed delimiters local instead of sending a rejected edit to
    // the document and showing a document-wide warning on every keystroke.
    const projected = projectLatexVisualDocument(
      latexVisualMathSource({ ...attributes, tex }, display),
    ).content.content;
    const formula = display ? projected?.[0] : projected?.[0]?.content?.[0];
    if (
      projected?.length !== 1 ||
      (!display && projected[0]?.content?.length !== 1) ||
      formula?.type !== node.type.name ||
      String(formula.attrs?.tex ?? "").trim() !==
        (attributes.numberingSource ? (projectMathNumbering(tex)?.tex ?? tex) : tex).trim()
    ) {
      setSourceError(
        attributes.numberingSource
          ? gt`Keep the existing equation rows and label positions to save. Your input is kept here.`
          : gt`Not saved yet. Complete the formula without its outer math delimiters.`,
      );
      return;
    }
    updateAttributes({ tex });
    const position = getPos();
    const accepted = position === undefined ? null : editor.state.doc.nodeAt(position);
    setSourceError(accepted?.attrs.tex === tex ? null : mathSaveRefusal);
  };

  const applyCompletion = (completion: LatexSourceChoice) => {
    const previous = sourceEditor.current?.value ?? draft;
    const next =
      previous.slice(0, completion.from) + completion.replacement + previous.slice(completion.to);
    const nextCaret = completion.from + completion.caret;
    setDraft(next);
    if (sourceEditor.current) {
      sourceEditor.current.value = next;
      sourceEditor.current.setSelectionRange(nextCaret, nextCaret);
    }
    publishSource(next);
    moveFocus(
      () => sourceEditor.current && selectingField(sourceEditor.current, nextCaret, nextCaret),
      { afterRender: true },
    );
  };
  const completionApply = useRef(applyCompletion);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the completion apply callback for the textarea completion to call
  useLayoutEffect(() => {
    completionApply.current = applyCompletion;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs completion on the source textarea DOM node while the source editor is open
  useEffect(() => {
    const field = sourceEditor.current;
    if (!editing || !sourceOpen || !field) return;
    return installLatexTextareaCompletion(
      field,
      (choice) => completionApply.current(choice),
      () => completionContext.current,
    );
  }, [editing, sourceOpen]);

  const changeType = (value: string) => {
    if (!value.startsWith("inline-") && !editor.schema.nodes.latexDisplayMath) {
      setShortcutHint(gt`Use inline math inside a table cell.`);
      return;
    }
    if (attributes.numberingSource) {
      setSourceError(
        gt`Change the equation type in Source to keep its labels and numbering commands.`,
      );
      return;
    }
    if (!mathField.current?.flush()) return;
    const position = getPos();
    if (position === undefined) return;
    const current = editor.state.doc.nodeAt(position);
    if (!current) return;
    const inline = value.startsWith("inline-");
    const align = value === "aligned-equations";
    if (align && isAlignedMath(String(current.attrs.tex ?? ""), attributes.environment)) return;
    const nextAttributes = mathPlacementAttributes(
      String(current.attrs.tex ?? ""),
      attributes.environment,
      value,
    );
    if (!nextAttributes) return;
    if (inline === !display) {
      updateAttributes(nextAttributes);
      setDraft(nextAttributes.tex);
      setSourceError(null);
      return;
    }
    if (display) {
      const inlineNode = editor.schema.nodes.latexInlineMath?.create(nextAttributes);
      const paragraph = inlineNode ? editor.schema.nodes.paragraph?.create(null, inlineNode) : null;
      if (paragraph) {
        const transaction = editor.state.tr.replaceWith(
          position,
          position + node.nodeSize,
          paragraph,
        );
        transaction.setSelection(NodeSelection.create(transaction.doc, position + 1));
        editor.view.dispatch(transaction);
      }
      return;
    }
    const resolved = editor.state.doc.resolve(position);
    if (resolved.parent.type.name !== "paragraph") {
      setSourceError(gt`Move this formula into normal text before making it a separate equation.`);
      return;
    }
    const displayNode = editor.schema.nodes.latexDisplayMath?.create(nextAttributes);
    if (displayNode) {
      const before = resolved.parent.cut(0, resolved.parentOffset);
      const after = resolved.parent.cut(resolved.parentOffset + current.nodeSize);
      const nodes = [
        ...(before.content.size ? [before] : []),
        displayNode,
        ...(after.content.size ? [after] : []),
      ];
      const transaction = editor.state.tr.replaceWith(resolved.before(), resolved.after(), nodes);
      transaction.setSelection(
        NodeSelection.create(
          transaction.doc,
          resolved.before() + (before.content.size ? before.nodeSize : 0),
        ),
      );
      editor.view.dispatch(transaction);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this active-math editor record into the active-math registry
  useLayoutEffect(() => {
    const next: ActiveMathEditor = {
      id: activationId,
      insert: (tex) => {
        setSourceOpen(false);
        mathField.current?.insert(tex);
      },
      changeType,
      command: (command) => mathField.current?.command(command) ?? false,
      toggleTextFormat: (format) =>
        !sourceOpen && (mathField.current?.toggleTextFormat(format) ?? false),
      textFormatActive: (format) => mathField.current?.textFormatActive(format) ?? false,
      formattingAvailable: !sourceOpen,
      flush: () => mathField.current?.flush() ?? false,
      dismiss,
      focus: () => mathField.current?.focus(),
      undo: (redo) => {
        mathField.current?.command(redo ? "redo" : "undo");
      },
      symbols: () => {
        setSourceOpen(false);
        setPaletteRequest((value) => value + 1);
      },
    };
    controls.current = next;
    activeMath.update(next);
  });

  const sourceShortcut = useRef<(id: string) => boolean>(() => false);
  const runSourceShortcut = (id: string) => {
    const field = sourceEditor.current;
    if (!field || !editor.isEditable) return false;
    if (id === "math.palette") {
      setSourceOpen(false);
      setPaletteRequest((value) => value + 1);
      return true;
    }
    if (id === "math.inline" || id === "math.display") {
      changeType(id === "math.inline" ? "inline-paren" : "display-bracket");
      return true;
    }
    const source = field.value;
    const selection = { from: field.selectionStart, to: field.selectionEnd };
    const custom = getKeyboardPreferences().preferences.customMath?.find(
      (entry) => entry.id === id,
    );
    const command = mathCommand(id);
    const edit = custom
      ? customMathEdit(custom, source, selection)
      : command
        ? commandEdit(command, source, selection)
        : id.startsWith("math.matrix.")
          ? matrixEdit(source, selection, id.slice("math.matrix.".length) as MatrixAction, display)
          : null;
    if (!edit) return false;
    const next = source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
    setDraft(next);
    publishSource(next);
    moveFocus(
      () =>
        sourceEditor.current === field && field.value === next
          ? selectingField(field, edit.selection.from, edit.selection.to)
          : null,
      { afterRender: true },
    );
    return true;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the source shortcut callback for the shortcut host to call
  useLayoutEffect(() => {
    sourceShortcut.current = runSourceShortcut;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches the math shortcut host to the source textarea DOM node while the source editor is open
  useEffect(() => {
    const field = sourceEditor.current;
    if (!field || !sourceOpen || !editing) return;
    return attachShortcutHost(field, "math", {
      capture: true,
      feedback: setShortcutHint,
      accepts: (event) => editor.isEditable && !event.isComposing,
      execute: (id) => sourceShortcut.current(id),
    });
  }, [sourceOpen, editing, editor, setShortcutHint]);

  const numbered = latexDisplayMathKind(attributes.environment)?.numbered === true;
  const equationSource = latexVisualMathSource(attributes, display);
  const referenceLabel = display ? singleMathReferenceLabel(equationSource) : null;
  const structureRestriction =
    attributes.numberingSource && referenceLabel === null
      ? gt`Edit imported row numbering in Source to preserve its labels and tags.`
      : null;
  const numberingProtected = Boolean(
    attributes.numberingSource && withMathNumbering(equationSource, !numbered) === null,
  );
  const changeNumbering = () => {
    if (sourceError || numberingProtected || !mathField.current?.flush()) return;
    const position = getPos();
    const current = position === undefined ? null : editor.state.doc.nodeAt(position);
    if (!current) return;
    const source = latexVisualMathSource(
      { ...current.attrs, tex: String(current.attrs.tex ?? "") },
      true,
    );
    const next = withMathNumbering(source, !numbered);
    const parsed = next === null ? null : parseLatexVisualMathSource(next, true);
    if (parsed) {
      updateAttributes({ numbering: null, numberingSource: null, environment: null, ...parsed });
      setDraft(parsed.tex);
      setSourceError(null);
    } else {
      // Existing align/gather blocks retain their row structure and numbering scope.
      const environment = attributes.environment;
      changeType(
        environment && /^(?:align|gather|multline|flalign)$/u.test(environment)
          ? `environment:${environment}*`
          : environment && /^(?:align|gather|multline|flalign)\*$/u.test(environment)
            ? `environment:${environment.slice(0, -1)}`
            : numbered
              ? "display-bracket"
              : "environment:equation",
      );
    }
  };
  const changeReferenceLabel = (label: string) => {
    if (sourceError || label === referenceLabel) return;
    if (!mathField.current?.flush()) return;
    const position = getPos();
    const current = position === undefined ? null : editor.state.doc.nodeAt(position);
    if (!current) return;
    const source = latexVisualMathSource(
      { ...current.attrs, tex: String(current.attrs.tex ?? "") },
      true,
    );
    const next = withMathReferenceLabel(source, label);
    const parsed = next === null ? null : parseLatexVisualMathSource(next, true);
    if (parsed) updateAttributes({ numbering: null, numberingSource: null, ...parsed });
  };

  const structureActions = mathContext
    ? (
        [
          ["addRowAfter", gt`Add row below`],
          ["removeRow", gt`Remove row`],
          ["addColumnAfter", gt`Add column after`],
          ["removeColumn", gt`Remove column`],
        ] as const
      ).map(([command, label]) => ({
        command,
        label,
        reason: structureRestriction ?? mathStructureCommandReason(mathContext, command, messages),
        run: () => {
          if (!mathField.current?.command(command))
            setShortcutHint(gt`Place the caret in the cell you want to change.`);
        },
      }))
    : [];
  const toolbarHost =
    editing && editable
      ? editor.view.dom
          .closest(".scient-latex-visual-workspace")
          ?.querySelector(".scient-latex-context-tools-slot")
      : null;
  const toolbar = toolbarHost
    ? createPortal(
        <div
          ref={mathBar}
          className="scient-latex-context-toolbar scient-latex-math-bar"
          role="toolbar"
          aria-label={gt`Math tools`}
          data-context-name={display ? gt`Equation` : gt`Inline math`}
          data-context-presentation="inline"
          onClick={(event) => event.stopPropagation()}
        >
          <button
            className={dockButtonClass(sourceOpen)}
            aria-pressed={sourceOpen}
            aria-expanded={sourceOpen}
            aria-label={gt`Edit formula as LaTeX`}
            type="button"
            onClick={() => {
              if (sourceOpen) {
                // The formula's field mounts in this commit and takes focus in this task.
                flushSync(() => setSourceOpen(false));
                if (!sourceError) mathField.current?.focus();
              } else {
                if (!sourceError || !sourceDraftEdited.current) {
                  mathField.current?.flush();
                  // The field can retain input refused by the document guard.
                  // Show that live formula rather than the last accepted node.
                  setDraft(
                    mathEnvironmentBody(
                      mathField.current?.getSource() ?? attributes.tex,
                      attributes.environment,
                    ),
                  );
                }
                // The source field opens and takes focus in this task, so the next keys edit it.
                openFieldNow(
                  () => setSourceOpen(true),
                  () => sourceEditor.current,
                );
              }
            }}
          >
            <T>Edit LaTeX</T>
            {sourceOpen ? (
              <ChevronDown className="size-3 shrink-0 opacity-60" />
            ) : (
              <ChevronUp className="size-3 shrink-0 opacity-60" />
            )}
          </button>
          {display && (
            <>
              <DockDivider />
              <div className="flex h-6 shrink-0 items-center gap-1.5">
                <label htmlFor={`${activationId}-numbering`}>
                  <T>Numbered</T>
                </label>
                <ScientTooltip
                  content={
                    numberingProtected
                      ? gt`Edit imported row numbering and tags in Source.`
                      : numbered
                        ? gt`Numbering is on. Click to turn it off.`
                        : gt`Numbering is off. Click to turn it on.`
                  }
                >
                  <Switch
                    id={`${activationId}-numbering`}
                    size="xs"
                    data-latex-number-toggle=""
                    aria-label={gt`Numbered`}
                    checked={numbered}
                    disabled={numberingProtected || Boolean(sourceError)}
                    onMouseDown={(event) => {
                      if (mathRoot.current?.contains(document.activeElement))
                        event.preventDefault();
                    }}
                    onCheckedChange={changeNumbering}
                  />
                </ScientTooltip>
              </div>
            </>
          )}
          {display && numbered && referenceLabel !== null && (
            <>
              <DockDivider />
              <LatexReferenceLabelControl
                label={gt`Equation reference label`}
                value={referenceLabel}
                disabled={!editable || Boolean(sourceError)}
                allowEmpty
                commitOn="blur"
                isAvailable={(value) =>
                  !value ||
                  value === referenceLabel ||
                  !latexEquationReferencesKey.getState(editor.state)?.labels.has(value)
                }
                draftKey={`${activeMath.draftKey}:math:${getPos() ?? activationId}:label`}
                onCommit={changeReferenceLabel}
                onEdit={() => setSourceOpen(false)}
              />
            </>
          )}
          {mathContext && !sourceOpen && (
            <>
              <DockDivider />
              <DockMenu
                commandScope="latex"
                label={gt`Rows & columns`}
                side="top"
                icon={
                  <span>
                    <T>Rows &amp; columns</T>
                  </span>
                }
              >
                {structureActions.map(({ command, label, reason, run }) => (
                  <DockCommandItem
                    key={command}
                    disabled={Boolean(reason)}
                    title={reason ?? undefined}
                    onClick={run}
                  >
                    {label}
                  </DockCommandItem>
                ))}
              </DockMenu>
            </>
          )}
          <LatexMathPalette
            showTrigger={false}
            openRequest={paletteRequest}
            onOpenRequestHandled={(request) =>
              setPaletteRequest((pending) => (pending === request ? 0 : pending))
            }
            sourceOpen={sourceOpen}
            onOpen={() => setSourceOpen(false)}
            onInsert={(symbol) =>
              symbol.action
                ? mathField.current?.command(symbol.action)
                : mathField.current?.insert(symbol.latex)
            }
            onReturnToMath={() => mathField.current?.focus()}
          />
          {editing && sourceOpen ? (
            <div
              className="scient-latex-math-source-popover scient-content-scrollbar"
              role="dialog"
              aria-label={display ? gt`Equation source` : gt`Inline math source`}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.nativeEvent.isComposing) return;
                if (
                  event.key === "Escape" ||
                  (event.key === "Enter" && (event.ctrlKey || event.metaKey))
                ) {
                  event.preventDefault();
                  if (!sourceError) {
                    // The formula's field mounts in this commit and takes focus in this task.
                    flushSync(() => setSourceOpen(false));
                    mathField.current?.focus();
                  }
                }
              }}
            >
              <LatexSourceResizeHandle
                field={sourceEditor}
                onResize={(height) => {
                  if (sourceEditor.current) sourceEditor.current.style.height = `${height}px`;
                }}
              />
              <textarea
                ref={sourceEditor}
                className="scient-content-scrollbar"
                aria-label={gt`LaTeX formula code`}
                aria-invalid={Boolean(sourceError)}
                spellCheck={false}
                readOnly={!editable}
                autoCapitalize="off"
                autoCorrect="off"
                value={draft}
                rows={Math.min(8, Math.max(2, draft.split("\n").length))}
                onChange={(event) => {
                  setDraft(event.currentTarget.value);
                  if (!(event.nativeEvent as InputEvent).isComposing)
                    publishSource(event.currentTarget.value);
                }}
                onCompositionEnd={(event) => publishSource(event.currentTarget.value)}
              />
              {sourceError ? (
                <div className="scient-latex-math-source-error" role="alert">
                  {displayedSourceError}
                </div>
              ) : null}
            </div>
          ) : null}

          {sourceError && !sourceOpen ? (
            <div className="scient-latex-math-bar-error" role="status">
              {displayedSourceError}
            </div>
          ) : null}
        </div>,
        toolbarHost,
      )
    : null;
  return (
    <NodeViewWrapper
      ref={mathRoot}
      data-latex-context-root={activationId}
      as={display ? "div" : "span"}
      className={display ? "scient-latex-visual-display-math" : "scient-latex-visual-inline-math"}
      contentEditable={false}
      data-selected={selected || editing || undefined}
      data-document-selected={
        selectedByDocument || ((!editing || dragOutside) && selected) || undefined
      }
      data-empty={!attributes.tex.trim() || undefined}
      data-equation-numbered={hasEquationNumbers || undefined}
      onPointerDownCapture={startPointerSelection}
      onPointerMoveCapture={extendExternalSelection}
      onClick={(event: MouseEvent<HTMLElement>) => {
        // MathLive already placed the caret (or drag selection) at the clicked
        // symbol. Only clicks in the surrounding whitespace need help focusing.
        if (
          event.nativeEvent
            .composedPath()
            .some((target) => target instanceof Element && target.tagName === "MATH-FIELD")
        )
          return;
        if (display) {
          const fieldBounds = mathRoot.current
            ?.querySelector("math-field,.scient-latex-math-preview:not([hidden])")
            ?.getBoundingClientRect();
          if (fieldBounds && event.clientX > fieldBounds.right + 4) {
            finish(1);
            return;
          }
          if (fieldBounds && event.clientX < fieldBounds.left - 4) {
            finish(-1);
            return;
          }
        }
        activate();
      }}
    >
      <LatexMathField
        ref={mathField}
        draftKey={`${activeMath.draftKey}:math:${getPos() ?? activationId}`}
        value={mathFieldSource(attributes.tex, attributes.environment)}
        display={display}
        editing={editable && editing && !sourceOpen && !dragOutside}
        disabled={!editable}
        structureDisabledReason={structureRestriction}
        onContextChange={(next) =>
          setMathContext((previous) =>
            previous?.environment === next?.environment &&
            previous?.row === next?.row &&
            previous?.column === next?.column &&
            previous?.rows === next?.rows &&
            previous?.columns === next?.columns
              ? previous
              : next,
          )
        }
        onFormattingChange={(state) => activeMath.formatChanged(activationId, state)}
        formatCopiedMath={(tex) =>
          latexVisualMathSource(
            {
              ...attributes,
              numbering: null,
              numberingSource: null,
              tex: mathEnvironmentBody(tex, attributes.environment),
            },
            display,
          )
        }
        parsePastedMath={(source) => {
          const parsed = latexMathClipboardSource(source);
          return parsed
            ? mathFieldSource(parsed.attributes.tex, parsed.attributes.environment ?? null)
            : null;
        }}
        onShortcutHint={setShortcutHint}
        onShortcut={(command) => {
          if (command === "math.palette") {
            setSourceOpen(false);
            setPaletteRequest((value) => value + 1);
            return true;
          }
          if (command === "math.inline" || command === "math.display") {
            changeType(command === "math.inline" ? "inline-paren" : "display-bracket");
            return true;
          }
          return false;
        }}
        onFocus={() => activate(false)}
        onExit={finish}
        onExtendOutside={extendOutside}
        onUndo={(redo) => {
          if (!mathField.current?.flush()) return false;
          return redo ? editor.commands.redo() : editor.commands.undo();
        }}
        onRemoveEmpty={(direction) => {
          if (!mathField.current?.isEmpty()) return false;
          const position = getPos();
          if (position === undefined || !editor.isEditable || editor.isDestroyed) return false;
          const current = editor.state.doc.nodeAt(position);
          if (!current || current.type !== node.type) return false;
          const transaction = editor.state.tr.delete(position, position + current.nodeSize);
          const boundary = Math.min(position, transaction.doc.content.size);
          const caret =
            Selection.findFrom(transaction.doc.resolve(boundary), direction, true) ??
            Selection.findFrom(transaction.doc.resolve(boundary), -direction, true);
          if (caret) transaction.setSelection(caret);
          else {
            transaction.insert(boundary, editor.schema.nodes.paragraph!.create());
            transaction.setSelection(TextSelection.create(transaction.doc, boundary + 1));
          }
          editor.view.dispatch(transaction.scrollIntoView());
          if (!editor.state.doc.eq(transaction.doc)) return false;
          activeMath.deactivate(activationId);
          moveFocus(() => (editor.isDestroyed ? null : editor.view));
          return true;
        }}
        onChange={(tex, baseline, kept) => {
          const published = mathEnvironmentBody(tex, attributes.environment);
          // The field wraps an environment's body: what the user kept of the body.
          const wrapper = latexDisplayMathKind(attributes.environment)?.field;
          const keptBody =
            kept === null || published === tex
              ? kept
              : wrapper
                ? mathFieldKeptInside(kept, wrapper.opening, wrapper.closing, baseline, tex)
                : null;
          const position = getPos();
          // A late publication from a view the document has since replaced
          // must not write through its stale position.
          const live = position === undefined ? null : editor.state.doc.nodeAt(position);
          // Only the bytes the user changed are written; the rest keeps its authored spelling.
          const body = narrowMathFieldEdit(
            String((live?.type === node.type ? live : node).attrs.tex ?? ""),
            mathEnvironmentBody(baseline, attributes.environment),
            published,
            keptBody,
          );
          if (body !== null && editor.isEditable && live?.type === node.type) {
            if (body !== live.attrs.tex) updateAttributes({ tex: body });
          }
          const accepted = String(
            (position === undefined ? node : editor.state.doc.nodeAt(position))?.attrs.tex ??
              node.attrs.tex ??
              "",
          );
          const saved = body !== null && accepted.trim() === body.trim();
          sourceDraftEdited.current = false;
          setSourceError(saved ? null : mathSaveRefusal);
          setDraft(saved ? accepted : published);
          return {
            accepted: saved,
            value: mathFieldSource(accepted, attributes.environment),
          };
        }}
      />
      {hasEquationNumbers && equationRows && (
        <span className="scient-latex-equation-numbers" contentEditable={false}>
          {equationRows.map((row, index) => (
            <span
              // oxlint-disable-next-line react/no-array-index-key -- These are layout slots aligned to math rows, including repeated unnumbered rows.
              key={index}
              data-latex-equation-row={index}
              aria-label={row.number ? gt`Equation ${{ number: row.number }}` : undefined}
            >
              {row.display ?? ""}
            </span>
          ))}
        </span>
      )}
      {toolbar}
    </NodeViewWrapper>
  );
}

/** Sent by Insert › Footnote to the new note's view, which opens its text field. */
const LATEX_EDIT_FOOTNOTE_TEXT = "scient-latex-edit-footnote-text";

/** A formula's reading view, or its editor view where it has no reading view. */
const MATH_VIEW =
  "[data-math-reading-view], .scient-latex-visual-inline-math, .scient-latex-visual-display-math";

/**
 * Opens the node view at the selection of `editor` once the views this task's
 * transactions made have rendered (Tiptap renders them a microtask late), through
 * `moveFocus`, so focus is inside it before the next input event.
 */
function withSelectedNodeView(
  editor: Editor,
  selector: string,
  open: (view: HTMLElement) => void,
  orElse?: () => void,
) {
  let opened: HTMLElement | null = null;
  moveFocus(
    () => {
      if (editor.isDestroyed) return null;
      const dom = editor.view.nodeDOM(editor.state.selection.from);
      const view =
        dom instanceof HTMLElement
          ? dom.matches(selector)
            ? dom
            : dom.querySelector<HTMLElement>(selector)
          : null;
      if (!view) return null;
      if (opened !== view) {
        opened = view;
        open(view);
      }
      const active = view.ownerDocument.activeElement;
      return active instanceof HTMLElement && view.contains(active) ? active : null;
    },
    { afterRender: true, preventScroll: true, ...(orElse ? { orElse } : {}) },
  );
}

const INSERTED_FIELD =
  'textarea:not(:disabled), input:not([type="hidden"]):not(:disabled), [contenteditable="true"], math-field';

/**
 * After an insert left an object selected: its first text field takes focus, or, when it
 * has none, a caret after it does, in this task, so the next key never replaces it.
 */
function openInsertedObject(editor: Editor, at: "start" | number = "start") {
  const inserted = editor.state.selection;
  if (!(inserted instanceof NodeSelection)) return;
  withSelectedNodeView(
    editor,
    INSERTED_FIELD,
    (field) => {
      if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
        field.focus({ preventScroll: true });
        const caret = at === "start" ? 0 : Math.min(at, field.value.length);
        field.setSelectionRange(caret, caret);
      } else if (field.tagName === "MATH-FIELD" || !(field as { editor?: Editor }).editor)
        field.focus({ preventScroll: true });
      else focusInlineField(field, at);
    },
    () => {
      if (editor.isDestroyed || !editor.state.selection.eq(inserted)) return;
      const after = Selection.findFrom(editor.state.doc.resolve(inserted.to), 1, true);
      editor.view.dispatch(
        editor.state.tr.setSelection(after ?? new GapCursor(editor.state.doc.resolve(inserted.to))),
      );
      editor.view.focus();
    },
  );
}

/**
 * Ends the current undo step, so a command's transaction and the typing after it are
 * steps of their own however fast the typing follows.
 */
function closeUndoStep(editor: Editor) {
  if (!editor.isDestroyed) editor.view.dispatch(closeHistory(editor.state.tr));
}

/** Focuses a table cell or note field now, caret at `at`; Tiptap's own focus waits a frame. */
function focusInlineField(field: HTMLElement | null | undefined, at: "start" | "end" | number) {
  const inner = (field as (HTMLElement & { editor?: Editor }) | null | undefined)?.editor;
  if (inner && !inner.isDestroyed) {
    const { doc } = inner.state;
    inner.view.dispatch(
      inner.state.tr.setSelection(
        at === "start"
          ? Selection.atStart(doc)
          : at === "end"
            ? Selection.atEnd(doc)
            : Selection.near(doc.resolve(Math.min(1 + at, doc.content.size))),
      ),
    );
    inner.view.focus();
  } else field?.focus({ preventScroll: true });
}

function inlineReferenceTarget(state: EditorState, name: string, argument: string) {
  if (!LATEX_REFERENCE_COMMANDS.has(name)) return null;
  const references = latexEquationReferencesKey.getState(state);
  const target =
    (name === "hyperlink"
      ? references?.anchors?.get(argument)
      : references?.labels.get(argument)) ?? null;
  return name === "subref" && target?.panelIndex === undefined ? null : target;
}

function LatexInlineCommandView({
  node,
  updateAttributes,
  selected,
  editor,
  getPos,
}: NodeViewProps) {
  const gt = useGT();
  const editable = useEditorEditable(editor);
  const referenceEditor = useContext(LatexInlineOwnerContext) ?? editor;
  const imageWorkspace = useContext(LatexWorkspaceContext);
  const sourceOwner = useContext(LatexAuthoringContext);
  const name = String(node.attrs.name ?? "command");
  const [textEditing, setTextEditing] = useState(false);
  const [editingText, setEditingText] = useState<string | null>(null);
  const argument = String(node.attrs.argument ?? "");
  const citation = latexCitationParts(String(node.attrs.raw ?? ""));
  const referenceManager = useContext(LatexReferencesContext);
  const citationOpener = citation ? (referenceManager?.citationOpener ?? null) : null;
  const pendingCitation = useRef<ReadonlyArray<CitationItem> | null>(null);
  const citationTargets = useLatexReferenceState(
    name === "cite" ? referenceEditor : null,
    (current) => {
      const references = current && latexEquationReferencesKey.getState(current.state);
      return name === "cite" && references?.manualCitations
        ? argument.split(",").map((value) => {
            const key = value.trim();
            const target = references.citations.get(key);
            return { key, target: target ? { number: target.number } : null };
          })
        : null;
    },
  );
  const equationReference = useLatexReferenceState(
    LATEX_REFERENCE_COMMANDS.has(name) ? referenceEditor : null,
    (current) => {
      const target = current && inlineReferenceTarget(current.state, name, argument);
      // Moving a target while typing does not change its printed reference.
      // Resolve its live position only when the user follows the reference.
      return target
        ? {
            number: target.number,
            kind: target.kind,
            title: target.title,
            panelIndex: target.panelIndex,
            panelNumber: target.panelNumber,
          }
        : null;
    },
  );
  const referencePage = useEditorState({
    editor: name === "pageref" ? referenceEditor : null,
    selector: ({ editor: current }) => {
      const target =
        current && name === "pageref" && inlineReferenceTarget(current.state, name, argument);
      const page =
        current && target
          ? (visualPageAt(current.state, target.position) ??
            latexPageAt(current.state, target.position))
          : null;
      return page === null ? null : String(page);
    },
  });
  const referenceValue =
    name === "pageref"
      ? referencePage
      : name === "subref"
        ? equationReference?.panelNumber
        : equationReference?.number;
  const footnoteNumber = useLatexReferenceState(name === "footnote" ? editor : null, (current) => {
    const position = getPos();
    return current && typeof position === "number"
      ? (latexEquationReferencesKey.getState(current.state)?.footnotes?.get(position)?.number ??
          null)
      : null;
  });
  const statementLabel = useLatexReferenceState(name === "label" ? editor : null, (current) => {
    if (name !== "label" || !current) return false;
    const position = getPos();
    if (typeof position !== "number") return false;
    const resolved = current.state.doc.resolve(position);
    for (let depth = resolved.depth; depth > 0; depth--)
      if (resolved.node(depth).type.name === "latexScientific") return true;
    return false;
  });
  // The title is LaTeX's printed name for the target (Figure, Section…), which follows the document.
  const referenceNumber = equationReference?.number ?? argument;
  const referenceGoTo =
    equationReference && equationReference.kind !== "equation"
      ? equationReference.title
        ? gt`Go to ${{ title: equationReference.title }} ${{ number: referenceNumber }}`
        : gt`Go to statement ${{ number: referenceNumber }}`
      : gt`Go to equation ${{ number: referenceNumber }}`;
  const root = useRef<HTMLSpanElement>(null);
  const footnoteText = name === "footnote" ? metadataText(argument) : null;
  const footnoteEditable = name === "footnote" && latexTableInlineContent(argument) !== null;
  const linkText = String(node.attrs.linkText ?? "");
  const linkPlain = metadataText(linkText);
  const isLink = ["href", "url", "hyperref", "hyperlink"].includes(name);
  const isExternalLink = name === "href" || name === "url";
  const isCrossReference = LATEX_REFERENCE_COMMANDS.has(name);
  const hasLinkText = ["href", "hyperref", "hyperlink", "hypertarget"].includes(name);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for outside pointerdown on the owner document while footnote text editing is open
  useEffect(() => {
    const element = root.current;
    if (name !== "footnote" || !textEditing || !element) return;
    // Native focus can move while the nested editor initializes. Only an
    // explicit outside click closes it; shared menus retain the editing field.
    const outside = (event: PointerEvent) => {
      if (event.composedPath().includes(element) || isLatexEditingMenuEvent(event, element)) return;
      setTextEditing(false);
    };
    element.ownerDocument.addEventListener("pointerdown", outside, true);
    return () => element.ownerDocument.removeEventListener("pointerdown", outside, true);
  }, [name, textEditing]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- positions the inline text editor panel DOM node against the paper and scroll viewport
  useLayoutEffect(() => {
    if (name !== "footnote" || !textEditing) return;
    const panel = root.current?.querySelector<HTMLElement>(".scient-latex-inline-text-editor");
    const paper = root.current?.closest<HTMLElement>(".scient-latex-visual-paper");
    const scroll = paper?.closest<HTMLElement>(".scient-latex-visual-scroll");
    if (!panel || !paper || !scroll) return;
    const position = () => {
      const page = paper.getBoundingClientRect();
      const viewport = scroll.getBoundingClientRect();
      const scale = page.width / paper.offsetWidth;
      const viewportScale = viewport.width / scroll.offsetWidth;
      if (!(scale > 0) || !(viewportScale > 0)) return;
      const left = Math.max(page.left, viewport.left + scroll.clientLeft * viewportScale) + 4;
      const right =
        Math.min(
          page.right,
          viewport.left + (scroll.clientLeft + scroll.clientWidth) * viewportScale,
        ) - 4;
      if (right <= left) return;
      // Keep the marker's anchor, but move the field back inside the clipped
      // paper/pane when a Hebrew or English line ends near an edge.
      panel.style.maxWidth = `${(right - left) / scale}px`;
      panel.style.translate = "";
      const bounds = panel.getBoundingClientRect();
      const shift = Math.min(Math.max(bounds.left, left), right - bounds.width) - bounds.left;
      panel.style.translate = `${shift / scale}px`;
    };
    let cancel: (() => void) | undefined;
    const schedule = () => {
      cancel?.();
      cancel = afterEditorPaint(position);
    };
    const frame = paper.closest(".scient-latex-page-zoom-frame");
    const stopResize = observeResize([paper, panel, scroll, ...(frame ? [frame] : [])], schedule);
    scroll.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    position();
    return () => {
      cancel?.();
      stopResize();
      scroll.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [name, textEditing]);
  const editFootnoteText = () => {
    const position = getPos();
    if (typeof position === "number") navigateToFootnote(editor.view, position, false);
    openFieldNow(
      () => setTextEditing(true),
      () =>
        root.current?.querySelector<HTMLElement>(
          `[aria-label=${JSON.stringify(gt`Footnote text`)}]`,
        ),
      { preventScroll: true },
    );
  };
  const openFootnoteText = useEffectEvent(editFootnoteText);
  // Listening from layout, the note hears Insert › Footnote in the task that mounted it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for Insert › Footnote asking the new note to open its text field
  useLayoutEffect(() => {
    const element = root.current;
    if (name !== "footnote" || !element) return;
    const open = () => openFootnoteText();
    element.addEventListener(LATEX_EDIT_FOOTNOTE_TEXT, open);
    return () => element.removeEventListener(LATEX_EDIT_FOOTNOTE_TEXT, open);
  }, [name]);
  const leaveFootnote = (direction: -1 | 1) => {
    setTextEditing(false);
    const position = getPos();
    if (typeof position === "number")
      editor.commands.setTextSelection(position + (direction > 0 ? node.nodeSize : 0));
    editor.commands.focus(undefined, { scrollIntoView: false });
  };
  if (name === LATEX_SOURCE_PIECE)
    return <LatexSourcePieceView node={node} editor={editor} getPos={getPos} selected={selected} />;
  if (name === "proseMacro") {
    return (
      <NodeViewWrapper as="span" data-paged-passive-root="macro" contentEditable={false}>
        <LatexProsePreview
          source={linkText}
          editor={referenceEditor}
          rootSource={sourceOwner?.source}
        />
      </NodeViewWrapper>
    );
  }
  if (name === "includegraphics" && imageWorkspace) {
    const options = latexGraphicsOptions(linkText);
    return (
      <NodeViewWrapper as="span" className="scient-latex-inline-image" contentEditable={false}>
        <LatexFigureImage
          alt={argument}
          path={argument}
          width={options?.width ?? ""}
          options={linkText}
          workspace={imageWorkspace}
        />
      </NodeViewWrapper>
    );
  }
  if (name === "columnbreak") {
    return (
      <NodeViewWrapper
        as="span"
        className="scient-latex-inline-column-break"
        contentEditable={false}
        aria-label={gt`Column break`}
      />
    );
  }
  if (name === "verb") {
    return (
      <NodeViewWrapper as="span" className="scient-latex-inline-literal" contentEditable={false}>
        <LatexTextField
          aria-label={gt`Inline literal text`}
          rows={1}
          wrap="off"
          spellCheck={false}
          disabled={!editable || linkText === LATEX_LOCKED_LITERAL}
          value={argument}
          onFocus={() => preserveLatexCaret(editor.view)}
          onValueChange={(value) => {
            const position = getPos();
            const raw = inlineLatexLiteralSource(
              value,
              String(node.attrs.raw ?? ""),
              typeof position === "number" &&
                inlineLiteralOutsideArguments(editor.state.doc.resolve(position), node),
            );
            if (raw !== null) updateAttributes({ argument: value, raw });
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === "Escape") {
              event.preventDefault();
              const position = getPos();
              if (typeof position === "number")
                editor.commands.setTextSelection(position + node.nodeSize);
              editor.commands.focus(undefined, { scrollIntoView: false });
            }
          }}
        />
      </NodeViewWrapper>
    );
  }
  return (
    <NodeViewWrapper
      as="span"
      ref={root}
      className={name === "hfill" ? "scient-latex-inline-stretch" : "scient-latex-visual-command"}
      data-selected={selected || undefined}
      data-equation-reference={!!equationReference || undefined}
      data-statement-label={statementLabel || undefined}
      data-prose-command={isLink || name === "footnote" || name === "hypertarget" || undefined}
      data-link={isExternalLink ? "url" : isLink ? "internal" : undefined}
      data-footnote-editor={(name === "footnote" && textEditing) || undefined}
      data-anchor={name === "hypertarget" || undefined}
      data-citation={!!citationTargets || undefined}
      contentEditable={false}
      onMouseDownCapture={(event: MouseEvent<HTMLElement>) => {
        pendingCitation.current = null;
        if (!citation || !citationOpener) return;
        const key =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>("[data-citation-key]")
            : null;
        // Read-only, a plain click opens the source unless it already goes to a reference.
        const reading =
          !editable &&
          event.button === 0 &&
          !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) &&
          key?.dataset.citationTarget === undefined;
        if (!isCitationOpenClick(event) && !reading) return;
        const items = latexCitationOpenItems(
          argument,
          citation.notes,
          key?.dataset.citationKey ?? null,
        );
        if (!citationOpener.opens(items)) return;
        pendingCitation.current = items;
        // The press would select the citation and open its options.
        event.preventDefault();
        event.stopPropagation();
      }}
      onClickCapture={(event: MouseEvent<HTMLElement>) => {
        let items = pendingCitation.current;
        pendingCitation.current = null;
        const key =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>("[data-citation-key]")
            : null;
        // Enter or Space on a citation while reading: a click with no press before it.
        if (!items && event.detail === 0 && !editable && citation && citationOpener) {
          const keyed = latexCitationOpenItems(
            argument,
            citation.notes,
            key?.dataset.citationKey ?? null,
          );
          if (key?.dataset.citationTarget === undefined && citationOpener.opens(keyed)) {
            items = keyed;
          }
        }
        if (!items || !citationOpener) return;
        event.preventDefault();
        event.stopPropagation();
        const position = getPos();
        const before = typeof position === "number" ? editor.state.doc.resolve(position) : null;
        const box = (key ?? event.currentTarget).getBoundingClientRect();
        citationOpener.open(
          items,
          before &&
            latexQuoteBefore(
              before.parent.textBetween(0, before.parentOffset, undefined, "\ufffc"),
            ),
          event.detail === 0
            ? { x: box.left, y: box.bottom }
            : { x: event.clientX, y: event.clientY },
        );
      }}
    >
      {name === "hfill" ? null : textEditing && (hasLinkText || name === "footnote") ? (
        <>
          {name === "footnote" && <sup>{footnoteNumber ?? "*"}</sup>}
          <span className="scient-latex-inline-text-editor">
            {name !== "footnote" && (
              <span className="scient-latex-inline-text-measure" aria-hidden="true">
                {(editingText ?? linkPlain ?? linkText) || "\u200b"}
              </span>
            )}
            {name === "footnote" ? (
              <LatexInlineField
                owner={editor}
                source={argument}
                label={gt`Footnote text`}
                cell="footnote"
                width="paragraph"
                extensions={inlineFieldExtensions}
                disabled={!editable || !footnoteEditable}
                onFocus={() => setTextEditing(true)}
                onChange={(value, edit, history) => {
                  const position = getPos();
                  if (!editable || typeof position !== "number") return false;
                  const current = editor.state.doc.nodeAt(position);
                  if (current?.type !== node.type || current.attrs.name !== "footnote")
                    return false;
                  // Refused when the note's text cannot change exactly; the field keeps its value.
                  const raw = latexFootnoteSource(String(current.attrs.raw ?? ""), value, edit);
                  if (raw === null) return "refused";
                  return latexUpdateFieldAttributes(
                    editor,
                    position,
                    { argument: value, raw },
                    ["argument"],
                    value,
                    edit,
                    history,
                  );
                }}
                onTab={leaveFootnote}
                onExit={leaveFootnote}
              />
            ) : (
              <LatexTextField
                prose
                onInput={(event) => setEditingText(event.currentTarget.value)}
                aria-label={gt`Link text`}
                rows={1}
                value={linkPlain ?? linkText}
                disabled={!editable || linkPlain === null}
                onBlur={(event) => {
                  if (!event.relatedTarget && !event.currentTarget.ownerDocument.hasFocus()) return;
                  if (
                    event.relatedTarget instanceof Element &&
                    event.relatedTarget.closest(
                      ".scient-latex-context-tools, [data-dock-command-scope]",
                    )
                  )
                    return;
                  setTextEditing(false);
                  setEditingText(null);
                }}
                onValueChange={(value) => {
                  const next = escapeText(value);
                  updateAttributes({
                    linkText: next,
                    raw: latexInlineCommandSource(
                      name,
                      argument,
                      next,
                      String(node.attrs.raw ?? ""),
                    ),
                  });
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) {
                    event.preventDefault();
                    event.stopPropagation();
                    event.currentTarget.blur();
                    setTextEditing(false);
                    const position = getPos();
                    if (typeof position === "number")
                      editor.commands.setTextSelection(position + node.nodeSize);
                    editor.commands.focus(undefined, { scrollIntoView: false });
                  }
                }}
              />
            )}
          </span>
        </>
      ) : citationTargets ? (
        <span className="scient-latex-citation">
          [
          {withStableKeys(citationTargets, (entry) => entry.key).map(
            ({ value: { key, target }, index, key: identity }) => (
              <Fragment key={identity}>
                {index > 0 ? ", " : ""}
                <ScientTooltip
                  content={
                    target
                      ? `Go to reference ${target.number ?? key} (${key})`
                      : `Unresolved citation: ${key}`
                  }
                >
                  <button
                    type="button"
                    disabled={!editable && !target && !citationOpener}
                    data-citation-key={key}
                    data-citation-target={target ? "" : undefined}
                    aria-label={
                      target
                        ? gt`Go to reference ${{ number: target.number ?? key }}`
                        : gt`Edit unresolved citation ${{ key }}`
                    }
                    onClick={() => {
                      const position = getPos();
                      if (typeof position === "number") editor.commands.setNodeSelection(position);
                      const liveTarget = latexEquationReferencesKey
                        .getState(referenceEditor.state)
                        ?.citations.get(key);
                      if (liveTarget) navigateToEquation(referenceEditor.view, liveTarget);
                    }}
                  >
                    {target?.number ?? "?"}
                  </button>
                </ScientTooltip>
              </Fragment>
            ),
          )}
          {citation?.notes.length
            ? `, ${citation.notes.map((note) => metadataText(note) ?? note).join(", ")}`
            : ""}
          ]
        </span>
      ) : (
        <button
          type="button"
          disabled={!editable && !equationReference && name !== "footnote" && !citationOpener}
          aria-label={
            name === "footnote"
              ? gt`Go to footnote ${{ number: footnoteNumber ?? "" }}`
              : equationReference
                ? referenceGoTo
                : gt`Edit ${{ command: name }}`
          }
          onClick={(event) => {
            if (hasLinkText && linkPlain !== null && editable && !equationReference) {
              const offset = latexProseCaretOffset(
                event.currentTarget,
                event.clientX,
                event.clientY,
              );
              preserveLatexCaret(editor.view);
              const field = () =>
                root.current?.querySelector<HTMLTextAreaElement>(
                  `[aria-label=${JSON.stringify(gt`Link text`)}]`,
                );
              openFieldNow(
                () => {
                  setEditingText(null);
                  setTextEditing(true);
                },
                field,
                { preventScroll: true },
              );
              field()?.setSelectionRange(offset, offset);
              return;
            }
            const position = getPos();
            if (typeof position === "number") editor.commands.setNodeSelection(position);
            if (name === "footnote" && typeof position === "number") {
              navigateToFootnote(editor.view, position);
              return;
            }
            if (equationReference) {
              const liveTarget = inlineReferenceTarget(referenceEditor.state, name, argument);
              if (liveTarget) navigateToEquation(referenceEditor.view, liveTarget);
              return;
            }
            if (hasLinkText && linkPlain !== null && editable)
              openFieldNow(
                () => setTextEditing(true),
                () =>
                  root.current?.querySelector<HTMLTextAreaElement>(
                    `[aria-label=${JSON.stringify(gt`Link text`)}]`,
                  ),
                { preventScroll: true },
              );
          }}
        >
          {name === "footnote" ? (
            <ScientTooltip content={footnoteText ?? argument}>
              <sup>{footnoteNumber ?? "*"}</sup>
            </ScientTooltip>
          ) : hasLinkText ? (
            <LatexProsePreview source={linkText} />
          ) : isExternalLink ? (
            <span>{argument.replace(/\\([%#&])/gu, "$1")}</span>
          ) : equationReference ? (
            <ScientTooltip content={gt`${{ target: referenceGoTo }} (${{ key: argument }})`}>
              <span
                className="scient-latex-equation-reference"
                // hyperref links, and frames, only a reference that resolves.
                data-resolved={referenceValue != null || undefined}
              >
                {referenceValue == null
                  ? `[${argument}]`
                  : name === "pageref"
                    ? referencePage
                    : name === "autoref" || name === "Cref"
                      ? `${equationReference.title ?? "Equation"} ${equationReference.number}`
                      : name === "cref"
                        ? `${(equationReference.title ?? "Equation").toLowerCase()} ${equationReference.number}`
                        : name === "subref"
                          ? equationReference.panelNumber
                          : name === "eqref"
                            ? `(${equationReference.number})`
                            : equationReference.number}
              </span>
            </ScientTooltip>
          ) : (
            <span>
              {name === "label" ? (
                `(${latexKeyWithoutComments(argument) || "label"})`
              ) : name === "footnotemark" ? (
                // The mark of a note whose text is given separately; only a
                // plain integer is shown as the printed number.
                <sup>{/^[\t ]*\d+[\t ]*$/u.test(argument) ? String(Number(argument)) : "*"}</sup>
              ) : name === "footnotetext" || name === "marginpar" ? (
                // Commented text does not print.
                `[${latexDisplayWithoutComments(argument).replace(/\s+/gu, " ").trim() || name}]`
              ) : (
                `[${argument || name}]`
              )}
            </span>
          )}
        </button>
      )}
      <LatexObjectToolbar
        editor={editor}
        root={root}
        selected={selected}
        inline
        position={
          isLink
            ? gt({ context: "LaTeX object" })`Link`
            : citation
              ? gt({ context: "LaTeX object" })`Citation`
              : name === "footnote"
                ? gt({ context: "LaTeX object" })`Footnote`
                : name === "label"
                  ? gt({ context: "LaTeX object" })`Label`
                  : gt({ context: "LaTeX object" })`Reference`
        }
        name={
          isLink
            ? gt({ context: "LaTeX object" })`Link`
            : citation
              ? gt({ context: "LaTeX object" })`Citation`
              : name === "footnote"
                ? gt({ context: "LaTeX object" })`Footnote`
                : name === "label"
                  ? gt`Reference label`
                  : gt`Cross-reference`
        }
        label={
          isLink
            ? gt`Link options`
            : citation
              ? gt`Citation options`
              : name === "footnote"
                ? gt`Footnote options`
                : name === "label"
                  ? gt`Reference label options`
                  : gt`Cross-reference options`
        }
      >
        {hasLinkText && (
          <button
            type="button"
            className={dockButtonClass()}
            disabled={!editable || linkPlain === null}
            onClick={() => {
              openFieldNow(
                () => setTextEditing(true),
                () =>
                  root.current?.querySelector<HTMLTextAreaElement>(
                    `[aria-label=${JSON.stringify(gt`Link text`)}]`,
                  ),
                { preventScroll: true },
              );
            }}
          >
            <T>Link text</T>
          </button>
        )}
        {name === "footnote" && (
          <button
            type="button"
            className={dockButtonClass()}
            disabled={!editable || !footnoteEditable}
            aria-description={
              footnoteEditable
                ? undefined
                : gt`This footnote contains source-only content. Edit it in Source.`
            }
            onClick={editFootnoteText}
          >
            <T>Edit text</T>
          </button>
        )}
        {citation && (
          <LatexCitationControls
            command={name}
            notes={citation.notes}
            onPresentation={(command, notes) => {
              // Only the changed form or note is written; the rest stays as typed.
              const raw = latexCitationSource(String(node.attrs.raw ?? ""), {
                name: command,
                notes,
              });
              if (raw !== null) updateAttributes({ name: command, raw });
            }}
            keys={argument
              .split(",")
              .map((key) => key.trim())
              .filter(Boolean)}
            entries={referenceManager?.entries ?? []}
            disabled={!editable}
            onOpen={referenceManager?.open}
            onKeys={(keys) => {
              const raw = latexInlineCommandSource(
                name,
                keys.join(","),
                linkText,
                String(node.attrs.raw ?? ""),
              );
              // The argument keeps the source's separators, as the source does.
              updateAttributes({
                argument: latexCitationParts(raw)?.argument ?? keys.join(","),
                raw,
              });
            }}
          />
        )}
        {isCrossReference && (
          <LatexCrossReferenceControl
            editor={referenceEditor}
            command={name}
            value={argument}
            disabled={!editable || !latexReferenceRetargetable(String(node.attrs.raw ?? ""))}
            onChange={(argument) =>
              updateAttributes({
                argument,
                raw: latexInlineCommandSource(
                  name,
                  argument,
                  linkText,
                  String(node.attrs.raw ?? ""),
                ),
              })
            }
          />
        )}
        {isExternalLink && (
          <LatexLinkAddress
            value={argument.replace(/\\([%#&])/gu, "$1")}
            disabled={!editable}
            onChange={(value) => {
              const next = value.replace(/[%#&]/gu, (character) => "\\" + character);
              updateAttributes({
                argument: next,
                raw: latexInlineCommandSource(name, next, linkText),
              });
            }}
          />
        )}
        {(name === "label" || name === "hypertarget") && (
          <LatexFooterLabel
            value={argument}
            allowEmpty={false}
            disabled={!editable}
            rename={name !== "hypertarget"}
            onCommit={(value) =>
              updateAttributes({
                argument: value,
                raw: latexInlineCommandSource(name, value, linkText, String(node.attrs.raw ?? "")),
              })
            }
          />
        )}
      </LatexObjectToolbar>
    </NodeViewWrapper>
  );
}

const LatexBlockSourceContext = createContext<{
  active: {
    id: string;
    position: number;
    baseSource: string;
    snapshotId: string;
    original: string;
    draft: string;
  } | null;
  disabled: boolean;
  checkpointPending: boolean;
  open: (position: number) => void;
  change: (draft: string) => void;
  apply: () => void;
  close: () => void;
  remove: (position: number, original: string) => void;
} | null>(null);

function readNodePosition(getPos: () => number | undefined): number | undefined {
  try {
    return getPos();
  } catch {
    return undefined;
  }
}

/**
 * The node's current position. getPos reads live ProseMirror state while keeping one
 * identity, so a cached call would go stale; this re-reads it after every transaction.
 */
function useLiveNodePosition(editor: Editor, getPos: () => number | undefined) {
  const subscribe = (changed: () => void) => {
    editor.on("transaction", changed);
    return () => {
      editor.off("transaction", changed);
    };
  };
  const read = () => readNodePosition(getPos);
  return useSyncExternalStore(subscribe, read, read);
}

function LatexRawBlockView({ node, editor, getPos }: NodeViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const raw = String(node.attrs.raw ?? "");
  const source = useContext(LatexBlockSourceContext);
  const livePosition = useLiveNodePosition(editor, getPos);
  const active = source?.active?.position === livePosition;
  const sourceField = useRef<HTMLTextAreaElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs the text selection session on the source textarea DOM node while active
  useEffect(() => {
    const field = sourceField.current;
    if (field && active) return installLatexTextSelectionSession(field);
  }, [active]);
  const open = () => {
    const position = getPos();
    if (typeof position === "number" && source && editor.isEditable) {
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position)),
      );
      source.open(position);
    }
  };
  const selectBlock = () => {
    const position = getPos();
    if (typeof position !== "number" || editor.isDestroyed) return;
    const selection = NodeSelection.create(editor.state.doc, position);
    if (!editor.state.selection.eq(selection))
      editor.view.dispatch(editor.state.tr.setSelection(selection));
  };
  const disabled = !editor.isEditable || !source || source.disabled;
  const reason = node.attrs.reason
    ? messages(node.attrs.reason as string | Msg)
    : gt`This block needs LaTeX source editing.`;
  if (node.attrs.examAnswerSetting && !active)
    return (
      <NodeViewWrapper data-latex-answer-setting="" contentEditable={false}>
        <ScientTooltip content={raw}>
          <button
            type="button"
            aria-label={gt`Edit this block’s LaTeX`}
            disabled={disabled}
            onClick={open}
            onFocus={selectBlock}
          >
            <CodeXml size={14} aria-hidden="true" />
          </button>
        </ScientTooltip>
      </NodeViewWrapper>
    );
  return (
    <NodeViewWrapper className="scient-latex-visual-raw" contentEditable={false}>
      <div className="scient-latex-visual-raw-label">
        <span>
          {active ? gt`Source only · editing LaTeX` : gt`Source only · click to edit LaTeX`}
        </span>
        <span className="flex shrink-0 flex-wrap items-center gap-1">
          {active && (
            <>
              <Button
                size="compact"
                variant="ghost"
                disabled={disabled}
                onClick={() => source?.apply()}
              >
                <T>Apply LaTeX</T>
              </Button>
              <Button size="compact" variant="ghost" onClick={() => source?.close()}>
                <T>Cancel</T>
              </Button>
            </>
          )}
          <Button
            size="compact"
            variant="ghost"
            aria-label={gt`Delete source block`}
            disabled={disabled || source?.checkpointPending}
            onClick={() => {
              const at = getPos();
              if (typeof at === "number") source?.remove(at, raw);
            }}
          >
            <T>Delete</T>
          </Button>
        </span>
      </div>
      {active ? (
        <textarea
          ref={sourceField}
          autoFocus
          aria-label={gt`Block LaTeX source`}
          aria-description={reason}
          rows={Math.min(12, Math.max(1, raw.split(/\r?\n/u).length))}
          value={source?.active?.draft ?? raw}
          disabled={source?.disabled}
          readOnly={source?.checkpointPending}
          onChange={(event) => source?.change(event.currentTarget.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              source?.apply();
            } else if (event.key === "Escape") {
              event.preventDefault();
              source?.close();
            }
          }}
        />
      ) : (
        // The reason shows on hover and on keyboard focus, and is read as the control's description.
        <ScientTooltip content={reason}>
          <pre
            role="button"
            tabIndex={0}
            aria-label={gt`Edit this block’s LaTeX`}
            aria-description={reason}
            onClick={open}
            onFocus={selectBlock}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                open();
              }
            }}
          >
            {raw}
          </pre>
        </ScientTooltip>
      )}
    </NodeViewWrapper>
  );
}

function withStableKeys<T>(values: T[], serialize: (value: T) => string) {
  const occurrences = new Map<string, number>();
  return values.map((value, index) => {
    const serialized = serialize(value);
    const occurrence = occurrences.get(serialized) ?? 0;
    occurrences.set(serialized, occurrence + 1);
    return { index, key: `${serialized}\u0000${occurrence}`, value };
  });
}

interface LatexVisualWorkspace {
  readonly draftKey: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly relativePath: string | null;
}

const LatexGraphicsPathsContext = createContext<readonly string[]>([]);
const LatexRootContext = createContext<string | null>(null);
/**
 * Where this editor's fields keep their drafts, and which file it shows. Node
 * views read it here, not from options captured when the editor was created,
 * so an in-place rename moves every later draft to the new path.
 */
const LatexWorkspaceContext = createContext<LatexVisualWorkspace | null>(null);
const LatexReferencesContext = createContext<{
  open: (key?: string) => void;
  entries: readonly BibliographyDetails[];
  /** Opens a citation's Library source; null while it cannot. */
  citationOpener: LatexCitationOpener | null;
} | null>(null);

function normalizeFigurePath(sourceRelativePath: string, figurePath: string): string | null {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|[A-Za-z]:[\\/]|[\\/])/u.test(figurePath)) return null;
  const directory = sourceRelativePath.replaceAll("\\", "/").split("/").slice(0, -1);
  const segments = [...directory, ...figurePath.replaceAll("\\", "/").split("/")];
  const normalized: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (normalized.length === 0) return null;
      normalized.pop();
    } else normalized.push(segment);
  }
  return normalized.length > 0 ? normalized.join("/") : null;
}

function visualFigureWidth(width: string): string | undefined {
  return latexGraphicsLength(width) ?? undefined;
}

function LatexFigureImage(props: {
  readonly alt: string;
  readonly path: string;
  readonly width: string;
  readonly options?: string | undefined;
  readonly workspace: LatexVisualWorkspace;
}) {
  const gt = useGT();
  const rootRelativePath = useContext(LatexRootContext);
  const searchPaths = useContext(LatexGraphicsPathsContext);
  const candidates =
    rootRelativePath === null
      ? []
      : [
          ...new Set(
            ["", ...searchPaths]
              .map((base) =>
                normalizeFigurePath(
                  rootRelativePath,
                  `${base}${base && !base.endsWith("/") ? "/" : ""}${props.path}`,
                ),
              )
              .filter((value): value is string => value !== null),
          ),
        ];
  const identity = JSON.stringify(candidates);
  const [attempt, setAttempt] = useState({ identity, index: 0 });
  const candidateIndex = attempt.identity === identity ? attempt.index : 0;
  const relativePath = candidates[candidateIndex] ?? null;
  const resource: AssetResource | null =
    props.workspace.cwd === null || relativePath === null
      ? null
      : {
          _tag: "workspace-file",
          cwd: props.workspace.cwd,
          relativePath,
        };
  const asset = useAssetUrlState(props.workspace.environmentId, resource);
  const digests = useContext(LatexResultFileDigests);
  const imageUrl =
    asset._tag === "Success"
      ? latexPlacedImageUrl(asset.url, relativePath === null ? undefined : digests?.[relativePath])
      : null;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [intrinsic, setIntrinsic] = useState<{ url: string; width: number; height: number } | null>(
    null,
  );
  // A candidate that failed hands over to the next search path.
  if (
    candidateIndex + 1 < candidates.length &&
    (asset._tag === "Failure" || (imageUrl !== null && failedUrl === imageUrl))
  )
    setAttempt({ identity, index: candidateIndex + 1 });
  const previewIdentity = JSON.stringify([props.workspace.cwd, relativePath, imageUrl]);
  const [timedOutIdentity, setTimedOutIdentity] = useState<string | null>(null);
  const timedOut = timedOutIdentity === previewIdentity;
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const attachPreview = (element: HTMLElement | SVGElement | null) => {
    if (!element) return;
    const fallback = () => setTimedOutIdentity(previewIdentity);
    const retry = () => {
      setTimedOutIdentity(null);
      setFailedUrl(null);
      asset.refresh();
    };
    element.addEventListener("scient-latex-preview-fallback", fallback);
    element.addEventListener("scient-latex-preview-retry", retry);
    return () => {
      element.removeEventListener("scient-latex-preview-fallback", fallback);
      element.removeEventListener("scient-latex-preview-retry", retry);
    };
  };
  const graphics = latexGraphicsOptions(props.options ?? "");
  const trimIdentity = JSON.stringify(graphics?.trim ?? null);
  const [physical, setPhysical] = useState<{
    url: string;
    size: { width: number; height: number } | null;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the image physical size over the environment connection, aborted when the URL changes
  useEffect(() => {
    if (trimIdentity === "null" || !imageUrl) return;
    const controller = new AbortController();
    void readLatexGraphicsPhysicalSize(imageUrl, controller.signal).then(
      (size) => {
        if (!controller.signal.aborted) {
          setPhysical({ url: imageUrl, size });
          if (!size) setFailedUrl(imageUrl);
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setPhysical({ url: imageUrl, size: null });
          setFailedUrl(imageUrl);
        }
      },
    );
    return () => controller.abort();
  }, [imageUrl, trimIdentity]);
  const style: CSSProperties = {
    width: visualFigureWidth(props.width || graphics?.width || ""),
    height:
      graphics?.height && !graphics.keepAspectRatio
        ? (latexGraphicsLength(graphics.height) ?? undefined)
        : undefined,
    maxHeight:
      graphics?.height && graphics.keepAspectRatio
        ? (latexGraphicsLength(graphics.height) ?? undefined)
        : undefined,
    // An automatic width lets max-height constrain the box without stretching the photo.
    ...(graphics?.keepAspectRatio && graphics.height && intrinsic?.url === imageUrl
      ? {
          width: "auto",
          maxWidth: visualFigureWidth(props.width || graphics.width),
          aspectRatio: `${intrinsic.width} / ${intrinsic.height}`,
        }
      : {}),
  };
  if (graphics?.trim && physical?.url === imageUrl && physical.size) {
    const [left, bottom, right, top] = graphics.trim as [number, number, number, number];
    const width = physical.size.width - left - right;
    const height = physical.size.height - top - bottom;
    if (width > 0 && height > 0 && imageUrl && !timedOut) {
      const preferred = visualFigureWidth(props.width || graphics.width) ?? `${width}in`;
      const limit = graphics.height && latexGraphicsLength(graphics.height);
      return (
        <svg
          ref={attachPreview}
          role="img"
          aria-label={props.alt || props.path}
          data-latex-preview-state={loadedUrl === imageUrl ? "ready" : "pending"}
          data-latex-image-trim="true"
          viewBox={`${left} ${top} ${width} ${height}`}
          preserveAspectRatio="none"
          style={{
            display: "block",
            maxWidth: "100%",
            overflow: graphics.clip ? "hidden" : "visible",
            width:
              graphics.keepAspectRatio && limit
                ? `min(${preferred}, calc(${height ? width / height : 1} * ${limit}))`
                : preferred,
            height: graphics.height && !graphics.keepAspectRatio ? limit || undefined : "auto",
            aspectRatio: `${width} / ${height}`,
          }}
        >
          <image
            href={imageUrl}
            width={physical.size.width}
            height={physical.size.height}
            preserveAspectRatio="none"
            onLoad={() => setLoadedUrl(imageUrl)}
            onError={() => setFailedUrl(imageUrl)}
          />
        </svg>
      );
    }
  }
  if (!graphics?.trim && imageUrl !== null && failedUrl !== imageUrl && !timedOut)
    return (
      <img
        ref={attachPreview}
        data-latex-preview-state={loadedUrl === imageUrl ? "ready" : "pending"}
        alt={props.alt || props.path}
        draggable={false}
        onLoad={(event) => {
          setLoadedUrl(imageUrl);
          setIntrinsic({
            url: imageUrl,
            width: event.currentTarget.naturalWidth,
            height: event.currentTarget.naturalHeight,
          });
        }}
        onError={() => setFailedUrl(imageUrl)}
        src={imageUrl}
        style={style}
      />
    );
  const failed =
    asset._tag === "Failure" ||
    failedUrl !== null ||
    timedOut ||
    Boolean(graphics?.trim && physical?.url === imageUrl && !physical.size);
  return (
    <div
      ref={attachPreview}
      data-latex-preview-state={failed ? "unavailable" : "pending"}
      className="scient-latex-figure-placeholder"
      role="img"
      aria-label={props.alt || props.path}
      style={style}
    >
      <span>{failed ? gt`Image preview unavailable` : gt`Loading image preview…`}</span>
      <code>{props.path || "Choose a project image"}</code>
      {failed ? (
        <button
          onClick={() => {
            setTimedOutIdentity(null);
            setFailedUrl(null);
            asset.refresh();
          }}
          type="button"
        >
          <T>Retry</T>
        </button>
      ) : null}
    </div>
  );
}

function PartNumberedOption({
  editor,
  getPos,
  fallback,
  disabled,
  updateAttributes,
}: {
  editor: Editor;
  getPos: NodeViewProps["getPos"];
  fallback: boolean;
  disabled: boolean;
  updateAttributes: NodeViewProps["updateAttributes"];
}) {
  const numbered = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const position = getPos();
      const part = typeof position === "number" ? current.state.doc.nodeAt(position) : null;
      return part?.type.name === "latexRichPreview" && part.attrs.kind === "part"
        ? part.attrs.unnumbered !== true
        : fallback;
    },
  });
  return (
    <LatexHeadingNumberButton
      checked={numbered}
      disabled={disabled}
      onCheckedChange={(checked) => updateAttributes({ unnumbered: !checked })}
    />
  );
}

function LatexRichPreviewInWorkspace({
  created,
  ...props
}: Omit<Parameters<typeof LatexRichPreviewView>[0], "workspace"> & {
  readonly created: LatexVisualWorkspace;
}) {
  const workspace = useContext(LatexWorkspaceContext) ?? created;
  if (props.node.attrs.kind === "beamer") return <LatexBeamerPieceView {...props} />;
  return <LatexRichPreviewView {...props} workspace={workspace} />;
}

function LatexRichPreviewView({
  node,
  decorations,
  selected,
  updateAttributes,
  editor,
  deleteNode,
  getPos,
  workspace,
}: NodeViewProps & { readonly workspace: LatexVisualWorkspace }) {
  const gt = useGT();
  const languageLabels = latexLanguageLabels(useContext(LatexLanguageContext));
  const editorEditable = useEditorEditable(editor);
  const generatedId = useRef(0);
  const tableRoot = useRef<HTMLElement | null>(null);
  /** Where a source-level table edit put its replacement, for the cell it focuses next. */
  const replacedTableAt = useRef<number | undefined>(undefined);
  const objectRoot = useRef<HTMLElement | null>(null);
  const [descriptionItem, setDescriptionItem] = useState(0);
  const [captionEditing, setCaptionEditing] = useState(false);
  const [statementTitleEditing, setStatementTitleEditing] = useState(false);
  const focusObject = (event: FocusEvent<HTMLElement>) => {
    // React portals bubble through their document owner. Menu focus is not a
    // click into the paper and must not collapse a table or document selection.
    if (!event.currentTarget.contains(event.target)) return;
    // Selecting cells focuses their table, without entering an individual cell.
    if (
      event.target === tableRoot.current &&
      tableRoot.current?.hasAttribute("data-table-selection")
    )
      return;
    // Formatting selects the quotation as the next style command's target.
    if (
      node.attrs.environment === "quotation" &&
      editor.state.selection instanceof NodeSelection &&
      editor.state.selection.from === getPos()
    )
      return;
    preserveLatexCaret(editor.view);
  };
  const leaveObject = (direction: -1 | 1) => {
    const position = getPos();
    if (typeof position !== "number") return;
    const boundary = direction < 0 ? position : position + node.nodeSize;
    // An end-of-document object has no following paragraph. Selecting it would let
    // the next key replace the object the user just finished editing.
    const edge = editor.state.doc.resolve(boundary);
    editor.view.dispatch(
      editor.state.tr.setSelection(
        Selection.findFrom(edge, direction, true) ?? new GapCursor(edge),
      ),
    );
    moveFocus(() => (editor.isDestroyed ? null : editor.view));
  };
  const [selectedCell, setSelectedCell] = useState({ row: 0, column: 0 });
  const [objectActive, setObjectActive] = useState(false);
  const kind = String(node.attrs.kind ?? "description");
  const authoring = useContext(LatexAuthoringContext);
  const tablePreamble = authoring?.source.slice(0, latexPreambleEnd(authoring.source)) ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs table editing guides on the table root DOM node until unmount
  useEffect(() => {
    const root = tableRoot.current;
    if (kind !== "table" || !editorEditable || !root) return;
    return installLatexTableEditingGuides(root);
  }, [kind, editorEditable]);
  const setFooterPosition = useContext(LatexFooterPositionContext);
  const cellPosition =
    kind === "table" && objectActive
      ? `Table · row ${selectedCell.row + 1}, column ${selectedCell.column + 1}`
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the selected cell position to the footer position context until cleared
  useEffect(() => {
    if (cellPosition === null) return;
    setFooterPosition(cellPosition);
    return () => setFooterPosition(null);
  }, [cellPosition, setFooterPosition]);
  const fieldDraft = (name: string) =>
    workspace.draftKey
      ? `${workspace.draftKey}:${fieldSourceId(editor, node, getPos())}:${kind}:${name}`
      : undefined;
  const items = Array.isArray(node.attrs.items)
    ? (node.attrs.items as { label?: unknown; body?: unknown }[])
    : [];
  const itemIds = Array.isArray(node.attrs.itemIds)
    ? (node.attrs.itemIds as unknown[]).map(String)
    : [];
  const rows = Array.isArray(node.attrs.rows)
    ? (node.attrs.rows as unknown[]).filter(Array.isArray).map((row) => row.map(String))
    : [];
  const rowIds = Array.isArray(node.attrs.rowIds)
    ? (node.attrs.rowIds as unknown[]).map(String)
    : [];
  const columnIds = Array.isArray(node.attrs.columnIds)
    ? (node.attrs.columnIds as unknown[]).map(String)
    : [];
  const columnAlignments = Array.isArray(node.attrs.columnAlignments)
    ? (node.attrs.columnAlignments as unknown[]).map((alignment) =>
        alignment === "center" || alignment === "right" ? alignment : "left",
      )
    : [];
  const caption = String(node.attrs.caption ?? "");
  const removeEmptyCaption = () => {
    if (!editor.isEditable || node.attrs.editable !== true || editor.isDestroyed) return;
    updateAttributes({ caption: "", captionRemoved: true, label: "" });
    setCaptionEditing(false);
    const position = getPos();
    if (typeof position !== "number") return;
    const current = editor.state.doc.nodeAt(position);
    if (!current || current.attrs.kind !== kind || current.attrs.captionRemoved !== true) return;
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position)),
    );
    editor.view.focus();
  };
  const tableHasCaption = latexVisualFloatHasCaption({ attrs: node.attrs });
  const tableLabel = String(node.attrs.label ?? "");
  const structureEditable = node.attrs.editable === true;
  const controlsVisible = kind === "table" ? objectActive : selected || objectActive;
  const tableEditable = kind === "table" && structureEditable;
  const tablePresentation = latexVisualTablePresentation(
    String(node.attrs.raw ?? ""),
    tablePreamble,
  );
  const tableFormatting = latexVisualTableFormatting(node.toJSON());
  const tableColumnKinds = node.attrs.tableCanonical
    ? (rows[0]?.map(() => (node.attrs.tableKind === "stretch" ? "flexible" : "natural")) ?? [])
    : tablePresentation.columnKinds;
  const mixedTableColumns =
    node.attrs.tableKind === "stretch" &&
    tableColumnKinds.includes("flexible") &&
    tableColumnKinds.includes("natural");
  // A row or column removed under the selected cell moves the selection inside the table.
  const tableShape = `${kind}:${rows.length}:${rows[0]?.length ?? ""}`;
  const [clampedTableShape, setClampedTableShape] = useState<string | null>(null);
  if (clampedTableShape !== tableShape) {
    setClampedTableShape(tableShape);
    if (kind === "table")
      setSelectedCell((cell) => {
        const row = Math.max(0, Math.min(cell.row, rows.length - 1));
        const column = Math.max(0, Math.min(cell.column, (rows[0]?.length ?? 1) - 1));
        return row === cell.row && column === cell.column ? cell : { row, column };
      });
  }
  const descriptionEditable = kind === "description" && structureEditable;
  const sourceMeta =
    node.attrs.sourceMeta && typeof node.attrs.sourceMeta === "object"
      ? (node.attrs.sourceMeta as Record<string, unknown>)
      : null;
  const numberedListing =
    kind === "simple" &&
    (node.attrs.environment === "lstlisting" ||
      node.attrs.environment === "lstinputlisting" ||
      (node.attrs.environment === "minted" && node.attrs.sourceMeta?.float === true));
  const listingOrdinal = useLatexReferenceState(numberedListing ? editor : null, (current) => {
    if (!current || !numberedListing) return "";
    const position = getPos();
    return typeof position === "number"
      ? (latexEquationReferencesKey.getState(current.state)?.listings.get(position)?.number ?? "")
      : "";
  });
  const tableStructureEditable = tableEditable && sourceMeta?.preserveStructure !== true;
  // Only a grid Visual already rewrote may be rebuilt from its cells; any
  // other table changes through source patches or not at all.
  const tableRebuildable = tableStructureEditable && node.attrs.tableCanonical === true;
  const drawingRootPath = useContext(LatexRootContext);
  const longtable = sourceMeta?.longtable as
    | { head: LongTableBand; foot: LongTableBand; lastFoot: LongTableBand }
    | undefined;
  const [pagination, setPagination] = useState<PagedTableLayout>({ breaks: [], offsets: [] });
  const pageBreaks = pagination.breaks;
  const pageLeft = new Map(pagination.offsets.map(({ row, left }) => [row, left]));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for pagination events on the table wrapper DOM node until unmount
  useEffect(() => {
    const element = objectRoot.current?.parentElement;
    if (!element || !longtable) return;
    const paginate = (event: Event) => {
      const next = (event as CustomEvent<PagedTableLayout>).detail;
      setPagination((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
      );
    };
    element.addEventListener("scient-latex-pagination-table", paginate);
    return () => element.removeEventListener("scient-latex-pagination-table", paginate);
  }, [longtable]);
  const tableLayout = (sourceMeta?.tableLayout ?? []) as (LatexTableCellLayout | null)[][];
  // Cells whose source the field cannot hold render read-only; the rest of the table stays editable.
  const lockedTableCells = (sourceMeta?.lockedCells ?? null) as (string | null)[][] | null;
  const tableCellLocked = (row: number, column: number) =>
    typeof lockedTableCells?.[row]?.[column] === "string";
  const tableCells = rows.flatMap((row, r) =>
    row.flatMap((_cell, c) => {
      const layout = tableLayout[r]?.[c];
      return (!layout || (layout.row === r && layout.column === c)) && !tableCellLocked(r, c)
        ? [{ row: r, column: c }]
        : [];
    }),
  );
  const tableNumber = useLatexReferenceState(kind === "table" ? editor : null, (current) => {
    const position = getPos();
    return current && typeof position === "number"
      ? (latexEquationReferencesKey.getState(current.state)?.tables?.get(position)?.number ?? null)
      : null;
  });
  const figurePresentation = useLatexReferenceState(
    kind === "figure" || kind === "figureLayout" ? editor : null,
    (current) => {
      const position = getPos();
      return current && typeof position === "number"
        ? (latexEquationReferencesKey.getState(current.state)?.figures?.get(position) ?? null)
        : null;
    },
  );
  const bibliographyPresentation = useLatexReferenceState(
    kind === "bibliography" ? editor : null,
    (current) => {
      const position = getPos();
      return current && typeof position === "number"
        ? (latexEquationReferencesKey.getState(current.state)?.bibliographies?.get(position) ??
            null)
        : null;
    },
  );
  const compiledAlgorithmPresentation = useLatexReferenceState(
    kind === "compiledAlgorithm" ? editor : null,
    (current) => {
      if (kind !== "compiledAlgorithm" || !current) return null;
      const position = getPos();
      if (typeof position !== "number") return null;
      const references = latexEquationReferencesKey.getState(current.state);
      return {
        number: references?.algorithms.get(position)?.number ?? null,
        source: String(node.attrs.raw).replace(
          /\\(eqref|ref)\s*\{([^{}]+)\}/gu,
          (original, command: string, label: string) => {
            const number = references?.labels.get(label)?.number;
            return number == null ? original : command === "eqref" ? `(${number})` : number;
          },
        ),
      };
    },
  );
  const contentsPresentation = useEditorState({
    editor: kind === "toc" ? editor : null,
    selector: ({ editor: current }) => {
      if (kind !== "toc" || !current) return [];
      const references = latexEquationReferencesKey.getState(current.state);
      const floatKind =
        node.attrs.environment === "listoffigures"
          ? "figure"
          : node.attrs.environment === "listoftables"
            ? "table"
            : null;
      const entries = floatKind
        ? (references?.floatContents ?? []).filter((entry) => entry.kind === floatKind)
        : (references?.contents ?? [])
            .filter((entry) => entry.level <= (references?.contentsDepth ?? 3))
            .map((entry) => ({ ...entry, kind: "heading" as const }));
      return entries.map((entry) => {
        const page =
          visualPageAt(current.state, entry.position) ?? latexPageAt(current.state, entry.position);
        return {
          ...entry,
          page:
            page === null
              ? null
              : (latexPagedKey.getState(current.state)?.plan?.labels?.[page - 1] ?? page),
        };
      });
    },
  });
  const hasTableFloat = sourceMeta?.hasFloat === true;
  const canAddTableMetadata = hasTableFloat || Boolean(longtable);
  const captionEditable =
    tableEditable &&
    sourceMeta !== null &&
    (sourceMeta.captionRange !== null || (!tablePresentation.hasCaption && canAddTableMetadata));
  const labelEditable =
    tableEditable &&
    sourceMeta !== null &&
    (sourceMeta.labelRange !== null || (canAddTableMetadata && captionEditable));
  const tableSelection = useLatexTableSelection({
    root: tableRoot,
    editor,
    getPos,
    enabled: kind === "table" && editorEditable,
    rowCount: rows.length,
    columnCount: rows[0]?.length ?? 0,
    activeCell: selectedCell,
    canClear: tableEditable,
    resolveCell: (cell) => {
      const owner = tableLayout[cell.row]?.[cell.column];
      return owner ? { row: owner.row, column: owner.column } : cell;
    },
    normalizeSelection: (selection) => {
      if (!tableLayout.length || selection.whole) return selection;
      const bounds = latexTableSelectionBounds(
        tableLayout,
        Math.min(selection.anchor.row, selection.head.row),
        Math.max(selection.anchor.row, selection.head.row),
        Math.min(selection.anchor.column, selection.head.column),
        Math.max(selection.anchor.column, selection.head.column),
      );
      return {
        ...selection,
        anchor: { row: bounds.firstRow, column: bounds.firstColumn },
        head: { row: bounds.lastRow, column: bounds.lastColumn },
      };
    },
    onDelete: () => {
      if (!editorEditable) return;
      deleteNode();
      editor.commands.focus(undefined, { scrollIntoView: false });
    },
    onClear: (selection) => {
      if (!editorEditable || !tableEditable) return;
      const position = getPos();
      if (typeof position !== "number") return;
      const current = editor.state.doc.nodeAt(position);
      if (!current || !Array.isArray(current.attrs.rows)) return;
      const nextRows = (current.attrs.rows as string[][]).map((row, rowIndex) =>
        row.map((value, columnIndex) =>
          tableSelectionContains(selection, rowIndex, columnIndex) &&
          !tableCellLocked(rowIndex, columnIndex)
            ? ""
            : value,
        ),
      );
      const before = editor.state.doc;
      editor.view.dispatch(
        closeHistory(editor.state.tr).setNodeMarkup(position, undefined, {
          ...current.attrs,
          rows: nextRows,
        }),
      );
      if (editor.state.doc === before) return;
      tableRoot.current?.querySelectorAll<HTMLElement>("[data-table-cell]").forEach((field) => {
        const [row, column] = (field.dataset.tableCell ?? "").split("-").map(Number);
        if (
          row !== undefined &&
          column !== undefined &&
          tableSelectionContains(selection, row, column)
        )
          replaceLatexFieldDraft(field, "");
      });
    },
    onClipboard: (selection) => {
      const position = getPos();
      const current = typeof position === "number" ? editor.state.doc.nodeAt(position) : null;
      if (!current) return null;
      if (selection.whole) return serializeLatexVisualBlock(current.toJSON());
      return latexVisualTableCellsClipboard(
        current.toJSON(),
        Math.min(selection.anchor.row, selection.head.row),
        Math.max(selection.anchor.row, selection.head.row),
        Math.min(selection.anchor.column, selection.head.column),
        Math.max(selection.anchor.column, selection.head.column),
      );
    },
  });
  const firstSelectedTableCell = tableSelection.selection
    ? tableLayout[
        Math.min(tableSelection.selection.anchor.row, tableSelection.selection.head.row)
      ]?.[Math.min(tableSelection.selection.anchor.column, tableSelection.selection.head.column)]
    : tableLayout[selectedCell.row]?.[selectedCell.column];
  const nextGeneratedId = (prefix: string) => {
    const used = new Set([...itemIds, ...rowIds, ...columnIds]);
    let id: string;
    do {
      generatedId.current += 1;
      id = `${prefix}-${generatedId.current}`;
    } while (used.has(id));
    return id;
  };
  const keyedItems = descriptionEditable
    ? items.map((item, index) => ({
        index,
        key: itemIds[index] ?? `description-item-${index}`,
        value: item,
      }))
    : withStableKeys(items, (item) => JSON.stringify([item.label, item.body]));
  const keyedRows = tableEditable
    ? rows.map((row, index) => ({
        index,
        key: rowIds[index] ?? `table-row-${index}`,
        value: row,
      }))
    : withStableKeys(rows, (row) => JSON.stringify(row));
  const updateDescriptionItem = (index: number, field: "label" | "body", value: string) => {
    if (!editorEditable || !descriptionEditable) return;
    const nextItems = items.map((item) => ({ ...item }));
    nextItems[index] = { ...nextItems[index], [field]: value };
    updateAttributes({ items: nextItems });
  };
  // Tiptap publishes node attributes a microtask later. Restoring the old controlled
  // value meanwhile ends the browser's composition, so its commit inserts the text twice.
  const [composingItem, setComposingItem] = useState<{
    index: number;
    field: "label" | "body";
    value: string;
  } | null>(null);
  const descriptionInput = (index: number, field: "label" | "body", value: string) => ({
    value:
      composingItem?.index === index && composingItem.field === field ? composingItem.value : value,
    onChange(event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) {
      const next = event.currentTarget.value;
      if ((event.nativeEvent as InputEvent).isComposing)
        setComposingItem({ index, field, value: next });
      else updateDescriptionItem(index, field, next);
    },
    onCompositionEnd(event: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) {
      setComposingItem(null);
      updateDescriptionItem(index, field, event.currentTarget.value);
    },
  });
  const addDescriptionItem = () => {
    if (!editorEditable || !descriptionEditable) return;
    updateAttributes({
      items: [...items, { label: "", body: "" }],
      itemIds: [...itemIds, nextGeneratedId("description-new")],
    });
  };
  const removeDescriptionItem = (index: number) => {
    if (!editorEditable || !descriptionEditable || items.length <= 1) return;
    updateAttributes({
      items: items.filter((_, itemIndex) => itemIndex !== index),
      itemIds: itemIds.filter((_, itemIndex) => itemIndex !== index),
    });
  };
  const descriptionKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    index: number,
    field: "label" | "body",
  ) => {
    if (event.nativeEvent.isComposing || !editorEditable || !descriptionEditable) return;
    if (event.key === "Escape") {
      event.preventDefault();
      leaveObject(1);
      return;
    }
    if (fieldNavigation("description", event) !== "split" || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    const focusField = (item: number, name: "label" | "body") =>
      moveFocus(
        () => {
          const target = objectRoot.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
            `[aria-label="Description item ${item + 1} ${name}"]`,
          );
          return target && selectingField(target, target.value.length);
        },
        { afterRender: true },
      );
    if (field === "label") {
      focusField(index, "body");
      return;
    }
    const item = items[index];
    if (!item) return;
    const value = event.currentTarget.value;
    if (!item.label && !value) {
      const position = getPos();
      if (typeof position !== "number") return;
      const replacement: ProseMirrorNode[] = [];
      if (index > 0)
        replacement.push(
          node.type.create({
            ...node.attrs,
            items: items.slice(0, index),
            itemIds: itemIds.slice(0, index),
          }),
        );
      const paragraphPosition =
        position + replacement.reduce((size, part) => size + part.nodeSize, 0);
      replacement.push(editor.schema.nodes.paragraph!.create());
      if (index + 1 < items.length)
        replacement.push(
          node.type.create({
            ...node.attrs,
            sourceId: null,
            items: items.slice(index + 1),
            itemIds: itemIds.slice(index + 1),
          }),
        );
      const tr = editor.state.tr.replaceWith(position, position + node.nodeSize, replacement);
      tr.setSelection(TextSelection.create(tr.doc, paragraphPosition + 1));
      editor.view.dispatch(tr.scrollIntoView());
      editor.commands.focus(undefined, { scrollIntoView: false });
      return;
    }
    const from = event.currentTarget.selectionStart ?? value.length;
    const to = event.currentTarget.selectionEnd ?? from;
    updateAttributes({
      items: [
        ...items.slice(0, index),
        { ...item, body: value.slice(0, from) },
        { label: "", body: value.slice(to) },
        ...items.slice(index + 1),
      ],
      itemIds: [
        ...itemIds.slice(0, index + 1),
        nextGeneratedId("description-new"),
        ...itemIds.slice(index + 1),
      ],
    });
    focusField(index + 1, "label");
  };
  const updateCell = (
    rowIndex: number,
    cellIndex: number,
    value: string,
    edit: LatexFieldChange | null = null,
    history?: LatexFieldHistory,
  ) => {
    if (!editorEditable || !tableEditable) return false;
    const position = getPos();
    const currentNode = typeof position === "number" ? editor.state.doc.nodeAt(position) : null;
    if (!currentNode || currentNode.type !== node.type) return false;
    const nextRows = (currentNode.attrs.rows as string[][]).map((row) => [...row]);
    if (!nextRows[rowIndex] || cellIndex >= nextRows[rowIndex]!.length) return false;
    nextRows[rowIndex]![cellIndex] = value;
    return latexUpdateFieldAttributes(
      editor,
      position,
      { rows: nextRows },
      ["rows", rowIndex, cellIndex],
      value,
      edit,
      history,
    );
  };
  const updateTableStructure = (attributes: Record<string, unknown>) => {
    if (!editorEditable || !tableStructureEditable) return false;
    const position = getPos();
    if (typeof position !== "number") return false;
    updateAttributes({ ...attributes, tableCanonical: true });
    const accepted = editor.state.doc.nodeAt(position);
    const applied =
      accepted?.type === node.type &&
      Object.entries(attributes).every(
        ([key, value]) => JSON.stringify(accepted.attrs[key]) === JSON.stringify(value),
      );
    authoring.reportError?.(
      applied
        ? null
        : gt`This table change could not be applied. Finish any pending cell edit, then try again.`,
    );
    return applied;
  };
  const focusTableCell = (row: number, column: number) => {
    const owner = tableLayout[row]?.[column];
    if (owner) {
      row = owner.row;
      column = owner.column;
    }
    // A source-level edit replaces this table, and the cell is in the replacement's view.
    const at = replacedTableAt.current;
    replacedTableAt.current = undefined;
    const find = () => {
      const view = tableRoot.current?.isConnected
        ? tableRoot.current
        : at === undefined
          ? null
          : editor.view.nodeDOM(at);
      return view instanceof HTMLElement
        ? view.querySelector<HTMLElement>(`[data-table-cell="${row}-${column}"]`)
        : null;
    };
    // Look up the cell in the final view, including a row this key just added.
    moveFocus(
      () => {
        const field = find();
        return field && { dom: field, focus: () => focusInlineField(field, "end") };
      },
      { afterRender: true },
    );
  };
  const focusCellWhitespace = (event: MouseEvent<HTMLTableCellElement>) => {
    if (!editorEditable || !tableEditable || event.button !== 0) return;
    if (tableRoot.current?.hasAttribute("data-table-selection")) return;
    const field = event.currentTarget.querySelector<HTMLElement>("[data-table-cell]");
    if (!field || (event.target instanceof globalThis.Node && field.contains(event.target))) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = field.getBoundingClientRect();
    focusInlineField(
      field,
      event.clientX < bounds.left || event.clientY < bounds.top ? "start" : "end",
    );
  };
  // Structural and formatting edits count the document's defined columns and
  // never rewrite a cell the table shows as source.
  const tableEditOptions = {
    types: latexTableColumnTypes(tablePreamble),
    locked: (_cell: string, row: number, column: number) => tableCellLocked(row, column),
  };
  /**
   * Rows and columns change through source patches, so rules, spacing,
   * comments and other cells keep their bytes. A refused patch leaves the
   * source as it is. Returns null only for a grid Visual already rewrote.
   */
  const narrowTableStructure = (
    kind: "row" | "column-structure",
    operation: "insert-before" | "insert-after" | "delete" | "previous" | "next",
    row: number,
    column: number,
  ) => {
    if (tableRebuildable) return null;
    if (!editorEditable || !tableEditable) return false;
    if (!authoring.prepare()) return false;
    replacedTableAt.current = getPos();
    const bounds = { firstRow: row, lastRow: row, firstColumn: column, lastColumn: column };
    const error = editLatexObjectSource(editor, getPos(), authoring.source, (value) =>
      editLatexTable(value, bounds, { kind, operation }, tableEditOptions),
    );
    authoring.reportError?.(error);
    return error === null;
  };
  const addTableRow = (
    requested?: number,
    operation: "insert-before" | "insert-after" = "insert-after",
  ) => {
    const index = requested ?? selectedCell.row;
    const insertion = operation === "insert-before" ? index : index + 1;
    const narrow = narrowTableStructure("row", operation, index, selectedCell.column);
    if (narrow !== null) {
      if (!narrow) return;
      setSelectedCell({ row: insertion, column: 0 });
      focusTableCell(insertion, 0);
      return;
    }
    if (!editorEditable || !tableStructureEditable || rows.length === 0) return;
    const nextRows = rows.map((row) => [...row]);
    const nextRowIds = [...rowIds];
    nextRows.splice(
      Math.min(rows.length, Math.max(0, insertion)),
      0,
      Array.from({ length: rows[0]!.length }, () => ""),
    );
    nextRowIds.splice(
      Math.min(rows.length, Math.max(0, insertion)),
      0,
      nextGeneratedId("table-row-new"),
    );
    if (!updateTableStructure({ rows: nextRows, rowIds: nextRowIds })) return;
    setSelectedCell({ row: insertion, column: 0 });
    focusTableCell(insertion, 0);
  };
  const removeTableRow = () => {
    if (rows.length <= 1) return;
    const row = Math.min(selectedCell.row, rows.length - 1);
    const narrow = narrowTableStructure("row", "delete", row, selectedCell.column);
    if (narrow !== null) {
      if (!narrow) return;
      const next = { row: Math.min(row, rows.length - 2), column: selectedCell.column };
      setSelectedCell(next);
      focusTableCell(next.row, next.column);
      return;
    }
    if (!tableStructureEditable) return;
    const nextRows = rows.filter((_, index) => index !== row);
    const nextRowIds = rowIds.filter((_, index) => index !== row);
    const nextSelection = { row: Math.min(row, nextRows.length - 1), column: selectedCell.column };
    if (!updateTableStructure({ rows: nextRows, rowIds: nextRowIds })) return;
    setSelectedCell(nextSelection);
    focusTableCell(nextSelection.row, nextSelection.column);
  };
  const addTableColumn = (
    requested?: number,
    operation: "insert-before" | "insert-after" = "insert-after",
  ) => {
    const index = requested ?? selectedCell.column;
    const target = operation === "insert-before" ? index : index + 1;
    const narrow = narrowTableStructure("column-structure", operation, selectedCell.row, index);
    if (narrow !== null) {
      if (!narrow) return;
      setSelectedCell({ row: selectedCell.row, column: target });
      focusTableCell(selectedCell.row, target);
      return;
    }
    if (!tableStructureEditable || rows.length === 0) return;
    const insertion = Math.min(rows[0]!.length, Math.max(0, target));
    const nextRows = rows.map((row) => {
      const next = [...row];
      next.splice(insertion, 0, "");
      return next;
    });
    const nextColumnIds = [...columnIds];
    const nextAlignments = [...columnAlignments];
    nextColumnIds.splice(insertion, 0, nextGeneratedId("table-column-new"));
    nextAlignments.splice(insertion, 0, "left");
    if (
      !updateTableStructure({
        rows: nextRows,
        columnIds: nextColumnIds,
        columnAlignments: nextAlignments,
      })
    )
      return;
    setSelectedCell({ row: selectedCell.row, column: insertion });
    focusTableCell(selectedCell.row, insertion);
  };
  const removeTableColumn = () => {
    const width = rows[0]?.length ?? 0;
    if (width <= 1) return;
    const column = Math.min(selectedCell.column, width - 1);
    const narrow = narrowTableStructure("column-structure", "delete", selectedCell.row, column);
    if (narrow !== null) {
      if (!narrow) return;
      const next = { row: selectedCell.row, column: Math.min(column, width - 2) };
      setSelectedCell(next);
      focusTableCell(next.row, next.column);
      return;
    }
    if (!tableStructureEditable) return;
    const nextRows = rows.map((row) => row.filter((_, index) => index !== column));
    const nextColumnIds = columnIds.filter((_, index) => index !== column);
    const nextAlignments = columnAlignments.filter((_, index) => index !== column);
    const nextSelection = { row: selectedCell.row, column: Math.min(column, width - 2) };
    if (
      !updateTableStructure({
        rows: nextRows,
        columnIds: nextColumnIds,
        columnAlignments: nextAlignments,
      })
    )
      return;
    setSelectedCell(nextSelection);
    focusTableCell(nextSelection.row, nextSelection.column);
  };
  const moveTableRow = (direction: -1 | 1) => {
    const from = selectedCell.row;
    const to = from + direction;
    if (to < 0 || to >= rows.length) return;
    const narrow = narrowTableStructure(
      "row",
      direction < 0 ? "previous" : "next",
      from,
      selectedCell.column,
    );
    if (narrow !== null) {
      if (!narrow) return;
      setSelectedCell({ row: to, column: selectedCell.column });
      focusTableCell(to, selectedCell.column);
      return;
    }
    if (!tableStructureEditable) return;
    const nextRows = rows.map((row) => [...row]);
    const nextRowIds = [...rowIds];
    [nextRows[from], nextRows[to]] = [nextRows[to]!, nextRows[from]!];
    [nextRowIds[from], nextRowIds[to]] = [nextRowIds[to]!, nextRowIds[from]!];
    if (!updateTableStructure({ rows: nextRows, rowIds: nextRowIds })) return;
    setSelectedCell({ row: to, column: selectedCell.column });
    focusTableCell(to, selectedCell.column);
  };
  const moveTableColumn = (direction: -1 | 1) => {
    const from = selectedCell.column;
    const to = from + direction;
    const width = rows[0]?.length ?? 0;
    if (to < 0 || to >= width) return;
    const narrow = narrowTableStructure(
      "column-structure",
      direction < 0 ? "previous" : "next",
      selectedCell.row,
      from,
    );
    if (narrow !== null) {
      if (!narrow) return;
      setSelectedCell({ row: selectedCell.row, column: to });
      focusTableCell(selectedCell.row, to);
      return;
    }
    if (!tableStructureEditable) return;
    const nextRows = rows.map((row) => {
      const next = [...row];
      [next[from], next[to]] = [next[to]!, next[from]!];
      return next;
    });
    const nextColumnIds = [...columnIds];
    const nextAlignments = [...columnAlignments];
    [nextColumnIds[from], nextColumnIds[to]] = [nextColumnIds[to]!, nextColumnIds[from]!];
    const movedAlignment = nextAlignments[from]!;
    nextAlignments[from] = nextAlignments[to]!;
    nextAlignments[to] = movedAlignment;
    if (
      !updateTableStructure({
        rows: nextRows,
        columnIds: nextColumnIds,
        columnAlignments: nextAlignments,
      })
    )
      return;
    setSelectedCell({ row: selectedCell.row, column: to });
    focusTableCell(selectedCell.row, to);
  };
  const tableShortcut = useRef<(id: string) => boolean>(() => false);
  const runTableShortcut = (id: string) => {
    if (!editorEditable || !tableStructureEditable) return false;
    if (id === "table.addRow") addTableRow();
    else if (id === "table.deleteRow" && rows.length > 1) removeTableRow();
    else if (id === "table.addColumn") addTableColumn();
    else if (id === "table.deleteColumn" && (rows[0]?.length ?? 0) > 1) removeTableColumn();
    else return false;
    return true;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the table shortcut callback for the shortcut host to call
  useLayoutEffect(() => {
    tableShortcut.current = runTableShortcut;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches the table shortcut host to the table root DOM node while editable
  useEffect(() => {
    const root = tableRoot.current;
    if (!root || !tableEditable) return;
    return attachShortcutHost(root, "table", {
      capture: true,
      accepts: (event) =>
        editor.isEditable &&
        event.target instanceof Element &&
        Boolean(event.target.closest("[data-table-cell]")),
      execute: (id) => tableShortcut.current(id),
    });
  }, [tableEditable, editor, tableShortcut]);
  if (kind === "title") {
    return (
      <LatexTitleView
        node={node}
        updateAttributes={updateAttributes}
        editor={editor}
        selected={selected}
        getPos={getPos}
        draftKey={workspace.draftKey}
        editable={editorEditable}
      />
    );
  }
  if (kind === "abstract") {
    return (
      <NodeViewWrapper
        className="scient-latex-abstract-preview"
        data-selected={selected || undefined}
        contentEditable={false}
      >
        <h2>{languageLabels.abstract}</h2>
        <LatexTextField
          aria-label={gt`Abstract`}
          prose
          draftKey={fieldDraft("body")}
          disabled={!editorEditable || !structureEditable}
          rows={1}
          value={String(node.attrs.body ?? "")}
          onValueChange={(body) => updateAttributes({ body })}
        />
      </NodeViewWrapper>
    );
  }
  if (kind === "part") {
    const position = getPos();
    let ordinal = 1;
    if (typeof position === "number")
      editor.state.doc.nodesBetween(0, position, (earlier) => {
        if (
          earlier.type.name === "latexRichPreview" &&
          earlier.attrs.kind === "part" &&
          earlier.attrs.unnumbered !== true
        )
          ordinal += 1;
      });
    return (
      <NodeViewWrapper
        ref={objectRoot}
        className="scient-latex-rich-preview scient-latex-part-preview"
        contentEditable={false}
        onFocusCapture={focusObject}
      >
        <LatexObjectToolbar
          editor={editor}
          root={objectRoot}
          selected={selected}
          label={gt`Part tools`}
          name={gt({ context: "LaTeX object" })`Part`}
          position={gt({ context: "LaTeX object" })`Part`}
          inline
        >
          <PartNumberedOption
            editor={editor}
            getPos={getPos}
            fallback={node.attrs.unnumbered !== true}
            disabled={!editorEditable || !structureEditable}
            updateAttributes={updateAttributes}
          />
          <LatexFooterLabel
            label={gt`Part reference label`}
            value={String(node.attrs.label ?? "")}
            disabled={!editorEditable || !structureEditable}
            draftKey={fieldDraft("label")}
            onCommit={(label) => updateAttributes({ label })}
          />
        </LatexObjectToolbar>
        {node.attrs.unnumbered === true ? null : (
          <div className="scient-latex-part-number">
            {/* oxlint-disable-next-line t3code/no-untranslated-copy -- LaTeX's printed \\partname, which follows the document like the PDF */}
            Part {latexRomanNumber(ordinal)}
          </div>
        )}
        <LatexTextField
          aria-label={gt`Part title`}
          prose
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing) leaveObject(1);
          }}
          rows={1}
          draftKey={fieldDraft("title")}
          disabled={!editorEditable || !structureEditable}
          value={String(node.attrs.title ?? "")}
          onValueChange={(title) => updateAttributes({ title })}
        />
      </NodeViewWrapper>
    );
  }
  if (kind === "simple") {
    const environment = String(node.attrs.environment ?? "quotation");
    const codeFile = sourceMeta?.file as { path: string } | undefined;
    if (sourceMeta?.literal === true && codeFile)
      return (
        <NodeViewWrapper
          ref={objectRoot}
          className="scient-latex-simple-preview"
          data-environment={environment}
          contentEditable={false}
          onFocusCapture={focusObject}
        >
          <LatexLiteralFileView
            path={codeFile.path}
            caption={typeof node.attrs.caption === "string" ? node.attrs.caption : null}
            ordinal={listingOrdinal ?? ""}
          />
        </NodeViewWrapper>
      );
    if (sourceMeta?.literal === true) {
      const boxLayout = sourceMeta.boxLayout as
        | NonNullable<ReturnType<typeof latexColorBoxOpening>>["layout"]
        | null;
      return (
        <NodeViewWrapper
          ref={objectRoot}
          className={
            boxLayout
              ? "scient-latex-simple-preview scient-latex-color-box scient-latex-framed-listing"
              : "scient-latex-simple-preview"
          }
          data-environment={environment}
          contentEditable={false}
          onFocusCapture={focusObject}
          style={
            boxLayout
              ? ({
                  "--scient-box-background": latexColorCss(boxLayout.colback),
                  "--scient-box-frame": latexColorCss(boxLayout.colframe),
                  "--scient-box-title": latexColorCss(boxLayout.coltitle),
                  "--scient-box-padding": boxLayout.padding,
                  borderWidth: boxLayout.borderWidth,
                  borderRadius: boxLayout.radius,
                } as CSSProperties)
              : undefined
          }
        >
          {boxLayout && node.attrs.title && (
            <div className="scient-latex-color-box-title">
              <LatexStatementTitle
                editor={editor}
                label={gt`Box title`}
                value={String(node.attrs.title)}
                source={escapeText(String(node.attrs.title))}
                editing={statementTitleEditing}
                editable={editorEditable && structureEditable}
                draftKey={fieldDraft("title")}
                onEditing={setStatementTitleEditing}
                onChange={(title) => updateAttributes({ title })}
                onExit={() =>
                  moveFocus(
                    () =>
                      objectRoot.current?.querySelector<HTMLTextAreaElement>(
                        `[aria-label=${JSON.stringify(gt`Code listing`)}]`,
                      ),
                    { preventScroll: true },
                  )
                }
              />
            </div>
          )}
          <LatexLiteralCodeView
            environment={environment}
            body={String(node.attrs.body ?? "")}
            caption={typeof node.attrs.caption === "string" ? node.attrs.caption : null}
            captionLocked={sourceMeta.captionLocked === true}
            bodyLocked={sourceMeta.codeLocked === true}
            captionEditing={environment === "lstlisting" && captionEditing}
            ordinal={listingOrdinal ?? ""}
            presentation={
              (sourceMeta.listingPresentation ?? null) as LatexListingPresentation | null
            }
            disabled={!editorEditable || !structureEditable}
            bodyDraftKey={fieldDraft("body")}
            captionDraftKey={fieldDraft("caption")}
            onBodyChange={(body, kept) =>
              editor.commands.command(({ tr }) => {
                const pos = getPos();
                if (typeof pos !== "number") return false;
                const base = String(node.attrs.body ?? "");
                tr.setNodeMarkup(pos, undefined, { ...node.attrs, body });
                if (kept) tr.setMeta(LATEX_FIELD_EDIT, { pos, base, text: body, same: kept });
                return true;
              })
            }
            onCaptionEditing={setCaptionEditing}
            onCaptionChange={(caption) =>
              updateAttributes({ caption: caption || null, ...(caption ? {} : { label: null }) })
            }
            onExit={() => leaveObject(1)}
          />
          {environment === "lstlisting" && (
            <LatexObjectToolbar
              editor={editor}
              root={objectRoot}
              selected={selected}
              label={gt`Code tools`}
              name={gt({ context: "LaTeX object" })`Code`}
              position={gt({ context: "LaTeX object" })`Code`}
              inline
            >
              <LatexCodeControls
                node={node}
                editor={editor}
                getPos={getPos}
                updateAttributes={updateAttributes}
                editable={editorEditable && structureEditable}
                draftKey={fieldDraft("label")}
                onCaption={() => {
                  openFieldNow(
                    () => setCaptionEditing(true),
                    () =>
                      objectRoot.current?.querySelector<HTMLTextAreaElement>(
                        `[aria-label=${JSON.stringify(gt`Listing caption`)}]`,
                      ),
                    { preventScroll: true },
                  );
                }}
              />
            </LatexObjectToolbar>
          )}
        </NodeViewWrapper>
      );
    }
    const label =
      (
        {
          quotation: "Quotation",
          verse: "Verse",
          verbatim: "Verbatim",
          "verbatim*": "Verbatim*",
          alltt: "LyX-Code",
          lstlisting: "LyX-Code",
          flushleft: "Address",
          flushright: "Right Address",
        } as Record<string, string>
      )[environment] ?? environment;
    return (
      <NodeViewWrapper
        ref={objectRoot}
        className="scient-latex-simple-preview"
        data-environment={environment}
        contentEditable={false}
        onFocusCapture={focusObject}
      >
        <LatexTextField
          aria-label={label}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            leaveObject(1);
          }}
          rows={environment === "quotation" ? 2 : 1}
          draftKey={fieldDraft("body")}
          disabled={!editorEditable || !structureEditable}
          value={String(node.attrs.body ?? "")}
          onValueChange={(body) => updateAttributes({ body })}
        />
      </NodeViewWrapper>
    );
  }
  if (kind === "compiledAlgorithm") {
    return (
      <NodeViewWrapper
        ref={objectRoot}
        contentEditable={false}
        className="scient-latex-compiled-algorithm"
      >
        <LatexTikzArtwork
          source={compiledAlgorithmPresentation?.source ?? String(node.attrs.raw)}
          preamble={authoring?.source.slice(0, latexPreambleEnd(authoring.source)) ?? ""}
          environmentId={workspace.environmentId}
          cwd={workspace.cwd}
          relativePath={drawingRootPath ?? workspace.relativePath}
          algorithmNumber={
            compiledAlgorithmPresentation?.number == null
              ? undefined
              : Number(compiledAlgorithmPresentation.number)
          }
          label={gt`Compiled algorithm`}
        />
      </NodeViewWrapper>
    );
  }
  if (kind === "bibliography") {
    const external = sourceMeta?.externalBibliography === true;
    const bibliographyItems = external ? (bibliographyPresentation?.items ?? []) : items;
    const bibliographyEntries = external
      ? null
      : (sourceMeta?.entries as { editable?: boolean }[] | undefined);
    return (
      <NodeViewWrapper
        ref={objectRoot}
        className="scient-latex-rich-preview scient-latex-bibliography-preview"
        contentEditable={false}
        onFocusCapture={focusObject}
      >
        <h2>
          {
            // \bibname in book and report, \refname otherwise, in the document's language.
            bibliographyPresentation?.title === "Bibliography"
              ? languageLabels.bibliography
              : languageLabels.references
          }
        </h2>
        {external && sourceMeta?.biblatex !== true && !bibliographyPresentation?.items && (
          <p>
            <T>
              Rebuild the PDF to display the bibliography. Manage entries in Document → References.
            </T>
          </p>
        )}
        <ol>
          {withStableKeys(bibliographyItems, (item) => String(item.label ?? "")).map(
            ({ value: item, index, key }) => (
              <Fragment key={key}>
                <li
                  data-latex-bibliography-item={index}
                  onPointerDown={() => setDescriptionItem(index)}
                >
                  <span className="scient-latex-bibliography-label">
                    [{bibliographyPresentation?.labels[index] ?? "?"}]
                  </span>
                  {bibliographyEntries?.[index]?.editable === true &&
                  node.attrs.editable === true ? (
                    <LatexInlineField
                      owner={editor}
                      source={String(item.body ?? "")}
                      // The entry's citation key names it, as its \bibitem does.
                      label={String(item.label ?? "")}
                      cell={`bibitem-${index}`}
                      width="paragraph"
                      extensions={inlineFieldExtensions}
                      disabled={!editorEditable}
                      draftKey={fieldDraft(`bibitem:${key}`)}
                      onFocus={() => setDescriptionItem(index)}
                      onChange={(value, edit, history) => {
                        const position = getPos();
                        if (!editorEditable || typeof position !== "number") return false;
                        return latexUpdateFieldAttributes(
                          editor,
                          position,
                          {
                            items: items.map((entry, at) =>
                              at === index ? { ...entry, body: value } : entry,
                            ),
                          },
                          ["items", index, "body"],
                          value,
                          edit,
                          history,
                        );
                      }}
                      onTab={(direction) => {
                        const next = objectRoot.current?.querySelector<
                          HTMLElement & { editor?: Editor }
                        >(`[data-table-cell="bibitem-${index + direction}"]`);
                        if (next?.editor)
                          moveFocus(() => ({
                            dom: next,
                            focus: () => focusInlineField(next, "end"),
                          }));
                        else leaveObject(direction);
                      }}
                      onExit={leaveObject}
                    />
                  ) : (
                    <LatexProsePreview
                      source={
                        sourceMeta?.bibliographySource === true || external
                          ? String(item.body ?? "")
                          : escapeText(String(item.body ?? ""))
                      }
                    />
                  )}
                </li>
              </Fragment>
            ),
          )}
        </ol>
      </NodeViewWrapper>
    );
  }
  if (kind === "toc") {
    const entries = contentsPresentation ?? [];
    const listKind =
      node.attrs.environment === "listoffigures"
        ? "figures"
        : node.attrs.environment === "listoftables"
          ? "tables"
          : "contents";
    return (
      <NodeViewWrapper
        className="scient-latex-toc-preview"
        data-paged-passive-root="contents"
        data-list-kind={listKind}
        contentEditable={false}
      >
        <h2>
          {listKind === "figures"
            ? languageLabels.figures
            : listKind === "tables"
              ? languageLabels.tables
              : languageLabels.contents}
        </h2>
        {entries.length > 0 ? (
          <ol>
            {withStableKeys(entries, (entry) =>
              JSON.stringify([entry.position, entry.kind, entry.level, entry.number, entry.title]),
            ).map(({ value: entry, index, key }) => (
              <Fragment key={key}>
                <li
                  data-level={Number(entry.level ?? 1)}
                  data-unnumbered={!entry.number || undefined}
                  data-latex-toc-entry={index}
                >
                  <button
                    type="button"
                    aria-label={gt`Go to ${{ title: String(entry.title ?? "") }}`}
                    onClick={() =>
                      navigateToEquation(editor.view, {
                        position: entry.position,
                        row: 0,
                        number: entry.number,
                        kind: entry.kind,
                      })
                    }
                  >
                    <span>{String(entry.number ?? "")}</span>
                    <span className="scient-latex-toc-title">
                      <span>{String(entry.title ?? "")}</span>
                    </span>
                    <span className="scient-latex-toc-page">{entry.page ?? ""}</span>
                  </button>
                </li>
              </Fragment>
            ))}
          </ol>
        ) : (
          <p>
            {listKind === "contents"
              ? gt`The table of contents will be generated from headings and explicit contents entries.`
              : listKind === "figures"
                ? gt`No captioned figures yet.`
                : gt`No captioned tables yet.`}
          </p>
        )}
      </NodeViewWrapper>
    );
  }
  // A running head or footer line prints away from here: a small locked piece.
  if (kind === "documentCommand" && LATEX_RUNNING_FRONT_MATTER.has(String(node.attrs.environment)))
    return <LatexBlockSwitchView source={String(node.attrs.raw ?? "")} />;
  if (kind === "documentCommand" && LATEX_LETTER_LINES.has(String(node.attrs.environment))) {
    const line = String(node.attrs.environment);
    const printedName =
      line === "cc" ? languageLabels.cc : line === "encl" ? languageLabels.encl : null;
    // The closing prints the signer current in its letter.
    const position = line === "closing" ? getPos() : undefined;
    const $position = typeof position === "number" ? editor.state.doc.resolve(position) : null;
    const letter = $position
      ? Array.from({ length: $position.depth + 1 }, (_, depth) => $position.node(depth))
          .reverse()
          .find((ancestor) => ancestor.attrs.layout?.letter)?.attrs.layout.letter
      : null;
    const signature = typeof letter?.signature === "string" ? letter.signature : null;
    return (
      <NodeViewWrapper
        className="scient-latex-letter-line"
        data-letter-line={line}
        contentEditable={false}
      >
        {printedName ? <span>{printedName}: </span> : null}
        <LatexTextField
          aria-label={printedName ?? line}
          draftKey={fieldDraft("body")}
          disabled={!editorEditable || !structureEditable || sourceMeta?.bodyEditable !== true}
          rows={1}
          value={String(node.attrs.body ?? "")}
          onValueChange={(body) => updateAttributes({ body })}
        />
        {signature ? <div className="scient-latex-letter-signature">{signature}</div> : null}
      </NodeViewWrapper>
    );
  }
  if (
    kind === "documentCommand" &&
    (node.attrs.environment === "keywords" || node.attrs.environment === "ccsdesc")
  ) {
    const keywords = node.attrs.environment === "keywords";
    const position = getPos();
    // acmart prints one "CCS Concepts" heading before a run of concepts.
    const continued =
      !keywords &&
      typeof position === "number" &&
      editor.state.doc.resolve(position).nodeBefore?.attrs.environment === "ccsdesc";
    const label = keywords ? languageLabels.keywords : languageLabels.concepts;
    return (
      <NodeViewWrapper className="scient-latex-keywords" contentEditable={false}>
        {continued ? null : <strong>{label}</strong>}
        <LatexFieldPiecesView
          aria-label={label}
          draftKey={fieldDraft("body")}
          disabled={!editorEditable || !structureEditable}
          pieces={Array.isArray(node.attrs.pieces) ? node.attrs.pieces : []}
          onPiecesChange={(pieces) =>
            updateAttributes({ pieces, body: pieces.map((piece) => piece.text).join("") })
          }
        />
      </NodeViewWrapper>
    );
  }
  if (kind === "documentCommand") {
    return (
      <NodeViewWrapper
        className="scient-latex-document-command"
        contentEditable={false}
        {...(node.attrs.environment === "definition"
          ? { "data-definition": "", role: "note", "aria-label": gt`LaTeX definition` }
          : { "aria-hidden": true })}
      />
    );
  }
  if (kind === "switch") return <LatexBlockSwitchView source={String(node.attrs.raw ?? "")} />;
  if (kind === "spacing") {
    return (
      <NodeViewWrapper
        className="scient-latex-layout-spacing"
        data-spacing={String(node.attrs.environment)}
        style={sourceMeta?.height ? { height: String(sourceMeta.height) } : undefined}
        contentEditable={false}
        aria-hidden="true"
      />
    );
  }
  if (kind === "columnMode")
    return (
      <NodeViewWrapper
        className="scient-latex-column-mode"
        contentEditable={false}
        aria-label={gt`Column transition`}
      />
    );
  if (kind === "rule")
    return (
      <NodeViewWrapper
        className="scient-latex-content-rule"
        contentEditable={false}
        aria-label={gt`Printed rule`}
        style={{
          width: String(sourceMeta?.width ?? "100%"),
          height: String(sourceMeta?.height ?? "0px"),
          background: "currentColor",
        }}
      />
    );
  if (kind === "pagebreak") {
    const command =
      String(node.attrs.raw ?? "").trim() === "\\clearpage" ? "\\clearpage" : "\\newpage";
    return (
      <NodeViewWrapper
        aria-label={gt`${{ command }} page break`}
        className="scient-latex-page-break"
        contentEditable={false}
      />
    );
  }
  if (kind === "figureLayout") {
    const panels = (sourceMeta?.panels ?? []) as LatexFigurePanel[];
    const figureItems = (node.attrs.items ?? []) as {
      body: string;
      path: string;
      caption: string;
      label: string;
    }[];
    const editable = editorEditable && structureEditable;
    const changeItem = (
      index: number,
      field: "body" | "caption" | "label" | "path",
      value: string,
    ) => {
      if (!editable) return false;
      updateAttributes({
        items: figureItems.map((item, at) => (at === index ? { ...item, [field]: value } : item)),
      });
      const position = getPos();
      return (
        typeof position === "number" &&
        editor.state.doc.nodeAt(position)?.attrs.items?.[index]?.[field] === value
      );
    };
    const activePanel = Math.min(descriptionItem, panels.length - 1);
    const panel = panels[activePanel];
    const item = figureItems[activePanel];
    // A caption the command just added renders now and takes focus in its task.
    const focusCaption = (index?: number) =>
      openFieldNow(
        () => {},
        () =>
          objectRoot.current?.querySelector<HTMLTextAreaElement>(
            index === undefined
              ? `[aria-label=${JSON.stringify(gt`Figure caption`)}]`
              : `[aria-label=${JSON.stringify(gt`Panel ${{ number: index + 1 }} caption`)}]`,
          ),
        { preventScroll: true },
      );
    return (
      <NodeViewWrapper
        ref={objectRoot}
        className="scient-latex-rich-preview scient-latex-figure-preview scient-latex-figure-layout"
        contentEditable={false}
        onFocusCapture={focusObject}
      >
        <LatexObjectToolbar
          editor={editor}
          root={objectRoot}
          selected={selected}
          label={gt`Figure tools`}
          name={gt({ context: "LaTeX object" })`Figure`}
          position={gt({ context: "LaTeX object" })`Figure`}
          inline
        >
          {panels.length > 1 && (
            <DockMenu
              icon={undefined}
              label={gt({ context: "LaTeX object" })`Panel`}
              commandScope="latex"
            >
              <MenuRadioGroup value={String(activePanel)}>
                {panels.map((_panel, index) => (
                  <DockCommandRadioItem
                    // oxlint-disable-next-line react/no-array-index-key -- Panel commands address fixed editor slots; image/label edits must retain the open menu item.
                    key={index}
                    value={String(index)}
                    size="compact"
                    onClick={() => setDescriptionItem(index)}
                  >
                    {gt`Panel ${{ number: index + 1 }}`}
                  </DockCommandRadioItem>
                ))}
              </MenuRadioGroup>
            </DockMenu>
          )}
          {panel?.path != null &&
            item &&
            workspace.environmentId &&
            workspace.cwd &&
            workspace.relativePath && (
              <DockMenu
                icon={undefined}
                label={gt`Replace`}
                commandScope="latex"
                disabled={!editable}
              >
                <ReplacementImages
                  environmentId={workspace.environmentId}
                  cwd={workspace.cwd}
                  onChoose={(path) =>
                    changeItem(
                      activePanel,
                      "path",
                      relativeLatexImagePath(workspace.relativePath!, path),
                    )
                  }
                />
              </DockMenu>
            )}
          {Boolean(sourceMeta?.captionRange) && (
            <button
              type="button"
              className={dockButtonClass()}
              disabled={!editable}
              onClick={() => focusCaption()}
            >
              <T>Caption</T>
            </button>
          )}
          {Boolean(sourceMeta?.labelRange) && (
            <LatexFooterLabel
              label={gt`Figure reference label`}
              value={tableLabel}
              disabled={!editable}
              draftKey={fieldDraft("label")}
              onCommit={(label) => updateAttributes({ label })}
            />
          )}
          {panel?.captionRange && (
            <button
              type="button"
              className={dockButtonClass()}
              disabled={!editable}
              onClick={() => focusCaption(activePanel)}
            >
              <T>Panel caption</T>
            </button>
          )}
          {panel?.labelRange && item && (
            <LatexFooterLabel
              label={gt`Panel reference label`}
              value={item.label}
              disabled={!editable}
              draftKey={fieldDraft(`panel:${activePanel}:label`)}
              onCommit={(value) => changeItem(activePanel, "label", value)}
            />
          )}
        </LatexObjectToolbar>
        <figure>
          <div
            className="scient-latex-figure-panels"
            data-spread={sourceMeta?.spreadPanels === true || undefined}
          >
            {panels.map((panel, index) => {
              const item = figureItems[index]!;
              const letter = figurePresentation?.panels[index] ?? null;
              return (
                // oxlint-disable-next-line react/no-array-index-key -- The source model owns panel slots; content/offset keys would remount active caption editors while typing.
                <Fragment key={index}>
                  {panel.rowBreakBefore ? (
                    <div aria-hidden="true" style={{ flexBasis: "100%", height: 0 }} />
                  ) : null}
                  <div
                    className="scient-latex-figure-panel"
                    data-latex-figure-panel={index}
                    onPointerDownCapture={() => setDescriptionItem(index)}
                    onFocusCapture={() => setDescriptionItem(index)}
                    style={{
                      width: panel.panelWidth ?? "100%",
                      alignSelf:
                        panel.alignment === "t"
                          ? "baseline"
                          : panel.alignment === "c"
                            ? "center"
                            : "flex-end",
                    }}
                  >
                    <LatexFigureArtwork artwork={panel}>
                      {panel.tikz ? (
                        <LatexTikzArtwork
                          source={item.body}
                          preamble={
                            authoring?.source.slice(0, latexPreambleEnd(authoring.source)) ?? ""
                          }
                          environmentId={workspace.environmentId}
                          cwd={workspace.cwd}
                          relativePath={drawingRootPath ?? workspace.relativePath}
                        />
                      ) : panel.path !== null ? (
                        <LatexFigureImage
                          alt={item.caption || caption}
                          path={item.path}
                          width={"\\linewidth"}
                          options={panel.graphicsOptions}
                          workspace={workspace}
                        />
                      ) : (
                        <LatexTextField
                          aria-label={gt`Figure panel ${{ number: index + 1 }} text`}
                          draftKey={fieldDraft(`panel:${index}:body`)}
                          disabled={!editable}
                          rows={1}
                          value={item.body}
                          onValueChange={(value) => changeItem(index, "body", value)}
                        />
                      )}
                    </LatexFigureArtwork>
                    {panel.captionRange ? (
                      <div className="scient-latex-subfigure-caption">
                        {letter ? <span>({letter})</span> : null}
                        <LatexTextField
                          aria-label={gt`Panel ${{ number: index + 1 }} caption`}
                          prose
                          draftKey={fieldDraft(`panel:${index}:caption`)}
                          disabled={!editable}
                          rows={1}
                          value={item.caption}
                          onValueChange={(value) => changeItem(index, "caption", value)}
                        />
                      </div>
                    ) : null}
                  </div>
                </Fragment>
              );
            })}
          </div>
          {sourceMeta?.captionRange ? (
            <figcaption className="scient-latex-figure-numbered-caption">
              {figurePresentation?.number ? (
                <span>
                  {languageLabels.figure} {figurePresentation.number}:
                </span>
              ) : null}
              <LatexTextField
                aria-label={gt`Figure caption`}
                prose
                draftKey={fieldDraft("caption")}
                disabled={!editable}
                rows={1}
                value={caption}
                onValueChange={(caption) => updateAttributes({ caption })}
              />
            </figcaption>
          ) : null}
        </figure>
      </NodeViewWrapper>
    );
  }
  if (kind === "figure") {
    const figureEditable = structureEditable && editorEditable;
    const hasCaption = latexVisualFloatHasCaption({ attrs: node.attrs });
    const captionPosition = String(node.attrs.figureCaptionPosition ?? "below");
    const figureCaption =
      hasCaption || captionEditing ? (
        <figcaption className="scient-latex-figure-numbered-caption">
          {hasCaption && figurePresentation?.number ? (
            <span>
              {languageLabels.figure} {figurePresentation.number}:
            </span>
          ) : null}
          {node.attrs.sourceMeta?.captionLocked === true ? (
            // A label written in the caption prints nothing there.
            <LatexProsePreview
              source={caption.replace(/\\label\s*\{[^{}]*\}/gu, "")}
              editor={editor}
              rootSource={authoring?.source}
            />
          ) : node.attrs.sourceMeta?.captionRich === true ? (
            <LatexInlineField
              owner={editor}
              source={caption}
              label={gt`Figure caption`}
              cell="caption"
              width="paragraph"
              extensions={inlineFieldExtensions}
              disabled={!figureEditable}
              draftKey={fieldDraft("caption")}
              onFocus={() => setCaptionEditing(true)}
              onChange={(value, edit, history) => {
                const position = getPos();
                return latexUpdateFieldAttributes(
                  editor,
                  position,
                  { caption: value },
                  ["caption"],
                  value,
                  edit,
                  history,
                );
              }}
              onRemoveEmpty={removeEmptyCaption}
              onTab={(direction) => {
                setCaptionEditing(false);
                leaveObject(direction);
              }}
              onExit={(direction) => {
                setCaptionEditing(false);
                leaveObject(direction);
              }}
            />
          ) : (
            <LatexTextField
              aria-label={gt`Figure caption`}
              prose
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) leaveObject(1);
              }}
              rows={1}
              disabled={!figureEditable}
              onRemoveEmpty={removeEmptyCaption}
              draftKey={fieldDraft("caption")}
              value={caption}
              onFocus={() => setCaptionEditing(true)}
              // A first caption the source refused stays shown with its text.
              onBlur={(event) => {
                if (hasCaption || !event.currentTarget.value) setCaptionEditing(false);
              }}
              // Deleting the text leaves an empty caption; removing it is a separate step.
              onValueChange={(caption) => updateAttributes({ caption })}
            />
          )}
        </figcaption>
      ) : null;
    return (
      <NodeViewWrapper
        ref={objectRoot}
        onFocusCapture={focusObject}
        className="scient-latex-rich-preview scient-latex-figure-preview"
        contentEditable={false}
      >
        <LatexFigureToolbar
          editor={editor}
          root={objectRoot}
          selected={selected}
          editable={figureEditable}
          workspace={workspace}
          width={String(node.attrs.figureWidth ?? "")}
          alignment={String(node.attrs.figureAlignment ?? "center")}
          placement={String(node.attrs.figurePlacement ?? "")}
          captionPosition={captionPosition}
          hasCaption={hasCaption}
          captionLocked={node.attrs.sourceMeta?.captionLocked === true}
          label={String(node.attrs.label ?? "")}
          draftKey={fieldDraft("label")}
          onReplace={(path) => updateAttributes({ path })}
          onAppearance={(attrs) => updateAttributes(attrs)}
          onLabel={(label) => updateAttributes({ label })}
          onCaption={() => {
            openFieldNow(
              () => setCaptionEditing(true),
              () =>
                objectRoot.current?.querySelector<HTMLTextAreaElement>(
                  `[aria-label=${JSON.stringify(gt`Figure caption`)}]`,
                ),
            );
          }}
          onDelete={deleteNode}
        />
        <figure data-align={String(node.attrs.figureAlignment ?? "center")}>
          {captionPosition === "above" && figureCaption}
          <LatexFigureImage
            alt={caption}
            path={String(node.attrs.path ?? "")}
            width={String(node.attrs.figureWidth ?? "")}
            options={String(node.attrs.figureOptions ?? "")}
            workspace={workspace}
          />
          {captionPosition !== "above" && figureCaption}
        </figure>
      </NodeViewWrapper>
    );
  }
  if (kind === "scientific") {
    const scientificEditable = structureEditable && editorEditable;
    const environment = String(node.attrs.environment ?? "theorem");
    const title = String(node.attrs.title ?? "");
    const proof = environment === "proof";
    const exitTitle = () => {
      moveFocus(() =>
        objectRoot.current?.querySelector<HTMLTextAreaElement>(
          `textarea[aria-label=${JSON.stringify(gt`Scientific statement body`)}]`,
        ),
      );
    };
    const titleField = (
      <LatexStatementTitle
        editor={editor}
        value={title}
        source={escapeText(title)}
        editing={statementTitleEditing}
        editable={scientificEditable}
        draftKey={fieldDraft("title")}
        onEditing={setStatementTitleEditing}
        onChange={(title) => updateAttributes({ title, titleRemoved: title === "" })}
        onExit={exitTitle}
      />
    );
    return (
      <NodeViewWrapper
        ref={objectRoot}
        onFocusCapture={focusObject}
        className="scient-latex-rich-preview scient-latex-scientific-preview"
        data-environment={environment}
        contentEditable={false}
      >
        <LatexStatementToolbar
          editor={editor}
          root={objectRoot}
          selected={selected}
          editable={scientificEditable}
          environment={environment}
          proof={proof}
          hasTitle={Boolean(title)}
          labels={[
            { id: "label", value: String(node.attrs.label ?? ""), draftKey: fieldDraft("label") },
          ]}
          onType={(environment) => updateAttributes({ environment })}
          onTitle={() => {
            const field = () =>
              objectRoot.current?.querySelector<HTMLTextAreaElement>(
                ".scient-latex-statement-title textarea",
              );
            if (openFieldNow(() => setStatementTitleEditing(true), field, { preventScroll: true }))
              field()?.setSelectionRange(0, 0);
          }}
          onLabel={(_id, label) => updateAttributes({ label })}
        />
        <div className="scient-latex-scientific-heading">
          <strong>
            {proof && (title || statementTitleEditing)
              ? titleField
              : environment[0]!.toUpperCase() + environment.slice(1)}
            {!proof && (title || statementTitleEditing) ? <> ({titleField})</> : null}.
          </strong>
        </div>
        <LatexTextField
          aria-label={gt`Scientific statement body`}
          disabled={!scientificEditable}
          rows={1}
          draftKey={fieldDraft("body")}
          value={String(node.attrs.body ?? "")}
          onValueChange={(body) => updateAttributes({ body })}
        />
      </NodeViewWrapper>
    );
  }
  const tableCaption =
    kind === "table" &&
    (tableHasCaption || captionEditing ? (
      <figcaption
        data-placement={tablePresentation.captionAfter ? "below" : "above"}
        data-numbered={tableNumber !== null || undefined}
      >
        {tableHasCaption && tableNumber !== null ? (
          <span className="scient-latex-table-caption-number">
            {languageLabels.table} {tableNumber}:{" "}
          </span>
        ) : null}
        {captionEditable ? (
          <LatexTextField
            aria-label={gt`Table caption`}
            prose
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing) leaveObject(1);
            }}
            draftKey={fieldDraft("caption")}
            onRemoveEmpty={removeEmptyCaption}
            onFocus={() => setCaptionEditing(true)}
            onBlur={() => setCaptionEditing(false)}
            rows={1}
            disabled={!editorEditable}
            value={caption}
            // Clearing the text keeps the command, its short caption and label; removing the
            // caption is a separate action.
            onValueChange={(nextCaption) => updateAttributes({ caption: nextCaption })}
          />
        ) : (
          caption
        )}
      </figcaption>
    ) : null);
  return (
    <NodeViewWrapper
      ref={objectRoot}
      className="scient-latex-rich-preview"
      data-kind={kind}
      data-document-selected={
        decorations.some((decoration) => decoration.spec.latexDocumentSelected === true) ||
        undefined
      }
      data-description-style={
        kind === "description" ? String(node.attrs.descriptionStyle ?? "standard") : undefined
      }
      data-selected={selected || undefined}
      contentEditable={false}
      style={
        kind === "description" && typeof node.attrs.descriptionLeftMargin === "string"
          ? ({
              "--scient-description-left-margin": node.attrs.descriptionLeftMargin,
            } as CSSProperties)
          : undefined
      }
      onFocusCapture={(event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.target)) return;
        focusObject(event);
        if (kind !== "table") setObjectActive(true);
      }}
      onBlurCapture={(event: FocusEvent<HTMLElement>) => {
        if (
          kind !== "table" &&
          event.currentTarget.contains(event.target) &&
          !event.currentTarget.contains(event.relatedTarget as globalThis.Node | null)
        )
          setObjectActive(false);
      }}
    >
      {kind === "description" ? (
        <>
          <LatexObjectToolbar
            editor={editor}
            root={objectRoot}
            selected={selected}
            label={gt`Description list tools`}
            name={gt({ context: "LaTeX object" })`Description list`}
            position={gt({ context: "LaTeX object" })`List`}
            inline
          >
            <DockMenu
              icon={undefined}
              label={gt`Items`}
              commandScope="latex"
              disabled={!editorEditable || !descriptionEditable}
            >
              <DockCommandItem onClick={addDescriptionItem}>
                <T>Insert item</T>
              </DockCommandItem>
              <DockCommandItem
                disabled={items.length <= 1}
                onClick={() => removeDescriptionItem(Math.min(descriptionItem, items.length - 1))}
              >
                <T>Delete item</T>
              </DockCommandItem>
            </DockMenu>
          </LatexObjectToolbar>
          <dl>
            {keyedItems.map(({ index, key, value: item }) => (
              <Fragment key={key}>
                <div
                  data-latex-description-item={index}
                  onFocusCapture={() => setDescriptionItem(index)}
                >
                  <dt>
                    {descriptionEditable ? (
                      <input
                        ref={latexProseField}
                        data-description-item-label=""
                        // oxlint-disable-next-line t3code/no-untranslated-copy -- identifies the field: latexVisualObjectSourceRange.ts matches this English label
                        aria-label={`Description item ${index + 1} label`}
                        onKeyDown={(event) => descriptionKeyDown(event, index, "label")}
                        disabled={!editorEditable}
                        data-empty={!String(item.label ?? "").trim() || undefined}
                        {...descriptionInput(index, "label", String(item.label ?? ""))}
                      />
                    ) : (
                      String(item.label ?? "")
                    )}
                  </dt>
                  <dd>
                    {descriptionEditable ? (
                      <textarea
                        // oxlint-disable-next-line t3code/no-untranslated-copy -- identifies the field: latexVisualObjectSourceRange.ts matches this English label
                        aria-label={`Description item ${index + 1} body`}
                        onKeyDown={(event) => descriptionKeyDown(event, index, "body")}
                        disabled={!editorEditable}
                        rows={1}
                        data-empty={!String(item.body ?? "").trim() || undefined}
                        {...descriptionInput(index, "body", String(item.body ?? ""))}
                      />
                    ) : (
                      String(item.body ?? "")
                    )}
                  </dd>
                </div>
              </Fragment>
            ))}
          </dl>
        </>
      ) : (
        <figure
          ref={tableRoot}
          tabIndex={-1}
          aria-label={gt`Table selection`}
          data-table-style={String(node.attrs.tableStyle ?? "plain")}
          data-table-kind={String(node.attrs.tableKind ?? "fixed")}
          data-table-float={tablePresentation.hasFloat || undefined}
        >
          <LatexTableToolbar
            source={serializeLatexVisualBlock(node.toJSON()) ?? String(node.attrs.raw ?? "")}
            onProperties={(action) => {
              if (!authoring.prepare()) return;
              const selection = tableSelection.selection;
              const bounds = selection
                ? latexTableSelectionBounds(
                    tableLayout,
                    Math.min(selection.anchor.row, selection.head.row),
                    Math.max(selection.anchor.row, selection.head.row),
                    Math.min(selection.anchor.column, selection.head.column),
                    Math.max(selection.anchor.column, selection.head.column),
                  )
                : {
                    firstRow: selectedCell.row,
                    lastRow: selectedCell.row,
                    firstColumn: selectedCell.column,
                    lastColumn: selectedCell.column,
                  };
              const error = editLatexObjectSource(editor, getPos(), authoring.source, (source) =>
                editLatexTable(source, bounds, action, tableEditOptions),
              );
              authoring.reportError?.(error);
            }}
            editor={editor}
            tableRoot={tableRoot}
            selected={selected}
            editable={editorEditable && tableEditable}
            structureEditable={editorEditable && tableStructureEditable}
            canMergeCells={Boolean(
              tableSelection.selection &&
              (tableSelection.selection.anchor.row !== tableSelection.selection.head.row ||
                tableSelection.selection.anchor.column !== tableSelection.selection.head.column),
            )}
            canSplitCell={Boolean(
              firstSelectedTableCell &&
              (firstSelectedTableCell.rowSpan > 1 || firstSelectedTableCell.colSpan > 1),
            )}
            row={selectedCell.row}
            column={selectedCell.column}
            rowCount={rows.length}
            columnCount={rows[0]?.length ?? 0}
            style={String(node.attrs.tableStyle ?? "plain")}
            width={String(node.attrs.tableKind ?? "fixed")}
            header={node.attrs.hasHeader === true}
            hasCaption={tableHasCaption}
            label={tableLabel}
            draftKey={fieldDraft("label")}
            captionEditable={captionEditable}
            labelEditable={labelEditable}
            onActiveChange={setObjectActive}
            onAddRow={addTableRow}
            onRemoveRow={removeTableRow}
            onMoveRow={moveTableRow}
            onAddColumn={addTableColumn}
            onRemoveColumn={removeTableColumn}
            onMoveColumn={moveTableColumn}
            onStyle={(tableStyle) => updateTableStructure({ tableStyle })}
            onWidth={(tableKind) => updateTableStructure({ tableKind })}
            onHeader={() => updateTableStructure({ hasHeader: node.attrs.hasHeader !== true })}
            onEditCaption={() => {
              openFieldNow(
                () => setCaptionEditing(true),
                () =>
                  tableRoot.current?.querySelector<HTMLTextAreaElement>(
                    `[aria-label=${JSON.stringify(gt`Table caption`)}]`,
                  ),
              );
            }}
            onLabel={(label) => {
              updateAttributes({ label });
            }}
            onDelete={deleteNode}
          />
          {!tablePresentation.captionAfter && tableCaption}
          <div className="scient-latex-rich-table-scroll">
            <table
              data-mixed-columns={mixedTableColumns || undefined}
              data-trim-left={
                (!node.attrs.tableCanonical && tablePresentation.trimLeft) || undefined
              }
              data-trim-right={
                (!node.attrs.tableCanonical && tablePresentation.trimRight) || undefined
              }
              style={
                {
                  "--scient-latex-tabcolsep": tablePresentation.tabColSep,
                  "--scient-latex-array-stretch": tablePresentation.arrayStretch,
                  "--scient-latex-extra-row-height": tablePresentation.extraRowHeight,
                  fontSize: tablePresentation.explicitSize
                    ? `var(--scient-latex-size-${tablePresentation.size})`
                    : "inherit",
                  lineHeight: tablePresentation.explicitSize
                    ? `var(--scient-latex-baseline-${tablePresentation.size})`
                    : "inherit",
                  width:
                    !node.attrs.tableCanonical && node.attrs.tableKind === "stretch"
                      ? tablePresentation.width
                      : undefined,
                } as CSSProperties
              }
            >
              {!node.attrs.tableCanonical &&
              (mixedTableColumns ||
                tablePresentation.columnWidths.some((width) => width !== null)) ? (
                <colgroup>
                  {tablePresentation.columnWidths.map((width, index) => (
                    <col
                      key={columnIds[index] ?? index}
                      style={
                        width === null
                          ? tableColumnKinds[index] === "natural" && mixedTableColumns
                            ? { width: "1px" }
                            : undefined
                          : {
                              width: `calc(${width}in + ${2 - (index === 0 && tablePresentation.trimLeft ? 1 : 0) - (index === tablePresentation.columnWidths.length - 1 && tablePresentation.trimRight ? 1 : 0)} * var(--scient-latex-tabcolsep))`,
                            }
                      }
                    />
                  ))}
                </colgroup>
              ) : null}
              {longtable ? (
                <tbody
                  data-paged-measurement="true"
                  className="scient-latex-longtable-measurements"
                >
                  <LatexLongTableBand
                    band={longtable.head}
                    editor={editor}
                    rootSource={tablePreamble}
                    kind="head"
                    columns={Math.max(1, rows[0]?.length ?? 1)}
                    alignments={columnAlignments}
                    number={tableNumber ?? null}
                  />
                  <LatexLongTableBand
                    band={longtable.foot}
                    editor={editor}
                    rootSource={tablePreamble}
                    kind="foot"
                    columns={Math.max(1, rows[0]?.length ?? 1)}
                    alignments={columnAlignments}
                    number={tableNumber ?? null}
                  />
                </tbody>
              ) : null}
              <tbody>
                {keyedRows.map(({ index: rowIndex, key, value: row }) => (
                  <Fragment key={key}>
                    {longtable && pageBreaks.some((part) => part.row === rowIndex) ? (
                      <>
                        <LatexLongTableBand
                          repeat
                          editor={editor}
                          rootSource={tablePreamble}
                          left={pageLeft.get(rowIndex - 1) ?? 0}
                          band={longtable.foot}
                          kind="foot"
                          columns={Math.max(1, rows[0]?.length ?? 1)}
                          alignments={columnAlignments}
                          number={tableNumber ?? null}
                        />
                        <tr
                          className="scient-latex-table-page-gap"
                          data-paged-repeat="true"
                          aria-hidden="true"
                        >
                          <td colSpan={Math.max(1, rows[0]?.length ?? 1)}>
                            <div
                              style={{
                                height: pageBreaks.find((part) => part.row === rowIndex)!.height,
                              }}
                            />
                          </td>
                        </tr>
                        <LatexLongTableBand
                          repeat
                          editor={editor}
                          rootSource={tablePreamble}
                          left={pageLeft.get(rowIndex) ?? 0}
                          band={longtable.head}
                          kind="head"
                          columns={Math.max(1, rows[0]?.length ?? 1)}
                          alignments={columnAlignments}
                          number={tableNumber ?? null}
                        />
                      </>
                    ) : null}
                    <tr
                      key="row"
                      data-latex-table-row={rowIndex}
                      style={
                        longtable
                          ? { position: "relative", left: pageLeft.get(rowIndex) ?? 0 }
                          : undefined
                      }
                    >
                      {(tableEditable
                        ? row.map((cell, index) => ({
                            index,
                            key: columnIds[index] ?? `table-column-${index}`,
                            value: cell,
                          }))
                        : withStableKeys(row, String)
                      ).map(({ index: cellIndex, key: cellKey, value: cell }) => {
                        const layout = tableLayout[rowIndex]?.[cellIndex];
                        if (layout && (layout.row !== rowIndex || layout.column !== cellIndex))
                          return null;
                        const format = tableFormatting[rowIndex]?.[cellIndex];
                        const columnKind = tableColumnKinds[cellIndex] ?? "natural";
                        const topRule = latexTableRulePresentation(
                          layout?.topRule,
                          layout?.topWidth,
                        );
                        const bottomRule = latexTableRulePresentation(
                          layout?.bottomRule,
                          layout?.bottomWidth,
                        );
                        const justified =
                          !node.attrs.tableCanonical &&
                          (layout
                            ? layout.justified
                            : tablePresentation.columnJustified[cellIndex]);
                        const cellStyle: CSSProperties & {
                          "--scient-latex-table-cell-background"?: string;
                        } = {
                          fontWeight: format?.bold ? 700 : 400,
                          fontStyle: !tableEditable && format?.italic ? "italic" : "normal",
                          fontFamily:
                            !tableEditable && format?.monospace
                              ? '"KaTeX_Typewriter", var(--font-mono)'
                              : undefined,
                          fontVariantCaps:
                            !tableEditable && format?.smallCaps ? "small-caps" : undefined,
                          textDecoration:
                            !tableEditable && format?.underline ? "underline" : undefined,
                          ...(layout
                            ? {
                                borderTop: layout.top
                                  ? `${topRule.width} solid ${layout.topColor ?? "currentColor"}`
                                  : "0",
                                borderBottom: layout.bottom
                                  ? `${bottomRule.width} solid ${layout.bottomColor ?? "currentColor"}`
                                  : "0",
                                borderInlineStart: layout.left
                                  ? `0.5px solid ${layout.ruleColor ?? "currentColor"}`
                                  : "0",
                                borderInlineEnd: layout.right
                                  ? `0.5px solid ${layout.ruleColor ?? "currentColor"}`
                                  : "0",
                                verticalAlign: layout.rowSpan > 1 ? "middle" : "top",
                                paddingTop: layout.top ? (topRule.after ?? "0") : "0",
                                paddingBottom: layout.bottom ? (bottomRule.before ?? "0") : "0",
                                "--scient-latex-table-cell-background":
                                  layout.background ?? "transparent",
                              }
                            : {}),
                        };
                        const content = tableCellLocked(rowIndex, cellIndex) ? (
                          <LatexProsePreview
                            // A threeparttable note marker prints as a superscript label.
                            source={latexWithoutComments(cell).replace(
                              /\\tnote\s*\{([^{}]*)\}/gu,
                              "\\textsuperscript{$1}",
                            )}
                            editor={editor}
                            rootSource={tablePreamble}
                          />
                        ) : tableEditable ? (
                          <LatexInlineField
                            owner={editor}
                            extensions={inlineFieldExtensions}
                            source={cell}
                            label={gt`Table row ${{ row: rowIndex + 1 }} column ${{ column: cellIndex + 1 }}`}
                            cell={`${rowIndex}-${cellIndex}`}
                            width={
                              columnKind === "flexible"
                                ? "stretch"
                                : columnKind === "fixed"
                                  ? "fixed"
                                  : "content"
                            }
                            style={
                              !node.attrs.tableCanonical &&
                              tablePresentation.columnWidths[cellIndex] != null
                                ? {
                                    width: `${tablePresentation.columnWidths[cellIndex]! * CSS_PIXELS_PER_INCH}px`,
                                  }
                                : undefined
                            }
                            disabled={!editorEditable}
                            draftKey={fieldDraft(`cell:${key}:${cellKey}`)}
                            onFocus={() => setSelectedCell({ row: rowIndex, column: cellIndex })}
                            onChange={(value, edit, history) => {
                              return updateCell(rowIndex, cellIndex, value, edit, history);
                            }}
                            onTab={(direction) => {
                              const current = tableCells.findIndex(
                                (item) => item.row === rowIndex && item.column === cellIndex,
                              );
                              const next = tableCells[current + direction];
                              if (next) focusTableCell(next.row, next.column);
                              else if (direction > 0 && tableEditable) addTableRow(rows.length - 1);
                              else leaveObject(direction);
                            }}
                            onExit={leaveObject}
                          />
                        ) : (
                          cell
                        );
                        return node.attrs.hasHeader === true && rowIndex === 0 ? (
                          <th
                            data-paragraph-column={justified || undefined}
                            colSpan={layout?.colSpan}
                            rowSpan={layout?.rowSpan}
                            style={cellStyle}
                            data-cell-selection={
                              tableSelectionContains(
                                tableSelection.selection,
                                rowIndex,
                                cellIndex,
                              ) || undefined
                            }
                            onMouseDownCapture={focusCellWhitespace}
                            data-align={layout?.alignment ?? columnAlignments[cellIndex] ?? "left"}
                            data-selected={
                              controlsVisible &&
                              selectedCell.row === rowIndex &&
                              selectedCell.column === cellIndex
                                ? true
                                : undefined
                            }
                            key={cellKey}
                            scope="col"
                          >
                            {content}
                          </th>
                        ) : (
                          <td
                            data-paragraph-column={justified || undefined}
                            colSpan={layout?.colSpan}
                            rowSpan={layout?.rowSpan}
                            style={cellStyle}
                            data-cell-selection={
                              tableSelectionContains(
                                tableSelection.selection,
                                rowIndex,
                                cellIndex,
                              ) || undefined
                            }
                            onMouseDownCapture={focusCellWhitespace}
                            data-align={layout?.alignment ?? columnAlignments[cellIndex] ?? "left"}
                            data-selected={
                              controlsVisible &&
                              selectedCell.row === rowIndex &&
                              selectedCell.column === cellIndex
                                ? true
                                : undefined
                            }
                            key={cellKey}
                          >
                            {content}
                          </td>
                        );
                      })}
                    </tr>
                  </Fragment>
                ))}
                {longtable ? (
                  <LatexLongTableBand
                    left={pageLeft.get(rows.length - 1) ?? 0}
                    editor={editor}
                    rootSource={tablePreamble}
                    band={longtable.lastFoot}
                    kind="lastfoot"
                    columns={Math.max(1, rows[0]?.length ?? 1)}
                    alignments={columnAlignments}
                    number={tableNumber ?? null}
                  />
                ) : null}
              </tbody>
            </table>
          </div>
          {tablePresentation.notes.length ? (
            <div className="scient-latex-table-notes">
              {tablePresentation.notes.map((note, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- notes are read-only source order; equal text is not an identity.
                <p key={index}>
                  {note.label ? (
                    <sup>
                      <LatexProsePreview source={note.label} rootSource={tablePreamble} />
                    </sup>
                  ) : null}
                  <LatexProsePreview
                    source={note.text}
                    editor={editor}
                    rootSource={tablePreamble}
                  />
                </p>
              ))}
            </div>
          ) : null}
          {tablePresentation.captionAfter && tableCaption}
        </figure>
      )}
    </NodeViewWrapper>
  );
}

function stopMathControlEvent({ event }: { event: Event }): boolean {
  // A math-field is a custom element, so Tiptap's default INPUT/TEXTAREA check
  // misses it. Let it own symbol selection, clipboard and keyboard interaction.
  return event
    .composedPath()
    .some(
      (target) =>
        target instanceof Element &&
        (target.tagName === "MATH-FIELD" ||
          target.classList.contains("scient-latex-math-source-popover")),
    );
}

const LatexInlineMath = Node.create<MathReadingNodeOptions>({
  name: "latexInlineMath",
  group: "inline",
  inline: true,
  marks: "",
  atom: true,
  selectable: true,
  addOptions() {
    return { readingContext: null };
  },
  addAttributes() {
    return {
      tex: { default: "" },
      wrapper: { default: "paren" },
      locked: { default: null, rendered: false },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-latex-inline-math]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", { ...HTMLAttributes, "data-latex-inline-math": "" }];
  },
  addNodeView() {
    const interactive = ReactNodeViewRenderer(LatexMathView, { stopEvent: stopMathControlEvent });
    const context = this.options.readingContext;
    return context
      ? (props) =>
          mathReadingNodeView(props, interactive, context, (node) => String(node.attrs.tex ?? ""))
      : interactive;
  },
});

const LatexDisplayMath = Node.create<MathReadingNodeOptions>({
  name: "latexDisplayMath",
  group: "block",
  atom: true,
  selectable: true,
  addOptions() {
    return { readingContext: null };
  },
  addAttributes() {
    return {
      tex: { default: "" },
      environment: { default: null },
      wrapper: { default: "bracket" },
      sourceId: { default: null, rendered: false },
      numbering: { default: null, rendered: false },
      numberingSource: { default: null, rendered: false },
      lockedSource: { default: null, rendered: false },
      groupLabel: { default: null, rendered: false },
      locked: { default: null, rendered: false },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-latex-display-math]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", { ...HTMLAttributes, "data-latex-display-math": "" }];
  },
  addNodeView() {
    const interactive = ReactNodeViewRenderer(LatexMathView, { stopEvent: stopMathControlEvent });
    const context = this.options.readingContext;
    const reading: NodeViewRenderer = context
      ? (props) =>
          mathReadingNodeView(props, interactive, context, (node) =>
            mathFieldSource(
              String(node.attrs.tex ?? ""),
              node.attrs.environment ? String(node.attrs.environment) : null,
            ),
          )
      : interactive;
    return reading;
  },
});

const LatexInlineCommand = Node.create({
  name: "latexInlineCommand",
  group: "inline",
  inline: true,
  marks: "",
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      name: { default: "command" },
      argument: { default: "" },
      linkText: { default: null },
      raw: { default: "" },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-latex-command]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", { ...HTMLAttributes, "data-latex-command": "" }];
  },
  addNodeView() {
    return ReactNodeViewRenderer(
      (props: NodeViewProps) =>
        props.node.attrs.name === LATEX_BEAMER_ATOM ? (
          <LatexBeamerAtomView {...props} />
        ) : (
          <LatexInlineCommandView {...props} />
        ),
      {
        stopEvent: ({ event }) =>
          event.target instanceof Element &&
          Boolean(event.target.closest("input,textarea,.scient-latex-inline-field")),
      },
    );
  },
});

const LatexRawBlock = Node.create({
  name: "latexRawBlock",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      examAnswerSetting: { default: false, rendered: false },
      raw: { default: "" },
      label: { default: "Raw LaTeX" },
      reason: { default: msg("This block needs LaTeX source editing."), rendered: false },
      sourceId: { default: null, rendered: false },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-latex-raw]" }];
  },
  // The source is also the element's text, so a copy pastes it where HTML is preferred.
  renderHTML({ node, HTMLAttributes }) {
    return ["div", { ...HTMLAttributes, "data-latex-raw": "" }, ["pre", String(node.attrs.raw)]];
  },
  addNodeView() {
    return ReactNodeViewRenderer(LatexRawBlockView);
  },
});

const LatexRichPreview = Node.create<LatexVisualWorkspace>({
  name: "latexRichPreview",
  group: "block",
  atom: true,
  selectable: true,
  addOptions() {
    return {
      environmentId: null,
      cwd: null,
      relativePath: null,
      draftKey: null,
    };
  },
  addAttributes() {
    return {
      kind: { default: "description" },
      raw: { default: "" },
      items: { default: null },
      rows: { default: null },
      cellRanges: { default: null, rendered: false },
      sourceMeta: { default: null, rendered: false },
      itemIds: { default: null, rendered: false },
      rowIds: { default: null, rendered: false },
      columnIds: { default: null, rendered: false },
      columnAlignments: { default: null },
      tableStyle: { default: "plain" },
      tableKind: { default: "fixed" },
      hasHeader: { default: false },
      tableCanonical: { default: false, rendered: false },
      editable: { default: false, rendered: false },
      caption: { default: null },
      captionRemoved: { default: false, rendered: false },
      label: { default: null },
      environment: { default: null },
      title: { default: null },
      titleRemoved: { default: false, rendered: false },
      unnumbered: { default: false },
      widestLabel: { default: null },
      author: { default: null },
      date: { default: null },
      frontMatter: { default: null },
      pieces: { default: null },
      tocEntries: { default: null, rendered: false },
      descriptionStyle: { default: "standard" },
      descriptionLeftMargin: { default: null },
      body: { default: null },
      path: { default: null },
      figureWidth: { default: null },
      figureOptions: { default: null, rendered: false },
      figurePlacement: { default: null },
      figureAlignment: { default: null },
      figureCaptionPosition: { default: null },
      figureStarred: { default: false },
      sourceId: { default: null, rendered: false },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-latex-rich-preview]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const attributes = { ...HTMLAttributes, "data-latex-rich-preview": "" };
    // A small piece copies as its source, as a source box does, where HTML is preferred.
    return isLatexSmallPiece(node)
      ? ["div", attributes, ["pre", String(node.attrs.raw).trim()]]
      : ["div", attributes];
  },
  addNodeView() {
    const workspace = this.options;
    return ReactNodeViewRenderer(
      (props) => <LatexRichPreviewInWorkspace {...props} created={workspace} />,
      {
        // Typing in a field here (title, abstract, captions) belongs to that
        // field. Without this the document editor also takes the key and acts
        // on its own last selection: Backspace in the title could delete a
        // formula, join paragraphs, or remove the title block itself.
        stopEvent: ({ event }) =>
          event.target instanceof Element &&
          (Boolean(event.target.closest(".scient-latex-inline-field")) ||
            event.target.matches("input, textarea, select")),
        // Not trackNodeViewPosition: it re-renders every preview below an edit
        // on each keystroke. getPos stays current; numbering comes from selectors.
        update({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) {
          if (oldNode !== newNode || oldDecorations !== newDecorations) updateProps();
          return true;
        },
      },
    );
  },
});

function fieldSourceId(
  editor: Editor,
  node: ProseMirrorNode,
  position: number | undefined,
): string {
  const ancestors: string[] = [];
  // A node view can render once more after a paste has shortened the document.
  const doc = editor.state.doc;
  if (typeof position === "number" && position >= 0 && position <= doc.content.size) {
    const resolved = doc.resolve(position);
    for (let depth = 1; depth <= resolved.depth; depth++) {
      const parent = resolved.node(depth);
      if (parent.attrs.sourceId != null) ancestors.push(String(parent.attrs.sourceId));
    }
  }
  return [...ancestors, String(node.attrs.sourceId)].join(":");
}

function LatexScientificView(props: NodeViewProps) {
  const gt = useGT();
  const { node, editor, selected, getPos, updateAttributes, deleteNode } = props;
  const root = useRef<HTMLDivElement | null>(null);
  const inheritedLanguage = useContext(LatexLanguageContext);
  const languageLabels = latexLanguageLabels(inheritedLanguage);
  const figurePresentation = useLatexReferenceState(
    ["framedFigure", "contentFloat"].includes(String(node.attrs.layout?.kind)) ? editor : null,
    (current) => {
      const at = getPos();
      return typeof at === "number"
        ? latexEquationReferencesKey
            .getState(current.state)
            ?.[node.attrs.layout?.floatType === "table" ? "tables" : "figures"].get(at)
        : undefined;
    },
  );
  const documentEditing = useContext(LatexMathEditingContext);
  const editable = useEditorEditable(editor);
  const environment = String(node.attrs.environment);
  if (node.attrs.layout?.kind === "environment")
    return <LatexEnvironmentContainerView node={node} />;
  if (isLatexSlideLayout(node.attrs.layout?.kind)) return <LatexSlideView node={node} />;
  if (environment === "abstract")
    return (
      <NodeViewWrapper className="scient-latex-abstract-preview">
        <h2 contentEditable={false}>{languageLabels.abstract}</h2>
        <NodeViewContent className="scient-latex-abstract-body" aria-label={gt`Abstract`} />
      </NodeViewWrapper>
    );
  if (node.attrs.layout?.kind === "algorithm")
    return (
      <LatexAlgorithmView
        node={node}
        editor={editor}
        selected={selected}
        getPos={getPos}
        updateAttributes={updateAttributes}
        deleteNode={deleteNode}
        editable={editable}
        draftKey={
          documentEditing
            ? `${documentEditing.draftKey}:algorithm:${fieldSourceId(editor, node, getPos())}`
            : undefined
        }
      />
    );
  if (node.attrs.layout?.kind === "colorBox")
    return (
      <LatexColorBoxView
        node={node}
        editor={editor}
        selected={selected}
        getPos={getPos}
        updateAttributes={updateAttributes}
        editable={editable}
        draftKey={
          documentEditing
            ? `${documentEditing.draftKey}:box:${fieldSourceId(editor, node, getPos())}`
            : undefined
        }
      />
    );
  if (node.attrs.layout?.kind === "boxRegion")
    return (
      <NodeViewWrapper
        className="scient-latex-box-region"
        data-lower={environment === "tcblower" || undefined}
        style={{ background: latexColorCss(node.attrs.layout.background) ?? undefined }}
      >
        <NodeViewContent
          aria-label={environment === "tcblower" ? gt`Lower box content` : gt`Upper box content`}
        />
      </NodeViewWrapper>
    );
  if (node.attrs.layout?.kind === "basicBox") {
    const layout = node.attrs.layout;
    return (
      <NodeViewWrapper
        className="scient-latex-basic-box"
        style={
          {
            background: layout.background
              ? (latexColorCss(layout.background) ?? undefined)
              : undefined,
            borderColor: latexColorCss(layout.color) ?? undefined,
            borderWidth: layout.borderWidth,
            padding: layout.padding,
            width: layout.width ?? "fit-content",
            textAlign: layout.alignment,
            "--scient-latex-par-gap": layout.parGap,
            "--scient-latex-table-before": layout.tableBefore,
            "--scient-latex-table-after": layout.tableAfter,
            "--scient-latex-text-align": layout.alignment,
          } as CSSProperties
        }
      >
        <NodeViewContent aria-label={gt`Framed text`} />
      </NodeViewWrapper>
    );
  }
  if (node.attrs.layout?.kind === "direction") {
    const language = String(node.attrs.layout.language ?? "");
    return (
      <NodeViewWrapper
        className="scient-latex-direction-block"
        dir={node.attrs.layout.direction}
        lang={language === "hebrew" ? "he" : language === "english" ? "en" : undefined}
        style={
          {
            "--scient-latex-text-direction": node.attrs.layout.direction,
            "--scient-latex-math-text-font":
              language === "hebrew"
                ? "var(--scient-latex-hebrew-font)"
                : language === "english"
                  ? "var(--scient-latex-english-font)"
                  : undefined,
            ...(node.attrs.layout.paragraphDirection === "inherit"
              ? {}
              : { "--scient-latex-paragraph-direction": node.attrs.layout.direction }),
          } as CSSProperties
        }
      >
        <LatexLanguageContext value={language || inheritedLanguage}>
          <NodeViewContent
            className="scient-latex-direction-body"
            aria-label={language ? `${language} text` : `${node.attrs.layout.direction} text`}
          />
        </LatexLanguageContext>
      </NodeViewWrapper>
    );
  }
  if (
    [
      "landscape",
      "titlepage",
      "contentGroup",
      "fullWidthTitle",
      "macroHeading",
      "sourceColumns",
      "contentFloat",
    ].includes(String(node.attrs.layout?.kind))
  ) {
    const layout = node.attrs.layout;
    const style = {
      fontWeight: layout.weight,
      fontStyle: layout.fontStyle,
      color: layout.color ? latexColorCss(layout.color) : undefined,
      fontSize: layout.points
        ? `${(resolvedLatexFontSize(layout.points, documentEditing?.setupSource() ?? "") * CSS_PIXELS_PER_INCH) / TEX_POINTS_PER_INCH}px`
        : layout.size
          ? `var(--scient-latex-size-${layout.size})`
          : undefined,
      lineHeight:
        layout.points &&
        String(node.attrs.raw).trimStart().startsWith("{") &&
        !/\\par\b/u.test(String(node.attrs.raw))
          ? 1
          : (layout.leading ??
            (layout.size ? `var(--scient-latex-baseline-${layout.size})` : undefined)),
      width: layout.width,
      textAlign: layout.alignment,
      marginBlockStart: layout.before,
      marginBlockEnd: layout.after,
      "--scient-latex-text-align": layout.alignment,
      "--scient-latex-columns": layout.columns,
      "--scient-latex-heading-rule-color": layout.ruleColor
        ? latexColorCss(layout.ruleColor)
        : undefined,
      "--scient-latex-heading-rule-height": layout.ruleHeight,
    } as CSSProperties;
    const float = layout.kind === "contentFloat";
    const table = layout.floatType === "table";
    const presentation = figurePresentation;
    return (
      <NodeViewWrapper
        className={`scient-latex-content-layout ${float ? "scient-latex-rich-preview" : ""}`}
        data-layout={layout.kind}
        data-rule={layout.rule || undefined}
        data-centered={layout.centered || undefined}
        style={style}
      >
        {float && layout.captioned && (
          <figcaption className="scient-latex-figure-numbered-caption" contentEditable={false}>
            <span>
              {table ? languageLabels.table : languageLabels.figure}
              {presentation?.number ? ` ${presentation.number}` : ""}:{" "}
            </span>
            <LatexTextField
              aria-label={table ? gt`Table caption` : gt`Figure caption`}
              prose
              disabled={!editable}
              rows={1}
              value={String(node.attrs.caption ?? "")}
              onValueChange={(caption) => updateAttributes({ caption })}
            />
          </figcaption>
        )}
        <NodeViewContent
          className="scient-latex-content-layout-body"
          aria-label={
            float
              ? gt`Float content`
              : layout.kind === "macroHeading"
                ? gt`Custom heading`
                : gt`Formatted content`
          }
        />
      </NodeViewWrapper>
    );
  }
  if (node.attrs.layout?.kind === "alignment")
    return (
      <NodeViewWrapper
        className="scient-latex-alignment-block"
        data-alignment={node.attrs.layout.alignment}
        style={
          {
            textAlign: node.attrs.layout.alignment,
            "--scient-latex-text-align": node.attrs.layout.alignment,
          } as CSSProperties
        }
      >
        <NodeViewContent aria-label={gt`Aligned content`} />
      </NodeViewWrapper>
    );
  if (node.attrs.layout?.kind === "framedFigure")
    return (
      <NodeViewWrapper
        className="scient-latex-rich-preview scient-latex-figure-preview scient-latex-figure-layout scient-latex-framed-figure"
        ref={root}
      >
        <figure>
          <NodeViewContent aria-label={gt`Figure content`} />
          {node.attrs.layout.captioned && (
            <figcaption className="scient-latex-figure-numbered-caption" contentEditable={false}>
              {figurePresentation?.number && (
                <span>
                  {languageLabels.figure} {figurePresentation.number}:{" "}
                </span>
              )}
              <LatexTextField
                aria-label={gt`Figure caption`}
                prose
                disabled={!editable}
                rows={1}
                value={String(node.attrs.caption ?? "")}
                onValueChange={(caption) => updateAttributes({ caption })}
              />
            </figcaption>
          )}
        </figure>
        {node.attrs.layout.captioned && (
          <LatexObjectToolbar
            editor={editor}
            root={root}
            selected={selected}
            label={gt`Figure tools`}
            name={gt({ context: "LaTeX object" })`Figure`}
            position={gt({ context: "LaTeX object" })`Figure`}
            inline
          >
            <button
              type="button"
              className={dockButtonClass()}
              disabled={!editable}
              onClick={() =>
                moveFocus(() =>
                  root.current?.querySelector<HTMLTextAreaElement>(
                    `[aria-label=${JSON.stringify(gt`Figure caption`)}]`,
                  ),
                )
              }
            >
              <T>Caption</T>
            </button>
            {node.attrs.label && (
              <LatexFooterLabel
                label={gt`Figure reference label`}
                value={node.attrs.label}
                disabled={!editable}
                onCommit={(label) => updateAttributes({ label })}
              />
            )}
          </LatexObjectToolbar>
        )}
      </NodeViewWrapper>
    );
  if (node.attrs.layout) {
    const layout = node.attrs.layout as {
      kind: string;
      columns?: number;
      width?: string;
      alignment?: string;
      height?: string;
      innerAlignment?: string;
    };
    return (
      <NodeViewWrapper
        className="scient-latex-page-layout"
        ref={root}
        data-layout={layout.kind}
        data-alignment={layout.alignment}
        data-inner-alignment={layout.innerAlignment}
        style={
          {
            "--scient-latex-columns": layout.columns ?? 1,
            "--scient-latex-panel-height": layout.height,
          } as CSSProperties
        }
      >
        <NodeViewContent
          className="scient-latex-page-layout-body"
          aria-label={
            layout.kind === "columns"
              ? gt`Column text`
              : layout.kind === "row"
                ? gt`Minipage row`
                : gt`Minipage text`
          }
        />
        <LatexObjectToolbar
          editor={editor}
          root={root}
          selected={selected}
          position={
            layout.kind === "columns"
              ? gt({ context: "LaTeX object" })`Columns`
              : gt({ context: "LaTeX object" })`Panel`
          }
          name={
            layout.kind === "columns"
              ? gt({ context: "LaTeX object" })`Columns`
              : gt({ context: "LaTeX object" })`Panel`
          }
          label={layout.kind === "columns" ? gt`Columns tools` : gt`Panel tools`}
          inline
        >
          <LatexLayoutControls node={node} editor={editor} getPos={getPos} />
        </LatexObjectToolbar>
      </NodeViewWrapper>
    );
  }
  return <LatexScientificStatementView {...props} />;
}

function LatexScientificStatementView({
  node,
  editor,
  selected,
  getPos,
  updateAttributes,
  statementRoot,
  statementHeading,
  updatePresentation,
}: NodeViewProps &
  Partial<
    Pick<ScientificStatementViewProps, "statementRoot" | "statementHeading" | "updatePresentation">
  >) {
  const gt = useGT();
  const root = useRef<HTMLDivElement | null>(statementRoot ?? null);
  const [titleEditing, setTitleEditing] = useState(false);
  const documentEditing = useContext(LatexMathEditingContext);
  const editable = useEditorEditable(editor);
  const environment = String(node.attrs.environment);
  const presentation = useLatexReferenceState(editor, (current) => {
    const position = getPos();
    const references = current && latexEquationReferencesKey.getState(current.state);
    return {
      statement:
        typeof position === "number" ? (references?.statements?.get(position) ?? null) : null,
      environments: references?.environments ?? [],
    };
  });
  const statement = presentation?.statement;
  const quoted = statement?.kind === "quote";
  const displayTitle = statement?.title ?? environment[0]!.toUpperCase() + environment.slice(1);
  // A label's id is its offset in the statement, which edits elsewhere do not
  // move; the view does not render again for them.
  const referenceLabels = statementReferenceLabels(node).map(({ offset, argument }) => ({
    id: String(offset),
    argument,
  }));
  const title = String(node.attrs.title ?? "");
  const enterStatementBody = () => {
    const position = getPos();
    if (typeof position === "number") enterLatexObjectBody(editor.view, position);
  };
  const titleField = (
    <LatexStatementTitle
      editor={editor}
      value={title}
      source={node.attrs.titleSource ?? escapeText(title)}
      editing={titleEditing}
      editable={editable}
      draftKey={
        documentEditing
          ? `${documentEditing.draftKey}:scientific:${fieldSourceId(editor, node, getPos())}:title`
          : undefined
      }
      onEditing={setTitleEditing}
      onChange={(title) =>
        updateAttributes({ title, titleSource: null, titleRemoved: title === "" })
      }
      onExit={enterStatementBody}
    />
  );
  const setLabel = (id: string, value: string) => {
    if (!editable || editor.isDestroyed) return;
    const position = getPos();
    if (typeof position !== "number") return;
    const current = editor.state.doc.nodeAt(position);
    if (current?.type.name !== "latexScientific") return;
    const tr = editor.state.tr;
    const shown = referenceLabels.find((label) => label.id === id);
    const live = statementReferenceLabels(current).find((label) => String(label.offset) === id);
    if (shown) {
      // The field edits the label it showed, found in the live statement.
      if (live?.argument !== shown.argument) return;
      const at = position + 1 + live.offset;
      const labelNode = editor.state.doc.nodeAt(at);
      if (labelNode?.type.name !== "latexInlineCommand" || labelNode.attrs.name !== "label") return;
      if (!value) tr.delete(at, at + labelNode.nodeSize);
      else
        tr.setNodeMarkup(at, undefined, {
          ...labelNode.attrs,
          argument: value,
          raw: `\\label{${value}}`,
        });
    } else if (value && id === "new") {
      const labelNode = editor.schema.nodes.latexInlineCommand!.create({
        name: "label",
        argument: value,
        raw: `\\label{${value}}`,
      });
      if (current.firstChild?.type.name === "paragraph") tr.insert(position + 2, labelNode);
      else tr.insert(position + 1, editor.schema.nodes.paragraph!.create(null, labelNode));
    } else return;
    editor.view.dispatch(tr);
  };
  const enterBody = (event: MouseEvent<HTMLElement>) => {
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    const position = getPos();
    if (typeof position === "number") enterLatexObjectBody(editor.view, position);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs presentation data attributes onto the node view DOM wrapper
  useLayoutEffect(() => {
    if (!updatePresentation) return;
    const attributes = {
      "data-environment": environment,
      "data-theorem-style": statement?.style,
      "data-quote-wrapper": quoted || undefined,
      "data-bold-prefix": statement?.boldPrefix || undefined,
      "data-proof": statement?.proof || undefined,
      "data-proof-end": statement?.proofEnd ? "square" : undefined,
      "data-run-in": node.firstChild?.type.name === "paragraph" || undefined,
    };
    updatePresentation(attributes, Boolean(!quoted || displayTitle));
  }, [updatePresentation, environment, statement, quoted, displayTitle, node]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for clicks on the statement heading DOM node to enter the object body
  useEffect(() => {
    if (!statementHeading) return;
    const enter = (event: globalThis.MouseEvent) => {
      if (!event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const position = getPos();
        if (typeof position === "number") enterLatexObjectBody(editor.view, position);
      }
    };
    statementHeading.addEventListener("click", enter);
    return () => statementHeading.removeEventListener("click", enter);
  }, [statementHeading, editor, getPos]);
  const heading = (
    <span>
      {statement?.proof && (title || titleEditing) ? titleField : displayTitle}
      {statement?.number ? " " + statement.number : ""}
      {!statement?.proof && (title || titleEditing) && (
        <span className="scient-latex-scientific-note">
          {" ("}
          {titleField}
          {")"}
        </span>
      )}
      {quoted ? "" : "."}
    </span>
  );
  const toolbar = !quoted ? (
    <LatexStatementToolbar
      editor={editor}
      root={root}
      selected={selected}
      editable={editable}
      environment={environment}
      proof={statement?.proof === true}
      hasTitle={Boolean(title)}
      labels={(referenceLabels.length ? referenceLabels : [{ id: "new", argument: "" }]).map(
        ({ id, argument }) => ({
          id,
          value: argument,
          draftKey: documentEditing
            ? `${documentEditing.draftKey}:scientific:${fieldSourceId(editor, node, getPos())}:label:${id}`
            : undefined,
        }),
      )}
      onType={(environment) => updateAttributes({ environment })}
      onTitle={() => {
        const field = () =>
          root.current?.querySelector<HTMLTextAreaElement>(
            ".scient-latex-statement-title textarea",
          );
        if (openFieldNow(() => setTitleEditing(true), field, { preventScroll: true }))
          field()?.setSelectionRange(0, 0);
      }}
      onLabel={setLabel}
    />
  ) : (
    referenceLabels.length > 0 && (
      <LatexObjectToolbar
        editor={editor}
        root={root}
        selected={selected}
        name={displayTitle}
        label={gt`${{ displayTitle }} tools`}
        position={displayTitle}
        inline
      >
        {referenceLabels.map((label) => (
          <LatexFooterLabel
            key={label.id}
            label={gt`Statement reference label`}
            value={label.argument}
            disabled={!editable}
            onCommit={(value) => setLabel(label.id, value)}
          />
        ))}
      </LatexObjectToolbar>
    )
  );
  if (statementRoot && statementHeading)
    return (
      <>
        {createPortal(heading, statementHeading)}
        {toolbar}
      </>
    );
  return (
    <NodeViewWrapper
      ref={root}
      className="scient-latex-scientific-structure"
      data-environment={environment}
      data-theorem-style={statement?.style}
      data-quote-wrapper={quoted || undefined}
      data-bold-prefix={statement?.boldPrefix || undefined}
      data-proof={statement?.proof || undefined}
      data-proof-end={statement?.proofEnd ? "square" : undefined}
      data-run-in={node.firstChild?.type.name === "paragraph" || undefined}
    >
      {(!quoted || displayTitle) && (
        <div
          className="scient-latex-scientific-heading"
          contentEditable={false}
          onClick={enterBody}
        >
          {heading}
        </div>
      )}
      <NodeViewContent
        className="scient-latex-scientific-body"
        aria-label={gt`Scientific statement body`}
      />
      {toolbar}
    </NodeViewWrapper>
  );
}

const LatexScientific = Node.create({
  name: "latexScientific",
  group: "block",
  content: "block+",
  defining: true,
  isolating: true,
  addAttributes() {
    return {
      environment: { default: "theorem" },
      title: { default: "" },
      titleSource: { default: null, rendered: false },
      caption: { default: null, rendered: false },
      label: { default: null, rendered: false },
      titleRemoved: { default: false, rendered: false },
      raw: { default: "", rendered: false },
      sourceId: { default: null, rendered: false },
      layout: { default: null, rendered: false },
      layoutGap: { default: null, rendered: false },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-latex-scientific]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", { ...HTMLAttributes, "data-latex-scientific": "" }, 0];
  },
  addNodeView() {
    const fallback: NodeViewRenderer = (props) =>
      ReactNodeViewRenderer(LatexScientificView, {
        update({ oldNode, newNode, updateProps }) {
          // ProseMirror owns these bodies. React owns only their wrapper and
          // attributes, so editing a child need not refresh the enclosing portal.
          const wrapperOnly =
            oldNode.attrs.environment === "abstract" ||
            [
              "direction",
              "environment",
              "basicBox",
              "boxRegion",
              "minipage",
              "sourceColumns",
              "contentGroup",
              "fullWidthTitle",
              "macroHeading",
            ].includes(String(oldNode.attrs.layout?.kind)) ||
            isLatexSlideLayout(oldNode.attrs.layout?.kind);
          // Their views read no decorations; each transaction brings a new array.
          if (!wrapperOnly || oldNode.attrs !== newNode.attrs) updateProps();
          return true;
        },
        stopEvent: ({ event }) =>
          event.target instanceof Element &&
          Boolean(event.target.closest("input,textarea,select,.scient-latex-inline-field")),
        attrs: ({ node }) => {
          const layout = node.attrs.layout;
          return {
            "data-latex-page-layout": layout?.kind ?? "",
            "data-alignment": layout?.alignment ?? "",
            style: [
              layout?.kind === "minipage"
                ? `width: ${layout.width}; min-width: 0; flex-shrink: 0; margin-inline-start: ${node.attrs.layoutGap ?? "0px"};`
                : "",
              layout?.kind === "slideColumn" && layout.width ? `flex: 0 1 ${layout.width}` : "",
            ]
              .filter(Boolean)
              .join(";"),
          };
        },
      })(props);
    return scientificStatementNodeView(LatexScientificStatementView, fallback);
  },
});

/** One row of the Formatting card; `mathFormat` is set for the styles that also act inside math. */
interface LatexFormatAction {
  readonly id: string;
  readonly mathFormat?: "bold" | "italic" | "monospace";
  readonly label: string;
  readonly icon: ReactNode;
  readonly action: () => boolean;
  readonly active: boolean;
  readonly preserveIconWeight: boolean;
  readonly disabled: boolean;
}

/**
 * The top-level heading, quote or list of `types` the selection lifts, and its selected children
 * (a caret in a list lifts the whole list). Null when the selection is not in one such block, or
 * is in a nested one.
 */
function latexUnwrapSelection(state: EditorState, types: readonly string[]) {
  const { selection, doc } = state;
  const { $from, $to } = selection;
  const index = $from.index(0);
  const block = doc.maybeChild(index);
  const last = selection instanceof NodeSelection ? index : $to.index(0);
  if (!block || !types.includes(block.type.name) || last !== index) return null;
  for (const $position of [$from, $to])
    for (let depth = 2; depth <= $position.depth; depth++)
      if (types.includes($position.node(depth).type.name)) return null;
  const list = block.type.name === "bulletList" || block.type.name === "orderedList";
  const children =
    $from.depth >= 2 && $to.depth >= 2 && !(list && selection.empty)
      ? { first: $from.index(1), last: $to.index(1) + 1 }
      : undefined;
  return { index, children };
}

type LatexProseMark =
  | "bold"
  | "italic"
  | "code"
  | "latexUline"
  | "latexStrike"
  | "latexSubscript"
  | "latexSuperscript"
  | "latexSmallCaps";

/** `focusEditor` false leaves focus where it is, so the Formatting menu stays open. */
function toggleLatexProseMark(
  editor: Editor | null,
  mark: LatexProseMark,
  focusEditor = true,
): boolean {
  if (!editor) return false;
  const start = () => (focusEditor ? editor.chain().focus() : editor.chain());
  // An existing `\underline` counts as underlined: the command removes it rather than adding `\uline`.
  if (mark === "latexUline" && editor.isActive("underline"))
    return start().unsetMark("underline").unsetMark("latexUline").run();
  let chain = start();
  for (const conflict of latexConflictingTextMarks(mark)) chain = chain.unsetMark(conflict);
  return chain.toggleMark(mark).run();
}

/** Writing commands that toggle one prose mark (bold, italic and code also act inside math). */
const LATEX_PROSE_MARK_COMMANDS: Readonly<Record<string, LatexProseMark | undefined>> = {
  "latex.underline": "latexUline",
  "latex.strike": "latexStrike",
  "latex.subscript": "latexSubscript",
  "latex.superscript": "latexSuperscript",
  "latex.smallCaps": "latexSmallCaps",
};

/** Character styles Clear formatting removes; direction and language marks stay. */
const LATEX_CLEARED_MARKS = [
  "bold",
  "italic",
  "code",
  "underline",
  "latexFontSize",
  "latexFontFamily",
  "latexColor",
  "latexBackground",
  ...LATEX_CANVAS_TEXT_MARKS.map(({ name }) => name),
];

function clearLatexProseFormatting(editor: Editor | null, focusEditor = true): boolean {
  if (!editor) return false;
  let chain = focusEditor ? editor.chain().focus() : editor.chain();
  for (const mark of LATEX_CLEARED_MARKS) chain = chain.unsetMark(mark);
  return chain.run();
}

const LatexTextMarks = LATEX_CANVAS_TEXT_MARKS.map(({ name, style }) =>
  Mark.create({
    name,
    parseHTML() {
      return [{ tag: `span[data-latex-text-style="${style}"]` }];
    },
    renderHTML() {
      return ["span", { "data-latex-text-style": style }, 0];
    },
  }),
).concat(
  LATEX_DIRECTION_MARKS.map(({ name, direction, language }) =>
    Mark.create({
      name,
      group: "latexTextDirection",
      excludes: "latexTextDirection",
      inclusive: false,
      parseHTML() {
        return [{ tag: `span[data-latex-direction-mark="${name}"]` }];
      },
      renderHTML() {
        return [
          "span",
          {
            "data-latex-direction-mark": name,
            dir: direction,
            ...(language ? { lang: language === "hebrew" ? "he" : "en" } : {}),
          },
          0,
        ];
      },
    }),
  ),
);

/** A numeric size (`\fontsize{12}{14.4}\selectfont`): size and baseline in TeX points. */
const LatexFontSize = Mark.create({
  name: "latexFontSize",
  addAttributes() {
    return { points: { default: 10 }, leading: { default: 12 } };
  },
  parseHTML() {
    return [{ tag: "span[data-latex-font-size]" }];
  },
  renderHTML({ mark }) {
    const pixels = (points: unknown) =>
      `${(Number(points) * CSS_PIXELS_PER_INCH) / TEX_POINTS_PER_INCH}px`;
    return [
      "span",
      {
        "data-latex-font-size": String(mark.attrs.points),
        style: `font-size:${pixels(mark.attrs.points)};line-height:${pixels(mark.attrs.leading)}`,
      },
      0,
    ];
  },
});

/** A named font from the catalogue; `engine` is the form it is written in (see latexTextFormatting). */
const LatexFontFamily = Mark.create({
  name: "latexFontFamily",
  addAttributes() {
    return { family: { default: "" }, engine: { default: "pdftex" } };
  },
  parseHTML() {
    return [{ tag: "span[data-latex-font-family]" }];
  },
  renderHTML({ mark }) {
    const font = catalogueFont(String(mark.attrs.family));
    return [
      "span",
      {
        "data-latex-font-family": String(mark.attrs.family),
        ...(font ? { style: `font-family:${font.css}` } : {}),
      },
      0,
    ];
  },
});

const LatexColor = Mark.create({
  name: "latexColor",
  priority: 1100,
  inclusive: false,
  excludes: "",
  addAttributes() {
    return {
      command: { default: "textcolor" },
      color: { default: "black" },
      background: { default: "" },
      // Parts a wrapper from an equal one right before it; see `latexInlineWrapper`.
      run: { default: null, rendered: false },
    };
  },
  // A box is the background mark's: read as this one, text typed in it through the page loses it.
  parseHTML() {
    return [{ tag: 'span[data-latex-color]:not([data-latex-color$="box"])' }];
  },
  renderHTML({ mark }) {
    const command = String(mark.attrs.command);
    const foreground = command === "textcolor" ? latexColorCss(mark.attrs.color) : null;
    const background =
      command === "colorbox"
        ? latexColorCss(mark.attrs.color)
        : command === "fcolorbox"
          ? latexColorCss(mark.attrs.background)
          : null;
    const frame =
      command === "fcolorbox" || command === "fbox" ? latexColorCss(mark.attrs.color) : null;
    return [
      "span",
      {
        ...mark.attrs,
        "data-latex-color": command,
        style: [
          foreground && `color:${foreground}`,
          background && `background:${background};padding:3pt;white-space:nowrap`,
          frame && `border:0.4pt solid ${frame};padding:3pt;white-space:nowrap`,
        ]
          .filter(Boolean)
          .join(";"),
      },
      0,
    ];
  },
});

/**
 * Typing over text wholly inside a colour or overlay wrapper keeps it inside: the wrappers do not
 * extend to typing at their end, so the replacement of their last letter would fall out.
 */
const LatexWrapperTyping = Extension.create({
  name: "latexWrapperTyping",
  priority: 1001,
  addProseMirrorPlugins: () => [latexWrapperTypingPlugin()],
});

// TeX's typewriter family can contain bold, accents and other text styling.
const LatexMonospace = Code.extend({ excludes: "" });

const inlineFieldExtensions = [
  ...LatexTextMarks,
  LatexFontSize,
  LatexFontFamily,
  LatexColor,
  LatexColor.extend({
    name: "latexBackground",
    parseHTML() {
      return [
        {
          tag: 'span[data-latex-color="colorbox"],span[data-latex-color="fcolorbox"],span[data-latex-color="fbox"]',
        },
      ];
    },
  }),
  LatexMonospace,
  LatexInlineMath,
  LatexInlineCommand,
  LatexBeamerMark,
  LatexWrapperTyping,
];

const baseExtensions = [
  Extension.create({
    name: "latexDocumentObjectSelection",
    addProseMirrorPlugins() {
      return [latexDocumentObjectSelection()];
    },
  }),
  LatexWritingKeys,
  LatexSourcePieceKeys,
  StarterKit.configure({
    heading: { levels: [1, 2, 3, 4, 5, 6] },
    codeBlock: false,
    horizontalRule: false,
    link: false,
    strike: false,
    code: false,
    trailingNode: false,
    blockquote: false,
  }),
  // Tiptap lifts a quote's later paragraph out on Backspace; ProseMirror's join puts back the
  // paragraph Enter split off, as in the Markdown editor.
  Blockquote.extend({
    addKeyboardShortcuts() {
      return { "Mod-Shift-b": () => this.editor.commands.toggleBlockquote() };
    },
  }),
  ...LatexTextMarks,
  LatexFontSize,
  LatexFontFamily,
  LatexColor,
  LatexColor.extend({
    name: "latexBackground",
    parseHTML() {
      return [
        {
          tag: 'span[data-latex-color="colorbox"],span[data-latex-color="fcolorbox"],span[data-latex-color="fbox"]',
        },
      ];
    },
  }),
  LatexAlgorithmLine,
  LatexAlgorithmComment,
  LatexMonospace,
  LatexSourceAttributes,
  LatexPendingMarks,
  LatexInlineMath,
  LatexDisplayMath,
  LatexInlineCommand,
  LatexBeamerMark,
  LatexWrapperTyping,
  LatexExamItemEnter,
  LatexEnterSpaces,
  LatexSlideCaret,
  LatexRawBlock,
  LatexScientific,
];

/** The same types, sizes and text at the same positions, compared in one walk. */
function sameTextShape(before: ProseMirrorNode, next: ProseMirrorNode): boolean {
  if (
    before.type !== next.type ||
    before.nodeSize !== next.nodeSize ||
    before.text !== next.text ||
    before.childCount !== next.childCount
  )
    return false;
  for (let index = 0; index < next.childCount; index++)
    if (!sameTextShape(before.child(index), next.child(index))) return false;
  return true;
}

/** Visits each node of `next` with its counterpart in a same-shaped `before`. */
function pairedDescendants(
  before: ProseMirrorNode,
  next: ProseMirrorNode,
  visit: (before: ProseMirrorNode, node: ProseMirrorNode, position: number) => void,
  offset = 0,
) {
  next.forEach((node, childOffset, index) => {
    const counterpart = before.child(index);
    visit(counterpart, node, offset + childOffset);
    if (!node.isLeaf) pairedDescendants(counterpart, node, visit, offset + childOffset + 1);
  });
}

/** Reparsed attributes are new objects; only a changed value is an update. */
function sameAttribute(before: unknown, after: unknown): boolean {
  if (before === after) return true;
  if (typeof before !== "object" || typeof after !== "object" || !before || !after) return false;
  return JSON.stringify(before) === JSON.stringify(after);
}

function latexProjectionTransaction(
  state: EditorState,
  next: LatexVisualDocument,
  acceptedRepair = false,
) {
  const document = state.schema.nodeFromJSON(next.content);
  if (acceptedRepair && sameTextShape(state.doc, document)) {
    const transaction = state.tr;
    // Replacing a list merely to refresh its source ranges deletes the
    // positions used by history's structural steps and selection bookmarks.
    // Attribute and mark steps have empty maps: native inverse annotations
    // stay paired with the original PM event, and every caret stays put.
    pairedDescendants(state.doc, document, (before, node, position) => {
      if (!node.isText) {
        for (const [attribute, value] of Object.entries(node.attrs))
          if (!sameAttribute(before.attrs[attribute], value))
            transaction.setNodeAttribute(position, attribute, value);
      }
      for (const mark of before.marks) {
        if (mark.isInSet(node.marks)) continue;
        if (node.isText) transaction.removeMark(position, position + node.nodeSize, mark);
        else transaction.removeNodeMark(position, mark);
      }
      for (const mark of node.marks) {
        if (mark.isInSet(before.marks)) continue;
        if (node.isText) transaction.addMark(position, position + node.nodeSize, mark);
        else transaction.addNodeMark(position, mark);
      }
    });
    if (!transaction.docChanged) return null;
    return transaction
      .setMeta("preventUpdate", true)
      .setMeta("addToHistory", false)
      .setMeta(LATEX_PROJECTION_METADATA_REPAIR, true);
  }
  const from = state.doc.content.findDiffStart(document.content);
  if (from === null) return null;
  const difference = state.doc.content.findDiffEnd(document.content)!;
  const overlap = from - Math.min(difference.a, difference.b);
  const oldEnd = difference.a + Math.max(0, overlap);
  const newEnd = difference.b + Math.max(0, overlap);
  const transaction = state.tr
    .replace(from, oldEnd, document.slice(from, newEnd))
    .setMeta("preventUpdate", true)
    .setMeta("addToHistory", false);
  const selection = latexProjectionSelection(
    state.doc,
    transaction.doc,
    state.selection,
    latexShownBlocks(next.content, state.doc),
  );
  return transaction
    .setSelection(selection)
    .setStoredMarks(selection.empty ? state.storedMarks : null);
}

export type LatexVisualOpenResult =
  | { readonly outcome: "editable" | "source-only-content" }
  | {
      readonly outcome: "unavailable";
      readonly reason: "root-unresolved" | "source-truncated" | "source-read-only";
    }
  | {
      readonly outcome: "open-error";
      readonly reason:
        | "root-resolution"
        | "source-read"
        | "source-assembly"
        | "projection"
        | "recovery";
    };

export interface LatexVisualEditorProps {
  onOpenResult?: ((result: LatexVisualOpenResult) => void) | undefined;
  /** Confirms accepted reference edits through their owning file sessions. */
  readonly flushReferenceEdits?: (() => Promise<boolean>) | undefined;
  /** The assembled published source when the editor spans more than one file. */
  readonly confirmedReferenceSource?: (() => string | null) | undefined;
  readonly documentPersistence?: readonly MarkdownPersistenceLease[] | undefined;
  readonly onLocalDraftChange?: (pending: boolean) => void;
  readonly draftKey: string;
  /**
   * Which editor this is. Defaults to `draftKey`; set it to keep the editor,
   * its history and selection when the storage key changes with an in-place
   * rename.
   */
  readonly editorInstanceKey?: string;
  readonly fileRevision: string;
  readonly source: string;
  readonly sourceSnapshot: LatexEditorSourceSnapshot;
  readonly compiledBibliography?: string | null;
  /** The project's assembly is incomplete: a reference shows its key until it is not. */
  readonly projectIncomplete?: boolean;
  /** Where the pages of the last build that compiled this exact source begin. */
  readonly pageAnchors?: LatexSourcePageAnchors | null;
  readonly rootRelativePath?: string | null;
  readonly disabled: boolean;
  readonly onEdit: (request: LatexVisualEditRequest) => LatexVisualEditOutcome;
  /**
   * Reads project files an insertion is about to include, so the edit that includes them shows
   * their text at once. False when they could not be read in time.
   */
  readonly prepareIncludedFiles?: (paths: ReadonlyArray<string>) => Promise<boolean>;
  readonly canEditRoot?: boolean;
  /** False when the document is assembled from several files; recovery is then offered to read and copy only. */
  readonly singleFileDocument?: boolean;
  readonly projectRecovery?: ProjectRecovery;
  readonly onEditingChange: (editing: boolean) => void;
  readonly onOpenSource: () => void;
  readonly onOpenSourceAt?: (offset: number) => void;
  readonly resolveSourceOwner?: ResolveLatexSourceOwner;
  readonly onRevealSource?: ((owner: LatexSourceOwner) => void) | undefined;
  readonly sourceNavigationTarget?: LatexVisualNavigation | null | undefined;
  readonly citationSource?: (ScopedThreadRef & { cwd: string }) | undefined;
  readonly onCite?: MarkdownCiteHandler | undefined;
  readonly onOpenFileSource?: (path: string, line?: number) => void;
  readonly referenceFiles?: ReferenceFileCallbacks | undefined;
  readonly sourceError?: string | null;
  readonly onOpenRoot?: (mode?: "source" | "visual") => void;
  readonly environmentId?: EnvironmentId | undefined;
  readonly cwd?: string | undefined;
  readonly relativePath?: string | undefined;
  readonly registerFinishEditing?: (finish: (() => boolean) | null) => void;
  /** Background saving: commit or inspect pending input without moving focus. */
  readonly registerBackgroundCommit?: (input: LatexBackgroundCommit | null) => void;
}

export interface LatexBackgroundCommit {
  readonly inspect: () => LatexInputState;
  readonly commit: () => LatexInputState;
}

/** Only full parses of consecutive, owner-approved physical history steps are reusable.
 * Never retain a live editor projection, its pending paragraphs or its adopted nodes. */
function createHistoryProjector() {
  let previous: {
    snapshotId: string;
    documentId: string;
    parse: typeof projectLatexVisualDocument;
    cache: ReturnType<typeof createVisualProjectionCache>;
  } | null = null;
  return (
    before: LatexEditorSourceSnapshot,
    after: LatexEditorSourceSnapshot,
    documentId: string,
    parse: typeof projectLatexVisualDocument,
  ) => {
    const cache =
      previous?.snapshotId === before.id &&
      previous.documentId === documentId &&
      previous.parse === parse
        ? previous.cache
        : createVisualProjectionCache(2);
    previous = { snapshotId: after.id, documentId, parse, cache };
    const { source, setupSource } = after;
    const cached = cache.get(source, setupSource);
    if (cached) return structuredClone(cached);
    const parsed = parse(source, 0, setupSource);
    // A future parser could return non-cloneable metadata. A cache miss must
    // never interrupt publication after the owner has accepted the edit.
    completes(() => cache.put(source, setupSource, structuredClone(parsed)));
    return parsed;
  };
}

/** Projects in this thread when no worker is available; null when the source cannot be projected. */
function projectWithoutWorker(source: string, setup: string): LatexVisualDocument | null {
  try {
    const projection = projectLatexVisualDocument(source, 0, setup);
    visualProjectionCache.put(source, setup, projection);
    return projection;
  } catch {
    return null;
  }
}

export function LatexVisualEditor(props: LatexVisualEditorProps) {
  const gt = useGT();
  const identity = props.editorInstanceKey ?? props.draftKey;
  const requestIdentity = useRef(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring request props for async projection callbacks to read
  useLayoutEffect(() => {
    requestIdentity.current = props;
  }, [props]);
  const [prepared, setPrepared] = useState(() => {
    const setup = props.sourceSnapshot.setupSource;
    const cached = visualProjectionCache.get(props.source, setup);
    if (cached) return { key: identity, projection: cached };
    if (props.source.length >= 12_000 && typeof Worker !== "undefined") return null;
    const projection = projectLatexVisualDocument(props.source, 0, setup);
    visualProjectionCache.put(props.source, setup, projection);
    return { key: identity, projection };
  });
  const [failure, setFailure] = useState(false);
  const [retry, setRetry] = useState(0);
  const [recoveryPrepared, setRecoveryPrepared] = useState<string | null>(null);
  const [recoveryFailure, setRecoveryFailure] = useState(false);
  // A new document, or Retry, starts recovery preparation again from a clean state.
  const recoveryRequest = JSON.stringify([identity, props.draftKey, retry]);
  const [startedRecoveryRequest, setStartedRecoveryRequest] = useState(recoveryRequest);
  if (startedRecoveryRequest !== recoveryRequest) {
    setStartedRecoveryRequest(recoveryRequest);
    if (recoveryPrepared !== identity) setRecoveryFailure(false);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prepares typing recovery storage asynchronously, ignoring replies after unmount
  useEffect(() => {
    if (recoveryPrepared === identity || recoveryFailure) return;
    let active = true;
    void prepareVisualTypingRecovery(props.draftKey)
      .then(() => {
        if (active) setRecoveryPrepared(identity);
      })
      .catch(() => {
        if (active) setRecoveryFailure(true);
      });
    return () => {
      active = false;
    };
  }, [identity, props.draftKey, recoveryPrepared, recoveryFailure]);
  // A cached projection, or one made here without a worker, is adopted while rendering;
  // a worker prepares the rest.
  const preparationRequest = JSON.stringify([
    identity,
    props.source,
    props.sourceSnapshot.id,
    retry,
  ]);
  const [startedPreparation, setStartedPreparation] = useState<string | null>(null);
  if (prepared?.key !== identity && startedPreparation !== preparationRequest) {
    setStartedPreparation(preparationRequest);
    setFailure(false);
    const setup = props.sourceSnapshot.setupSource;
    const cached = visualProjectionCache.get(props.source, setup);
    if (cached) setPrepared({ key: identity, projection: cached });
    else if (typeof Worker === "undefined") {
      const projection = projectWithoutWorker(props.source, setup);
      if (projection) setPrepared({ key: identity, projection });
      else setFailure(true);
    }
  }
  const setupSource = props.sourceSnapshot.setupSource;
  const sourceSnapshotId = props.sourceSnapshot.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- projects the document in the background worker when the source identity changes
  useEffect(() => {
    if (prepared?.key === identity || failure || typeof Worker === "undefined") return;
    if (visualProjectionCache.get(props.source, setupSource)) return;
    return processVisualDocument(
      { kind: "project", source: props.source, setupSource },
      (result) => {
        const current = requestIdentity.current;
        if (
          (current.editorInstanceKey ?? current.draftKey) !== identity ||
          current.sourceSnapshot.id !== sourceSnapshotId
        )
          return;
        if (result?.kind === "project") {
          visualProjectionCache.put(props.source, setupSource, result.projection);
          setPrepared({ key: identity, projection: result.projection });
        } else setFailure(true);
      },
    );
  }, [prepared, failure, identity, props.source, setupSource, sourceSnapshotId]);
  const reportOpenFailure = useEffectEvent((reason: "recovery" | "projection") => {
    props.onOpenResult?.({ outcome: "open-error", reason });
  });
  const observingOpen = props.onOpenResult !== undefined;
  const projectionFailed = prepared?.key !== identity && failure && recoveryPrepared === identity;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the terminal preparation error for the visible opening
  useEffect(() => {
    if (observingOpen && (recoveryFailure || projectionFailed))
      reportOpenFailure(recoveryFailure ? "recovery" : "projection");
  }, [observingOpen, recoveryFailure, projectionFailed]);
  if (recoveryFailure)
    return (
      <div className="scient-latex-placeholder" role="status">
        <T>
          Visual could not read your retained writing. Its recovery copy is preserved; Source
          remains available.
        </T>
        <button type="button" onClick={() => setRetry((value) => value + 1)}>
          <T>Retry Visual</T>
        </button>
      </div>
    );
  if ((prepared?.key !== identity && !failure) || recoveryPrepared !== identity)
    return <LatexDocumentPreparation />;
  if (prepared?.key !== identity)
    return (
      <div className="scient-latex-placeholder" role="status" aria-busy={!failure}>
        {failure
          ? gt`Visual could not prepare this document. Your source is unchanged and remains available in Source.`
          : gt`Preparing Visual…`}
        {failure && (
          <button type="button" onClick={() => setRetry((value) => value + 1)}>
            <T>Retry Visual</T>
          </button>
        )}
      </div>
    );
  return (
    <LatexVisualEditorReady key={identity} {...props} initialProjection={prepared.projection} />
  );
}

// The React Compiler cannot compile `finally` or a `throw` inside `try` in a
// component, so those control flows live in these helpers.

/** Runs `work`, then `cleanup` even when `work` throws. */
function runThenCleanUp(work: () => void, cleanup: () => void): void {
  try {
    work();
  } finally {
    cleanup();
  }
}

/** Whether `work` finished without throwing. */
function completes(work: () => void): boolean {
  try {
    work();
    return true;
  } catch {
    return false;
  }
}

/** The authoring context; `source` reads the newest setup each time it is read. */
function latexAuthoringContext(context: {
  readonly readSource: () => string;
  readonly preamble: string;
  readonly prepare: () => boolean;
  readonly reportError: (message: string | null) => void;
  readonly renameLabel: (before: string, after: string, fieldId?: string) => boolean;
}) {
  return {
    get source() {
      return context.readSource();
    },
    preamble: context.preamble,
    prepare: context.prepare,
    reportError: context.reportError,
    renameLabel: context.renameLabel,
  };
}

/**
 * Whether the active math field applies a text format. The field reports changes as
 * `formatting`, which keys this read so it follows each announced change.
 */
function activeMathFormat(
  target: ActiveMathEditor | null,
  format: Parameters<ActiveMathEditor["textFormatActive"]>[0],
  _formatting: string,
): boolean {
  return Boolean(target?.textFormatActive(format));
}

function LatexTextBlockItems(props: {
  ids: readonly string[];
  actions: readonly LatexInsertAction[];
  disabled: boolean;
}) {
  return props.ids.map((id) => {
    const action = props.actions.find((item) => item.id === id);
    if (!action) return null;
    return (
      <DockCommandItem
        key={id}
        disabled={props.disabled || action.disabled || Boolean(action.disabledReason)}
        title={action.disabledReason}
        onClick={action.run}
      >
        <MenuRow label={action.label} />
      </DockCommandItem>
    );
  });
}

function documentInsertActions(actions: readonly LatexInsertAction[]) {
  return actions.filter(
    (action) =>
      !action.id.startsWith("heading-") &&
      action.id !== "paragraph" &&
      !action.id.startsWith("document-") &&
      action.group !== "Math",
  );
}

function LatexDocumentInsertMenu(props: ComponentProps<typeof LatexInsertMenu>) {
  return <LatexInsertMenu {...props} actions={documentInsertActions(props.actions)} />;
}

function LatexDocumentInsertMenuContent(props: ComponentProps<typeof LatexInsertMenuContent>) {
  return <LatexInsertMenuContent {...props} actions={documentInsertActions(props.actions)} />;
}

function ownerSourceNotice(pendingFields: ReadonlySet<string>) {
  return [...pendingFields].some((id) => id !== "source-publication")
    ? m(
        msg(
          "The source changed elsewhere. Your unsaved writing is retained here; resolve the source change before saving.",
        ),
      )
    : null;
}

function LatexVisualEditorReady(
  props: LatexVisualEditorProps & { initialProjection: LatexVisualDocument },
) {
  const gt = useGT();
  const messages = useMessages();
  const mathSetupSource = props.sourceSnapshot.setupSource.slice(
    0,
    latexPreambleEnd(props.sourceSnapshot.setupSource),
  );
  const documentMathSetup = latexDocumentMathSetup(mathSetupSource);
  const documentLanguage = latexDocumentLanguage(mathSetupSource);
  const currentSetupSource = useRef(props.sourceSnapshot.setupSource);
  // Plugins and fields live as long as the editor and read the newest setup through this.
  const readSetupSource = useStableCallback(() => currentSetupSource.current);
  const citationOpener = useLatexCitationOpener({
    environmentId: props.environmentId ?? null,
    root: props.citationSource?.cwd ?? null,
    threadRef: props.citationSource && {
      environmentId: props.citationSource.environmentId,
      threadId: props.citationSource.threadId,
    },
    documentPath: props.relativePath ?? null,
  });
  const citationSuggestions = useLatexCitationSuggestions(
    {
      environmentId: props.environmentId ?? null,
      root: props.cwd ?? null,
      bibliography: () => ({
        paths: bibliographyPaths(
          readSetupSource(),
          props.rootRelativePath ?? props.relativePath ?? "",
        ),
        wholeDocument: true,
      }),
    },
    m,
  );
  const commandContext = {
    source: mathSetupSource,
    referenceSource: readSetupSource,
    macros: documentMathSetup.macros,
    colors: latexDocumentColors(mathSetupSource),
    citations: citationSuggestions,
  };
  const completionContext = useRef(commandContext);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the command context for editor plugins to read
  useLayoutEffect(() => {
    completionContext.current = commandContext;
  }, [commandContext, completionContext]);
  const setupDeclarations = latexEnvironmentDeclarations(mathSetupSource);
  // Title metadata changes do not invalidate the parser or its undo history.
  const projectionSetupKey = JSON.stringify({
    macros: documentMathSetup.macros,
    unsupportedMath: documentMathSetup.unsupported,
    environments: [...setupDeclarations.environments],
    unsupportedEnvironments: [...setupDeclarations.unsupported],
    defaultProofEnd: setupDeclarations.defaultProofEnd,
    listingDefaults: [...(latexListingDefaults(mathSetupSource) ?? [])],
  });
  const [mathActive, setMathActive] = useState(false);
  const [mathPicker, setMathPicker] = useState<"matrix" | "symbols" | null>(null);
  const [matrixEnvironment, setMatrixEnvironment] = useState<MatrixEnvironment>("bmatrix");
  const mathPickerTarget = useRef<{
    editor: Editor;
    doc: ProseMirrorNode;
    selection: Selection;
    field: ActiveMathEditor | null;
  } | null>(null);
  const pendingMathInsert = useRef<{
    tex: string;
    display: boolean;
    action?: MathSymbol["action"];
  } | null>(null);
  const mathTarget = useRef<ActiveMathEditor | null>(null);
  const readMathTarget = useStableCallback(() => mathTarget.current);
  // The active field for rendering: replaced when another field activates or its
  // formatting availability changes; its methods read the field live.
  const [renderedMathTarget, setRenderedMathTarget] = useState<ActiveMathEditor | null>(null);
  const [mathFormattingState, setMathFormattingState] = useState("");
  const activeMath = {
    draftKey: props.draftKey,
    setupSource: readSetupSource,
    get: readMathTarget,
    activate: (controls: ActiveMathEditor) => {
      mathTarget.current = controls;
      setRenderedMathTarget(controls);
      setMathActive(true);
    },
    update: (controls: ActiveMathEditor) => {
      if (mathTarget.current?.id !== controls.id) return;
      const availabilityChanged =
        mathTarget.current.formattingAvailable !== controls.formattingAvailable;
      mathTarget.current = controls;
      if (availabilityChanged) {
        setRenderedMathTarget(controls);
        setMathFormattingState(
          `${controls.id}:${controls.formattingAvailable ? "visual" : "source"}`,
        );
      }
    },
    formatChanged: (id: string, state: string) => {
      if (mathTarget.current?.id === id) setMathFormattingState(`${id}:${state}`);
    },
    deactivate: (id: string) => {
      if (mathTarget.current?.id !== id) return;
      mathTarget.current = null;
      setRenderedMathTarget(null);
      setMathActive(false);
    },
  };
  const pendingFields = useRef(new Set<string>());
  const localDraftReporter = useRef(props.onLocalDraftChange);
  const [localDraftState, setLocalDraftState] = useState({ pending: false, version: 0 });
  const hasLocalDraft = localDraftState.pending;
  const cancelDraftReport = useRef<(() => void) | null>(null);
  const reportDraft = useStableCallback((id: string, pending: boolean) => {
    if (pendingFields.current.has(id) === pending) return;
    if (pending) pendingFields.current.add(id);
    else pendingFields.current.delete(id);
    localDraftReporter.current?.(pendingFields.current.size > 0);
    if (!cancelDraftReport.current)
      cancelDraftReport.current = afterEditorPaint(() => {
        cancelDraftReport.current = null;
        setLocalDraftState((previous) => ({
          pending: pendingFields.current.size > 0,
          version: previous.version + 1,
        }));
      });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the pending draft report on unmount
  useEffect(() => () => cancelDraftReport.current?.(), []);
  const onLocalDraftChange = props.onLocalDraftChange;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports local draft state to the parent through its imperative callback until unmount
  useLayoutEffect(() => {
    localDraftReporter.current = onLocalDraftChange;
    onLocalDraftChange?.(pendingFields.current.size > 0);
    return () => onLocalDraftChange?.(false);
  }, [onLocalDraftChange]);

  // A typing snapshot is reinstalled only over the source it was typed on.
  // Other unsaved work is parked apart from the live draft slots and waits for
  // the user's choice, so writing continues meanwhile.
  const [startup] = useState(() =>
    readStartupRecovery(props.draftKey, { source: props.source, project: props.projectRecovery }),
  );
  // A snapshot to put back, with the stored version it was read from, so this
  // editor later removes exactly that version and no other.
  const typingToReinstall = (next: typeof startup) =>
    next.typing && next.typingIdentity !== null
      ? { draft: next.typing, identity: next.typingIdentity }
      : null;
  const [typingRecovery, setTypingRecovery] = useState(() => typingToReinstall(startup));
  const [recovery, setRecovery] = useState(startup.recovery);
  // Set once work has been resolved from a live draft slot: whatever else waits
  // in those slots is then read again, as on opening.
  const [rereadStartup, setRereadStartup] = useState(false);
  // Work that could not be parked is still in a live draft slot, which writing
  // would replace, so the editor waits for the user's choice.
  const [unsynced, setUnsynced] = useState(false);
  // Opening mounts the first blocks at once; the rest load a slice per frame.
  // Edits wait until the whole document is present. The editor stays
  // contenteditable meanwhile: toggling it restyles every element.
  const readingKey = props.editorInstanceKey ?? props.draftKey;
  const [openingPlan] = useState(() =>
    latexOpeningPlan(props.initialProjection.content, rememberedLatexReadingBlock(readingKey)),
  );
  const [loading, setLoading] = useState(
    () => openingPlan.start > 0 || openingPlan.end < openingPlan.blocks.length,
  );
  const loadingPlan = useRef<LatexOpeningPlan | null>(loading ? openingPlan : null);
  /** Ends progressive loading at once; set while it runs. */
  const stopLoading = useRef<(() => void) | null>(null);
  /** A whole document replaces the opening blocks: nothing is left to load. */
  const endLoading = useStableCallback(() => {
    if (stopLoading.current) stopLoading.current();
    else if (loadingPlan.current) {
      loadingPlan.current = null;
      setLoading(false);
    }
  });
  const surfaceReadOnly =
    props.disabled || unsynced || rereadStartup || (recovery !== null && !recovery.parked);
  const readOnly = surfaceReadOnly || loading;
  const editBlocked = useRef(readOnly);
  const surfaceBlocked = useRef(surfaceReadOnly);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring read-only state for editor plugins to read
  useLayoutEffect(() => {
    editBlocked.current = readOnly;
    surfaceBlocked.current = surfaceReadOnly;
  });
  const refusedChanges = useRef(0);
  /** While set, an edit the owner refuses is not reported: it was the editor's own suggestion. */
  const quietAdmission = useRef(false);
  const ordinaryDocuments = useRef(new WeakSet<ProseMirrorNode>());
  const textReadOnly = readOnly || mathActive;
  const mathFormattingUnavailable =
    mathActive &&
    (!renderedMathTarget?.formattingAvailable || mathFormattingState.endsWith(":latex"));
  const [initial] = useState(props.initialProjection);
  // While the document loads, its references are numbered from all of it.
  const loadingReferences = useStableCallback(() =>
    loadingPlan.current ? { document: initial.content, start: loadingPlan.current.start } : null,
  );
  const projection = useRef<LatexVisualDocument>(initial);
  const [displayedTitle, setDisplayedTitle] = useState(() =>
    initial.blocks.some((block) => block.node.attrs?.kind === "title"),
  );
  const currentSource = useRef(initial.source);
  const currentSnapshot = useRef(props.sourceSnapshot);
  const ownedSnapshots = useRef(new Set([props.sourceSnapshot.id]));
  const sourceHistory = useRef(new WeakMap<ProseMirrorNode, LatexSourceHistory>());
  const acceptedProjectionRepair = useRef<{
    snapshotId: string;
    projection: LatexVisualDocument;
    document: ProseMirrorNode;
  } | null>(null);
  const queuedSourceHistory = useRef<LatexSourceHistory[]>([]);
  const compiledBibliographySource = useRef(props.compiledBibliography ?? null);
  const projectIncomplete = useRef(props.projectIncomplete === true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps refs mirroring the compiled bibliography and the project's completeness for the reference readers to read
  useLayoutEffect(() => {
    compiledBibliographySource.current = props.compiledBibliography ?? null;
    projectIncomplete.current = props.projectIncomplete === true;
  });
  const readCompiledBibliography = useStableCallback(() => compiledBibliographySource.current);
  const readProjectIncomplete = useStableCallback(() => projectIncomplete.current);
  const readProjection = useStableCallback(() => projection.current);
  // The file revision that `currentSource` descends from. It moves only when
  // the editor adopts a source, so a draft kept over an older source is never
  // stamped with a newer file's revision.
  const sourceRevision = useRef(props.fileRevision);
  // Plugins live as long as the editor; they read the storage key here.
  const draftKeyRef = useRef(props.draftKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the draft storage key for editor plugins to read
  useLayoutEffect(() => {
    draftKeyRef.current = props.draftKey;
  }, [props.draftKey]);

  const deferredSource = useRef(false);

  // The typing snapshot this editor last stored or put back. Another view of
  // the document may have stored a different one since; only ours is removed.
  const ownTyping = useRef<string | null>(null);
  const draftKey = props.draftKey;
  // One journal per storage key, kept in state so it is never recreated for the same key.
  const [journalState, setJournalState] = useState(() => ({
    draftKey,
    journal: createVisualTypingJournal(draftKey),
  }));
  if (journalState.draftKey !== draftKey)
    setJournalState({ draftKey, journal: createVisualTypingJournal(draftKey) });
  const typingJournal = journalState.journal;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the typing journal storage resource on unmount
  useEffect(
    () => () => {
      void typingJournal.release();
    },
    [typingJournal],
  );
  const retainOwnTyping = useStableCallback((baseSource: string, doc: ProseMirrorNode) => {
    ownTyping.current =
      retainTypingDraft(draftKey, baseSource, doc, ownTyping.current) ?? ownTyping.current;
  });
  const discardOwnTyping = useStableCallback((doc?: ProseMirrorNode) => {
    if (ownTyping.current === null || discardTypingDraft(draftKey, ownTyping.current))
      ownTyping.current = null;
    if (doc) void typingJournal.confirm();
    else void typingJournal.discard();
  });
  const onEdit = useRef(props.onEdit);
  const applying = useRef(false);
  // The ProseMirror plugins live for the editor's lifetime. Keep their source
  // adapter current across renderer hot updates without resetting user edits.
  const applyDocumentChange = useRef(applyLatexVisualDocumentChange);
  // An edit undone by hand writes back the bytes this editor's own writes had there.
  const [restoredBytes] = useState(createLatexRestoredBytes);
  const projectAccepted = (source: string) =>
    projectLatexVisualDocument(source, 0, currentSnapshot.current.setupSource);
  // What the edits since the source was accepted changed: the writer keeps everything else.
  const editRanges = useRef<LatexEditTracker | null>(null);
  const explicitSourceChange = useRef(projectLatexSourceEdit);
  const [projectHistory] = useState(createHistoryProjector);
  const accepted = useRef<
    | { doc: ProseMirrorNode; published: true }
    | {
        doc: ProseMirrorNode;
        expected: string;
        snapshot: LatexEditorSourceSnapshot;
        change: LatexVisualDocumentChange;
        published?: false;
      }
    | null
  >(null);
  const pendingTyping = useRef<ProseMirrorNode | null>(null);
  // Documents awaiting publication when IME prevents settling an earlier PM
  // undo event. Undo itself remains exclusively in ProseMirror history.
  const pendingTypingEvents = useRef<LatexQueuedEdits[]>([]);
  const cancelTyping = useRef<(() => void) | null>(null);
  const cancelConversion = useRef<(() => void) | null>(null);
  const processingContext = useRef({
    rootSource: props.sourceSnapshot.rootSource ?? null,
    setupSource: props.sourceSnapshot.setupSource,
    allowRootUpdates: props.canEditRoot === true,
  });
  const updateProcessingContext = useEffectEvent((..._changes: readonly unknown[]) => {
    if (!ownedSnapshots.current.has(props.sourceSnapshot.id)) return;
    if (props.sourceSnapshot.id === currentSnapshot.current.id) {
      currentSetupSource.current = props.sourceSnapshot.setupSource;
    }
    const rootSource = currentSnapshot.current.rootSource ?? null;
    const setupSource = currentSetupSource.current;
    const allowRootUpdates = props.canEditRoot === true;
    const previous = processingContext.current;
    if (
      previous.rootSource !== rootSource ||
      previous.setupSource !== setupSource ||
      previous.allowRootUpdates !== allowRootUpdates
    )
      processingContext.current = { rootSource, setupSource, allowRootUpdates };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the processing-context module state in step with the snapshot id and edit permission
  useLayoutEffect(() => {
    updateProcessingContext(props.sourceSnapshot.id, props.canEditRoot);
  }, [props.sourceSnapshot.id, props.canEditRoot]);
  const [typingTask] = useState(createEditorBackgroundTask);
  const flushTypingRef = useRef<() => boolean>(() => true);
  const pendingSourceEdit = useRef<{
    expected: string;
    snapshot: LatexEditorSourceSnapshot;
    document: ProseMirrorNode;
    previousProjection: LatexVisualDocument;
    change: LatexVisualDocumentChange;
  } | null>(null);
  const cancelSourcePublish = useRef<(() => void) | null>(null);
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  const imageUploadSequence = useRef(0);
  const imageContext = useRef({
    environmentId: props.environmentId,
    cwd: props.cwd,
    documentPath: props.rootRelativePath ?? props.relativePath,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the image context for editor plugins to read
  useLayoutEffect(() => {
    imageContext.current = {
      environmentId: props.environmentId,
      cwd: props.cwd,
      documentPath: props.rootRelativePath ?? props.relativePath,
    };
  }, [props.environmentId, props.cwd, props.rootRelativePath, props.relativePath]);
  const [editorRevision, refreshToolbar] = useState(0);
  const [newHeadingNumbered, setNewHeadingNumbered] = useState(true);
  const cancelToolbarRefresh = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the pending toolbar refresh on unmount
  useEffect(() => () => cancelToolbarRefresh.current?.(), []);
  const [noticeState, setNotice] = useState<
    string | { readonly kind: "image-upload"; readonly id: string } | null
  >(null);
  const notice =
    noticeState !== null && typeof noticeState !== "string"
      ? gt`Adding image to the project…`
      : noticeState;
  const canEditRoot = props.canEditRoot === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps refs mirroring the source-edit projection functions for the editor to call
  useLayoutEffect(() => {
    explicitSourceChange.current = (edit, content) =>
      projectLatexSourceEdit(edit, content, currentSetupSource.current, projection.current);
    applyDocumentChange.current = restoredBytes.around((source, document, content, hint) => {
      // Backspace lifting a quote writes what Paragraph writes.
      const resolveOwner = props.resolveSourceOwner;
      const lift =
        document.source === source
          ? latexKeyboardLiftChange(
              {
                projection: document,
                setup: document.setup ?? currentSetupSource.current,
                ...(resolveOwner
                  ? { owns: (from: number, to: number) => resolveOwner(source, from, to) !== null }
                  : {}),
              },
              content,
            )
          : undefined;
      if (lift !== undefined) return lift;
      // Shift-Tab on a middle item keeps the numbers of the items after it.
      return applyLatexVisualDocumentChange(
        source,
        document,
        latexContinuedNumbering(document, content),
        {
          rootSource: currentSnapshot.current.rootSource ?? null,
          setupSource: currentSetupSource.current,
          allowRootUpdates: canEditRoot,
          onMissingRequirement: (message) => setNotice(message),
          ...(hint?.pasted ? { pasted: true } : {}),
          ...(hint?.items ? { items: hint.items } : {}),
          ...(hint?.origins ? { origins: hint.origins } : {}),
        },
      );
    }, projectAccepted);
  });
  const rawInputRecovery = useRef<LatexVisualRecovery | null>(null);
  const rawInputPersistedRecovery = useRef<LatexVisualRecovery | null>(null);
  const rawInputInteraction = useRef("");
  const rawInputAccepted = useRef(false);
  const [rawCheckpointPending, setRawCheckpointPending] = useState(false);
  const finishRawCheckpoint = useRef<() => boolean>(() => true);
  const removeRawBlock = useRef<(position: number, original: string) => void>(() => {});
  const closeRawDraft = useRef<(() => void) | null>(null);
  const [blockSource, setBlockSource] = useState<{
    id: string;
    position: number;
    baseSource: string;
    snapshotId: string;
    original: string;
    draft: string;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for recovery-error window events for this draft key until unmount
  useEffect(() => {
    const failed = (event: Event) => {
      const key: unknown = (event as CustomEvent).detail;
      if (
        typeof key === "string" &&
        (key === props.draftKey || key.startsWith(`${props.draftKey}:`))
      )
        setNotice(
          m(
            msg(
              "Your writing remains in the editor, but its recovery copy could not be updated. Another window may have newer recovery data, or storage may be unavailable. Keep this document open until its workspace save succeeds.",
            ),
          ),
        );
    };
    window.addEventListener("scient-latex-recovery-error", failed);
    return () => window.removeEventListener("scient-latex-recovery-error", failed);
  }, [props.draftKey]);
  const [insertOpen, setInsertOpen] = useState(false);
  const [writingRowVisible, setWritingRowVisible] = useFormattingRowVisible();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<LatexDocumentSettingsSection | null>(null);
  const [titleHelp, setTitleHelp] = useState<string | null>(null);
  const titleHelpAction = useRef<(() => void) | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcutHint, setShortcutHint] = useState("");
  useSyncExternalStore(
    subscribeKeyboardPreferences,
    getKeyboardPreferences,
    getKeyboardPreferences,
  );
  const shortcutLabel = (id: string) =>
    commandKeys(id)
      .map((keys) => labelKeys(keys))
      .join(" / ");
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [referencesOpen, setReferencesOpen] = useState(false);
  const [referencesRequest, setReferencesRequest] = useState<{ key?: string; sequence: number }>({
    sequence: 0,
  });
  const [referenceCatalog, setReferenceCatalog] = useState<BibliographyDetails[]>([]);
  const referenceDraftChanged = useStableCallback((pending: boolean) =>
    reportDraft("references", pending),
  );
  const [bibliographyDialog, setBibliographyDialog] = useState<{ open: boolean } | null>(null);
  const [referenceMode, setReferenceMode] = useState<"reference" | "citation">("reference");
  const [linkDialog, setLinkDialog] = useState<{
    open: boolean;
    text: string;
    source: string;
  } | null>(null);
  const linkAnchor = useRef<HTMLDivElement>(null);
  // With formatting collapsed, anchoring a link to the whole page can
  // place the inputs beyond the bottom of the window.
  const writingToolbar = useRef<HTMLDivElement>(null);
  const settingsSourceAfterClose = useRef(false);
  const insertionTarget = useRef<{ doc: ProseMirrorNode; selection: Selection } | null>(null);
  const [figureOpen, setFigureOpen] = useState(false);
  const [resultOpen, setResultOpen] = useState(false);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const selectionActionOwnerId = useId();
  const [selectionViewport, setSelectionViewport] = useState<HTMLElement | null>(null);
  const selectionProps = useRef(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring selection props for the selection capture callback to read
  useLayoutEffect(() => {
    selectionProps.current = props;
  });
  const captureSelection = useStableCallback(
    (target?: HTMLElement, point?: { left: number; top: number }) => {
      const view = editorRef.current?.view;
      const root = workspaceRef.current;
      const resolveOwner = selectionProps.current.resolveSourceOwner;
      if (!root || !view || !resolveOwner || pendingFields.current.size > 0) return null;
      return captureLatexVisualSelection(
        root,
        view,
        projection.current,
        currentSource.current,
        resolveOwner,
        target,
        point,
      );
    },
  );
  const sourceNavigationFrame = useRef<number | null>(null);
  const sourceNavigationRequest = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the pending source-navigation animation frame on unmount
  useEffect(
    () => () => {
      if (sourceNavigationFrame.current !== null)
        cancelAnimationFrame(sourceNavigationFrame.current);
    },
    [],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the workspace DOM node as the selection viewport after mount
  useLayoutEffect(() => {
    setSelectionViewport(workspaceRef.current);
  }, []);
  const readerAction = useRef<(command: string) => boolean>(() => false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches the pdf shortcut host to the workspace DOM node until unmount
  useEffect(() => {
    const workspace = workspaceRef.current;
    return workspace
      ? attachShortcutHost(workspace, "pdf", {
          execute: (command) => readerAction.current(command),
          accepts: (event, command) =>
            command === "pdf.find" ||
            !(
              event.target instanceof Element &&
              event.target.closest("input,textarea,select,math-field,[contenteditable='true']")
            ),
        })
      : undefined;
  }, []);
  useHostedReaderShortcuts(readerAction);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoomMode, setZoomMode] = useState<"fit" | number>("fit");
  const [fitZoom, setFitZoom] = useState(1);
  const shownPage = useRef<LatexScreenPage>(null);
  const readScreenPage = useStableCallback(() => shownPage.current);
  const visualScroll = useRef<HTMLDivElement | null>(null);
  const paperStage = useRef<HTMLDivElement | null>(null);
  // The zoom frame's height, brought up to date before the reading anchor reads layout.
  const syncZoomFrameRef = useRef<() => void>(() => {});
  const zoomFrame = useRef<HTMLDivElement | null>(null);
  const measuredStage = useRef<{ element: HTMLDivElement; height: number } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the onEdit callback for the editor update pipeline to call
  useLayoutEffect(() => {
    onEdit.current = props.onEdit;
  }, [props.onEdit]);

  const installProjection = useStableCallback(
    (next: LatexVisualDocument, resetEditor: boolean, acceptedRepair: boolean = false) => {
      const previous = projection.current;
      projection.current = next;
      setDisplayedTitle(next.blocks.some((block) => block.node.attrs?.kind === "title"));
      const editor = editorRef.current;
      if (!resetEditor || !editor || editor.isDestroyed) return;
      // A projection replaces the partial document; loading and its opening
      // plan end here, so nothing derived later reads the old document.
      endLoading();
      // A pending empty paragraph stays where it was, outside the source.
      const shown = withLatexPendingParagraphs(next, editor.state.doc, previous);
      const projected = latexProjectionTransaction(
        editor.state,
        shown === next.content ? next : { ...next, content: shown },
        acceptedRepair,
      );
      const transaction = projected && keepLatexPendingShown(projected, shown);
      if (!transaction) {
        editRanges.current = latexEditsAccepted(editor.state.doc);
        return;
      }
      const scroll = editor.view.dom.closest(".scient-latex-visual-scroll");
      const scrollTop = scroll?.scrollTop ?? 0;
      const scrollLeft = scroll?.scrollLeft ?? 0;
      applying.current = true;
      runThenCleanUp(
        () => {
          editor.view.dispatch(transaction);
          // Replacing blocks can move the reading position; restore it only if so.
          if (scroll && scroll.scrollTop !== scrollTop) scroll.scrollTop = scrollTop;
          if (scroll && scroll.scrollLeft !== scrollLeft) scroll.scrollLeft = scrollLeft;
        },
        () => {
          applying.current = false;
          // The editor now shows `next`'s source.
          editRanges.current = latexEditsAccepted(editor.state.doc);
        },
      );
    },
  );

  const acceptSourceEdit = useStableCallback(
    (
      edit: LatexSourceEdit,
      requestedSnapshot?: LatexEditorSourceSnapshot,
    ): LatexVisualEditOutcome => {
      const snapshot = requestedSnapshot ?? currentSnapshot.current;
      if (
        deferredSource.current ||
        snapshot.id !== currentSnapshot.current.id ||
        edit.source !== snapshot.source
      )
        return {
          accepted: false,
          reason: gt`The source snapshot is no longer current.`,
        };
      const outcome = onEdit.current({
        snapshot,
        edit,
        ...(quietAdmission.current ? { quiet: true } : {}),
      });
      if (outcome.accepted) {
        ownedSnapshots.current.add(outcome.snapshot.id);
        currentSnapshot.current = outcome.snapshot;
        currentSource.current = outcome.snapshot.source;
        currentSetupSource.current = outcome.snapshot.setupSource;
        processingContext.current = {
          ...processingContext.current,
          rootSource: outcome.snapshot.rootSource ?? null,
          setupSource: outcome.snapshot.setupSource,
        };
      }
      return outcome;
    },
  );
  const adoptAcceptedProjection = useStableCallback(
    (
      change: LatexVisualDocumentChange | null,
      outcome: Extract<LatexVisualEditOutcome, { accepted: true }>,
      document: ProseMirrorNode,
      before: LatexEditorSourceSnapshot,
      physicalOwner?: string,
    ) => {
      const rebound =
        !change ||
        outcome.snapshot.source !== change.source ||
        !!change.edit.root?.patches.length ||
        !!change.edit.physical?.length;
      const next = !rebound
        ? change.projection
        : physicalOwner !== undefined
          ? projectHistory(before, outcome.snapshot, physicalOwner, projectLatexVisualDocument)
          : projectLatexVisualDocument(outcome.snapshot.source, 0, outcome.snapshot.setupSource);
      installProjection(next, false);
      editRanges.current = latexEditsAccepted(document);
      const authored = visualDocumentJson(document).content ?? [];
      const projected = next.content.content ?? [];
      if (
        rebound ||
        projected.length !== authored.length ||
        projected.some((node, index) => node !== authored[index])
      ) {
        // Append a mapped no-history repair after admission. Worker acceptance
        // has no PM transaction to append to, so it settles in this microtask.
        const snapshot = outcome.snapshot;
        acceptedProjectionRepair.current = { snapshotId: snapshot.id, projection: next, document };
        queueMicrotask(() => {
          const editor = editorRef.current;
          if (
            currentSnapshot.current.id === snapshot.id &&
            projection.current === next &&
            !pendingTyping.current &&
            editor &&
            !editor.isDestroyed &&
            !editor.view.composing &&
            editor.state.doc === document
          ) {
            acceptedProjectionRepair.current = null;
            installProjection(next, true, true);
          }
        });
      }
    },
  );

  const projectCheckpoint = useRef<VisualCheckpoint | null>(null);
  const checkpointSource = useStableCallback((snapshot: LatexEditorSourceSnapshot) => {
    projectCheckpoint.current = checkpointVisualDraft(
      draftKeyRef.current,
      snapshot.source,
      sourceRevision.current,
      props.projectRecovery?.pendingFiles(snapshot.id),
    );
  });

  const flushSourceEdit = useStableCallback(() => {
    cancelSourcePublish.current?.();
    cancelSourcePublish.current = null;
    const pending = pendingSourceEdit.current;
    if (!pending) return true;
    pendingSourceEdit.current = null;
    reportDraft("source-publication", false);
    const { expected, change, snapshot } = pending;
    const outcome = acceptSourceEdit(change.edit, snapshot);
    if (outcome.accepted) {
      const history = sourceHistory.current.get(pending.document);
      for (const queued of queuedSourceHistory.current) {
        queued.edit = null;
        queued.inverse = null;
      }
      if (history) {
        history.edit = change.edit;
        history.inverse = outcome.inverseEdit;
      }
      queuedSourceHistory.current = [];
      adoptAcceptedProjection(change, outcome, pending.document, snapshot);
      checkpointSource(outcome.snapshot);
      setUnsynced(false);
      return true;
    }
    currentSource.current = expected;
    // A flush can run inside filterTransaction. Do not dispatch a replacement
    // transaction until ProseMirror has finished applying/rejecting that edit.
    installProjection(pending.previousProjection, false);
    const doc = editorRef.current?.state.doc;
    if (doc) {
      pendingTyping.current = doc;
      retainOwnTyping(expected, doc);
      reportDraft("ordinary-text", true);
    }
    setUnsynced(true);
    setNotice(
      gt`The source changed elsewhere. This edit could not be saved; check the current source.`,
    );
    return false;
  });
  const flushSourceEditRef = useRef(flushSourceEdit);
  const revealSourceAtPoint = useStableCallback(
    (target: HTMLElement, point: { left: number; top: number }) => {
      if (!selectionProps.current.onRevealSource) return;
      if (sourceNavigationFrame.current !== null)
        cancelAnimationFrame(sourceNavigationFrame.current);
      const request = ++sourceNavigationRequest.current;
      // Let normal word/cell selection finish before publishing drafts.
      queueMicrotask(() => {
        if (sourceNavigationRequest.current !== request || !selectionProps.current.onRevealSource)
          return;
        const math = activeMath.get();
        if (!flushTypingRef.current() || (math && !math.flush()) || !flushSourceEditRef.current())
          return;
        // Read project ownership after React commits the published source.
        sourceNavigationFrame.current = requestAnimationFrame(() => {
          sourceNavigationFrame.current = null;
          if (sourceNavigationRequest.current !== request) return;
          const currentEditor = editorRef.current;
          if (!currentEditor || currentEditor.isDestroyed) return;
          const view = currentEditor.view;
          const position = target.isConnected ? null : view.posAtCoords(point)?.pos;
          const resolved = position != null ? view.state.doc.resolve(position) : null;
          const replacement = resolved
            ? view.nodeDOM(resolved.depth > 0 ? resolved.before(1) : resolved.pos)
            : null;
          const clicked = target.isConnected
            ? target
            : replacement instanceof HTMLElement
              ? replacement
              : null;
          const snapshot = clicked ? captureSelection(clicked, point) : null;
          const reveal = selectionProps.current.onRevealSource;
          if (!reveal) return;
          if (snapshot) reveal(snapshot.sourceOwner);
          else
            setNotice(
              gt`This content could not be mapped to the current source. Try again after finishing the edit.`,
            );
        });
      });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for source-interaction and dblclick events on the split container DOM node until unmount
  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const split =
      workspace.closest(".scient-latex-content") ?? workspace.closest("[data-latex-split]");
    const cancel = () => {
      sourceNavigationRequest.current += 1;
      if (sourceNavigationFrame.current !== null)
        cancelAnimationFrame(sourceNavigationFrame.current);
      sourceNavigationFrame.current = null;
    };
    split?.addEventListener("scient-latex-source-interaction", cancel);
    // Math owns pointer selection and suppresses the browser's dblclick.
    // Its completed second tap reveals source through the same pipeline.
    const reveal = (event: Event) => {
      if (!(event instanceof CustomEvent) || !(event.target instanceof HTMLElement)) return;
      const point = event.detail as { left: number; top: number };
      revealSourceAtPoint(event.target, point);
    };
    workspace.addEventListener("scient-latex-reveal-source", reveal);
    return () => {
      workspace.removeEventListener("scient-latex-reveal-source", reveal);
      split?.removeEventListener("scient-latex-source-interaction", cancel);
    };
  }, [revealSourceAtPoint]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the source-edit flush callback for the pagehide flush to call
  useLayoutEffect(() => {
    flushSourceEditRef.current = flushSourceEdit;
  }, [flushSourceEdit]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flushes pending typing and drafts on pagehide and on unmount
  useEffect(() => {
    const flush = () => {
      flushTypingRef.current();
      flushSourceEditRef.current();
      flushVisualDraft(props.draftKey);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
      cancelTyping.current?.();
    };
  }, [props.draftKey]);

  /** The projection block of a live top-level index; none for a pending paragraph. */
  const projectedBlockAt = useStableCallback((doc: ProseMirrorNode, index: number) => {
    const at = latexProjectionBlockIndex(doc, index);
    return at < 0 ? undefined : projection.current.blocks[at];
  });
  const pendingVisualContent = useStableCallback(
    (document: ProseMirrorNode, before?: ProseMirrorNode): JSONContent | null => {
      const repair = acceptedProjectionRepair.current;
      const canvas =
        before ?? (repair?.snapshotId === currentSnapshot.current.id ? repair.document : undefined);
      // A pending empty paragraph is not written, so neither side carries it.
      const written = (node: ProseMirrorNode) =>
        withoutLatexPendingParagraphs(visualDocumentJson(node), node);
      const baseline = canvas ? written(canvas) : undefined;
      const proposed = written(document);
      const content = before && baseline ? latexNestedLiftContent(baseline, proposed) : proposed;
      // Typing flushed just before a structural key leaves the canvas behind its repair.
      const lagging =
        repair?.snapshotId === currentSnapshot.current.id &&
        repair.document === canvas &&
        repair.projection === projection.current;
      const reconciled = baseline
        ? reconcileVisualPendingContent(content, baseline, projection.current.content, lagging)
        : content;
      return reconciled
        ? rebindVisualTypingContent(reconciled, projection.current.content, baseline)
        : null;
    },
  );

  // Recovered typing not yet written: a refusal parks it rather than dropping it.
  const recoveryUnpublished = useRef(false);
  /**
   * Typing the writer refused is taken back: the view returns to what the source holds, after
   * the transaction being filtered or applied, in the same task. Nothing stays unsaved on screen.
   */
  const refuseTyping = useStableCallback(() => {
    cancelTyping.current?.();
    cancelConversion.current?.();
    cancelTyping.current = cancelConversion.current = null;
    if (recoveryUnpublished.current) setRecovery(parkUninstalledTypingDraft(props.draftKey));
    recoveryUnpublished.current = false;
    const revert = () => {
      pendingTyping.current = null;
      pendingTypingEvents.current = [];
      queuedSourceHistory.current = [];
      accepted.current = null;
    };
    revert();
    discardOwnTyping();
    reportDraft("ordinary-text", false);
    setUnsynced(false);
    setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
    queueMicrotask(() => {
      const editor = editorRef.current;
      if (!editor || editor.isDestroyed || editor.view.composing) return;
      revert();
      installProjection(projection.current, true);
    });
  });
  const handleUpdate = useStableCallback(
    (
      doc: ProseMirrorNode,
      retainLiveText: boolean = false,
      queued?: LatexEditTracker | null,
    ): boolean => {
      if (applying.current) return true;
      const ranges = queued === undefined ? editRanges.current : queued;
      const expected = currentSource.current;
      const previousProjection = projection.current;
      const cached = accepted.current;
      if (cached?.doc === doc && cached.published) {
        accepted.current = null;
        return true;
      }
      let changed: LatexVisualDocumentChange | null;
      if (
        cached?.doc === doc &&
        !cached.published &&
        cached.expected === expected &&
        cached.snapshot.id === currentSnapshot.current.id
      )
        changed = cached.change;
      else {
        // What the editor changed is read on the whole document, before a pending empty
        // paragraph is left out of what is written.
        const content = retainLiveText
          ? pendingVisualContent(doc)
          : withoutLatexPendingParagraphs(
              latexEditedContent(ranges, doc, visualDocumentJson(doc)),
              doc,
            );
        changed = content
          ? applyDocumentChange.current(
              expected,
              projection.current,
              retainLiveText ? latexEditedContent(ranges, doc, content) : content,
              { origins: latexBlockOrigins(ranges, doc, projection.current.blocks.length) },
            )
          : null;
      }
      accepted.current = null;
      if (changed === null) {
        if (retainLiveText) {
          refuseTyping();
          return false;
        }
        setNotice(gt`That structure is source-only. Your LaTeX was not changed.`);
        installProjection(projection.current, true);
        return false;
      }
      if (!changed.edit.patches.length && !changed.edit.root?.patches.length) {
        installProjection(changed.projection, false);
        editRanges.current = latexEditsAccepted(doc);
        return true;
      }
      currentSource.current = changed.source;
      installProjection(changed.projection, false);
      // Recovery becomes a source checkpoint only after the file owner accepts it.
      pendingSourceEdit.current = {
        expected,
        snapshot: currentSnapshot.current,
        document: doc,
        previousProjection,
        change: changed,
      };
      reportDraft("source-publication", true);
      cancelSourcePublish.current?.();
      cancelSourcePublish.current = afterEditorPaint(() => flushSourceEditRef.current());
      setNotice(
        changed.materializedGenerator
          ? gt`The edited loop is now ordinary LaTeX. Its generated content can be edited independently.`
          : null,
      );
      return true;
    },
  );
  const handleUpdateRef = useRef(handleUpdate);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the editor update handler for plugins to call
  useLayoutEffect(() => {
    handleUpdateRef.current = handleUpdate;
  }, [handleUpdate]);

  const flushTyping = useStableCallback(() => {
    cancelConversion.current?.();
    cancelConversion.current = null;
    cancelTyping.current?.();
    cancelTyping.current = null;
    const doc = pendingTyping.current;
    if (!doc) return true;
    // Persistence and conversion are called after paint, or explicitly on exit.
    // Keep the immutable live document even if source conversion is rejected.
    const activeEditor = editorRef.current;
    if (activeEditor && !activeEditor.isDestroyed && activeEditor.view.composing) {
      retainOwnTyping(currentSource.current, doc);
      return false;
    }
    const base = pendingSourceEdit.current?.expected ?? currentSource.current;
    if (!flushSourceEditRef.current()) {
      retainOwnTyping(base, doc);
      reportDraft("ordinary-text", true);
      return false;
    }
    while (pendingTypingEvents.current.length) {
      const previous = pendingTypingEvents.current[0]!;
      if (
        !handleUpdateRef.current(previous.doc, true, previous.ranges) ||
        !flushSourceEditRef.current()
      ) {
        if (pendingTyping.current) {
          retainOwnTyping(base, doc);
          reportDraft("ordinary-text", true);
        }
        return false;
      }
      pendingTypingEvents.current.shift();
      // The source is now this document's: the later edits count from it.
      if (editRanges.current?.base === previous.doc && editRanges.current.doc === previous.doc)
        editRanges.current = previous.since;
    }
    if (!handleUpdateRef.current(doc, true) || !flushSourceEditRef.current()) {
      if (pendingTyping.current) {
        retainOwnTyping(base, doc);
        reportDraft("ordinary-text", true);
      }
      return false;
    }
    pendingTyping.current = null;
    recoveryUnpublished.current = false;
    reportDraft("ordinary-text", false);
    // Transfer recovery to the validated source before removing the raw draft.
    if (flushVisualDraft(props.draftKey)) discardOwnTyping(doc);
    else retainOwnTyping(base, doc);
    return true;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the typing flush callback for scheduled flushes to call
  useLayoutEffect(() => {
    flushTypingRef.current = flushTyping;
  }, [flushTyping]);

  const queueTyping = useStableCallback((doc: ProseMirrorNode) => {
    cancelConversion.current?.();
    cancelConversion.current = null;
    pendingTyping.current = doc;
    accepted.current = null;
    reportDraft("ordinary-text", true);
    cancelTyping.current = typingTask.cancel;
    typingTask.schedule(() => {
      cancelTyping.current = null;
      const finish = () => {
        if (!flushTypingRef.current()) return;
        const editor = editorRef.current;
        if (!editor || editor.isDestroyed || editor.view.composing || editor.state.doc !== doc)
          return;
        // Structured math is recognized after publication, using the existing
        // guarded structural transaction and document undo path.
        const { $from } = editor.state.selection;
        if (
          $from.parent.type.name !== "paragraph" ||
          !$from.parent.content.content.every((child) => child.isText)
        )
          return;
        const tex = parseStructuredMathEnvironment($from.parent.textContent);
        const math =
          tex === null
            ? null
            : editor.schema.nodes.latexDisplayMath?.create({ tex, wrapper: "bracket" });
        if (math)
          editor.view.dispatch(editor.state.tr.replaceWith($from.before(), $from.after(), math));
      };
      if (pendingTypingEvents.current.length) {
        finish();
        return;
      }
      if (typeof Worker === "undefined") {
        finish();
        return;
      }
      const editor = editorRef.current;
      if (!editor || editor.isDestroyed || editor.view.composing || !flushSourceEditRef.current())
        return;
      const expected = currentSource.current;
      const snapshot = currentSnapshot.current;
      const document = projection.current;
      const context = processingContext.current;
      // Recovery is durable before the asynchronous conversion starts. Only
      // this exact immutable document/source pair may accept its result.
      const content = pendingVisualContent(doc);
      if (!content) {
        retainOwnTyping(expected, doc);
        setUnsynced(true);
        setNotice(
          gt`Your writing is retained in the editor and its recovery copy. Its source changed before conversion.`,
        );
        return;
      }
      const convert = () => {
        // Recovery may finish after another keystroke, source adoption or
        // unmount. That snapshot stays recoverable but cannot start publication.
        if (
          editor.isDestroyed ||
          editor.state.doc !== doc ||
          pendingTyping.current !== doc ||
          currentSource.current !== expected ||
          currentSnapshot.current.id !== snapshot.id ||
          projection.current !== document ||
          processingContext.current !== context ||
          deferredSource.current ||
          editBlocked.current ||
          editor.view.composing
        )
          return;
        cancelConversion.current = processVisualDocument(
          {
            kind: "change",
            source: expected,
            snapshotId: snapshot.id,
            projection: document,
            content: latexEditedContent(editRanges.current, doc, content),
            origins: latexBlockOrigins(editRanges.current, doc, document.blocks.length),
            ...context,
          },
          (result) => {
            cancelConversion.current = null;
            if (
              editor.isDestroyed ||
              editor.view.composing ||
              editor.state.doc !== doc ||
              pendingTyping.current !== doc ||
              currentSource.current !== expected ||
              currentSnapshot.current.id !== snapshot.id ||
              projection.current !== document ||
              processingContext.current !== context ||
              deferredSource.current ||
              editBlocked.current
            )
              return;
            // The writer refused it: the main thread's check takes it back, as for every edit.
            if (result?.kind === "change" && result.snapshotId === snapshot.id && !result.change) {
              finish();
              if (result.notices.length) setNotice(result.notices.join(" "));
              return;
            }
            if (
              result?.kind !== "change" ||
              result.snapshotId !== snapshot.id ||
              result.change === null
            ) {
              setNotice(
                result?.kind === "change" && result.notices.length
                  ? result.notices.join(" ")
                  : gt`Your writing is retained in the editor and its recovery copy. Visual could not synchronize it yet.`,
              );
              return;
            }
            accepted.current = {
              doc,
              expected,
              snapshot,
              change: restoredBytes.restore(document, result.change, projectAccepted)!,
            };
            finish();
          },
          // Superseded typing cannot publish, but its bounded worker job can
          // finish without repeatedly loading the parser and dropping its caches.
          { keepWorkerOnCancel: true },
        );
      };
      void typingJournal.checkpoint(expected, doc).then((stored) => {
        if (!stored) retainOwnTyping(expected, doc);
        convert();
      });
    });
  });

  const workspaceContext: LatexVisualWorkspace = {
    draftKey: props.draftKey,
    environmentId: props.environmentId ?? null,
    cwd: props.cwd ?? null,
    relativePath: props.relativePath ?? null,
  };
  const richPreviewExtension = LatexRichPreview.configure({
    draftKey: props.draftKey,
    environmentId: props.environmentId ?? null,
    cwd: props.cwd ?? null,
    relativePath: props.relativePath ?? null,
  });

  // The editor's plugins outlive renders; they read through these stable functions.
  const readCompletionContext = useStableCallback(() => completionContext.current);
  const structuredSelectionSource = useStableCallback((node: ProseMirrorNode) => {
    const block = projection.current.blocks.find((block) => block.id === node.attrs.sourceId);
    return block?.node.type === "paragraph" &&
      latexVisualNodeSignature(block.node) === latexVisualNodeSignature(node.toJSON())
      ? block.source
      : null;
  });
  // Whole blocks copy as the exact source they were read from; anything else is serialized.
  const copiedSource = useStableCallback(
    (content: Slice, view: EditorView) =>
      latexSelectedBlocksSource(
        view.state.doc,
        view.state.selection.from,
        view.state.selection.to,
        projection.current,
        currentSource.current,
      ) ?? latexSelectionClipboard(content),
  );
  const syncZoomLayout = useStableCallback(() => syncZoomFrameRef.current());
  const guardSourceAppend = useStableCallback(
    (transactions: readonly Transaction[], previousState: EditorState, nextState: EditorState) => {
      if (!transactions.some((transaction) => transaction.docChanged)) return null;
      if (transactions.some(isLatexVisualLoading)) return null;
      const repair = acceptedProjectionRepair.current;
      if (
        repair?.snapshotId === currentSnapshot.current.id &&
        repair.document === nextState.doc &&
        !editorRef.current?.view.composing
      ) {
        acceptedProjectionRepair.current = null;
        const shown = withLatexPendingParagraphs(
          repair.projection,
          nextState.doc,
          repair.projection,
        );
        const transaction = latexProjectionTransaction(
          nextState,
          shown === repair.projection.content
            ? repair.projection
            : { ...repair.projection, content: shown },
          true,
        );
        if (transaction)
          return keepLatexPendingShown(transaction, shown).setMeta(
            "scientLatexAcceptedProjection",
            repair.snapshotId,
          );
      }
      if (ordinaryDocuments.current.has(nextState.doc)) {
        // Conversion may coalesce typing, never separate native PM
        // undo events. Settle the previous event before this one is queued.
        if (
          pendingTyping.current &&
          pendingTyping.current !== nextState.doc &&
          undoDepth(previousState) !== undoDepth(nextState)
        ) {
          const previous = pendingTyping.current;
          if (
            !flushTypingRef.current() &&
            pendingTyping.current === previous &&
            pendingTypingEvents.current.at(-1)?.doc !== previous
          )
            pendingTypingEvents.current.push(
              latexEditsQueued(pendingTypingEvents.current, editRanges.current, previous),
            );
        }
        return null;
      }
      const { $from } = nextState.selection;
      if ($from.parent.type.name !== "paragraph") return null;
      if (!$from.parent.content.content.every((child) => child.isText)) return null;
      const tex = parseStructuredMathEnvironment($from.parent.textContent);
      if (tex === null) return null;
      const from = $from.before();
      const to = $from.after();
      const math = nextState.schema.nodes.latexDisplayMath?.create({
        tex,
        wrapper: "bracket",
      });
      return math ? nextState.tr.replaceWith(from, to, math) : null;
    },
  );
  // A piece cut, deleted or dragged whole moves its own source bytes and nothing else. Typing
  // at its two ends, and at the drop, tells where those are in the source.
  const lastCut = useRef<LatexCutPlace | null>(null);
  // Whole list items travel as their own bytes; set below, where source commits are defined.
  const carryItems = useRef<
    (removed: LatexCarriedItems | null, put: LatexItemsPut | null) => boolean | null
  >(() => null);
  const selectedItems = (state: EditorState) =>
    latexSelectedItems(state.doc, state.selection, projection.current, currentSource.current);
  // Across an item's edge, what is not whole items or whole blocks copies and drags as text.
  const copiedSlice = useStableCallback((content: Slice, view: EditorView) =>
    selectedItems(view.state) ||
    latexSelectedBlocksSource(
      view.state.doc,
      view.state.selection.from,
      view.state.selection.to,
      projection.current,
      currentSource.current,
    ) !== null
      ? content
      : latexItemEdgesAsText(content, view.state.selection),
  );
  const carryPiece = useStableCallback((transaction: Transaction, state: EditorState) => {
    const piece = latexCarriedPiece(transaction);
    if (!piece) return undefined;
    const { from, to, at } = LATEX_PIECE_MARKERS;
    const places = [
      { position: piece.from, marker: from },
      { position: piece.to, marker: to },
      ...(piece.at === null ? [] : [{ position: piece.at, marker: at }]),
    ];
    // The piece's two ends are typed inside its own marks; the drop takes the marks there.
    const { marks } = state.doc.nodeAt(piece.from)!;
    const typed = places.map(({ position, marker }) => {
      const tr = state.tr;
      if (marker === at) tr.insertText(marker, position);
      else tr.insert(position, state.schema.text(marker, marks));
      const content = pendingVisualContent(tr.doc, state.doc);
      const tracked = latexEditsAfter(editRanges.current, [tr]);
      const change =
        content &&
        applyDocumentChange.current(currentSource.current, projection.current, content, {
          origins: latexBlockOrigins(tracked, tr.doc, projection.current.blocks.length),
        });
      return change ? change.edit : null;
    });
    const raw = String(state.doc.nodeAt(piece.from)!.attrs.raw ?? "");
    const edit = latexCarriedPieceEdit(
      currentSource.current,
      raw,
      typed,
      currentSetupSource.current,
    );
    lastCut.current =
      edit && transaction.getMeta("uiEvent") === "cut"
        ? {
            source: applyDocumentSourcePatches(edit.source, edit.patches),
            offset: edit.patches[0]!.start,
            removed: edit.patches[0]!.expected ?? "",
          }
        : null;
    return edit;
  });
  const guardSourceFilter = useStableCallback((transaction: Transaction, state: EditorState) => {
    latexPendingMarksAfter(transaction);
    if (transaction.docChanged && isHistoryTransaction(transaction)) restoredBytes.forget();
    if (isLatexVisualLoading(transaction)) return true;
    if (transaction.getMeta("scientLatexAcceptedProjection") === currentSnapshot.current.id)
      return true;
    if (!transaction.docChanged || applying.current) return true;
    if (editBlocked.current) {
      refusedChanges.current++;
      setNotice(
        (previous) =>
          previous ??
          gt`Editing is paused. Resolve the document's save or recovery status, then retry.`,
      );
      return false;
    }
    const sourceSteps = transaction.steps.filter(
      (step): step is LatexSourceStep => step instanceof LatexSourceStep,
    );
    if (
      !sourceSteps.length &&
      !deferredSource.current &&
      isSourceOwnedTyping(
        transaction,
        (index) => projectedBlockAt(transaction.before, index)?.editable === true,
      )
    ) {
      const history: LatexSourceHistory = { edit: null, inverse: null };
      transaction.step(new LatexSourceStep(0, 0, Slice.empty, history));
      sourceHistory.current.set(transaction.doc, history);
      queuedSourceHistory.current.push(history);
      ordinaryDocuments.current.add(transaction.doc);
      return true;
    }
    // Resetting an emptied block after unpublished typing (Tiptap clearing a selected document) is published with it.
    const typing = sourceHistory.current.get(transaction.before);
    if (
      typing &&
      ordinaryDocuments.current.has(transaction.before) &&
      isLatexEmptyBlockRemark(transaction)
    ) {
      sourceHistory.current.set(transaction.doc, typing);
      ordinaryDocuments.current.add(transaction.doc);
      return true;
    }
    // Settle pending typing before validating a structural command.
    if (!flushTypingRef.current() || !flushSourceEditRef.current()) {
      refusedChanges.current++;
      setNotice(
        (previous) =>
          previous ??
          gt`Finish the pending text edit before saving this formula. Your input is kept here.`,
      );
      return false;
    }
    const expected = currentSource.current;
    const snapshot = currentSnapshot.current;
    const edits = sourceSteps.flatMap((step) => (step.edit ? [step.edit] : []));
    const nativeEdit = edits.length ? composeLatexSourceEdits(expected, edits) : null;
    // History and whole-source edits already carry checked source patches.
    const items = edits.length
      ? undefined
      : latexItemOpenersKept({
          projection: projection.current,
          transaction,
          pendingRepair: acceptedProjectionRepair.current?.document === transaction.before,
        });
    if (items === false) {
      refusedChanges.current++;
      if (!quietAdmission.current)
        setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
      return false;
    }
    const carried = edits.length ? undefined : carryPiece(transaction, state);
    const content =
      edits.length || carried !== undefined
        ? null
        : pendingVisualContent(transaction.doc, transaction.before);
    // Counted from the accepted document, so its blocks are the projection's.
    const tracked = content ? latexEditsAfter(editRanges.current, [transaction]) : null;
    const change =
      sourceSteps.length && edits.length
        ? nativeEdit && !nativeEdit.physical?.length
          ? explicitSourceChange.current(
              nativeEdit,
              withoutLatexPendingParagraphs(visualDocumentJson(transaction.doc), transaction.doc),
            )
          : null
        : content
          ? applyDocumentChange.current(
              expected,
              projection.current,
              latexEditedContent(tracked, transaction.doc, content),
              {
                pasted: ["paste", "drop"].includes(transaction.getMeta("uiEvent")),
                origins: latexBlockOrigins(
                  tracked,
                  transaction.doc,
                  projection.current.blocks.length,
                ),
                ...(items ? { items } : {}),
              },
            )
          : null;
    const edit = nativeEdit ?? carried ?? change?.edit;
    if (
      edit &&
      !edit.patches.length &&
      !edit.root?.patches.length &&
      !edit.physical?.length &&
      change
    ) {
      accepted.current = { doc: transaction.doc, published: true };
      installProjection(change.projection, false);
      editRanges.current = latexEditsAccepted(transaction.doc);
      return true;
    }
    // Distinguish a conversion refusal from a valid edit the source owner cannot yet accept.
    if (!edit) transaction.setMeta("latexWriterRefused", true);
    const outcome = edit ? acceptSourceEdit(edit, snapshot) : null;
    const supported = outcome?.accepted === true;
    if (outcome?.accepted && edit) {
      let history = sourceSteps[0]?.history;
      if (history) {
        for (const step of sourceSteps) {
          step.history.edit = null;
          step.history.inverse = null;
        }
        if (sourceSteps[0]!.reversed) {
          history.inverse = edit;
          history.edit = outcome.inverseEdit;
        } else {
          history.edit = edit;
          history.inverse = outcome.inverseEdit;
        }
      } else {
        history = { edit, inverse: outcome.inverseEdit };
        transaction.step(new LatexSourceStep(0, 0, Slice.empty, history));
      }
      accepted.current = { doc: transaction.doc, published: true };
      adoptAcceptedProjection(
        change,
        outcome,
        transaction.doc,
        snapshot,
        nativeEdit?.physical?.[0]?.documentId,
      );
      checkpointSource(outcome.snapshot);
      setUnsynced(false);
      setNotice(change?.materializedGenerator ? gt`The edited loop is now ordinary LaTeX.` : null);
    } else refusedChanges.current++;
    if (!supported && !quietAdmission.current)
      setNotice(
        (previous) =>
          previous ??
          (outcome && !outcome.accepted
            ? outcome.reason
            : gt`This edit is unavailable in Visual. Edit this part in Source.`),
      );
    return supported;
  });

  // Set once the block formatting it uses is defined, below.
  const typingShortcutHost = useRef<LatexTypingShortcutHost | null>(null);
  const readTypingShortcutHost = useStableCallback(() => typingShortcutHost.current);

  const guardedExtensions = [
    ...baseExtensions.map((extension) =>
      extension.name === "latexInlineMath" || extension.name === "latexDisplayMath"
        ? extension.configure({ readingContext: readCompletionContext })
        : extension,
    ),
    LatexProseCompletion.configure({ context: readCompletionContext }),
    LatexStructuredSelection.configure({ source: structuredSelectionSource }),
    LatexVisualSearch,
    LatexInputPriority,
    LatexFocusNow,
    LatexPageMarkers,
    LatexPagedPresentation.configure({ source: readSetupSource, screenPage: readScreenPage }),
    Extension.create({
      name: "latexBlockNeighbours",
      addProseMirrorPlugins: () => [latexBlockNeighbours()],
    }),
    LatexReadingAnchor.configure({ syncLayout: syncZoomLayout }),
    richPreviewExtension,
    Extension.create({
      name: "latexEquationReferences",
      addProseMirrorPlugins: () => [
        latexEquationReferences(
          readSetupSource,
          readCompiledBibliography,
          loadingReferences,
          readProjectIncomplete,
        ),
      ],
    }),
    LatexFootnotes,
    LatexColumnBreaks,
    Extension.create({
      name: "latexImageUploads",
      addProseMirrorPlugins: () => [latexImageUploads()],
    }),
    Extension.create({
      name: "latexGuidance",
      addProseMirrorPlugins: () => [latexGuidancePlaceholders(readProjection)],
    }),
    Extension.create({
      name: "latexTypingShortcuts",
      addProseMirrorPlugins: () => [latexTypingShortcutPlugin(readTypingShortcutHost)],
    }),
    Extension.create({
      name: "latexCaretBlock",
      addProseMirrorPlugins: () => [latexCaretBlockPlugin()],
    }),
    Extension.create({
      name: "latexSourceGuard",
      addProseMirrorPlugins: () => [
        new Plugin({ appendTransaction: guardSourceAppend }),
        // ProseMirror skips a plugin's own filter for transactions it
        // appends. Keep recognition separate so its edits are guarded too.
        new Plugin({ filterTransaction: guardSourceFilter }),
      ],
    }),
  ];

  const handleImageTransfer = (view: EditorView, data: DataTransfer | null, position?: number) => {
    if (!data || !view.editable) return false;
    // While the document loads or is read-only, nothing is added, not even a
    // file in the project.
    if (editBlocked.current) return true;
    const files = data.files.length
      ? [...data.files]
      : [...data.items].flatMap((item) => {
          const file = item.kind === "file" ? item.getAsFile() : null;
          return file ? [file] : [];
        });
    const images = files.filter(
      (file) => file.type.startsWith("image/") || /\.(?:png|jpe?g)$/iu.test(file.name),
    );
    if (!images.length) return false;
    if (images.length !== 1) {
      setNotice(gt`Add one image at a time.`);
      return true;
    }
    const { environmentId, cwd, documentPath } = imageContext.current;
    if (!environmentId || !cwd || !documentPath) {
      setNotice(gt`Open a LaTeX document in a project before adding an image.`);
      return true;
    }
    const file = images[0]!;
    const selection =
      position === undefined
        ? view.state.selection
        : Selection.near(
            view.state.doc.resolve(Math.max(0, Math.min(position, view.state.doc.content.size))),
          );
    const id = `latex-image-${++imageUploadSequence.current}`;
    view.dispatch(
      addLatexImageUpload(view.state.tr, id, selection.getBookmark()).setMeta(
        "addToHistory",
        false,
      ),
    );
    setNotice({ kind: "image-upload", id });
    void uploadLatexImage(environmentId, { cwd, documentRelativePath: documentPath, file }).then(
      (uploaded) => {
        const current = editorRef.current;
        if (!current || current.isDestroyed || current.view !== view) return;
        const bookmark = latexImageUploadBookmark(view.state, id);
        if (!bookmark) return;
        refreshProjectEntriesQuery(environmentId, cwd);
        const source = latexFigureSource({
          documentPath,
          assetPath: uploaded.relativePath,
          source: currentSource.current,
        });
        const figure = projectLatexVisualDocument(source).content.content?.[0];
        view.dispatch(removeLatexImageUpload(view.state.tr, id).setMeta("addToHistory", false));
        if (!figure) {
          setNotice(
            gt`Image saved as ${{ path: uploaded.relativePath }}, but the figure could not be inserted.`,
          );
          return;
        }
        view.dispatch(view.state.tr.setSelection(bookmark.resolve(view.state.doc)));
        const before = current.state.doc;
        const inserted = current.chain().focus().insertContent(figure).run();
        if (!inserted || current.state.doc === before)
          setNotice(
            gt`Image saved as ${{ path: uploaded.relativePath }}, but the figure could not be inserted.`,
          );
        else
          setNotice((previous) =>
            previous !== null && typeof previous !== "string" && previous.id === id
              ? null
              : previous,
          );
      },
      () => {
        const current = editorRef.current;
        if (current?.view === view)
          view.dispatch(removeLatexImageUpload(view.state.tr, id).setMeta("addToHistory", false));
        setNotice(gt`Could not add the image. Use a PNG or JPEG under 20 MB.`);
      },
    );
    return true;
  };

  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    extensions: guardedExtensions,
    enableInputRules: false,
    enablePasteRules: false,
    content: openingPlan.content,
    editable: !surfaceReadOnly,
    editorProps: {
      handleClickOn: handleLatexObjectClick,
      handleKeyPress: (view, event) => {
        // At a gap ProseMirror uses fromCharCode(charCode), which keeps only the
        // high surrogate. Use the complete character the browser supplied.
        if (
          !(view.state.selection instanceof GapCursor) ||
          !/^[\u{10000}-\u{10ffff}]$/u.test(event.key)
        )
          return false;
        view.dispatch(view.state.tr.insertText(event.key).scrollIntoView());
        return true;
      },
      clipboardTextSerializer: copiedSource,
      transformCopied: copiedSlice,
      handleDOMEvents: {
        beforeinput: (_view, event) => {
          if (!loadingPlan.current) return false;
          event.preventDefault();
          return true;
        },
        copy: (view, event) => {
          const items = selectedItems(view.state);
          if (items && event instanceof ClipboardEvent && event.clipboardData) {
            latexWriteItems(event.clipboardData, currentSource.current, items);
            event.preventDefault();
            return true;
          }
          const selection = view.state.selection;
          if (!(event instanceof ClipboardEvent)) return false;
          // Visual's own copy is marked as such; HTML without the mark is another editor's.
          const copyOwn = (copy: ClipboardEvent) => {
            if (!copy.clipboardData || !latexWriteVisualCopy(view, copy.clipboardData))
              return false;
            copy.preventDefault();
            return true;
          };
          const node = selection instanceof NodeSelection ? selection.node : null;
          const display = node?.type.name === "latexDisplayMath";
          if (!node || (!display && node.type.name !== "latexInlineMath")) return copyOwn(event);
          if (!event.clipboardData) return false;
          const source = latexMathNodeSource(node.attrs, display);
          event.clipboardData.setData("text/plain", source);
          event.clipboardData.setData("application/x-latex", source);
          event.preventDefault();
          return true;
        },
        cut: (view, event) => {
          const items = selectedItems(view.state);
          if (items && event instanceof ClipboardEvent && event.clipboardData) {
            latexWriteItems(event.clipboardData, currentSource.current, items);
            event.preventDefault();
            carryItems.current(items, null);
            return true;
          }
          const { selection } = view.state;
          if (latexSelectionHoldsProtectedSource(selection.content())) {
            event.preventDefault();
            setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
            return true;
          }
          if (!(event instanceof ClipboardEvent) || !event.clipboardData) return false;
          if (!view.editable || !latexWriteVisualCopy(view, event.clipboardData)) return false;
          event.preventDefault();
          if (latexCutMovesOpener(selection)) {
            setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
            return true;
          }
          view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta("uiEvent", "cut"));
          return true;
        },
        compositionend: () => {
          const doc = pendingTyping.current;
          if (doc) queueTyping(doc);
          return false;
        },
        dragover: (_view, event) => {
          if (!(event instanceof DragEvent) || !event.dataTransfer?.types.includes("Files"))
            return false;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          return true;
        },
      },
      // A link from another app keeps its address.
      transformPastedHTML: latexAdmittedHtml,
      handlePaste(view, event, slice) {
        if (!view.editable) return false;
        // Whole items go between items of a list of their kind.
        const opener = event.clipboardData?.getData(LATEX_ITEMS_CLIPBOARD);
        const bytes = event.clipboardData?.getData("application/x-latex");
        const position = view.state.selection.from;
        if (opener && bytes && carryItems.current(null, { position, bytes, opener }) !== null) {
          event.preventDefault();
          return true;
        }
        if (latexCutMovesOpener(view.state.selection)) {
          event.preventDefault();
          setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
          return true;
        }
        const html = event.clipboardData?.getData("text/html") ?? "";
        // A table goes where Insert › Table puts one, with the text around it; it wins over an
        // image of itself. Another editor's copy of a table is a table too.
        const { $from } = view.state.selection;
        const tables = latexPastedTables(
          view,
          event.clipboardData,
          $from.parent.type.name === "paragraph" &&
            ["doc", "listItem"].includes($from.node(-1).type.name),
        );
        if (tables === "refused") {
          event.preventDefault();
          setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
          return true;
        }
        if (tables) {
          event.preventDefault();
          view.dispatch(
            view.state.tr
              .replaceSelection(tables)
              .scrollIntoView()
              .setMeta("paste", true)
              .setMeta("uiEvent", "paste"),
          );
          return true;
        }
        if (handleImageTransfer(view, event.clipboardData)) {
          event.preventDefault();
          return true;
        }
        // Over a wrapper's text, a paste is typing; what would split the wrapper is refused.
        const entered = pasteInsideLatexWrapper(view, event, slice);
        if (entered === "refused")
          setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
        if (entered !== "none") return true;
        const editor = editorRef.current;
        const payload =
          event.clipboardData?.getData("text/plain") ||
          event.clipboardData?.getData("application/x-latex");
        const source = payload?.trim();
        if (!payload || !source) return false;
        // Spaces around the pasted text are text: joining the caret's text, they stay.
        const spaces = [/^[\t ]*/u.exec(payload)![0], /[\t ]*$/u.exec(payload)![0]] as const;
        const edges = spaces.map((space) => (space ? [{ type: "text", text: space }] : []));
        if (!editor) return false;
        // Neither LaTeX nor a copy from Visual: text from elsewhere.
        const plainText =
          !event.clipboardData?.getData("application/x-latex") && !latexVisualCopyHtml(html);
        const pasted = latexMathClipboardSource(source);
        if (!pasted) {
          const blocks = latexClipboardContent(source, currentSetupSource.current, plainText);
          // One pasted paragraph joins the text at the caret instead of splitting it.
          const inserted = (pastedBlocks: JSONContent[]) => {
            const paragraph = pastedBlocks.length === 1 ? pastedBlocks[0]! : null;
            return paragraph?.type === "paragraph" &&
              Object.values(paragraph.attrs ?? {}).every((value) => value == null) &&
              view.state.selection.$from.parent.isTextblock
              ? [...edges[0]!, ...(paragraph.content ?? []), ...edges[1]!]
              : pastedBlocks;
          };
          if (blocks === "source") {
            event.preventDefault();
            // Supported LaTeX Visual would respell keeps the bytes that were copied.
            const exact = latexClipboardBlocks(source, currentSetupSource.current);
            const nodes = Array.isArray(exact) ? inserted(exact) : null;
            const bytes = nodes === exact ? source : `${spaces[0]}${source}${spaces[1]}`;
            if (!nodes || !pasteExactRef.current(bytes, nodes))
              setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
            return true;
          }
          if (!blocks?.length) {
            // Parsing another app's HTML drops the spaces at either end.
            if (!plainText || !html || !edges.some((edge) => edge.length)) return false;
            event.preventDefault();
            view.dispatch(
              view.state.tr
                .replaceSelection(latexPastedSliceWithSpaces(slice, spaces[0], spaces[1]))
                .scrollIntoView()
                .setMeta("paste", true)
                .setMeta("uiEvent", "paste"),
            );
            return true;
          }
          event.preventDefault();
          return editor.chain().focus().insertContent(inserted(blocks)).run();
        }
        event.preventDefault();
        if (!pasted.display && edges.some((edge) => edge.length))
          return editor
            .chain()
            .focus()
            .insertContent([
              ...edges[0]!,
              { type: "latexInlineMath", attrs: pasted.attributes },
              ...edges[1]!,
            ])
            .run();
        return insertVisualMath(editor, pasted.display, pasted.attributes.tex, pasted.attributes);
      },
      handleDrop(view, event, slice, moved) {
        const items = view.dragging && view.editable ? selectedItems(view.state) : null;
        const dropAt = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        if (items && dropAt !== undefined) {
          const bytes = currentSource.current.slice(items.from, items.to);
          const put = { position: dropAt, bytes, opener: items.opener };
          if (carryItems.current(moved ? items : null, put) !== null) {
            event.preventDefault();
            return true;
          }
        }
        if (moved && view.dragging && latexCutMovesOpener(view.state.selection)) {
          event.preventDefault();
          setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
          return true;
        }
        if (!moved && view.editable && !view.dragging) {
          const entered = pasteInsideLatexWrapper(view, event, slice);
          if (entered === "refused")
            setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
          if (entered !== "none") return true;
        }
        if (!view.editable || !event.dataTransfer?.types.includes("Files")) return false;
        const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        const handled = handleImageTransfer(view, event.dataTransfer, position);
        event.preventDefault();
        if (!handled) setNotice(gt`Drop a PNG or JPEG image into the document.`);
        return true;
      },
      handleKeyDown(view, event) {
        if (event.isComposing || view.composing || !view.editable) return false;
        // Escape anywhere in the document cancels an open source box, as it does in its field.
        if (event.key === "Escape" && closeRawDraft.current) {
          event.preventDefault();
          closeRawDraft.current();
          return true;
        }
        // Whole selected items go with their openers.
        const items =
          (event.key === "Backspace" || event.key === "Delete") && selectedItems(view.state);
        if (items && carryItems.current(items, null) !== null) {
          event.preventDefault();
          return true;
        }
        // A selected source box: the keys do what its Delete button does. A held key does not.
        const { selection } = view.state;
        if (
          (event.key === "Backspace" || event.key === "Delete") &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !selection.empty &&
          selection.$from.nodeAfter?.type.name === "latexInlineCommand" &&
          selection.to === selection.from + selection.$from.nodeAfter.nodeSize
        ) {
          event.preventDefault();
          if (!event.repeat)
            view.dispatch(
              view.state.tr.deleteSelection().scrollIntoView().setMeta("uiEvent", "delete"),
            );
          return true;
        }
        if (
          (event.key === "Backspace" || event.key === "Delete") &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          selection instanceof NodeSelection &&
          (selection.node.type.name === "latexRawBlock" || isLatexSmallPiece(selection.node))
        ) {
          event.preventDefault();
          if (!event.repeat)
            removeRawBlock.current(selection.from, String(selection.node.attrs.raw));
          return true;
        }
        if (
          event.key === "/" &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          view.state.selection.empty &&
          view.state.selection.$from.parent.type.name === "paragraph" &&
          view.state.selection.$from.parent.content.size === 0
        ) {
          event.preventDefault();
          setInsertOpen(true);
          return true;
        }
        return false;
      },
      attributes: {
        class: "scient-latex-visual-document",
        "aria-label": gt`Visual LaTeX document editor`,
      },
    },
    onCreate: ({ editor: created }) => {
      // Tiptap finishes mounting before selecting the first editable paragraph.
      // Doing this in a React effect is too early: mount can reset it to the title.
      const editor = created;
      const { selection, doc } = editor.state;
      if (!(selection instanceof NodeSelection) && selection.$from.parent.isTextblock) return;
      let target: number | null = null;
      doc.descendants((node, position) => {
        if (target !== null) return false;
        if (node.isTextblock && node.type.name === "paragraph") target = position + 1;
        return target === null;
      });
      if (target === null) return;
      editor.view.dispatch(
        editor.state.tr
          .setSelection(TextSelection.create(editor.state.doc, target))
          .setMeta("addToHistory", false),
      );
    },
    onUpdate: ({ editor: updated }) => {
      const doc = updated.state.doc;
      if (ordinaryDocuments.current.has(doc)) queueTyping(doc);
      else handleUpdateRef.current(doc);
    },
    onSelectionUpdate: ({ transaction }) => {
      if (transaction.getMeta("uiEvent") !== "cut") lastCut.current = null;
    },
    onTransaction: ({ transaction, appendedTransactions, editor: updated }) => {
      trackLatexFieldHistory(transaction, updated.state.doc);
      // The accepted source's own metadata repair is part of the published edit.
      // Replaying the repaired caption can insert its surviving whitespace twice.
      const repair = appendedTransactions.at(-1);
      if (
        accepted.current?.published &&
        repair?.before === accepted.current.doc &&
        repair.getMeta("scientLatexAcceptedProjection") === currentSnapshot.current.id
      ) {
        accepted.current.doc = repair.doc;
        editRanges.current = latexEditsAccepted(repair.doc);
      } else {
        // Loading builds the accepted projection.
        editRanges.current = isLatexVisualLoading(transaction)
          ? latexEditsAccepted(updated.state.doc)
          : latexEditsAfter(editRanges.current, [transaction, ...appendedTransactions]);
      }
      if (pendingTypingEvents.current.length)
        pendingTypingEvents.current = latexQueuedEditsAfter(pendingTypingEvents.current, [
          transaction,
          ...appendedTransactions,
        ]);
      if (isLatexVisualLoading(transaction)) return;
      // Setup-only steps can leave the projected body equal. Tiptap omits
      // onUpdate for those transactions, but their source and undo still belong
      // to the document's normal publication path.
      if (
        transaction.steps.some((step) => step instanceof LatexSourceStep) &&
        transaction.doc.eq(transaction.before)
      )
        handleUpdateRef.current(updated.state.doc);
      if (
        (transaction.docChanged || transaction.selectionSet || transaction.storedMarksSet) &&
        !ordinaryDocuments.current.has(updated.state.doc) &&
        !cancelToolbarRefresh.current
      )
        cancelToolbarRefresh.current = afterEditorPaint(() => {
          cancelToolbarRefresh.current = null;
          refreshToolbar((value) => value + 1);
        });
    },
  });

  const reportReadyOpen = useEffectEvent(() => {
    props.onOpenResult?.({
      outcome: projection.current.rawBlocks > 0 ? "source-only-content" : "editable",
    });
  });
  const observingOpen = props.onOpenResult !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the visible opening once its editor has finished loading
  useEffect(() => {
    if (observingOpen && editor && !editor.isDestroyed && !readOnly) reportReadyOpen();
  }, [observingOpen, editor, readOnly]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the editor instance for callbacks to use
  useLayoutEffect(() => {
    editorRef.current = editor;
  }, [editor]);
  // A new document setup re-reads the math in place.
  const refreshReadingContext = useEffectEvent((..._changes: readonly unknown[]) => {
    if (editor && !editor.isDestroyed) refreshMathReadingContext(editor);
  });
  // A context refresh cancels staged math admission; only a preamble change needs one.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the math reading context in the editor when the setup source changes
  useLayoutEffect(() => refreshReadingContext(editor, mathSetupSource), [editor, mathSetupSource]);
  const guidancePluginFactory = useRef(latexGuidancePlaceholders);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-registers the guidance plugin on the live editor when its factory changes
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    // A renderer hot update keeps the existing editor and its original plugins.
    if (
      guidancePluginFactory.current !== latexGuidancePlaceholders ||
      !hasLatexGuidance(editor.state)
    ) {
      // By name: a hot update makes a new key, and the old plugin keeps the old one.
      editor.unregisterPlugin("scientLatexGuidance");
      editor.registerPlugin(latexGuidancePlaceholders(readProjection));
      guidancePluginFactory.current = latexGuidancePlaceholders;
    }
  }, [editor, readProjection]);
  const referencePluginFactory = useRef(latexEquationReferences);
  // A new setup or compiled bibliography renumbers references.
  const refreshEquationReferences = useEffectEvent((..._changes: readonly unknown[]) => {
    if (!editor || editor.isDestroyed) return;
    // A renderer hot update keeps the existing editor and its original plugins.
    if (
      referencePluginFactory.current !== latexEquationReferences ||
      latexEquationReferencesKey.getState(editor.state)?.defaultProofEnd === undefined ||
      !latexEquationReferencesKey.getState(editor.state)?.tables ||
      !latexEquationReferencesKey.getState(editor.state)?.figures ||
      !latexEquationReferencesKey.getState(editor.state)?.contents ||
      !latexEquationReferencesKey.getState(editor.state)?.headings
    ) {
      editor.unregisterPlugin("latexEquationReferences");
      editor.registerPlugin(
        latexEquationReferences(readSetupSource, readCompiledBibliography, loadingReferences),
      );
      referencePluginFactory.current = latexEquationReferences;
    }
    editor.view.dispatch(editor.state.tr.setMeta(latexEquationReferencesKey, true));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes equation references in the editor when the setup source or bibliography changes
  useLayoutEffect(
    () =>
      refreshEquationReferences(
        editor,
        props.sourceSnapshot.setupSource,
        props.compiledBibliography,
      ),
    [editor, props.sourceSnapshot.setupSource, props.compiledBibliography],
  );
  // Replace all writes each text block to the source before it edits the next.
  const commitTyping = useStableCallback(
    () => flushTypingRef.current() && flushSourceEditRef.current(),
  );
  const find = useLatexVisualSearch(editor, !readOnly, commitTyping);
  // Search is a field in the reader controls; the full find and replace bar
  // opens from their More menu.
  const [searchFocus, setSearchFocus] = useState(0);
  const findSnapshot = find.snapshot;
  const findController = find.controller;
  const headerSearch: ReaderSearch = {
    query: findSnapshot.findQuery,
    current: findSnapshot.findMatchCount > 0 ? findSnapshot.findActiveIndex + 1 : 0,
    total: findSnapshot.findMatchCount,
    notFound: findSnapshot.findQuery !== "" && findSnapshot.findMatchCount === 0,
    focusRequest: searchFocus,
    onQuery: (query) =>
      findController.configureFind({
        query,
        caseSensitive: findSnapshot.findCaseSensitive,
        wholeWord: findSnapshot.findWholeWord,
      }),
    onNavigate: (backwards) => findController.navigateFind(backwards ? -1 : 1),
    onClear: () =>
      find.open
        ? find.close()
        : findController.configureFind({ query: "", caseSensitive: false, wholeWord: false }),
    onLeave: () => editor?.commands.focus(undefined, { scrollIntoView: false }),
  };
  // Whether Visual would write `doc` as an edit of the document: its plan, without writing it.
  const plans = (doc: ProseMirrorNode) =>
    applyLatexVisualDocumentChange(
      currentSource.current,
      projection.current,
      visualDocumentJson(doc),
      {
        rootSource: currentSnapshot.current.rootSource ?? null,
        setupSource: currentSetupSource.current,
        allowRootUpdates: props.canEditRoot === true,
      },
    ) !== null;
  const textStyle = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      value: current?.isActive("heading")
        ? String(current.getAttributes("heading").level)
        : current?.isActive("blockquote")
          ? "quote"
          : "paragraph",
      numbered: current?.isActive("heading")
        ? current.getAttributes("heading").unnumbered !== true
        : null,
      // The numbering switch for the selected heading, as its plan allows.
      switchable: (() => {
        const $from = current?.state.selection.$from;
        const heading = $from?.parent;
        if (!current || !$from || heading?.type.name !== "heading") return true;
        if (!currentSource.current.includes("\\label")) return true;
        const unnumbered = heading.attrs.unnumbered !== true;
        return plans(
          current.state.tr.setNodeMarkup($from.before(), undefined, {
            ...heading.attrs,
            unnumbered,
          }).doc,
        );
      })(),
    }),
  });

  // Read on every transaction: typing changes what Undo can do without rendering the toolbar.
  const historyState = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      undo: current?.can().undo() ?? false,
      redo: current?.can().redo() ?? false,
    }),
  });
  const listState = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      if (!current) return current;
      // A list change can move a label only in a list that holds one: there its plan decides.
      const block = current.state.doc.maybeChild(current.state.selection.$from.index(0));
      const labelled = projection.current.blocks
        .find((entry) => entry.id === block?.attrs.sourceId)
        ?.source.includes("\\label");
      const check = labelled ? plans : false;
      return {
        type: selectedLatexListType(current.state),
        available: {
          bulletList: changeLatexList(current, "bulletList", check),
          orderedList: changeLatexList(current, "orderedList", check),
          description: changeLatexList(current, "description", check),
        },
        canRemove: changeLatexList(current, null, check),
        canIndent: current.can().sinkListItem("listItem"),
        canOutdent: current.can().liftListItem("listItem"),
      };
    },
  });

  const mathMenu = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const selection = current?.state.selection;
      const math = selection instanceof NodeSelection ? selection.node : null;
      return {
        placement:
          math?.type.name === "latexInlineMath"
            ? ("inline-math" as const)
            : math?.type.name === "latexDisplayMath"
              ? ("equation" as const)
              : ("" as const),
        protected: Boolean(math?.attrs.numberingSource),
      };
    },
  });

  const restoredTyping = useRef<typeof typingRecovery>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs recovered typing into the editor document once per recovery snapshot
  useLayoutEffect(() => {
    if (!editor || !typingRecovery || restoredTyping.current === typingRecovery) return;
    restoredTyping.current = typingRecovery;
    const installed = completes(() => {
      const rebound = rebindVisualTypingContent(
        typingRecovery.draft.content,
        projection.current.content,
      );
      if (!rebound) throw new Error("The retained typing has no unambiguous native origin.");
      const doc = editor.schema.nodeFromJSON(rebound);
      doc.check();
      // The recovered document is whole; the opening blocks are not completed.
      endLoading();
      const history: LatexSourceHistory = { edit: null, inverse: null };
      const transaction = closeHistory(editor.state.tr)
        .step(
          new LatexSourceStep(
            0,
            editor.state.doc.content.size,
            new Slice(doc.content, 0, 0),
            history,
          ),
        )
        .setMeta("preventUpdate", true);
      sourceHistory.current.set(transaction.doc, history);
      queuedSourceHistory.current.push(history);
      applying.current = true;
      editor.view.dispatch(transaction);
      ownTyping.current = typingRecovery.identity;
      recoveryUnpublished.current = true;
      queueTyping(editor.state.doc);
    });
    applying.current = false;
    // Not loadable into this editor: keep it as readable text in the
    // recovery line, where ordinary editing cannot clear it.
    if (!installed) setRecovery(parkUninstalledTypingDraft(props.draftKey, typingRecovery));
  }, [editor, endLoading, props.draftKey, queueTyping, typingRecovery]);

  const fieldContext = {
    reportDraft,
    saveError: props.sourceError ?? notice,
    commit: (change: () => void | boolean) => {
      if (editBlocked.current) return false;
      const before = refusedChanges.current;
      return change() !== false && before === refusedChanges.current;
    },
    undo: (redo: boolean) => {
      if (redo) editor?.commands.redo();
      else editor?.commands.undo();
    },
  };
  const renameLabelRef = useRef<(before: string, after: string, fieldId?: string) => boolean>(
    () => false,
  );
  const pasteExactRef = useRef<(bytes: string, nodes: readonly JSONContent[]) => boolean>(
    () => false,
  );
  const renameLabel = useStableCallback((before: string, after: string, fieldId?: string) =>
    renameLabelRef.current(before, after, fieldId),
  );
  const authoringContext = latexAuthoringContext({
    readSource: readSetupSource,
    preamble: mathSetupSource,
    prepare: commitTyping,
    reportError: setNotice,
    renameLabel,
  });

  // Briefly read-only (an in-place rename holds the document): give the caret
  // back where it was once editing resumes, in the editor or in one of its
  // fields (title, author, captions), as the Markdown editor does.
  const focusedWhenLocked = useRef<{
    readonly element: HTMLElement;
    readonly selection: readonly [number, number] | null;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs read-only state into the editor DOM, remembering and restoring DOM focus
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (surfaceReadOnly && editor.isEditable) {
      const active = document.activeElement;
      focusedWhenLocked.current =
        active instanceof HTMLElement && editor.view.dom.contains(active)
          ? {
              element: active,
              selection:
                active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement
                  ? [active.selectionStart ?? 0, active.selectionEnd ?? 0]
                  : null,
            }
          : null;
    }
    // Not an edit: Tiptap's default update event would be read as one and
    // republish the whole document.
    editor.setEditable(!surfaceReadOnly, false);
    const locked = focusedWhenLocked.current;
    if (!surfaceReadOnly && locked) {
      focusedWhenLocked.current = null;
      // Only if focus has gone nowhere else meanwhile (a dialog, another field).
      const active = document.activeElement;
      if (active !== null && active !== document.body && !editor.view.dom.contains(active)) return;
      if (locked.element === editor.view.dom || !locked.element.isConnected) {
        editor.commands.focus(undefined, { scrollIntoView: false });
        return;
      }
      // The field's node view re-enables it in its own render, in this task.
      const field = locked.element;
      moveFocus(
        () => {
          if ("disabled" in field && (field as { disabled?: boolean }).disabled === true)
            return null;
          return locked.selection &&
            (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)
            ? selectingField(field, locked.selection[0], locked.selection[1])
            : field;
        },
        { afterRender: true, preventScroll: true },
      );
    }
  }, [editor, surfaceReadOnly]);

  // A source from the file owner: a local acknowledgement, or an outside change to adopt.
  const adoptOwnerSource = useEffectEvent((..._changes: readonly unknown[]) => {
    // Identity, not equal bytes, proves a local acknowledgement. A→B→A is
    // still a new owner version and must invalidate work captured over A.
    if (ownedSnapshots.current.has(props.sourceSnapshot.id)) {
      sourceRevision.current = props.fileRevision;
      deferredSource.current = false;
      if (props.sourceSnapshot.id === currentSnapshot.current.id) {
        ownedSnapshots.current.clear();
        ownedSnapshots.current.add(props.sourceSnapshot.id);
        if (currentSource.current !== props.sourceSnapshot.source && !pendingSourceEdit.current) {
          currentSource.current = props.sourceSnapshot.source;
          installProjection(
            projectLatexVisualDocument(
              props.sourceSnapshot.source,
              0,
              props.sourceSnapshot.setupSource,
            ),
            true,
          );
        }
      }
      return;
    }
    restoredBytes.forget();
    cancelConversion.current?.();
    cancelConversion.current = null;
    accepted.current = null;
    // Field callbacks are relative to the displayed node and original source.
    // Keep that context until its input is accepted or explicitly discarded;
    // replacing it here would let a delayed callback overwrite the new source.
    const sourceNotice = ownerSourceNotice(pendingFields.current);
    if (sourceNotice !== null) {
      deferredSource.current = true;
      if (pendingTyping.current) retainOwnTyping(currentSource.current, pendingTyping.current);
      window.dispatchEvent(
        new CustomEvent("scient-latex-checkpoint-fields", { detail: props.draftKey }),
      );
      const fields = parkVisualFieldDrafts(draftKeyRef.current);
      if (fields) setRecovery(fields);

      setNotice(sourceNotice);
      return;
    }
    deferredSource.current = false;
    cancelSourcePublish.current?.();
    cancelSourcePublish.current = null;
    // An edit the editor accepted but had not published yet has no stored copy.
    // The outside source wins the page; the edit is kept as recovered work.
    const unpublished = pendingSourceEdit.current;
    if (unpublished && unpublished.change.source !== props.source)
      setRecovery(
        parkUnpublishedSource(props.draftKey, unpublished.change.source, sourceRevision.current),
      );
    else {
      // Structural edits are admitted synchronously, but their checkpoint may
      // still be queued or waiting for a disk acknowledgement. Preserve that
      // buffer before installing an unrelated outside revision.
      const checkpoint = readVisualDraftForSource(
        props.draftKey,
        currentSource.current,
        projectCheckpoint.current,
      );
      if (checkpoint && checkpoint.source !== props.source)
        setRecovery(
          parkUnpublishedSource(props.draftKey, checkpoint.source, checkpoint.baseRevision),
        );
    }
    pendingSourceEdit.current = null;
    acceptedProjectionRepair.current = null;
    reportDraft("source-publication", false);
    currentSource.current = props.source;
    currentSnapshot.current = props.sourceSnapshot;
    currentSetupSource.current = props.sourceSnapshot.setupSource;
    processingContext.current = {
      rootSource: props.sourceSnapshot.rootSource ?? null,
      setupSource: props.sourceSnapshot.setupSource,
      allowRootUpdates: props.canEditRoot === true,
    };
    ownedSnapshots.current.clear();
    ownedSnapshots.current.add(props.sourceSnapshot.id);
    sourceHistory.current = new WeakMap();
    queuedSourceHistory.current = [];
    sourceRevision.current = props.fileRevision;
    installProjection(
      projectLatexVisualDocument(props.source, 0, props.sourceSnapshot.setupSource),
      true,
    );
    if (editor) {
      // Recreate state to clear obsolete undo history without resetting the caret
      // to the first block, which may be the document title.
      editor.view.updateState(
        EditorState.create({
          schema: editor.schema,
          doc: editor.state.doc,
          selection: editor.state.selection,
          plugins: editor.state.plugins,
        }),
      );
    }
    if (notice !== null) setNotice(sourceNotice);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- adopts the owner source into the editor document when the file revision changes
  useLayoutEffect(() => {
    adoptOwnerSource(
      editor,
      props.source,
      props.fileRevision,
      props.sourceSnapshot,
      props.draftKey,
      localDraftState.version,
    );
  }, [
    editor,
    props.source,
    props.fileRevision,
    props.sourceSnapshot,
    props.draftKey,
    localDraftState.version,
  ]);

  useLatexSourceNavigation({
    editor,
    target: props.sourceNavigationTarget,
    projection,
    source: currentSource,
    viewport: visualScroll,
    onUnavailable: setNotice,
  });
  // Runs after the effect above, so the editor has adopted the source that the
  // stored work is judged against.
  const rereadStartupRecovery = useEffectEvent((..._changes: readonly unknown[]) => {
    if (!rereadStartup || props.source !== currentSource.current) return;
    const next = readStartupRecovery(props.draftKey, {
      source: props.source,
      project: props.projectRecovery,
    });
    setRereadStartup(false);
    setTypingRecovery(typingToReinstall(next));
    setRecovery(next.recovery);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads startup recovery storage when the draft key or source changes
  useEffect(
    () => rereadStartupRecovery(rereadStartup, props.draftKey, props.source),
    [rereadStartup, props.draftKey, props.source],
  );

  const projectionParser = useRef(projectLatexVisualDocument);
  const projectionPreamble = useRef(projectionSetupKey);
  // Root declarations and parser hot updates can unlock formerly opaque blocks.
  const reprojectForSetup = useEffectEvent((..._changes: readonly unknown[]) => {
    const parserChanged = projectionParser.current !== projectLatexVisualDocument;
    const changed =
      parserChanged ||
      projectionPreamble.current !== projectionSetupKey ||
      !projection.current.setup;
    if (
      !changed ||
      !editor ||
      editor.isDestroyed ||
      recovery ||
      pendingTyping.current ||
      pendingSourceEdit.current ||
      pendingFields.current.size > 0
    )
      return;
    projectionParser.current = projectLatexVisualDocument;
    projectionPreamble.current = projectionSetupKey;
    // A local setup transaction already reprojects the complete root. Repeating
    // that work here would discard the source step that makes it undoable.
    if (
      !parserChanged &&
      projection.current.setup &&
      projection.current.source === currentSource.current &&
      currentSetupSource.current === props.sourceSnapshot.setupSource
    )
      return;
    // Root declarations and parser hot updates can unlock formerly opaque blocks.
    // Keep the current source/caret, and avoid rebuilding while an edit is pending.
    installProjection(
      projectLatexVisualDocument(currentSource.current, 0, currentSetupSource.current),
      true,
    );
    editor.view.updateState(
      EditorState.create({
        schema: editor.schema,
        doc: editor.state.doc,
        selection: editor.state.selection,
        plugins: editor.state.plugins,
      }),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reprojects the document in the editor when the parser or setup key changes
  useEffect(
    () =>
      reprojectForSetup(
        editor,
        projectionSetupKey,
        props.sourceSnapshot.setupSource,
        recovery,
        hasLocalDraft,
      ),
    [editor, projectionSetupKey, props.sourceSnapshot.setupSource, recovery, hasLocalDraft],
  );

  const registerFinishEditing = props.registerFinishEditing;
  const composingFields = useRef(new Set<EventTarget>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks composition start and end events on the editor DOM scope until unmount
  useLayoutEffect(() => {
    if (!editor) return;
    const scope = editor.view.dom.closest(".scient-latex-visual-workspace") ?? editor.view.dom;
    const start = (event: Event) => {
      if (event.target) composingFields.current.add(event.target);
    };
    const end = (event: Event) => {
      if (event.target) composingFields.current.delete(event.target);
      const repair = acceptedProjectionRepair.current;
      if (
        repair?.snapshotId === currentSnapshot.current.id &&
        repair.document === editor.state.doc &&
        !pendingTyping.current
      )
        queueMicrotask(() => {
          if (acceptedProjectionRepair.current === repair && !editor.view.composing) {
            acceptedProjectionRepair.current = null;
            installProjection(repair.projection, true, true);
          }
        });
    };
    scope.addEventListener("compositionstart", start, true);
    scope.addEventListener("compositionend", end, true);
    return () => {
      scope.removeEventListener("compositionstart", start, true);
      scope.removeEventListener("compositionend", end, true);
      composingFields.current.clear();
    };
  }, [editor, installProjection]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the editor focus a menu command left with nobody, in the command's task
  useLayoutEffect(() => {
    if (!editor) return;
    const scope = editor.view.dom.closest(".scient-latex-visual-workspace") ?? editor.view.dom;
    // A menu command is one undo step, apart from typing before and after it.
    const starts = () => closeUndoStep(editor);
    const ran = () => {
      closeUndoStep(editor);
      if (editor.isDestroyed || !editor.isEditable) return;
      const active = document.activeElement;
      if (
        isTextTarget(active) ||
        (active && active !== document.body && !active.closest("[role=menu]"))
      )
        return;
      // Let a command that opened a field take focus before falling back to prose.
      moveFocus(
        () => {
          if (editor.isDestroyed) return null;
          return {
            dom: editor.view.dom,
            focus() {
              const selection = editor.state.selection;
              if (selection instanceof NodeSelection && selection.node.isBlock) {
                const edge = selection.$to;
                editor.view.dispatch(
                  editor.state.tr.setSelection(
                    Selection.findFrom(edge, 1, true) ?? new GapCursor(edge),
                  ),
                );
              }
              editor.view.focus();
            },
          };
        },
        { afterRender: true },
      );
    };
    scope.addEventListener(WRITING_COMMAND_STARTS, starts);
    scope.addEventListener(WRITING_COMMAND_RAN, ran);
    return () => {
      scope.removeEventListener(WRITING_COMMAND_STARTS, starts);
      scope.removeEventListener(WRITING_COMMAND_RAN, ran);
    };
  }, [editor]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the finish-editing callback with the parent registry until unmount
  useLayoutEffect(() => {
    registerFinishEditing?.(() => {
      if (editor?.view.composing) return false;
      const scope = editor?.view.dom.closest(".scient-latex-visual-workspace") ?? editor?.view.dom;
      for (const field of composingFields.current) {
        if (field instanceof globalThis.Node && scope?.contains(field)) return false;
        composingFields.current.delete(field);
      }
      editor?.view.dom
        .querySelectorAll("[data-table-cell]")
        .forEach((field) => field.dispatchEvent(new Event("scient-latex-flush-field")));
      const field = document.activeElement;
      if (
        field instanceof HTMLElement &&
        editor?.view.dom.closest(".scient-latex-visual-workspace")?.contains(field)
      )
        field.blur();
      editor?.commands.blur();
      activeMath.get()?.dismiss();
      const typingFinished = flushTypingRef.current();
      const sourceFinished = flushSourceEditRef.current();
      const rawFinished = finishRawCheckpoint.current();
      return typingFinished && sourceFinished && rawFinished && pendingFields.current.size === 0;
    });
    return () => registerFinishEditing?.(null);
  }, [editor, registerFinishEditing, activeMath]);

  const registerBackgroundCommit = props.registerBackgroundCommit;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the background-commit inspector with the parent registry until unmount
  useLayoutEffect(() => {
    const composing = () => {
      if (editor?.view.composing) return true;
      const scope = editor?.view.dom.closest(".scient-latex-visual-workspace") ?? editor?.view.dom;
      return [...composingFields.current].some(
        (field) => field instanceof globalThis.Node && scope?.contains(field) === true,
      );
    };
    const state = (): LatexInputState =>
      composing() ? "composing" : pendingFields.current.size > 0 ? "unconverted" : "clean";
    registerBackgroundCommit?.({
      inspect: state,
      commit: () => {
        if (composing()) return "composing";
        // The publications each field and the typing task make on their own
        // when idle: nothing is blurred, dismissed or closed.
        editor?.view.dom
          .querySelectorAll("[data-table-cell]")
          .forEach((field) => field.dispatchEvent(new Event("scient-latex-flush-field")));
        activeMath.get()?.flush();
        flushTypingRef.current();
        flushSourceEditRef.current();
        return state();
      },
    });
    return () => registerBackgroundCommit?.(null);
  }, [editor, registerBackgroundCommit, activeMath]);

  const onEditingChange = props.onEditingChange;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports editing ended to the parent through its imperative callback on unmount
  useEffect(() => () => onEditingChange(false), [onEditingChange]);

  const insertMath = (display: boolean, tex = "") => {
    if (activeMath.get() && !readOnly) {
      if (tex) activeMath.get()?.insert(tex);
      else activeMath.get()?.changeType(display ? "display-bracket" : "inline-paren");
      return;
    }
    if (editor && !readOnly) {
      const target = latexEditingTarget(editor);
      if (display && target !== editor && !tex) {
        setNotice(gt`Use inline math inside a table cell.`);
        return;
      }
      insertOpenedMath(target, display && target === editor, tex);
    }
  };
  const openMathPicker = (kind: "matrix" | "symbols") => {
    if (!editor || readOnly) return;
    const field = activeMath.get();
    if (field && !field.flush()) return;
    if (kind === "symbols" && field) {
      setMathPicker(null);
      mathPickerTarget.current = null;
      pendingMathInsert.current = null;
      field.symbols();
      return;
    }
    const target = latexEditingTarget(editor);
    mathPickerTarget.current = {
      editor: target,
      doc: target.state.doc,
      selection: target.state.selection,
      field,
    };
    pendingMathInsert.current = null;
    setMathPicker(kind);
  };
  const finishMathPicker = (tex: string, display: boolean, action?: MathSymbol["action"]) => {
    pendingMathInsert.current = { tex, display, action };
    setMathPicker(null);
  };
  const mathPickerClosed = (open: boolean) => {
    if (open) return;
    const target = mathPickerTarget.current;
    const insertion = pendingMathInsert.current;
    mathPickerTarget.current = null;
    pendingMathInsert.current = null;
    if (!editor || editor.isDestroyed || !target) return;
    if (
      target.editor.isDestroyed ||
      target.editor.state.doc !== target.doc ||
      !target.editor.isEditable
    ) {
      if (insertion)
        setNotice(
          gt`The document changed while the picker was open. Place the cursor and try again.`,
        );
      return;
    }
    target.editor.view.dispatch(target.editor.state.tr.setSelection(target.selection));
    if (target.field) {
      if (insertion?.action) target.field.command(insertion.action);
      else if (insertion) target.field.insert(insertion.tex);
      else target.field.focus();
    } else if (insertion) {
      const source =
        insertion.action === "moveToSuperscript"
          ? "{}^{}"
          : insertion.action === "moveToSubscript"
            ? "{}_{}"
            : insertion.tex.replace(/#[0-9?]/gu, "{}");
      insertOpenedMath(target.editor, insertion.display && target.editor === editor, source);
      closeUndoStep(target.editor);
    } else moveFocus(() => (target.editor.isDestroyed ? null : target.editor.view));
  };
  const alignedEquations = () => {
    if (readOnly) return;
    const field = activeMath.get();
    if (field) field.changeType("aligned-equations");
    else if (editor) {
      const tex = alignedMathBody("{}");
      const target = latexEditingTarget(editor);
      insertOpenedMath(
        target,
        target === editor,
        tex,
        target === editor ? { tex, environment: "align*", wrapper: "bracket" } : undefined,
      );
    }
  };

  const insertVisualSource = (source: string, wrap = false) => {
    if (!editor || textReadOnly) return false;
    const nodes = projectLatexVisualDocument(source).content.content ?? [];
    // The source guard can still refuse after the commands report success.
    const refused = refusedChanges.current;
    if (
      nodes.length &&
      (!insertLatexBlock(editor, nodes, wrap) || refusedChanges.current !== refused)
    ) {
      setNotice(
        gt`This insertion cannot preserve the selected content here. Place the cursor in ordinary text or edit Source.`,
      );
      return false;
    }
    if (nodes.length) {
      closeUndoStep(editor);
      openInsertedObject(editor);
    }
    return nodes.length > 0;
  };
  const captureInsertion = () => {
    if (!editor || textReadOnly || !flushTypingRef.current()) return false;
    insertionTarget.current = { doc: editor.state.doc, selection: editor.state.selection };
    return true;
  };
  /**
   * Leaving a dialog or popup: the editor takes focus back, at the insertion point the
   * command saved, in the task of the key that left; a press elsewhere keeps its focus.
   */
  const returnToEditor = (outside: boolean) => {
    if (outside) {
      insertionTarget.current = null;
      return;
    }
    if (restoreInsertion() || !editor || editor.isDestroyed) return;
    moveFocus(() => (editor.isDestroyed ? null : editor.view));
  };
  const restoreInsertion = () => {
    const target = insertionTarget.current;
    insertionTarget.current = null;
    if (!editor || !target || editor.isDestroyed || !editor.isEditable) return false;
    if (editor.state.doc !== target.doc) {
      setNotice(
        gt`The document changed while the picker was open. Place the cursor and try again.`,
      );
      return false;
    }
    editor.view.dispatch(editor.state.tr.setSelection(target.selection));
    moveFocus(() => (editor.isDestroyed ? null : editor.view));
    return true;
  };
  const openReferences = (mode: "reference" | "citation") => {
    if (!captureInsertion()) return;
    setReferenceMode(mode);
    setReferenceOpen(true);
  };
  const selectionInlineSource = () => {
    if (!editor) return null;
    const selection = editor.state.selection;
    if (
      !selection.$from.sameParent(selection.$to) ||
      !selection.$from.parent.isTextblock ||
      selection instanceof NodeSelection
    )
      return null;
    return serializeLatexVisualBlock({
      type: "paragraph",
      content:
        selection.$from.parent.content
          .cut(selection.$from.parentOffset, selection.$to.parentOffset)
          .toJSON() ?? [],
    });
  };
  const visitExisting = (kind: string, sourcePattern?: RegExp) => {
    if (!editor) return false;
    let found: number | null = null;
    editor.state.doc.descendants((node, position) => {
      if (
        found === null &&
        (node.attrs.kind === kind ||
          node.attrs.environment === kind ||
          sourcePattern?.test(String(node.attrs.raw ?? "")))
      )
        found = position;
    });
    if (found === null) return false;
    editor.chain().focus().setNodeSelection(found).scrollIntoView().run();
    return true;
  };
  const insertBibliography = () => {
    if (!editor || textReadOnly) return;
    if (visitExisting("bibliography", /\\(?:printbibliography|bibliography)\b/u)) return;
    const setup = withoutComments(currentSetupSource.current);
    if (/\\(?:printbibliography|bibliography)\b|\\begin\{thebibliography\}/u.test(setup)) {
      setNotice(
        gt`A bibliography is already configured in the root document. Open its Source to edit it.`,
      );
      return;
    }
    if (captureInsertion()) setBibliographyDialog({ open: true });
  };

  // `quiet`: a refusal is not reported, because the writer asked for no source change.
  const commitDocumentSource = (
    edit: LatexSourceEdit,
    owner?: string,
    caret?: number,
    quiet = false,
  ) => {
    if (
      !editor ||
      readOnly ||
      !flushTypingRef.current() ||
      !flushSourceEditRef.current() ||
      currentSource.current !== edit.source
    )
      return false;
    if (
      [...pendingFields.current].some(
        (key) => ![owner, "ordinary-text", "source-publication"].includes(key),
      )
    ) {
      if (!quiet)
        setNotice(gt`Finish or cancel the other open field draft before changing document setup.`);
      return false;
    }
    if (!edit.patches.length && !edit.root?.patches.length) return true;
    const source = applyDocumentSourcePatches(edit.source, edit.patches);
    // A referenced label that stays keeps what numbers it, and no key is defined twice.
    if (
      latexMovesReferencedLabel(edit.source, source, edit.patches) ||
      latexRepeatsLabel(edit.source, source)
    ) {
      if (!quiet) setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
      return false;
    }
    const setup = currentSetupSource.current === edit.source ? source : currentSetupSource.current;
    const projected = projectLatexVisualDocument(source, 0, setup);
    const content = editor.schema.nodeFromJSON(projected.content).content;
    const before = editor.state.doc;
    const history: LatexSourceHistory = { edit, inverse: null };
    const tr = closeHistory(editor.state.tr).step(
      new LatexSourceStep(0, before.content.size, new Slice(content, 0, 0), history),
    );
    const selection =
      caret === undefined
        ? latexProjectionSelection(before, tr.doc, editor.state.selection)
        : Selection.near(tr.doc.resolve(Math.min(caret, tr.doc.content.size)));
    tr.setSelection(selection);
    const refused = refusedChanges.current;
    quietAdmission.current = quiet;
    try {
      editor.view.dispatch(tr);
    } catch (error) {
      quietAdmission.current = false;
      throw error;
    }
    quietAdmission.current = false;
    editor.view.dispatch(closeHistory(editor.state.tr));
    return (
      refusedChanges.current === refused && history.inverse !== null && flushSourceEditRef.current()
    );
  };
  /** The current source blocks, for formatting written around their exact bytes. */
  const formattingSource = (): LatexBlockSource | null => {
    const document = projection.current;
    if (document.source !== currentSource.current) return null;
    const resolveOwner = props.resolveSourceOwner;
    return {
      projection: document,
      setup: document.setup ?? currentSetupSource.current,
      ...(resolveOwner
        ? { owns: (from: number, to: number) => resolveOwner(document.source, from, to) !== null }
        : {}),
    };
  };
  /** Commits a block format for top-level children `first` to `last`, if it can be written exactly. */
  const formatBlocks = (
    first: number,
    last: number,
    plan: (context: LatexBlockSource, target: LatexBlockTarget) => LatexSourceEdit | null,
    quiet = false,
  ) => {
    if (!editor || textReadOnly || !flushTypingRef.current() || !flushSourceEditRef.current())
      return false;
    const context = formattingSource();
    const target = context && latexBlockTarget(editor.state.doc, context.projection, first, last);
    const edit = target && plan(context, target);
    return Boolean(edit && commitDocumentSource(edit, undefined, undefined, quiet));
  };
  /** Top-level paragraphs as a heading, list or quote, written around their exact source. */
  const formatParagraphs = (format: LatexParagraphFormat) => {
    const paragraphs = editor ? latexParagraphSelection(editor.state) : null;
    if (!editor || !paragraphs) return null;
    const changed = formatBlocks(paragraphs.first, paragraphs.last, (context, target) =>
      latexParagraphFormatEdit(context, target, format),
    );
    if (changed) editor.view.focus();
    return changed;
  };
  /**
   * The selected paragraphs or items of one top-level heading, quote or list as plain
   * paragraphs, written by removing only the wrapper. Null when the selection lifts none.
   */
  const unwrapBlock = (types: readonly string[]) => {
    const lift = editor && latexUnwrapSelection(editor.state, types);
    if (!editor || !lift) return null;
    const changed = formatBlocks(lift.index, lift.index, (context, target) =>
      latexBlockUnwrapEdit(context, target, lift.children),
    );
    if (changed) editor.view.focus();
    return changed;
  };
  // Whether Paragraph and No list can lift the selection: null when they would not lift it or the
  // list command does, false only when the lift's own plan fails.
  const unwrapChoices = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const lifts = (types: readonly string[]) => {
        const lift = current && latexUnwrapSelection(current.state, types);
        if (!current || !lift) return null;
        const context = formattingSource();
        if (!context) return true;
        const target = latexBlockTarget(
          current.state.doc,
          context.projection,
          lift.index,
          lift.index,
        );
        const plan = target && latexBlockUnwrapPlan(context, target, lift.children);
        // The numbered items after the lift need a start only the list command writes.
        return plan === "numbering" ? null : Boolean(plan);
      };
      return { text: lifts(["heading", "blockquote"]), list: lifts(["bulletList", "orderedList"]) };
    },
  });
  // The menus' choices for the selection; null while there is no editor.
  const textBlock = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current ? latexTextBlockChoices(current.state, formattingSource) : null,
  });
  const paragraphFormats = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current
        ? latexParagraphFormatChoices(current.state, formattingSource, !newHeadingNumbered)
        : null,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the typing shortcut plugin's host on this render's callbacks
  useLayoutEffect(() => {
    typingShortcutHost.current = {
      documentClass: () =>
        editBlocked.current || textReadOnly
          ? null
          : latexVisualLayoutProfile(currentSetupSource.current).documentClass,
      convert: (index, shortcut, prefix) => {
        const format = latexTypingShortcutFormat(shortcut, !newHeadingNumbered);
        const current = editorRef.current;
        if (
          !current ||
          !formatBlocks(
            index,
            index,
            (context, target) => latexParagraphFormatEdit(context, target, format, prefix),
            true,
          )
        )
          return false;
        // The caret stays at the start of the text, and Backspace can give the prefix back.
        const { doc } = current.state;
        current.view.dispatch(
          current.state.tr
            .setSelection(Selection.near(doc.resolve(latexBlockStart(doc, index) + 1)))
            .setMeta(latexTypingShortcutKey, true)
            .setMeta("addToHistory", false),
        );
        return true;
      },
      undo: () => editorRef.current?.commands.undo() ?? false,
    };
  });
  const selectedRichText = () => {
    if (!editor || !(editor.state.selection instanceof NodeSelection)) return null;
    const selection = editor.state.selection;
    const node = selection.node;
    if (
      node.type.name !== "latexRichPreview" ||
      node.attrs.editable !== true ||
      node.attrs.label ||
      (node.attrs.kind === "scientific" && node.attrs.title) ||
      !["simple", "part", "abstract", "scientific"].includes(String(node.attrs.kind))
    )
      return null;
    return {
      from: selection.from,
      to: selection.to,
      text: String(node.attrs.body ?? node.attrs.title ?? ""),
    };
  };

  const paragraphContent = (text: string): JSONContent => ({
    type: "paragraph",
    ...(text ? { content: [{ type: "text", text }] } : {}),
  });

  const setHeadingStyle = (level: number, unnumbered: boolean) => {
    setNewHeadingNumbered(!unnumbered);
    const rich = selectedRichText();
    if (rich) {
      editor
        ?.chain()
        .focus()
        .insertContentAt(
          { from: rich.from, to: rich.to },
          {
            type: "heading",
            attrs: { level, unnumbered },
            ...(rich.text ? { content: [{ type: "text", text: rich.text }] } : {}),
          },
        )
        .run();
      return;
    }
    if (formatParagraphs({ kind: "heading", level, unnumbered }) !== null) return;
    const referenceLabel = editor?.isActive("heading")
      ? (editor.getAttributes("heading").referenceLabel ?? null)
      : null;
    editor?.chain().focus().setNode("heading", { level, unnumbered, referenceLabel }).run();
  };

  const setListStyle = (target: LatexListType | null) => {
    if (!editor || textReadOnly) return false;
    const changed =
      (target === "bulletList" || target === "orderedList"
        ? formatParagraphs({ kind: "list", list: target })
        : target === null
          ? unwrapChoices?.list === null
            ? null
            : unwrapBlock(["bulletList", "orderedList"])
          : null) ?? changeLatexList(editor, target);
    // The new list's first label takes focus in this task, so the next keys reach it.
    if (changed && target === "description" && editor.state.selection instanceof NodeSelection) {
      const position = editor.state.selection.from;
      openFieldNow(
        () => {},
        () => {
          const element = editor.view.nodeDOM(position);
          return element instanceof HTMLElement
            ? element.querySelector<HTMLInputElement>("input[data-description-item-label]")
            : null;
        },
      );
    }
    if (!changed)
      setNotice(
        gt`This list change cannot preserve all of the selected content in Visual. Edit its LaTeX source instead.`,
      );
    return changed;
  };

  const setQuoteStyle = () => {
    if (!editor) return;
    const rich = selectedRichText();
    if (rich) {
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: rich.from, to: rich.to },
          { type: "blockquote", content: [paragraphContent(rich.text)] },
        )
        .run();
    } else if (formatParagraphs({ kind: "quote" }) !== null) return;
    else if (!editor.isActive("blockquote")) editor.chain().focus().toggleBlockquote().run();
  };

  /** Wraps the selected paragraphs in `environment`, or removes their wrapper for null. */
  const setTextBlockEnvironment = (environment: LatexTextBlockEnvironment | null) => {
    if (!editor || !flushTypingRef.current()) return;
    const target = latexTextBlockSelection(editor.state);
    // Where the caret is in the first block, kept when that block becomes a field.
    const caret = editor.state.selection.$head;
    const offset = caret.depth === 1 ? caret.parentOffset : 0;
    if (
      !target ||
      target.environment === environment ||
      !formatBlocks(target.first, target.last, (context, blocks) =>
        latexTextBlockEnvironmentEdit(context, blocks, environment),
      )
    )
      return;
    // Keep the caret in the formatted block, so the menus show its state and a second choice
    // undoes it. A wrapped literal body is selected whole.
    const result = editor.state.doc;
    const mapped = latexTextBlockSelection(editor.state);
    if (
      target.first < result.childCount &&
      (mapped?.first !== target.first || mapped.environment !== environment)
    ) {
      const position = latexBlockStart(result, target.first);
      editor.view.dispatch(
        editor.state.tr
          .setSelection(
            result.child(target.first).isAtom
              ? NodeSelection.create(result, position)
              : Selection.near(result.resolve(position + 1)),
          )
          .setMeta("addToHistory", false),
      );
    }
    // A block that became an object (a quotation) is typed in through its field.
    if (editor.state.selection instanceof NodeSelection) openInsertedObject(editor, offset);
    else editor.view.focus();
  };

  const setStandardStyle = () => {
    if (!editor) return;
    const selection = editor.state.selection;
    if (textBlock?.environment) {
      setTextBlockEnvironment(null);
      return;
    }
    if (selection instanceof NodeSelection && selection.node.type.name === "latexRichPreview") {
      const attrs = selection.node.attrs;
      if (
        !["simple", "part", "abstract", "scientific"].includes(String(attrs.kind)) ||
        attrs.label ||
        (attrs.kind === "scientific" && attrs.title)
      ) {
        editor.chain().focus().insertContentAt(selection.to, { type: "paragraph" }).run();
        return;
      }
      const text = String(attrs.body ?? attrs.title ?? "");
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from: selection.from, to: selection.to },
          { type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) },
        )
        .run();
      return;
    }
    // A heading or quote keeps its content's bytes; the wrapper alone goes, or nothing changes.
    if (unwrapBlock(["heading", "blockquote"]) !== null) return;
    editor.chain().focus().clearNodes().setParagraph().run();
  };

  const insertTable = (rows: number, columns: number) => {
    const source = latexVisualTableSource(rows, columns, "grid");
    const table = projectLatexVisualDocument(source).content.content?.[0];
    if (!table) return;
    if (!editor || textReadOnly) return;
    // Focused now, the insert's own focus has no frame-late focus to take from the cell.
    editor.view.focus();
    if (!insertLatexBlock(editor, table)) return;
    const inserted = editor.state.selection;
    if (!(inserted instanceof NodeSelection)) return;
    // The atom remains the source-edit anchor. Its first cell takes focus in this task,
    // so the next keys type into it instead of replacing the table.
    withSelectedNodeView(editor, '[data-table-cell="0-0"]', (cell) =>
      focusInlineField(cell, "start"),
    );
  };
  useDocumentQuoteTarget(
    props.environmentId && props.cwd && props.relativePath && editor
      ? {
          environmentId: props.environmentId,
          root: props.cwd,
          label: props.relativePath.split("/").at(-1) ?? props.relativePath,
          element: () => editor.view.dom,
          insert: (quote) => {
            if (readOnly || !editor.state.selection.$from.parent.isTextblock) return false;
            const { text, cite } = latexQuote(quote);
            return editor
              .chain()
              .focus()
              .insertContent([
                { type: "text", text },
                ...(cite
                  ? [
                      {
                        type: "latexInlineCommand",
                        attrs: { name: "cite", argument: cite.key, raw: cite.raw },
                      },
                    ]
                  : []),
              ])
              .run();
          },
        }
      : null,
  );
  const insertReference = (command: string, key: string) => {
    if (readOnly || !key || /[{}\\%]/u.test(key) || !restoreInsertion()) return;
    if (editor) editor.commands.setTextSelection(editor.state.selection.to);
    editor
      ?.chain()
      .focus()
      .command(({ tr }) => {
        closeHistory(tr);
        return true;
      })
      .insertContent({
        type: "latexInlineCommand",
        attrs: {
          name: command,
          argument: key,
          raw: `\\${command}{${key}}`,
        },
      })
      .run();
    if (editor) closeUndoStep(editor);
  };
  const inlineInsertReason =
    editor &&
    (!editor.state.selection.$from.parent.isTextblock ||
      editor.state.selection instanceof NodeSelection)
      ? gt`Place the cursor in ordinary text to insert this item.`
      : undefined;
  // A link wraps text inside one paragraph; the button, the menu entry and the
  // shortcut all refuse the same selections the action itself would refuse.
  const linkUnavailableReason =
    inlineInsertReason ??
    (editor && !editor.state.selection.$from.sameParent(editor.state.selection.$to)
      ? gt`Select text within one paragraph to link it.`
      : undefined);
  const insertActions: LatexInsertAction[] = [
    ...LATEX_HEADING_STYLES.map(({ level, label }) => ({
      id: `heading-${level}`,
      label: messages(label),
      description: gt`Add a heading to the document outline`,
      group: "Text",
      run: () => {
        editor?.chain().focus().setHeading({ level }).run();
      },
    })),
    {
      id: "paragraph",
      label: messages(WRITING_COMMAND_LABELS.text),
      description: gt`Continue with ordinary text`,
      group: "Text",
      run: () => {
        editor?.chain().focus().setParagraph().run();
      },
    },
    {
      id: "inline-math",
      label: gt`Inline math`,
      description: gt`Write mathematics within a sentence (Alt+=)`,
      group: "Math",
      run: () => insertMath(false),
    },
    {
      id: "equation",
      label: gt`Display math`,
      description: gt`Write an equation on its own line`,
      group: "Math",
      run: () => insertMath(true),
    },
    {
      id: "aligned",
      label: gt`Aligned equations`,
      description: gt`Write multiple equations aligned at a relation`,
      group: "Math",
      run: alignedEquations,
    },
    {
      id: "matrix",
      label: gt`Matrix`,
      description: gt`Choose rows, columns, and brackets`,
      group: "Math",
      run: () => openMathPicker("matrix"),
    },
    {
      id: "cases",
      label: gt`Cases`,
      description: gt`Write a piecewise expression with conditions`,
      group: "Math",
      run: () => insertMath(true, LATEX_CASES_TEMPLATE),
    },
    {
      id: "math-symbols",
      label: gt`Symbols`,
      description: gt`Find symbols, fractions, roots, and other math structures`,
      group: "Math",
      run: () => openMathPicker("symbols"),
    },
    {
      id: "figure",
      label: gt`Figure`,
      description: gt`Choose an image from your project`,
      group: "Objects",
      run: () =>
        props.rootRelativePath
          ? captureInsertion() && setFigureOpen(true)
          : setNotice(gt`Choose a root document before inserting a figure.`),
    },
    // Results live in a project's Compute record, so a document outside one has none to insert.
    ...(props.environmentId && props.cwd
      ? [
          {
            id: "result",
            label: gt`Result`,
            description: gt`A value, table or figure from a script run`,
            group: "Objects",
            run: () =>
              props.rootRelativePath
                ? captureInsertion() && setResultOpen(true)
                : setNotice(gt`Choose a root document before inserting a result.`),
          },
        ]
      : []),
    ...[
      "theorem",
      "definition",
      "proof",
      "lemma",
      "claim",
      "proposition",
      "corollary",
      "example",
      "remark",
    ].map((environment) => ({
      id: environment,
      label: environment[0]!.toUpperCase() + environment.slice(1),
      description: gt`Add an academic statement`,
      group: "Academic",
      run: () => {
        const source = latexVisualScientificSource(environment);
        if (source) insertVisualSource(source, true);
      },
    })),
    {
      id: "reference",
      disabledReason: inlineInsertReason,
      label: gt`Cross-reference`,
      description: gt`Refer to a labelled heading, equation, figure, table, or theorem`,
      group: "References",
      run: () => openReferences("reference"),
    },
    {
      id: "citation",
      disabledReason: inlineInsertReason,
      label: gt`Citation`,
      description: gt`Cite one or more bibliography sources`,
      group: "References",
      run: () => openReferences("citation"),
    },
    {
      id: "link",
      disabledReason: linkUnavailableReason,
      label: messages(WRITING_COMMAND_LABELS.link),
      description: gt`Link text to a web or email address`,
      group: "References",
      run: () => {
        const source = selectionInlineSource();
        if (source === null || !captureInsertion()) return;
        setLinkDialog({
          open: true,
          text: editor!.state.doc.textBetween(
            editor!.state.selection.from,
            editor!.state.selection.to,
          ),
          source: source === "\\par" ? "" : source,
        });
      },
    },
    {
      id: "footnote",
      // Like Link, Footnote is offered only where its note can open.
      disabledReason:
        inlineInsertReason ??
        (editor && !editor.state.selection.$from.sameParent(editor.state.selection.$to)
          ? gt`Select text within one paragraph, or place the cursor in text, to add a footnote.`
          : undefined),
      label: gt`Footnote`,
      description: gt`Add a note to this text`,
      group: "References",
      run: () => {
        if (!editor || textReadOnly) return;
        const source = selectionInlineSource();
        if (source === null) {
          setNotice(
            gt`Select text within one paragraph, or place the cursor in text, to add a footnote.`,
          );
          return;
        }
        const argument = source === "\\par" ? "" : source;
        // Restore the document selection before inserting the note.
        moveFocus(() => (editor.isDestroyed ? null : editor.view));
        const inserted = editor
          .chain()
          .focus()
          .command(({ tr }) => {
            closeHistory(tr);
            return true;
          })
          .insertContent({
            type: "latexInlineCommand",
            attrs: { name: "footnote", argument, raw: `\\footnote{${argument}}` },
          })
          .command(({ tr }) => {
            tr.setSelection(NodeSelection.create(tr.doc, tr.selection.from - 1));
            return true;
          })
          .run();
        if (!inserted) return;
        // The note's text field opens and takes focus in this task, so the next keys
        // type into the note instead of replacing it.
        withSelectedNodeView(editor, "[data-prose-command]", (note) =>
          note.dispatchEvent(new Event(LATEX_EDIT_FOOTNOTE_TEXT)),
        );
      },
    },
    ...(
      [
        ["code", gt`Code block`, "lstlisting"],
        ["verbatim", gt`Literal text`, "verbatim"],
        ["quotation", gt`Long quotation`, "quotation"],
        ["verse", gt({ context: "A LaTeX block for poetry" })`Verse`, "verse"],
        ["left-text", gt`Left-aligned text`, "flushleft"],
        ["right-text", gt`Right-aligned text`, "flushright"],
      ] as const
    ).map(([id, label, environment]) => ({
      id,
      label,
      description: gt`Insert a text block`,
      group: "Text blocks",
      run: () => insertVisualSource("\\begin{" + environment + "}\n\n\\end{" + environment + "}"),
    })),
    {
      id: "bibliography",
      label: gt`Bibliography`,
      description: gt`Insert a reference list`,
      group: "References",
      run: insertBibliography,
    },
    {
      id: "part",
      label: gt`Part`,
      description: gt`Insert a document part`,
      group: "Document",
      run: () => insertVisualSource("\\part{}"),
    },
    ...(["title", "author", "date"] as const).map((field) => ({
      id: "document-" + field,
      label:
        field === "title"
          ? gt`Document title`
          : field === "author"
            ? gt`Document author`
            : gt`Document date`,
      description: gt`Edit document metadata`,
      group: "Document",
      run: () => openTitleField(field),
    })),
    {
      id: "abstract",
      label: gt`Abstract`,
      description: gt`Add a summary`,
      group: "Academic",
      run: () => {
        if (!visitExisting("abstract")) insertVisualSource("\\begin{abstract}\n\n\\end{abstract}");
      },
    },
    {
      id: "contents",
      label: gt`Table of contents`,
      description: gt`Use the document headings`,
      group: "References",
      run: () => {
        if (!visitExisting("contents", /\\tableofcontents\b/u))
          insertVisualSource("\\tableofcontents");
      },
    },
    {
      id: "pagebreak",
      label: gt`Page break`,
      description: gt`Start the next content on a new page`,
      group: "Layout",
      run: () => insertVisualSource("\\newpage"),
    },
  ];
  // `focusEditor` false: a menu that stays open runs the command and keeps focus.
  const shortcutAction = useStableCallback((id: string, focusEditor: boolean = true) => {
    if (!editor || readOnly) return false;
    const selectionCommand = latexSelectionCommand(id);
    if (selectionCommand) return runLatexSelectionCommand(editor.view.dom, selectionCommand);
    if (id === "latex.shortcuts") {
      setShortcutsOpen(true);
      return true;
    }
    if (id === "latex.outline") {
      setNavigationOpen(!navigationOpen);
      return true;
    }
    if (id === "latex.bold")
      return mathTarget.current
        ? mathTarget.current.toggleTextFormat("bold")
        : toggleLatexProseMark(editor ? latexEditingTarget(editor) : null, "bold", focusEditor);
    if (id === "latex.italic")
      return mathTarget.current
        ? mathTarget.current.toggleTextFormat("italic")
        : toggleLatexProseMark(editor ? latexEditingTarget(editor) : null, "italic", focusEditor);
    if (id === "latex.inlineCode")
      return mathTarget.current
        ? mathTarget.current.toggleTextFormat("monospace")
        : toggleLatexProseMark(editor ? latexEditingTarget(editor) : null, "code", focusEditor);
    if (id === "latex.fontSizeLarger" || id === "latex.fontSizeSmaller")
      return (
        !mathTarget.current &&
        stepLatexFontSize(
          latexEditingTarget(editor),
          id === "latex.fontSizeLarger" ? 1 : -1,
          latexVisualLayoutProfile(mathSetupSource).baseFontPt,
        )
      );
    const proseMark = LATEX_PROSE_MARK_COMMANDS[id];
    if (proseMark)
      return mathTarget.current
        ? false
        : toggleLatexProseMark(editor ? latexEditingTarget(editor) : null, proseMark, focusEditor);
    if (id === "latex.clearFormatting")
      return mathTarget.current
        ? false
        : clearLatexProseFormatting(editor ? latexEditingTarget(editor) : null, focusEditor);
    if (id === "latex.link") {
      const link = insertActions.find((action) => action.id === "link");
      if (!link || link.disabled || link.disabledReason) return false;
      link.run();
      return true;
    }
    if (id === "latex.bulletList") return setListStyle("bulletList");
    if (id === "latex.orderedList") return setListStyle("orderedList");
    if (id === "latex.table") {
      insertTable(2, 2);
      return true;
    }
    if (id === "math.palette") {
      insertActions.find((action) => action.id === "math-symbols")?.run();
      return true;
    }
    if (id === "math.inline" || id === "math.display") {
      insertMath(id === "math.display");
      return true;
    }
    if (id.startsWith("math.")) {
      const command = mathCommand(id);
      const custom = getKeyboardPreferences().preferences.customMath?.find(
        (entry) => entry.id === id,
      );
      if (!command && !custom) return false;
      const selected = editor.state.doc.textBetween(
        editor.state.selection.from,
        editor.state.selection.to,
      );
      const edit = custom
        ? customMathEdit(custom, selected, { from: 0, to: selected.length })
        : commandEdit(command!, selected, { from: 0, to: selected.length });
      return insertVisualMath(latexEditingTarget(editor), false, edit.insert);
    }
    const actionId =
      (
        { section: "heading-1", subsection: "heading-2", subsubsection: "heading-3" } as Record<
          string,
          string
        >
      )[id.slice(6)] ?? id.slice(6);
    const action = insertActions.find((entry) => entry.id === actionId);
    if (!action || action.disabled || action.disabledReason) return false;
    action.run();
    return true;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches the latex and math shortcut host to the editor DOM node until unmount
  useEffect(() => {
    if (!editor) return;
    return attachShortcutHost(editor.view.dom, ["latex", "math"], {
      capture: true,
      feedback: setShortcutHint,
      accepts: (event, command) => {
        const target = latexEditingTarget(editor);
        return (
          editor.isEditable &&
          target.isEditable &&
          !target.view.composing &&
          event.target instanceof Element &&
          !event.target.closest("input, textarea, select, math-field") &&
          (event.target.closest("[contenteditable]") === target.view.dom ||
            Boolean(command && latexSelectionCommand(command)))
        );
      },
      execute: (id) => shortcutAction(id),
    });
  }, [editor, shortcutAction]);
  const renameDocumentLabel = (before: string, after: string, fieldId?: string) => {
    if (!editor || !flushTypingRef.current() || !flushSourceEditRef.current()) return false;
    const expected = currentSource.current;
    const result = renameLatexLabel(expected, before, after);
    if ("error" in result) {
      setNotice(result.error);
      return false;
    }
    // A reference inside source Visual cannot edit is renamed in Source, or not at all.
    if (!latexSourceEditKeepsLocks(projection.current, result.edit)) {
      setNotice(gt`This label is also used in LaTeX source. Rename it in Source.`);
      return false;
    }
    const { from, to } = editor.state.selection;
    if (!commitDocumentSource(result.edit, fieldId)) return false;
    editor.commands.setTextSelection({
      from: Math.min(from, editor.state.doc.content.size),
      to: Math.min(to, editor.state.doc.content.size),
    });
    setNotice(null);
    return true;
  };
  /** Pasted bytes written where typing at the caret goes, when the result reads as `nodes` there. */
  const pasteExactSource = (bytes: string, nodes: readonly JSONContent[]) => {
    if (!editor || !flushTypingRef.current() || !flushSourceEditRef.current()) return false;
    const { state } = editor;
    const fragment = ProseMirrorFragment.fromArray(
      nodes.map((node) => editor.schema.nodeFromJSON(node)),
    );
    const expected = state.tr.replaceSelection(new Slice(fragment, 0, 0));
    const marked = state.tr.insertText(LATEX_PASTE_MARKER);
    const content = pendingVisualContent(marked.doc, state.doc);
    const typed =
      content &&
      applyDocumentChange.current(currentSource.current, projection.current, content, {
        origins: latexBlockOrigins(
          latexEditsAfter(editRanges.current, [marked]),
          marked.doc,
          projection.current.blocks.length,
        ),
      });
    const pasted = latexPasteAtCut(
      { bytes, typed: typed?.edit ?? null, nodes },
      lastCut.current,
      LATEX_PASTE_MARKER,
    );
    const edit = latexExactPasteEdit(
      pasted.bytes,
      currentSetupSource.current,
      pasted.typed,
      pasted.nodes,
      props.canEditRoot === true ? (currentSnapshot.current.rootSource ?? null) : null,
    );
    return !!edit && commitDocumentSource(edit, undefined, expected.selection.from);
  };
  /** Whole items taken out, put between items at a position, or both; refused outside a list. */
  const carryListItems = (removed: LatexCarriedItems | null, put: LatexItemsPut | null) => {
    if (!editor || !flushTypingRef.current() || !flushSourceEditRef.current()) return false;
    const source = currentSource.current;
    const place = put
      ? latexItemPlace(editor.state.doc, put.position, projection.current, source, put.opener)
      : null;
    const edit =
      place === "other" || (put && place === null)
        ? null
        : latexCarriedItemsEdit(
            source,
            put?.bytes ?? "",
            removed,
            place,
            currentSetupSource.current,
          );
    if (!edit) setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
    return !!edit && commitDocumentSource(edit);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps refs mirroring the rename label and exact paste callbacks for the title block and paste to call
  useLayoutEffect(() => {
    renameLabelRef.current = renameDocumentLabel;
    pasteExactRef.current = pasteExactSource;
    carryItems.current = carryListItems;
  });
  const addTitleBlock = () => {
    if (!flushTypingRef.current() || !flushSourceEditRef.current()) return;
    const expected = currentSource.current;
    const prepared = prepareLatexDocumentTitle(expected);
    if (!prepared) {
      setTitleHelp(
        gt`This title uses a custom structure. Edit its LaTeX to preserve the existing layout.`,
      );
      return;
    }
    if (commitDocumentSource(prepared.edit)) focusTitleField("title");
  };
  const openTitleField = (field: "title" | "author" | "date") => {
    if (!flushTypingRef.current() || !flushSourceEditRef.current()) return;
    const title = projection.current.blocks.find((block) => block.node.attrs?.kind === "title");
    if (!title) {
      if (!props.source.includes("\\begin{document}") && props.onOpenRoot) {
        props.onOpenRoot("visual");
        return;
      }
      setTitleHelp(
        gt`This document has no title yet. Add one, or open the existing title in Source.`,
      );
      return;
    }
    focusTitleField(field);
  };
  // A title block just added renders a microtask late; its field opens and takes focus
  // once it has, still in this task.
  const focusTitleField = (field: "title" | "author" | "date") => {
    let asked: HTMLElement | null = null;
    moveFocus(
      () => {
        const root = editor?.view.dom.querySelector<HTMLElement>(".scient-latex-title-preview");
        if (!root) return null;
        const target = root.querySelector<HTMLTextAreaElement>(`[aria-label="Document ${field}"]`);
        if (asked !== root) {
          asked = root;
          if (target?.disabled) {
            setTitleHelp(
              `This ${field} contains custom formatting. Edit its LaTeX to preserve that formatting.`,
            );
            return null;
          }
          root.dispatchEvent(new CustomEvent("scient-latex-edit-title", { detail: field }));
        }
        const active = root.ownerDocument.activeElement;
        return active instanceof HTMLElement && root.contains(active) ? active : null;
      },
      { afterRender: true, preventScroll: true },
    );
  };
  const openReferenceManager = useStableCallback((key?: string) => {
    if (!flushTypingRef.current() || !flushSourceEditRef.current()) return;
    setReferencesRequest((previous) => ({
      ...(key ? { key } : {}),
      sequence: previous.sequence + 1,
    }));
    setReferencesOpen(true);
  });
  const applyBibliographyDocument = useStableCallback(
    async (id: string, expected: string, next: string) => {
      if (readOnly || !flushTypingRef.current() || !flushSourceEditRef.current()) return false;
      if ([...pendingFields.current].some((field) => field !== "references")) {
        setNotice(gt`Finish the current document field before saving a reference.`);
        return false;
      }
      const current = currentSource.current;
      const confirm = async () => {
        if ((await props.flushReferenceEdits?.()) !== true) return false;
        const path = id === "root" ? props.rootRelativePath : props.relativePath;
        const published = props.confirmedReferenceSource
          ? props.confirmedReferenceSource()
          : props.documentPersistence
              ?.find((lease) => lease.target.relativePath === path)
              ?.getSnapshot().baselineSource;
        return (
          published != null && bibliographyChangePublished(expected, next, published, "bibitem")
        );
      };
      if (id === "root") {
        const root = currentSnapshot.current.rootSource;
        const merged = root && mergeBibliographySourceEdit(expected, next, root, "bibitem");
        if (!props.canEditRoot || !merged) return false;
        return (
          commitDocumentSource({ source: current, patches: [], root: merged.edit }, "references") &&
          (await confirm())
        );
      }
      const merged = mergeBibliographySourceEdit(expected, next, current, "bibitem");
      if (merged === null || !commitDocumentSource(merged.edit, "references")) return false;
      return confirm();
    },
  );
  const bibliographyDocuments: BibliographyDocument[] = [
    {
      id: "document",
      path: props.relativePath ?? gt`Current document`,
      source: props.source,
      kind: "bibitem",
      readOnly,
      apply: (expected, next) => applyBibliographyDocument("document", expected, next),
    },
  ];
  if (
    !props.source.includes("\\begin{document}") &&
    props.sourceSnapshot.rootSource &&
    props.sourceSnapshot.rootSource !== props.source
  ) {
    bibliographyDocuments.push({
      id: "root",
      path: props.rootRelativePath ?? gt`Root document`,
      source: props.sourceSnapshot.rootSource,
      kind: "bibitem",
      readOnly: readOnly || !props.canEditRoot,
      apply: (expected, next) => applyBibliographyDocument("root", expected, next),
    });
  }
  const openReferenceManagerRef = useRef(openReferenceManager);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the reference-manager opener for the references context to call
  useLayoutEffect(() => {
    openReferenceManagerRef.current = openReferenceManager;
  }, [openReferenceManager]);
  const referencesContext = {
    open: (key?: string) => openReferenceManagerRef.current(key),
    entries: referenceCatalog,
    citationOpener,
  };
  const selectedCitation = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const selection = current?.state.selection;
      return (
        selection instanceof NodeSelection &&
        selection.node.type.name === "latexInlineCommand" &&
        latexCitationParts(String(selection.node.attrs.raw ?? "")) !== null
      );
    },
  });
  /** The picker kept the cursor; put it back before the first change a result makes. */
  const resultSelectionReady = () => insertionTarget.current === null || restoreInsertion();
  /**
   * Adds a line just before `\begin{document}` in the root, unless the setup already has what it
   * brings: a package, or a macro an included file defines.
   */
  const ensureResultPreambleLine = (line: string, present: RegExp) => {
    if (!editor || readOnly || !resultSelectionReady()) return false;
    if (!flushTypingRef.current() || !flushSourceEditRef.current()) return false;
    if (present.test(currentSetupSource.current ?? "")) return true;
    const expected = currentSource.current;
    const root = currentSnapshot.current.rootSource;
    const ownRoot = root == null || root === expected;
    const rootSource = ownRoot ? expected : root;
    if (!rootSource || (!ownRoot && !props.canEditRoot)) return false;
    const end = latexPreambleEnd(rootSource);
    if (rootSource.slice(0, end).includes(line)) return true;
    const lead = end === 0 || rootSource[end - 1] === "\n" ? "" : "\n";
    const patch = latexOwnedSourcePatch(rootSource, end, end, `${lead}${line}\n`);
    if (!patch) return false;
    const edit = { source: rootSource, patches: [patch] };
    return commitDocumentSource(ownRoot ? edit : { source: expected, patches: [], root: edit });
  };
  const insertResultMacro = (macro: { name: string; definition: string; source: string }) => {
    if (!editor || readOnly || !resultSelectionReady()) return false;
    if (
      !editor.state.selection.$from.parent.isTextblock ||
      editor.state.selection instanceof NodeSelection
    )
      return false;
    return editor
      .chain()
      .focus()
      .command(({ tr }) => {
        closeHistory(tr);
        return true;
      })
      .insertContent([
        // Re-projecting after the preamble change drops a paragraph's trailing space.
        ...(/[^\s([{~/-]$/u.test(editor.state.selection.$from.nodeBefore?.text ?? "")
          ? [{ type: "text", text: " " }]
          : []),
        {
          type: "latexInlineCommand",
          attrs: {
            name: "proseMacro",
            argument: macro.name,
            raw: macro.source,
            linkText: macro.definition,
          },
        },
      ])
      .run();
  };
  const documentSettings = (
    <LatexDocumentSettings
      onOpenChange={setSettingsOpen}
      source={props.sourceSnapshot.rootSource ?? props.sourceSnapshot.source}
      disabled={
        readOnly ||
        (props.sourceSnapshot.rootSource != null &&
          props.sourceSnapshot.rootSource !== props.sourceSnapshot.source &&
          !props.canEditRoot)
      }
      onOpenSource={() => {
        settingsSourceAfterClose.current = true;
      }}
      onApply={(draft, original) => {
        if (!flushTypingRef.current() || !flushSourceEditRef.current()) return false;
        const expected = currentSource.current;
        const root = currentSnapshot.current.rootSource;
        const ownRoot = root == null || root === expected;
        const settingsSource = ownRoot ? expected : root;
        if (!settingsSource || settingsSource !== original || (!ownRoot && !props.canEditRoot))
          return false;
        const next = updateLatexDocumentSettingsSource(settingsSource, draft);
        if (next === null) return false;
        const beforeEnd = latexPreambleEnd(settingsSource);
        const afterEnd = latexPreambleEnd(next);
        if (settingsSource.slice(beforeEnd) !== next.slice(afterEnd)) return false;
        const patch = latexOwnedSourcePatch(settingsSource, 0, beforeEnd, next.slice(0, afterEnd));
        const edit = { source: settingsSource, patches: patch ? [patch] : [] };
        return commitDocumentSource(ownRoot ? edit : { source: expected, patches: [], root: edit });
      }}
    />
  );
  const layout = latexVisualLayoutProfile(mathSetupSource);
  const titlePage = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current ? latexEquationReferencesKey.getState(current.state)?.titlePage === true : false,
  });
  const headingStyles = latexDocumentHeadingStyles(layout.documentClass);
  void editorRevision;
  const outline = editor ? latexNavigationEntries(editor.state.doc) : [];
  // `key` identifies where the caret is; `label` is what the footer and screen readers say.
  const selectionContext = ((): { readonly key: string; readonly label: string } => {
    const at = (key: string, label: string) => ({ key, label });
    const caretGt = gt({ context: "where the caret is in the document" });
    if (!editor) return at("Document", caretGt`Document`);
    const selection = editor.state.selection as typeof editor.state.selection & {
      readonly node?: ProseMirrorNode;
    };
    const node = selection.node ?? selection.$from.parent;
    if (mathActive || node.type.name === "latexInlineMath" || node.type.name === "latexDisplayMath")
      return at("Equation", caretGt`Equation`);
    const contentLabel = (item: ProseMirrorNode) => {
      const kind = item.attrs.layout?.kind;
      if (kind === "slideTitle") return at("Slide title", caretGt`Slide title`);
      if (kind === "slide") return at("Slide", caretGt`Slide`);
      return kind === "sourceColumns"
        ? at("Columns", caretGt`Columns`)
        : kind === "macroHeading"
          ? at("Heading", caretGt`Heading`)
          : kind === "fullWidthTitle"
            ? at("Title", caretGt`Title`)
            : kind === "contentGroup"
              ? at("Text", caretGt`Text`)
              : kind === "contentFloat"
                ? item.attrs.layout.floatType === "table"
                  ? at("Table", caretGt`Table`)
                  : at("Figure", caretGt`Figure`)
                : at(String(item.attrs.environment), String(item.attrs.environment));
    };
    if (node.type.name === "latexScientific") return contentLabel(node);
    if (node.type.name === "latexRichPreview") {
      const kind = String(node.attrs.kind ?? "object");
      if (kind !== "scientific") {
        const name = kind[0]!.toUpperCase() + kind.slice(1);
        return at(name, name);
      }
      const environment = node.attrs.environment;
      return environment == null
        ? at("Statement", caretGt`Statement`)
        : at(String(environment), String(environment));
    }
    for (let depth = selection.$from.depth; depth > 0; depth--) {
      const parent = selection.$from.node(depth);
      if (parent.type.name === "latexScientific") return contentLabel(parent);
    }
    if (node.type.name === "heading") {
      const level = String(node.attrs.level ?? 1);
      return at(`heading-${level}`, gt`Heading ${{ level }}`);
    }
    if (node.type.name === "bulletList" || node.type.name === "orderedList")
      return at("List", caretGt`List`);
    return at("Body text", gt`Body text`);
  })();
  const pageHeight = layout.paperHeightIn * CSS_PIXELS_PER_INCH;
  const paperWidth = layout.paperWidthIn * CSS_PIXELS_PER_INCH;
  const landscapePages = (() => {
    const contains = (node: JSONContent): boolean =>
      node.attrs?.layout?.kind === "landscape" || (node.content?.some(contains) ?? false);
    return contains(initial.content);
  })();
  const canvasWidth = landscapePages ? Math.max(paperWidth, pageHeight) : paperWidth;
  // Fit width never shows body text under 12 px. A narrower panel gets a page of its own
  // width: the side margins shrink first, to 1 em, and then the text column.
  const bodyPixels = (layout.fontSizePt * CSS_PIXELS_PER_INCH) / TEX_POINTS_PER_INCH;
  const readableZoom = 12 / bodyPixels;
  // A rotated sheet stays only where it fits readably; otherwise portrait pages keep
  // the floor and a landscape region takes its own page at their width.
  const rotate = landscapePages && fitZoom >= readableZoom;
  const portraitZoom = rotate ? fitZoom : (fitZoom * canvasWidth) / paperWidth;
  const screenPage: LatexScreenPage = (() => {
    if (zoomMode !== "fit" || rotate || (!landscapePages && fitZoom >= readableZoom)) return null;
    const { paperWidthIn, marginLeftIn, marginRightIn } = layout;
    if (portraitZoom >= readableZoom) return { paperWidthIn, marginLeftIn, marginRightIn };
    const width = (portraitZoom * paperWidth) / readableZoom;
    const margins = (layout.marginLeftIn + layout.marginRightIn) * CSS_PIXELS_PER_INCH;
    const kept = Math.min(margins, Math.max(2 * bodyPixels, width - (paperWidth - margins)));
    const left = margins > 0 ? (layout.marginLeftIn * CSS_PIXELS_PER_INCH) / margins : 0.5;
    return {
      paperWidthIn: width / CSS_PIXELS_PER_INCH,
      marginLeftIn: (kept * left) / CSS_PIXELS_PER_INCH,
      marginRightIn: (kept * (1 - left)) / CSS_PIXELS_PER_INCH,
    };
  })();
  const shownWidth = screenPage ? screenPage.paperWidthIn * CSS_PIXELS_PER_INCH : canvasWidth;
  const notifyLayoutConfig = useEffectEvent((..._changes: readonly unknown[]) => {
    shownPage.current = screenPage;
    editor?.view.dom.dispatchEvent(new Event("scient-latex-layout-config"));
  });
  const screenPageKey = JSON.stringify(screenPage);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the layout configuration into the editor plugin state
  useLayoutEffect(() => {
    notifyLayoutConfig(editor, layout, screenPageKey);
  }, [editor, layout, screenPageKey]);
  const texPixels = (points: number) => `${(points * CSS_PIXELS_PER_INCH) / TEX_POINTS_PER_INCH}px`;
  const paperColors = Object.fromEntries(
    Object.entries(latexDocumentColors(mathSetupSource)).map(([name, value]) => [
      `--scient-color-${name}`,
      value,
    ]),
  );
  const documentLinks = latexDocumentLinkColors(mathSetupSource);
  const graphicSearchPaths = latexGraphicsPaths(mathSetupSource);
  const paperStyle = {
    ...paperColors,
    "--scient-latex-link-color": documentLinks.link,
    "--scient-latex-citation-color": documentLinks.citation,
    "--scient-latex-url-color": documentLinks.url,
    "--scient-latex-link-frame": documentLinks.linkFrame,
    "--scient-latex-url-frame": documentLinks.urlFrame,
    "--scient-latex-citation-frame": documentLinks.citationFrame,
    "--scient-latex-link-frame-width": documentLinks.frameWidth,
    // A list in another file cannot be ordered against the main file's body.
    ...latexListLabelStyle(
      props.sourceSnapshot.setupSource,
      props.sourceSnapshot.setupSource === props.sourceSnapshot.source,
    ),
    ...Object.fromEntries(
      Object.entries(latexVisualFontMetrics(layout.baseFontPt)).flatMap(
        ([name, [size, baseline]]) => [
          [`--scient-latex-size-${name}`, texPixels(size)],
          [`--scient-latex-baseline-${name}`, texPixels(baseline)],
        ],
      ),
    ),
    ...Object.fromEntries(
      Object.entries(layout.lists).flatMap(([kind, list]) => [
        [`--scient-latex-${kind}-topsep`, `${list.topSepEm}em`],
        [`--scient-latex-${kind}-itemsep`, `${list.itemSepEm + list.parsepEm}em`],
        [`--scient-latex-${kind}-parsep`, `${list.parsepEm}em`],
        [`--scient-latex-${kind}-leftmargin`, `${list.leftMarginEm}em`],
        [`--scient-latex-${kind}-nested-topsep`, `${(list.nested ?? list).topSepEm}em`],
        [
          `--scient-latex-${kind}-nested-itemsep`,
          `${(list.nested ?? list).itemSepEm + (list.nested ?? list).parsepEm}em`,
        ],
        [`--scient-latex-${kind}-nested-parsep`, `${(list.nested ?? list).parsepEm}em`],
        [`--scient-latex-${kind}-nested-leftmargin`, `${(list.nested ?? list).leftMarginEm}em`],
      ]),
    ),
    "--scient-latex-paper-width": `${screenPage ? shownWidth : paperWidth}px`,
    "--scient-latex-canvas-width": `${shownWidth}px`,
    ...(screenPage ? { "--scient-latex-landscape-width": "auto" } : {}),
    "--scient-latex-paper-height": `${pageHeight}px`,
    "--scient-latex-text-height": `calc(${pageHeight}px - ${layout.marginTopIn + layout.marginBottomIn}in)`,
    "--scient-latex-margin-top": `${layout.marginTopIn}in`,
    "--scient-latex-margin-right": `${screenPage?.marginRightIn ?? layout.marginRightIn}in`,
    "--scient-latex-margin-bottom": `${layout.marginBottomIn}in`,
    "--scient-latex-margin-left": `${screenPage?.marginLeftIn ?? layout.marginLeftIn}in`,
    "--scient-latex-font-size": texPixels(layout.fontSizePt),
    "--scient-latex-normal-ex": texPixels(layout.fontSizePt * 0.43056),
    "--scient-latex-font-family": layout.fontFamily,
    "--scient-latex-sans-font": layout.sansFontFamily,
    "--scient-latex-mono-font": layout.monoFontFamily,
    "--scient-latex-hebrew-font": latexLanguageFont(
      documentLanguage.hebrewFont,
      '"David", "Noto Serif Hebrew", serif',
    ),
    "--scient-latex-english-font": latexLanguageFont(
      documentLanguage.englishFont,
      '"KaTeX_Main", "Cambria", serif',
    ),
    "--scient-latex-text-direction": documentLanguage.directionKnown
      ? documentLanguage.direction
      : "ltr",
    "--scient-latex-paragraph-direction": documentLanguage.directionKnown
      ? documentLanguage.direction
      : "ltr",
    "--scient-latex-math-text-font":
      documentLanguage.main === "hebrew"
        ? "var(--scient-latex-hebrew-font)"
        : "var(--scient-latex-english-font)",
    "--scient-latex-text-align": layout.textAlign,
    "--scient-latex-column-gap": texPixels(layout.columnGapPt),
    "--scient-latex-column-rule": texPixels(layout.columnRulePt),
    "--scient-latex-section-size": texPixels(layout.sectionSizePt),
    "--scient-latex-section-before": layout.sectionBefore || undefined,
    "--scient-latex-section-after": layout.sectionAfter || undefined,
    "--scient-latex-subsection-size": texPixels(layout.subsectionSizePt),
    "--scient-latex-subsubsection-size": texPixels(layout.subsubsectionSizePt),
    "--scient-latex-title-size": texPixels(layout.titleSizePt),
    "--scient-latex-author-size": texPixels(layout.authorSizePt),
    "--scient-latex-line-height": String(layout.lineHeight),
    "--scient-latex-par-indent": texPixels(layout.paragraphIndentEm * layout.fontSizePt),
    "--scient-latex-par-gap": texPixels(layout.paragraphGapEm * layout.fontSizePt),
    "--scient-latex-theorem-sep": texPixels(
      layout.baseFontPt === 12 ? 10 : layout.baseFontPt === 11 ? 9 : 8,
    ),
    "--scient-latex-proof-sep": texPixels(6),
    "--scient-latex-theorem-head-sep": texPixels(5),
  } as CSSProperties;

  const measureFitZoom = useStableCallback(() => {
    const scroll = visualScroll.current;
    if (!scroll) return null;
    const scale = pdfFitWidthScale(scroll.clientWidth, canvasWidth);
    // Hidden or temporarily collapsed panes must not replace the last usable fit.
    if (scale === null || Math.round(scale * 100) <= 0) return null;
    return scale;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the scroll DOM node width and observes its resize to keep fit-zoom current
  useLayoutEffect(() => {
    const scroll = visualScroll.current;
    if (!scroll) return;
    // Fit before the first paint rather than waiting for ResizeObserver delivery.
    const scale = pdfFitWidthScale(scroll.clientWidth, canvasWidth);
    if (scale !== null && Math.round(scale * 100) > 0) setFitZoom(scale);
    return observeLatexWidth(scroll, (width) => {
      const scale = pdfFitWidthScale(width, canvasWidth);
      if (scale !== null && Math.round(scale * 100) > 0) setFitZoom(scale);
    });
  }, [canvasWidth]);

  const zoom =
    zoomMode === "fit" ? (screenPage ? Math.max(readableZoom, portraitZoom) : fitZoom) : zoomMode;
  const readingNavigation = useStableCallback(() => {
    if (editor && !editor.isDestroyed) cancelLatexReadingPosition(editor.view);
  });
  const changeZoom = useLatexPinchZoom(visualScroll, zoom, setZoomMode, readingNavigation);
  const fitWidth = () => {
    // The resize observer may not have delivered the pane's latest dimensions yet.
    const scale = measureFitZoom() ?? fitZoom;
    changeZoom(scale, () => {
      setFitZoom(scale);
      setZoomMode("fit");
    });
  };
  const runReaderAction = (command: string) => {
    if (command === "pdf.find") setSearchFocus((request) => request + 1);
    else if (command === "pdf.zoomIn") applyPdfZoomStep(zoom, "in", changeZoom);
    else if (command === "pdf.zoomOut") applyPdfZoomStep(zoom, "out", changeZoom);
    else if (command === "pdf.actualSize") changeZoom(1);
    else return false;
    return true;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the reader action callback for the shortcut host to call
  useLayoutEffect(() => {
    readerAction.current = runReaderAction;
  });
  // The zoomed paper is scaled by a transform, which does not size its frame.
  const syncZoomFrame = useStableCallback((scale: number = zoom) => {
    const frame = zoomFrame.current;
    const stage = paperStage.current;
    if (!frame || !stage) return;
    if (measuredStage.current?.element !== stage)
      measuredStage.current = { element: stage, height: stage.offsetHeight };
    const height = `${measuredStage.current.height * scale}px`;
    if (frame.style.height !== height) frame.style.height = height;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs the zoom frame DOM height to the paper stage via a ResizeObserver until unmount
  useLayoutEffect(() => {
    syncZoomFrameRef.current = syncZoomFrame;
    const stage = paperStage.current;
    if (!stage) return;
    syncZoomFrame();
    return observeResize(stage, (entries) => {
      const entry = entries.find((value) => value.target === stage);
      if (!entry) return;
      const height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
      if (measuredStage.current?.element === stage && measuredStage.current.height === height)
        return;
      measuredStage.current = { element: stage, height };
      syncZoomFrame();
      editor?.view.dom.dispatchEvent(new Event("scient-latex-layout"));
    });
  }, [syncZoomFrame, editor]);
  // The resize observer cannot see a zoom change: the transform leaves the stage's size alone.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resizes the zoom frame DOM node when the zoom changes
  useLayoutEffect(() => syncZoomFrame(zoom), [syncZoomFrame, zoom]);

  // Load the rest of the document around its first blocks.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the progressive loading plan into the editor DOM and restores the reading position until unmount
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const view = editor.view;
    const plan = loadingPlan.current;
    if (!plan) {
      // The whole document fit the opening; it still returns to where it was read.
      restoreLatexReadingPosition(readingKey, view, 0);
      return () => cancelLatexReadingPosition(view);
    }
    view.dom.setAttribute("data-latex-loading", "true");
    // Typing, pasting or entering a nested field loads the rest at once, so
    // the input lands; a key never waits for slices or is dropped. Blocks added
    // above would move the content the input points at: the scroll keeps it in
    // place, and a drop whose target cannot be kept under the pointer is refused.
    const topOf = (position: number) => {
      try {
        return view.coordsAtPos(position).top;
      } catch {
        return null;
      }
    };
    // A click in the same batch as the keys has moved the browser's caret, but
    // the editor reads it only after this listener; loading maps the old one.
    const readLiveSelection = () => {
      const live = (view.root as Document).getSelection?.();
      const { anchorNode, focusNode } = live ?? {};
      if (!live || !anchorNode || !focusNode) return;
      const inside = (node: globalThis.Node) => {
        const element = node instanceof HTMLElement ? node : node.parentElement;
        return element?.closest("[contenteditable]") === view.dom;
      };
      if (!inside(anchorNode) || !inside(focusNode)) return;
      try {
        const anchor = view.posAtDOM(anchorNode, live.anchorOffset);
        const head = view.posAtDOM(focusNode, live.focusOffset);
        const { selection, doc } = view.state;
        if (selection.anchor === anchor && selection.head === head) return;
        view.dispatch(
          view.state.tr.setSelection(TextSelection.between(doc.resolve(anchor), doc.resolve(head))),
        );
      } catch {
        // A point the editor does not draw keeps the editor's own selection.
      }
    };
    const completeForInput = (event: Event) => {
      const pointer =
        event instanceof DragEvent ? { left: event.clientX, top: event.clientY } : null;
      if (!pointer) readLiveSelection();
      const target = pointer ? view.posAtCoords(pointer)?.pos : view.state.selection.head;
      const top = target === undefined ? null : topOf(target);
      const mapping = loader.complete();
      const scroll = view.dom.closest<HTMLElement>(".scient-latex-visual-scroll");
      const mapped = target === undefined || !mapping ? null : mapping.map(target);
      const now = mapped === null ? null : topOf(mapped);
      if (scroll && top !== null && now !== null) scroll.scrollTop += now - top;
      if (mapped !== null) anchorLatexReadingLine(view, mapped, top);
      if (pointer && (mapped === null || view.posAtCoords(pointer)?.pos !== mapped)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const completeForField = (event: Event) => {
      if (event.target === view.dom || !(event.target instanceof HTMLElement)) return;
      loader.complete();
      if (loadingPlan.current) event.target.blur();
    };
    const inputEvents = ["keydown", "beforeinput", "paste", "drop"] as const;
    for (const type of inputEvents)
      view.dom.addEventListener(type, completeForInput, { capture: true });
    view.dom.addEventListener("focusin", completeForField);
    const stopListening = () => {
      for (const type of inputEvents)
        view.dom.removeEventListener(type, completeForInput, { capture: true });
      view.dom.removeEventListener("focusin", completeForField);
    };
    syncZoomFrameRef.current();
    restoreLatexReadingPosition(readingKey, view, plan.start);
    const finish = () => {
      loadingPlan.current = null;
      stopLoading.current = null;
      // The input that ended loading is applied before React renders again.
      editBlocked.current = surfaceBlocked.current;
      stopListening();
      view.dom.removeAttribute("data-latex-loading");
      setLoading(false);
    };
    const loader = loadLatexVisualDocument(editor, plan, {
      onDone: (complete) => {
        if (editor.isDestroyed) {
          loadingPlan.current = null;
          return;
        }
        finish();
        // Interrupted by another change: edits must never start from a partial
        // document, so reconcile against the whole projection.
        if (!complete) installProjection(projection.current, true);
      },
    });
    stopLoading.current = () => {
      loader.cancel();
      finish();
    };
    return () => {
      cancelLatexReadingPosition(view);
      loader.cancel();
      stopLoading.current = null;
      stopListening();
    };
  }, [editor, readingKey, installProjection]);
  // Page markers from the last build, placed while the source is exactly the
  // one that build compiled; afterwards they follow edits as hints.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies page anchor markers into the editor state when anchors for this source arrive
  useEffect(() => {
    const anchors = props.pageAnchors;
    if (!editor || editor.isDestroyed || loading || !anchors) return;
    if (latexPageMarkersKey.getState(editor.state)?.key === anchors.key) return;
    if (anchors.source !== currentSource.current) return;
    const markers = latexPageMarkersFromSource(
      editor.state.doc,
      projection.current.blocks,
      anchors,
    );
    if (markers) setLatexPageMarkers(editor.view, markers);
  }, [editor, loading, props.pageAnchors]);
  // Remember where the document is read, so reopening it returns there.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers the reading position from scroll events on the scroll DOM node until unmount
  useEffect(() => {
    const scroll = visualScroll.current;
    if (!scroll || !editor || loading) return;
    let frame = 0;
    const remember = () => {
      frame = 0;
      if (!editor.isDestroyed) rememberLatexReadingPosition(readingKey, editor.view);
    };
    const scrolled = () => {
      if (!frame) frame = requestAnimationFrame(remember);
    };
    scroll.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      scroll.removeEventListener("scroll", scrolled);
      cancelAnimationFrame(frame);
    };
  }, [editor, loading, readingKey]);

  // Pages come from the last compiled PDF; Visual itself is continuous paper.
  const pageCount =
    useEditorState({
      editor,
      selector: ({ editor: current }) =>
        current
          ? (latexPagedKey.getState(current.state)?.plan?.pages ?? latexPageCount(current.state))
          : 0,
    }) ?? 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the visible page from scroll position against the editor DOM until unmount
  useEffect(() => {
    const scroll = visualScroll.current;
    if (!scroll || !editor || pageCount === 0) return;
    let frame = 0;
    let pageBuild = latexPagedKey.getState(editor.state)?.revision ?? null;
    const update = () => {
      frame = 0;
      if (editor.isDestroyed || pageBuild === null) return;
      const box = scroll.getBoundingClientRect();
      const paper = editor.view.dom.getBoundingClientRect();
      const hit = editor.view.posAtCoords({
        left: paper.left + paper.width / 2,
        top: Math.max(box.top, paper.top) + 8,
      });
      // Pages sharing the block under the top keep the page asked for.
      const planned = latexPagedKey.getState(editor.state)?.plan;
      const scale = editor.view.dom.getBoundingClientRect().width / editor.view.dom.offsetWidth;
      const pages = planned
        ? [
            Math.max(
              1,
              Math.min(planned.pages, pagedSheetAt(planned, (box.top - paper.top) / scale) + 1),
            ),
          ]
        : hit
          ? latexPagesAt(editor.state, hit.pos)
          : [];
      if (pages.length)
        setCurrentPage((current) => (pages.includes(current) ? current : pages[0]!));
    };
    const scrolled = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    // A new build's markers can move pages without changing their count. The
    // plan's revision changes as paragraphs are typed; following it here keeps
    // typing from rendering the whole editor.
    const rebuilt = () => {
      const revision = latexPagedKey.getState(editor.state)?.revision ?? null;
      if (revision === pageBuild) return;
      pageBuild = revision;
      scrolled();
    };
    scroll.addEventListener("scroll", scrolled, { passive: true });
    editor.on("transaction", rebuilt);
    update();
    return () => {
      scroll.removeEventListener("scroll", scrolled);
      editor.off("transaction", rebuilt);
      cancelAnimationFrame(frame);
    };
  }, [editor, pageCount]);

  // The same character styles, in the same order, as the Markdown Formatting card. Bold, italic
  // and code also act inside math; the others apply to prose only.
  // Inline formatting acts on text; on an object (title, figure, equation) it is off.
  const editingPresentation = useLatexEditingPresentation(
    editor,
    latexVisualLayoutProfile(mathSetupSource).baseFontPt,
  );
  const editingTarget = editingPresentation.editor;
  const formattingAvailable = editingPresentation.formattingAvailable;
  const proseFormat = (
    id: string,
    command: WritingCommandId,
    active: boolean,
  ): LatexFormatAction => ({
    id,
    label: messages(WRITING_COMMAND_LABELS[command]),
    icon: <WritingCommandIcon command={command} />,
    action: () => shortcutAction(id, false),
    active,
    preserveIconWeight: false,
    disabled: !formattingAvailable,
  });
  const formatActions: readonly LatexFormatAction[] = [
    {
      id: "latex.bold",
      mathFormat: "bold" as const,
      label: messages(WRITING_COMMAND_LABELS.bold),
      icon: <WritingCommandIcon command="bold" />,
      action: () => shortcutAction("latex.bold", false),
      active: editingPresentation.bold,
      preserveIconWeight: true,
      disabled: !formattingAvailable,
    },
    {
      id: "latex.italic",
      mathFormat: "italic" as const,
      label: messages(WRITING_COMMAND_LABELS.italic),
      icon: <WritingCommandIcon command="italic" />,
      action: () => shortcutAction("latex.italic", false),
      active: editingPresentation.italic,
      preserveIconWeight: false,
      disabled: !formattingAvailable,
    },
    proseFormat("latex.underline", "underline", editingPresentation.underline),
    proseFormat("latex.strike", "strikethrough", editingPresentation.strike),
    {
      id: "latex.inlineCode",
      mathFormat: "monospace" as const,
      label: mathActive ? gt`Monospace` : messages(WRITING_COMMAND_LABELS.inlineCode),
      icon: <WritingCommandIcon command="inlineCode" />,
      action: () => shortcutAction("latex.inlineCode", false),
      active: editingPresentation.code,
      preserveIconWeight: true,
      disabled: !formattingAvailable,
    },
  ];

  const singleFile = props.singleFileDocument !== false;
  // Show what storage holds after a choice.
  const settleRecovery = (shown: LatexVisualRecovery, resolved: boolean) => {
    if (shown.parked) {
      setRecovery(readStoredRecovery(props.draftKey, props.projectRecovery));
      return;
    }
    // Still waiting in its live slot: the editor stays read-only.
    if (!resolved && isRecoveryStored(props.draftKey, shown)) return;
    setRecovery(null);
    setRereadStartup(true);
  };
  const applyRecovery = (comparedSource: string) => {
    if (recovery?.source == null) return false;
    // Another view may have resolved or replaced this entry meanwhile.
    if (!isRecoveryStored(props.draftKey, recovery)) {
      settleRecovery(recovery, false);
      return false;
    }
    if (!canApplyRecovery(recovery, comparedSource, { source: props.source, singleFile }))
      return false;
    // Writing done since must be part of the source the user compared. If any
    // of it was still unconverted or unpublished, the comparison is out of date.
    if (!flushTypingRef.current() || !flushSourceEditRef.current()) return false;
    if (currentSource.current !== comparedSource) return false;
    // Saved against the exact source the user compared. If the file moved
    // since, the revision-checked save refuses and the bar shows the new state.
    // Separate edits around the notes and pieces between them, when that is unambiguous.
    const edit = latexRecoveryEdit(projection.current, comparedSource, recovery.source);
    // Recovered work never writes over a locked piece, a definition or a source block; the
    // record stays for Compare and Copy.
    if (!latexSourceEditKeepsLocks(projection.current, edit)) {
      setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
      return false;
    }
    const outcome = acceptSourceEdit(edit);
    if (!outcome.accepted) return false;
    const recovered = projectLatexVisualDocument(
      outcome.snapshot.source,
      0,
      outcome.snapshot.setupSource,
    );
    if (editor) {
      const next = editor.schema.nodeFromJSON(recovered.content);
      applying.current = true;
      runThenCleanUp(
        () => {
          editor.view.dispatch(
            closeHistory(editor.state.tr)
              .step(
                new LatexSourceStep(
                  0,
                  editor.state.doc.content.size,
                  new Slice(next.content, 0, 0),
                  { edit, inverse: outcome.inverseEdit },
                ),
              )
              .setMeta("preventUpdate", true),
          );
          editor.view.dispatch(closeHistory(editor.state.tr));
        },
        () => {
          applying.current = false;
        },
      );
    }
    installProjection(recovered, false);
    // The recovered work stays recoverable until its save is acknowledged.
    const resolved = journalAppliedRecovery(
      props.draftKey,
      { ...recovery, source: outcome.snapshot.source },
      { source: comparedSource, revision: sourceRevision.current },
    );
    settleRecovery(recovery, resolved);
    return true;
  };
  const discardRecovery = () => {
    if (!recovery) return;
    // Remove only the record this bar shows; any other waiting work is shown next.

    const removed = removeRecovery(props.draftKey, recovery);
    if (removed && rawInputRecovery.current?.identity === recovery.identity) {
      if (rawInputPersistedRecovery.current !== null)
        removeRecovery(props.draftKey, rawInputPersistedRecovery.current);
      rawInputPersistedRecovery.current = null;
      rawInputRecovery.current = null;
      reportDraft("block-source", false);
      setBlockSource(null);
    }
    settleRecovery(recovery, removed);
  };

  const openBlockSource = (position: number) => {
    if (rawInputAccepted.current) {
      finishRawCheckpoint.current();
      return;
    }
    if (
      blockSource &&
      blockSource.draft !== blockSource.original &&
      blockSource.position !== position
    ) {
      setNotice(gt`Apply or cancel this LaTeX draft before opening another block.`);
      return;
    }
    if (!flushTypingRef.current() || !flushSourceEditRef.current()) return;
    if (!editor) return;
    // Source IDs reflect the previous projection until the next renderer install.
    // The node view's live position follows insertions and deletions immediately.
    const block = projectedBlockAt(editor.state.doc, editor.state.doc.resolve(position).index(0));
    const node = editor.state.doc.nodeAt(position);
    if (
      !block ||
      block.editable ||
      node?.type.name !== "latexRawBlock" ||
      node.attrs.raw !== block.source
    )
      return;
    rawInputInteraction.current = randomUUID();
    rawInputRecovery.current = null;
    rawInputPersistedRecovery.current = null;
    rawInputAccepted.current = false;
    setRawCheckpointPending(false);
    // The source field opens and takes focus in this task, so the next keys reach it.
    flushSync(() =>
      setBlockSource({
        id: block.id,
        position,
        baseSource: currentSource.current,
        snapshotId: currentSnapshot.current.id,
        original: block.source,
        draft: block.source,
      }),
    );
    editor.commands.setNodeSelection(position);
    moveFocus(() =>
      editor.isDestroyed
        ? null
        : editor.view.dom.querySelector<HTMLElement>(
            `[aria-label=${JSON.stringify(gt`Block LaTeX source`)}]`,
          ),
    );
  };
  const retireRawInput = () => {
    rawInputAccepted.current = false;
    setRawCheckpointPending(false);
    const retained = rawInputRecovery.current;
    if (retained === null) return;
    removeRecovery(props.draftKey, retained);
    if (rawInputPersistedRecovery.current !== null)
      removeRecovery(props.draftKey, rawInputPersistedRecovery.current);
    rawInputPersistedRecovery.current = null;
    rawInputRecovery.current = null;
    // A quota failure exposes the in-memory copy in the recovery bar.
    // Cancelling that exact draft must also release its read-only fallback.
    setRecovery((shown) =>
      shown?.identity === retained.identity
        ? readStoredRecovery(props.draftKey, props.projectRecovery)
        : shown,
    );
  };
  const finishRawInputCheckpoint = () => {
    if (!rawInputAccepted.current) return true;
    if (!flushVisualDraft(props.draftKey)) return false;
    retireRawInput();
    reportDraft("block-source", false);
    setBlockSource(null);
    return true;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the raw-input checkpoint callback for handlers to call
  useLayoutEffect(() => {
    finishRawCheckpoint.current = finishRawInputCheckpoint;
  });
  const blockSourceContext = {
    active: blockSource,
    disabled: readOnly,
    checkpointPending: rawCheckpointPending,
    open: openBlockSource,
    remove: (position: number, original: string) => {
      if (!editor || readOnly || !editor.isEditable || editor.isDestroyed) return;
      if (rawInputAccepted.current) return;
      if (!flushTypingRef.current() || !flushSourceEditRef.current()) return;
      const ownDraft = blockSource?.position === position;
      if (
        deferredSource.current ||
        [...pendingFields.current].some(
          (id) =>
            id !== "ordinary-text" &&
            id !== "source-publication" &&
            !(ownDraft && id === "block-source"),
        )
      ) {
        setNotice(gt`Finish or cancel the other draft before deleting this source block.`);
        return;
      }
      if (position < 0 || position >= editor.state.doc.content.size) return;
      const current = editor.state.doc.nodeAt(position);
      const block = projectedBlockAt(editor.state.doc, editor.state.doc.resolve(position).index(0));
      const expected = currentSource.current;
      if (
        !block ||
        (current?.type.name === "latexRawBlock" ? block.editable : !isLatexSmallPiece(current)) ||
        current?.attrs.raw !== original ||
        block.source !== original ||
        (ownDraft &&
          (blockSource.baseSource !== expected ||
            blockSource.snapshotId !== currentSnapshot.current.id))
      ) {
        setNotice(gt`This source block changed. Reopen it before deleting it.`);
        return;
      }
      const edit = latexVisualBlockSourceEdit(expected, block, "");
      if (!edit || !commitDocumentSource(edit, ownDraft ? "block-source" : undefined, position))
        return;
      retireRawInput();
      reportDraft("block-source", false);
      setBlockSource(null);
      preserveLatexCaret(editor.view);
      editor.commands.focus(undefined, { scrollIntoView: false });
    },
    change: (draft: string) => {
      if (rawInputAccepted.current) return;
      const changed = draft !== blockSource?.original;
      if (changed) {
        const retained = parkUnappliedInput(
          props.draftKey,
          draft,
          rawInputInteraction.current,
          rawInputPersistedRecovery.current,
        );
        rawInputRecovery.current = retained;
        if (retained.parked) rawInputPersistedRecovery.current = retained;
        if (!retained.parked) setRecovery(retained);
      } else retireRawInput();
      reportDraft("block-source", changed);
      setBlockSource((previous) => (previous ? { ...previous, draft } : null));
    },
    close: () => {
      if (rawInputAccepted.current) {
        finishRawCheckpoint.current();
        return;
      }
      retireRawInput();
      reportDraft("block-source", false);
      setBlockSource(null);
    },
    apply: () => {
      if (!blockSource || readOnly) return;
      if (rawInputAccepted.current) {
        finishRawCheckpoint.current();
        return;
      }
      const block = projection.current.blocks.find((item) => item.id === blockSource.id);
      if (
        !block ||
        block.source !== blockSource.original ||
        currentSource.current !== blockSource.baseSource ||
        currentSnapshot.current.id !== blockSource.snapshotId
      ) {
        setNotice(
          gt`This block changed outside Visual. Copy your draft, then reopen the current block.`,
        );
        return;
      }
      const expected = currentSource.current;
      const edit = latexVisualBlockSourceEdit(expected, block, blockSource.draft);
      if (!edit || !commitDocumentSource(edit, "block-source")) {
        setNotice(
          gt`The LaTeX draft has not been saved. Resolve the file conflict and try Apply again.`,
        );
        return;
      }
      // Do not retire unapplied input until the accepted source has a durable copy.
      checkpointSource(currentSnapshot.current);
      rawInputAccepted.current = true;
      setRawCheckpointPending(true);
      if (!finishRawCheckpoint.current())
        setNotice(
          gt`The source accepted this draft, but its recovery checkpoint is not durable yet.`,
        );
    },
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps refs mirroring the source box Delete and Cancel for the editor's keys
  useLayoutEffect(() => {
    removeRawBlock.current = blockSourceContext.remove;
    closeRawDraft.current = blockSource ? blockSourceContext.close : null;
  });
  // Only an explicit Apply or a selected-piece Delete writes a locked atom's bytes.
  const applySourcePiece = useStableCallback(
    (position: number, original: string, draft: string, owner?: string): boolean => {
      if (!editor || readOnly || !editor.isEditable || editor.isDestroyed) return false;
      if (!flushTypingRef.current() || !flushSourceEditRef.current()) return false;
      const doc = editor.state.doc;
      if (position < 0 || position >= doc.content.size) return false;
      const node = doc.nodeAt(position);
      const index = doc.resolve(position).index(0);
      let start = 1;
      for (let at = 0; at < index; at++) start += doc.child(at).nodeSize;
      let occurrence = -1;
      let seen = 0;
      doc.maybeChild(index)?.descendants((child, offset) => {
        if (occurrence >= 0) return false;
        if (start + offset === position) occurrence = seen;
        else if (isLatexGuardedAtom(child)) seen += 1;
        return occurrence < 0;
      });
      const edit =
        node && isLatexGuardedAtom(node) && node.attrs.raw === original && occurrence >= 0
          ? latexSourcePieceEdit(
              currentSource.current,
              projection.current,
              index,
              occurrence,
              original,
              draft,
            )
          : null;
      if (!edit) {
        // The piece is still where it was: the draft itself cannot be written there.
        const located =
          occurrence >= 0 &&
          latexSourcePieceEdit(
            currentSource.current,
            projection.current,
            index,
            occurrence,
            original,
            original,
          ) !== null;
        setNotice(
          located
            ? gt`This edit is unavailable in Visual. Edit this part in Source.`
            : gt`This LaTeX changed. Copy your draft, then open it again.`,
        );
        return false;
      }
      if (!commitDocumentSource(edit, owner, position)) return false;
      setNotice(null);
      return true;
    },
  );
  // An open piece draft, captured with the source it was opened on. Unapplied text is
  // parked like a raw block's, so a redraw or a refusal never loses it.
  const [pieceSource, setPieceSource] = useState<{
    readonly position: number;
    readonly original: string;
    readonly baseSource: string;
    readonly snapshotId: string;
    readonly draft: string;
  } | null>(null);
  const pieceInput = useRef<{
    interaction: string;
    recovery: LatexVisualRecovery | null;
    persisted: LatexVisualRecovery | null;
  }>({ interaction: "", recovery: null, persisted: null });
  const releasePieceInput = (keep: boolean) => {
    const { recovery: retained, persisted } = pieceInput.current;
    pieceInput.current = { interaction: "", recovery: null, persisted: null };
    reportDraft("piece-source", false);
    setPieceSource(null);
    if (keep) {
      // Shown in the recovery bar for View and Copy.
      if (retained) setRecovery((shown) => shown ?? retained);
      return;
    }
    if (retained) removeRecovery(props.draftKey, retained);
    if (persisted && persisted !== retained) removeRecovery(props.draftKey, persisted);
    if (retained)
      setRecovery((shown) =>
        shown?.identity === retained.identity
          ? readStoredRecovery(props.draftKey, props.projectRecovery)
          : shown,
      );
  };
  const pieceShown = (draft: { position: number }) => {
    const node = editor?.state.doc.nodeAt(draft.position);
    return !!node && isLatexGuardedAtom(node);
  };
  const sourcePieceContext = {
    active: pieceSource,
    open: (position: number, original: string) => {
      if (!editor || readOnly || !editor.isEditable || editor.isDestroyed) return false;
      if (pieceSource?.position === position && pieceSource.original === original) return true;
      if (pieceSource && pieceSource.draft !== pieceSource.original) {
        if (pieceShown(pieceSource)) {
          setNotice(gt`Apply or cancel this LaTeX draft before opening another block.`);
          return false;
        }
        releasePieceInput(true);
      }
      if (!flushTypingRef.current() || !flushSourceEditRef.current()) return false;
      const node = editor.state.doc.nodeAt(position);
      if (!node || !isLatexGuardedAtom(node) || node.attrs.raw !== original) return false;
      pieceInput.current = { interaction: randomUUID(), recovery: null, persisted: null };
      setPieceSource({
        position,
        original,
        baseSource: currentSource.current,
        snapshotId: currentSnapshot.current.id,
        draft: original,
      });
      return true;
    },
    change: (draft: string) => {
      if (!pieceSource) return;
      const changed = draft !== pieceSource.original;
      if (changed) {
        const retained = parkUnappliedInput(
          props.draftKey,
          draft,
          pieceInput.current.interaction,
          pieceInput.current.persisted,
        );
        pieceInput.current.recovery = retained;
        if (retained.parked) pieceInput.current.persisted = retained;
        else setRecovery(retained);
      }
      reportDraft("piece-source", changed);
      setPieceSource({ ...pieceSource, draft });
    },
    cancel: () => releasePieceInput(false),
    apply: () => {
      const active = pieceSource;
      if (!active || readOnly) return false;
      if (active.draft === active.original) {
        releasePieceInput(false);
        return true;
      }
      if (!flushTypingRef.current() || !flushSourceEditRef.current()) return false;
      // Apply writes over the bytes it was opened on, or nothing.
      if (
        deferredSource.current ||
        currentSource.current !== active.baseSource ||
        currentSnapshot.current.id !== active.snapshotId
      ) {
        setNotice(gt`This LaTeX changed. Copy your draft, then open it again.`);
        return false;
      }
      if (!applySourcePiece(active.position, active.original, active.draft, "piece-source"))
        return false;
      // A failed transfer must leave the exact input available for View/Copy.
      checkpointSource(currentSnapshot.current);
      releasePieceInput(!flushVisualDraft(props.draftKey));
      return true;
    },
    remove: (position: number, original: string) => {
      const own = pieceSource?.position === position;
      if (!applySourcePiece(position, original, "", own ? "piece-source" : undefined)) return false;
      if (own) releasePieceInput(false);
      return true;
    },
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the explicit piece edit to the keyboard extension's storage
  useEffect(() => {
    if (editor) return registerLatexSourcePieceApply(editor, applySourcePiece);
  }, [editor, applySourcePiece]);
  const headingNumbered = textStyle?.numbered ?? newHeadingNumbered;
  const headingSwitchable = textStyle?.switchable ?? true;
  // Icons follow the depth of the heading in this document class, as in the Markdown bar.
  const headingIcons = [Heading1, Heading2, Heading3, Heading4, Heading5, Heading6];
  const headingIcon = (level: number) => {
    const Icon =
      headingIcons[headingStyles.findIndex((style) => style.level === level)] ?? Heading1;
    return <Icon className="size-4" />;
  };
  const activeStyle =
    textBlock?.environment === "quotation" ? "quotation" : (textStyle?.value ?? "paragraph");
  // Inside a list item the LaTeX source cannot hold a quote.
  const quoteUnavailable = !textReadOnly && Boolean(listState?.type);
  const writingStyleItems = (
    <>
      <MenuRadioGroup value={activeStyle}>
        <DockCommandRadioItem
          value="paragraph"
          disabled={
            textReadOnly ||
            (textBlock?.environment != null ? !textBlock.remove : unwrapChoices?.text === false)
          }
          onClick={setStandardStyle}
        >
          <MenuRow
            icon={<WritingCommandIcon command="text" />}
            label={gt`Paragraph`}
            shortcut={menuShortcut("latex.paragraph")}
          />
        </DockCommandRadioItem>
      </MenuRadioGroup>
      <MenuSeparator />
      <MenuRadioGroup value={textStyle?.value ?? "paragraph"}>
        {headingStyles.map(({ level, label, command }) => (
          <DockCommandRadioItem
            key={level}
            value={String(level)}
            disabled={
              textReadOnly ||
              (paragraphFormats != null && !paragraphFormats.headings.includes(level))
            }
            onClick={() => setHeadingStyle(level, !headingNumbered)}
          >
            <MenuRow
              icon={headingIcon(level)}
              label={messages(label)}
              // "paragraph" here is the Paragraph heading, not the Text style.
              shortcut={
                command === "section" || command === "subsection" || command === "subsubsection"
                  ? menuShortcut(`latex.${command}`)
                  : undefined
              }
            />
          </DockCommandRadioItem>
        ))}
      </MenuRadioGroup>
      <LatexTextBlockItems ids={["part"]} actions={insertActions} disabled={textReadOnly} />
      {/* Whether headings are numbered: the last line of the headings, a small switch. */}
      <MenuCheckboxItem
        variant="switch"
        checked={headingNumbered}
        disabled={textReadOnly || !headingSwitchable}
        closeOnClick={false}
        onCheckedChange={(numbered) => {
          if (textReadOnly) return;
          setNewHeadingNumbered(numbered);
          // Keep focus in the open menu while updating the selected heading.
          if (editor?.isActive("heading"))
            editor.commands.updateAttributes("heading", { unnumbered: !numbered });
        }}
      >
        <T>Numbered headings</T>
      </MenuCheckboxItem>
      <MenuSeparator />
      <MenuRadioGroup value={activeStyle}>
        <DockCommandRadioItem
          value="quote"
          disabled={
            textReadOnly ||
            quoteUnavailable ||
            (paragraphFormats != null && !paragraphFormats.quote)
          }
          onClick={setQuoteStyle}
        >
          <MenuRow
            icon={<WritingCommandIcon command="quote" />}
            label={messages(WRITING_COMMAND_LABELS.quote)}
          />
        </DockCommandRadioItem>
        <DockCommandRadioItem
          value="quotation"
          disabled={
            textReadOnly ||
            !(textBlock?.environment === "quotation" ? textBlock.remove : textBlock?.quotation)
          }
          onClick={() =>
            setTextBlockEnvironment(textBlock?.environment === "quotation" ? null : "quotation")
          }
        >
          <MenuRow label={gt`Long quotation`} />
        </DockCommandRadioItem>
      </MenuRadioGroup>
    </>
  );
  const writingFormattingItems = (
    <>
      {formatActions.map((action) => (
        <DockCommandCheckboxItem
          key={action.id}
          // A formula takes focus back when formatted, so the menu closes there.
          keepOpen={!mathActive}
          checked={
            mathActive
              ? action.mathFormat !== undefined &&
                activeMathFormat(renderedMathTarget, action.mathFormat, mathFormattingState)
              : action.active
          }
          disabled={
            readOnly ||
            !editor ||
            (mathActive
              ? mathFormattingUnavailable || action.mathFormat === undefined
              : action.disabled)
          }
          aria-keyshortcuts={commandShortcut(action.id)?.ariaKeyShortcuts}
          data-shortcut-command={action.id}
          onClick={action.action}
        >
          <MenuRow icon={action.icon} label={action.label} shortcut={commandShortcut(action.id)} />
        </DockCommandCheckboxItem>
      ))}
      <MenuSeparator />
      <DockCommandItem
        keepOpen
        disabled={readOnly || !editor || mathActive || !formattingAvailable}
        aria-keyshortcuts={commandShortcut("latex.clearFormatting")?.ariaKeyShortcuts}
        data-shortcut-command="latex.clearFormatting"
        onClick={() => shortcutAction("latex.clearFormatting", false)}
      >
        <MenuRow
          icon={<WritingCommandIcon command="clearFormatting" />}
          label={messages(WRITING_COMMAND_LABELS.clearFormatting)}
          shortcut={commandShortcut("latex.clearFormatting")}
        />
      </DockCommandItem>
    </>
  );
  const fontEngine = latexFontEngine(mathSetupSource);
  const writingTextContents = {
    paragraphStyle: writingStyleItems,
    formatting: writingFormattingItems,
    formattingScope: "latex" as const,
    font: (
      <FontControls
        family={editingPresentation.fontFamily}
        size={editingPresentation.fontSize}
        familyMixed={editingPresentation.fontFamilyMixed}
        sizeMixed={editingPresentation.fontSizeMixed}
        disabled={readOnly || !editor || !formattingAvailable || mathActive}
        isAvailable={(name) => latexFontAvailable(fontEngine, name)}
        unavailableNote={gt`Needs XeLaTeX or LuaLaTeX`}
        onFamily={(family) => setLatexFontFamily(editingTarget, family, fontEngine)}
        onSize={(size) => setLatexFontSize(editingTarget, size)}
        onStep={(steps) =>
          stepLatexFontSize(
            editingTarget,
            steps,
            latexVisualLayoutProfile(mathSetupSource).baseFontPt,
          )
        }
      />
    ),
    direction: (
      <LatexDirectionMenuItems
        editor={editor}
        disabled={textReadOnly || editingTarget !== editor}
        setup={mathSetupSource}
        getSource={() => currentSource.current}
      />
    ),
    alignment: (
      <MenuRadioGroup value={textBlock?.environment ?? "justified"}>
        {(
          [
            ["flushleft", gt`Left-aligned text`],
            ["flushright", gt`Right-aligned text`],
          ] as const
        ).map(([environment, label]) => (
          <DockCommandRadioItem
            key={environment}
            value={environment}
            disabled={
              textReadOnly ||
              !(textBlock?.environment === environment
                ? textBlock.remove
                : textBlock?.[environment])
            }
            // Choosing the current alignment again returns to justified text.
            onClick={() =>
              setTextBlockEnvironment(textBlock?.environment === environment ? null : environment)
            }
          >
            <MenuRow label={label} />
          </DockCommandRadioItem>
        ))}
      </MenuRadioGroup>
    ),
    commandScope: "latex",
  };
  const writingTextTools = <TextMenu {...writingTextContents} disabled={readOnly} />;
  const writingListItems = (
    <>
      <MenuRadioGroup value={listState?.type ?? "none"}>
        {(
          [
            {
              value: "bulletList",
              label: messages(WRITING_COMMAND_LABELS.bulletList),
              icon: <WritingCommandIcon command="bulletList" />,
              shortcut: menuShortcut("latex.bulletList"),
            },
            {
              value: "orderedList",
              label: messages(WRITING_COMMAND_LABELS.numberedList),
              icon: <WritingCommandIcon command="numberedList" />,
              shortcut: menuShortcut("latex.orderedList"),
            },
          ] as const
        ).map(({ value, label, icon, shortcut }) => (
          <DockCommandRadioItem
            key={value}
            value={value}
            disabled={
              textReadOnly ||
              !listState?.available[value] ||
              (paragraphFormats != null && !paragraphFormats[value])
            }
            aria-keyshortcuts={shortcut?.ariaKeyShortcuts}
            onClick={() => setListStyle(value)}
          >
            <MenuRow icon={icon} label={label} shortcut={shortcut} />
          </DockCommandRadioItem>
        ))}
        <MenuSeparator />
        <DockCommandRadioItem
          value="none"
          disabled={
            textReadOnly ||
            (Boolean(listState?.type) && !(unwrapChoices?.list ?? listState?.canRemove))
          }
          onClick={() => {
            // Outside a list this is the current state, not a change.
            if (listState?.type) setListStyle(null);
          }}
        >
          <MenuRow
            icon={<WritingCommandIcon command="noList" />}
            label={messages(WRITING_COMMAND_LABELS.noList)}
          />
        </DockCommandRadioItem>
      </MenuRadioGroup>
    </>
  );
  const activeListLabel =
    listState?.type === "orderedList"
      ? gt`List: Numbered`
      : listState?.type === "bulletList"
        ? gt`List: Bullet`
        : listState?.type === "description"
          ? gt`List: Description`
          : gt`List: None`;
  const writingListTools = (
    <>
      <DockMenu
        commandScope="latex"
        label={activeListLabel}
        icon={
          <WritingCommandIcon
            command={listState?.type === "orderedList" ? "numberedList" : "bulletList"}
          />
        }
        disabled={textReadOnly}
        popupClassName="w-48"
      >
        {writingListItems}
      </DockMenu>
      <DockDivider />
    </>
  );
  const insertMenuProps = {
    actions: insertActions,
    disabled: readOnly,
    unavailableReason: mathActive
      ? gt`Finish editing math to insert a document element. Math tools remain in Math.`
      : undefined,
    onInsertTable: insertTable,
    onReturnFocus: () =>
      activeMath.get()
        ? activeMath.get()?.focus()
        : editor?.commands.focus(undefined, { scrollIntoView: false }),
  };
  const writingInsertTools = (
    <div ref={linkAnchor} className="scient-latex-toolbar-group">
      <LatexDocumentInsertMenu {...insertMenuProps} />
      <DockDivider />
    </div>
  );
  // "/" opens Insert here, whether the row is hidden or Insert is in More.
  const writingRowAnchors = (
    <LatexDocumentInsertMenu
      {...insertMenuProps}
      anchorOnly
      open={insertOpen && !readOnly}
      onOpenChange={setInsertOpen}
    />
  );
  const writingMathItems = (
    <LatexMathMenuItems
      placement={mathMenu?.placement ?? ""}
      disabled={readOnly}
      protectedSource={mathMenu?.protected}
      displayAvailable={Boolean(editingTarget?.schema.nodes.latexDisplayMath)}
      onPlacement={(display) => insertMath(display)}
      onAligned={alignedEquations}
      matrixEnvironment={matrixEnvironment}
      onMatrixEnvironment={setMatrixEnvironment}
      onInsert={(tex) => insertMath(true, tex)}
      onBrackets={(tex) => insertMath(false, activeMath.get() ? tex : tex.replaceAll("#0", "{}"))}
      onSymbols={() => openMathPicker("symbols")}
    />
  );
  const writingMathTools = (
    <DockMenu
      commandScope="latex"
      label={gt`Math`}
      // The word alone: "Math" says what it is.
      icon={
        <span className="text-[13px]">
          <T>Math</T>
        </span>
      }
      disabled={readOnly}
      // Size to the menu's contents.
      popupClassName="w-max [&_[role=menuitem]]:whitespace-nowrap [&_[role=menuitemradio]]:whitespace-nowrap"
    >
      {writingMathItems}
    </DockMenu>
  );
  const writingMathBar = (
    <>
      {writingMathTools}
      <DockDivider />
    </>
  );
  const undo = () => {
    if (activeMath.get()) activeMath.get()?.undo(false);
    else editor?.chain().focus().undo().run();
  };
  const redo = () => {
    if (activeMath.get()) activeMath.get()?.undo(true);
    else editor?.chain().focus().redo().run();
  };
  const writingHistoryTools = (
    <>
      <DockButton
        label={messages(WRITING_COMMAND_LABELS.undo)}
        shortcut={scientMarkdownShortcut("undo")}
        icon={<WritingCommandIcon command="undo" />}
        disabled={readOnly || (!mathActive && !historyState?.undo)}
        onClick={undo}
      />
      <DockButton
        label={messages(WRITING_COMMAND_LABELS.redo)}
        shortcut={scientMarkdownShortcut("redo")}
        icon={<WritingCommandIcon command="redo" />}
        disabled={readOnly || (!mathActive && !historyState?.redo)}
        onClick={redo}
      />
      <DockDivider />
    </>
  );
  const goToPage = (requested: number) => {
    const scroll = visualScroll.current;
    if (!scroll || !editor || pageCount === 0) return;
    readingNavigation();
    const requestedPage = clampPdfPage(requested, pageCount);
    const planned = latexPagedKey.getState(editor.state)?.plan;
    if (planned) {
      const scale = editor.view.dom.getBoundingClientRect().width / editor.view.dom.offsetWidth;
      scroll.scrollTop +=
        editor.view.dom.getBoundingClientRect().top -
        scroll.getBoundingClientRect().top +
        pagedSheetTop(planned, requestedPage - 1) * scale -
        24;
      setCurrentPage(requestedPage);
      return;
    }
    // A page without a marker (it begins outside this document's files) is
    // passed over toward the page asked for.
    const anchors = latexPageMarkersKey.getState(editor.state)?.anchors ?? [];
    const anchor =
      anchors.find((entry) => entry.page === requestedPage) ??
      (requestedPage > currentPage
        ? anchors.find((entry) => entry.page > requestedPage)
        : anchors.findLast((entry) => entry.page < requestedPage));
    if (!anchor) return;
    const target = editor.view.nodeDOM(anchor.position);
    if (!(target instanceof Element)) return;
    setCurrentPage(anchor.page);
    scroll.scrollTop +=
      target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 24;
  };
  const canAddTitle = !displayedTitle && prepareLatexDocumentTitle(props.source) !== null;
  const openDocumentSettings = (section: LatexDocumentSettingsSection) => {
    if (!flushTypingRef.current() || !flushSourceEditRef.current()) return;
    setSettingsSection(section);
    setSettingsOpen(true);
  };
  const readerHost = useContext(ReaderBarHostContext);
  const documentItems = (
    <>
      <MenuSub>
        <MenuSubTrigger>
          <T>Title &amp; authors</T>
        </MenuSubTrigger>
        <MenuSubPopup className="w-max min-w-0" data-dock-command-scope="latex">
          {displayedTitle ? (
            <>
              <DockCommandItem disabled={readOnly} onClick={() => openTitleField("title")}>
                <T>Edit title</T>
              </DockCommandItem>
              <DockCommandItem disabled={readOnly} onClick={() => openTitleField("author")}>
                <T>Edit authors</T>
              </DockCommandItem>
              <DockCommandItem disabled={readOnly} onClick={() => openTitleField("date")}>
                <T>Edit date</T>
              </DockCommandItem>
            </>
          ) : (
            // Only when the document has none: adding a title is always a choice.
            <DockCommandItem
              disabled={readOnly || !canAddTitle}
              title={canAddTitle ? undefined : gt`This title is controlled by its LaTeX source.`}
              onClick={addTitleBlock}
            >
              <T>Add a title</T>
            </DockCommandItem>
          )}
        </MenuSubPopup>
      </MenuSub>
      <MenuSeparator />
      <MenuSub
        open={settingsOpen}
        onOpenChange={(open) => {
          if (open) openDocumentSettings("page");
          else setSettingsOpen(false);
        }}
        onOpenChangeComplete={(open) => {
          if (open) return;
          setSettingsSection(null);
          if (settingsSourceAfterClose.current) {
            settingsSourceAfterClose.current = false;
            (props.onOpenRoot ?? props.onOpenSource)();
          }
        }}
      >
        <MenuSubTrigger disabled={readOnly}>
          <T>Document settings</T>
        </MenuSubTrigger>
        <MenuSubPopup
          className="w-96 max-w-[calc(100vw-2rem)]"
          aria-label={gt`Document settings`}
          data-dock-command-scope="latex"
          finalFocus={false}
        >
          {settingsSection !== null ? documentSettings : null}
        </MenuSubPopup>
      </MenuSub>
      <MenuSeparator />
      <DockCommandItem onClick={() => openReferenceManager()}>
        <T>References</T>
      </DockCommandItem>
      {readOnly ? null : (
        <DockCommandItem
          aria-keyshortcuts={menuShortcut("pdf.find")?.ariaKeyShortcuts}
          onClick={find.show}
        >
          <span>
            <T>Find & Replace</T>
          </span>
          <MenuShortcut aria-hidden="true" dir="ltr">
            {menuShortcut("pdf.find")?.display}
          </MenuShortcut>
        </DockCommandItem>
      )}
      {readerHost?.documentActions}
      <MenuSeparator />
      <DockCommandItem onClick={() => setShortcutsOpen(true)}>
        <T>Keyboard shortcuts</T>
      </DockCommandItem>
    </>
  );
  const [objectPosition, setObjectPosition] = useState<string | null>(null);
  const [activeObjectPosition, setActiveObjectPosition] = useState<string | null>(null);
  // The footer follows the caret: where it is, and how much has been written.
  const footerPosition = (() => {
    if (activeObjectPosition)
      return activeObjectPosition.slice(0, 1).toUpperCase() + activeObjectPosition.slice(1);
    const heading = /^heading-(\d+)$/u.exec(selectionContext.key);
    if (heading) {
      const style = headingStyles.find((candidate) => String(candidate.level) === heading[1]);
      return style
        ? messages(style.label)
        : gt({ context: "where the caret is in the document" })`Heading`;
    }
    const selected = (editor?.state.selection as { readonly node?: ProseMirrorNode } | undefined)
      ?.node;
    if (selected?.type.name === "latexRawBlock") return gt`Source-only block`;
    if (objectPosition) return objectPosition;
    if (selectionContext.key === "Body text" || selectionContext.key === "List") {
      if (listState?.type === "bulletList") return messages(WRITING_COMMAND_LABELS.bulletList);
      if (listState?.type === "orderedList") return messages(WRITING_COMMAND_LABELS.numberedList);
      if (listState?.type === "description") return gt`Description list`;
      return messages(WRITING_COMMAND_LABELS.text);
    }
    return selectionContext.label.slice(0, 1).toUpperCase() + selectionContext.label.slice(1);
  })();
  // Counted only where the footer shows it.
  const hostsFooter = readerHost !== null && readerHost.slot !== null;
  const sourceWords = hostsFooter ? countLatexWords(props.source) : 0;
  const selectedWords = editingPresentation.selectedWords;
  const footerWords = {
    // The total is an estimate from the source; it never reads below the selection.
    total: Math.max(sourceWords, selectedWords ?? 0),
    selected: selectedWords,
  };
  // The same find and replace bar as the Markdown editor.
  const searchBar = find.open ? (
    <ScientFindBar controller={find.controller} snapshot={find.snapshot} />
  ) : null;
  const contextTools = (
    <LatexContextTools onPositionChange={setActiveObjectPosition} disabled={readOnly}>
      {editor && !readOnly && editor.isActive("heading") ? (
        <LatexHeadingToolbar
          editor={editor}
          draftKey={props.draftKey}
          onRename={renameDocumentLabel}
        />
      ) : null}
      {editor && !readOnly ? <LatexListControls editor={editor} /> : null}
    </LatexContextTools>
  );
  return (
    <LatexCommandContext value={commandContext}>
      <LatexSourcePieceContext value={sourcePieceContext}>
        <LatexBlockSourceContext value={blockSourceContext}>
          <LatexGraphicsPathsContext value={graphicSearchPaths}>
            <LatexRootContext value={props.rootRelativePath ?? props.relativePath ?? null}>
              <LatexWorkspaceContext value={workspaceContext}>
                <LatexReferencesContext value={referencesContext}>
                  <LatexDocumentAuthoring value={authoringContext}>
                    <LatexFooterPositionContext value={setObjectPosition}>
                      <LatexMathEditingContext value={activeMath}>
                        <LatexDraftContext value={fieldContext}>
                          <div
                            ref={workspaceRef}
                            id={selectionActionOwnerId}
                            data-latex-selection-actions-owner=""
                            className="scient-latex-visual-workspace"
                            onDoubleClickCapture={(event) => {
                              if (!props.onRevealSource) return;
                              const target = event.nativeEvent
                                .composedPath()
                                .find(
                                  (candidate): candidate is HTMLElement =>
                                    candidate instanceof HTMLElement &&
                                    editorRef.current?.view.dom.contains(candidate) === true,
                                );
                              if (
                                !(target instanceof HTMLElement) ||
                                target.closest(
                                  "button,[role=button],.scient-latex-writing-toolbar,.scient-latex-reader-footer",
                                )
                              )
                                return;
                              revealSourceAtPoint(target, {
                                left: event.clientX,
                                top: event.clientY,
                              });
                            }}
                            onKeyDown={(event) => {
                              if (
                                find.open &&
                                event.key === "Escape" &&
                                !event.defaultPrevented &&
                                !event.nativeEvent.isComposing
                              ) {
                                event.preventDefault();
                                find.close();
                              }
                            }}
                            onFocusCapture={() => props.onEditingChange(true)}
                            onBlurCapture={(event) => {
                              if (!event.currentTarget.contains(event.relatedTarget))
                                props.onEditingChange(false);
                            }}
                          >
                            {props.citationSource && props.onCite ? (
                              <LatexCitationActions
                                viewport={selectionViewport}
                                ownerId={selectionActionOwnerId}
                                source={props.citationSource}
                                capture={captureSelection}
                                onCite={props.onCite}
                              />
                            ) : null}
                            <WritingShortcutsDialog
                              open={shortcutsOpen}
                              onOpenChange={setShortcutsOpen}
                              onLeave={returnToEditor}
                              environmentId={props.environmentId}
                            />
                            <Dialog
                              open={titleHelp !== null}
                              onOpenChange={(open) => {
                                if (!open) setTitleHelp(null);
                              }}
                              onOpenChangeComplete={(open) => {
                                if (!open) {
                                  const action = titleHelpAction.current;
                                  titleHelpAction.current = null;
                                  action?.();
                                }
                              }}
                            >
                              <DialogPopup finalFocus={() => titleHelpAction.current === null}>
                                <DialogTitle>
                                  <T>Document title</T>
                                </DialogTitle>
                                <DialogDescription>{titleHelp}</DialogDescription>
                                <div className="flex flex-wrap justify-end gap-2">
                                  <Button variant="outline" onClick={() => setTitleHelp(null)}>
                                    <T>Cancel</T>
                                  </Button>
                                  <Button
                                    variant="outline"
                                    onClick={() => {
                                      titleHelpAction.current = () =>
                                        (props.onOpenRoot ?? props.onOpenSource)();
                                      setTitleHelp(null);
                                    }}
                                  >
                                    <T>Open Source</T>
                                  </Button>
                                  {canAddTitle && (
                                    <Button
                                      onClick={() => {
                                        titleHelpAction.current = addTitleBlock;
                                        setTitleHelp(null);
                                      }}
                                    >
                                      <T>Add a title</T>
                                    </Button>
                                  )}
                                </div>
                              </DialogPopup>
                            </Dialog>
                            <div
                              ref={writingToolbar}
                              className="scient-latex-writing-toolbar"
                              onMouseDown={(event) => {
                                if (
                                  event.target instanceof Element &&
                                  event.target.closest("button")
                                )
                                  event.preventDefault();
                              }}
                            >
                              <DockOverflowRow
                                label={gt`Writing tools`}
                                fixed
                                compactLabels
                                commandScope="latex"
                                expanded={writingRowVisible}
                                onExpandedChange={setWritingRowVisible}
                                anchors={writingRowAnchors}
                                groups={[
                                  {
                                    id: "history",
                                    priority: 30,
                                    estimatedWidth: 70,
                                    bar: writingHistoryTools,
                                    overflowLabel: gt({ context: "toolbar group" })`History`,
                                    overflow: (
                                      <>
                                        <DockCommandItem
                                          disabled={
                                            readOnly || (!mathActive && !historyState?.undo)
                                          }
                                          onClick={undo}
                                        >
                                          <WritingCommandIcon command="undo" />{" "}
                                          {messages(WRITING_COMMAND_LABELS.undo)}
                                        </DockCommandItem>
                                        <DockCommandItem
                                          disabled={
                                            readOnly || (!mathActive && !historyState?.redo)
                                          }
                                          onClick={redo}
                                        >
                                          <WritingCommandIcon command="redo" />{" "}
                                          {messages(WRITING_COMMAND_LABELS.redo)}
                                        </DockCommandItem>
                                      </>
                                    ),
                                  },
                                  {
                                    id: "text",
                                    priority: 100,
                                    estimatedWidth: 62,
                                    bar: writingTextTools,
                                    overflowLabel: gt({ context: "toolbar group" })`Text`,
                                    overflow: <TextMenuItems {...writingTextContents} />,
                                  },
                                  {
                                    id: "insert",
                                    priority: 20,
                                    estimatedWidth: 48,
                                    bar: writingInsertTools,
                                    overflowLabel: gt({ context: "toolbar group" })`Insert`,
                                    overflow: (
                                      <LatexDocumentInsertMenuContent
                                        actions={insertActions}
                                        onInsertTable={insertTable}
                                        unavailableReason={
                                          readOnly
                                            ? gt`This document is read-only.`
                                            : mathActive
                                              ? gt`Finish editing math to insert a document element.`
                                              : undefined
                                        }
                                      />
                                    ),
                                  },
                                  {
                                    id: "math",
                                    priority: 90,
                                    estimatedWidth: 96,
                                    bar: writingMathBar,
                                    overflowLabel: gt({ context: "toolbar group" })`Math`,
                                    overflow: writingMathItems,
                                  },
                                  {
                                    id: "lists",
                                    priority: 40,
                                    estimatedWidth: 48,
                                    bar: writingListTools,
                                    overflowLabel: gt({ context: "toolbar group" })`Lists`,
                                    overflow: writingListItems,
                                  },
                                  {
                                    id: "document",
                                    priority: 10,
                                    estimatedWidth: 44,
                                    bar: (
                                      <span className="inline-flex">
                                        <DockMenu
                                          commandScope="latex"
                                          label={gt`Document`}
                                          icon={<FileText className="size-4" />}
                                        >
                                          {documentItems}
                                        </DockMenu>
                                      </span>
                                    ),
                                    overflowLabel: gt({ context: "toolbar group" })`Document`,
                                    overflow: documentItems,
                                  },
                                ]}
                              />
                            </div>
                            {readerHost ? searchBar : null}
                            <LatexMatrixDialog
                              display={
                                mathMenu?.placement !== "inline-math" && editingTarget === editor
                              }
                              open={mathPicker === "matrix"}
                              environment={matrixEnvironment}
                              onEnvironmentChange={setMatrixEnvironment}
                              onOpenChange={(open, outside) => {
                                if (open) return;
                                setMathPicker(null);
                                if (outside) mathPickerTarget.current = null;
                                mathPickerClosed(false);
                              }}
                              onInsert={(tex) => {
                                finishMathPicker(tex, true);
                                mathPickerClosed(false);
                              }}
                            />
                            {bibliographyDialog && (
                              <LatexBibliographyDialog
                                open={bibliographyDialog.open}
                                source={props.sourceSnapshot.setupSource}
                                onClose={() => setBibliographyDialog({ open: false })}
                                onCancel={returnToEditor}
                                onInsert={(source) => {
                                  if (restoreInsertion()) insertVisualSource(source);
                                }}
                                onClosed={() => setBibliographyDialog(null)}
                              />
                            )}
                            {linkDialog && (
                              <LatexLinkDialog
                                anchor={linkAnchor}
                                fallbackAnchor={writingToolbar}
                                open={linkDialog.open}
                                text={linkDialog.text}
                                onClose={(restoreFocus) => {
                                  // In the task that closes it, so the next keys reach the editor.
                                  if (restoreFocus) restoreInsertion();
                                  else insertionTarget.current = null;
                                  setLinkDialog(
                                    (current) => current && { ...current, open: false },
                                  );
                                }}
                                onInsert={(text, url) => {
                                  const value = { text, url };
                                  if (restoreInsertion() && editor) {
                                    const linkText =
                                      value.text === linkDialog.text && linkDialog.source
                                        ? linkDialog.source
                                        : escapeText(value.text);
                                    // A link that shows its own address in plain text is
                                    // \url, which url or hyperref already gives; a formatted
                                    // label stays an \href label.
                                    const address =
                                      value.text === value.url &&
                                      linkText === escapeText(value.text) &&
                                      latexUrlAddressFits(editor.state, value.url);
                                    editor
                                      .chain()
                                      .focus()
                                      .command(({ tr }) => {
                                        closeHistory(tr);
                                        return true;
                                      })
                                      .insertContent(
                                        address
                                          ? {
                                              type: "latexInlineCommand",
                                              attrs: {
                                                name: "url",
                                                argument: value.url,
                                                raw: `\\url{${value.url}}`,
                                              },
                                            }
                                          : latexHrefNode(value.url, linkText),
                                      )
                                      .run();
                                    closeUndoStep(editor);
                                  }
                                  setLinkDialog(
                                    (current) => current && { ...current, open: false },
                                  );
                                }}
                                onClosed={() => setLinkDialog(null)}
                              />
                            )}
                            <LatexReferenceDialog
                              open={referenceOpen && !readOnly}
                              onOpenChange={setReferenceOpen}
                              source={props.source}
                              setupSource={props.sourceSnapshot.setupSource}
                              mode={referenceMode}
                              onCancel={returnToEditor}
                              environmentId={props.environmentId}
                              cwd={props.cwd}
                              relativePath={props.rootRelativePath ?? props.relativePath}
                              onInsert={insertReference}
                            />
                            {props.environmentId && props.cwd ? (
                              <LatexFigureInsertDialog
                                open={figureOpen && !readOnly}
                                onOpenChange={setFigureOpen}
                                environmentId={props.environmentId}
                                cwd={props.cwd}
                                relativePath={props.rootRelativePath ?? ""}
                                source={props.source}
                                onCancel={returnToEditor}
                                onInsert={(source) => {
                                  if (restoreInsertion()) insertVisualSource(source);
                                }}
                              />
                            ) : null}
                            {resultOpen &&
                            !readOnly &&
                            props.environmentId &&
                            props.cwd &&
                            props.rootRelativePath ? (
                              <LatexResultPicker
                                environmentId={props.environmentId}
                                cwd={props.cwd}
                                rootPath={props.rootRelativePath}
                                setup={() => currentSetupSource.current ?? ""}
                                prepareFiles={
                                  props.prepareIncludedFiles ?? (() => Promise.resolve(true))
                                }
                                ensurePreambleLine={ensureResultPreambleLine}
                                insertMacro={insertResultMacro}
                                insertBlock={(source) =>
                                  resultSelectionReady() && insertVisualSource(source)
                                }
                                onClose={(outside) => {
                                  setResultOpen(false);
                                  if (insertionTarget.current !== null) returnToEditor(!!outside);
                                }}
                              />
                            ) : null}

                            {(props.sourceError ?? notice) === null ? null : (
                              <div
                                className="scient-latex-visual-notice"
                                role="status"
                                aria-live="polite"
                              >
                                <span>{props.sourceError ?? notice}</span>
                                <Button size="xs" variant="ghost" onClick={props.onOpenSource}>
                                  <T>Open Source</T>
                                </Button>
                                {!unsynced && !props.sourceError && (
                                  <Button size="xs" variant="ghost" onClick={() => setNotice(null)}>
                                    <T>Dismiss</T>
                                  </Button>
                                )}
                                {unsynced ? (
                                  <>
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      onClick={() =>
                                        setNotice(
                                          gt`Your draft is kept locally and has not replaced the file.`,
                                        )
                                      }
                                    >
                                      <T>Keep draft</T>
                                    </Button>
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      onClick={() => {
                                        cancelTyping.current?.();
                                        cancelSourcePublish.current?.();
                                        cancelConversion.current?.();
                                        cancelConversion.current = null;
                                        pendingTyping.current = null;
                                        pendingTypingEvents.current = [];
                                        pendingSourceEdit.current = null;
                                        reportDraft("ordinary-text", false);
                                        reportDraft("source-publication", false);
                                        discardOwnTyping();
                                        const snapshot = ownedSnapshots.current.has(
                                          props.sourceSnapshot.id,
                                        )
                                          ? currentSnapshot.current
                                          : props.sourceSnapshot;
                                        currentSnapshot.current = snapshot;
                                        currentSource.current = snapshot.source;
                                        currentSetupSource.current = snapshot.setupSource;
                                        processingContext.current = {
                                          rootSource: snapshot.rootSource ?? null,
                                          setupSource: snapshot.setupSource,
                                          allowRootUpdates: props.canEditRoot === true,
                                        };
                                        deferredSource.current = false;
                                        accepted.current = null;
                                        acceptedProjectionRepair.current = null;
                                        ownedSnapshots.current.clear();
                                        ownedSnapshots.current.add(snapshot.id);
                                        sourceHistory.current = new WeakMap();
                                        queuedSourceHistory.current = [];
                                        installProjection(
                                          projectLatexVisualDocument(
                                            snapshot.source,
                                            0,
                                            snapshot.setupSource,
                                          ),
                                          true,
                                        );
                                        if (editor)
                                          editor.view.updateState(
                                            EditorState.create({
                                              schema: editor.schema,
                                              doc: editor.state.doc,
                                              selection: editor.state.selection,
                                              plugins: editor.state.plugins,
                                            }),
                                          );
                                        setUnsynced(false);
                                        setNotice(null);
                                      }}
                                    >
                                      <T>Discard draft</T>
                                    </Button>
                                  </>
                                ) : null}
                              </div>
                            )}
                            {documentLanguage.issues.length > 0 && (
                              <div className="scient-latex-visual-notice" role="status">
                                <span>
                                  {gt`${{
                                    issues: documentLanguage.issues
                                      .map((issue) => messages(issue))
                                      .join(" "),
                                  }} Compare with PDF for the resolved language and direction.`}
                                </span>
                                <Button size="xs" variant="ghost" onClick={props.onOpenSource}>
                                  <T>Open Source</T>
                                </Button>
                              </div>
                            )}
                            <div
                              className="scient-latex-visual-body"
                              data-navigation={navigationOpen || undefined}
                              data-references={referencesOpen || undefined}
                            >
                              {navigationOpen ? (
                                <aside
                                  className="scient-latex-document-navigation"
                                  aria-label={gt`Document navigation`}
                                >
                                  <div className="scient-latex-navigation-section">
                                    <strong>
                                      <T context="document navigation section">Document</T>
                                    </strong>
                                    <span>
                                      {props.relativePath?.split(/[\\/]/u).at(-1) ??
                                        gt`LaTeX document`}
                                    </span>
                                  </div>
                                  <nav data-document-outline="" aria-label={gt`Document outline`}>
                                    <div className="scient-latex-navigation-heading">
                                      <T>Outline</T>
                                    </div>
                                    {outline.length === 0 ? (
                                      <p>
                                        <T>Add headings to build an outline.</T>
                                      </p>
                                    ) : (
                                      outline.map((heading, index) => (
                                        <button
                                          key={`${heading.position}-${heading.title}`}
                                          onClick={() => {
                                            if (!editor || !commitTyping()) return;
                                            const current = latexNavigationEntries(
                                              editor.state.doc,
                                            )[index];
                                            if (!current) return;
                                            editor
                                              .chain()
                                              .focus()
                                              .setTextSelection(current.position + 1)
                                              .scrollIntoView()
                                              .run();
                                          }}
                                          style={
                                            { "--outline-level": heading.level } as CSSProperties
                                          }
                                          type="button"
                                        >
                                          {heading.title ||
                                            (heading.untitled ? gt`Untitled heading` : "")}
                                        </button>
                                      ))
                                    )}
                                  </nav>
                                </aside>
                              ) : null}
                              <div
                                className="scient-latex-visual-scroll"
                                ref={visualScroll}
                                tabIndex={-1}
                                style={
                                  {
                                    "--scient-reader-page-inset": `${PDF_FIT_WIDTH_PADDING / 2}px`,
                                  } as CSSProperties
                                }
                              >
                                <div
                                  ref={zoomFrame}
                                  className="scient-latex-page-zoom-frame"
                                  style={{ width: shownWidth * zoom }}
                                >
                                  <div
                                    ref={paperStage}
                                    className="scient-latex-page-stage"
                                    style={
                                      {
                                        ...paperStyle,
                                        width: shownWidth,
                                        transform: `scale(${zoom})`,
                                      } as CSSProperties
                                    }
                                  >
                                    <div
                                      className="scient-latex-visual-paper"
                                      dir={
                                        documentLanguage.directionKnown
                                          ? documentLanguage.direction
                                          : "auto"
                                      }
                                      lang={
                                        !documentLanguage.resolved
                                          ? undefined
                                          : documentLanguage.main === "hebrew"
                                            ? "he"
                                            : documentLanguage.main === "english"
                                              ? "en"
                                              : undefined
                                      }
                                      data-indent-after-heading={layout.indentAfterHeading}
                                      data-document-class={layout.documentClass}
                                      data-title-page={titlePage || undefined}
                                      onDragOver={(event) => {
                                        if (!event.dataTransfer.types.includes("Files")) return;
                                        event.preventDefault();
                                        event.dataTransfer.dropEffect = "copy";
                                      }}
                                      onDrop={(event) => {
                                        if (
                                          event.defaultPrevented ||
                                          !event.dataTransfer.types.includes("Files")
                                        )
                                          return;
                                        const view = editor?.view;
                                        if (!view || !view.editable) return;
                                        event.preventDefault();
                                        const position =
                                          view.posAtCoords({
                                            left: event.clientX,
                                            top: event.clientY,
                                          })?.pos ?? view.state.doc.content.size;
                                        if (
                                          !handleImageTransfer(view, event.dataTransfer, position)
                                        )
                                          setNotice(
                                            gt`Drop a PNG or JPEG image into the document.`,
                                          );
                                      }}
                                    >
                                      <LatexDocumentMathContext value={documentMathSetup.macros}>
                                        <LatexLanguageContext value={documentLanguage.main}>
                                          <EditorContent editor={editor} />
                                        </LatexLanguageContext>
                                      </LatexDocumentMathContext>
                                    </div>
                                  </div>
                                </div>
                              </div>
                              <LatexReferencesPanel
                                open={referencesOpen}
                                request={referencesRequest}
                                onClose={() => {
                                  setReferencesOpen(false);
                                  moveFocus(() =>
                                    editor && !editor.isDestroyed ? editor.view : null,
                                  );
                                }}
                                documents={bibliographyDocuments}
                                documentPersistence={props.documentPersistence}
                                setupSource={props.sourceSnapshot.setupSource}
                                rootRelativePath={
                                  props.rootRelativePath ?? props.relativePath ?? ""
                                }
                                environmentId={props.environmentId}
                                cwd={props.cwd}
                                disabled={textReadOnly}
                                onSetup={insertBibliography}
                                onDraftChange={referenceDraftChanged}
                                onSaved={() =>
                                  editor?.view.dispatch(
                                    editor.state.tr.setMeta(latexEquationReferencesKey, true),
                                  )
                                }
                                loadDetails={!!selectedCitation}
                                onCatalogChange={setReferenceCatalog}
                                draftKey={props.draftKey}
                                fileCallbacks={props.referenceFiles}
                                canOpenFiles={!!props.onOpenFileSource}
                                onOpenSource={(id, path, offset) => {
                                  if (id.startsWith("bib:")) props.onOpenFileSource?.(path);
                                  else if (id === "root")
                                    (props.onOpenRoot ?? props.onOpenSource)();
                                  else if (offset !== undefined && props.onOpenSourceAt)
                                    props.onOpenSourceAt(offset);
                                  else props.onOpenSource();
                                }}
                              />
                            </div>
                            {readerHost ? null : searchBar}
                            {readerHost ? (
                              <DocumentFooter
                                label={gt`Document status`}
                                className="scient-latex-reader-footer"
                                dataRecovery={recovery !== null}
                                position={footerPosition}
                                words={footerWords}
                                leading={
                                  <>
                                    {recovery === null ? null : (
                                      <LatexVisualRecoveryBar
                                        key={recovery.identity}
                                        recovery={recovery}
                                        currentSource={props.source}
                                        applicable={singleFile && !recovery.project}
                                        disabled={props.disabled}
                                        onApply={applyRecovery}
                                        onDiscard={discardRecovery}
                                      />
                                    )}
                                    {mathPicker === "symbols" && !readOnly && (
                                      <LatexMathPalette
                                        picker
                                        sourceOpen={false}
                                        onOpen={() => {}}
                                        onDismiss={() => {
                                          setMathPicker(null);
                                          mathPickerTarget.current = null;
                                          pendingMathInsert.current = null;
                                        }}
                                        onReturnToMath={() => {
                                          setMathPicker(null);
                                          mathPickerClosed(false);
                                        }}
                                        onInsert={(symbol) => {
                                          finishMathPicker(symbol.latex, false, symbol.action);
                                          mathPickerClosed(false);
                                        }}
                                      />
                                    )}
                                    {hasLocalDraft ? (
                                      <ScientTooltip
                                        content={gt`Editing draft: complete the field to update the LaTeX source.`}
                                      >
                                        <span
                                          className="scient-latex-footer-draft"
                                          aria-label={gt`Editing draft`}
                                        >
                                          •
                                        </span>
                                      </ScientTooltip>
                                    ) : null}
                                    {/* Drawn in the surface header; nothing appears here. */}
                                    <DocumentReaderControls
                                      // Hosted in the surface header, the bar leaves the footer to the object options.
                                      {...(readerHost ? {} : { contextControls: contextTools })}
                                      label={gt`Document`}
                                      ready={Boolean(editor)}
                                      page={Math.min(currentPage, pageCount)}
                                      pageCount={pageCount}
                                      pages={pageCount > 0}
                                      sidebarContents="outline"
                                      scale={zoom}
                                      sidebarOpen={navigationOpen}
                                      searchOpen={find.open}
                                      onPage={goToPage}
                                      focusDocument={() =>
                                        visualScroll.current?.focus({ preventScroll: true })
                                      }
                                      onZoom={changeZoom}
                                      onActualSize={() => changeZoom(1)}
                                      onFitWidth={fitWidth}
                                      onToggleSidebar={() => setNavigationOpen(!navigationOpen)}
                                      onToggleSearch={() =>
                                        find.open ? find.close() : find.show()
                                      }
                                      onShowSearch={() => setSearchFocus((request) => request + 1)}
                                      search={headerSearch}
                                      shortcutLabel={shortcutLabel}
                                    />
                                  </>
                                }
                              >
                                {contextTools}
                              </DocumentFooter>
                            ) : (
                              <footer
                                className="scient-latex-reader-footer"
                                data-recovery={recovery === null ? undefined : ""}
                              >
                                {recovery === null ? null : (
                                  <LatexVisualRecoveryBar
                                    key={recovery.identity}
                                    recovery={recovery}
                                    currentSource={props.source}
                                    applicable={singleFile && !recovery.project}
                                    disabled={props.disabled}
                                    onApply={applyRecovery}
                                    onDiscard={discardRecovery}
                                  />
                                )}
                                {mathPicker === "symbols" && !readOnly && (
                                  <LatexMathPalette
                                    picker
                                    sourceOpen={false}
                                    onOpen={() => {}}
                                    onDismiss={() => {
                                      setMathPicker(null);
                                      mathPickerTarget.current = null;
                                      pendingMathInsert.current = null;
                                    }}
                                    onReturnToMath={() => {
                                      setMathPicker(null);
                                      mathPickerClosed(false);
                                    }}
                                    onInsert={(symbol) => {
                                      finishMathPicker(symbol.latex, false, symbol.action);
                                      mathPickerClosed(false);
                                    }}
                                  />
                                )}
                                {hasLocalDraft ? (
                                  <ScientTooltip
                                    content={gt`Editing draft: complete the field to update the LaTeX source.`}
                                  >
                                    <span
                                      className="scient-latex-footer-draft"
                                      aria-label={gt`Editing draft`}
                                    >
                                      •
                                    </span>
                                  </ScientTooltip>
                                ) : null}
                                <DocumentReaderControls
                                  // Hosted in the surface header, the bar leaves the footer to the object options.
                                  {...(readerHost ? {} : { contextControls: contextTools })}
                                  label={gt`Document`}
                                  ready={Boolean(editor)}
                                  page={Math.min(currentPage, pageCount)}
                                  pageCount={pageCount}
                                  pages={pageCount > 0}
                                  sidebarContents="outline"
                                  scale={zoom}
                                  sidebarOpen={navigationOpen}
                                  searchOpen={find.open}
                                  onPage={goToPage}
                                  focusDocument={() =>
                                    visualScroll.current?.focus({ preventScroll: true })
                                  }
                                  onZoom={changeZoom}
                                  onActualSize={() => changeZoom(1)}
                                  onFitWidth={fitWidth}
                                  onToggleSidebar={() => setNavigationOpen(!navigationOpen)}
                                  onToggleSearch={() => (find.open ? find.close() : find.show())}
                                  onShowSearch={() => setSearchFocus((request) => request + 1)}
                                  search={headerSearch}
                                  shortcutLabel={shortcutLabel}
                                />
                              </footer>
                            )}
                            <span className="sr-only" role="status">
                              {[
                                readOnly ? gt`Read-only` : selectionContext.label,
                                hasLocalDraft ? gt`Editing draft` : null,
                                shortcutHint,
                              ]
                                .filter(Boolean)
                                .join(". ")}
                            </span>
                          </div>
                        </LatexDraftContext>
                      </LatexMathEditingContext>
                    </LatexFooterPositionContext>
                  </LatexDocumentAuthoring>
                </LatexReferencesContext>
              </LatexWorkspaceContext>
            </LatexRootContext>
          </LatexGraphicsPathsContext>
        </LatexBlockSourceContext>
      </LatexSourcePieceContext>
    </LatexCommandContext>
  );
}
