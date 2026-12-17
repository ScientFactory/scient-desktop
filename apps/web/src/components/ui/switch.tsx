import { Switch as SwitchPrimitive } from "@base-ui/react/switch";

import { cn } from "~/lib/utils";

// SCIENT-FORK:START — the thumb, keyed on its own data-checked, starts at the inline start and slides
// to the end; the menu's switch item draws the same thumb.
export const switchThumbTravel =
  "ltr:origin-left rtl:origin-right ltr:data-checked:origin-right rtl:data-checked:origin-left data-checked:translate-x-[calc(var(--thumb-size)-4px)] rtl:data-checked:-translate-x-[calc(var(--thumb-size)-4px)]";
// SCIENT-FORK:END

function Switch({
  className,
  size = "default",
  motion = "default",
  mixed = false,
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: "default" | "sm" | "xs";
  motion?: "default" | "none";
  mixed?: boolean;
}) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        "inline-flex h-[calc(var(--thumb-size)+2px)] w-[calc(var(--thumb-size)*2-2px)] shrink-0 cursor-pointer items-center rounded-full p-[2px] outline-none transition-[background-color,box-shadow] duration-200 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background data-checked:bg-primary data-checked:focus-visible:ring-primary-foreground data-checked:focus-visible:ring-offset-ring data-unchecked:bg-input data-disabled:cursor-not-allowed data-disabled:opacity-64 data-[mixed]:bg-input forced-colors:border forced-colors:p-px forced-colors:data-checked:bg-[Highlight]",
        size === "xs"
          ? "[--thumb-size:12px]"
          : size === "sm"
            ? "[--thumb-size:--spacing(4)] sm:[--thumb-size:--spacing(3.5)]"
            : "[--thumb-size:--spacing(5)] sm:[--thumb-size:--spacing(4)]",
        motion === "none" && "transition-none",
        className,
      )}
      data-size={size}
      data-motion={motion}
      data-slot="switch"
      data-mixed={mixed ? "" : undefined}
      // Base UI overwrites aria-checked even with undefined; pass it only for mixed state.
      {...(mixed ? { "aria-checked": "mixed" as const } : {})}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "pointer-events-none block size-[calc(var(--thumb-size)-2px)] shrink-0 in-[[role=switch]:active,[data-slot=label]:active,[data-slot=field-label]:active]:not-data-disabled:scale-x-110 in-[[role=switch]:active,[data-slot=label]:active,[data-slot=field-label]:active]:rounded-[var(--thumb-size)/calc(var(--thumb-size)*1.1)] rounded-(--thumb-size) bg-background shadow-sm/5 dark:data-unchecked:bg-muted-foreground [transition:translate_.15s,border-radius_.15s,scale_.1s_.1s,transform-origin_.15s] forced-colors:bg-[CanvasText]! forced-colors:data-checked:bg-[HighlightText]!",
          // SCIENT-FORK:START
          switchThumbTravel,
          // SCIENT-FORK:END
          mixed &&
            "translate-x-[calc((var(--thumb-size)-4px)/2)] opacity-70 data-checked:translate-x-[calc((var(--thumb-size)-4px)/2)]",
          // SCIENT-FORK:START
          mixed &&
            "rtl:-translate-x-[calc((var(--thumb-size)-4px)/2)] rtl:data-checked:-translate-x-[calc((var(--thumb-size)-4px)/2)]",
          // SCIENT-FORK:END
          motion === "none" && "transition-none",
        )}
        data-slot="switch-thumb"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
