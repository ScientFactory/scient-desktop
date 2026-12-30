import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useRender } from "@base-ui/react/use-render";
import { useGT } from "gt-react";
import { OverlayScrollScope } from "./overlay-scroll-scope";
import { XIcon } from "lucide-react";
import {
  type ComponentProps,
  type CSSProperties,
  createContext,
  type ReactNode,
  use,
  useContext,
  useRef,
  useState,
} from "react";
import { cn } from "~/lib/utils";
import { useNativeTitlebarHeight } from "~/lib/windowControlsOverlay";
import { Button, type ButtonSize, type ButtonVariant } from "~/components/ui/button";
import {
  DIALOG_BACKDROP_CLASS,
  DIALOG_MEDIA_BACKDROP_CLASS,
  DIALOG_MEDIA_POPUP_CLASS,
  DIALOG_MOBILE_SHEET_CLASS,
  DIALOG_PAPER_BACKDROP_CLASS,
  DIALOG_POPUP_CLASS,
} from "~/components/ui/dialog-styles";
import { ScrollArea } from "~/components/ui/scroll-area";
// SCIENT-FORK: a dialog opened from an English surface keeps its language and direction.
import { usePortalInterfaceProps } from "~/scient/bidi/EnglishInterfaceScope";
import { CloseOnBack, PopupActionsProvider, usePopupActionsRef } from "./open-popups";
import { usePortalContainer } from "./portal-container";

const ControlledOpenContext = createContext<boolean | undefined>(undefined);
const DialogOpenerContext = createContext<HTMLElement | null>(null);

function captureDialogOpener(doc: Document | undefined): HTMLElement | null {
  const active = doc?.activeElement;
  return active instanceof HTMLElement && active !== doc?.body ? active : null;
}

function RetainedWhileClosed({ open, children }: { open: boolean; children: ReactNode }) {
  const controlledOpen = use(ControlledOpenContext);
  const isOpen = open && controlledOpen !== false;
  const [retained, setRetained] = useState(children);
  if (isOpen && retained !== children) {
    setRetained(children);
  }
  return isOpen ? children : retained;
}

function renderRetainedPopup(props: ComponentProps<"div">, state: { open: boolean }) {
  return (
    <div {...props}>
      <CloseOnBack open={state.open} />
      <RetainedWhileClosed open={state.open}>{props.children}</RetainedWhileClosed>
    </div>
  );
}

function ignoreHeldEscape(
  onOpenChange: DialogPrimitive.Root.Props["onOpenChange"],
): NonNullable<DialogPrimitive.Root.Props["onOpenChange"]> {
  return (open, details) => {
    // A nested popup may have closed on the first keydown of this same press.
    if (!open && details.reason === "escape-key" && details.event.repeat) {
      details.cancel();
      return;
    }
    onOpenChange?.(open, details);
  };
}

function Dialog<Payload>(props: DialogPrimitive.Root.Props<Payload>) {
  const actionsRef = usePopupActionsRef(props.actionsRef);
  const portalContainer = usePortalContainer();
  const ownerDoc =
    portalContainer?.ownerDocument ?? (typeof document !== "undefined" ? document : undefined);
  const isOpen = props.open === true;
  const [prevOpen, setPrevOpen] = useState(isOpen);
  // Capture before commit so child autoFocus doesn't overwrite Base UI's return-focus target.
  const [opener, setOpener] = useState<HTMLElement | null>(() =>
    isOpen ? captureDialogOpener(ownerDoc) : null,
  );
  if (isOpen !== prevOpen) {
    setPrevOpen(isOpen);
    if (isOpen) {
      setOpener(captureDialogOpener(ownerDoc));
    }
  }
  return (
    <ControlledOpenContext value={props.open}>
      <DialogOpenerContext value={opener}>
        <PopupActionsProvider value={actionsRef}>
          <DialogPrimitive.Root
            {...props}
            actionsRef={actionsRef}
            onOpenChange={ignoreHeldEscape(props.onOpenChange)}
          />
        </PopupActionsProvider>
      </DialogOpenerContext>
    </ControlledOpenContext>
  );
}

function useDialogActionInitialFocus() {
  const popupRef = useRef<HTMLDivElement>(null);
  const initialFocus = (openType: string) => {
    // Match Base UI: touch opens focus the popup to avoid opening the virtual keyboard.
    if (openType === "touch") return popupRef.current;
    return (
      popupRef.current?.querySelector<HTMLElement>(
        '[data-slot="dialog-action"]:not(:disabled):not([aria-disabled="true"])',
      ) ?? true
    );
  };
  return { popupRef, initialFocus };
}

function DialogPortal(props: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal container={usePortalContainer()} {...props} />;
}

