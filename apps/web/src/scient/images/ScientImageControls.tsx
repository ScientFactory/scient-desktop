import { msg, T, useGT, useMessages, select } from "gt-react";
import { Maximize2Icon } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";

import { PreviewImageSurface } from "~/components/preview/PreviewImageSurface";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { VisualCardToolbar } from "../presentation/VisualCardToolbar";
import { ScientImageActionMenu, type ScientImageAction } from "./ScientImageActionMenu";

export type { ScientImageAction } from "./ScientImageActionMenu";

export const SCIENT_IMAGE_CAPTION_CLASS_NAME =
  "block w-0 min-w-full resize-none border-0 bg-transparent p-0 text-center text-xs leading-[1.45] text-muted-foreground [unicode-bidi:plaintext]";

export type ScientImageBackground = "automatic" | "light" | "dark";

export type ScientImageContextMenuHandler = (
  items: readonly { readonly id: string; readonly label: string; readonly disabled?: boolean }[],
  position: { readonly x: number; readonly y: number },
) => Promise<string | null>;

/** Where to open the menu: a pointer position, or null for below the image (keyboard). */
export type ScientImageContextMenuRequest = { readonly x: number; readonly y: number } | null;

export type ScientImageContextMenuOpener = (request: ScientImageContextMenuRequest) => void;

export interface ScientImageControlsHandle {
  readonly expand: () => void;
}

export interface ScientImageControlsProps {
  readonly ref?: Ref<ScientImageControlsHandle> | undefined;
  readonly imageURL: string | null;
  readonly imageCrossOrigin?: "anonymous" | null | undefined;
  readonly sourceIdentity?: string | undefined;
  readonly resolveViewerSource?: (() => Promise<string>) | undefined;
  readonly alt: string;
  readonly displayName: string;
  readonly loaded: boolean;
  readonly selected: boolean;
  readonly authoring: boolean;
  readonly anchor: HTMLElement | null;
  readonly actions: readonly ScientImageAction[];
  readonly onRetry?: (() => void | Promise<void>) | undefined;
  readonly showContextMenu?: ScientImageContextMenuHandler | undefined;
  /**
   * For a host that routes the image's right-clicks itself: receives how to open the menu while
   * the controls are mounted, and returns a function the controls call to take it back.
   */
  readonly registerContextMenu?: ((opener: ScientImageContextMenuOpener) => () => void) | undefined;
  readonly onBackgroundChange?: ((background: ScientImageBackground) => void) | undefined;
  readonly revisionKey?: string | undefined;
  readonly onLoadError?: (() => void) | undefined;
}

const BACKGROUND_CLASS: Record<ScientImageBackground, string> = {
  automatic: "bg-background",
  light: "bg-white",
  dark: "bg-neutral-950",
};

function ownsNativeEditing(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest("input, textarea, select"));
}

/** Viewing chrome only. Editor selection, native fields, and asset authority stay with the caller. */
export function ScientImageControls({ ref, ...props }: ScientImageControlsProps) {
  const identity = props.sourceIdentity ?? props.revisionKey ?? props.imageURL ?? "";
  return <ScientImageControlsForSource key={identity} {...props} ref={ref} />;
}

