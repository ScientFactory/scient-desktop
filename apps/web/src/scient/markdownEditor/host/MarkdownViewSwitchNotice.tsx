import { useGT, T } from "gt-react";
import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { FileNotice } from "~/scient/fileSurfaces/FileNotice";

import type {
  MarkdownViewKind,
  MarkdownViewSwitch,
  MarkdownViewSwitchStatus,
} from "./markdownViewSwitch";
import type { MarkdownViewPendingUpload } from "./MarkdownPairedViews";

/** A preparation shorter than this is not shown at all, so ordinary switches look unchanged. */
const MARKDOWN_SWITCH_PROGRESS_DELAY_MS = 300;

/**
 * What a switch between a document's views is waiting on, when the writer would notice: a
 * preparation that takes a while (with Stop; the current view keeps taking input meanwhile), or a
 * view that could not show the text (with Retry). Raw errors stay out. A switch held by input
 * the current view must keep is explained by the document's own notice, so nothing shows here.
 */
export function MarkdownViewSwitchNotice({
  viewSwitch,
  status,
}: {
  readonly viewSwitch: MarkdownViewSwitch;
  readonly status: MarkdownViewSwitchStatus;
}) {
  const gt = useGT();
  const waitingFor =
    status.kind === "preparing" || status.kind === "deferred" ? status.target : null;
  // The view whose preparation has lasted long enough to show; reset when it stops waiting.
  const [shownFor, setShownFor] = useState<MarkdownViewKind | null>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  // Keyed on the target, not the status object: a preparation retried behind newer input keeps
  // the progress it already shows instead of hiding it again.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows a waiting switch only once it has lasted long enough to notice
  useEffect(() => {
    if (waitingFor === null) return;
    const timer = setTimeout(() => setShownFor(waitingFor), MARKDOWN_SWITCH_PROGRESS_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setShownFor(null);
    };
  }, [waitingFor]);

  // A press with the pointer leaves focus and the caret in the view that keeps input.
  const keepEditorFocus = (event: { preventDefault(): void }) => event.preventDefault();
  // A button reached with the keyboard hands focus back to that view, at its caret.
  const settle = (action: () => void) => {
    const hadFocus =
      regionRef.current?.contains(regionRef.current.ownerDocument.activeElement) === true;
    action();
    // After React has removed the focused button, so the editor's own focus request is not undone.
    if (hadFocus) queueMicrotask(() => viewSwitch.focusActive());
  };

  const progress =
    waitingFor !== null && shownFor === waitingFor
      ? waitingFor === "source"
        ? gt`Opening markdown source…`
        : gt`Opening rendered markdown…`
      : null;
  // Always mounted and empty while nothing waits, so the progress is announced when it appears.
  const announcement = (
    <div role="status" className="sr-only" data-markdown-switch-announcement="">
      {progress}
    </div>
  );

  if (progress !== null) {
    return (
      <>
        {announcement}
        <div
          ref={regionRef}
          data-markdown-switch-status="preparing"
          className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-1.5 scient-reading-micro text-foreground"
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-3.5 shrink-0 animate-spin text-muted-foreground"
          />
          <span aria-hidden="true" className="min-w-0 flex-1 truncate">
            {progress}
          </span>
          <Button
            size="xs"
            variant="outline"
            onMouseDown={keepEditorFocus}
            onClick={() => settle(viewSwitch.cancel)}
          >
            <T context="button, stops switching to the other view of the document">Stop</T>
          </Button>
        </div>
      </>
    );
  }

  if (status.kind !== "failed") return announcement;
  const label =
    status.target === "source"
      ? gt`Couldn’t show markdown source`
      : gt`Couldn’t show rendered markdown`;
  const detail =
    status.target === "source"
      ? gt`Your text is unchanged.`
      : gt`Your text is unchanged and stays editable as source.`;
  return (
    <>
      {announcement}
      <div ref={regionRef} data-markdown-switch-status="failed" className="contents">
        {/* An alert: announced as it appears. */}
        <FileNotice label={label} detail={detail}>
          <Button size="xs" onClick={() => viewSwitch.retry()}>
            <T>Retry</T>
          </Button>
          <Button size="xs" variant="ghost-muted" onClick={() => settle(viewSwitch.cancel)}>
            <T context="button, hides a message">Dismiss</T>
          </Button>
        </FileNotice>
      </div>
    </>
  );
}

/**
 * A shown Rendered view whose long text is still being parsed for its first opening: said once
 * it has lasted long enough to notice, with the way to Source, which opens at once.
 */
export function MarkdownRenderedOpeningNotice({
  viewSwitch,
}: {
  readonly viewSwitch: MarkdownViewSwitch;
}) {
  const gt = useGT();
  const [shown, setShown] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows the opening only once it has lasted long enough to notice
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), MARKDOWN_SWITCH_PROGRESS_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  const progress = shown ? gt`Opening rendered markdown…` : null;
  return (
    <>
      {/* Always mounted, so the progress is announced when it appears. */}
      <div role="status" className="sr-only" data-markdown-opening-announcement="">
        {progress}
      </div>
      {progress === null ? null : (
        <div
          data-markdown-rendered-opening=""
          className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-1.5 scient-reading-micro text-foreground"
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-3.5 shrink-0 animate-spin text-muted-foreground"
          />
          <span aria-hidden="true" className="min-w-0 flex-1 truncate">
            {progress}
          </span>
          <Button size="xs" variant="outline" onClick={() => viewSwitch.request("source")}>
            <T>Show markdown source</T>
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * Images a hidden view is still adding: uploading, or uploaded and waiting to go in where they
 * were dropped once that view is shown. Each can be cancelled from here.
 */
export function MarkdownHiddenUploads({
  uploads,
  onCancel,
}: {
  readonly uploads: ReadonlyArray<MarkdownViewPendingUpload>;
  readonly onCancel: (id: string) => void;
}) {
  const gt = useGT();
  return (
    <ul
      role="status"
      data-markdown-hidden-uploads=""
      className="flex min-w-0 shrink-0 flex-col border-b border-border bg-card px-3 py-1 scient-reading-micro text-foreground"
    >
      {uploads.map((upload) => (
        <li key={upload.id} className="flex min-w-0 items-center gap-2 py-0.5">
          {upload.ready ? null : (
            <LoaderCircle
              aria-hidden="true"
              className="size-3.5 shrink-0 animate-spin text-muted-foreground"
            />
          )}
          <span className="min-w-0 flex-1 truncate">
            {upload.ready
              ? gt`“${{ file: upload.fileName }}” goes in when you show rendered markdown`
              : gt`Adding “${{ file: upload.fileName }}”…`}
          </span>
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={gt`Cancel adding ${{ file: upload.fileName }}`}
            onClick={() => onCancel(upload.id)}
          >
            <T>Cancel</T>
          </Button>
        </li>
      ))}
    </ul>
  );
}
