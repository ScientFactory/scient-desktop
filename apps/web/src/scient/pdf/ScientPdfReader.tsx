import { msg, T, useGT, useMessages, plural, part, select } from "gt-react";
import type {
  PdfSourceActions,
  PdfSourceDescriptor,
  PdfSourceResolution,
  PdfSourceResolver,
} from "@scientfactory/document-artifacts";
import { LegendList } from "@legendapp/list/react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  Download,
  FileText,
  ListTree,
  LoaderCircle,
  FolderSearch,
  SquareDashedMousePointer,
  X,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";

import { useOwnerPixelRatio } from "~/lib/pixelRatio";
import { isScopedSelectAllEvent } from "~/lib/selectAll";
import type { MessageResolver } from "~/i18n/messages";
import { DropdownMenuItem, DropdownMenuSeparator } from "~/components/ui/menu";
import { Button } from "~/components/ui/button";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { toastManager } from "~/components/ui/toast";
import { installPdfRetainedSelection } from "./pdfRetainedSelection";
import { ensureLocalApi } from "~/localApi";
import { DocumentReaderControls } from "../writing/DocumentReaderControls";
import { attachShortcutHost } from "../keyboard/host";
import { useHostedReaderShortcuts } from "../writing/readerBarHost";
import {
  commandKeys,
  getKeyboardPreferences,
  subscribeKeyboardPreferences,
} from "../keyboard/preferences";
import { labelKeys } from "../keyboard/keys";

import { PdfOutline } from "./PdfOutline";
import { useRetainedPdfSource } from "./useRetainedPdfSource";
import { announcePdfSaveCopyResult } from "./pdfSaveCopyNotification";
import { observePdfCopy } from "./pdfCopyAnalytics";
import { PdfThumbnail } from "./PdfThumbnail";
import { pdfContentKey, webPdfSourceActions, webPdfSourceResolver } from "./pdfSource";
import { parseSafePdfExternalUrl, applyPdfZoomStep, type PdfSidebarMode } from "./pdfReaderModel";
import { pdfReaderSessionDocumentKey, pdfReaderSessionStore } from "./pdfReaderSessionStore";
import { usePresentedPdfSourceBundle } from "./usePresentedPdfSourceBundle";
import { useScientPdfReader, type PdfReaderState } from "./useScientPdfReader";
import type { ScientPdfRuntime } from "./pdfRuntime";
import {
  PdfAnnotationActionsContext,
  usePdfAnnotationLayer,
} from "../annotations/PdfAnnotationLayer";
import { PdfQuoteLayer } from "./anchors/PdfQuoteLayer";
import { usePdfRevealClaim, usePdfRevealRequest } from "./anchors/pdfRevealRequests";
import { pdfEditSession } from "./pdfEditSession";
import { PdfPageInsertion } from "./PdfPageInsertion";
import { PdfMovePagesPopover } from "./PdfMovePagesPopover";
import { ScientTooltip } from "../presentation/ScientTooltip";
import { savePdfEdits } from "./savePdfEdits";
import { saveEditedPdfCopy } from "./saveEditedPdfCopy";
import { pdfEditedCopyKey, rememberPdfEditedCopy, usePdfEditedCopy } from "./pdfEditedCopyStore";

import "pdfjs-dist/legacy/web/pdf_viewer.css";
import "./scientPdfReader.css";

export interface PdfForwardSyncTarget {
  readonly requestId: number;
  readonly page: number;
  readonly x: number;
  readonly y: number;
}

export interface PdfInverseSyncPoint {
  readonly page: number;
  readonly x: number;
  readonly y: number;
}

export interface PdfSyncNavigation {
  readonly forwardTarget: PdfForwardSyncTarget | null;
  readonly onInverseSearch?: (point: PdfInverseSyncPoint, selectedText?: string) => void;
  readonly onPageChange: (page: number) => void;
}

type Translate = ReturnType<typeof useGT>;

/** The share of the visible height one Space press pages, as Chromium pages a scroller. */
const PDF_SPACE_PAGE_FRACTION = 0.875;

/** Scanned pages still being read, which a search's results do not include yet. */
function searchRecognitionStatus(state: PdfReaderState, gt: Translate) {
  const ocr = state.ocr;
  if (!ocr || ocr.scanned === 0) return undefined;
  const done = ocr.recognized + ocr.failed;
  if (ocr.checked && done >= ocr.scanned) return undefined;
  return {
    label: gt`Reading ${{ done }}/${{ total: ocr.scanned }}`,
    description: gt`Text recognized on ${{ done: ocr.recognized }} of ${{ total: ocr.scanned }} scanned pages so far`,
  };
}

function searchNotFoundNote(state: PdfReaderState, gt: Translate): string | undefined {
  const ocr = state.ocr;
  if (ocr && ocr.scanned > 0) {
    if (ocr.failed >= ocr.scanned) {
      return gt`Text on this PDF's scanned pages couldn't be recognized, so they weren't searched.`;
    }
    if (ocr.failed > 0) {
      return gt`${plural({ count: ocr.failed }, { one: part`${{ count: ocr.failed }} scanned page couldn't be read and wasn't searched.`, other: part`${{ count: ocr.failed }} scanned pages couldn't be read and weren't searched.` })}`;
    }
    return gt`Scanned pages are searched by their recognized text, which can contain errors.`;
  }
  return state.scanned
    ? gt`This PDF's pages are images, so their words can't be searched or copied.`
    : undefined;
}

