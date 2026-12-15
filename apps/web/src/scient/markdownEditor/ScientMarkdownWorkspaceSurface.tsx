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
import type { ScientMarkdownPendingWriteback } from "./prosemirror/session";
import {
  ScientMarkdownEditorView,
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
  readonly onImageUploadFailure?: (error: unknown) => void;
  readonly wikiLinkTargetExists?: (target: string) => boolean | null;
  /** Library sources offered after `[@`. */
  readonly libraryCitations?: ReadonlyArray<LibraryCitationCandidate>;
  readonly onOpenCitation?: (request: ScientMarkdownCitationOpenRequest) => boolean;
  readonly wikiLinkCandidates?: ReadonlyArray<ScientMarkdownWikiLinkCandidate>;
  readonly recentWikiLinkPaths?: ReadonlyArray<string>;
  readonly onWikiLinkSelected?: (path: string) => void;
  /** File-level actions for the editor's More actions menu. */
  readonly documentActions?: ReactNode;
}

/**
 * Projects the shared file session into one always-editable rich document.
 * The rendered view is the editor: clicking into it edits it. The editing
 * controls stay collapsed until the reader opens them or starts typing.
 */
export function ScientMarkdownWorkspaceSurface(props: ScientMarkdownWorkspaceSurfaceProps) {
  return (
    <ScientMarkdownWorkspaceSurfaceOwner key={documentIdentity(props.persistence)} {...props} />
  );
}

function ScientMarkdownWorkspaceSurfaceOwner(props: ScientMarkdownWorkspaceSurfaceProps) {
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
  const composingRef = useRef(false);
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
  const appliedVersionRef = useRef(persistenceSnapshot.editVersion);
  const onWritebackRefusal = useStableCallback((pending: ScientMarkdownPendingWriteback | null) => {
    const accepted = bindingsRef.current.persistence.retainPendingInput(
      pending ? { message: pending.message, payload: pending } : null,
      pendingEditorOwner,
    );
    if (accepted && activeViewRef.current) setPendingWriteback(pending);
  });
  const onUserSourceChange = useStableCallback((source: string) => {
    if (!activeViewRef.current) return;
    const lease = bindingsRef.current.persistence;
    const accepted = lease.change(source, appliedVersionRef.current);
    const snapshot = lease.getSnapshot();
    appliedVersionRef.current = snapshot.editVersion;
    controllerRef.current?.synchronizePersistence(snapshot);
    if (!accepted)
      queueMicrotask(() => {
        // The originating ProseMirror dispatch finishes after this callback.
        // Re-apply current truth after that dispatch if this view was stale.
        const controller = controllerRef.current;
        if (controller?.view) controller.view.updateState(controller.session.state);
      });
  });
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
  const [controller] = useState(
    () =>
      new ScientMarkdownEditorView({
        messages: readMessages,
        source: persistenceSnapshot.draftSource,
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
                readBindings().onImageUploadFailure?.(error),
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
      }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps controllerRef pointing at the current editor controller
  useLayoutEffect(() => {
    controllerRef.current = controller;
  });
  useDocumentQuoteTarget(
    props.citationSource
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
      props.persistence.registerExternalProjection((update) => {
        if (composingRef.current) return "defer";
        const apply = controller.prepareExternalUpdate(update);
        if (apply === "defer") return "defer";
        if (!apply) return null;
        return () => {
          apply();
          appliedVersionRef.current = update.editVersion;
        };
      }),
    [controller, props.persistence],
  );

  // An in-place rename waits while an input method is composing here.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this document as a rename participant until unmount
  useEffect(
    () =>
      registerRenameParticipant(documentIdentity(props.persistence), {
        readyToMove: () => !composingRef.current && controller.view?.composing !== true,
      }),
    [controller, props.persistence],
  );
  // A folder flush names this file while an input method is composing here.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this editor's composition state with the editorCompositions registry until unmount
  useEffect(
    () =>
      editorCompositions.register(
        () => props.persistence.target,
        () => composingRef.current || controller.view?.composing === true,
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
        if (controller.session.pendingWriteback !== pending)
          controller.restorePendingWriteback(pending);
        if (activeViewRef.current) setPendingWriteback(pending);
      } else if (activeViewRef.current) setPendingWriteback(null);
      const snapshot = lease.getSnapshot();
      controller.setMode(snapshot.editingBlocked || !canEdit ? "read" : "write");
    };
    // Ownership changes take effect synchronously, before another DOM input can dispatch.
    const unsubscribe = props.persistence.subscribe(synchronize);
    synchronize();
    return () => {
      unsubscribe();
      props.persistence.releasePendingInputClaim(pendingEditorOwner);
    };
  }, [controller, props.persistence, pendingEditorOwner]);

  const synchronizeEditorPersistence = useEffectEvent((..._changes: readonly unknown[]) => {
    const snapshot = props.persistence.getSnapshot();
    appliedVersionRef.current = snapshot.editVersion;
    controller.setMode(
      snapshot.editingBlocked || !props.persistence.canEditPendingInput(pendingEditorOwner)
        ? "read"
        : "write",
    );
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
    controller.destroy();
    controllerRef.current = null;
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
  return (
    <div
      ref={shortcutHost}
      data-document-shortcut-host=""
      className="scient-markdown-workspace"
      data-keybinding-capture=""
      onCompositionStartCapture={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
        queueMicrotask(() => props.persistence.resumeExternalUpdates());
      }}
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
          mode={persistenceSnapshot.editingBlocked || !canEditPendingInput ? "read" : "write"}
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
        <ScientMarkdownFooter controller={controller} />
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
