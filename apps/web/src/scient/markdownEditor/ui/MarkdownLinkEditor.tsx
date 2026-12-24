import { type FormEvent, useEffect, useRef, useState } from "react";
import { T, useGT, useMessages } from "gt-react";
import { Trash2 } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Popover,
  PopoverCreateHandle,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { WritingCommandIcon } from "../../writing/commandIcons";
import { dockButtonClass, DockTooltipContent } from "../../writing/dockChrome";
import { WRITING_COMMAND_LABELS } from "../../writing/commandNames";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import type { ScientMarkdownShortcutPresentation } from "../shortcuts";
import { useCaretPopupAnchor, useFollowPopupTarget, usePopupTargetLost } from "./caretPopup";

export const createLinkEditorHandle = () => PopoverCreateHandle();

export type LinkEditorHandle = ReturnType<typeof createLinkEditorHandle>;

export function LinkEditorTrigger({
  controller,
  active,
  handle,
  openRequest = 0,
  shortcut,
  triggerId,
  anchorOnly = false,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly active?: boolean;
  readonly handle: LinkEditorHandle;
  readonly openRequest?: number;
  readonly shortcut: ScientMarkdownShortcutPresentation;
  readonly triggerId: string;
  /** No button: only the place the link editor opens from (Link is in Insert). */
  readonly anchorOnly?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the link editor handle and acknowledges the controller's link-edit request
  useEffect(() => {
    if (openRequest === 0) return;
    handle.open(triggerId);
    controller.acknowledgeLinkEditRequest(openRequest);
  }, [controller, handle, openRequest, triggerId]);
  if (anchorOnly)
    return (
      <PopoverTrigger
        handle={handle}
        id={triggerId}
        nativeButton={false}
        render={
          <span
            className="pointer-events-none inline-block h-7 w-0 overflow-hidden"
            aria-hidden="true"
            tabIndex={-1}
          />
        }
      />
    );

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <PopoverTrigger
            handle={handle}
            id={triggerId}
            render={
              <button
                type="button"
                className={dockButtonClass(active)}
                aria-label={gt`Add or edit link`}
                aria-keyshortcuts={shortcut.ariaKeyShortcuts}
                data-preserve-icon-weight="true"
              >
                <WritingCommandIcon command="link" />
              </button>
            }
          />
        }
      />
      <TooltipPopup side="top">
        <DockTooltipContent label={messages(WRITING_COMMAND_LABELS.link)} shortcut={shortcut} />
      </TooltipPopup>
    </Tooltip>
  );
}

export function LinkEditorPopup({
  active,
  controller,
  handle,
  documentArea,
}: {
  readonly active: boolean;
  readonly controller: ScientMarkdownEditorView;
  readonly handle: LinkEditorHandle;
  readonly documentArea: HTMLElement | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [href, setHref] = useState("");
  const [open, setOpen] = useState(false);
  // Remove acts on the text the editor opened on, so it shows while that is a link, even after
  // an undo that only moves the caret away.
  const [onLink, setOnLink] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const openedFromEditorRef = useRef(false);
  const returnFocusRef = useRef(false);

  const closeToEditor = () => {
    controller.focus();
    returnFocusRef.current = false;
    handle.close();
  };
  const popupRef = useRef<HTMLDivElement | null>(null);
  useFollowPopupTarget(controller, open, true);
  const caretAnchor = useCaretPopupAnchor(controller, documentArea, open, popupRef);
  const lost = usePopupTargetLost(controller, open);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (lost) return;
    if (controller.setLink(href)) {
      setHref("");
      closeToEditor();
    }
  };

  const remove = () => {
    if (lost) return;
    controller.removeLink();
    setHref("");
    closeToEditor();
  };

  return (
    <Popover
      handle={handle}
      onOpenChange={(nextOpen, details) => {
        setOpen(nextOpen);
        if (nextOpen) {
          openedFromEditorRef.current = details.reason === "imperative-action";
          returnFocusRef.current = false;
          setHref(controller.currentLink()?.href ?? "");
          setOnLink(active);
          return;
        }
        if (details.reason === "outside-press" || details.reason === "focus-out") {
          returnFocusRef.current = false;
        } else if (details.reason === "escape-key") {
          // Back to the text without scrolling it, as the editor focuses itself.
          if (openedFromEditorRef.current) controller.focus();
          returnFocusRef.current = !openedFromEditorRef.current;
        } else if (details.reason === "trigger-press") {
          returnFocusRef.current = true;
        }
      }}
    >
      {/* Whichever control opened it, the editor sits at the caret or selection, inside the
          document area. */}
      <PopoverPopup
        ref={popupRef}
        align="center"
        anchor={caretAnchor}
        collisionBoundary={documentArea ?? undefined}
        collisionAvoidance={{ fallbackAxisSide: "none" }}
        className="w-72 max-w-[min(calc(100vw-1rem),var(--available-width))]"
        padding="none"
        side="bottom"
        data-keybinding-capture=""
        initialFocus={inputRef}
        finalFocus={() => {
          const target = returnFocusRef.current;
          returnFocusRef.current = false;
          return target;
        }}
      >
        <div className="p-2">
          <form className="flex flex-col gap-2" onSubmit={submit}>
            <div className="flex items-center justify-between px-1">
              <PopoverTitle size="compact">{messages(WRITING_COMMAND_LABELS.link)}</PopoverTitle>
              {onLink ? (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-[11px] text-destructive hover:underline disabled:pointer-events-none disabled:opacity-64"
                  disabled={lost}
                  onClick={remove}
                >
                  <Trash2 className="size-3" />
                  <T context="button, removes the link">Remove</T>
                </button>
              ) : null}
            </div>
            <Input
              ref={inputRef}
              aria-label={gt`Link destination`}
              inputMode="url"
              placeholder={gt`https://... or relative path`}
              size="compact"
              value={href}
              onChange={(event) => setHref(event.target.value)}
            />
            <div className="flex items-center justify-end gap-1">
              <Button size="xs" type="button" variant="ghost" onClick={closeToEditor}>
                <T>Cancel</T>
              </Button>
              <Button disabled={lost || !href.trim()} size="xs" type="submit">
                <T context="button, applies the link">Apply</T>
              </Button>
            </div>
          </form>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