function PdfPasswordPrompt(props: {
  readonly incorrect: boolean;
  readonly onSubmit: (password: string) => boolean;
}) {
  const gt = useGT();
  const [password, setPassword] = useState("");
  return (
    <form
      className="scient-pdf-state-card"
      onSubmit={(event) => {
        event.preventDefault();
        if (props.onSubmit(password)) setPassword("");
      }}
    >
      <FileText className="size-6 text-muted-foreground" aria-hidden="true" />
      <h2>
        <T>Password protected PDF</T>
      </h2>
      <p>
        {props.incorrect
          ? gt`That password is incorrect. Try again.`
          : gt`Enter the password to open this PDF.`}
      </p>
      <div className="flex w-full max-w-72 gap-2">
        <input
          autoFocus
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className="scient-pdf-password-input"
          aria-label={gt`PDF password`}
        />
        <button type="submit" className="scient-pdf-primary-button" disabled={!password}>
          <T context="verb, button">Open</T>
        </button>
      </div>
    </form>
  );
}

function PdfRetryButton(props: { readonly pending: boolean; readonly onClick: () => void }) {
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      disabled={props.pending}
      aria-busy={props.pending}
      onClick={props.onClick}
    >
      <RefreshIcon size="xs" refreshing={props.pending} />
      <T>Try again</T>
    </Button>
  );
}

function PdfFailureCard(props: {
  readonly children: ReactNode;
  readonly pending: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <div className="scient-pdf-state-card" role="alert">
      <FileText className="size-6 text-muted-foreground/70" aria-hidden="true" />
      <h2>
        <T>Couldn't open this PDF</T>
      </h2>
      <p>{props.children}</p>
      <PdfRetryButton pending={props.pending} onClick={props.onRetry} />
    </div>
  );
}

