import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

export function StartTruncatedPath({ path, className }: { path: string; className?: string }) {
  return (
    <SharedTooltipTrigger
      render={
        // SCIENT-FORK:START — `dir="rtl"` only moves the ellipsis to the path's start. The text
        // lines up with the interface's start side, which only the root's `dir` tells here.
        <span
          className={cn(
            "min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [:root:not([dir=rtl])_&]:text-left [:root[dir=rtl]_&]:text-right",
            className,
          )}
          dir="rtl"
        />
        // SCIENT-FORK:END
      }
      label={path}
      variant="path"
    >
      <bdi>{path}</bdi>
    </SharedTooltipTrigger>
  );
}