function ScientImageControlsForSource({ ref, ...props }: ScientImageControlsProps) {
  const gt = useGT();
  const messages = useMessages();
  const [background, setBackground] = useState<ScientImageBackground>("automatic");
  const [expanded, setExpanded] = useState(false);
  const [activeAction, setActiveAction] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const actionRunning = useRef(false);
  const mounted = useRef(true);
  const viewerRequest = useRef(0);
  const [viewer, setViewer] = useState<{
    readonly url: string | null;
    readonly error: string | null;
    readonly request: number;
  } | null>(null);
  const contextMenuOpen = useRef(false);
  const [pendingViewerAction, setPendingViewerAction] = useState<ScientImageAction | null>(null);
  const onBackgroundChange = props.onBackgroundChange;
  const resolveViewerSource = props.resolveViewerSource;
  const loadViewer = () => {
    const request = ++viewerRequest.current;
    if (!resolveViewerSource) {
      setViewer({
        url: props.imageURL,
        error: props.imageURL ? null : messages(msg("Image unavailable")),
        request,
      });
      return;
    }
    setViewer({ url: null, error: null, request });
    void Promise.resolve()
      .then(resolveViewerSource)
      .then(
        (url) => {
          if (!mounted.current || request !== viewerRequest.current) return;
          setViewer({ url, error: null, request });
        },
        (cause: unknown) => {
          if (!mounted.current || request !== viewerRequest.current) return;
          setViewer({
            url: null,
            error: cause instanceof Error ? cause.message : messages(msg("Image unavailable")),
            request,
          });
        },
      );
  };
  const expand = () => {
    if (!props.imageURL || !props.loaded) return;
    setExpanded(true);
    loadViewer();
  };
  const closeViewer = () => {
    viewerRequest.current += 1;
    setExpanded(false);
  };
  useImperativeHandle(ref, () => ({ expand }), [expand]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks component liveness in a ref so async image actions do not set state after unmount
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports background changes to the parent through its imperative callback
  useEffect(() => {
    onBackgroundChange?.(background);
  }, [background, onBackgroundChange]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a CSS class on the anchor DOM node in step with this control while mounted
  useEffect(() => {
    props.anchor?.classList.add("group/scient-image");
    return () => props.anchor?.classList.remove("group/scient-image");
  }, [props.anchor]);

  const actions: readonly ScientImageAction[] = [
    {
      id: "expand-image",
      label: gt`Expand image`,
      disabled: !props.loaded || !props.imageURL,
      run: expand,
    },
    ...props.actions,
    {
      id: "image-background",
      label: gt`${select({ background }, { light: "Background: light", dark: "Background: dark", other: "Background: automatic" })}`,
      run: () =>
        setBackground((value) =>
          value === "automatic" ? "light" : value === "light" ? "dark" : "automatic",
        ),
    },
    ...(props.onRetry
      ? [
          {
            id: "retry-image",
            label: gt`Refresh image`,
            run: expanded ? loadViewer : props.onRetry,
          },
        ]
      : []),
  ];

  const run = (action: ScientImageAction | undefined) => {
    if (!mounted.current || !action || action.disabled || actionRunning.current) return;
    if (expanded && action.closeViewer) {
      closeViewer();
      if (!action.requiresUserActivation) {
        setPendingViewerAction(action);
        return;
      }
    }
    actionRunning.current = true;
    setActiveAction(action.id);
    setMessage(null);
    // Invoke synchronously: browser clipboard writes must begin in this gesture.
    let result: void | Promise<void>;
    try {
      result = action.run();
    } catch (cause) {
      result = Promise.reject(cause);
    }
    void Promise.resolve(result)
      .then(
        () => {
          if (mounted.current && /copy/.test(action.id)) setMessage(messages(msg("Copied")));
        },
        (cause: unknown) => {
          if (mounted.current) {
            setMessage(
              cause instanceof Error ? cause.message : messages(msg("The image action failed.")),
            );
          }
        },
      )
      .finally(() => {
        actionRunning.current = false;
        if (mounted.current) setActiveAction(null);
      });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the timer that clears the Copied message, cleared on unmount or next copy
  useEffect(() => {
    if (message !== "Copied") return;
    const timer = setTimeout(() => setMessage(null), 1_500);
    return () => clearTimeout(timer);
  }, [message]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches context-menu mouse and keyboard listeners to the anchor DOM node until unmount
  useEffect(() => {
    const anchor = props.anchor;
    const show = props.showContextMenu;
    const register = props.registerContextMenu;
    if (!anchor || !show) return;
    const openAt: ScientImageContextMenuOpener = (request) => {
      if (contextMenuOpen.current) return;
      const rect = anchor.getBoundingClientRect();
      contextMenuOpen.current = true;
      void show(
        actions.map(({ id, label, disabled }) => ({
          id,
          label,
          ...(disabled || actionRunning.current ? { disabled: true } : {}),
        })),
        request ?? { x: rect.left, y: rect.bottom },
      )
        .then(
          (id) => {
            if (mounted.current) run(actions.find((action) => action.id === id));
          },
          (cause: unknown) => {
            if (mounted.current)
              setMessage(
                cause instanceof Error
                  ? cause.message
                  : messages(msg("Could not open image actions.")),
              );
          },
        )
        .finally(() => {
          contextMenuOpen.current = false;
        });
    };
    const open = (event: MouseEvent | KeyboardEvent) => {
      if (event.defaultPrevented || ownsNativeEditing(event.target) || contextMenuOpen.current)
        return;
      event.preventDefault();
      event.stopPropagation();
      const pointer = event instanceof MouseEvent && (event.clientX !== 0 || event.clientY !== 0);
      openAt(pointer ? { x: event.clientX, y: event.clientY } : null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) open(event);
    };
    anchor.addEventListener("contextmenu", open);
    anchor.addEventListener("keydown", onKeyDown);
    const unregister = register?.(openAt);
    return () => {
      anchor.removeEventListener("contextmenu", open);
      anchor.removeEventListener("keydown", onKeyDown);
      unregister?.();
    };
  }, [actions, messages, props.anchor, props.registerContextMenu, props.showContextMenu, run]);

  const menu = <ScientImageActionMenu actions={actions} busy={activeAction !== null} run={run} />;

  return (
    <>
      <span
        data-scient-image-controls
        className={cn(
          "absolute top-0 end-1 z-10 max-w-full",
          props.authoring &&
            !props.selected &&
            "opacity-0 group-hover/scient-image:opacity-100 focus-within:opacity-100",
        )}
      >
        <VisualCardToolbar label={gt`Image actions`}>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  aria-label={gt`Expand image`}
                  disabled={!props.loaded || !props.imageURL}
                  onClick={expand}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                />
              }
            >
              <Maximize2Icon className="size-3" strokeWidth={1.5} />
            </TooltipTrigger>
            <TooltipPopup>
              <T>Expand image</T>
            </TooltipPopup>
          </Tooltip>
          {menu}
        </VisualCardToolbar>
      </span>
      {message && !expanded ? (
        <span
          role="status"
          className="absolute top-full start-0 z-20 mt-1 max-w-full rounded bg-background px-2 py-1 text-xs text-muted-foreground"
        >
          {message}
        </span>
      ) : null}
      <Dialog
        open={expanded}
        onOpenChange={(open) => {
          if (open) expand();
          else closeViewer();
        }}
        onOpenChangeComplete={(open) => {
          if (open || !pendingViewerAction) return;
          const pending = pendingViewerAction;
          setPendingViewerAction(null);
          if (mounted.current) run(pending);
        }}
      >
        <DialogPopup
          finalFocus={pendingViewerAction ? false : undefined}
          bottomStickOnMobile={false}
          layout="visual"
        >
          <DialogHeader layout="visual">
            <span className="min-w-0 flex-1">
              <DialogTitle dir="auto" size="compact">
                <span className="block truncate">{props.displayName}</span>
              </DialogTitle>
              <DialogDescription className="sr-only">
                <T>Expanded image. Pinch or Control-scroll to zoom.</T>
              </DialogDescription>
            </span>
            {menu}
          </DialogHeader>
          {message ? (
            <span role="status" className="border-b px-4 py-2 text-xs text-muted-foreground">
              {message}
            </span>
          ) : null}
          {viewer?.url ? (
            <PreviewImageSurface
              className={cn("min-h-0 flex-1", BACKGROUND_CLASS[background])}
              crossOrigin={props.imageCrossOrigin}
              source={{
                url: viewer.url,
                alt: props.alt,
                loadKey: String(viewer.request),
                ...(props.revisionKey ? { revisionKey: props.revisionKey } : {}),
              }}
              onLoadError={() => {
                setViewer((current) =>
                  current?.request === viewer.request
                    ? {
                        ...current,
                        url: null,
                        error: messages(msg("Unable to display this image")),
                      }
                    : current,
                );
                props.onLoadError?.();
              }}
            />
          ) : (
            <span
              role="status"
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground"
            >
              {viewer?.error ? viewer.error : gt`Loading image…`}
              {viewer?.error ? (
                <Button type="button" size="xs" variant="outline" onClick={loadViewer}>
                  <T>Try again</T>
                </Button>
              ) : null}
            </span>
          )}
        </DialogPopup>
      </Dialog>
    </>
  );
}