export function ScientPdfReader(props: {
  readonly readerScope?: string | undefined;
  /** LaTeX reports build freshness in its own header. */
  readonly showStaleNotice?: boolean;
  readonly actions?: PdfSourceActions;
  readonly refreshKey?: number;
  readonly resolver?: PdfSourceResolver;
  readonly source: PdfSourceDescriptor;
  readonly syncNavigation?: PdfSyncNavigation;
  /** The conversation "Ask in chat" quotes into; absent means no Ask in chat. */
  readonly citeThread?: ScopedThreadRef | undefined;
}) {
  const gt = useGT();
  const resolver = props.resolver ?? webPdfSourceResolver;
  const legacyDocumentKey = pdfReaderSessionDocumentKey(props.source);
  const documentKey = pdfReaderSessionDocumentKey(props.source, props.readerScope);
  // Remembered per original revision, so a rebuild shows the new build.
  const copyKey = pdfEditedCopyKey(documentKey, props.source);
  const savedCopy = usePdfEditedCopy(copyKey);
  const originalReveal = usePdfRevealRequest(legacyDocumentKey);
  const forceOriginal = savedCopy !== null && originalReveal !== null;
  const showingCopy = savedCopy !== null && !savedCopy.showOriginal && !forceOriginal;
  const source = showingCopy ? savedCopy.source : props.source;
  const revealDocumentKey = pdfReaderSessionDocumentKey(source);
  const revealOwner = usePdfRevealClaim(revealDocumentKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists the show-original preference to the edited-copy store
  useEffect(() => {
    if (forceOriginal && savedCopy && !savedCopy.showOriginal)
      rememberPdfEditedCopy(copyKey, { ...savedCopy, showOriginal: true });
  }, [copyKey, forceOriginal, savedCopy]);
  const asset = resolver.useResolve(source);
  const displayed = useRetainedPdfSource(documentKey, source, asset);
  const editSessionKey = showingCopy
    ? savedCopy.sessionKey
    : savedCopy
      ? JSON.stringify([
          documentKey,
          "original",
          props.source._tag === "generated-pdf" ? props.source.revisionId : null,
          savedCopy.source._tag === "generated-pdf"
            ? savedCopy.source.revisionId
            : savedCopy.source.logicalDocumentKey,
        ])
      : source._tag === "generated-pdf"
        ? JSON.stringify([documentKey, source.revisionId])
        : documentKey;
  const editSession = pdfEditSession(editSessionKey);
  const edit = useSyncExternalStore(editSession.subscribe, editSession.getSnapshot);
  // Only the candidate request changes on retry; the painted reader stays mounted.
  const [loadAttempt, setLoadAttempt] = useState(0);
  const refreshAsset = asset.refresh;
  const retryLoad = () => {
    refreshAsset();
    setLoadAttempt((attempt) => attempt + 1);
  };
  const previousRefreshKey = useRef(props.refreshKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reloads the PDF asset when the refresh key changes
  useEffect(() => {
    if (previousRefreshKey.current === props.refreshKey) return;
    previousRefreshKey.current = props.refreshKey;
    refreshAsset();
  }, [refreshAsset, props.refreshKey]);
  const authorizationPending = asset._tag === "Loading" || asset.waiting === true;
  const candidateReady = asset._tag === "Success" && !authorizationPending;
  if (asset._tag === "Failure" && displayed === null && !edit.url) {
    return (
      <div className="scient-pdf-reader">
        <PdfFailureCard pending={asset.waiting === true} onRetry={retryLoad}>
          <T>Scient could not create an authorized preview for this file.</T>
        </PdfFailureCard>
      </div>
    );
  }
  if (displayed === null && !edit.url) {
    return (
      <div className="scient-pdf-reader">
        <div className="scient-pdf-state-card">
          <LoaderCircle className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
          <p>
            <T>Preparing PDF…</T>
          </p>
        </div>
      </div>
    );
  }
  return (
    <LoadedScientPdfReader
      key={documentKey}
      documentKey={documentKey}
      editSessionKey={editSessionKey}
      revealDocumentKey={revealDocumentKey}
      legacyDocumentKey={legacyDocumentKey}
      source={displayed?.source ?? source}
      copyView={savedCopy ? (showingCopy ? "edited" : "original") : null}
      onSwitchCopy={() => {
        if (!savedCopy) return;
        void editSession.reset().then(() => {
          rememberPdfEditedCopy(copyKey, {
            ...savedCopy,
            showOriginal: !savedCopy.showOriginal,
          });
        });
      }}
      onSavedCopy={(savedSource) => {
        const durable = rememberPdfEditedCopy(copyKey, {
          source: savedSource,
          sessionKey: editSessionKey,
          showOriginal: false,
        });
        if (!durable)
          toastManager.add({
            type: "error",
            title: gt`Keep a local copy`,
            description: gt`The PDF was saved, but its location could not be remembered. Use Save copy before closing Scient.`,
          });
      }}
      sourceAsset={
        edit.url
          ? {
              _tag: "Success",
              url: edit.url,
              expiresAt: Number.POSITIVE_INFINITY,
              refresh: asset.refresh,
            }
          : displayed!.asset
      }
      loadAttempt={loadAttempt}
      interactionReady={!!edit.url || candidateReady}
      authorizationPending={!edit.url && authorizationPending}
      authorizationFailed={!edit.url && asset._tag === "Failure"}
      sourceNotice={
        edit.url
          ? null
          : authorizationPending
            ? "Loading the updated PDF…"
            : asset._tag === "Failure"
              ? "Unable to load the updated PDF. Showing the previous revision."
              : props.showStaleNotice !== false &&
                  props.source._tag === "generated-pdf" &&
                  props.source.bindingStatus === "stale"
                ? "PDF is out of date. Showing the previous revision."
                : null
      }
      refreshSource={asset.refresh}
      onRetryLoad={retryLoad}
      actions={props.actions ?? webPdfSourceActions}
      {...(props.syncNavigation === undefined ? {} : { syncNavigation: props.syncNavigation })}
      citeThread={props.citeThread}
      revealOwner={revealOwner}
    />
  );
}

function LoadedScientPdfReader(props: {
  readonly sourceNotice: string | null;
  readonly interactionReady: boolean;
  readonly loadAttempt: number;
  readonly authorizationPending: boolean;
  readonly authorizationFailed: boolean;
  readonly actions: PdfSourceActions;
  readonly documentKey: string;
  readonly editSessionKey: string;
  readonly revealDocumentKey: string;
  readonly legacyDocumentKey: string;
  readonly source: PdfSourceDescriptor;
  readonly copyView: "original" | "edited" | null;
  readonly onSwitchCopy: () => void;
  readonly onSavedCopy: (source: PdfSourceDescriptor) => void;
  readonly sourceAsset: Extract<PdfSourceResolution, { readonly _tag: "Success" }>;
  readonly refreshSource: () => void;
  /** Fetches the document again after a failed load. */
  readonly onRetryLoad: () => void;
  readonly syncNavigation?: PdfSyncNavigation;
  readonly citeThread?: ScopedThreadRef | undefined;
  readonly revealOwner: object;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const editSession = pdfEditSession(props.editSessionKey);
  const edit = useSyncExternalStore(editSession.subscribe, editSession.getSnapshot);
  const isEditedDocument = props.copyView === "edited" || edit.url !== null;
  const requestedRevisionId =
    props.source._tag === "generated-pdf" ? props.source.revisionId : null;
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  // Each document gets a fresh selection keeper on the same container.
  const installRetainedSelection = useEffectEvent((..._changes: readonly unknown[]) =>
    container ? installPdfRetainedSelection(container) : undefined,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs retained text-selection behavior on the viewer container DOM node
  useEffect(
    () => installRetainedSelection(container, props.documentKey),
    [container, props.documentKey],
  );
  const [viewerElement, setViewerElement] = useState<HTMLDivElement | null>(null);
  const [sidebar, setSidebarState] = useState<PdfSidebarMode>(() => {
    // Adopt the old document-wide position once, then keep this view independent.
    pdfReaderSessionStore.seed(
      props.documentKey,
      pdfReaderSessionStore.get(props.legacyDocumentKey),
    );
    return pdfReaderSessionStore.get(props.documentKey).sidebar;
  });
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocus, setSearchFocus] = useState(0);
  const [savingCopy, setSavingCopy] = useState(false);
  const saveCopyPendingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useSyncExternalStore(
    subscribeKeyboardPreferences,
    getKeyboardPreferences,
    getKeyboardPreferences,
  );
  const shortcutLabel = (command: string) =>
    commandKeys(command)
      .map((keys) => labelKeys(keys))
      .join(" / ");
  const keyboardAction = useRef<(command: string) => boolean>(() => false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the reader root as a PDF shortcut host until unmount
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // A chat PDF opens with focus on a header button outside the reader. Only
    // Find extends beyond the reader, and the file tree has its own search.
    const host =
      props.source._tag === "attachment-pdf"
        ? (root.closest<HTMLElement>('[role="dialog"], [data-preview-panel-mode]') ?? root)
        : root;
    return attachShortcutHost(host, "pdf", {
      execute: (command) => keyboardAction.current(command),
      accepts: (event, command) => {
        const target = event.target;
        if (!(target instanceof Element)) return false;
        if (!root.contains(target)) {
          return (
            command === "pdf.find" &&
            !target.closest("[data-file-browser-panel]") &&
            root.checkVisibility()
          );
        }
        return command === "pdf.find" || !target.closest("input,textarea,[contenteditable='true']");
      },
    });
  }, [props.source._tag]);
  useHostedReaderShortcuts(keyboardAction);
  const reader = useScientPdfReader({
    documentKey: props.documentKey,
    onSourceInvalidated: props.refreshSource,
    revisionId: requestedRevisionId,
    sourceUrl: props.sourceAsset.url,
    // An edited copy's blob URL is its only identity.
    contentKey: edit.url ? null : pdfContentKey(props.source, props.sourceAsset),
    candidateReady: props.interactionReady,
    loadAttempt: props.loadAttempt,
    container,
    viewerElement,
  });
  const { state, goToPage: goToReaderPage } = reader;
  const canEditPages = props.source._tag !== "attachment-pdf";
  const [editingPresentation, setEditingPresentation] = useState<typeof reader.presentation>(null);
  const staleEditingCache =
    edit.active &&
    !edit.url &&
    reader.presentationCurrent &&
    editingPresentation !== reader.presentation;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets the edit session when its cached presentation goes stale
  useEffect(() => {
    if (staleEditingCache) void editSession.reset();
  }, [staleEditingCache, editSession]);
  const copiedNotice = useRef<string | null>(null);
  const [moveRequest, setMoveRequest] = useState<{
    sessionKey: string;
    anchor: HTMLElement;
    pages: readonly string[];
    point: { x: number; y: number };
  } | null>(null);
  // The pages being dragged, faded in the sidebar while the drag lasts.
  const [draggedPages, setDraggedPages] = useState<readonly string[] | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows an imperative toast when an edited copy is saved separately
  useEffect(() => {
    if (!edit.copiedPath || copiedNotice.current === edit.copiedPath) return;
    copiedNotice.current = edit.copiedPath;
    toastManager.add({
      type: "success",
      title: resolveMessage(msg("Edited PDF saved separately")),
      description: resolveMessage(msg("Use Save copy to export the edited document.")),
    });
  }, [edit.copiedPath, resolveMessage]);
  const ensureEdits = async () => {
    const runtime = reader.runtimeRef.current;
    if (!canEditPages || staleEditingCache || !runtime || !reader.presentationCurrent) return false;
    const snapshot = editSession.getSnapshot();
    if (snapshot.active) {
      if (snapshot.url || editingPresentation === reader.presentation) return true;
      return false;
    }
    let source: PdfSourceDescriptor = props.source;
    let copied = props.copyView === "edited";
    editSession.configure(async (bytes, expectedRevision, operationId) => {
      const result = await savePdfEdits({ source, bytes, expectedRevision, operationId });
      source = result.source;
      copied = copied || result.createdCopy || result.source._tag === "generated-pdf";
      if (copied) props.onSavedCopy(source);
      return result;
    });
    setEditingPresentation(reader.presentation);
    // Edits start from the bytes as shown, with anything typed into form fields.
    const filled = runtime.document.annotationStorage.size > 0;
    await editSession.start(
      () => (filled ? runtime.document.saveDocument() : runtime.document.getData()),
      state.page,
      filled ? () => runtime.document.getData() : null,
    );
    return editSession.getSnapshot().active;
  };
  const togglePage = (page: number, shiftKey: boolean) => {
    editSession.prepareSelection(state.pageCount);
    editSession.toggle(page, shiftKey);
  };
  const showPageContext = async (
    page: number,
    position: { x: number; y: number },
    anchor: HTMLElement,
  ) => {
    if (
      !canEditPages ||
      staleEditingCache ||
      editSession.getSnapshot().busy ||
      !reader.presentationCurrent
    )
      return;
    const contextRuntime = reader.runtimeRef.current;
    editSession.prepareSelection(state.pageCount);
    const frame = editSession.getSnapshot().frame;
    const pageId = frame.pages[page - 1]?.id;
    if (!pageId) return;
    const target = frame.selection.includes(pageId) ? undefined : [pageId];
    // A tagged PDF's structure tree must keep every original page exactly once.
    const keepsPages = editSession.getSnapshot().tagged;
    const moving = target ?? frame.selection;
    // Several checked pages: say how many each action affects.
    const several = moving.length > 1 ? "yes" : "no";
    const count = moving.length;
    const items: readonly ContextMenuItem<
      "rotate" | "left" | "right" | "move" | "duplicate" | "delete"
    >[] = [
      {
        id: "rotate",
        label: gt`${select({ several }, { yes: part`Rotate ${{ count }} pages`, other: "Rotate" })}`,
        children: [
          { id: "left", label: gt`Left 90°` },
          { id: "right", label: gt`Right 90°` },
        ],
      },
      {
        id: "move",
        label: gt`${select({ several }, { yes: part`Move ${{ count }} pages`, other: "Move" })}`,
        disabled: moving.length === frame.pages.length,
      },
      {
        id: "duplicate",
        label: gt`${select({ several }, { yes: part`Duplicate ${{ count }} pages`, other: "Duplicate" })}`,
        disabled: keepsPages,
      },
      {
        id: "delete",
        label: gt`${select({ several }, { yes: part`Delete ${{ count }} pages`, other: "Delete" })}`,
        destructive: true,
        separatorBefore: true,
        disabled: keepsPages || (target ?? frame.selection).length === frame.pages.length,
      },
    ];
    const action = await ensureLocalApi().contextMenu.show(items, position);
    if (!action || contextRuntime !== reader.runtimeRef.current || !(await ensureEdits())) return;
    if (action === "left") await editSession.rotate(-90, target);
    else if (action === "right") await editSession.rotate(90, target);
    else if (action === "move" && anchor.isConnected)
      setMoveRequest({
        sessionKey: props.editSessionKey,
        anchor,
        pages: [...moving],
        point: position,
      });
    else if (action === "duplicate") await editSession.duplicate(target);
    else if (action === "delete") await editSession.delete(target);
  };
  const handleKeyboardAction = (command: string) => {
    if (command === "pdf.find") {
      setSearchOpen(true);
      setSearchFocus((request) => request + 1);
    } else if (state.phase !== "ready") return false;
    else if (command === "pdf.zoomIn") applyPdfZoomStep(state.scale, "in", reader.setZoom);
    else if (command === "pdf.zoomOut") applyPdfZoomStep(state.scale, "out", reader.setZoom);
    else if (command === "pdf.actualSize") reader.setZoomMode("page-actual");
    else return false;
    return true;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps keyboardAction holding the latest shortcut handler
  useLayoutEffect(() => {
    keyboardAction.current = handleKeyboardAction;
  });
  const presentedSource = usePresentedPdfSourceBundle({
    documentKey: props.documentKey,
    source: props.source,
    asset: props.sourceAsset,
    presentation: reader.presentation,
  });
  const currentPresentation =
    props.interactionReady &&
    !staleEditingCache &&
    state.phase === "ready" &&
    reader.presentationCurrent &&
    reader.presentation?.revisionId === requestedRevisionId &&
    reader.presentation.sourceUrl === props.sourceAsset.url;
  const thumbnailPixelRatio = Math.min(2, useOwnerPixelRatio());
  const thumbnailPages = Array.from({ length: state.pageCount }, (_, index) => index + 1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prepares the edit session's page selection once the document is ready
  useEffect(() => {
    if (
      canEditPages &&
      state.phase === "ready" &&
      !edit.active &&
      edit.frame.pages.length !== state.pageCount
    )
      editSession.prepareSelection(state.pageCount);
  }, [
    canEditPages,
    editSession,
    state.phase,
    state.pageCount,
    edit.active,
    edit.frame.pages.length,
  ]);
  const restoredEditUrl = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores the edited copy's page and moves DOM focus to the sidebar or edit session
  useEffect(() => {
    if (!currentPresentation) return;
    if (edit.url && restoredEditUrl.current !== edit.url) {
      restoredEditUrl.current = edit.url;
      goToReaderPage(edit.restorePage);
      rootRef.current
        ?.querySelector<HTMLElement>(".scient-pdf-sidebar")
        ?.focus({ preventScroll: true });
    } else editSession.focus(state.page);
  }, [currentPresentation, edit.url, edit.restorePage, editSession, state.page, goToReaderPage]);

  const setSidebar = (next: PdfSidebarMode) => {
    setSidebarState(next);
    pdfReaderSessionStore.updateSidebar(props.documentKey, next);
  };

  const onSyncPageChange = props.syncNavigation?.onPageChange;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports viewer page changes to the sync-navigation callback
  useEffect(() => {
    if (state.phase === "ready" && !isEditedDocument) onSyncPageChange?.(state.page);
  }, [isEditedDocument, onSyncPageChange, state.page, state.phase]);
  const { prepareSearch, goToSyncPoint } = reader;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prepares the PDF.js find controller when search opens
  useEffect(() => {
    if (!searchOpen) return;
    prepareSearch();
  }, [prepareSearch, searchOpen]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the PDF viewer to the sync-navigation forward target when it changes
  useEffect(() => {
    const target = props.syncNavigation?.forwardTarget;
    if (isEditedDocument || target === null || target === undefined || !currentPresentation) return;
    goToSyncPoint(target);
  }, [isEditedDocument, props.syncNavigation?.forwardTarget, goToSyncPoint, currentPresentation]);

  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery("");
    reader.closeSearch();
  };

  const saveCopy = () =>
    createReaderSaveCopy({
      presentedSource,
      props,
      saveCopyPendingRef,
      setSavingCopy,
      editedBytes: edit.url && edit.bytes ? edit.bytes : null,
      fileName: props.source.fileName,
      runtime: reader.runtimeRef.current,
      resolveMessage,
    })();

  const onReaderKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      canEditPages &&
      !event.defaultPrevented &&
      !event.nativeEvent.isComposing &&
      (event.ctrlKey || event.metaKey)
    ) {
      const target = event.target instanceof Element ? event.target : null;
      const field = target?.closest(
        "input:not([type='checkbox']),textarea,select,[contenteditable='true']",
      );
      const key = event.key.toLowerCase();
      if (!field && key === "a" && target?.closest(".scient-pdf-sidebar")) {
        event.preventDefault();
        event.stopPropagation();
        editSession.prepareSelection(state.pageCount);
        editSession.selectPages(thumbnailPages);
        return;
      }
      if (!field && edit.active && (key === "z" || key === "y")) {
        event.preventDefault();
        event.stopPropagation();
        if (key === "y" || event.shiftKey) void editSession.redo();
        else void editSession.undo();
        return;
      }
    }
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.key !== "Escape") return;
    if (searchOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeSearch();
    }
  };

  const canRevealSource =
    props.source.capabilities.canRevealSource && props.actions.revealSource !== undefined;
  const canSaveCopy = presentedSource?.source.capabilities.canSaveCopy === true;
  const hasSourceActions = canSaveCopy || canRevealSource;
  const annotationLayer = usePdfAnnotationLayer({
    // Structural edits publish their bytes before displaying the new page order.
    source: edit.url ? edit.savedSource : (presentedSource?.source ?? null),
    container,
    runtimeRef: reader.runtimeRef,
    ready: currentPresentation && !edit.busy,
  });
  const area = annotationLayer.actions?.area ?? null;

  return (
    <div
      ref={rootRef}
      className="scient-pdf-reader"
      aria-label={gt`PDF reader: ${{ fileName: props.source.fileName }}`}
      onKeyDown={onReaderKeyDown}
    >
      {moveRequest?.sessionKey === props.editSessionKey ? (
        <PdfMovePagesPopover
          session={editSession}
          anchor={moveRequest.anchor}
          pages={moveRequest.pages}
          point={moveRequest.point}
          onClose={() => setMoveRequest(null)}
        />
      ) : null}
      <DocumentReaderControls
        label="PDF"
        ready={state.phase === "ready"}
        page={state.page}
        pageCount={state.pageCount}
        scale={state.scale}
        sidebarOpen={sidebar !== "closed"}
        sidebarPane={rootRef}
        searchOpen={searchOpen}
        onPage={reader.goToPage}
        focusDocument={() => {
          // The pages' own scroller, so Page Up and Page Down keep moving through the document.
          const scroller = reader.presentation?.container;
          if (scroller && !scroller.hasAttribute("tabindex"))
            scroller.setAttribute("tabindex", "-1");
          (scroller ?? container)?.focus({ preventScroll: true });
        }}
        onZoom={reader.setZoom}
        onActualSize={() => reader.setZoomMode("page-actual")}
        onFitWidth={() => reader.setZoomMode("page-width")}
        onToggleSidebar={() => setSidebar(sidebar === "closed" ? "thumbnails" : "closed")}
        onToggleSearch={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
        onShowSearch={() => {
          setSearchOpen(true);
          setSearchFocus((request) => request + 1);
        }}
        search={{
          query: searchQuery,
          current: state.findCount.current,
          total: state.findPhase === "found" ? state.findCount.total : 0,
          pending: state.findPhase === "pending",
          notFound: state.findPhase === "not-found",
          // Said only when a search finds nothing, never over the page.
          notFoundNote: searchNotFoundNote(state, gt),
          status: searchRecognitionStatus(state, gt),
          focusRequest: searchFocus,
          onFocus: () => setSearchOpen(true),
          onQuery: (value) => {
            setSearchOpen(true);
            setSearchQuery(value);
            reader.setSearchQuery(value);
          },
          onNavigate: reader.findAgain,
          onClear: closeSearch,
        }}
        shortcutLabel={shortcutLabel}
        moreActions={
          <>
            {area ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => area.setDrawing(true)}>
                  <SquareDashedMousePointer />
                  {gt({ context: "menu item: draw a box on a PDF page" })`Mark an area`}
                </DropdownMenuItem>
              </>
            ) : null}
            {hasSourceActions ? <DropdownMenuSeparator /> : null}
            {canSaveCopy ? (
              <DropdownMenuItem
                disabled={savingCopy || edit.busy || (!!edit.url && !currentPresentation)}
                onClick={() => void saveCopy()}
              >
                {savingCopy ? <LoaderCircle className="animate-spin" /> : <Download />}
                {savingCopy ? gt`Saving copy…` : gt`Save a copy`}
              </DropdownMenuItem>
            ) : null}
            {canRevealSource ? (
              <DropdownMenuItem
                onClick={() =>
                  props.actions.revealSource?.(props.source, {
                    url: props.sourceAsset.url,
                    expiresAt: props.sourceAsset.expiresAt,
                    refresh: props.refreshSource,
                  })
                }
              >
                <FolderSearch /> <T>Reveal source</T>
              </DropdownMenuItem>
            ) : null}
          </>
        }
      />
      {area?.drawing ? (
        <div className="scient-pdf-copy-notice" role="status">
          <span>{gt`Drag across a page to mark an area.`}</span>
          <Button variant="ghost" size="xs" onClick={() => area.setDrawing(false)}>
            <T>Cancel</T>
          </Button>
        </div>
      ) : null}
      {props.copyView ? (
        <div className="scient-pdf-copy-notice">
          <span>{props.copyView === "edited" ? gt`Edited copy` : gt`Original PDF`}</span>
          <Button variant="ghost" size="xs" disabled={edit.busy} onClick={props.onSwitchCopy}>
            {props.copyView === "edited" ? gt`Show original` : gt`Open edited copy`}
          </Button>
        </div>
      ) : null}
      {edit.error ? (
        <div className="scient-pdf-notice" role="alert">
          {edit.error}
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              void editSession.reset().then(props.onRetryLoad);
            }}
          >
            <T>Reload PDF</T>
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Dismiss PDF editing error`}
            onClick={editSession.dismissError}
          >
            <X />
          </Button>
        </div>
      ) : null}
      <div className="scient-pdf-body">
        {sidebar !== "closed" && state.phase === "ready" && reader.runtimeRef.current ? (
          <aside className="scient-pdf-sidebar" aria-label={gt`PDF navigation`} tabIndex={0}>
            <div className="scient-pdf-sidebar-tabs">
              {canEditPages ? (
                <input
                  type="checkbox"
                  className="scient-pdf-select-all"
                  aria-label={gt`Select all pages`}
                  disabled={edit.busy || !currentPresentation}
                  checked={
                    edit.frame.pages.length > 0 &&
                    edit.frame.selection.length === edit.frame.pages.length
                  }
                  ref={(input) => {
                    if (input)
                      input.indeterminate =
                        edit.frame.selection.length > 0 &&
                        edit.frame.selection.length < edit.frame.pages.length;
                  }}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    editSession.prepareSelection(state.pageCount);
                    editSession.selectPages(checked ? thumbnailPages : []);
                  }}
                />
              ) : null}
              {/* Icons with tooltips, like the toolbar, so the narrow sidebar stays calm. */}
              <ScientTooltip content="Pages">
                <button
                  type="button"
                  aria-label={gt({ context: "a page range" })`Pages`}
                  aria-pressed={sidebar === "thumbnails"}
                  data-active={sidebar === "thumbnails" || undefined}
                  onClick={() => setSidebar("thumbnails")}
                >
                  <FileText />
                </button>
              </ScientTooltip>
              <ScientTooltip content="Outline">
                <button
                  type="button"
                  aria-label={gt`Outline`}
                  aria-pressed={sidebar === "outline"}
                  data-active={sidebar === "outline" || undefined}
                  onClick={() => setSidebar("outline")}
                >
                  <ListTree />
                </button>
              </ScientTooltip>
            </div>
            <div className="scient-pdf-sidebar-content">
              {sidebar === "thumbnails" ? (
                <LegendList<number>
                  data={thumbnailPages}
                  extraData={{
                    frame: edit.frame,
                    busy: edit.busy,
                    currentPresentation,
                    runtime: reader.runtimeRef.current,
                    activePage: state.page,
                    draggedPages,
                  }}
                  ListFooterComponent={
                    canEditPages ? (
                      <PdfPageInsertion
                        boundary={state.pageCount}
                        last
                        session={editSession}
                        disabled={edit.busy || !currentPresentation}
                        ensureReady={ensureEdits}
                      />
                    ) : null
                  }
                  keyExtractor={(pageNumber) => String(pageNumber)}
                  estimatedItemSize={205}
                  drawDistance={410}
                  className="scient-pdf-thumbnails"
                  renderItem={({ item: pageNumber }) => {
                    const pageId = edit.frame.pages[pageNumber - 1]?.id;
                    const selected = edit.frame.selection.includes(pageId ?? "");
                    return (
                      <PdfThumbnail
                        pixelRatio={thumbnailPixelRatio}
                        pageNumber={pageNumber}
                        active={state.page === pageNumber}
                        runtime={reader.runtimeRef.current!}
                        editable={canEditPages}
                        selected={selected}
                        disabled={edit.busy || !currentPresentation}
                        dragScope={props.documentKey}
                        dragPages={
                          selected ? edit.frame.selection : [pageId ?? `page-${pageNumber}`]
                        }
                        dragged={draggedPages?.includes(pageId ?? "") ?? false}
                        onDragState={setDraggedPages}
                        onSelect={reader.goToPage}
                        onToggle={(page, shift) => {
                          void togglePage(page, shift);
                        }}
                        onContext={(page, position, anchor) => {
                          void showPageContext(page, position, anchor);
                        }}
                        onMove={(boundary, pages) => {
                          void ensureEdits().then((ready) => {
                            if (!ready) return;
                            const valid = new Set(
                              editSession.getSnapshot().frame.pages.map((page) => page.id),
                            );
                            if (pages.every((id) => valid.has(id)))
                              void editSession.move(boundary, pages);
                          });
                        }}
                      >
                        {canEditPages ? (
                          <PdfPageInsertion
                            boundary={pageNumber - 1}
                            session={editSession}
                            disabled={edit.busy || !currentPresentation}
                            ensureReady={ensureEdits}
                          />
                        ) : null}
                      </PdfThumbnail>
                    );
                  }}
                />
              ) : (
                <PdfOutline
                  items={state.outline}
                  onDestination={reader.goToDestination}
                  onExternalUrl={(rawUrl) => {
                    const url = parseSafePdfExternalUrl(rawUrl);
                    if (url)
                      void ensureLocalApi()
                        .shell.openExternal(url)
                        .catch(() => undefined);
                  }}
                />
              )}
            </div>
          </aside>
        ) : null}
        <div className="scient-pdf-content">
          <div
            ref={setContainer}
            className="scient-pdf-presentation-mount"
            tabIndex={0}
            // Space and Shift+Space page the document instead of typing into the composer.
            aria-keyshortcuts="Space Shift+Space"
            onKeyDown={(event) => {
              const presented = reader.presentation?.container;
              // The browser scrolls from the focused element upward, so with the mount itself
              // focused its Space would miss the pages' scroller below it. Page that scroller as
              // the browser would; focus inside the scroller keeps the native behavior.
              if (
                presented &&
                event.key === " " &&
                event.target === event.currentTarget &&
                !event.defaultPrevented &&
                !event.nativeEvent.isComposing &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey
              ) {
                event.preventDefault();
                presented.scrollBy({
                  top: (event.shiftKey ? -1 : 1) * presented.clientHeight * PDF_SPACE_PAGE_FRACTION,
                });
                return;
              }
              const target = event.nativeEvent.composedPath()[0];
              if (
                !presented ||
                !isScopedSelectAllEvent(event) ||
                (target instanceof Element &&
                  target.closest("input,textarea,select,[contenteditable='true']"))
              )
                return;
              event.preventDefault();
              presented.ownerDocument.getSelection()?.selectAllChildren(presented);
            }}
            onDoubleClick={(event) => {
              if (isEditedDocument || !currentPresentation) return;
              const onInverseSearch = props.syncNavigation?.onInverseSearch;
              if (onInverseSearch === undefined) return;
              // An editable page uses the ordinary click gesture. Keep inverse
              // search available in Split without making a direct edit also navigate.
              const target = event.target;
              if (!(target instanceof Element)) return;
              if (target.closest("a,button,input,select,textarea,[contenteditable='true']")) return;
              const pageElement = target.closest<HTMLElement>(".page[data-page-number]");
              if (pageElement === null) return;
              const point = reader.syncPointFromClient({
                pageElement,
                clientX: event.clientX,
                clientY: event.clientY,
              });
              if (point !== null) {
                // Preserve ordinary PDF selection before reading its word.
                queueMicrotask(() =>
                  onInverseSearch(point, pageElement.ownerDocument.getSelection()?.toString()),
                );
              }
            }}
          >
            <div ref={setViewerElement} className="scient-pdf-presentation-layers" />
          </div>
          <PdfAnnotationActionsContext value={annotationLayer.actions}>
            <PdfQuoteLayer
              container={container}
              runtimeRef={reader.runtimeRef}
              presentedSource={edit.savedSource ?? presentedSource?.source ?? null}
              revealKey={props.revealDocumentKey}
              ready={currentPresentation && !edit.busy}
              citeThread={props.citeThread}
              revealOwner={props.revealOwner}
            />
          </PdfAnnotationActionsContext>
          {annotationLayer.overlay}
          {props.sourceNotice || state.updateError ? (
            <div className="scient-pdf-update-notice" role="status">
              <span>{state.updateError ?? props.sourceNotice}</span>
              {props.authorizationFailed || state.updateError ? (
                <PdfRetryButton pending={props.authorizationPending} onClick={props.onRetryLoad} />
              ) : null}
            </div>
          ) : null}
          {state.phase === "loading" ? (
            <div className="scient-pdf-state-overlay">
              <div className="scient-pdf-state-card">
                <LoaderCircle
                  className="size-6 animate-spin text-muted-foreground"
                  aria-hidden="true"
                />
                <p>
                  <T>Loading PDF…</T>
                </p>
                {state.progress !== null && state.progress < 1 ? (
                  <div
                    className="scient-pdf-progress"
                    role="progressbar"
                    aria-valuenow={Math.round(state.progress * 100)}
                  >
                    <span style={{ width: `${Math.round(state.progress * 100)}%` }} />
                  </div>
                ) : null}
              </div>
            </div>
          ) : state.phase === "password" ? (
            <div className="scient-pdf-state-overlay">
              <PdfPasswordPrompt
                incorrect={state.passwordReason === "incorrect"}
                onSubmit={reader.submitPassword}
              />
            </div>
          ) : state.phase === "error" ? (
            <div className="scient-pdf-state-overlay">
              <PdfFailureCard pending={props.authorizationPending} onRetry={props.onRetryLoad}>
                {state.error}
              </PdfFailureCard>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function createReaderSaveCopy({
  presentedSource,
  props,
  saveCopyPendingRef,
  setSavingCopy,
  editedBytes,
  fileName,
  runtime,
  resolveMessage,
}: {
  presentedSource: ReturnType<typeof usePresentedPdfSourceBundle>;
  props: { readonly actions: PdfSourceActions };
  saveCopyPendingRef: RefObject<boolean>;
  setSavingCopy: Dispatch<SetStateAction<boolean>>;
  editedBytes: Uint8Array | null;
  fileName: string;
  runtime: ScientPdfRuntime | null;
  resolveMessage: MessageResolver;
}) {
  return async () => {
    if (saveCopyPendingRef.current || (presentedSource === null && editedBytes === null)) return;
    const bundle = presentedSource;
    saveCopyPendingRef.current = true;
    setSavingCopy(true);
    try {
      // The served file lacks what was typed into its form fields.
      if (runtime && runtime.document.annotationStorage.size > 0) {
        announcePdfSaveCopyResult(
          await saveEditedPdfCopy(await runtime.document.saveDocument(), fileName),
          resolveMessage,
        );
      } else if (editedBytes) {
        announcePdfSaveCopyResult(await saveEditedPdfCopy(editedBytes, fileName), resolveMessage);
      } else if (bundle) {
        const result = await observePdfCopy(EnvironmentId.make(bundle.source.authority), () =>
          props.actions.saveCopy(bundle.source, bundle.resolved),
        );
        const presentation = announcePdfSaveCopyResult(result, resolveMessage);
        if (presentation.refreshSource) bundle.resolved.refresh();
      }
    } catch {
      toastManager.add(
        editedBytes
          ? { type: "error", title: resolveMessage(msg("The PDF copy could not be saved")) }
          : {
              type: "error",
              title: resolveMessage(msg("The PDF could not be saved")),
              description: resolveMessage(msg("Try again or choose another location.")),
            },
      );
    } finally {
      saveCopyPendingRef.current = false;
      setSavingCopy(false);
    }
  };
}