function DialogTrigger(props: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose(props: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogBackdrop({
  className,
  variant = "default",
  ...props
}: DialogPrimitive.Backdrop.Props & { variant?: "default" | "media" | "paper" }) {
  return (
    <DialogPrimitive.Backdrop
      forceRender
      className={cn(
        variant === "paper"
          ? DIALOG_PAPER_BACKDROP_CLASS
          : variant === "media"
            ? DIALOG_MEDIA_BACKDROP_CLASS
            : DIALOG_BACKDROP_CLASS,
        className,
      )}
      data-slot="dialog-backdrop"
      {...props}
    />
  );
}

function DialogViewport({ className, ...props }: DialogPrimitive.Viewport.Props) {
  return (
    <DialogPrimitive.Viewport
      // Electron drag regions ignore z-index, so without no-drag a click over a header drag strip never reaches the page.
      className={cn(
        "fixed inset-0 z-50 grid grid-rows-[1fr_auto_1fr] justify-items-center p-4 [-webkit-app-region:no-drag]",
        className,
      )}
      data-slot="dialog-viewport"
      {...props}
    />
  );
}

function DialogPopup({
  className,
  children,
  showCloseButton = true,
  showBackdrop = true,
  closeButtonSize = "icon",
  bottomStickOnMobile = true,
  variant = "default",
  mediaControlsPlacement = "outside",
  layout = "default",
  // SCIENT-FORK:START — share the wide content dialog with Compute.
  size = "default",
  // SCIENT-FORK:END
  padding = "default",
  gap = "default",
  layer = "default",
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean;
  showBackdrop?: boolean;
  closeButtonSize?: ButtonSize;
  bottomStickOnMobile?: boolean;
  variant?: "default" | "media" | "paper";
  mediaControlsPlacement?: "inside" | "outside";
  /** Shared layout for large, media-like content viewers. */
  layout?: "default" | "visual";
  // SCIENT-FORK:START — share the wide content dialog with Compute.
  size?: "default" | "wide";
  // SCIENT-FORK:END
  padding?: "default" | "none";
  gap?: "default" | "none";
  /** A viewer opened from a menu or preview card must sit above its opener, and below the quit hint. */
  layer?: "default" | "above-popovers";
}) {
  const isViewer = variant !== "default";
  const scrollScope = useContext(OverlayScrollScope);
  const gt = useGT();
  const opener = use(DialogOpenerContext);
  const { popupRef, initialFocus } = useDialogActionInitialFocus();
  const fallbackFinalFocus: DialogPrimitive.Popup.Props["finalFocus"] = () => {
    const popup = popupRef.current;
    const ownerDoc = popup?.ownerDocument ?? document;
    const active = ownerDoc.activeElement;
    // A function makes finalFocus explicit, which drops Base UI's check that focus has not
    // already moved elsewhere; preserve that check for the default fallback.
    if (active && active !== ownerDoc.body && !popup?.contains(active)) {
      return false;
    }
    return opener?.isConnected && !popup?.contains(opener) ? opener : null;
  };
  const popup = useRender({
    ref: popupRef,
    render: (
      <DialogPrimitive.Popup
        className={cn(
          !showBackdrop && "pointer-events-auto",
          isViewer ? DIALOG_MEDIA_POPUP_CLASS : DIALOG_POPUP_CLASS,
          "row-start-2 text-popover-foreground",
          variant === "default" && "max-h-full max-w-lg",
          // SCIENT-FORK:START — the wide dialog uses the viewport's 16 px gutters.
          variant === "default" && size === "wide" && "max-w-[60rem]",
          // SCIENT-FORK:END
          layout === "visual" &&
            "flex h-[min(84vh,56rem)] w-[min(88vw,88rem)] max-w-none flex-col overflow-hidden max-sm:h-[92vh] max-sm:w-[94vw]",
          padding === "none" && "p-0",
          gap === "none" && "gap-0",
          bottomStickOnMobile && DIALOG_MOBILE_SHEET_CLASS,
          className,
        )}
        {...scrollScope?.portalProps}
        data-overlay-scroll-scope={scrollScope?.id}
        data-slot={variant === "media" ? "media-dialog-popup" : "dialog-popup"}
        data-layout={layout}
        initialFocus={initialFocus}
        finalFocus={fallbackFinalFocus}
        render={renderRetainedPopup}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            aria-label={gt({ context: "button, closes the dialog" })`Close`}
            className="absolute end-2 top-2"
            // SCIENT-FORK:START — use the shared single-edge focus treatment on Close.
            render={<Button size={closeButtonSize} variant="ghost" focus="edge" />}
            // SCIENT-FORK:END
          >
            <XIcon />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    ),
  });
  // macOS has no CSS window-controls overlay, so use the platform titlebar height.
  const nativeTitlebarHeight = useNativeTitlebarHeight();
  return (
    <DialogPortal
      // SCIENT-FORK: the opening surface's `dir` and `lang`, not `<html>`'s.
      {...usePortalInterfaceProps()}
    >
      {/* Media opens from inside other overlays (a composer chip, a popover), so it sits above them. */}
      {showBackdrop ? (
        <DialogBackdrop
          className={cn(isViewer && "z-[60]", layer === "above-popovers" && "z-[145]")}
          variant={variant}
        />
      ) : null}
      <DialogViewport
        className={cn(
          !showBackdrop && "pointer-events-none",
          bottomStickOnMobile && "max-sm:grid-rows-[1fr_auto] max-sm:p-0 max-sm:pt-12",
          isViewer &&
            "z-[60] grid-rows-1 place-items-center px-4 max-[8rem]:px-0 pb-6 pt-[calc(var(--media-dialog-titlebar-height,0px)+1.5rem)] [-webkit-app-region:no-drag]",
          isViewer &&
            mediaControlsPlacement === "inside" &&
            "pt-[min(calc(var(--media-dialog-titlebar-height,0px)+1.5rem),50dvh)]",
          layer === "above-popovers" && "z-[145]",
        )}
        style={
          isViewer
            ? ({ "--media-dialog-titlebar-height": `${nativeTitlebarHeight}px` } as CSSProperties)
            : undefined
        }
      >
        {variant === "media" && mediaControlsPlacement === "inside" && nativeTitlebarHeight > 0 && (
          <div
            aria-hidden
            className="absolute inset-x-0 top-0 h-(--media-dialog-titlebar-height) max-h-[50dvh] [-webkit-app-region:drag]"
          />
        )}
        {popup}
      </DialogViewport>
    </DialogPortal>
  );
}

type DialogActionProps = Omit<React.ComponentProps<typeof Button>, "variant"> & {
  variant?: Exclude<ButtonVariant, `${string}destructive${string}`>;
};

function DialogAction(props: DialogActionProps) {
  return <Button data-slot="dialog-action" {...props} />;
}

function DialogHeader({
  className,
  layout = "default",
  size = "default",
  ...props
}: React.ComponentProps<"div"> & {
  layout?: "default" | "visual";
  size?: "default" | "compact";
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 p-6 in-[[data-slot=dialog-popup]:has([data-slot=dialog-panel])]:pb-3 max-sm:pb-4",
        layout === "visual" && "flex-row items-center gap-3 border-b px-4 py-3 pe-12",
        size === "compact" && "gap-2 p-4",
        className,
      )}
      data-slot="dialog-header"
      data-layout={layout}
      data-size={size}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  variant = "default",
  padding = "default",
  ...props
}: React.ComponentProps<"div"> & {
  variant?: "default" | "bare";
  padding?: "default" | "compact";
}) {
  return (
    <div
      className={cn(
        "flex flex-col-reverse gap-2 px-6 sm:flex-row sm:flex-wrap sm:justify-end sm:rounded-b-[calc(var(--radius-2xl)-1px)]",
        variant === "default" && "border-t bg-muted/72 py-4",
        variant === "bare" && "py-4",
        padding === "compact" && "px-4 pb-4 pt-0",
        className,
      )}
      data-slot="dialog-footer"
      {...props}
    />
  );
}

