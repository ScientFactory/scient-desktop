import type { ComponentProps } from "react";
import type { ResizableWidthHandlers } from "~/hooks/useResizableWidth";
import { cn } from "~/lib/utils";

interface Props extends Pick<
  ComponentProps<"div">,
  "tabIndex" | "onKeyDown" | "aria-valuenow" | "aria-valuemin" | "aria-valuemax"
> {
  handlers: ResizableWidthHandlers;
  className?: string;
  label?: string;
  panelEdge?: boolean;
}

export function RightPanelResizeHandle({
  handlers,
  className,
  label,
  panelEdge,
  ...separatorProps
}: Props) {
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      {...separatorProps}
      className={cn(
        // SCIENT-FORK: z-41 keeps the line above the browser page (30) and Scient's page corners (40).
        "cursor-platform-col-resize group absolute inset-y-0 z-41 touch-none select-none",
        // SCIENT-FORK: include the panel border, then grow inward to leave the chat scrollbar free.
        panelEdge
          ? "-start-px w-[calc(var(--scient-panel-grab)+1px)] [-webkit-app-region:no-drag]"
          : "start-0 w-1 any-pointer-coarse:w-2",
        className,
      )}
      {...handlers}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 rtl:translate-x-1/2 bg-transparent transition-colors duration-150 group-hover:bg-border group-focus-visible:bg-primary/60 group-active:bg-primary/60",
          panelEdge ? "start-px" : "start-0",
        )}
      />
    </div>
  );
}
