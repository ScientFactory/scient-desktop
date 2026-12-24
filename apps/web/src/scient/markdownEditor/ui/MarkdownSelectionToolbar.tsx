import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useGT, useMessages } from "gt-react";
import { createPortal } from "react-dom";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { WritingCommandIcon } from "../../writing/commandIcons";
import { dockButtonClass } from "../../writing/dockChrome";
import { WRITING_COMMAND_LABELS } from "../../writing/commandNames";
import type { ScientMarkdownEditorSnapshot, ScientMarkdownEditorView } from "../prosemirror/view";
import { scientMarkdownShortcut } from "../shortcuts";
import type { ScientMarkdownWikiLinkCandidate } from "../wikiLinkPicker";
import { useSelectionOverlayHost } from "./selectionOverlayHost";
import { ScientWikiLinkPicker } from "./ScientWikiLinkPicker";
import { CommandButton } from "./MarkdownCommandButton";
import { type LinkEditorHandle, LinkEditorTrigger } from "./MarkdownLinkEditor";
import { MarkdownFontControls } from "./MarkdownTextMenu";

/** Selection toolbar button showing the current size; opens the same panel as Text > Font / Size. */
function FontSizeButton({
  controller,
  snapshot,
  onOpenChange,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const [open, setOpenState] = useState(false);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange(next);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the toolbar freeze if the button unmounts while its panel is open
  useEffect(() => () => onOpenChange(false), [onOpenChange]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className={cn(dockButtonClass(false), "px-2 text-xs tabular-nums")}
            aria-label={gt`Font and size`}
          >
            {snapshot.fontSize ?? gt({ context: "sample letters on the font button" })`Aa`}
          </button>
        }
      />
      <PopoverPopup side="bottom" padding="none" data-keybinding-capture="">
        <MarkdownFontControls controller={controller} snapshot={snapshot} />
      </PopoverPopup>
    </Popover>
  );
}

function measureSelectionToolbarAnchor(
  controller: ScientMarkdownEditorView,
  editable: boolean,
  selectionEmpty: boolean,
) {
  return !editable || selectionEmpty ? null : controller.selectionToolbarAnchor();
}

/**
 * Floating formatting toolbar anchored just above the text selection. It is
 * portaled to its own host under the body and never participates in document
 * flow, so selecting text cannot shift the document. While the pointer is held down (drag or
 * double-click in progress) it stays hidden and appears on release.
 */
