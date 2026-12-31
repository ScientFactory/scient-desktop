import { DirectionProvider, useDirection } from "@base-ui/react/direction-provider";
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";

import { cn } from "~/lib/utils";

function getVirtualizedScrollFadeClassName({ top, bottom }: { top: boolean; bottom: boolean }) {
  if (!top && !bottom) return undefined;

  return cn(
    "virtualized-scroll-fade [--fade-size:1.5rem]",
    top &&
      bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,transparent,black_var(--fade-size),black_calc(100%-var(--fade-size)),transparent)]",
    top &&
      !bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,transparent,black_var(--fade-size))]",
    !top &&
      bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,black_calc(100%-var(--fade-size)),transparent)]",
  );
}

function ScrollArea({
  className,
  children,
  scrollFade = false,
  scrollFadePadding = true,
  scrollbarGutter = false,
  hideScrollbars = false,
  persistentHorizontalScrollbar = false,
  chainVerticalScroll = false,
  observeContent = false,
  dir,
  radius = "inherit",
  viewportTabIndex,
  focusRing = true,
  ...props
}: ScrollAreaPrimitive.Root.Props & {
  /**
   * "horizontal" is for content that only overflows sideways and can be very tall: it uses one
   * gradient, because Chromium rasterizes the four-sided mask slowly at some subpixel heights.
   */
  scrollFade?: boolean | "horizontal";
  scrollFadePadding?: boolean;
  scrollbarGutter?: boolean;
  hideScrollbars?: boolean;
  /** Shows the horizontal scrollbar at rest while content overflows sideways, even with `hideScrollbars`. */
  persistentHorizontalScrollbar?: boolean;
  chainVerticalScroll?: boolean;
  observeContent?: boolean;
  radius?: "inherit" | "none";
  viewportTabIndex?: number;
  /**
   * Off for a pane whose own contents take the keys, where a ring would only outline the
   * whole pane, clipped at its edges. Such a pane is then no Tab stop either, so Tab never
   * lands on something it cannot show; a click still focuses it.
   */
  focusRing?: boolean;
}) {
  const inheritedDirection = useDirection();
  const direction = dir === "rtl" || dir === "ltr" ? dir : inheritedDirection;

  return (
    <DirectionProvider direction={direction}>
      <ScrollAreaPrimitive.Root
        className={cn(
          "relative size-full min-h-0 overflow-hidden",
          radius === "none" ? "rounded-none" : "rounded-[inherit]",
          className,
        )}
        dir={dir}
        {...props}
      >
        <ScrollAreaPrimitive.Viewport
          {...(viewportTabIndex === undefined
            ? focusRing
              ? {}
              : { tabIndex: -1 }
            : { tabIndex: viewportTabIndex })}
          className={cn(
            "h-full max-h-[inherit] overflow-auto overscroll-contain rounded-[inherit] outline-none data-has-overflow-x:overscroll-x-contain",
            focusRing &&
              "transition-shadow focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
            chainVerticalScroll && "overscroll-y-auto",
            scrollFade && "focus-visible:mask-none [--fade-size:1.5rem]",
            scrollFade === true &&
              // oxlint-disable-next-line t3code/no-physical-direction-classes -- the fork's rtl: override below swaps the side fades
              "mask-t-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-y-start)))] mask-b-from-[calc(100%-min(var(--fade-bottom-size),var(--scroll-area-overflow-y-end)))] mask-l-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-x-start)))] mask-r-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-x-end)))]",
            // SCIENT-FORK:START — Base UI measures the x overflow from the start edge, the right
            // one right to left, so the left fade follows the end overflow there.
            scrollFade === true &&
              "rtl:mask-l-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-x-end)))] rtl:mask-r-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-x-start)))]",
            // SCIENT-FORK:END
            scrollFade === "horizontal" &&
              "mask-[linear-gradient(to_right,transparent,black_min(var(--fade-size),var(--scroll-area-overflow-x-start)),black_calc(100%-min(var(--fade-size),var(--scroll-area-overflow-x-end))),transparent)] mask-no-repeat",
            // SCIENT-FORK: right to left, the start edge is the right one.
            scrollFade === "horizontal" &&
              "rtl:mask-[linear-gradient(to_left,transparent,black_min(var(--fade-size),var(--scroll-area-overflow-x-start)),black_calc(100%-min(var(--fade-size),var(--scroll-area-overflow-x-end))),transparent)]",
            scrollFade && "[--fade-bottom-size:1.5rem]",
            scrollFade && scrollFadePadding && "scroll-p-[var(--fade-size)]",
            scrollFade && !scrollFadePadding && "has-focus-visible:mask-none",
            scrollbarGutter && "scrollbar-gutter-stable",
            hideScrollbars &&
              "[-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          )}
          data-slot="scroll-area-viewport"
        >
          {observeContent || persistentHorizontalScrollbar ? (
            // Base UI only observes content resizes through Content. Its fit-content default is needed
            // to notice sideways growth; elsewhere minWidth overrides it.
            <ScrollAreaPrimitive.Content
              style={persistentHorizontalScrollbar ? undefined : { minWidth: 0 }}
            >
              {children}
            </ScrollAreaPrimitive.Content>
          ) : (
            children
          )}
        </ScrollAreaPrimitive.Viewport>
        {!hideScrollbars && <ScrollBar orientation="vertical" />}
        {(!hideScrollbars || persistentHorizontalScrollbar) && (
          <ScrollBar
            orientation="horizontal"
            className={
              persistentHorizontalScrollbar
                ? "opacity-100 [--app-scrollbar-thumb:color-mix(in_srgb,var(--muted-foreground)_60%,transparent)] [--app-scrollbar-thumb-hover:color-mix(in_srgb,var(--muted-foreground)_80%,transparent)]"
                : undefined
            }
          />
        )}
        {!hideScrollbars && <ScrollAreaPrimitive.Corner data-slot="scroll-area-corner" />}
      </ScrollAreaPrimitive.Root>
    </DirectionProvider>
  );
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: ScrollAreaPrimitive.Scrollbar.Props) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      className={cn(
        "flex opacity-0 transition-opacity delay-300 data-[orientation=horizontal]:mx-1 data-[orientation=horizontal]:mb-px data-[orientation=horizontal]:h-1.5 data-[orientation=vertical]:my-1 data-[orientation=vertical]:me-px data-[orientation=vertical]:w-1.5 data-[orientation=horizontal]:flex-col data-hovering:opacity-100 data-scrolling:opacity-100 data-hovering:delay-0 data-scrolling:delay-0 data-hovering:duration-100 data-scrolling:duration-100",
        className,
      )}
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        className="relative flex-1 rounded-full bg-[var(--app-scrollbar-thumb)] transition-colors hover:bg-[var(--app-scrollbar-thumb-hover)]"
        data-slot="scroll-area-thumb"
      />
    </ScrollAreaPrimitive.Scrollbar>
  );
}

export { getVirtualizedScrollFadeClassName, ScrollArea, ScrollBar };
