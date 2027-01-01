import { T, useGT, plural, part as gtPart } from "gt-react";
import { ChevronDownIcon, PaperclipIcon } from "lucide-react";

import { Button } from "../ui/button";

export function WorkspaceFileDropOverlay() {
  return (
    <div
      className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-primary/[0.035]"
      data-chat-workspace-drop-overlay="true"
    >
      <div
        role="status"
        className="flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
      >
        <PaperclipIcon className="size-4 text-primary" aria-hidden="true" />
        <T>Drop files to attach</T>
      </div>
    </div>
  );
}

/**
 * Sits `bottom` pixels up, clear of the composer and its attached banners. The summary names
 * what waits at the end of the timeline, which is out of view while it shows.
 */
export function ScrollToEndButton(props: {
  // SCIENT-FORK:START — the reader reports how many answers are below.
  readonly unreadBelowCount?: number;
  // SCIENT-FORK:END
  readonly bottom: number;
  readonly summary: string | null;
  readonly onScrollToEnd: () => void;
}) {
  const gt = useGT();
  const unreadBelowCount = props.unreadBelowCount ?? 0;
  return (
    <div
      className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex select-none justify-center py-1.5"
      style={{ bottom: props.bottom }}
    >
      <Button
        data-scroll-to-end="true"
        // SCIENT-FORK:START — the label says how many answers are unread below.
        aria-label={
          unreadBelowCount > 0
            ? gt`${plural({ count: unreadBelowCount }, { one: gtPart`Scroll to end, ${{ count: unreadBelowCount }} unread message below`, other: gtPart`Scroll to end, ${{ count: unreadBelowCount }} unread messages below` })}`
            : gt`Scroll to end`
        }
        // SCIENT-FORK:END
        onPointerDown={(event) => event.preventDefault()}
        onClick={props.onScrollToEnd}
        className="pointer-events-auto"
        size="xs"
        variant="glass"
      >
        <ChevronDownIcon className="size-3.5" />
        <T>Scroll to end</T>
        {props.summary === null ? null : (
          <span className="text-muted-foreground">
            <span aria-hidden>· </span>
            {props.summary}
          </span>
        )}
        {/* SCIENT-FORK:START — the unread count badge, on the button's corner. */}
        {unreadBelowCount > 0 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-1 -end-1 flex h-4 min-w-4 items-center justify-center rounded-full border border-info/20 bg-background/90 bg-linear-to-b from-info/5 to-info/5 px-1 text-3xs leading-none font-semibold text-info-foreground tabular-nums backdrop-blur-sm"
          >
            {unreadBelowCount > 99 ? "99+" : unreadBelowCount}
          </span>
        )}
        {/* SCIENT-FORK:END */}
      </Button>
    </div>
  );
}