export function SelectionToolbar({
  controller,
  linkEditorHandle,
  linkEditorTriggerId,
  snapshot,
  wikiLinkCandidates,
  recentWikiLinkPaths,
  onWikiLinkSelected,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly linkEditorHandle: LinkEditorHandle;
  readonly linkEditorTriggerId: string;
  readonly snapshot: ScientMarkdownEditorSnapshot;
  readonly wikiLinkCandidates: ReadonlyArray<ScientMarkdownWikiLinkCandidate>;
  readonly recentWikiLinkPaths: ReadonlyArray<string>;
  readonly onWikiLinkSelected: (path: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const ownerWindow = useOwnerWindow();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const host = useSelectionOverlayHost();
  const [anchor, setAnchor] = useState<{ left: number; top: number; bottom: number } | null>(null);
  const [place, setPlace] = useState<"above" | "below">("above");
  const [selectingWithPointer, setSelectingWithPointer] = useState(false);
  // While the size panel is open the toolbar stays put, so repeated + clicks hit the same spot.
  const [sizePanelOpen, setSizePanelOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks pointer-driven text selection via window pointer and blur listeners
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (toolbarRef.current?.contains(event.target as globalThis.Node)) return;
      if (!controller.containsEditorDomNode(event.target as globalThis.Node)) return;
      setSelectingWithPointer(true);
    };
    const finishPointerSelection = () => setSelectingWithPointer(false);
    ownerWindow.addEventListener("pointerdown", onPointerDown, true);
    ownerWindow.addEventListener("pointerup", finishPointerSelection, true);
    ownerWindow.addEventListener("pointercancel", finishPointerSelection, true);
    ownerWindow.addEventListener("blur", finishPointerSelection);
    return () => {
      ownerWindow.removeEventListener("pointerdown", onPointerDown, true);
      ownerWindow.removeEventListener("pointerup", finishPointerSelection, true);
      ownerWindow.removeEventListener("pointercancel", finishPointerSelection, true);
      ownerWindow.removeEventListener("blur", finishPointerSelection);
    };
  }, [controller, ownerWindow]);

  const measuredSelectionAnchor = useRef<ReturnType<typeof measureSelectionToolbarAnchor>>(null);
  const synchronizeSelectionAnchor = useEffectEvent((..._changes: readonly unknown[]) => {
    if (selectingWithPointer || sizePanelOpen) return;
    measuredSelectionAnchor.current = measureSelectionToolbarAnchor(
      controller,
      snapshot.editable,
      snapshot.selectionEmpty,
    );
    setAnchor(measuredSelectionAnchor.current);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the toolbar anchor in step with the editor controller's selection
  useLayoutEffect(
    () =>
      synchronizeSelectionAnchor(
        controller,
        selectingWithPointer,
        sizePanelOpen,
        snapshot.version,
        snapshot.editable,
        snapshot.selectionEmpty,
      ),
    [
      controller,
      selectingWithPointer,
      sizePanelOpen,
      snapshot.version,
      snapshot.editable,
      snapshot.selectionEmpty,
    ],
  );

  // Keep the toolbar glued to the selection while the document scrolls.
  const hasAnchor = anchor !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the toolbar anchor in step with window scroll and resize listeners
  useEffect(() => {
    if (!hasAnchor) return;
    const update = () => setAnchor(controller.selectionToolbarAnchor());
    ownerWindow.addEventListener("scroll", update, true);
    ownerWindow.addEventListener("resize", update);
    return () => {
      ownerWindow.removeEventListener("scroll", update, true);
      ownerWindow.removeEventListener("resize", update);
    };
  }, [controller, hasAnchor, ownerWindow]);

  // Clamp horizontally and flip below the selection when there is no room above.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and clamps or flips its anchor against the viewport before paint
  useLayoutEffect(() => {
    const element = toolbarRef.current;
    if (!element || anchor === null) return;
    const rect = element.getBoundingClientRect();
    const margin = 8;
    const half = rect.width / 2;
    const left = Math.min(
      Math.max(anchor.left, margin + half),
      ownerWindow.innerWidth - margin - half,
    );
    const fitsAbove = anchor.top - rect.height - margin >= margin;
    const nextPlace = fitsAbove ? "above" : "below";
    if (left !== anchor.left || nextPlace !== place) {
      setAnchor({ ...anchor, left });
      setPlace(nextPlace);
    }
  });

  if (!snapshot.editable || anchor === null || host === null) {
    return null;
  }

  const active = new Set(snapshot.activeMarks);
  const visible = !snapshot.selectionEmpty && !selectingWithPointer;
  return createPortal(
    <div
      ref={toolbarRef}
      className="scient-markdown-selection-toolbar"
      data-keybinding-capture=""
      role="toolbar"
      aria-label={gt`Text formatting`}
      aria-hidden={!visible}
      style={{
        left: anchor.left,
        top: place === "above" ? anchor.top : anchor.bottom,
        transform:
          place === "above" ? "translate(-50%, calc(-100% - 8px))" : "translate(-50%, 8px)",
        visibility: visible ? "visible" : "hidden",
        pointerEvents: visible ? "auto" : "none",
      }}
    >
      <CommandButton
        controller={controller}
        command="bold"
        label={messages(WRITING_COMMAND_LABELS.bold)}
        icon={<WritingCommandIcon command="bold" />}
        preserveIconWeight
        shortcut="bold"
        active={active.has("strong")}
      />
      <CommandButton
        controller={controller}
        command="italic"
        label={messages(WRITING_COMMAND_LABELS.italic)}
        icon={<WritingCommandIcon command="italic" />}
        active={active.has("em")}
        shortcut="italic"
      />
      <CommandButton
        controller={controller}
        command="underline"
        label={messages(WRITING_COMMAND_LABELS.underline)}
        icon={<WritingCommandIcon command="underline" />}
        active={active.has("underline")}
        shortcut="underline"
      />
      <CommandButton
        controller={controller}
        command="inline-code"
        label={messages(WRITING_COMMAND_LABELS.inlineCode)}
        icon={<WritingCommandIcon command="inlineCode" />}
        preserveIconWeight
        active={active.has("code")}
        shortcut="inlineCode"
      />
      <FontSizeButton controller={controller} snapshot={snapshot} onOpenChange={setSizePanelOpen} />
      <LinkEditorTrigger
        controller={controller}
        active={active.has("link")}
        handle={linkEditorHandle}
        shortcut={scientMarkdownShortcut("link")}
        triggerId={linkEditorTriggerId}
      />
      <ScientWikiLinkPicker
        controller={controller}
        candidates={wikiLinkCandidates}
        disabled={!snapshot.canSetWikiLink}
        openRequest={snapshot.wikiLinkEditRequest}
        recentPaths={recentWikiLinkPaths}
        selectedTarget={snapshot.selectedWikiLinkTarget}
        onLinked={onWikiLinkSelected}
      />
    </div>,
    host,
  );
}
