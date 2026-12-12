import { T, useGT, useLocale } from "gt-react";
import { MoveIcon, RotateCcwIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";

import { Button } from "~/components/ui/button";
import { MenuItem, MenuPopup, MenuSeparator } from "~/components/ui/menu";
import { CompactCommandGroup } from "~/components/ui/compact-command-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { attachVisualCardToolbarDrag } from "./visualCardToolbarDrag";

const ToolbarPositionContext = createContext<{
  readonly moving: boolean;
  readonly handle: RefObject<HTMLButtonElement | null>;
  readonly beginMove: () => void;
  readonly reset: () => void;
} | null>(null);

export function useVisualCardToolbarMenuClose() {
  const position = useContext(ToolbarPositionContext);
  return () => {
    const handle = position?.handle.current;
    if (handle && !handle.hidden) handle.focus({ preventScroll: true });
  };
}

/** Menu closing owns the focus transfer to the temporary movement handle. */
export function VisualCardMenuPopup(props: ComponentProps<typeof MenuPopup>) {
  const position = useContext(ToolbarPositionContext);
  return (
    <MenuPopup
      {...props}
      finalFocus={
        props.finalFocus ?? (position?.moving ? () => position.handle.current : undefined)
      }
    />
  );
}

export function VisualCardToolbarMenuItems() {
  const position = useContext(ToolbarPositionContext);
  if (!position) return null;
  return (
    <>
      <MenuSeparator />
      <MenuItem onClick={position.beginMove}>
        <MoveIcon />
        <T>Move controls</T>
      </MenuItem>
      <MenuItem onClick={position.reset}>
        <RotateCcwIcon />
        <T>Reset controls position</T>
      </MenuItem>
    </>
  );
}

/** Toolbar-local presentation/position; renderers retain actions, state, and sizing. */
export function VisualCardToolbar(props: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly label: string;
  readonly appearance?: "quiet" | "command-group";
  /** Direct movement keeps the grip visible and skips the menu activation step. */
  readonly movement?: "menu" | "direct";
  readonly variant?: "utilities" | "exploration";
}) {
  const gt = useGT();
  const locale = useLocale();
  const movementDescriptionId = useId();
  const toolbarRef = useRef<HTMLSpanElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const [dragging, setDragging] = useState(false);
  const [moving, setMoving] = useState(false);
  const exploration = props.variant === "exploration";
  const commandGroup = !exploration && props.appearance === "command-group";
  const directMovement = exploration || props.movement === "direct";
  const ToolbarRoot = commandGroup ? CompactCommandGroup : "span";
  const movementAllowed = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps movementAllowed reflecting whether direct dragging is allowed
  useLayoutEffect(() => {
    movementAllowed.current = directMovement || moving;
  }, [directMovement, moving]);
  const controller = useRef<ReturnType<typeof attachVisualCardToolbarDrag> | null>(null);
  const position = directMovement
    ? null
    : {
        moving,
        handle: handleRef,
        beginMove: () => setMoving(true),
        reset: () => {
          controller.current?.reset();
          setMoving(false);
        },
      };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches drag behavior to the toolbar and handle DOM nodes until unmount
  useEffect(() => {
    const toolbar = toolbarRef.current;
    const handle = handleRef.current;
    if (!toolbar || !handle) return;
    const attached = attachVisualCardToolbarDrag(
      toolbar,
      handle,
      setDragging,
      () => movementAllowed.current,
    );
    controller.current = attached;
    return () => {
      controller.current = null;
      attached();
    };
  }, []);

  return (
    <ToolbarPositionContext.Provider value={position}>
      <ToolbarRoot
        ref={toolbarRef}
        aria-label={props.label}
        className={cn(
          "relative z-10 inline-flex max-w-full flex-wrap items-center justify-end gap-0.5 focus-within:z-20 [&_button:disabled]:pointer-events-auto [&_button:disabled]:cursor-default",
          exploration
            ? "touch-none cursor-grab rounded-md border border-border/40 bg-background/70 py-0.5 pe-0.5 ps-2.5"
            : commandGroup
              ? "flex-nowrap gap-0"
              : "scient-visual-utility-controls",
          directMovement && commandGroup && "touch-none cursor-grab ps-2.5",
          moving && "ps-5",
          dragging && "cursor-grabbing",
          props.className,
        )}
        role="group"
        onBlur={(event) => {
          if (
            moving &&
            event.currentTarget.contains(event.target) &&
            !event.currentTarget.contains(event.relatedTarget)
          )
            setMoving(false);
        }}
        onKeyDown={(event) => {
          if (!moving || (event.key !== "Escape" && event.key !== "Enter")) return;
          event.preventDefault();
          event.stopPropagation();
          setMoving(false);
          toolbarRef.current?.querySelector<HTMLButtonElement>("[aria-haspopup='menu']")?.focus();
        }}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                ref={handleRef}
                data-scient-toolbar-move
                hidden={!directMovement && !moving}
                // English lowercases the toolbar's name inside the sentence; other languages keep it.
                aria-label={gt`Move ${{ toolbar: locale.startsWith("en") ? props.label.toLowerCase() : props.label }}`}
                aria-describedby={movementDescriptionId}
                className={cn(
                  "absolute top-1/2 start-0 z-10 flex h-5 w-2.5 -translate-y-1/2 touch-none cursor-grab select-none items-center justify-center rounded-sm text-muted-foreground/50 outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground active:cursor-grabbing [&[hidden]]:hidden",
                  dragging && "cursor-grabbing",
                )}
                type="button"
              />
            }
          >
            <span aria-hidden="true" className="pointer-events-none flex flex-col gap-0.5">
              <span className="size-0.5 rounded-full bg-current" />
              <span className="size-0.5 rounded-full bg-current" />
              <span className="size-0.5 rounded-full bg-current" />
              <span className="size-0.5 rounded-full bg-current" />
            </span>
          </TooltipTrigger>
          <TooltipPopup className={dragging ? "hidden" : undefined}>
            <T>Drag to move</T>
          </TooltipPopup>
        </Tooltip>
        <span id={movementDescriptionId} className="sr-only">
          <T>Use arrow keys to move. Hold Shift for precise movement. Press Home to reset.</T>
          {!directMovement && ` ${gt`Press Enter or Escape to finish.`}`}
        </span>
        {props.children}
      </ToolbarRoot>
    </ToolbarPositionContext.Provider>
  );
}

/** An icon button whose label is also its tooltip. */
export function VisualCardActionButton({
  children,
  disabled,
  label,
  onClick,
}: {
  readonly children: ReactNode;
  readonly disabled?: boolean | undefined;
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
            size="icon-xs"
            type="button"
            variant="ghost"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

export function VisualCardDetails(props: {
  readonly title: string;
  readonly detail?: string | undefined;
}) {
  return (
    <div className="max-w-72 border-b border-border/60 px-2 py-1.5 text-xs" dir="auto">
      <div className="wrap-anywhere font-medium">{props.title}</div>
      {props.detail ? (
        <div className="mt-0.5 wrap-anywhere text-muted-foreground">{props.detail}</div>
      ) : null}
    </div>
  );
}
