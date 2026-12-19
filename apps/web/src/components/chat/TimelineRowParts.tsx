import { TracePathTooltipEnabled } from "~/scient/presentation/TracePathLabel.context";
import { useMessages } from "gt-react";
import { createContext, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ownDirectionProps } from "~/scient/bidi/interfaceDirection";

export const MESSAGE_HEADING_LEVEL = 3;

/** How headings name the thread owner's messages. Unset, the reader is the owner: "You". */
export const OwnerMessageAuthorContext = createContext<string | undefined>(undefined);

export function MessageAuthorHeading({ children }: { children: string }) {
  return <h3 className="sr-only select-none">{children}</h3>;
}

export function TimelineRowTimestamp({
  createdAt,
  timestampFormat,
  className,
  alwaysVisible = false,
}: {
  createdAt: string;
  timestampFormat: TimestampFormat;
  className?: string;
  alwaysVisible?: boolean;
}) {
  const m = useMessages();
  const time = formatDayAwareTimestamp(createdAt, timestampFormat, undefined, undefined, m);
  return (
    <SharedTooltipTrigger
      holdPositionOnExit={!alwaysVisible}
      render={
        <span
          // The host-locale time ("3:50 PM") keeps its own order in a right-to-left interface.
          {...ownDirectionProps(time)}
          className={cn(
            "pointer-events-none absolute me-1 shrink-0 whitespace-nowrap rounded-md text-muted-foreground text-xs tabular-nums opacity-0 group-hover/timeline-row:pointer-events-auto group-hover/timeline-row:static group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:pointer-events-auto group-focus-within/timeline-row:static group-focus-within/timeline-row:opacity-100",
            alwaysVisible && "pointer-events-auto static opacity-100",
            className,
          )}
        />
      }
      label={formatChatTimestampTooltip(createdAt, timestampFormat, m)}
    >
      {time}
    </SharedTooltipTrigger>
  );
}

/** When a message was sent, under it; the host-locale time keeps its own order. */
export function MessageTimestamp({
  at,
  timestampFormat,
}: {
  at: string;
  timestampFormat: TimestampFormat;
}) {
  const m = useMessages();
  const time = formatDayAwareTimestamp(at, timestampFormat, undefined, undefined, m);
  return (
    <SharedTooltipTrigger
      render={
        <p {...ownDirectionProps(time)} className="text-muted-foreground text-xs tabular-nums" />
      }
      label={formatChatTimestampTooltip(at, timestampFormat, m)}
    >
      {time}
    </SharedTooltipTrigger>
  );
}

export function ActivityShimmerOverlay({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  // SCIENT-FORK:START — the light's copy of a label shows no path tooltip of its own.
  return (
    <TracePathTooltipEnabled value={false}>
      <span
        aria-hidden
        className="live-activity-focus pointer-events-none absolute inset-y-0 select-none"
      >
        <span className="live-activity-focus-counter block">
          <span className={cn("live-activity-focus-aligned block text-foreground", className)}>
            {children}
          </span>
        </span>
      </span>
    </TracePathTooltipEnabled>
  );
  // SCIENT-FORK:END
}