function DialogTitle({
  className,
  size = "default",
  ...props
}: DialogPrimitive.Title.Props & { size?: "default" | "compact" | "large" | "caption" }) {
  return (
    <DialogPrimitive.Title
      className={cn(
        "wrap-anywhere font-heading leading-snug",
        size === "caption"
          ? "text-xs font-normal text-muted-foreground"
          : cn(
              "font-semibold",
              size === "compact" ? "text-base" : size === "large" ? "text-lg leading-5" : "text-xl",
            ),
        className,
      )}
      data-slot="dialog-title"
      data-size={size}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  size = "default",
  ...props
}: DialogPrimitive.Description.Props & { size?: "default" | "compact" }) {
  return (
    <DialogPrimitive.Description
      className={cn(
        "text-muted-foreground",
        size === "compact" ? "text-xs leading-4" : "text-sm",
        className,
      )}
      data-slot="dialog-description"
      data-size={size}
      {...props}
    />
  );
}

function DialogPanel({
  className,
  scrollAreaClassName,
  scrollFade = true,
  padding = "default",
  spacing = "default",
  ...props
}: React.ComponentProps<"div"> & {
  scrollAreaClassName?: string;
  scrollFade?: boolean;
  padding?: "default" | "compact" | "none";
  spacing?: "default" | "compact";
}) {
  return (
    <ScrollArea className={scrollAreaClassName} scrollFade={scrollFade}>
      <div
        className={cn(
          "space-y-4 p-6 in-[[data-slot=dialog-popup]:has([data-slot=dialog-header])]:pt-1 in-[[data-slot=dialog-popup]:has([data-slot=dialog-footer]:not(.border-t))]:pb-1",
          spacing === "compact" && "space-y-3",
          padding === "compact" && "px-5 pb-4 pt-5",
          padding === "none" && "p-0",
          className,
        )}
        data-slot="dialog-panel"
        data-padding={padding}
        data-spacing={spacing}
        {...props}
      />
    </ScrollArea>
  );
}

export {
  ControlledOpenContext,
  ignoreHeldEscape,
  renderRetainedPopup,
  Dialog,
  DialogTrigger,
  DialogPortal,
  DialogClose,
  DialogAction,
  useDialogActionInitialFocus,
  DialogBackdrop,
  DialogBackdrop as DialogOverlay,
  DialogPopup,
  DialogPopup as DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogViewport,
};
