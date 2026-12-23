import { Schema } from "effect";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useEffectEvent } from "react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import type { MessageResolver } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { registerRenameParticipant } from "~/scient/markdownEditor/persistence/renameOpenDocument";
import { editorCompositions } from "../editorFlush/editorComposition";
import { Button } from "~/components/ui/button";
import { namedClipboardTarget, writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { attachShortcutHost } from "../keyboard/host";
import type { FileCitation, LocalApi } from "@t3tools/contracts";
import { MarkdownCitationActions } from "./MarkdownCitationActions";
import type { MarkdownCitationSource, MarkdownCiteHandler } from "./markdownCitation";
import { MarkdownResults, type MarkdownResultsHandle } from "../results/MarkdownResults";

import { ScientMarkdownDocument } from "./ScientMarkdownDocument";
import { showScientMarkdownFootnoteContextMenu } from "./footnoteContextMenu";
import {
  showScientMarkdownLinkContextMenu,
  type ScientMarkdownLinkCopyRequest,
  type ScientMarkdownLinkKind,
} from "./linkContextMenu";
import type { ScientMarkdownLinkOpenHandler } from "./linkOpen";
import type { ScientMarkdownImageSourceResolver } from "./nodes";
import type { ScientMarkdownBlockAction } from "./prosemirror/blocks";
import {
  MarkdownLedgerCancelledError,
  type MarkdownLedgerParser,
} from "./parsing/markdownLedgerWorker";
import type { ScientMarkdownProjection } from "./prosemirror/projection";
import {
  prepareScientMarkdownProjection,
  SYNC_FULL_PARSE_LENGTH,
  type ScientMarkdownPendingWriteback,
  type ScientUserSourceChange,
} from "./prosemirror/session";
import {
  ScientMarkdownEditorView,
  ScientMarkdownImageUploadLostError,
  type ScientMarkdownPendingImageUpload,
  type ScientMarkdownUploadedImage,
  type ScientMarkdownEditorViewOptions,
} from "./prosemirror/view";
import { showScientRichFenceContextMenu } from "./richFenceContextMenu";
import {
  SCIENT_MARKDOWN_COMMAND_SHORTCUTS,
  matchesScientMarkdownShortcut,
  type ScientMarkdownShortcutId,
} from "./shortcuts";
import { showScientMarkdownTableContextMenu } from "./tableContextMenu";
import { ScientMarkdownControls } from "./ui/ScientMarkdownControls";
import { ScientMarkdownFooter } from "./ui/ScientMarkdownFooter";
import { useFinalUnmount } from "./useFinalUnmount";
import {
  documentIdentity,
  type MarkdownPersistenceLease,
} from "./persistence/markdownPersistenceRegistry";
import type { ScientMarkdownWikiLinkCandidate } from "./wikiLinkPicker";
import {
  markdownViewIsActive,
  useMarkdownViewActive,
  type MarkdownViewBinding,
} from "./host/MarkdownPairedViews";
import { MarkdownRenderedOpeningNotice } from "./host/MarkdownViewSwitchNotice";
import {
  narrowRenderedPatches,
  renderedEditHistoryOptions,
  renderedViewHistory,
} from "./host/renderedHistory";
import { createRichCatchUp, type RichCatchUp } from "./host/richCatchUp";
import { registerRichExternalProjection } from "./host/richExternalProjection";
import {
  registerRenderedEditor,
  uploadedImagePlacement,
  type UploadedImagePlacement,
} from "./host/uploadedImagePlacement";
import { richViewParticipant } from "./host/richViewParticipant";
import { leaseSharesHistory } from "./host/sharedHistoryLease";
import { useDocumentQuoteTarget } from "../annotations/documentQuoteTargets";
import { markdownQuote } from "../annotations/quoteFormat";
import type { LibraryCitationCandidate } from "../sources/libraryCitations";
import type { ScientMarkdownCitationOpenRequest } from "./prosemirror/citationOpenRequest";
import { useFormattingRowVisible } from "../writing/formattingRowPreference";

const EMPTY_LIBRARY_CITATIONS: ReadonlyArray<LibraryCitationCandidate> = [];

/** Opens one of the editor's menus as a native menu; null without the desktop bridge. */
async function showNativeMenu<A, R>(
  show: (arg: A, open: LocalApi["contextMenu"]["show"], m: MessageResolver) => Promise<R>,
  arg: A,
  m: MessageResolver,
): Promise<R | null> {
  const api = readLocalApi();
  if (!api) return null;
  return show(arg, (items, position) => api.contextMenu.show(items, position), m);
}

const CHROME_BLOCK_SHORTCUTS = [
  ["moveBlockUp", "move-up"],
  ["moveBlockDown", "move-down"],
  ["duplicateBlock", "duplicate"],
] as const satisfies ReadonlyArray<readonly [ScientMarkdownShortcutId, ScientMarkdownBlockAction]>;

// A task checkbox sits inside the editable document but edits no text, like a button.
function targetOwnsTextEditing(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !target.matches("input[type='checkbox']") &&
    target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") !==
      null
  );
}

