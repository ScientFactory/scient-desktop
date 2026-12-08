import { useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { observeResize } from "../../lib/observeResize";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * Fades the last characters of a clipped label instead of replacing them with
 * an ellipsis, so the visible part of a long version keeps its own text.
 */
const OVERFLOW_FADE_MASK_CLASS =
  // oxlint-disable-next-line t3code/no-physical-direction-classes -- the label is dir="ltr": its tail is always on the right
  "[mask-image:linear-gradient(to_right,black_calc(100%-2.5ch),transparent)]";

/**
 * A provider version that stays on one line. When the row is too narrow the
 * tail fades out and the full version is shown on hover or keyboard focus; a
 * version that fits renders unchanged. `data-overflowing` is absent until the
 * first measurement.
 */
export function ProviderVersionLabel(props: {
  readonly version: string;
  readonly className?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const [measurement, setMeasurement] = useState<{
    readonly version: string;
    readonly overflowing: boolean;
  } | null>(null);
  const version = props.version;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ResizeObserver on the label element measures overflow for each version
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    // The observer reports the initial size too, so a label that starts
    // clipped fades without a separate measurement. A new version can clip
    // without resizing the label, so each version is observed afresh.
    return observeResize(element, () => {
      setMeasurement({ version, overflowing: element.scrollWidth > element.clientWidth });
    });
  }, [version]);

  // A measurement of an earlier version says nothing about this one.
  const overflowing = measurement?.version === version ? measurement.overflowing : null;

  return (
    <Tooltip disabled={!overflowing}>
      <TooltipTrigger
        render={
          <code
            ref={ref}
            data-overflowing={overflowing ?? undefined}
            // SCIENT-FORK: a version reads left to right, so its clipped tail is on the right.
            dir="ltr"
            // Only a clipped version hides text, so only it needs a focus stop.
            tabIndex={overflowing ? 0 : undefined}
            className={cn(
              "min-w-0 overflow-hidden whitespace-nowrap",
              overflowing && OVERFLOW_FADE_MASK_CLASS,
              props.className,
            )}
          />
        }
      >
        {props.version}
      </TooltipTrigger>
      <TooltipPopup variant="code">{props.version}</TooltipPopup>
    </Tooltip>
  );
}
