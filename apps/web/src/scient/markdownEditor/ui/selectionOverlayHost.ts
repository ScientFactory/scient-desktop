import { useLayoutEffect, useState } from "react";

import { usePortalContainer } from "~/components/ui/portal-container";

/**
 * A plain element under the portal container for as long as the caller is mounted, holding one
 * floating selection bar. Showing or hiding the bar then changes only this element's children:
 * adding or removing a child of the body restyled every block of a long document on a keystroke.
 */
export function useSelectionOverlayHost(enabled = true): HTMLElement | null {
  const container = usePortalContainer();
  const [host] = useState(() => {
    if (typeof document === "undefined") return null;
    return (container?.ownerDocument ?? document).createElement("div");
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attach the portal node to the current window while the bar is available
  useLayoutEffect(() => {
    if (!enabled || !host) return;
    (container ?? document.body).append(host);
    return () => host.remove();
  }, [container, enabled, host]);
  return enabled ? host : null;
}