export interface ScientMarkdownWorkspaceSurfaceProps {
  readonly citationSource?: MarkdownCitationSource;
  readonly onCite?: MarkdownCiteHandler;
  readonly citationReveal?: FileCitation | undefined;
  readonly citationRevealId?: number | undefined;
  readonly persistence: MarkdownPersistenceLease;
  readonly ariaLabel: string;
  readonly resolvedTheme?: "light" | "dark";
  /** Resource availability key; changes invalidate missing asset/link presentation. */
  readonly workspaceResourceIndexKey?: string;
  readonly onLocalHeadingOpened?: () => void;
  readonly onOpenWikiLink?: ScientMarkdownLinkOpenHandler;
  readonly onOpenLink?: ScientMarkdownLinkOpenHandler;
  readonly resolveLinkFullPath?: (kind: ScientMarkdownLinkKind, target: string) => string | null;
  readonly onCopyLink?: (request: ScientMarkdownLinkCopyRequest, anchor: HTMLElement) => void;
  readonly resolveImageSource?: ScientMarkdownImageSourceResolver;
  readonly imageOptions?: ScientMarkdownEditorViewOptions["imageOptions"];
  readonly onOpenSourceLine?: (line: number) => void;
  readonly uploadImage?: (file: File) => Promise<ScientMarkdownUploadedImage>;
  /**
   * `placement` is given for an image that uploaded but lost its place (its text changed, or its
   * view was taken down or closed): insert it into this document's shown Rendered view, or copy it.
   */
  readonly onImageUploadFailure?: (error: unknown, placement?: UploadedImagePlacement) => void;
  readonly wikiLinkTargetExists?: (target: string) => boolean | null;
  /** Library sources offered after `[@`. */
  readonly libraryCitations?: ReadonlyArray<LibraryCitationCandidate>;
  readonly onOpenCitation?: (request: ScientMarkdownCitationOpenRequest) => boolean;
  readonly wikiLinkCandidates?: ReadonlyArray<ScientMarkdownWikiLinkCandidate>;
  readonly recentWikiLinkPaths?: ReadonlyArray<string>;
  readonly onWikiLinkSelected?: (path: string) => void;
  /** File-level actions for the editor's More actions menu. */
  readonly documentActions?: ReactNode;
  /** Set when this view is paired with Source; only the active view takes input. */
  readonly viewBinding?: MarkdownViewBinding;
  /** Whole parses of long texts, when opening and catching up. The shared worker by default. */
  readonly ledgerParser?: MarkdownLedgerParser;
}

const isUploadLost = Schema.is(ScientMarkdownImageUploadLostError);

/**
 * Projects the shared file session into one always-editable rich document.
 * The rendered view is the editor: clicking into it edits it. The editing
 * controls stay collapsed until the reader opens them or starts typing.
 */
export function ScientMarkdownWorkspaceSurface(props: ScientMarkdownWorkspaceSurfaceProps) {
  return <ScientMarkdownWorkspaceOpening key={documentIdentity(props.persistence)} {...props} />;
}

/** The text the editor opens with, and the projection already built for it, if any. */
interface ScientMarkdownOpening {
  readonly source: string;
  readonly editVersion: number;
  readonly projection?: ScientMarkdownProjection;
}

/**
 * Builds the editor once its first projection is ready. Opened while hidden, or shown with a long
 * text, it parses off the main thread; hidden, what Source typed meanwhile is caught up when it
 * is asked for, and shown, an outside change during the parse starts it again on the new text.
 */
