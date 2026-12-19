import { ChevronRightIcon, FileQuestionIcon, type LucideIcon } from "lucide-react";
import {
  useEffect,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { readFilePreviewSize } from "@t3tools/client-runtime/file-preview";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { resolveEventKeys } from "@t3tools/shared/keybindingMatching";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { RefreshIcon } from "~/components/ui/refresh-icon";

import { T, useGT, useMessages } from "gt-react";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { Spinner } from "~/components/ui/spinner";
import { Button } from "~/components/ui/button";
import { Toggle } from "~/components/ui/toggle";
import { DIFF_SURFACE_THEME_UNSAFE_CSS } from "~/lib/diffRendering";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { cn, isMacPlatform } from "~/lib/utils";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

export const FILE_SURFACE_SUBHEADER_CLASS =
  "flex h-10 min-h-10 shrink-0 items-center gap-2 border-b border-border/60 bg-background px-3 in-data-[preview-panel-mode=inline]:mb-3 in-data-[preview-panel-mode=inline]:h-7 in-data-[preview-panel-mode=inline]:min-h-7 in-data-[preview-panel-mode=inline]:border-b-transparent";

export const FILE_LINK_REVEAL_ATTRIBUTE = "data-file-link-reveal";

export const FILE_LINK_REVEAL_UNSAFE_CSS = `
  ${DIFF_SURFACE_THEME_UNSAFE_CSS}

  diffs-container {
    --diffs-bg: var(--code-background, var(--background)) !important;
    --diffs-light-bg: var(--code-background, var(--background)) !important;
    --diffs-dark-bg: var(--code-background, var(--background)) !important;
    background-color: var(--code-background, var(--background)) !important;
    color: var(--code-foreground, var(--foreground)) !important;
  }

  /* Tint through --diffs-line-bg, not background-color. The editor paints row
     tints on a layer below its text selection; a background on the row itself
     covers the selection and makes selected text on this line invisible. */
  [${FILE_LINK_REVEAL_ATTRIBUTE}][data-line] {
    --diffs-line-bg: light-dark(
      color-mix(
        in lab,
        var(--diffs-computed-diff-line-bg) 82%,
        var(--diffs-bg-selection-override, var(--diffs-selection-base))
      ),
      color-mix(
        in lab,
        var(--diffs-computed-diff-line-bg) 75%,
        var(--diffs-bg-selection-override, var(--diffs-selection-base))
      )
    ) !important;
  }

  [${FILE_LINK_REVEAL_ATTRIBUTE}][data-column-number] {
    background-color: light-dark(
      color-mix(
        in lab,
        var(--diffs-computed-diff-line-bg) 75%,
        var(--diffs-bg-selection-number-override, var(--diffs-selection-base))
      ),
      color-mix(
        in lab,
        var(--diffs-computed-diff-line-bg) 60%,
        var(--diffs-bg-selection-number-override, var(--diffs-selection-base))
      )
    ) !important;
    color: var(--diffs-selection-number-fg) !important;
  }
`;

export function FileSurfaceAction(props: {
  readonly label: string;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  /** Keeps a disabled button focusable, so pressing it does not drop keyboard focus. */
  readonly focusableWhenDisabled?: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  const pressed = props.pressed;
  const disabled = props.disabled ?? false;
  const focusable = disabled && props.focusableWhenDisabled === true;
  return (
    <SharedTooltipTrigger
      render={
        pressed === undefined ? (
          <Button
            type="button"
            className="shrink-0"
            disabled={disabled && !focusable}
            aria-disabled={focusable || undefined}
            onClick={focusable ? undefined : props.onPress}
            aria-label={props.label}
            variant="ghost"
            size="icon-sm"
          >
            {props.children}
          </Button>
        ) : (
          <Toggle
            className="shrink-0"
            pressed={pressed}
            disabled={props.disabled ?? false}
            onPressedChange={props.onPress}
            aria-label={props.label}
            variant="ghost"
            size="sm"
          >
            {props.children}
          </Toggle>
        )
      }
      label={props.label}
    />
  );
}

export function FileSurfaceNotice(props: { readonly children: ReactNode }) {
  return (
    <div
      role="status"
      className="shrink-0 border-b border-warning/20 bg-warning-surface px-3 py-1.5 scient-reading-micro text-warning-foreground"
    >
      {props.children}
    </div>
  );
}

export function FileSurfaceLoading(props: { readonly className?: string }) {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Loading file`}
      className={cn(
        "flex min-h-0 flex-1 items-center justify-center text-muted-foreground",
        props.className,
      )}
    >
      <Spinner size="lg" />
    </div>
  );
}

interface FileDownloadSize {
  readonly src?: string | undefined;
  readonly sizeBytes?: number | undefined;
}

function FilePreviewDownloadSize({ src, sizeBytes }: FileDownloadSize) {
  const messages = useMessages();
  const locale = useFormattingLocale();
  const [headerSize, setHeaderSize] = useState<number>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read missing file metadata without downloading the body.
  useEffect(() => {
    if ((sizeBytes ?? 0) > 0 || !src) return;
    const controller = new AbortController();
    void readFilePreviewSize(src, controller.signal).then((size) => {
      if (!controller.signal.aborted) setHeaderSize(size);
    });
    return () => controller.abort();
  }, [src, sizeBytes]);
  const size = (sizeBytes || headerSize) ?? 0;
  return size > 0 ? (
    <p className="text-xs text-muted-foreground tabular-nums">
      {formatAttachmentSize(size, messages, locale)}
    </p>
  ) : null;
}

/**
 * The one centered state a file surface shows instead of a file: a failure, or
 * a file that has no preview. Calm by design: a muted icon, a short title and
 * description, one recovery action, and the raw error only behind Details.
 */
export function FileSurfaceMessage(props: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly details?: string | null;
  readonly icon?: LucideIcon;
  readonly onRetry?: (() => void) | undefined;
  /** Replaces Try again for a file over the preview size limit; shows the file size. */
  readonly onLoadAnyway?: (() => void) | undefined;
  readonly downloadSize?: FileDownloadSize | undefined;
  readonly retrying?: boolean;
  /** "alert" announces a failure; "status" is for a neutral no-preview state. */
  readonly role?: "alert" | "status";
  readonly children?: ReactNode;
}) {
  const Icon = props.icon ?? FileQuestionIcon;
  const retrying = props.retrying ?? false;
  const action = props.onLoadAnyway ?? props.onRetry;
  return (
    <div
      role={props.role ?? "status"}
      className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col items-center justify-center-safe overflow-y-auto px-6 py-8"
    >
      <div className="flex w-full max-w-80 flex-col items-center gap-3 text-center scient-reading-ui">
        <Icon className="size-6 shrink-0 text-muted-foreground/70" aria-hidden="true" />
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium text-balance text-foreground">{props.title}</p>
          {props.description ? (
            <p className="text-xs leading-relaxed text-balance text-muted-foreground">
              {props.description}
            </p>
          ) : null}
          {props.onLoadAnyway && props.downloadSize ? (
            <FilePreviewDownloadSize key={props.downloadSize.src} {...props.downloadSize} />
          ) : null}
        </div>
        {action || props.children ? (
          <div className="flex flex-wrap justify-center gap-2">
            {props.onLoadAnyway ? (
              <Button type="button" size="xs" variant="outline" onClick={props.onLoadAnyway}>
                <T>Load anyway</T>
              </Button>
            ) : props.onRetry ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={props.onRetry}
                disabled={retrying}
                aria-busy={retrying}
              >
                <RefreshIcon size="xs" refreshing={retrying} />
                <T>Try again</T>
              </Button>
            ) : null}
            {props.children}
          </div>
        ) : null}
        {props.details ? (
          <div className="flex w-full flex-col items-center scient-reading-micro">
            <Collapsible className="flex w-full flex-col items-center">
              <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <ChevronRightIcon
                  className="size-3 transition-transform duration-150 group-data-panel-open:rotate-90 rtl:-scale-x-100 rtl:group-data-panel-open:scale-x-100 motion-reduce:transition-none"
                  aria-hidden="true"
                />
                <T>Details</T>
              </CollapsibleTrigger>
              <CollapsiblePanel motion="fast" className="w-full">
                <pre
                  dir="auto"
                  className="mt-2 max-h-40 w-full overflow-auto rounded-md bg-muted/50 px-2.5 py-2 text-start font-mono leading-relaxed break-words whitespace-pre-wrap text-muted-foreground select-text"
                >
                  {props.details}
                </pre>
              </CollapsiblePanel>
            </Collapsible>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** A file surface that failed to load; announced, and retryable when a retry can help. */
export function FileSurfaceFailure(props: {
  readonly title: string;
  readonly description: ReactNode;
  readonly details?: string | null;
  readonly icon?: LucideIcon;
  readonly onRetry?: (() => void) | undefined;
  readonly onLoadAnyway?: (() => void) | undefined;
  readonly downloadSize?: FileDownloadSize | undefined;
  readonly retrying?: boolean;
  readonly children?: ReactNode;
}) {
  return <FileSurfaceMessage {...props} role="alert" />;
}

export function isScopedSelectAllEvent(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.nativeEvent.isComposing) return false;
  const mac = isMacPlatform(navigator.platform);
  // React bubbles keys from portaled children (the image dialog) through this surface.
  return (
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.shiftKey &&
    !event.altKey &&
    resolveEventKeys(event).has("a") &&
    isElementOfAnyWindow(event.target) &&
    event.currentTarget.contains(event.target)
  );
}

/** Cmd/Ctrl+A inside a preview selects only that preview, not the whole app. */
export function selectRenderedContentOnSelectAll(event: ReactKeyboardEvent<HTMLElement>) {
  // composedPath()[0] sees inputs inside shadow roots, such as a code cell's Find bar.
  const origin = event.nativeEvent.composedPath()[0];
  if (
    !isScopedSelectAllEvent(event) ||
    (origin && isElementOfAnyWindow(origin) && origin.matches("input, textarea"))
  ) {
    return;
  }
  event.preventDefault();
  event.currentTarget.ownerDocument.getSelection()?.selectAllChildren(event.currentTarget);
}
