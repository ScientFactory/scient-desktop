import { useAtomValue } from "@effect/atom-react";
import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import {
  type MouseEvent,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { resolveShortcutCommand, type ShortcutMatchContext } from "~/keybindings";
import {
  captureAssistantTextSelection,
  assistantCitationSourceRects,
  withCiteClick,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { isEditableFocused } from "~/lib/editableFocus";
import {
  intersectSelectionRects,
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
  selectionClipRects,
} from "~/lib/selectionActions";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { CitationActionBar, type FileSelectionActions } from "~/scient/chat/CitationActionBar";
import { SideChatCitationContext, type CitationDestination } from "~/scient/chat/sideChatCitation";
import { usePortalContainer } from "../ui/portal-container";
import { BackgroundThreadContext, HiddenThreadContext } from "./backgroundThread";

export function SelectionCitationToolbar<T extends { readonly text: string }>({
  viewport,
  isWorking,
  capture,
  onCite,
  allowPreventedSelectionStart,
  editorHandlesTab, // SCIENT-FORK: editable Word pages give Tab to the editor.
  subscribeSelection,
  getShortcutContext,
  selectionOwnerId,
  preserveSelection = false,
  readFromHere,
  fileActions,
  container,
}: {
  isWorking?: boolean;
  fileActions?: FileSelectionActions | undefined;
  getShortcutContext?: ((target?: EventTarget | null) => ShortcutMatchContext) | undefined;
  viewport: HTMLElement | null;
  capture: () => {
    citation: T;
    sourceAnchor: AssistantCitationSourceAnchor & { range: Range };
  } | null;
  onCite?:
    | ((
        citation: T,
        sourceAnchor: AssistantCitationSourceAnchor,
        destination: CitationDestination,
      ) => boolean)
    | undefined;
  /** Reads a reply aloud from the start of the selection, when the selection can be read. */
  readFromHere?:
    | ((
        citation: T,
        sourceAnchor: AssistantCitationSourceAnchor & { range: Range },
      ) => (() => void) | null)
    | undefined;
  allowPreventedSelectionStart?: (target: EventTarget | null) => boolean;
  editorHandlesTab?: (target: EventTarget | null) => boolean; // SCIENT-FORK
  subscribeSelection?: (changed: () => void) => () => void;
  selectionOwnerId?: string;
  preserveSelection?: boolean;
  /** Where the bar mounts, in place of the portal container: an editor's own stable host. */
  container?: HTMLElement | undefined;
}) {
  const [selection, setSelection] = useState<{
    citation: T;
    placement: Pick<
      Parameters<typeof resolveSelectionToolbarPosition>[0],
      "bounds" | "selection" | "anchorLeft" | "releaseX" | "touchClearance"
    >;
    sourceAnchor: AssistantCitationSourceAnchor & { range: Range };
  } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const setFileToolbar = fileActions?.setToolbar;
  const registerToolbar = (element: HTMLDivElement | null) => {
    toolbarRef.current = element;
    setFileToolbar?.(element);
  };

  const gt = useGT();
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const backgroundThread = use(BackgroundThreadContext);
  const sideChatOffered = use(SideChatCitationContext) !== null;
  const hiddenThread = use(HiddenThreadContext);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const toolbar = toolbarRef.current;
    if (!toolbar || event.isComposing || event.defaultPrevented) return;
    const citeButton = toolbar.querySelector<HTMLButtonElement>("[data-assistant-cite-action]");
    if (citeButton && !citeButton.disabled) {
      const context = getShortcutContext?.(event.target) ?? {
        editableFocus: isEditableFocused(event.target),
      };
      if (
        resolveShortcutCommand(event, keybindings, { context }) === "chat.citeSelection" &&
        // Screen readers can select reply text while focus stays in the composer.
        (!context.editableFocus ||
          (viewport !== null && captureAssistantTextSelection(viewport, view.getSelection())))
      ) {
        event.preventDefault();
        event.stopPropagation();
        citeButton.click();
        return;
      }
    }
    if (
      backgroundThread ||
      toolbar.contains(event.target as Node) ||
      event.key !== "Tab" ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return;
    }
    if (editorHandlesTab?.(event.target)) return; // SCIENT-FORK: includes replay after a collaboration turn.
    if (event.target instanceof Element && event.target.closest(".cm-editor") !== null) return;
    const action = toolbar.querySelector<HTMLButtonElement>("button:enabled");
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action.focus({ preventScroll: true });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and places it beside the selection before paint; its size follows the actions shown
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection) return;
    const viewport = { width: view.innerWidth, height: view.innerHeight };
    // Set before measuring: a narrow timeline wraps the actions, which changes the height, and
    // an earlier position near the right edge would wrap them sooner.
    toolbar.style.left = "0px";
    toolbar.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds: selection.placement.bounds, viewport })}px`;
    const position = resolveSelectionToolbarPosition({
      ...selection.placement,
      size: { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
      viewport,
    });
    toolbar.style.left = `${position.x}px`;
    toolbar.style.top = `${position.y}px`;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the working row can move the selection without a scroll or selectionchange
  useEffect(() => {
    if (!isWorking && toolbarRef.current) actionsRef.current?.refresh();
  }, [isWorking]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selectionchange and keydown to track text selections in the viewport
  useEffect(() => {
    if (!viewport) return;
    const clear = () => setSelection(null);
    const update = (releaseX: number | null, touchClearance: number) => {
      const captured = capture();
      if (!captured) {
        clear();
        return;
      }
      const rects = assistantCitationSourceRects(captured.sourceAnchor);
      const rect = captured.sourceAnchor.resolveRects
        ? rects.at(-1)
        : captured.sourceAnchor.range.getBoundingClientRect();
      if (!rect) {
        clear();
        return;
      }
      const viewportRect = viewport.getBoundingClientRect();
      if (!isSelectionRectVisible(rect, [viewportRect])) {
        clear();
        return;
      }
      // A selection can cross blocks with different clipping ancestors.
      const common = captured.sourceAnchor.range.commonAncestorContainer;
      const walker = view.document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
      let node = common.nodeType === Node.TEXT_NODE ? common : walker.nextNode();
      let visible =
        captured.sourceAnchor.resolveRects !== undefined &&
        rects.some((line) => isSelectionRectVisible(line, [viewportRect]));
      for (; node && !visible && !captured.sourceAnchor.resolveRects; node = walker.nextNode()) {
        if (!captured.sourceAnchor.range.intersectsNode(node)) continue;
        if (node.parentElement && getComputedStyle(node.parentElement).userSelect === "none")
          continue;
        const fragment = view.document.createRange();
        fragment.selectNodeContents(node);
        if (node === captured.sourceAnchor.range.startContainer) {
          fragment.setStart(node, captured.sourceAnchor.range.startOffset);
        }
        if (node === captured.sourceAnchor.range.endContainer) {
          fragment.setEnd(node, captured.sourceAnchor.range.endOffset);
        }
        if (!fragment.toString().trim()) continue;
        const lines = Array.from(fragment.getClientRects());
        if (!lines.some((line) => isSelectionRectVisible(line, [viewportRect]))) continue;
        const clips = [viewportRect, ...selectionClipRects(node.parentElement, viewport)];
        visible = lines.some((line) => isSelectionRectVisible(line, clips));
      }
      if (!visible) {
        clear();
        return;
      }
      setSelection({
        sourceAnchor: captured.sourceAnchor,
        citation: captured.citation,
        placement: {
          // The toolbar may cover the composer to stay below text at the end of the timeline.
          bounds: {
            left: viewportRect.left,
            top: viewportRect.top,
            right: viewportRect.right,
            bottom: view.innerHeight,
          },
          // Text scrolled out of a code block must not push the toolbar away from the rest.
          selection: captured.sourceAnchor.resolveRects
            ? {
                top: Math.min(...rects.map((line) => line.top)),
                bottom: Math.max(...rects.map((line) => line.bottom)),
              }
            : intersectSelectionRects(rect, [
                viewportRect,
                ...selectionClipRects(
                  common.nodeType === Node.ELEMENT_NODE
                    ? (common as Element)
                    : common.parentElement,
                  viewport,
                ),
              ]),
          // The message's own edge, so selections without a release point share one column.
          anchorLeft: captured.sourceAnchor.source.getBoundingClientRect().left,
          releaseX,
          touchClearance,
        },
      });
    };
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => toolbarRef.current,
      ...(allowPreventedSelectionStart ? { allowPreventedSelectionStart } : {}),
      restoreAfterScroll: true,
      immediateMultiClick: true,
      canHandleTouchSelection: (target) =>
        isElementOfAnyWindow(target) &&
        !target.closest("a, button, img, [role=button]") &&
        !isEditableFocused(target) &&
        captureAssistantTextSelection(viewport, view.getSelection())?.source.contains(target) ===
          true,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    const unsubscribe = subscribeSelection?.(actions.selectionChanged);
    // Cite belongs to whichever visible timeline owns the selection; Tab stays foreground-only.
    if (!hiddenThread) view.document.addEventListener("keydown", handleKeyDown, true);
    view.document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      view.document.removeEventListener("keydown", handleKeyDown, true);
      view.document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      unsubscribe?.();
      actionsRef.current = null;
    };
  }, [allowPreventedSelectionStart, hiddenThread, capture, view, viewport, subscribeSelection]);

  if (!selection) return null;
  const tooLong = selection.citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const dismiss = () => {
    actionsRef.current?.cancel();
    setSelection(null);
  };
  const cite = (destination: CitationDestination, event?: MouseEvent<HTMLButtonElement>) => {
    const sourceAnchor = event
      ? withCiteClick(selection.sourceAnchor, event)
      : selection.sourceAnchor;
    if (tooLong || !onCite?.(selection.citation, sourceAnchor, destination)) return false;
    if (!preserveSelection) view.getSelection()?.removeAllRanges();
    dismiss();
    return true;
  };
  const dismissOnEscape = (event: ReactKeyboardEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      dismiss();
    }
  };
  const readAction = readFromHere?.(selection.citation, selection.sourceAnchor) ?? null;
  const read = readAction
    ? () => {
        readAction();
        view.getSelection()?.removeAllRanges();
        dismiss();
      }
    : undefined;
  if (!onCite && !readAction) return null;
  return createPortal(
    <CitationActionBar
      ref={registerToolbar}
      // Placed before paint by the layout effect above.
      style={{}}
      assistantCiteAction={hiddenThread ? undefined : tooLong ? "disabled" : "enabled"}
      ownerId={selectionOwnerId}
      {...(tooLong
        ? {
            label: gt`Shorten selection`,
            accessibleLabel: gt`Selection is too long to cite`,
            disabled: true,
          }
        : {})}
      onAskInChat={onCite ? (event) => cite("chat", event) : undefined}
      onAskInSideChat={onCite && sideChatOffered && !tooLong ? () => cite("side-chat") : undefined}
      fileActions={
        fileActions && {
          quote: () => {
            fileActions.quote();
            dismiss();
          },
          comment:
            fileActions.comment &&
            (() => {
              fileActions.comment?.();
              dismiss();
            }),
        }
      }
      onReadFromHere={read}
      onKeyDown={dismissOnEscape}
    />,
    container ?? portalContainer ?? document.body,
  );
}

export function AssistantSelectionToolbar({
  isWorking,
  viewport,
  threadRef,
  getShortcutContext,
  onCite,
  readFromHere,
}: {
  viewport: HTMLElement | null;
  threadRef: ScopedThreadRef;
  isWorking?: boolean;
  getShortcutContext?: ((target?: EventTarget | null) => ShortcutMatchContext) | undefined;
  onCite?: (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
    destination: CitationDestination,
  ) => boolean;
  /** Reads a reply aloud from the start of the selection. */
  readFromHere?: {
    readonly canRead: (messageId: MessageId) => boolean;
    readonly read: (messageId: MessageId, node: Node, offset: number) => void;
  };
}) {
  const view = useOwnerWindow();
  const capture = () => {
    if (!viewport) return null;
    const captured = captureAssistantTextSelection(viewport, view.getSelection());
    const messageId = captured?.source.dataset.assistantCitationSource;
    if (!captured || !messageId) return null;
    return {
      citation: {
        version: 1 as const,
        ...threadRef,
        messageId: MessageId.make(messageId),
        ...captured.selector,
      },
      sourceAnchor: { source: captured.source, range: captured.range, viewport },
    };
  };
  return (
    <SelectionCitationToolbar
      isWorking={isWorking ?? false}
      viewport={viewport}
      capture={capture}
      getShortcutContext={getShortcutContext}
      onCite={onCite}
      readFromHere={
        readFromHere
          ? ({ messageId }, { range }) =>
              readFromHere.canRead(messageId)
                ? () => readFromHere.read(messageId, range.startContainer, range.startOffset)
                : null
          : undefined
      }
    />
  );
}