function ScientMarkdownWorkspaceOpening(props: ScientMarkdownWorkspaceSurfaceProps) {
  const { persistence, viewBinding, ledgerParser } = props;
  const [opening, setOpening] = useState<
    ScientMarkdownOpening | { readonly refused: unknown } | null
  >(() => {
    const snapshot = persistence.getSnapshot();
    const atOnce = { source: snapshot.draftSource, editVersion: snapshot.editVersion };
    if (viewBinding === undefined) return atOnce;
    if (!markdownViewIsActive(viewBinding)) return null;
    // A shown paired view with a text too long to parse at once opens from a parse off the main
    // thread, with a notice and a way to Source; an unpaired view always opens at once.
    return snapshot.draftSource.length <= SYNC_FULL_PARSE_LENGTH ? atOnce : null;
  });
  // The text being parsed: a newer one replaces it while shown.
  const [parsing, setParsing] = useState(() => persistence.getSnapshot());
  const viewActive = useMarkdownViewActive(viewBinding);
  const opened = opening !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- builds the rich view's first projection off the main thread
  useEffect(() => {
    if (opened) return;
    const snapshot = parsing;
    const controller = new AbortController();
    const outdated = () =>
      markdownViewIsActive(viewBinding) &&
      persistence.getSnapshot().draftSource !== snapshot.draftSource;
    const again = () => {
      controller.abort();
      setParsing(persistence.getSnapshot());
    };
    const unsubscribe = persistence.subscribe(() => {
      if (!controller.signal.aborted && outdated()) again();
    });
    prepareScientMarkdownProjection(snapshot.draftSource, {
      signal: controller.signal,
      ...(ledgerParser ? { ledgerParser } : {}),
    }).then(
      (projection) => {
        if (controller.signal.aborted) return;
        if (outdated()) again();
        else
          setOpening({
            source: snapshot.draftSource,
            editVersion: snapshot.editVersion,
            projection,
          });
      },
      (error: unknown) => {
        if (controller.signal.aborted || error instanceof MarkdownLedgerCancelledError) return;
        setOpening({ refused: error });
      },
    );
    return () => {
      unsubscribe();
      controller.abort();
    };
  }, [opened, persistence, viewBinding, ledgerParser, parsing]);
  if (opening === null)
    return viewActive && viewBinding !== undefined ? (
      <MarkdownRenderedOpeningNotice viewSwitch={viewBinding.viewSwitch} />
    ) : null;
  // The pane's boundary hands a refused text to the view switch, as a refusal while building.
  if ("refused" in opening) throw opening.refused;
  return <ScientMarkdownWorkspaceSurfaceOwner {...props} opening={opening} />;
}

