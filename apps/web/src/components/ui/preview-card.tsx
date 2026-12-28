import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";

import { cn } from "~/lib/utils";
// SCIENT-FORK: a card opened from an English surface keeps its language and direction.
import { usePortalInterfaceProps } from "~/scient/bidi/EnglishInterfaceScope";
import { usePortalContainer } from "./portal-container";

const PreviewCard = PreviewCardPrimitive.Root;

function PreviewCardTrigger(props: PreviewCardPrimitive.Trigger.Props) {
  return <PreviewCardPrimitive.Trigger data-slot="preview-card-trigger" {...props} />;
}

function PreviewCardPopup({
  // SCIENT-FORK: link previews mount only after intent.
  anchor,
  className,
  align = "start",
  side = "top",
  sideOffset = 6,
  radius = "default",
  ...props
}: PreviewCardPrimitive.Popup.Props & {
  anchor?: PreviewCardPrimitive.Positioner.Props["anchor"];
  align?: PreviewCardPrimitive.Positioner.Props["align"];
  side?: PreviewCardPrimitive.Positioner.Props["side"];
  sideOffset?: PreviewCardPrimitive.Positioner.Props["sideOffset"];
  radius?: "default" | "small";
}) {
  return (
    <PreviewCardPrimitive.Portal
      container={usePortalContainer()}
      // SCIENT-FORK: the opening surface's `dir` and `lang`, not `<html>`'s.
      {...usePortalInterfaceProps()}
    >
      <PreviewCardPrimitive.Positioner
        anchor={anchor}
        align={align}
        className="z-[140] max-w-(--available-width) data-anchor-hidden:pointer-events-none data-anchor-hidden:opacity-0"
        data-slot="preview-card-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <PreviewCardPrimitive.Popup
          className={cn(
            "origin-(--transform-origin) border bg-popover text-popover-foreground shadow-lg outline-none transition-[scale,opacity] data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0",
            radius === "small" ? "rounded-xs" : "rounded-lg",
            className,
          )}
          data-slot="preview-card-popup"
          {...props}
        />
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  );
}

export { PreviewCard, PreviewCardPopup, PreviewCardTrigger };
