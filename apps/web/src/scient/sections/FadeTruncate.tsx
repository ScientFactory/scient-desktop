import { useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";

/**
 * Single-line text that fades out at its trailing edge instead of showing an
 * ellipsis. The fade appears only while the text overflows, and follows the
 * container as it resizes.
 */
export function FadeTruncate(props: { readonly text: string; readonly className?: string }) {
  const [overflowing, setOverflowing] = useState(false);
  // The observer reports once on attach and again on every resize.
  const observe = (element: HTMLSpanElement | null) => {
    if (element === null) return;
    return observeResize(element, () => {
      setOverflowing(element.scrollWidth > element.clientWidth + 1);
    });
  };

  return (
    <span
      // New text can overflow without resizing the box; remounting re-measures.
      key={props.text}
      ref={observe}
      className={cn(
        "min-w-0 overflow-hidden whitespace-nowrap",
        overflowing &&
          "ltr:[mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] rtl:[mask-image:linear-gradient(to_left,black_calc(100%-1.5rem),transparent)]",
        props.className,
      )}
    >
      {props.text}
    </span>
  );
}