function ScientMarkdownWorkspaceSurfaceOwner(
  props: ScientMarkdownWorkspaceSurfaceProps & { readonly opening: ScientMarkdownOpening },
) {
  const gt = useGT();
  const m = useMessages();
  // The editor outlives renders; it reads the current resolver when it draws a label.
  const readMessages = useStableCallback(() => m);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const bindingsRef = useRef(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps bindingsRef holding the latest props for imperative callbacks
  useLayoutEffect(() => {
    bindingsRef.current = props;
  });
  const previousThemeRef = useRef(props.resolvedTheme);
  const previousWorkspaceResourceIndexKeyRef = useRef(props.workspaceResourceIndexKey);

  const [chromeExpanded, setChromeExpanded] = useFormattingRowVisible();
  const [pendingEditorOwner] = useState(() => ({}));
  const retainedInput = useSyncExternalStore(
    props.persistence.subscribe,
    props.persistence.getPendingInput,
  );
  const canEditPendingInput = useSyncExternalStore(props.persistence.subscribe, () =>
    props.persistence.canEditPendingInput(pendingEditorOwner),
  );
  // Only the surface that claims retained input restores it (below); two
  // surfaces mounting together may both see it unowned during render.
  const [pendingWriteback, setPendingWriteback] = useState<ScientMarkdownPendingWriteback | null>(
    null,
  );
  const controllerRef = useRef<ScientMarkdownEditorView | null>(null);
  const shortcutHost = useRef<HTMLDivElement>(null);
  const activeViewRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the mounted view in activeViewRef for persistence callbacks
  useLayoutEffect(() => {
    activeViewRef.current = true;
    return () => {
      activeViewRef.current = false;
    };
  }, []);
  const persistenceSnapshot = useSyncExternalStore(
    props.persistence.subscribe,
    props.persistence.getSnapshot,
  );
  const appliedVersionRef = useRef(props.opening.editVersion);
  /** The accepted version the view shows, and where every path that shows one records it. */
  const readShownVersion = useStableCallback(() => appliedVersionRef.current);
  const recordShownVersion = useStableCallback((version: number) => {
    appliedVersionRef.current = version;
  });
  // Paired: brings the view to the document after changes it did not make, without a whole parse
  // on the main thread.
  const catchUpRef = useRef<RichCatchUp | null>(null);
  // Rendered cannot show the document's text: thrown to the pane, which hands it to Source.
  const [handedOff, setHandedOff] = useState<{ readonly error: unknown } | null>(null);
  // A dormant paired view neither follows edits nor originates them; it is caught up when it
  // becomes active again.
  const viewActive = useMarkdownViewActive(props.viewBinding);
  const isViewActive = () => markdownViewIsActive(bindingsRef.current.viewBinding);
  const onWritebackRefusal = useStableCallback((pending: ScientMarkdownPendingWriteback | null) => {
    const accepted = bindingsRef.current.persistence.retainPendingInput(
      pending ? { message: pending.message, payload: pending } : null,
      pendingEditorOwner,
    );
    if (accepted && activeViewRef.current) setPendingWriteback(pending);
  });
  const onUserSourceChange = useStableCallback(
    (source: string, _intent: unknown, change: ScientUserSourceChange) => {
      // A late callback in a dormant view (an upload, a nested field) cannot write; the view is
      // brought back to the accepted source when it becomes active.
      if (!activeViewRef.current || !isViewActive()) return;
      const lease = bindingsRef.current.persistence;
      const basedOnVersion = readShownVersion();
      let accepted: boolean;
      const sharesHistory = leaseSharesHistory(lease);
      if (sharesHistory && lease.getSnapshot().draftSource === change.basedOnSource) {
        // The exact edit, recorded as Rendered's in the document's one history.
        const patches = narrowRenderedPatches(change.basedOnSource, change.patches);
        accepted = lease.applyEdit({
          basedOnVersion,
          patches,
          ...renderedEditHistoryOptions(change, patches),
        }).accepted;
        if (accepted && change.historyIntent?.close === true) lease.closeHistoryGroup();
      } else if (sharesHistory && bindingsRef.current.viewBinding !== undefined) {
        // Paired, the view showed older text: refused, never a whole replacement of the document.
        accepted = false;
      } else {
        accepted = lease.change(source, basedOnVersion, { origin: "rendered" });
      }
      const snapshot = lease.getSnapshot();
      const controller = controllerRef.current;
      const catchUp = catchUpRef.current;
      if (catchUp !== null && controller?.session.session.draftSource !== snapshot.draftSource) {
        // Refused: the view goes back to the document once the originating ProseMirror dispatch
        // has finished, with a whole parse off the main thread if it takes one.
        queueMicrotask(() => {
          const current = controllerRef.current;
          if (current?.view) current.view.updateState(current.session.state);
          catchUp.synchronize();
        });
        return;
      }
      recordShownVersion(snapshot.editVersion);
      controller?.synchronizePersistence(snapshot);
      if (!accepted)
        queueMicrotask(() => {
          // The originating ProseMirror dispatch finishes after this callback.
          // Re-apply current truth after that dispatch if this view was stale.
          const current = controllerRef.current;
          if (current?.view) current.view.updateState(current.session.state);
        });
    },
  );
  const readBindings = useStableCallback(() => bindingsRef.current);
  const selectImage = useStableCallback(() => imageInputRef.current?.click());
  const resultsRef = useRef<MarkdownResultsHandle | null>(null);
  const registerResults = useStableCallback((handle: MarkdownResultsHandle) => {
    resultsRef.current = handle;
    return () => {
      if (resultsRef.current === handle) resultsRef.current = null;
    };
  });
  const openResult = useStableCallback((href: string, anchor: HTMLElement, position?: number) =>
    resultsRef.current?.openCard(href, anchor, position),
  );
  const selectResult = useStableCallback(() => resultsRef.current?.openPicker());
  const readController = useStableCallback(() => controllerRef.current);
  const isShown = useStableCallback(() => activeViewRef.current && isViewActive());
  // Not while catching up: the view shows another text than the document.
  const takesInput = useStableCallback(() => isShown() && catchUpRef.current?.isBehind() !== true);
  const editable = useStableCallback(() => {
    const lease = bindingsRef.current.persistence;
    return (
      !lease.getSnapshot().editingBlocked &&
      lease.canEditPendingInput(pendingEditorOwner) &&
      catchUpRef.current?.isBehind() !== true
    );
  });
  // A step Rendered cannot show goes to Source, which takes it if nothing changed meanwhile.
  const handOffHistoryStep = useStableCallback(
    (direction: "undo" | "redo", basedOnVersion: number) => {
      bindingsRef.current.viewBinding?.viewSwitch.request("source", {
        historyStep: { direction, basedOnVersion },
      });
    },
  );
  // Paired with Source: one undo history for the document, whichever view edits it.
  const [sharedHistory] = useState(() =>
    props.viewBinding && leaseSharesHistory(props.persistence)
      ? renderedViewHistory({
          controller: readController,
          persistence: () => readBindings().persistence,
          isActive: takesInput,
          onShown: recordShownVersion,
          handOff: handOffHistoryStep,
        })
      : null,
  );
  const [controller] = useState(
    () =>
      new ScientMarkdownEditorView({
        messages: readMessages,
        source: props.opening.source,
        ...(props.opening.projection ? { projection: props.opening.projection } : {}),
        ...(props.ledgerParser ? { ledgerParser: props.ledgerParser } : {}),
        revision: persistenceSnapshot.baselineRevision,
        authoritativeSource: persistenceSnapshot.baselineSource,
        mode: "write",
        onWritebackRefusal: onWritebackRefusal,
        ariaLabel: props.ariaLabel,
        resolveTheme: () =>
          readBindings().resolvedTheme ??
          (document.documentElement.classList.contains("dark") ? "dark" : "light"),
        onLocalHeadingOpened: () => readBindings().onLocalHeadingOpened?.(),
        onOpenWikiLink: (target, anchor) => readBindings().onOpenWikiLink?.(target, anchor),
        onOpenLink: (target, anchor) => readBindings().onOpenLink?.(target, anchor),
        ...(props.resolveLinkFullPath
          ? {
              resolveLinkFullPath: (kind: ScientMarkdownLinkKind, target: string) =>
                readBindings().resolveLinkFullPath?.(kind, target) ?? null,
            }
          : {}),
        ...(props.onCopyLink
          ? {
              onCopyLink: (request: ScientMarkdownLinkCopyRequest, anchor: HTMLElement) =>
                readBindings().onCopyLink?.(request, anchor),
            }
          : {}),
        ...(props.resolveImageSource
          ? {
              resolveImageSource: (...args) => readBindings().resolveImageSource?.(...args) ?? null,
            }
          : {}),
        ...(props.onOpenSourceLine
          ? { onOpenSourceLine: (line: number) => readBindings().onOpenSourceLine?.(line) }
          : {}),
        imageOptions: {
          resolveImageActions: (source) =>
            readBindings().imageOptions?.resolveImageActions?.(source) ?? [],
          showImageContextMenu: async (items, position) => {
            const show = readBindings().imageOptions?.showImageContextMenu;
            if (show) return show(items, position);
            const api = readLocalApi();
            return api ? api.contextMenu.show([...items], position) : null;
          },
          onImageError: (error) => readBindings().imageOptions?.onImageError?.(error),
        },
        ...(props.uploadImage
          ? {
              uploadImage: async (file: File) => {
                const upload = readBindings().uploadImage;
                if (!upload) throw new Error("Image upload is not available in this file surface.");
                return upload(file);
              },
              onImageUploadFailure: (error: unknown) =>
                readBindings().onImageUploadFailure?.(
                  error,
                  isUploadLost(error)
                    ? uploadedImagePlacement(
                        documentIdentity(readBindings().persistence),
                        error.uploaded,
                      )
                    : undefined,
                ),
              // Shown above both views while Rendered is hidden, with Cancel.
              onImageUploadsChange: (uploads: ReadonlyArray<ScientMarkdownPendingImageUpload>) =>
                readBindings().viewBinding?.reportUploads(uploads, (id) => {
                  readController()?.cancelImageUpload(id);
                }),
              selectImage,
            }
          : {}),
        wikiLinkTargetExists: (target) => readBindings().wikiLinkTargetExists?.(target) ?? null,
        onOpenCitation: (request) => readBindings().onOpenCitation?.(request) ?? false,
        ...(props.citationSource
          ? {
              onOpenResult: openResult,
              selectResult,
            }
          : {}),
        showLinkContextMenu: (request) =>
          showNativeMenu(showScientMarkdownLinkContextMenu, request, readMessages()),
        showFootnoteContextMenu: (request) =>
          showNativeMenu(showScientMarkdownFootnoteContextMenu, request, readMessages()),
        showRichFenceContextMenu: (position) =>
          showNativeMenu(showScientRichFenceContextMenu, position, readMessages()),
        showTableContextMenu: (position) =>
          showNativeMenu(showScientMarkdownTableContextMenu, position, readMessages()),
        onUserSourceChange: onUserSourceChange,
        ...(sharedHistory ? { history: sharedHistory } : {}),
      }),
  );
  // Whether the writer was in the view when it started waiting for a parse.
  const [updating, setUpdating] = useState(false);
  const focusedBeforeCatchUpRef = useRef(false);
  const onCatchUpBehind = useStableCallback((behind: boolean) => {
    setUpdating(behind);
    if (behind) focusedBeforeCatchUpRef.current = controller.view?.hasFocus() ?? false;
    // Read-only while behind; the host's own mode updates keep it so (`editable`).
    controller.setMode(editable() ? "write" : "read", { focus: false });
    if (behind || !focusedBeforeCatchUpRef.current) return;
    focusedBeforeCatchUpRef.current = false;
    // Back where the writer was, unless they went elsewhere meanwhile.
    // The document's own window: a popped-out thread is drawn into another one.
    const { activeElement, body } = controller.view?.dom.ownerDocument ?? document;
    if (activeElement === null || activeElement === body) controller.focus();
  });
  const handOffToSource = useStableCallback((error: unknown) => setHandedOff({ error }));
  const [catchUp] = useState(() =>
    props.viewBinding
      ? createRichCatchUp({
          controller,
          persistence: () => readBindings().persistence,
          shownVersion: readShownVersion,
          onShown: recordShownVersion,
          isActive: isShown,
          handOff: handOffToSource,
          onBehindChange: onCatchUpBehind,
        })
      : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps controllerRef pointing at the current editor controller
  useLayoutEffect(() => {
    controllerRef.current = controller;
    catchUpRef.current = catchUp;
  });
  useDocumentQuoteTarget(
    props.citationSource && viewActive
      ? {
          environmentId: props.citationSource.environmentId,
          root: props.citationSource.cwd,
          label: props.citationSource.path.split("/").at(-1) ?? props.citationSource.path,
          element: () => controller.view?.dom ?? null,
          insert: (quote) => controller.insertQuotation(markdownQuote(quote)),
        }
      : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the loaded Library to the imperative editor controller
  useLayoutEffect(() => {
    controller.setLibraryCitations(props.libraryCitations ?? EMPTY_LIBRARY_CITATIONS);
  }, [controller, props.libraryCitations]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers an external-projection handler on the persistence lease until unmount
  useLayoutEffect(
    () =>
      viewActive
        ? registerRichExternalProjection(
            controller,
            props.persistence,
            recordShownVersion,
            catchUp ? handOffToSource : undefined,
            sharedHistory?.holdsOutsideChange,
          )
        : undefined,
    [
      controller,
      props.persistence,
      viewActive,
      catchUp,
      handOffToSource,
      recordShownVersion,
      sharedHistory,
    ],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a dormant view stops catching up; it is prepared when it is shown again
  useEffect(() => {
    if (!viewActive) catchUp?.stop();
  }, [catchUp, viewActive]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this rich view with the document's view switch until unmount
  useEffect(() => {
    const binding = props.viewBinding;
    if (!binding) return;
    // A switch deferred by a composition (here or in a nested field) runs once it has settled.
    const unsubscribe = controller.onCompositionSettled(() =>
      binding.viewSwitch.compositionEnded(),
    );
    const unregister = binding.viewSwitch.register(
      "rendered",
      richViewParticipant({
        controller,
        persistence: () => bindingsRef.current.persistence,
        shownVersion: readShownVersion,
        onShown: recordShownVersion,
        canEdit: editable,
      }),
    );
    return () => {
      unregister();
      unsubscribe();
    };
  }, [controller, props.viewBinding, editable, readShownVersion, recordShownVersion]);

  // A lost upload of this document, even one from a closed view, can go in here.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lists this editor under its document until unmount
  useEffect(
    () => registerRenderedEditor(documentIdentity(props.persistence), controller),
    [controller, props.persistence],
  );

  // An in-place rename waits while an input method is composing here.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this document as a rename participant until unmount
  useEffect(
    () =>
      registerRenameParticipant(documentIdentity(props.persistence), {
        readyToMove: () => !controller.isComposing(),
      }),
    [controller, props.persistence],
  );
  // A folder flush names this file while an input method is composing here.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this editor's composition state with the editorCompositions registry until unmount
  useEffect(
    () =>
      editorCompositions.register(
        () => props.persistence.target,
        () => controller.isComposing(),
      ),
    [controller, props.persistence],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the aria label onto the editor controller's DOM surface
  useEffect(() => controller.setAriaLabel(props.ariaLabel), [controller, props.ariaLabel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the editor controller's appearance presentation when the resolved theme changes
  useEffect(() => {
    if (previousThemeRef.current !== props.resolvedTheme) {
      previousThemeRef.current = props.resolvedTheme;
      controller.refreshExternalPresentation("appearance");
    }
  }, [controller, props.resolvedTheme]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the editor controller's external presentation when the workspace resource index changes
  useEffect(() => {
    if (previousWorkspaceResourceIndexKeyRef.current !== props.workspaceResourceIndexKey) {
      previousWorkspaceResourceIndexKeyRef.current = props.workspaceResourceIndexKey;
      controller.refreshExternalPresentation("workspace");
    }
  }, [controller, props.workspaceResourceIndexKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the persistence lease and releases the pending-input claim on cleanup
  useLayoutEffect(() => {
    const synchronize = () => {
      const lease = props.persistence;
      const input = lease.getPendingInput();
      const canEdit = lease.canEditPendingInput(pendingEditorOwner);
      if (input && canEdit && lease.claimPendingInput(pendingEditorOwner)) {
        const pending = input.payload as ScientMarkdownPendingWriteback;
        if (controller.session.pendingWriteback !== pending) {
          // It was refused on the accepted text, which this view (dormant, or still catching up)
          // may not show yet. The document takes no other edit while it is held.
          const accepted = lease.getSnapshot();
          controller.restorePendingWriteback(pending, accepted);
          recordShownVersion(accepted.editVersion);
          catchUpRef.current?.synchronize();
        }
        if (activeViewRef.current) setPendingWriteback(pending);
      } else if (activeViewRef.current) setPendingWriteback(null);
      const snapshot = lease.getSnapshot();
      // Read-only also while the view catches up with the document.
      controller.setMode(
        snapshot.editingBlocked || !canEdit || catchUpRef.current?.isBehind() === true
          ? "read"
          : "write",
      );
    };
    // Ownership changes take effect synchronously, before another DOM input can dispatch.
    const unsubscribe = props.persistence.subscribe(synchronize);
    synchronize();
    return () => {
      unsubscribe();
      props.persistence.releasePendingInputClaim(pendingEditorOwner);
    };
  }, [controller, props.persistence, pendingEditorOwner, recordShownVersion]);

  const synchronizeEditorPersistence = useEffectEvent((..._changes: readonly unknown[]) => {
    if (!isViewActive()) return;
    controller.setMode(editable() ? "write" : "read");
    if (catchUp !== null) return catchUp.synchronize();
    const snapshot = props.persistence.getSnapshot();
    recordShownVersion(snapshot.editVersion);
    controller.synchronizePersistence(snapshot);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the persistence lease's pending-input snapshot in step with the editor controller
  useEffect(
    () =>
      synchronizeEditorPersistence(
        controller,
        props.persistence,
        persistenceSnapshot,
        canEditPendingInput,
        pendingEditorOwner,
      ),
    [controller, props.persistence, persistenceSnapshot, canEditPendingInput, pendingEditorOwner],
  );

  useFinalUnmount(() => {
    // Persistence outlives this view. Unmount must never flush or unblock it.
    // Finished uploads still waiting are reported as lost (with Insert); the list above goes.
    sharedHistory?.dispose();
    catchUp?.dispose();
    controller.destroy();
    controllerRef.current = null;
    readBindings().viewBinding?.reportUploads([], () => {});
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this surface with the DOM shortcut host and detaches on unmount
  useEffect(() => {
    const host = shortcutHost.current;
    return host
      ? attachShortcutHost(host, "markdown", {
          native: (event, command) =>
            targetOwnsTextEditing(event.target) &&
            command !== "markdown.find" &&
            command !== "markdown.link",
          execute: (command, event) => {
            if (command === "markdown.find") {
              controller.requestFind(
                event.target instanceof HTMLElement && targetOwnsTextEditing(event.target)
                  ? event.target
                  : null,
              );
              return true;
            }
            if (targetOwnsTextEditing(event.target)) return true;
            return controller.executeKeyboardCommand(command);
          },
          accepts: (event) =>
            !(
              event.target instanceof Element &&
              event.target.closest("[data-keybinding-capture]:not([data-document-shortcut-host])")
            ),
        })
      : undefined;
  }, [controller]);
  if (handedOff !== null) throw handedOff.error;
  return (
    <div
      ref={shortcutHost}
      data-document-shortcut-host=""
      className="scient-markdown-workspace"
      data-keybinding-capture=""
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return;
        if (matchesScientMarkdownShortcut(event, "find")) {
          // Find spans the rendered document even when a nested math/code
          // source field or a portaled control currently owns text focus.
          event.preventDefault();
          event.stopPropagation();
          const returnFocus =
            event.target instanceof HTMLElement &&
            event.target !== controller.view?.dom &&
            targetOwnsTextEditing(event.target)
              ? event.target
              : null;
          controller.requestFind(returnFocus);
          return;
        }
        if (matchesScientMarkdownShortcut(event, "link")) {
          event.preventDefault();
          event.stopPropagation();
          // Nested source fields own text editing and must not mutate the
          // outer document, but the app palette must not claim their Mod-K.
          if (!targetOwnsTextEditing(event.target)) controller.requestLinkEdit();
          return;
        }
        // ProseMirror and nested source/input editors own their direct text
        // commands. This fallback is only for non-text Markdown chrome whose
        // focus would otherwise strand document shortcuts on a button/menu.
        if (targetOwnsTextEditing(event.target)) return;
        if (matchesScientMarkdownShortcut(event, "selectAll")) {
          event.preventDefault();
          event.stopPropagation();
          controller.selectAll();
          return;
        }
        for (const [shortcutId, command] of SCIENT_MARKDOWN_COMMAND_SHORTCUTS) {
          if (!matchesScientMarkdownShortcut(event, shortcutId)) continue;
          event.preventDefault();
          event.stopPropagation();
          controller.execute(command);
          return;
        }
        for (const [shortcutId, action] of CHROME_BLOCK_SHORTCUTS) {
          if (!matchesScientMarkdownShortcut(event, shortcutId)) continue;
          event.preventDefault();
          event.stopPropagation();
          controller.executeBlock(action);
          return;
        }
      }}
    >
      {props.uploadImage ? (
        <input
          ref={imageInputRef}
          className="hidden"
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
          aria-label={gt`Choose image for Markdown document`}
          multiple
          onChange={(event) => {
            [...(event.currentTarget.files ?? [])].forEach((file) =>
              controller.uploadImageFile(file),
            );
            event.currentTarget.value = "";
          }}
        />
      ) : null}
      <div className="scient-markdown-rich-pane">
        <ScientMarkdownControls
          controller={controller}
          expanded={chromeExpanded}
          onExpandedChange={setChromeExpanded}
          {...(props.wikiLinkCandidates ? { wikiLinkCandidates: props.wikiLinkCandidates } : {})}
          {...(props.recentWikiLinkPaths ? { recentWikiLinkPaths: props.recentWikiLinkPaths } : {})}
          {...(props.onWikiLinkSelected ? { onWikiLinkSelected: props.onWikiLinkSelected } : {})}
          documentActions={props.documentActions}
        />
        {props.citationSource ? (
          <MarkdownResults
            controller={controller}
            environmentId={props.citationSource.environmentId}
            cwd={props.citationSource.cwd}
            documentPath={props.citationSource.path}
            register={registerResults}
          />
        ) : null}
        <ScientMarkdownDocument
          mode={
            updating || persistenceSnapshot.editingBlocked || !canEditPendingInput
              ? "read"
              : "write"
          }
          controller={controller}
        />
        {retainedInput && !canEditPendingInput ? (
          <div role="status" className="px-3 py-2 text-sm">
            <T>
              This document has unfinished input in another open editor. Return there to correct or
              undo it before editing here.
            </T>
          </div>
        ) : null}
        {pendingWriteback && canEditPendingInput ? (
          <div role="status" className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
            <span>
              <T>
                <Var>{pendingWriteback.message}</Var> Your input remains open here. Correct it or
                undo the change. It is not saved or protected against an app restart.
              </T>
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => controller.executeKeyboardCommand("markdown.undo")}
            >
              <T context="button, undoes the last change">Undo</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                void writeTextToClipboard(
                  JSON.stringify(pendingWriteback.document.toJSON(), null, 2),
                  namedClipboardTarget("pending document input"),
                )
              }
            >
              <T>Copy recovery data</T>
            </Button>
          </div>
        ) : null}
        <ScientMarkdownFooter controller={controller} updating={updating} />
        {props.citationSource ? (
          <MarkdownCitationActions
            controller={controller}
            source={props.citationSource}
            onCite={props.onCite}
            reveal={props.citationReveal}
            revealId={props.citationRevealId}
          />
        ) : null}
      </div>
    </div>
  );
}
