import { diffSourceLines } from "@scientfactory/scient-document";
import type {
  MarkdownDocumentMode,
  MarkdownSaveIntent,
  MarkdownExternalUpdate,
} from "@scientfactory/scient-markdown";
import * as Schema from "effect/Schema";
import { markdownLinkAtPosition, selectedMarkdownLink } from "./links";
import { closeHistory, redoDepth, undoDepth } from "prosemirror-history";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import {
  AllSelection,
  EditorState,
  NodeSelection,
  Selection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import { CellSelection, cellAround, findTable } from "prosemirror-tables";
import { EditorView, type DirectEditorProps } from "prosemirror-view";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { observeResize } from "~/lib/observeResize";
import { isMacPlatform } from "~/lib/utils";

import type { ScientRichFenceContextMenuHandler } from "~/scient/presentation/RichFenceSourceActions";

import {
  ScientProseMirrorSession,
  scientMarkdownTransactionOriginKey,
  type ScientExternalSourceResult,
  type ScientExternalConflictResolution,
  type ScientMarkdownTransactionOrigin,
  type ScientMarkdownPendingWriteback,
  type ScientProseMirrorSessionOptions,
  type ScientReadySourceUpdate,
  type ScientUserSourceChange,
} from "./session";
import {
  buildScientMarkdownNodeViews,
  type ScientMarkdownExternalPresentationChange,
  type ScientMarkdownExternalPresentationRefresh,
  type ScientMarkdownFootnoteNodeViewRegistration,
  type ScientMarkdownImageSourceResolver,
  type ScientMarkdownTheme,
} from "../nodes";
import type { ScientNestedCodeEditor } from "../nodes/codeMirrorCodeEditor";
import type {
  ScientMarkdownImageNodeViewOptions,
  ScientMarkdownImageNodeViewRegistration,
} from "../nodes/imageNodeView";
import type { MarkdownDocumentFont } from "../documentFont";
import {
  documentFontEditable,
  documentFontOf,
  filterScientMarkdownSlashCommands,
  runScientMarkdownCommand,
  runScientMarkdownDocumentFont,
  runScientMarkdownFontStep,
  runScientMarkdownTableInsert,
  type ScientMarkdownCommand,
  type ScientMarkdownTableDimensions,
} from "./commands";
import { scientMarkdownParser, scientMarkdownSchema } from "./schema";
import { selectionMarkValue } from "./selectionMarkValue";
import { popupTarget, setPopupTarget } from "./popupTarget";
import { drawnPointsAt } from "../../writing/fontChoices";
import {
  addImageUploadPlaceholder,
  imageUploadPlaceholderPosition,
  removeImageUploadPlaceholder,
} from "./imageUploads";
import {
  clearScientMarkdownSearch,
  configureScientMarkdownSearch,
  navigateScientMarkdownSearch,
  replaceScientMarkdownSearchMatches,
  scientMarkdownSearchState,
} from "./search";
import {
  runScientMarkdownBlockAction,
  selectedTopLevelBlock,
  type ScientMarkdownBlockAction,
} from "./blocks";
import {
  scientMarkdownOutlineIndexAt,
  scientMarkdownOutlineState,
  type ScientMarkdownOutlineItem,
} from "./outline";
import {
  runScientMarkdownHistory,
  scientMarkdownExternalHistory,
  type ScientMarkdownExternalHistory,
} from "./plugins";
import { destroyLazyViewport, scrollRootOf, setLazyViewportActive } from "../nodes/lazyViewport";
import { scientMarkdownHistoryIntentKey } from "./historyIntent";
import { SCIENT_MARKDOWN_LONG_DOCUMENT_CLASS } from "./viewportPins";
import { ScientNestedFieldCarets } from "./nestedFieldCarets";
import { mapSourceSelection } from "./nestedFieldSource";
import { documentEdgeSelection, documentEdgeText, edgeExtensionAnchor } from "./safeSelection";
import type {
  ScientMarkdownLinkCopyRequest,
  ScientMarkdownLinkContextMenuAction,
  ScientMarkdownLinkContextMenuRequest,
  ScientMarkdownLinkKind,
} from "../linkContextMenu";
import type { ScientMarkdownLinkOpenHandler } from "../linkOpen";
import type {
  ScientMarkdownTableContextMenuAction,
  ScientMarkdownTableContextMenuHandler,
} from "../tableContextMenu";
import {
  scientMarkdownFootnoteDefinitionId,
  scientMarkdownFootnotePresentation,
  type ScientMarkdownFootnotePresentation,
} from "../footnotes";
import type {
  ScientMarkdownFootnoteContextMenuAction,
  ScientMarkdownFootnoteContextMenuHandler,
  ScientMarkdownFootnoteContextMenuRequest,
} from "../footnoteContextMenu";
import { matchesScientMarkdownShortcut, SCIENT_MARKDOWN_COMMAND_SHORTCUTS } from "../shortcuts";
import { ShortcutSequence } from "../../keyboard/sequence";
import { registerShortcutClaim } from "../../keyboard/ownership";
import { subscribeKeyboardPreferences } from "../../keyboard/preferences";
import { markdownMathController } from "~/scient/math/input/markdownAdapter";
import { isScientMessageCopyHtml } from "~/scient/clipboard/messageCopyMarker";
import {
  filterLibraryCitations,
  type LibraryCitationCandidate,
} from "~/scient/sources/libraryCitations";
import { citationOpenRequest, type ScientMarkdownCitationOpenRequest } from "./citationOpenRequest";
import {
  insertLibraryCitation,
  libraryCitationQuery,
  type LibraryCitationQuery,
} from "./libraryCitation";

import { RESULT_PROTOCOL } from "@t3tools/shared/computeResults";
import {
  resultFigureNode,
  scientMarkdownResultReferences,
  resultTableSlice,
  resultValueNode,
  setResultMarks,
  updateResults,
  type EditorResultReference,
  type ResultMarkState,
  type ResultUpdate,
} from "./results";

export interface ResultInsertionPoint {
  readonly doc: ProseMirrorNode;
  readonly from: number;
  readonly to: number;
}

const UploadedImage = Schema.Struct({
  src: Schema.String,
  alt: Schema.String,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ScientMarkdownUploadedImage = typeof UploadedImage.Type;

/** An image upload the editor is waiting on, for the host to show and offer to cancel. */
export interface ScientMarkdownPendingImageUpload {
  readonly id: string;
  readonly fileName: string;
  /**
   * The upload finished while the view was hidden; the image goes in at its placeholder when the
   * view is shown again.
   */
  readonly ready: boolean;
}

/**
 * An upload finished but its place is gone: the text around its placeholder was deleted or
 * replaced, the document was replaced, the editor turned read-only or was closed. Nothing was
 * inserted; `uploaded` lets the host offer to insert it again (`insertUploadedImage`).
 */
export class ScientMarkdownImageUploadLostError extends Schema.TaggedError<ScientMarkdownImageUploadLostError>()(
  "ScientMarkdownImageUploadLostError",
  { message: Schema.String, fileName: Schema.String, uploaded: UploadedImage },
) {}

function uploadedImageNode(uploaded: ScientMarkdownUploadedImage): ProseMirrorNode | null {
  return (
    scientMarkdownSchema.nodes.image?.create({
      src: uploaded.src,
      alt: uploaded.alt,
      title: uploaded.title ?? null,
    }) ?? null
  );
}

/** An insertion that arrives on its own (an upload) never joins the writer's typing on undo. */
function separateUndoStep(transaction: Transaction): Transaction {
  return closeHistory(transaction).setMeta(scientMarkdownHistoryIntentKey, {
    group: "command",
    close: true,
  });
}

interface ImageUploadEntry {
  readonly id: string;
  readonly fileName: string;
  /** The editor the placeholder lives in; another one (after a remount) cannot take it. */
  readonly view: EditorView;
  uploaded: ScientMarkdownUploadedImage | null;
}

export interface ScientMarkdownEditorViewOptions extends Pick<
  ScientProseMirrorSessionOptions,
  "projection" | "ledgerParser"
> {
  /**
   * Returns the owner's current resolver for the editor's own labels. Read at the point of use,
   * so labels drawn after a language switch use the new language without recreating the editor.
   */
  readonly messages: () => MessageResolver;
  readonly source: string;
  readonly revision: string;
  readonly authoritativeSource?: string;
  readonly mode?: MarkdownDocumentMode;
  readonly ariaLabel: string;
  /** Passed to the session as is; `change` has the exact patches and the history intent. */
  readonly onUserSourceChange?: (
    source: string,
    intent: MarkdownSaveIntent | null,
    change: ScientUserSourceChange,
  ) => void;
  readonly onWritebackRefusal?: (pending: ScientMarkdownPendingWriteback | null) => void;
  readonly onLocalHeadingOpened?: () => void;
  readonly onOpenLink?: ScientMarkdownLinkOpenHandler;
  readonly onOpenWikiLink?: ScientMarkdownLinkOpenHandler;
  readonly resolveLinkFullPath?: (kind: ScientMarkdownLinkKind, target: string) => string | null;
  readonly onCopyLink?: (request: ScientMarkdownLinkCopyRequest, anchor: HTMLElement) => void;
  readonly showLinkContextMenu?: (
    request: ScientMarkdownLinkContextMenuRequest,
  ) => Promise<ScientMarkdownLinkContextMenuAction | null>;
  readonly showFootnoteContextMenu?: ScientMarkdownFootnoteContextMenuHandler;
  readonly showRichFenceContextMenu?: ScientRichFenceContextMenuHandler;
  readonly showTableContextMenu?: ScientMarkdownTableContextMenuHandler;
  readonly onSelectionSourceOffsetChange?: (sourceOffset: number) => void;
  readonly resolveImageSource?: ScientMarkdownImageSourceResolver;
  readonly imageOptions?: Omit<
    ScientMarkdownImageNodeViewOptions,
    "registerImage" | "uploadImage" | "editImageReference" | "onOpenImageLink"
  >;
  readonly onOpenSourceLine?: (line: number) => void;
  readonly resolveTheme?: () => ScientMarkdownTheme;
  readonly uploadImage?: (file: File) => Promise<ScientMarkdownUploadedImage>;
  /** A failed upload, or a `ScientMarkdownImageUploadLostError` for one with nowhere to go. */
  readonly onImageUploadFailure?: (error: unknown) => void;
  /**
   * The uploads in progress changed, including finished ones waiting for this hidden view to be
   * shown. Show them with a Cancel action (`cancelImageUpload`).
   */
  readonly onImageUploadsChange?: (
    uploads: ReadonlyArray<ScientMarkdownPendingImageUpload>,
  ) => void;
  readonly selectImage?: () => void;
  readonly wikiLinkTargetExists?: (target: string) => boolean | null;
  /** Opens what a clicked citation names; false leaves the click to the editor. */
  readonly onOpenCitation?: (request: ScientMarkdownCitationOpenRequest) => boolean;
  /** Shows a linked result's card beside the value or figure that was clicked. */
  /** `position` is the clicked result's, when the click landed on one, so the card shows that one. */
  readonly onOpenResult?: (href: string, anchor: HTMLElement, position?: number) => void;
  /** Opens the picker the Result command inserts from. */
  readonly selectResult?: () => void;
  /**
   * The document's one undo history, when it lives in the persistence session. ProseMirror then
   * keeps none: every undo route (keys, menus, the browser's Edit menu, equation fields) asks this.
   */
  readonly history?: ScientMarkdownExternalHistory;
}

/** Where a view shows its document: the selection and the first visible line, as source offsets. */
export interface MarkdownViewAnchor {
  readonly selection: { readonly anchor: number; readonly head: number } | null;
  readonly top: { readonly sourceOffset: number; readonly pixelOffset: number } | null;
  /**
   * Whether the writer could see the selection's head. The view taking over keeps it in view
   * after placing `top`; when false or absent, a caret left off screen stays there.
   */
  readonly caretVisible?: boolean;
}

const FOOTNOTE_NODE_NAMES = new Set(["footnote_reference", "footnote_definition"]);

function footnoteSignature(doc: ProseMirrorNode, from: number, to: number): string {
  const parts: string[] = [];
  for (let index = from; index < to; index += 1) {
    const block = doc.child(index);
    const visit = (node: ProseMirrorNode) => {
      if (FOOTNOTE_NODE_NAMES.has(node.type.name))
        parts.push(`${node.type.name}\u0000${String(node.attrs.label)}`);
    };
    visit(block);
    block.descendants((node) => {
      visit(node);
      return !node.isLeaf;
    });
  }
  return parts.join("\u0001");
}

/**
 * Whether footnote numbering may differ between two documents: the footnotes, in order, of the
 * top-level blocks that are not shared between them. Typing in a paragraph compares one block.
 */
function footnotesChanged(before: ProseMirrorNode, after: ProseMirrorNode): boolean {
  if (before === after) return false;
  const shared = Math.min(before.childCount, after.childCount);
  let start = 0;
  while (start < shared && before.child(start) === after.child(start)) start += 1;
  let endBefore = before.childCount;
  let endAfter = after.childCount;
  while (
    endBefore > start &&
    endAfter > start &&
    before.child(endBefore - 1) === after.child(endAfter - 1)
  ) {
    endBefore -= 1;
    endAfter -= 1;
  }
  return footnoteSignature(before, start, endBefore) !== footnoteSignature(after, start, endAfter);
}

export interface ScientMarkdownEditorSnapshot {
  readonly activeMarks: ReadonlyArray<string>;
  readonly blockType: string;
  readonly canDeleteBlock: boolean;
  readonly canDuplicateBlock: boolean;
  readonly canMoveBlockDown: boolean;
  readonly canMoveBlockUp: boolean;
  readonly canRedo: boolean;
  readonly canSetWikiLink: boolean;
  readonly canUndo: boolean;
  readonly citationActiveIndex: number;
  /** Library sources matching what follows `[@`; empty when the menu is closed. */
  readonly citationItems: ReadonlyArray<LibraryCitationCandidate>;
  readonly documentFont: MarkdownDocumentFont;
  readonly documentFontEditable: boolean;
  readonly editable: boolean;
  readonly headingLevel: number | null;
  readonly findActiveIndex: number;
  readonly findCaseSensitive: boolean;
  readonly findFocusRequest: number;
  readonly findMatchCount: number;
  readonly findOpen: boolean;
  readonly findQuery: string;
  readonly fontFamily: string | null;
  /** True when the selection mixes several fonts; fontFamily is then null. */
  readonly fontFamilyMixed: boolean;
  readonly fontSize: number | null;
  /** True when the selection mixes several sizes; fontSize is then null. */
  readonly fontSizeMixed: boolean;
  readonly findWholeWord: boolean;
  readonly inTable: boolean;
  readonly listKind: "bullet" | "ordered" | "task" | null;
  readonly linkEditRequest: number;
  readonly outlineActiveIndex: number;
  readonly outlineItems: ReadonlyArray<ScientMarkdownOutlineItem>;
  /** Linked results in the document; the same array until the document changes. */
  readonly resultReferences: ReadonlyArray<EditorResultReference>;
  readonly selectionEmpty: boolean;
  readonly selectedWikiLinkTarget: string | null;
  readonly slashActiveIndex: number;
  readonly slashQuery: string | null;
  readonly tableAlignment: string | null;
  readonly textDirection: "ltr" | "rtl" | null;
  readonly version: number;
  readonly wikiLinkEditRequest: number;
}

function modeIsEditable(mode: MarkdownDocumentMode): boolean {
  return mode === "write";
}

function documentIsEmpty(document: ProseMirrorNode): boolean {
  return (
    document.childCount === 1 &&
    document.firstChild?.type.name === "paragraph" &&
    document.firstChild.content.size === 0
  );
}

const ordinaryLinkDoubleClickDelayMs = 220;

interface WikiLinkSelection {
  readonly from: number;
  readonly label: string | null;
  readonly target: string | null;
  readonly to: number;
}

interface TableContextSelection {
  readonly from: number;
  readonly tablePosition: number;
  readonly to: number;
}

interface FootnoteContextSelection {
  readonly label: string;
  readonly referencePosition: number;
  readonly request: ScientMarkdownFootnoteContextMenuRequest;
}

function selectionIncludesTableCell(selection: Selection, cellPosition: number): boolean {
  if (selection instanceof CellSelection) {
    let included = false;
    selection.forEachCell((_cell, position) => {
      if (position === cellPosition) included = true;
    });
    return included;
  }
  return cellAround(selection.$from)?.pos === cellPosition;
}

function contextMenuPosition(event: MouseEvent, anchor: Element): { x: number; y: number } {
  if (event.clientX !== 0 || event.clientY !== 0) {
    return { x: event.clientX, y: event.clientY };
  }
  const bounds = anchor.getBoundingClientRect();
  return {
    x: Math.max(0, bounds.left + Math.min(bounds.width, 12)),
    y: Math.max(0, bounds.top + Math.min(bounds.height, 12)),
  };
}

/**
 * Resolve one source-safe wiki-link label. Pointer selections can include an
 * adjacent space, so preserve that whitespace outside the replacement instead
 * of hiding the command or moving the space into the wiki-link label.
 */
function resolveWikiLinkSelection(state: EditorState): WikiLinkSelection | null {
  const { selection } = state;
  if (
    selection.empty ||
    !(selection instanceof TextSelection) ||
    selection.$from.parent !== selection.$to.parent ||
    !selection.$from.parent.inlineContent
  ) {
    return null;
  }

  const selectedNode = state.doc.nodeAt(selection.from);
  if (
    selectedNode !== null &&
    selectedNode.type === scientMarkdownSchema.nodes.wiki_link &&
    selection.to === selection.from + selectedNode.nodeSize
  ) {
    return {
      from: selection.from,
      label: typeof selectedNode.attrs.label === "string" ? selectedNode.attrs.label : null,
      target: String(selectedNode.attrs.target),
      to: selection.to,
    };
  }

  let containsNonTextLeaf = false;
  state.doc.nodesBetween(selection.from, selection.to, (node) => {
    if (node.isLeaf && !node.isText) containsNonTextLeaf = true;
    return !containsNonTextLeaf;
  });
  if (containsNonTextLeaf) return null;

  const selectedText = state.doc.textBetween(selection.from, selection.to, "", "");
  const label = selectedText.trim();
  if (label.length === 0 || label.includes("]]")) return null;

  const leadingWhitespace = selectedText.length - selectedText.trimStart().length;
  const trailingWhitespace = selectedText.length - selectedText.trimEnd().length;
  return {
    from: selection.from + leadingWhitespace,
    label,
    target: null,
    to: selection.to - trailingWhitespace,
  };
}

/** The empty document's hint: announced to screen readers and drawn by the stylesheet. */
function placeholderAttributes(placeholder: string): Readonly<Record<string, string>> {
  const cssString = `"${placeholder.replace(/["\\]/g, "\\$&").replace(/\n/g, " ")}…"`;
  return { "aria-placeholder": placeholder, style: `--scient-markdown-placeholder: ${cssString}` };
}

/** Viewport box of the range's ends and the lines between them. */
function rangeRect(view: EditorView, from: number, to: number): DOMRect {
  const start = view.coordsAtPos(from);
  const end = view.coordsAtPos(to);
  const left = Math.min(start.left, end.left);
  const top = Math.min(start.top, end.top);
  return new DOMRect(
    left,
    top,
    Math.max(start.right, end.right) - left,
    Math.max(start.bottom, end.bottom) - top,
  );
}

function accessibilityAttributes(
  m: MessageResolver,
  mode: MarkdownDocumentMode,
  ariaLabel: string,
  empty: boolean,
): Readonly<Record<string, string>> {
  const editable = modeIsEditable(mode);
  const common = {
    "aria-label": ariaLabel,
    class: `scient-markdown-document is-${mode}${empty ? " is-empty" : ""}`,
  };
  return editable
    ? {
        ...common,
        "aria-multiline": "true",
        ...(empty ? placeholderAttributes(m(msg("Start writing"))) : {}),
        role: "textbox",
      }
    : { ...common, role: "document" };
}

/**
 * Owns exactly one EditorView for a mounted document. Mode transitions update
 * view props in place and never recreate, parse, or transact the document.
 */
export class ScientMarkdownEditorView {
  readonly mathInput = markdownMathController(
    () => this.editorView,
    () => this.selectPopupTarget(),
  );
  private keyboardStatus: HTMLSpanElement | null = null;
  private readonly keyboardSequence = new ShortcutSequence("markdown", (hint) => {
    if (this.keyboardStatus) this.keyboardStatus.textContent = hint;
  });
  private releaseKeyboard: (() => void) | null = null;
  executeKeyboardCommand(command: string): boolean {
    const id = command.replace(/^markdown\./u, "");
    if (id === "find") {
      this.requestFind();
      return true;
    }
    if (!this.active || !modeIsEditable(this.mode)) return false;
    if (id === "link") return this.requestLinkEdit();
    if (id === "duplicateBlock") return this.executeBlock("duplicate");
    if (id === "fontSizeLarger") return this.stepFontSize(1);
    if (id === "fontSizeSmaller") return this.stepFontSize(-1);
    if (id === "moveBlockUp") return this.executeBlock("move-up");
    if (id === "moveBlockDown") return this.executeBlock("move-down");
    const mapped = SCIENT_MARKDOWN_COMMAND_SHORTCUTS.find(([shortcut]) => shortcut === id);
    return mapped ? this.execute(mapped[1]) : false;
  }
  private releaseMathInput: (() => void) | null = null;
  private pastingMessageCopyText = false;
  readonly session: ScientProseMirrorSession;
  private editorView: EditorView | null = null;
  private mode: MarkdownDocumentMode;
  private readonly listeners = new Set<() => void>();
  private readonly codeEditors = new Set<ScientNestedCodeEditor>();
  private readonly rawSourceEditors = new Set<HTMLTextAreaElement>();
  private readonly taskCheckboxes = new Set<HTMLInputElement>();
  private readonly wikiLinks = new Map<HTMLElement, () => number | undefined>();
  private readonly imageNodeViews = new Map<HTMLElement, ScientMarkdownImageNodeViewRegistration>();
  private readonly footnoteNodeViews = new Map<
    HTMLElement,
    ScientMarkdownFootnoteNodeViewRegistration
  >();
  private readonly externalPresentationRefreshers =
    new Set<ScientMarkdownExternalPresentationRefresh>();
  private pendingLinkOpen: ReturnType<typeof globalThis.setTimeout> | null = null;
  private linkPointerOrigin: { readonly x: number; readonly y: number } | null = null;
  private linkPointerDragged = false;
  /** A caret popup follows its text; see `followPopupTarget`. */
  private popupTargetFollowed = false;
  private slashActiveIndex = 0;
  private citationCandidates: ReadonlyArray<LibraryCitationCandidate> = [];
  private citationActiveIndex = 0;
  /** Where the `/` or `[@` starts whose menu Escape closed, for as long as the caret stays in it. */
  private menuDismissedFrom: number | null = null;
  private findOpen = false;
  private findFocusRequest = 0;
  private findReturnFocus: HTMLElement | null = null;
  private imageUploadSequence = 0;
  private readonly imageUploads = new Map<string, ImageUploadEntry>();
  private linkEditRequest = 0;
  private wikiLinkEditRequest = 0;
  private lastPublishedSelectionSourceOffset: number | null = null;
  private selectionSyncSuppressed = false;
  private snapshotVersion = 0;
  private snapshot: ScientMarkdownEditorSnapshot;

  /** Replaces `options.ariaLabel` once the document is renamed in place. */
  private ariaLabel: string | null = null;
  /** Whether this view is the one the writer sees; see `setActive`. */
  private active = true;
  /**
   * Whether the writer's edits still land. It closes with `active`, except that text an input
   * method was composing when the view was hidden is still committed first.
   */
  private acceptsInput = true;
  private inputCloseCheck: number | null = null;
  /** Bumped to stop a running anchor alignment (a newer anchor, hiding, closing). */
  private anchorAlignment = 0;
  private stopCaretFollow: (() => void) | null = null;
  private snapshotStale = false;
  /**
   * The nested field (equation, code, table cell) an input method is composing in. Composing
   * lasts only while it is in the document and holds focus: a field removed or left mid-way never
   * sees its `compositionend`.
   */
  private fieldComposition: HTMLElement | null = null;
  private readonly compositionListeners = new Set<() => void>();
  private compositionCheck: number | null = null;
  /** The caret between Source and an equation's, code block's or caption's own field. */
  private readonly nestedCarets: ScientNestedFieldCarets;
  /**
   * The shared history's listener, held only while mounted: React can build a controller and
   * discard it unmounted (StrictMode, an abandoned render), and a listener would keep its document.
   */
  private releaseHistory: (() => void) | null = null;
  private footnotePresentationCache: {
    readonly doc: ProseMirrorNode;
    readonly presentation: ScientMarkdownFootnotePresentation;
  } | null = null;

  constructor(private readonly options: ScientMarkdownEditorViewOptions) {
    this.mode = options.mode ?? "read";
    this.session = new ScientProseMirrorSession(options);
    this.nestedCarets = new ScientNestedFieldCarets(this.session);
    this.snapshot = this.createSnapshot();
  }

  /**
   * Hidden views keep their selection and DOM. Pause input, uploads and lazy presentation
   * while hidden. The host changes visibility on the container to avoid restyling each node.
   */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    const view = this.editorView;
    this.cancelInputClose();
    if (active) this.acceptsInput = true;
    else {
      this.cancelPendingLinkOpen();
      this.stopTrackingLinkPointer();
      this.keyboardSequence.cancel();
      this.popupTargetFollowed = false;
      this.anchorAlignment += 1;
      this.stopCaretFollow?.();
      this.nestedCarets.forgetHandoff();
      const composing = this.isComposing();
      // Blurring ends a composition; ProseMirror commits its text a little later.
      const focused = view?.dom.ownerDocument.activeElement ?? null;
      if (focused !== null && view?.dom.contains(focused)) (focused as HTMLElement).blur();
      if (composing) this.closeInputAfterComposition();
      else this.acceptsInput = false;
    }
    if (view) setLazyViewportActive(view, active);
    if (active && this.snapshotStale) this.publishSnapshot(false);
    // Uploads that finished while hidden go in now, at their placeholders as since mapped.
    if (active)
      for (const entry of this.imageUploads.values())
        if (entry.uploaded) this.completeImageUpload(entry);
  }

  get isActive(): boolean {
    return this.active;
  }

  /** An input method is composing in the editor or in one of its fields. */
  isComposing(): boolean {
    return this.fieldComposing() || this.editorView?.composing === true;
  }

  private fieldComposing(): boolean {
    const field = this.fieldComposition;
    if (field === null || !field.isConnected) return false;
    const focused = field.ownerDocument.activeElement;
    return focused !== null && field.contains(focused);
  }

  /**
   * Forgets a field composition that ended without `compositionend` (its field was removed or
   * lost focus) and tells the waiting callers once. True when one was dropped.
   */
  private dropEndedFieldComposition(): boolean {
    if (this.fieldComposition === null || this.fieldComposing()) return false;
    this.fieldComposition = null;
    return true;
  }

  /** Runs once composition has ended everywhere in the editor (after its input is accepted). */
  onCompositionSettled(listener: () => void): () => void {
    this.compositionListeners.add(listener);
    return () => this.compositionListeners.delete(listener);
  }

  private readonly handleCompositionStart = (event: CompositionEvent) => {
    // ProseMirror tracks its own composition (`view.composing`); this follows nested fields.
    const target = event.target;
    if (target instanceof HTMLElement && target !== this.editorView?.dom)
      this.fieldComposition = target;
  };

  private readonly handleCompositionEnd = (event: CompositionEvent) => {
    const field = this.fieldComposition;
    if (field !== null && event.target instanceof Node && field.contains(event.target))
      this.fieldComposition = null;
    this.scheduleCompositionSettled();
  };

  /** Focus elsewhere in the editor ends working in a nested field; focus outside does not. */
  private readonly trackNestedField = (event: FocusEvent) => {
    const dom = this.editorView?.dom;
    if (dom) this.nestedCarets.track(event, dom);
  };

  /** Leaving a composing field ends its composition, even if no `compositionend` comes. */
  private readonly handleFieldFocusOut = (event: FocusEvent) => {
    const field = this.fieldComposition;
    if (field !== null && event.target instanceof Node && field.contains(event.target))
      this.scheduleCompositionSettled();
  };

  /**
   * Closes input once the composition the view was hidden during is committed, or after a few
   * frames if the input method never ends it: a hidden view must not keep taking edits.
   */
  private closeInputAfterComposition(frames = 10): void {
    this.inputCloseCheck = requestAnimationFrame(() => {
      this.inputCloseCheck = null;
      if (this.active) return;
      if (this.isComposing() && frames > 0) {
        this.closeInputAfterComposition(frames - 1);
        return;
      }
      this.acceptsInput = false;
    });
  }

  private cancelInputClose(): void {
    if (this.inputCloseCheck !== null) cancelAnimationFrame(this.inputCloseCheck);
    this.inputCloseCheck = null;
  }

  /** ProseMirror finishes a composition slightly after `compositionend`; wait for it. */
  private scheduleCompositionSettled(attempts = 10): void {
    if (this.compositionCheck !== null) cancelAnimationFrame(this.compositionCheck);
    this.compositionCheck = requestAnimationFrame(() => {
      this.compositionCheck = null;
      this.dropEndedFieldComposition();
      if (this.isComposing()) {
        if (attempts > 0) this.scheduleCompositionSettled(attempts - 1);
        return;
      }
      [...this.compositionListeners].forEach((listener) => listener());
    });
  }

  /** The selection and first visible line, for the other view to continue from. */
  captureViewAnchor(scroller: HTMLElement): MarkdownViewAnchor | null {
    const view = this.editorView;
    if (!view) return null;
    const { anchor, head } = view.state.selection;
    // Exact inside text (the parser's inline spans) or inside a nested field (TeX, code, a
    // caption); the first visible line stays block-granular.
    const selection =
      this.nestedCarets.capture(view) ??
      this.session.sourceSelectionForDocumentSelection(anchor, head);
    const bounds = scroller.getBoundingClientRect();
    const content = view.dom.getBoundingClientRect();
    let top: MarkdownViewAnchor["top"] = null;
    const found = view.posAtCoords({
      left: Math.min(Math.max(content.left + 24, bounds.left + 1), content.right - 1),
      top: Math.max(bounds.top, content.top) + 1,
    });
    if (found) {
      const sourceOffset = this.session.sourceOffsetForDocumentPosition(found.pos);
      // Measured where `applyViewAnchor` aligns the offset (a list's start, say, rather than the
      // text the line was found in), so a round trip with no change puts it back exactly.
      const aligned =
        sourceOffset === null ? null : this.session.documentPositionForSourceOffset(sourceOffset);
      if (sourceOffset !== null && aligned !== null) {
        const position = Math.max(0, Math.min(aligned, view.state.doc.content.size));
        top = { sourceOffset, pixelOffset: view.coordsAtPos(position).top - bounds.top };
      }
    }
    const caret = selection ? this.headRect(view) : null;
    const caretVisible =
      caret !== null && caret.height > 0 && caret.bottom > bounds.top && caret.top < bounds.bottom;
    return { selection, top, caretVisible };
  }

  /**
   * Where the caret is drawn: in the nested field that holds it (at its own caret when focused),
   * else at the selection's head. Its block is pinned, so this lays out nothing off screen.
   */
  private headRect(view: EditorView): DOMRect | null {
    const { selection } = view.state;
    if (selection instanceof NodeSelection) {
      const dom = view.nodeDOM(selection.from);
      if (!(dom instanceof HTMLElement)) return null;
      const active = dom.ownerDocument.activeElement;
      if (active instanceof HTMLElement && dom.contains(active)) {
        const domSelection = dom.ownerDocument.getSelection();
        if (domSelection?.focusNode && active.contains(domSelection.focusNode)) {
          const range = document.createRange();
          range.setStart(domSelection.focusNode, domSelection.focusOffset);
          const rect = range.getClientRects()[0];
          if (rect) return rect;
        }
        return active.getBoundingClientRect();
      }
      return dom.getBoundingClientRect();
    }
    const coords = view.coordsAtPos(selection.head);
    return new DOMRect(coords.left, coords.top, 0, coords.bottom - coords.top);
  }

  /** Continues from another view's anchor: same selection, same line at the same height. */
  applyViewAnchor(anchor: MarkdownViewAnchor, scroller: HTMLElement): void {
    const view = this.editorView;
    if (!view) return;
    // An anchor with no selection (the host aligning the line after activation) keeps the caret
    // and its nested field handoff.
    if (anchor.selection) this.nestedCarets.forgetHandoff();
    const field =
      anchor.selection && modeIsEditable(this.mode)
        ? this.nestedCarets.place(view, anchor.selection)
        : false;
    const mapped =
      anchor.selection && !field
        ? this.session.documentSelectionForSourceSelection(
            anchor.selection.anchor,
            anchor.selection.head,
          )
        : null;
    if (mapped) {
      const doc = view.state.doc;
      const clamp = (position: number) => Math.max(0, Math.min(position, doc.content.size));
      const selection = TextSelection.between(
        doc.resolve(clamp(mapped.anchor)),
        doc.resolve(clamp(mapped.head)),
      );
      if (!selection.eq(view.state.selection)) {
        view.dispatch(
          view.state.tr
            .setSelection(selection)
            .setMeta(scientMarkdownTransactionOriginKey, "system")
            .setMeta("addToHistory", false),
        );
      }
    }
    this.stopCaretFollow?.();
    const alignment = ++this.anchorAlignment;
    const keepCaret = anchor.caretVisible === true;
    if ((!anchor.top && !keepCaret) || !this.active) return;
    const doc = view.state.doc;
    const mappedTop = anchor.top
      ? this.session.documentPositionForSourceOffset(anchor.top.sourceOffset)
      : null;
    const top =
      anchor.top && mappedTop !== null
        ? {
            position: Math.max(0, Math.min(mappedTop, doc.content.size)),
            pixelOffset: anchor.top.pixelOffset,
          }
        : null;
    if (!top && !keepCaret) return;
    // The writer scrolling, clicking or typing takes over from the alignment.
    const yield_ = () => {
      if (this.anchorAlignment === alignment) this.anchorAlignment += 1;
    };
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const type of inputs) scroller.addEventListener(type, yield_, { passive: true });
    const finish = () => {
      for (const type of inputs) scroller.removeEventListener(type, yield_);
    };
    // Skipped blocks may take their real height several quiet frames after the scroll.
    // Keep checking for the full window in long documents. Elsewhere two stable frames suffice.
    const longDocument = view.dom.classList.contains(SCIENT_MARKDOWN_LONG_DOCUMENT_CLASS);
    const MAX_FRAMES = 12;
    let stable = 0;
    const align = (remaining: number) => {
      if (
        this.editorView !== view ||
        !this.active ||
        this.anchorAlignment !== alignment ||
        view.state.doc !== doc ||
        !scroller.isConnected
      ) {
        finish();
        return;
      }
      const bounds = scroller.getBoundingClientRect();
      let delta = top ? view.coordsAtPos(top.position).top - bounds.top - top.pixelOffset : 0;
      // Then the caret into view where the line alone would leave it out (further down than the
      // other view's screen was tall); a field taller than the screen shows its start.
      const caret = keepCaret ? this.headRect(view) : null;
      if (caret && caret.height > 0) {
        const height = scroller.clientHeight;
        const caretTop = caret.top - bounds.top - delta;
        const caretBottom = caretTop + caret.height;
        const tall = caret.height >= height;
        const inView = tall
          ? caretTop <= 1 && caretBottom >= height - 1
          : caretTop >= -1 && caretBottom <= height + 1;
        if (!inView) delta += caretTop < 0 || tall ? caretTop : caretBottom - height;
      }
      if (Math.abs(delta) >= 1) {
        scroller.scrollTop += delta;
        stable = 0;
      } else stable += 1;
      if (remaining === 0 || (!longDocument && stable >= 2)) {
        finish();
        return;
      }
      requestAnimationFrame(() => align(remaining - 1));
    };
    align(MAX_FRAMES);
  }

  get view(): EditorView | null {
    return this.editorView;
  }

  getSnapshot = (): ScientMarkdownEditorSnapshot => this.snapshot;

  /**
   * Viewport anchor for the floating selection toolbar: the horizontal center
   * of the first selected line plus the selection's outer top and bottom, or
   * null when the selection is not inline text (empty, node, or cell), or is only
   * the match the open find bar shows: the toolbar would cover that bar.
   */
  selectionToolbarAnchor(): { left: number; top: number; bottom: number } | null {
    const view = this.editorView;
    if (!view) return null;
    const { selection } = view.state;
    if (selection.empty || !(selection instanceof TextSelection)) return null;
    if (this.findOpen) {
      const search = scientMarkdownSearchState(view.state);
      const match = search.matches[search.activeIndex];
      if (match?.from === selection.from && match.to === selection.to) return null;
    }
    const fromCoords = view.coordsAtPos(selection.from);
    const toCoords = view.coordsAtPos(selection.to);
    const sameLine = Math.abs(fromCoords.top - toCoords.top) < 4;
    const left = sameLine ? (fromCoords.left + toCoords.left) / 2 : fromCoords.left;
    return {
      left,
      top: Math.min(fromCoords.top, toCoords.top),
      bottom: Math.max(fromCoords.bottom, toCoords.bottom),
    };
  }

  /**
   * Viewport box of the caret, or of the selection's ends and the lines between them, for popups
   * the keyboard opens at the text. Null before the editor is mounted.
   */
  caretRect(): DOMRect | null {
    const view = this.editorView;
    if (!view) return null;
    const { from, to } = view.state.selection;
    return rangeRect(view, from, to);
  }

  /**
   * Starts or stops following the selection through edits to the document, for a popup opened at
   * it. While it is followed, `popupTargetRect` measures where it has moved.
   */
  followPopupTarget(follow: boolean, link = false): void {
    const view = this.editorView;
    if (!view) return;
    this.popupTargetFollowed = follow;
    const { from, to, empty } = view.state.selection;
    // Cmd+K at a caret in or beside a link edits that link: its whole run, as it is now.
    const target = (link && empty && selectedMarkdownLink(view.state)) || { from, to };
    view.dispatch(
      setPopupTarget(view.state.tr, follow ? { from: target.from, to: target.to } : null)
        .setMeta(scientMarkdownTransactionOriginKey, "system")
        .setMeta("addToHistory", false),
    );
  }

  /**
   * Whether the followed text is lost: an edit changed it, or the document was replaced. Its
   * popup stays open but must not act.
   */
  popupTargetLost(): boolean {
    const target = this.editorView ? popupTarget(this.editorView.state) : null;
    return this.popupTargetFollowed && (target === null || target === "deleted");
  }

  /** Where the followed text is now; "lost" once an edit changed it; null when none is followed. */
  private followedPopupRange(): { readonly from: number; readonly to: number } | "lost" | null {
    if (this.popupTargetLost()) return "lost";
    const target = this.editorView ? popupTarget(this.editorView.state) : null;
    return target === "deleted" ? "lost" : target;
  }

  /**
   * Selects the followed text again, so a popup's action applies to it whatever moved the
   * selection since it opened (an undo, an outside update). "lost" once an edit changed that
   * text, and the action must not run; null when no text is followed.
   */
  selectPopupTarget(): "selected" | "lost" | null {
    const view = this.editorView;
    const target = this.followedPopupRange();
    if (!view || target === null) return null;
    if (target === "lost") return "lost";
    const { doc, selection } = view.state;
    if (selection.from === target.from && selection.to === target.to) return "selected";
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.between(doc.resolve(target.from), doc.resolve(target.to)))
        .setMeta(scientMarkdownTransactionOriginKey, "system"),
    );
    return "selected";
  }

  /** Viewport box of the followed text, or null once edits removed it or replaced the document. */
  popupTargetRect(): DOMRect | null {
    const view = this.editorView;
    const target = view ? popupTarget(view.state) : null;
    if (!view || target === null || target === "deleted") return null;
    return rangeRect(view, target.from, target.to);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  mount(element: HTMLElement): EditorView {
    if (this.editorView !== null) return this.editorView;
    this.editorView = new EditorView(element, this.directProps());
    // The snapshot published below picks up any history change made since construction.
    this.releaseHistory ??=
      this.options.history?.subscribe(() => this.publishSnapshot(false)) ?? null;
    // Observer reports arrive asynchronously, so a dormant mount is marked before any of them.
    if (!this.active) setLazyViewportActive(this.editorView, false);
    this.keyboardStatus = document.createElement("span");
    this.keyboardStatus.setAttribute("role", "status");
    this.keyboardStatus.className = "text-xs text-muted-foreground";
    element.append(this.keyboardStatus);
    const releaseClaim = registerShortcutClaim(
      this.editorView.dom,
      (event) =>
        this.active &&
        !(
          event.target instanceof HTMLElement && event.target.closest("input,textarea,.cm-editor")
        ) &&
        this.keyboardSequence.peek(event) !== null,
    );
    const refreshKeys = subscribeKeyboardPreferences(() => {
      this.keyboardSequence.cancel();
      this.publishSnapshot();
    });
    const blurKeys = () => this.keyboardSequence.cancel();
    const dom = this.editorView.dom;
    dom.addEventListener("focusout", blurKeys);
    // Nested fields compose inside the editor's DOM too; one pair of listeners sees them all.
    dom.addEventListener("compositionstart", this.handleCompositionStart, true);
    dom.addEventListener("compositionend", this.handleCompositionEnd, true);
    dom.addEventListener("focusout", this.handleFieldFocusOut, true);
    dom.addEventListener("focusin", this.trackNestedField, true);
    this.releaseKeyboard = () => {
      releaseClaim();
      refreshKeys();
      dom.removeEventListener("focusout", blurKeys);
      dom.removeEventListener("compositionstart", this.handleCompositionStart, true);
      dom.removeEventListener("compositionend", this.handleCompositionEnd, true);
      dom.removeEventListener("focusout", this.handleFieldFocusOut, true);
      dom.removeEventListener("focusin", this.trackNestedField, true);
    };
    this.releaseMathInput = this.mathInput.attach(
      this.editorView.dom,
      (event) =>
        event.target instanceof HTMLElement &&
        !event.target.closest("input, textarea, .cm-editor, [data-scient-math-tools]"),
    );
    this.syncNodeViewEditability();
    this.refreshFootnoteNodeViews();
    this.publishSnapshot();
    if (modeIsEditable(this.mode)) this.editorView.focus();
    return this.editorView;
  }

  /** `focus: false` keeps focus where it is when the document becomes editable again. */
  setMode(mode: MarkdownDocumentMode, options: { readonly focus?: boolean } = {}): void {
    if (this.mode === mode) return;
    this.cancelPendingLinkOpen();
    const wasEditable = modeIsEditable(this.mode);
    // Changing contenteditable under a focused caret forces Chromium to lay out
    // the whole document. Release it first, while the old view is still editable.
    const dom = this.editorView?.dom;
    if (wasEditable && dom && dom.ownerDocument.activeElement === dom) dom.blur();
    this.mode = mode;
    this.session.setMode(mode);
    this.syncViewProps();
    this.syncNodeViewEditability();
    this.refreshExternalPresentation("mode");
    this.refreshFootnoteNodeViews();
    this.publishSnapshot();
    if (!wasEditable && modeIsEditable(mode) && options.focus !== false) this.editorView?.focus();
  }

  /** The document was renamed in place; only its accessible name changes. */
  setAriaLabel(label: string): void {
    if ((this.ariaLabel ?? this.options.ariaLabel) === label) return;
    this.ariaLabel = label;
    this.syncViewProps();
  }

  focus(): void {
    const view = this.editorView;
    if (!view || !this.active || !modeIsEditable(this.mode)) {
      this.nestedCarets.forgetHandoff();
      return;
    }
    // The anchor put the caret in a nested field whose node is still selected (uploads that went
    // in since moved it with the document): the writer continues there.
    if (this.nestedCarets.focusHandoff(view)) return;
    view.focus();
  }

  selectAll(): boolean {
    const view = this.editorView;
    if (!view || !this.active || !modeIsEditable(this.mode)) return false;
    if (!(view.state.selection instanceof AllSelection)) {
      view.dispatch(
        view.state.tr
          .setSelection(new AllSelection(view.state.doc))
          .setMeta(scientMarkdownTransactionOriginKey, "system")
          .setMeta("addToHistory", false),
      );
    }
    view.focus();
    return true;
  }

  requestLinkEdit(): boolean {
    const selection = this.editorView?.state.selection;
    if (!modeIsEditable(this.mode) || !(selection instanceof TextSelection)) return false;
    this.linkEditRequest += 1;
    this.publishSnapshot(false);
    return true;
  }

  refreshExternalPresentation(change: ScientMarkdownExternalPresentationChange): void {
    if (change === "appearance") {
      this.codeEditors.forEach((editor) => editor.refreshAppearance());
    }
    this.externalPresentationRefreshers.forEach((refresh) => refresh(change));
  }

  containsEditorDomNode(node: globalThis.Node | null): boolean {
    return node !== null && (this.editorView?.dom.contains(node) ?? false);
  }

  applyTransaction(transaction: Transaction, origin: ScientMarkdownTransactionOrigin): void {
    if (this.editorView === null) throw new Error("Scient Markdown EditorView is not mounted.");
    // A hidden view never originates an edit; a late callback from it is dropped here. Text an
    // input method was composing when it was hidden is still committed (see `setActive`).
    if (!this.acceptsInput && origin === "user" && transaction.docChanged) return;
    if (origin === "user" && transaction.docChanged) this.cancelPendingLinkOpen();
    const previousDoc = this.editorView.state.doc;
    const wasEmpty = documentIsEmpty(previousDoc);
    const state = this.session.applyTransaction(transaction, origin);
    this.editorView.updateState(state);
    if (this.menuDismissedFrom !== null)
      this.menuDismissedFrom = transaction.mapping.map(this.menuDismissedFrom);
    if (state.doc !== transaction.before) {
      this.refreshImageContexts();
      // Node views read positions lazily; only a change to which footnotes exist, or their order,
      // renumbers them.
      if (footnotesChanged(previousDoc, state.doc)) this.refreshFootnoteNodeViews();
    }
    if (wasEmpty !== documentIsEmpty(state.doc)) {
      this.syncViewProps();
    }
    this.slashActiveIndex = 0;
    this.citationActiveIndex = 0;
    this.publishSnapshot();
  }

  replaceUserSource(source: string): void {
    const wasEmpty = this.editorView ? documentIsEmpty(this.editorView.state.doc) : true;
    this.invalidateImageEditing();
    const state = this.session.replaceUserSource(source);
    this.editorView?.updateState(state);
    this.refreshImageContexts();
    this.refreshFootnoteNodeViews();
    if (wasEmpty !== documentIsEmpty(state.doc)) {
      this.syncViewProps();
    }
    this.slashActiveIndex = 0;
    this.publishSnapshot(false);
  }

  /**
   * Takes back the refused edits the rich view holds, showing the text as it was before the first
   * of them (the draft never had them). With a shared history there is no ProseMirror undo to roll
   * them back, so the host's undo calls this first. False when nothing is held.
   */
  revertRefusedEdit(): boolean {
    if (!this.session.revertRefusedEdit()) return false;
    this.invalidateImageEditing();
    this.editorView?.updateState(this.session.state);
    this.refreshImageContexts();
    this.refreshFootnoteNodeViews();
    this.syncViewProps();
    this.publishSnapshot(false);
    return true;
  }

  restorePendingWriteback(
    pending: ScientMarkdownPendingWriteback,
    accepted: ScientProseMirrorSession["session"],
  ): void {
    const state = this.session.restorePendingWriteback(pending, accepted);
    this.invalidateImageEditing();
    this.editorView?.updateState(state);
    this.refreshImageContexts();
    this.refreshFootnoteNodeViews();
    this.syncViewProps();
    this.publishSnapshot(false);
  }

  confirmSave(intent: MarkdownSaveIntent, revision: string): void {
    this.session.confirmSave(intent, revision);
  }

  synchronizePersistence(snapshot: ScientProseMirrorSession["session"]): void {
    if (!this.applyOutside(() => this.session.synchronizePersistence(snapshot))) return;
    this.invalidateImageEditing();
    this.editorView?.updateState(this.session.state);
    this.refreshImageContexts();
    this.refreshFootnoteNodeViews();
    this.syncViewProps();
    this.publishSnapshot(false);
  }

  /**
   * Wait for composition to finish before applying. A stale update returns false.
   * Pass patches for outside changes to keep the writer in a rebuilt nested field,
   * with the caret mapped through the edit.
   */
  applyPreparedSourceUpdate(
    prepared: ScientReadySourceUpdate,
    outside?: { readonly patches: MarkdownExternalUpdate["patches"] },
  ): boolean {
    if (outside) return this.showOutsideChange(outside.patches, () => prepared.apply());
    if (!prepared.apply()) return false;
    this.showSessionState();
    return true;
  }

  private showOutsideChange(
    patches: MarkdownExternalUpdate["patches"],
    apply: () => boolean,
  ): boolean {
    const view = this.editorView;
    const working = view ? this.nestedCarets.captureFocused(view) : null;
    const text = this.session.session.draftSource;
    if (!this.applyOutside(apply, patches)) return false;
    this.showSessionState();
    if (view && working && view === this.editorView && modeIsEditable(this.mode))
      this.nestedCarets.keepWorking(view, text, working, patches);
    return true;
  }

  /** The session replaced the editor's state outside a transaction of this view. */
  private showSessionState(): void {
    this.editorView?.updateState(this.session.state);
    this.refreshImageContexts();
    this.refreshFootnoteNodeViews();
    this.syncViewProps();
    this.publishSnapshot(false);
  }

  /** A save intent for the current draft against the current baseline revision. */
  createSaveIntent(): MarkdownSaveIntent | null {
    return this.session.createSaveIntent();
  }

  receiveExternalSource(input: {
    readonly source: string;
    readonly revision: string;
  }): ScientExternalSourceResult {
    const result = this.session.receiveExternalSource(input);
    if (result === "adopted") {
      this.invalidateImageEditing();
      this.editorView?.updateState(this.session.state);
      this.refreshImageContexts();
      this.refreshFootnoteNodeViews();
      this.syncViewProps();
      this.slashActiveIndex = 0;
      this.publishSnapshot(false);
    }
    return result;
  }

  resolveExternalConflict(resolution: ScientExternalConflictResolution): void {
    if (resolution === "disk") this.invalidateImageEditing();
    const state = this.session.resolveExternalConflict(resolution);
    this.editorView?.updateState(state);
    this.refreshImageContexts();
    this.refreshFootnoteNodeViews();
    this.syncViewProps();
    this.publishSnapshot(false);
  }

  /** Adopt a complete disk snapshot as the CAS baseline without replacing the local document. */
  rebaseLocalChanges(input: { readonly source: string; readonly revision: string }): void {
    this.session.rebaseLocalChanges(input);
  }

  discardLocalChanges(input: { readonly source: string; readonly revision: string }): void {
    this.invalidateImageEditing();
    const state = this.session.discardLocalChanges(input);
    this.editorView?.updateState(state);
    this.refreshImageContexts();
    this.refreshFootnoteNodeViews();
    this.syncViewProps();
    this.publishSnapshot(false);
  }

  private resultReferencesOf(state: EditorState): ReadonlyArray<EditorResultReference> {
    return scientMarkdownResultReferences(state);
  }

  /** Whether this editor has a project whose results it can insert. */
  get canInsertResults(): boolean {
    return this.options.selectResult !== undefined;
  }

  resultReferences(): ReadonlyArray<EditorResultReference> {
    return this.resultReferencesOf(this.editorView?.state ?? this.session.state);
  }

  setResultMarks(states: ReadonlyMap<string, ResultMarkState>): void {
    const view = this.editorView;
    if (!view) return;
    view.dispatch(
      setResultMarks(view.state, states).setMeta(scientMarkdownTransactionOriginKey, "system"),
    );
  }

  /** Where an insertion that first waits on the server was asked for. */
  insertionPoint(): ResultInsertionPoint | null {
    const state = this.editorView?.state;
    return state ? { doc: state.doc, from: state.selection.from, to: state.selection.to } : null;
  }

  insertResult(
    input:
      | { readonly kind: "value"; readonly href: string; readonly text: string }
      | {
          readonly kind: "figure";
          readonly href: string;
          readonly src: string;
          readonly alt: string;
        }
      | {
          readonly kind: "table";
          readonly href: string;
          readonly caption: string;
          readonly rows: ReadonlyArray<ReadonlyArray<string>>;
        },
    at: ResultInsertionPoint | null = null,
  ): boolean {
    const view = this.editorView;
    if (!view || !this.active || !modeIsEditable(this.mode)) return false;
    if (input.kind === "table") {
      const slice = resultTableSlice(input);
      if (slice === null) return false;
      const transaction = view.state.tr;
      if (at !== null)
        transaction.setSelection(
          view.state.doc === at.doc
            ? TextSelection.create(transaction.doc, at.from, at.to)
            : TextSelection.create(transaction.doc, view.state.selection.to),
        );
      // Blocks go in place of an empty paragraph, otherwise after the block the caret is in, so
      // no empty paragraph is left that Markdown cannot keep.
      const $from = transaction.selection.$from;
      const replacesEmpty =
        $from.depth > 0 && $from.parent.isTextblock && $from.parent.content.size === 0;
      if ($from.depth === 0) transaction.insert($from.pos, slice.content);
      else if (replacesEmpty) transaction.replaceWith($from.before(), $from.after(), slice.content);
      else transaction.insert($from.after(), slice.content);
      view.dispatch(transaction.scrollIntoView());
      view.focus();
      return true;
    }
    const node =
      input.kind === "value" ? resultValueNode(input.href, input.text) : resultFigureNode(input);
    if (node === null) return false;
    const transaction = view.state.tr;
    // If the document changed while the server worked, insert at the caret and replace nothing.
    if (at !== null)
      transaction.setSelection(
        view.state.doc === at.doc
          ? TextSelection.create(transaction.doc, at.from, at.to)
          : TextSelection.create(transaction.doc, view.state.selection.to),
      );
    transaction.replaceSelectionWith(node, false);
    view.dispatch(transaction.scrollIntoView());
    view.focus();
    return true;
  }

  updateResults(updates: ReadonlyArray<ResultUpdate>): boolean {
    const view = this.editorView;
    if (!view || !this.active || !modeIsEditable(this.mode)) return false;
    const transaction = updateResults(view.state, updates);
    if (transaction === null) return false;
    view.dispatch(transaction);
    return true;
  }

  execute(command: ScientMarkdownCommand): boolean {
    const view = this.editorView;
    if (!view || !this.active || !modeIsEditable(this.mode)) return false;
    view.focus();
    if (command === "undo" || command === "redo") {
      const handled = runScientMarkdownHistory(command, view.state, view.dispatch);
      if (handled) view.focus();
      return handled;
    }
    if (command === "image" && this.options.selectImage) {
      this.options.selectImage();
      return true;
    }
    if (command === "result") {
      this.options.selectResult?.();
      return this.options.selectResult !== undefined;
    }
    return this.finishCommand(
      view,
      command,
      runScientMarkdownCommand(command, view.state, view.dispatch),
    );
  }

  /** Puts focus where writing goes on after a command. */
  private finishCommand(
    view: EditorView,
    command: ScientMarkdownCommand,
    handled: boolean,
  ): boolean {
    if (handled) {
      if (command === "footnote") this.focusSelectedFootnoteDefinition();
      else view.focus();
    }
    return handled;
  }

  /** A command chosen in a menu or panel that stays open (Formatting, Font / Size): focus stays there. */
  applyMenuCommand(command: ScientMarkdownCommand): boolean {
    const view = this.editorView;
    if (!view || !this.active || !modeIsEditable(this.mode)) return false;
    if (command === "undo" || command === "redo")
      return runScientMarkdownHistory(command, view.state, view.dispatch);
    return runScientMarkdownCommand(command, view.state, view.dispatch);
  }

  /**
   * Moves every run of the selection by `steps` size steps, each keeping its own size. Focus
   * stays where it is, so the size panel stays open for the next click.
   */
  stepFontSize(steps: number): boolean {
    const view = this.editorView;
    if (!view || !modeIsEditable(this.mode)) return false;
    return runScientMarkdownFontStep(
      steps,
      (position) => drawnPointsAt(view, position),
      view.state,
      view.dispatch,
    );
  }

  setDocumentFont(font: MarkdownDocumentFont): boolean {
    const view = this.editorView;
    if (!view || !modeIsEditable(this.mode)) return false;
    return runScientMarkdownDocumentFont(font, view.state, view.dispatch);
  }

  insertTable(dimensions: ScientMarkdownTableDimensions): boolean {
    const view = this.editorView;
    if (!view || !modeIsEditable(this.mode)) return false;
    view.focus();
    const handled = runScientMarkdownTableInsert(dimensions, view.state, view.dispatch);
    if (handled) view.focus();
    return handled;
  }

  setLink(href: string, title: string | null = null): boolean {
    const followed = this.followedPopupRange();
    if (followed === "lost") return false;
    const view = this.editorView;
    const link = scientMarkdownSchema.marks.link;
    if (!view || !link || !modeIsEditable(this.mode) || href.trim().length === 0) return false;
    const destination = scientMarkdownParser.tokenizer.normalizeLink(href.trim());
    if (!scientMarkdownParser.tokenizer.validateLink(destination)) return false;
    const mark = link.create({ href: destination, title });
    const range = this.linkActionRange(followed);
    view.dispatch(
      range.from === range.to
        ? view.state.tr.addStoredMark(mark)
        : view.state.tr.addMark(range.from, range.to, mark),
    );
    view.focus();
    return true;
  }

  /**
   * The range Apply and Remove act on: a followed target exactly as Cmd+K opened on it, never a
   * link that arrived since, leaving the selection alone unless the target is a caret.
   */
  private linkActionRange(followed: { readonly from: number; readonly to: number } | null) {
    const view = this.editorView!;
    if (followed && followed.from === followed.to) this.selectPopupTarget();
    if (followed) return followed;
    const current = selectedMarkdownLink(view.state);
    return view.state.selection.empty && current ? current : view.state.selection;
  }

  currentLink(): ReturnType<typeof selectedMarkdownLink> {
    return this.editorView ? selectedMarkdownLink(this.editorView.state) : null;
  }

  removeLink(): boolean {
    const followed = this.followedPopupRange();
    if (followed === "lost") return false;
    const view = this.editorView;
    const link = scientMarkdownSchema.marks.link;
    if (!view || !link || !modeIsEditable(this.mode)) return false;
    const range = this.linkActionRange(followed);
    const transaction = view.state.tr.removeMark(range.from, range.to, link).removeStoredMark(link);
    if (!transaction.docChanged && !transaction.storedMarksSet) return false;
    view.dispatch(transaction);
    view.focus();
    return true;
  }

  /** Replace one inline text selection with a source-faithful labeled wiki link. */
  setWikiLink(target: string): boolean {
    const view = this.editorView;
    const wikiLink = scientMarkdownSchema.nodes.wiki_link;
    const normalizedTarget = target.trim();
    const wikiLinkSelection = view ? resolveWikiLinkSelection(view.state) : null;
    if (
      !view ||
      !wikiLink ||
      !modeIsEditable(this.mode) ||
      !wikiLinkSelection ||
      normalizedTarget.length === 0 ||
      normalizedTarget.includes("|") ||
      normalizedTarget.includes("]]")
    ) {
      return false;
    }
    let transaction = view.state.tr;
    if (
      wikiLinkSelection.from !== view.state.selection.from ||
      wikiLinkSelection.to !== view.state.selection.to
    ) {
      transaction = transaction.setSelection(
        TextSelection.create(transaction.doc, wikiLinkSelection.from, wikiLinkSelection.to),
      );
    }
    view.dispatch(
      transaction
        .replaceSelectionWith(
          wikiLink.create({ target: normalizedTarget, label: wikiLinkSelection.label }),
          true,
        )
        .scrollIntoView(),
    );
    view.focus();
    return true;
  }

  /** Restore the visible label of one deliberately selected wiki link as ordinary text. */
  removeWikiLink(): boolean {
    const view = this.editorView;
    const selection = view ? resolveWikiLinkSelection(view.state) : null;
    if (!view || !selection?.target || !modeIsEditable(this.mode)) return false;
    const visibleText = selection.label ?? selection.target;
    if (visibleText.length === 0) return false;
    const text = scientMarkdownSchema.text(visibleText);
    const transaction = view.state.tr.replaceWith(selection.from, selection.to, text);
    view.dispatch(
      transaction
        .setSelection(
          TextSelection.create(transaction.doc, selection.from, selection.from + text.nodeSize),
        )
        .scrollIntoView(),
    );
    view.focus();
    return true;
  }

  acknowledgeWikiLinkEditRequest(request: number): void {
    if (request === 0 || request !== this.wikiLinkEditRequest) return;
    this.wikiLinkEditRequest = 0;
    this.publishSnapshot(false);
  }

  acknowledgeLinkEditRequest(request: number): void {
    if (request === 0 || request !== this.linkEditRequest) return;
    this.linkEditRequest = 0;
    this.publishSnapshot(false);
  }

  executeBlock(action: ScientMarkdownBlockAction): boolean {
    const view = this.editorView;
    if (!view || !modeIsEditable(this.mode)) return false;
    const handled = runScientMarkdownBlockAction(action, view.state, view.dispatch);
    if (handled) view.focus();
    return handled;
  }

  navigateToOutline(position: number): boolean {
    const view = this.editorView;
    const node = view?.state.doc.nodeAt(position);
    if (!view || node?.type.name !== "heading") return false;
    view.dispatch(
      view.state.tr
        .setSelection(
          TextSelection.create(
            view.state.doc,
            Math.min(position + 1, position + node.nodeSize - 1),
          ),
        )
        .setMeta(scientMarkdownTransactionOriginKey, "system")
        .setMeta("addToHistory", false),
    );
    const dom = view.nodeDOM(position);
    if (dom instanceof HTMLElement && typeof dom.scrollIntoView === "function") {
      dom.scrollIntoView({ block: "start" });
    }
    view.focus();
    return true;
  }

  navigateToSourceOffset(sourceOffset: number): boolean {
    const view = this.editorView;
    const nodePosition = this.session.documentPositionForSourceOffset(sourceOffset);
    if (!view || nodePosition === null) return false;
    const selectionPosition = Math.min(nodePosition + 1, view.state.doc.content.size);
    this.selectionSyncSuppressed = true;
    try {
      view.dispatch(
        view.state.tr
          .setSelection(Selection.near(view.state.doc.resolve(selectionPosition), 1))
          .setMeta(scientMarkdownTransactionOriginKey, "system")
          .setMeta("addToHistory", false),
      );
    } finally {
      this.selectionSyncSuppressed = false;
    }
    const dom = view.nodeDOM(nodePosition);
    if (dom instanceof HTMLElement && typeof dom.scrollIntoView === "function") {
      dom.scrollIntoView({ block: "center" });
    }
    return true;
  }

  editImageReference(label: string): boolean {
    const view = this.editorView;
    if (!view || !modeIsEditable(this.mode)) return false;
    const definition = this.session.referenceDefinitionForLabel(label);
    if (!definition) return false;
    const position = this.session.documentPositionForSourceOffset(definition.sourceOffset);
    const node = position === null ? null : view.state.doc.nodeAt(position);
    if (
      position !== null &&
      node?.type.name === "raw_block" &&
      node.attrs.sourceKind === "definition"
    ) {
      view.dispatch(
        view.state.tr
          .setSelection(NodeSelection.create(view.state.doc, position))
          .setMeta(scientMarkdownTransactionOriginKey, "system")
          .setMeta("addToHistory", false),
      );
      const dom = view.nodeDOM(position);
      const field =
        dom instanceof HTMLElement
          ? dom.querySelector<HTMLTextAreaElement>(".scient-markdown-source-island-editor")
          : null;
      if (field && dom instanceof HTMLElement) {
        const offset = Math.max(
          0,
          definition.sourceOffset -
            (this.session.sourceOffsetForDocumentPosition(position + 1) ?? definition.sourceOffset),
        );
        dom.scrollIntoView?.({ block: "center" });
        field.focus({ preventScroll: true });
        field.setSelectionRange(offset, offset);
        return true;
      }
    }
    if (!this.options.onOpenSourceLine) return false;
    this.options.onOpenSourceLine(definition.line);
    return true;
  }

  setFindOpen(open: boolean): void {
    if (this.findOpen === open) return;
    this.findOpen = open;
    if (!open && this.editorView) {
      this.clearFind();
      return;
    }
    this.publishSnapshot();
  }

  requestFind(returnFocus: HTMLElement | null = null): void {
    if (!this.findOpen) this.findReturnFocus = returnFocus?.isConnected ? returnFocus : null;
    this.findOpen = true;
    this.findFocusRequest += 1;
    this.publishSnapshot();
  }

  closeFind(): void {
    this.setFindOpen(false);
    const returnFocus = this.findReturnFocus;
    this.findReturnFocus = null;
    if (returnFocus?.isConnected) {
      returnFocus.focus();
    } else {
      this.editorView?.focus();
    }
  }

  configureFind(input: {
    readonly query: string;
    readonly caseSensitive: boolean;
    readonly wholeWord: boolean;
  }): void {
    const view = this.editorView;
    if (!view) return;
    view.dispatch(
      configureScientMarkdownSearch(view.state.tr, input)
        .setMeta(scientMarkdownTransactionOriginKey, "system")
        .setMeta("addToHistory", false),
    );
  }

  clearFind(): void {
    const view = this.editorView;
    if (!view) return;
    view.dispatch(
      clearScientMarkdownSearch(view.state.tr)
        .setMeta(scientMarkdownTransactionOriginKey, "system")
        .setMeta("addToHistory", false),
    );
  }

  navigateFind(direction: -1 | 1): void {
    const view = this.editorView;
    if (!view) return;
    view.dispatch(
      navigateScientMarkdownSearch(view.state.tr, direction)
        .setMeta(scientMarkdownTransactionOriginKey, "system")
        .setMeta("addToHistory", false),
    );
    this.selectActiveFindMatch(view);
  }

  private selectActiveFindMatch(view: EditorView): void {
    const search = scientMarkdownSearchState(view.state);
    const match = search.matches[search.activeIndex];
    if (!match) return;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, match.from, match.to))
        .setMeta(scientMarkdownTransactionOriginKey, "system")
        .setMeta("addToHistory", false)
        .scrollIntoView(),
    );
  }

  replaceFind(replacement: string, all: boolean): boolean {
    const view = this.editorView;
    if (!view || !modeIsEditable(this.mode)) return false;
    const search = scientMarkdownSearchState(view.state);
    const targets = all ? search.matches : search.matches.slice(search.activeIndex).slice(0, 1);
    if (targets.length === 0) return false;
    view.dispatch(
      replaceScientMarkdownSearchMatches(view.state.tr, targets, replacement).scrollIntoView(),
    );
    if (!all) this.selectActiveFindMatch(view);
    return true;
  }

  uploadImageFile(file: File, position?: number): boolean {
    const view = this.editorView;
    if (!view || !this.active || !modeIsEditable(this.mode) || !this.options.uploadImage)
      return false;
    this.imageUploadSequence += 1;
    const id = `image-${this.imageUploadSequence.toString(36)}`;
    const fileName = file.name || "image";
    const placeholderPosition = Math.max(
      0,
      Math.min(position ?? view.state.selection.from, view.state.doc.content.size),
    );
    view.dispatch(
      addImageUploadPlaceholder(view.state.tr, { id, position: placeholderPosition, fileName })
        .setMeta(scientMarkdownTransactionOriginKey, "system")
        .setMeta("addToHistory", false),
    );
    const entry: ImageUploadEntry = { id, fileName, view, uploaded: null };
    this.imageUploads.set(id, entry);
    this.publishImageUploads();

    void this.options.uploadImage(file).then(
      (uploaded) => {
        // Cancelled, or already reported when the editor closed.
        if (this.imageUploads.get(id) !== entry) return;
        entry.uploaded = uploaded;
        this.completeImageUpload(entry);
      },
      (error: unknown) => {
        if (this.imageUploads.get(id) !== entry) return;
        this.forgetImageUpload(entry);
        this.options.onImageUploadFailure?.(error);
      },
    );
    return true;
  }

  private pendingImageUploads(): ReadonlyArray<ScientMarkdownPendingImageUpload> {
    return [...this.imageUploads.values()].map(({ id, fileName, uploaded }) => ({
      id,
      fileName,
      ready: uploaded !== null,
    }));
  }

  /** Stops waiting for an upload and removes its placeholder; its result is then ignored. */
  cancelImageUpload(id: string): boolean {
    const entry = this.imageUploads.get(id);
    if (!entry) return false;
    this.forgetImageUpload(entry);
    return true;
  }

  /**
   * Inserts an uploaded image at the selection, as its own undo step: the action a host offers
   * for a `ScientMarkdownImageUploadLostError`.
   */
  insertUploadedImage(uploaded: ScientMarkdownUploadedImage): boolean {
    const view = this.editorView;
    if (!view || !this.active || !modeIsEditable(this.mode)) return false;
    const image = uploadedImageNode(uploaded);
    if (!image) return false;
    view.dispatch(separateUndoStep(view.state.tr.replaceSelectionWith(image).scrollIntoView()));
    return true;
  }

  /**
   * Puts a finished upload at its placeholder. A hidden view waits until it is shown, so its
   * document is caught up and the writer sees the insertion; the edit is its own undo step and
   * leaves a selection the writer moved elsewhere where it is.
   */
  private completeImageUpload(entry: ImageUploadEntry): void {
    const uploaded = entry.uploaded;
    if (!uploaded) return;
    const view = this.editorView;
    if (view === entry.view && view && !this.active) {
      this.publishImageUploads();
      return;
    }
    const position =
      view === entry.view && view && modeIsEditable(this.mode)
        ? imageUploadPlaceholderPosition(view.state, entry.id)
        : null;
    const image = uploadedImageNode(uploaded);
    if (!view || position === null || !image) {
      this.forgetImageUpload(entry);
      this.reportLostImageUpload(entry, uploaded);
      return;
    }
    this.imageUploads.delete(entry.id);
    const selection = view.state.selection;
    const atPlaceholder = selection.empty && selection.from === position;
    let transaction = removeImageUploadPlaceholder(view.state.tr, entry.id).replaceRangeWith(
      position,
      position,
      image,
    );
    if (atPlaceholder) transaction = transaction.scrollIntoView();
    view.dispatch(separateUndoStep(transaction));
    this.publishImageUploads();
  }

  private forgetImageUpload(entry: ImageUploadEntry): void {
    this.imageUploads.delete(entry.id);
    const view = this.editorView;
    if (
      view &&
      view === entry.view &&
      imageUploadPlaceholderPosition(view.state, entry.id) !== null
    )
      view.dispatch(
        removeImageUploadPlaceholder(view.state.tr, entry.id)
          .setMeta(scientMarkdownTransactionOriginKey, "system")
          .setMeta("addToHistory", false),
      );
    this.publishImageUploads();
  }

  private reportLostImageUpload(
    entry: ImageUploadEntry,
    uploaded: ScientMarkdownUploadedImage,
  ): void {
    const m = this.options.messages();
    this.options.onImageUploadFailure?.(
      new ScientMarkdownImageUploadLostError({
        message: m(msg("The image was uploaded, but its place in the document is gone.")),
        fileName: entry.fileName,
        uploaded,
      }),
    );
  }

  private publishImageUploads(): void {
    this.options.onImageUploadsChange?.(this.pendingImageUploads());
  }

  destroy(): void {
    this.releaseKeyboard?.();
    this.releaseKeyboard = null;
    this.keyboardSequence.cancel();
    this.keyboardStatus?.remove();
    this.keyboardStatus = null;
    this.releaseMathInput?.();
    this.releaseMathInput = null;
    this.cancelPendingLinkOpen();
    this.stopTrackingLinkPointer();
    if (this.compositionCheck !== null) cancelAnimationFrame(this.compositionCheck);
    this.compositionCheck = null;
    this.cancelInputClose();
    this.stopCaretFollow?.();
    this.anchorAlignment += 1;
    this.compositionListeners.clear();
    this.releaseHistory?.();
    this.releaseHistory = null;
    const view = this.editorView;
    // A finished upload waiting for this view has nowhere to go now; one still uploading is
    // reported when it finishes (its editor is gone by then).
    for (const entry of this.imageUploads.values()) {
      if (!entry.uploaded) continue;
      this.imageUploads.delete(entry.id);
      this.reportLostImageUpload(entry, entry.uploaded);
    }
    view?.destroy();
    if (view) destroyLazyViewport(view);
    this.editorView = null;
    this.externalPresentationRefreshers.clear();
    this.codeEditors.clear();
    this.footnoteNodeViews.clear();
    this.rawSourceEditors.clear();
    this.imageNodeViews.clear();
    this.listeners.clear();
  }

  private directProps(): DirectEditorProps {
    return {
      state: this.session.state,
      attributes: accessibilityAttributes(
        this.options.messages(),
        this.mode,
        this.ariaLabel ?? this.options.ariaLabel,
        documentIsEmpty(this.session.state.doc),
      ),
      editable: () => modeIsEditable(this.mode),
      dispatchTransaction: (transaction) => {
        const taggedOrigin: unknown = transaction.getMeta(scientMarkdownTransactionOriginKey);
        const origin =
          taggedOrigin === "external" || taggedOrigin === "system" || taggedOrigin === "user"
            ? taggedOrigin
            : "user";
        this.applyTransaction(transaction, origin);
      },
      nodeViews: buildScientMarkdownNodeViews({
        messages: this.options.messages,
        imageOptions: {
          ...this.options.imageOptions,
          ...(this.options.uploadImage ? { uploadImage: this.options.uploadImage } : {}),
          onOpenImageLink: (target, anchor) => {
            this.openLinkTarget(target, anchor);
          },
          editImageReference: (label) => {
            if (!this.editImageReference(label)) {
              this.options.imageOptions?.onImageError?.(
                new Error("The image reference is no longer available."),
              );
            }
          },
          registerImage: (registration) => {
            this.imageNodeViews.set(registration.element, registration);
            registration.setEditable(modeIsEditable(this.mode));
            return () => {
              this.imageNodeViews.delete(registration.element);
            };
          },
        },
        ...(this.options.onOpenWikiLink ? { onOpenWikiLink: this.options.onOpenWikiLink } : {}),
        ...(this.options.resolveImageSource
          ? { resolveImageSource: this.options.resolveImageSource }
          : {}),
        ...(this.options.resolveTheme ? { resolveTheme: this.options.resolveTheme } : {}),
        ...(this.options.showRichFenceContextMenu
          ? { showRichFenceContextMenu: this.options.showRichFenceContextMenu }
          : {}),
        registerExternalPresentation: (refresh) => {
          this.externalPresentationRefreshers.add(refresh);
          return () => {
            this.externalPresentationRefreshers.delete(refresh);
          };
        },
        registerCodeEditor: (editor) => {
          this.codeEditors.add(editor);
          editor.setEditable(modeIsEditable(this.mode));
          return () => {
            this.codeEditors.delete(editor);
          };
        },
        registerFootnote: (registration) => {
          this.footnoteNodeViews.set(registration.element, registration);
          registration.setEditable(modeIsEditable(this.mode));
          registration.refresh(this.footnotePresentation);
          return () => {
            this.footnoteNodeViews.delete(registration.element);
          };
        },
        registerRawSourceEditor: (editor) => {
          this.rawSourceEditors.add(editor);
          editor.readOnly = !modeIsEditable(this.mode);
          return () => {
            this.rawSourceEditors.delete(editor);
          };
        },
        registerTaskCheckbox: (checkbox) => {
          this.taskCheckboxes.add(checkbox);
          checkbox.disabled = !modeIsEditable(this.mode);
          return () => this.taskCheckboxes.delete(checkbox);
        },
        registerWikiLink: (link, getPos) => {
          this.wikiLinks.set(link, getPos);
          link.tabIndex = modeIsEditable(this.mode) ? -1 : 0;
          return () => this.wikiLinks.delete(link);
        },
        ...(this.options.wikiLinkTargetExists
          ? { wikiLinkTargetExists: this.options.wikiLinkTargetExists }
          : {}),
        openCitation: (position, at) => this.openCitation(position, at),
      }),
      handleKeyDown: (_view, event) => this.handleEditorKeyDown(event),
      handleClickOn: (_view, _position, node, nodePosition, event, direct) => {
        if (!direct || event.button !== 0) return false;
        if (node.type === scientMarkdownSchema.nodes.result_value && this.options.onOpenResult) {
          const element = this.editorView?.nodeDOM(nodePosition);
          if (!(element instanceof HTMLElement)) return false;
          this.options.onOpenResult(String(node.attrs.target), element, nodePosition);
          return true;
        }
        if (node.type === scientMarkdownSchema.nodes.citation) {
          if (modeIsEditable(this.mode) && !(event.metaKey || event.ctrlKey)) return false;
          return this.openCitation(nodePosition, { x: event.clientX, y: event.clientY });
        }
        return node.type === scientMarkdownSchema.nodes.wiki_link;
      },
      handleDoubleClickOn: (view, _position, node, nodePosition, event, direct) => {
        if (
          !direct ||
          !modeIsEditable(this.mode) ||
          node.type !== scientMarkdownSchema.nodes.wiki_link
        ) {
          return false;
        }
        event.preventDefault();
        this.wikiLinkEditRequest += 1;
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.create(view.state.doc, nodePosition, nodePosition + node.nodeSize),
          ),
        );
        return true;
      },
      handlePaste: (view, event) =>
        this.handleImageTransfer(event.clipboardData) || this.pasteMessageCopyAsText(view, event),
      handleDrop: (view, event) => {
        const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        return this.handleImageTransfer(event.dataTransfer, position);
      },
      handleDOMEvents: {
        click: (_view, event) => this.handleLinkClick(event),
        contextmenu: (_view, event) =>
          this.handleImageContextMenu(event) ||
          this.handleFootnoteContextMenu(event) ||
          this.handleLinkContextMenu(event) ||
          this.handleTableContextMenu(event),
        mousedown: (_view, event) => this.handleLinkMouseDown(event),
      },
    };
  }

  private handleImageTransfer(data: DataTransfer | null, position?: number): boolean {
    if (!data || !this.options.uploadImage || !modeIsEditable(this.mode)) return false;
    const files = [...data.files].filter(
      (file) =>
        file.type.startsWith("image/") || /\.(?:avif|gif|jpe?g|png|webp)$/iu.test(file.name),
    );
    if (files.length === 0) return false;
    files.forEach((file) => this.uploadImageFile(file, position));
    return true;
  }

  /**
   * The chat's Copy message button adds rendered HTML beside the Markdown for
   * right-to-left messages. This editor keeps pasting that copy's Markdown text,
   * as it does for every other copied message.
   */
  private pasteMessageCopyAsText(view: EditorView, event: ClipboardEvent): boolean {
    const data = event.clipboardData;
    if (this.pastingMessageCopyText || !data) return false;
    const text = data.getData("text/plain");
    if (!text || !isScientMessageCopyHtml(data.getData("text/html"))) return false;
    // `pasteText` runs the paste props again with this event; the flag lets it through.
    this.pastingMessageCopyText = true;
    try {
      view.pasteText(text, event);
    } finally {
      this.pastingMessageCopyText = false;
    }
    return true;
  }

  private selectedImageView(): ScientMarkdownImageNodeViewRegistration | undefined {
    const selection = this.editorView?.state.selection;
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== "image") return;
    return [...this.imageNodeViews.values()].find((image) => image.getPos() === selection.from);
  }

  private handleImageContextMenu(event: MouseEvent): boolean {
    const target = event.target;
    if (target instanceof Element) {
      if (target.closest("input, textarea")) return false;
      const element = target.closest<HTMLElement>("[data-scient-markdown-image]");
      if (element) return this.imageNodeViews.get(element)?.showContextMenu(event) ?? false;
    }
    return false;
  }

  private refreshImageContexts(): void {
    this.imageNodeViews.forEach((image) => image.refreshContext());
  }

  private invalidateImageEditing(): void {
    this.imageNodeViews.forEach((image) => image.invalidateEditing());
  }

  private handleLinkClick(event: MouseEvent): boolean {
    if (event.button !== 0 || !(event.target instanceof Element)) {
      this.cancelPendingLinkOpen();
      return false;
    }
    const anchor = event.target.closest<HTMLAnchorElement>("a[href]");
    if (!anchor || !this.editorView?.dom.contains(anchor)) {
      this.cancelPendingLinkOpen();
      return false;
    }
    if (this.linkPointerDragged) {
      this.linkPointerDragged = false;
      this.cancelPendingLinkOpen();
      return false;
    }
    const target = anchor.getAttribute("href")?.trim() ?? "";
    if (target.length === 0) return false;
    if (!target.startsWith("#") && !this.options.onOpenLink) return false;
    if (modeIsEditable(this.mode) && !(event.metaKey || event.ctrlKey)) {
      if (event.detail > 1) {
        this.cancelPendingLinkOpen();
        return false;
      }
      event.preventDefault();
      this.cancelPendingLinkOpen();
      this.pendingLinkOpen = globalThis.setTimeout(() => {
        this.pendingLinkOpen = null;
        this.openLinkTarget(target, anchor);
      }, ordinaryLinkDoubleClickDelayMs);
      return true;
    }
    event.preventDefault();
    this.cancelPendingLinkOpen();
    return this.openLinkTarget(target, anchor);
  }

  private handleLinkMouseDown(event: MouseEvent): boolean {
    this.cancelPendingLinkOpen();
    if (event.button !== 0 || !(event.target instanceof Element)) return false;
    const anchor = event.target.closest<HTMLAnchorElement>("a[href]");
    if (!anchor || !this.editorView?.dom.contains(anchor)) return false;
    this.linkPointerOrigin = { x: event.clientX, y: event.clientY };
    this.linkPointerDragged = false;
    anchor.ownerDocument.addEventListener("mousemove", this.handleLinkPointerMove);
    anchor.ownerDocument.addEventListener("mouseup", this.handleLinkPointerUp, { once: true });
    return false;
  }

  private handleFootnoteContextMenu(event: MouseEvent): boolean {
    const view = this.editorView;
    const show = this.options.showFootnoteContextMenu;
    if (!view || !show || !(event.target instanceof Element)) return false;
    const footnote = event.target.closest<HTMLElement>(
      '[data-scient-markdown-reference="footnote_reference"]',
    );
    if (!footnote || !view.dom.contains(footnote)) return false;
    const referencePosition = this.footnoteNodeViews.get(footnote)?.getPos();
    const node = referencePosition === undefined ? null : view.state.doc.nodeAt(referencePosition);
    if (
      referencePosition === undefined ||
      !node ||
      node.type !== scientMarkdownSchema.nodes.footnote_reference
    ) {
      return false;
    }

    const label = String(node.attrs.label);
    const entry = scientMarkdownFootnotePresentation(view.state.doc).get(label);
    if (!entry) return false;
    const request: ScientMarkdownFootnoteContextMenuRequest = {
      canCopy: this.options.onCopyLink !== undefined,
      editable: modeIsEditable(this.mode),
      hasDefinition: entry.definitionPosition !== null,
      isFinalReference: entry.referencePositions.length === 1,
      position: contextMenuPosition(event, footnote),
    };
    event.preventDefault();
    event.stopPropagation();
    this.cancelPendingLinkOpen();
    this.stopTrackingLinkPointer();
    void this.applyFootnoteContextMenuAction({ label, referencePosition, request }, show, footnote);
    return true;
  }

  private async applyFootnoteContextMenuAction(
    context: FootnoteContextSelection,
    show: ScientMarkdownFootnoteContextMenuHandler,
    anchor: HTMLElement,
  ): Promise<void> {
    let action: ScientMarkdownFootnoteContextMenuAction | null;
    try {
      action = await show(context.request);
    } catch {
      return;
    }
    const view = this.editorView;
    if (!view || action === null) return;
    const reference = view.state.doc.nodeAt(context.referencePosition);
    if (
      !reference ||
      reference.type !== scientMarkdownSchema.nodes.footnote_reference ||
      String(reference.attrs.label) !== context.label
    ) {
      return;
    }
    const entry = scientMarkdownFootnotePresentation(view.state.doc).get(context.label);
    if (!entry) return;

    if (action === "go-to-footnote") {
      if (entry.definitionPosition !== null) {
        this.focusFootnoteDom(entry.definitionPosition, false);
      }
      return;
    }
    if (action === "copy-link") {
      if (!context.request.canCopy || entry.definitionPosition === null) return;
      this.options.onCopyLink?.(
        {
          format: "link",
          value: `#${scientMarkdownFootnoteDefinitionId(context.label)}`,
        },
        anchor,
      );
      return;
    }
    if (!modeIsEditable(this.mode)) return;
    if (action === "remove-reference") {
      view.dispatch(
        closeHistory(
          view.state.tr.delete(
            context.referencePosition,
            context.referencePosition + reference.nodeSize,
          ),
        ),
      );
      view.focus();
      return;
    }
    if (
      action === "delete-footnote" &&
      entry.definitionPosition !== null &&
      entry.referencePositions.length === 1
    ) {
      const definition = view.state.doc.nodeAt(entry.definitionPosition);
      if (!definition || definition.type !== scientMarkdownSchema.nodes.footnote_definition) return;
      const ranges = [
        { from: context.referencePosition, to: context.referencePosition + reference.nodeSize },
        { from: entry.definitionPosition, to: entry.definitionPosition + definition.nodeSize },
      ].sort((left, right) => right.from - left.from);
      let transaction = view.state.tr;
      ranges.forEach((range) => {
        transaction = transaction.delete(range.from, range.to);
      });
      view.dispatch(closeHistory(transaction));
      view.focus();
    }
  }

  private handleLinkContextMenu(event: MouseEvent): boolean {
    const view = this.editorView;
    const show = this.options.showLinkContextMenu;
    if (!view || !show || !(event.target instanceof Element)) return false;

    const wikiElement = event.target.closest<HTMLElement>("[data-scient-markdown-wiki-link]");
    const ordinaryElement = event.target.closest<HTMLAnchorElement>("a[href]");
    let request: ScientMarkdownLinkContextMenuRequest | null = null;
    let requestAnchor: HTMLElement | null = null;

    if (wikiElement && view.dom.contains(wikiElement)) {
      const nodePosition = this.wikiLinks.get(wikiElement)?.();
      const node = nodePosition === undefined ? null : view.state.doc.nodeAt(nodePosition);
      if (
        nodePosition === undefined ||
        node === null ||
        node.type !== scientMarkdownSchema.nodes.wiki_link
      ) {
        return false;
      }
      view.dispatch(
        view.state.tr
          .setSelection(
            TextSelection.create(view.state.doc, nodePosition, nodePosition + node.nodeSize),
          )
          .setMeta(scientMarkdownTransactionOriginKey, "system")
          .setMeta("addToHistory", false),
      );
      request = {
        canCopy: this.options.onCopyLink !== undefined,
        canOpen: this.options.onOpenWikiLink !== undefined,
        editable: modeIsEditable(this.mode),
        fullPath:
          this.options.resolveLinkFullPath?.("wiki-link", String(node.attrs.target)) ?? null,
        kind: "wiki-link",
        position: { x: event.clientX, y: event.clientY },
        target: String(node.attrs.target),
      };
      requestAnchor = wikiElement;
    } else if (ordinaryElement && view.dom.contains(ordinaryElement)) {
      let documentPosition: number;
      try {
        documentPosition = view.posAtDOM(ordinaryElement, 0);
      } catch {
        return false;
      }
      const link = markdownLinkAtPosition(view.state, documentPosition);
      if (!link) return false;
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, link.from, link.to))
          .setMeta(scientMarkdownTransactionOriginKey, "system")
          .setMeta("addToHistory", false),
      );
      request = {
        canCopy: this.options.onCopyLink !== undefined,
        canOpen: link.href.startsWith("#") || this.options.onOpenLink !== undefined,
        editable: modeIsEditable(this.mode),
        fullPath: this.options.resolveLinkFullPath?.("link", link.href) ?? null,
        kind: "link",
        position: { x: event.clientX, y: event.clientY },
        target: link.href,
      };
      requestAnchor = ordinaryElement;
    }

    if (!request || !requestAnchor) return false;
    event.preventDefault();
    event.stopPropagation();
    this.cancelPendingLinkOpen();
    this.stopTrackingLinkPointer();
    void this.applyLinkContextMenuAction(request, show, requestAnchor);
    return true;
  }

  private async applyLinkContextMenuAction(
    request: ScientMarkdownLinkContextMenuRequest,
    show: NonNullable<ScientMarkdownEditorViewOptions["showLinkContextMenu"]>,
    anchor: HTMLElement,
  ): Promise<void> {
    let action: ScientMarkdownLinkContextMenuAction | null;
    try {
      action = await show(request);
    } catch {
      return;
    }
    if (action === null || !this.editorView) return;

    if (action === "open") {
      if (!request.canOpen) return;
      if (request.kind === "wiki-link") this.options.onOpenWikiLink?.(request.target, anchor);
      else this.openLinkTarget(request.target, anchor);
      return;
    }
    if (action === "copy-link" || action === "copy-full-path") {
      if (!request.canCopy) return;
      const value = action === "copy-link" ? request.target : request.fullPath;
      if (value === null) return;
      this.options.onCopyLink?.(
        {
          format: action === "copy-link" ? "link" : "full-path",
          value,
        },
        anchor,
      );
      return;
    }
    if (!modeIsEditable(this.mode) || !this.contextLinkSelectionMatches(request)) return;
    if (action === "remove") {
      if (request.kind === "wiki-link") this.removeWikiLink();
      else this.removeLink();
      return;
    }
    if (action === "edit") {
      if (request.kind === "wiki-link") this.wikiLinkEditRequest += 1;
      else this.linkEditRequest += 1;
      this.publishSnapshot(false);
    }
  }

  private contextLinkSelectionMatches(request: ScientMarkdownLinkContextMenuRequest): boolean {
    const view = this.editorView;
    if (!view) return false;
    if (request.kind === "wiki-link") {
      return resolveWikiLinkSelection(view.state)?.target === request.target;
    }
    return selectedMarkdownLink(view.state)?.href === request.target;
  }

  private handleTableContextMenu(event: MouseEvent): boolean {
    const view = this.editorView;
    const show = this.options.showTableContextMenu;
    if (!view || !show || !modeIsEditable(this.mode) || !(event.target instanceof Element)) {
      return false;
    }
    if (event.target.closest("a[href], [data-scient-markdown-wiki-link]")) return false;

    const handle = event.target.closest<HTMLElement>(".scient-markdown-table-select");
    const cell = event.target.closest<HTMLTableCellElement>("td, th");
    const anchor = handle ?? cell;
    const wrapper = anchor?.closest<HTMLElement>(".scient-markdown-table");
    if (!anchor || !wrapper || !view.dom.contains(wrapper)) return false;

    // Selected prose keeps the platform text menu. The explicit table handle
    // remains available when the author wants structural actions instead.
    if (!handle && view.state.selection instanceof TextSelection && !view.state.selection.empty) {
      return false;
    }

    if (cell) {
      let documentPosition: number;
      try {
        documentPosition = view.posAtDOM(cell, 0);
      } catch {
        return false;
      }
      const $cell = cellAround(view.state.doc.resolve(documentPosition));
      if (!$cell) return false;
      if (!selectionIncludesTableCell(view.state.selection, $cell.pos)) {
        view.dispatch(
          view.state.tr
            .setSelection(TextSelection.create(view.state.doc, $cell.pos + 1))
            .setMeta(scientMarkdownTransactionOriginKey, "system")
            .setMeta("addToHistory", false),
        );
      }
    }

    const table = findTable(view.state.selection.$from);
    if (!table) return false;
    const context: TableContextSelection = {
      from: view.state.selection.from,
      tablePosition: table.pos,
      to: view.state.selection.to,
    };
    event.preventDefault();
    event.stopPropagation();
    this.cancelPendingLinkOpen();
    this.stopTrackingLinkPointer();
    void this.applyTableContextMenuAction(context, show, contextMenuPosition(event, anchor));
    return true;
  }

  private async applyTableContextMenuAction(
    context: TableContextSelection,
    show: NonNullable<ScientMarkdownEditorViewOptions["showTableContextMenu"]>,
    position: { readonly x: number; readonly y: number },
  ): Promise<void> {
    let action: ScientMarkdownTableContextMenuAction | null;
    try {
      action = await show(position);
    } catch {
      return;
    }
    if (
      action === null ||
      !modeIsEditable(this.mode) ||
      !this.tableContextSelectionMatches(context)
    ) {
      return;
    }
    this.execute(action);
  }

  private tableContextSelectionMatches(context: TableContextSelection): boolean {
    const view = this.editorView;
    if (
      !view ||
      view.state.selection.from !== context.from ||
      view.state.selection.to !== context.to
    ) {
      return false;
    }
    return findTable(view.state.selection.$from)?.pos === context.tablePosition;
  }

  private readonly handleLinkPointerMove = (event: MouseEvent) => {
    if (
      this.linkPointerOrigin &&
      (Math.abs(event.clientX - this.linkPointerOrigin.x) > 4 ||
        Math.abs(event.clientY - this.linkPointerOrigin.y) > 4)
    ) {
      this.linkPointerDragged = true;
    }
  };

  private readonly handleLinkPointerUp = () => {
    this.stopTrackingLinkPointer();
  };

  private stopTrackingLinkPointer(): void {
    this.linkPointerOrigin = null;
    const ownerDocument = this.editorView?.dom.ownerDocument;
    ownerDocument?.removeEventListener("mousemove", this.handleLinkPointerMove);
    ownerDocument?.removeEventListener("mouseup", this.handleLinkPointerUp);
  }

  private cancelPendingLinkOpen(): void {
    if (this.pendingLinkOpen === null) return;
    globalThis.clearTimeout(this.pendingLinkOpen);
    this.pendingLinkOpen = null;
  }

  private openLinkTarget(target: string, anchor: HTMLElement): boolean {
    if (target.startsWith(RESULT_PROTOCOL)) {
      if (!this.options.onOpenResult) return false;
      this.options.onOpenResult(target, anchor);
      return true;
    }
    if (target.startsWith("#") && this.navigateToHeadingFragment(target.slice(1))) {
      this.options.onLocalHeadingOpened?.();
      return true;
    }
    if (!this.options.onOpenLink) return false;
    this.options.onOpenLink(target, anchor);
    return true;
  }

  private navigateToHeadingFragment(fragment: string): boolean {
    let decoded = fragment;
    try {
      decoded = decodeURIComponent(fragment);
    } catch {
      return false;
    }
    const requested = decoded.trim().toLocaleLowerCase();
    if (requested.length === 0) return false;
    const occurrences = new Map<string, number>();
    for (const item of scientMarkdownOutlineState(this.editorView?.state ?? this.session.state)
      .items) {
      const base = item.text
        .trim()
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .replace(/\s+/gu, "-");
      const occurrence = occurrences.get(base) ?? 0;
      occurrences.set(base, occurrence + 1);
      const slug = occurrence === 0 ? base : `${base}-${occurrence}`;
      if (slug === requested) return this.navigateToOutline(item.position);
    }
    return false;
  }

  /** The footnote numbering of the current document, computed once per document on demand. */
  private readonly footnotePresentation = (): ScientMarkdownFootnotePresentation => {
    const doc = this.editorView?.state.doc ?? this.session.state.doc;
    if (this.footnotePresentationCache?.doc !== doc)
      this.footnotePresentationCache = {
        doc,
        presentation: scientMarkdownFootnotePresentation(doc),
      };
    return this.footnotePresentationCache.presentation;
  };

  private refreshFootnoteNodeViews(): void {
    if (this.footnoteNodeViews.size === 0) return;
    this.footnoteNodeViews.forEach((registration) =>
      registration.refresh(this.footnotePresentation),
    );
  }

  private focusSelectedFootnoteDefinition(): void {
    const view = this.editorView;
    const selection = view?.state.selection;
    if (
      !view ||
      !(selection instanceof NodeSelection) ||
      selection.node.type !== scientMarkdownSchema.nodes.footnote_definition
    ) {
      return;
    }
    this.focusFootnoteDom(selection.from, true);
  }

  private focusFootnoteDom(position: number, focusDefinitionEditor: boolean): void {
    queueMicrotask(() => {
      const view = this.editorView;
      const dom = view?.nodeDOM(position);
      if (!view || !(dom instanceof HTMLElement)) return;
      dom.scrollIntoView?.({ block: "center" });
      const editor = dom.querySelector<HTMLTextAreaElement>(".scient-markdown-reference-source");
      if (focusDefinitionEditor && modeIsEditable(this.mode) && editor) {
        editor.focus({ preventScroll: true });
        editor.setSelectionRange(editor.value.length, editor.value.length);
        return;
      }
      const marker = dom.querySelector<HTMLButtonElement>(".scient-markdown-footnote-marker");
      (marker ?? dom).focus({ preventScroll: true });
    });
  }

  private syncNodeViewEditability(): void {
    const editable = modeIsEditable(this.mode);
    this.codeEditors.forEach((editor) => {
      editor.setEditable(editable);
    });
    this.rawSourceEditors.forEach((editor) => {
      editor.readOnly = !editable;
    });
    this.taskCheckboxes.forEach((checkbox) => {
      checkbox.disabled = !editable;
    });
    this.wikiLinks.forEach((_getPos, link) => {
      // In an editable document, Tab belongs to text/list/table navigation;
      // readers can still keyboard-activate links in read mode.
      link.tabIndex = editable ? -1 : 0;
    });
    this.footnoteNodeViews.forEach((registration) => registration.setEditable(editable));
    this.imageNodeViews.forEach((registration) => registration.setEditable(editable));
  }

  private syncViewProps(): void {
    const view = this.editorView;
    if (!view) return;
    view.setProps({
      attributes: accessibilityAttributes(
        this.options.messages(),
        this.mode,
        this.ariaLabel ?? this.options.ariaLabel,
        documentIsEmpty(view.state.doc),
      ),
      editable: () => modeIsEditable(this.mode),
    });
  }

  private createSnapshot(): ScientMarkdownEditorSnapshot {
    const state = this.editorView?.state ?? this.session.state;
    const { selection } = state;
    const activeMarks = Object.values(scientMarkdownSchema.marks)
      .filter((mark) =>
        selection.empty
          ? (state.storedMarks ?? selection.$from.marks()).some((active) => active.type === mark)
          : state.doc.rangeHasMark(selection.from, selection.to, mark),
      )
      .map((mark) => mark.name);
    const fontFamily = selectionMarkValue<string>(state, "font_family", "family", "string");
    const fontSize = selectionMarkValue<number>(state, "font_size", "size", "number");
    let blockType = selection.$from.parent.type.name;
    let headingLevel: number | null =
      blockType === "heading" ? Number(selection.$from.parent.attrs.level) : null;
    let listKind: "bullet" | "ordered" | "task" | null = null;
    let textDirection: "ltr" | "rtl" | null = null;
    let inTable = false;
    let tableAlignment: string | null = null;
    for (let depth = selection.$from.depth; depth >= 0; depth -= 1) {
      const node = selection.$from.node(depth);
      if (node.type.name === "table") inTable = true;
      if (node.type.spec.tableRole === "cell" || node.type.spec.tableRole === "header_cell") {
        tableAlignment =
          typeof node.attrs.alignment === "string" ? node.attrs.alignment : tableAlignment;
      }
      if (
        textDirection === null &&
        (node.type.name === "paragraph" ||
          node.type.name === "heading" ||
          node.type.name === "table")
      ) {
        textDirection = node.attrs.dir === "rtl" ? "rtl" : node.attrs.dir === "ltr" ? "ltr" : null;
      }
      if (listKind === null) {
        if (node.type.name === "bullet_list") {
          const firstItem = node.firstChild;
          listKind =
            firstItem?.type.name === "list_item" && firstItem.attrs.taskChecked !== null
              ? "task"
              : "bullet";
        } else if (node.type.name === "ordered_list") {
          listKind = "ordered";
        }
      }
      if (blockType === "paragraph" && node.isBlock && node.type.name !== "doc") {
        blockType = node.type.name;
        headingLevel = node.type.name === "heading" ? Number(node.attrs.level) : headingLevel;
      }
    }
    const slashQuery = this.slashQuery();
    const wikiLinkSelection = resolveWikiLinkSelection(state);
    const find = scientMarkdownSearchState(state);
    const block = selectedTopLevelBlock(state);
    const outlineItems = scientMarkdownOutlineState(state).items;
    const outlineActiveIndex = scientMarkdownOutlineIndexAt(outlineItems, selection.from);
    const externalHistory = scientMarkdownExternalHistory(state);
    const slashItems =
      slashQuery === null
        ? []
        : filterScientMarkdownSlashCommands(
            slashQuery,
            this.canInsertResults,
            this.options.messages(),
          );
    const citationItems = this.citationMenu()?.items ?? [];
    return {
      activeMarks,
      blockType,
      canDeleteBlock: block?.canDelete ?? false,
      canDuplicateBlock: block?.canDuplicate ?? false,
      canMoveBlockDown: block?.canMoveDown ?? false,
      canMoveBlockUp: block?.canMoveUp ?? false,
      canRedo: externalHistory ? externalHistory.canRedo() : redoDepth(state) > 0,
      canSetWikiLink: modeIsEditable(this.mode) && wikiLinkSelection !== null,
      canUndo: externalHistory ? externalHistory.canUndo() : undoDepth(state) > 0,
      citationActiveIndex: Math.min(
        this.citationActiveIndex,
        Math.max(0, citationItems.length - 1),
      ),
      citationItems,
      documentFont: documentFontOf(state.doc),
      documentFontEditable: documentFontEditable(state.doc),
      editable: modeIsEditable(this.mode),
      findActiveIndex: find.activeIndex,
      findCaseSensitive: find.caseSensitive,
      findFocusRequest: this.findFocusRequest,
      findMatchCount: find.matches.length,
      findOpen: this.findOpen,
      findQuery: find.query,
      fontFamily: fontFamily.value,
      fontFamilyMixed: fontFamily.mixed,
      fontSize: fontSize.value,
      fontSizeMixed: fontSize.mixed,
      findWholeWord: find.wholeWord,
      headingLevel,
      inTable,
      listKind,
      linkEditRequest: this.linkEditRequest,
      outlineActiveIndex,
      textDirection,
      outlineItems,
      resultReferences: this.resultReferencesOf(state),
      selectionEmpty: selection.empty,
      selectedWikiLinkTarget: wikiLinkSelection?.target ?? null,
      slashActiveIndex: Math.min(this.slashActiveIndex, Math.max(0, slashItems.length - 1)),
      slashQuery,
      tableAlignment,
      version: this.snapshotVersion,
      wikiLinkEditRequest: this.wikiLinkEditRequest,
    };
  }

  private publishSnapshot(syncSelection = true): void {
    // A document change can remove the field being composed in; its `compositionend` never comes.
    if (this.dropEndedFieldComposition()) this.scheduleCompositionSettled();
    // A hidden view publishes once when shown, not on every catch-up step.
    if (!this.active) {
      this.snapshotStale = true;
      return;
    }
    this.snapshotStale = false;
    this.forgetDismissedMenu();
    this.snapshotVersion += 1;
    this.snapshot = this.createSnapshot();
    this.listeners.forEach((listener) => listener());
    if (!syncSelection || this.selectionSyncSuppressed) return;
    const state = this.editorView?.state ?? this.session.state;
    const sourceOffset = this.session.sourceOffsetForDocumentPosition(state.selection.head);
    if (sourceOffset === null || sourceOffset === this.lastPublishedSelectionSourceOffset) return;
    this.lastPublishedSelectionSourceOffset = sourceOffset;
    this.options.onSelectionSourceOffsetChange?.(sourceOffset);
  }

  /** What the writer typed after `/`, while its menu is open. */
  private slashQuery(): string | null {
    const query = this.slashQueryAtCaret();
    if (query === null || this.slashStart(query) === this.menuDismissedFrom) return null;
    return query;
  }

  /** Where the `/` of the query before the caret is. */
  private slashStart(query: string, state = this.editorView?.state ?? this.session.state): number {
    return state.selection.from - query.length - 1;
  }

  private slashQueryAtCaret(state = this.editorView?.state ?? this.session.state): string | null {
    const { selection } = state;
    if (!selection.empty || selection.$from.parent.type.name !== "paragraph") return null;
    const before = selection.$from.parent.textBetween(0, selection.$from.parentOffset, "\0", "\0");
    const match = /^\/([^\s/]*)$/u.exec(before);
    if (match !== null) return match[1] ?? null;

    // Keep block commands at the start of the paragraph. Result is also an inline command.
    if (!this.canInsertResults || !/\s\/result$/iu.test(before)) return null;
    if (selection.$from.marks().some(({ type }) => type.name === "code" || type.name === "link"))
      return null;
    const after = selection.$from.parent.textBetween(
      selection.$from.parentOffset,
      selection.$from.parent.content.size,
      "\0",
      "\0",
    );
    return /^(?:$|\s|[.,;:!?)\]](?=\s|$))/u.test(after) ? "result" : null;
  }

  /** The Library sources a writer can pick after typing `[@`. */
  setLibraryCitations(candidates: ReadonlyArray<LibraryCitationCandidate>): void {
    if (candidates === this.citationCandidates) return;
    this.citationCandidates = candidates;
    this.publishSnapshot(false);
  }

  private openCitation(position: number, at: ScientMarkdownCitationOpenRequest["at"]): boolean {
    const open = this.options.onOpenCitation;
    if (!open) return false;
    const state = this.editorView?.state ?? this.session.state;
    const request = citationOpenRequest(state.doc, position, at);
    return request !== null && open(request);
  }

  /** The caret left the dismissed text: one typed there later, or a return to it, asks again. */
  private forgetDismissedMenu(): void {
    if (this.menuDismissedFrom === null) return;
    const from = this.menuStartAtCaret(this.editorView?.state ?? this.session.state);
    if (from !== this.menuDismissedFrom) this.menuDismissedFrom = null;
  }

  /** Applies an outside change; a dismissed menu stays closed where its `/` or `[` is still there. */
  private applyOutside(apply: () => boolean, patches?: MarkdownExternalUpdate["patches"]): boolean {
    const dismissed = this.menuDismissedFrom;
    if (dismissed === null) return apply();
    const inSource = (from: number) =>
      this.session.sourceSelectionForDocumentSelection(from, from + 1);
    const text = this.session.session.draftSource;
    const before = inSource(dismissed);
    if (!apply()) return false;
    this.menuDismissedFrom = null;
    const from = this.menuStartAtCaret(this.session.state);
    const after = from === null ? null : inSource(from);
    if (!before || !after) return true;
    const source = this.session.session.draftSource;
    const moved = mapSourceSelection(text, before, patches ?? diffSourceLines(text, source));
    if (
      moved.anchor === after.anchor &&
      moved.head === after.head &&
      text.slice(before.anchor, before.head) === source.slice(after.anchor, after.head)
    )
      this.menuDismissedFrom = from;
    return true;
  }

  /** Where the `/` or `[@` of the menu text before the caret starts. */
  private menuStartAtCaret(state: EditorState): number | null {
    const slash = this.slashQueryAtCaret(state);
    if (slash !== null) return this.slashStart(slash, state);
    return libraryCitationQuery(state)?.from ?? null;
  }

  private citationMenu(): {
    readonly query: LibraryCitationQuery;
    readonly items: ReadonlyArray<LibraryCitationCandidate>;
  } | null {
    if (!modeIsEditable(this.mode) || this.citationCandidates.length === 0) return null;
    const query = libraryCitationQuery(this.editorView?.state ?? this.session.state);
    if (!query || query.from === this.menuDismissedFrom) return null;
    const items = filterLibraryCitations(this.citationCandidates, query.query);
    return items.length > 0 ? { query, items } : null;
  }

  /** Adds a quoted passage after the block holding the cursor, ending in its citation. */
  insertQuotation(quote: {
    readonly text: string;
    /** A citation node's source such as `@key, p. 4`, or null to write `reference` as text. */
    readonly citation: string | null;
    readonly reference: string;
  }): boolean {
    const view = this.editorView;
    const { blockquote, paragraph, citation } = scientMarkdownSchema.nodes;
    if (!view || !this.active || !modeIsEditable(this.mode) || !blockquote || !paragraph)
      return false;
    const inline =
      quote.citation && citation
        ? [scientMarkdownSchema.text(`${quote.text} `), citation.create({ source: quote.citation })]
        : [scientMarkdownSchema.text(`${quote.text} ${quote.reference}`)];
    const { $to } = view.state.selection;
    const at = $to.depth > 0 ? $to.after(1) : $to.pos;
    view.dispatch(
      view.state.tr
        .insert(at, blockquote.create(null, paragraph.create(null, inline)))
        .scrollIntoView(),
    );
    view.focus();
    return true;
  }

  /** Replaces the `[@…` being typed with a citation of one Library source. */
  insertLibraryCitation(citationKey: string): boolean {
    const view = this.editorView;
    const menu = this.citationMenu();
    if (!view || !menu) return false;
    const transaction = insertLibraryCitation(view.state, menu.query, citationKey);
    if (!transaction) return false;
    view.dispatch(transaction.scrollIntoView());
    view.focus();
    return true;
  }

  private handleCitationKeyDown(event: KeyboardEvent): boolean {
    const menu = this.citationMenu();
    if (!menu) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      this.citationActiveIndex =
        (this.citationActiveIndex + direction + menu.items.length) % menu.items.length;
      this.publishSnapshot(false);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      this.menuDismissedFrom = menu.query.from;
      this.publishSnapshot(false);
      return true;
    }
    if (event.key !== "Enter" && event.key !== "Tab") return false;
    const item = menu.items[Math.min(this.citationActiveIndex, menu.items.length - 1)];
    if (!item) return false;
    event.preventDefault();
    return this.insertLibraryCitation(item.citationKey);
  }

  private handleSlashKeyDown(event: KeyboardEvent): boolean {
    const query = this.slashQuery();
    if (query === null) return false;
    const items = filterScientMarkdownSlashCommands(
      query,
      this.canInsertResults,
      this.options.messages(),
    );
    if (items.length === 0) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      this.slashActiveIndex = (this.slashActiveIndex + direction + items.length) % items.length;
      this.publishSnapshot();
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      this.menuDismissedFrom = this.slashStart(query);
      this.publishSnapshot(false);
      return true;
    }
    if (event.key !== "Enter") return false;
    event.preventDefault();
    const item = items[Math.min(this.slashActiveIndex, items.length - 1)];
    if (!item) return false;
    return this.executeSlashCommand(item.command);
  }

  private handleEditorKeyDown(event: KeyboardEvent): boolean {
    if (event.isComposing) return false;
    if (this.keyboardSequence.handle(event, (command) => this.executeKeyboardCommand(command)))
      return true;
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      const image = this.selectedImageView();
      if (image?.showContextMenu(new MouseEvent("contextmenu"))) {
        event.preventDefault();
        return true;
      }
    }
    if (this.moveToDocumentBoundary(event)) {
      event.preventDefault();
      return true;
    }
    if (matchesScientMarkdownShortcut(event, "find")) {
      event.preventDefault();
      this.requestFind();
      return true;
    }
    if (matchesScientMarkdownShortcut(event, "link")) {
      if (!this.requestLinkEdit()) return false;
      event.preventDefault();
      return true;
    }
    if (matchesScientMarkdownShortcut(event, "duplicateBlock")) {
      const handled = this.executeBlock("duplicate");
      if (handled) event.preventDefault();
      return handled;
    }
    if (matchesScientMarkdownShortcut(event, "moveBlockUp")) {
      const handled = this.executeBlock("move-up");
      if (handled) event.preventDefault();
      return handled;
    }
    if (matchesScientMarkdownShortcut(event, "moveBlockDown")) {
      const handled = this.executeBlock("move-down");
      if (handled) event.preventDefault();
      return handled;
    }
    if (event.key === "Escape" && this.findOpen) {
      event.preventDefault();
      this.closeFind();
      return true;
    }
    if (event.key === "Enter" && !event.shiftKey && this.focusSelectedSourceField()) {
      event.preventDefault();
      return true;
    }
    return this.handleCitationKeyDown(event) || this.handleSlashKeyDown(event);
  }

  /**
   * Cmd+Up/Down on macOS, Ctrl+Home/End elsewhere (with Shift, extending the selection). The
   * browser's own move cannot reach text it skipped rendering (a long document's last blocks) and
   * leaves its selection for ProseMirror to read only later, so typing at once lands elsewhere.
   * The move goes to `documentEdgeSelection` instead; Shift extends to the edge text only.
   */
  private moveToDocumentBoundary(event: KeyboardEvent): boolean {
    const view = this.editorView;
    if (!view || !modeIsEditable(this.mode) || event.altKey || event.isComposing) return false;
    // A nested field (an equation, a code block) keeps its own moves.
    if (event.target !== view.dom) return false;
    const mac = isMacPlatform(navigator.platform);
    const toEnd = mac
      ? event.metaKey && !event.ctrlKey && event.key === "ArrowDown"
      : event.ctrlKey && !event.metaKey && event.key === "End";
    const toStart = mac
      ? event.metaKey && !event.ctrlKey && event.key === "ArrowUp"
      : event.ctrlKey && !event.metaKey && event.key === "Home";
    if (!toEnd && !toStart) return false;
    const { state } = view;
    const edge = toEnd ? "end" : "start";
    let selection: Selection;
    if (event.shiftKey) {
      // Text to text only, never over an edge atom or into code; else the selection stays.
      const text = documentEdgeText(state.doc, edge);
      const $anchor =
        text && edgeExtensionAnchor(state.doc, state.selection.$anchor, edge, text.head);
      if (!text || !$anchor) return true;
      selection = TextSelection.between($anchor, text.$head);
    } else selection = documentEdgeSelection(state.doc, edge);
    const transaction = selection.eq(state.selection) ? state.tr : state.tr.setSelection(selection);
    view.dispatch(transaction.scrollIntoView());
    this.keepCaretInView(view);
    return true;
  }

  /**
   * Keeps the caret in view for a moment after a move scrolled to it, while the blocks around it
   * take their real height (a code block measuring its lines, an equation being typeset). The
   * writer's input anywhere, any other change, hiding or closing the view ends it at once.
   */
  private keepCaretInView(view: EditorView): void {
    this.stopCaretFollow?.();
    const scroller = scrollRootOf(view.dom);
    if (!scroller) return;
    const FOLLOW_MS = 1000;
    const MARGIN = 5;
    const follow = ++this.anchorAlignment;
    const { doc, selection } = view.state;
    const owner = view.dom.ownerDocument;
    // Listeners added while the move's own key is dispatched never see that key.
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const stop = () => {
      this.stopCaretFollow = null;
      stopObserving();
      globalThis.clearTimeout(timer);
      for (const type of inputs) owner.removeEventListener(type, stop, true);
    };
    const stopObserving = observeResize(
      view.dom,
      () => {
        if (
          this.editorView !== view ||
          !this.active ||
          this.anchorAlignment !== follow ||
          view.state.doc !== doc ||
          !view.state.selection.eq(selection) ||
          !scroller.isConnected
        ) {
          stop();
          return;
        }
        const caret = this.headRect(view);
        if (!caret) return;
        const bounds = scroller.getBoundingClientRect();
        if (caret.bottom > bounds.bottom)
          scroller.scrollTop += caret.bottom - bounds.bottom + MARGIN;
        else if (caret.top < bounds.top) scroller.scrollTop -= bounds.top - caret.top + MARGIN;
      },
      { box: "border-box" },
    );
    this.stopCaretFollow = stop;
    const timer = globalThis.setTimeout(stop, FOLLOW_MS);
    for (const type of inputs) owner.addEventListener(type, stop, { capture: true, passive: true });
  }

  /**
   * Enter on a selected source-like atom (citation, math, raw source island,
   * footnote definition) moves the caret into its one editable field, the
   * keyboard counterpart of clicking it. Escape in that field leaves again.
   * Code blocks focus their nested editor on selection and never reach here.
   */
  private focusSelectedSourceField(): boolean {
    const view = this.editorView;
    if (!view || !modeIsEditable(this.mode)) return false;
    const { selection } = view.state;
    if (!(selection instanceof NodeSelection) || !selection.node.isAtom) return false;
    const dom = view.nodeDOM(selection.from);
    if (!(dom instanceof HTMLElement)) return false;
    const image = this.imageNodeViews.get(dom);
    if (image) {
      image.editDetails();
      return true;
    }
    // Source fields opt into this keyboard contract explicitly. Nested inputs
    // such as image controls and task checkboxes own different interactions.
    const field = Array.from(dom.children).find(
      (child): child is HTMLElement =>
        child instanceof HTMLElement &&
        child.getAttribute("data-scient-markdown-atom-editor") === "true",
    );
    if (!field || field.hidden) return false;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      if (field.readOnly || (field instanceof HTMLInputElement && field.type !== "text")) {
        return false;
      }
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
      return true;
    }
    // Persistent raw-source CodeMirror hosts redirect this focus to their
    // nested content without exposing CodeMirror internals to the controller.
    field.focus({ preventScroll: true });
    return true;
  }

  executeSlashCommand(command: ScientMarkdownCommand): boolean {
    const view = this.editorView;
    const query = this.slashQuery();
    if (!view || !this.active || query === null || !modeIsEditable(this.mode)) return false;
    const { selection } = view.state;
    const from = this.slashStart(query);
    if (from > selection.$from.start() && command !== "result") return false;
    const transaction = view.state.tr.delete(from, selection.from);
    const picks =
      command === "result" || (command === "image" && this.options.selectImage !== undefined);
    // Without the query and with the command's change in one transaction, one undo brings the
    // query back. A picker changes the document later, on its own.
    const handled =
      !picks &&
      runScientMarkdownCommand(
        command,
        EditorState.create({ doc: transaction.doc, selection: transaction.selection }),
        (change) => {
          for (const step of change.steps) transaction.step(step);
          transaction.setSelection(change.selection.getBookmark().resolve(transaction.doc));
          if (change.scrolledIntoView) transaction.scrollIntoView();
        },
      );
    view.focus();
    view.dispatch(separateUndoStep(transaction));
    return picks ? this.execute(command) : this.finishCommand(view, command, handled);
  }
}
