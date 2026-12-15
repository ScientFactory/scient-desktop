import type { DragEndEvent } from "@dnd-kit/core";
import { useEffect, useRef } from "react";

import type { RightPanelSurface } from "~/rightPanelStore";

interface Point {
  readonly x: number;
  readonly y: number;
  readonly detached: boolean;
  readonly screen: { x: number; y: number };
}

interface TrackedDrag {
  readonly point: () => Point | null;
  readonly stop: () => void;
}

const outsideWindow = (point: Point) =>
  point.x < 0 || point.y < 0 || point.x >= window.innerWidth || point.y >= window.innerHeight;

function trackPointer(start: Event): TrackedDrag {
  const tab =
    start.target instanceof Element ? start.target.closest<HTMLElement>("[data-active-tab]") : null;
  const strip = tab?.closest("[data-right-panel-tabbar]")?.getBoundingClientRect();
  const pointer = "pointerId" in start ? start.pointerId : undefined;
  const shadow = document.createElement("div");
  shadow.className =
    "pointer-events-none fixed top-0 z-[2147483647] max-w-60 truncate rounded-lg border border-border bg-background px-4 py-2 text-sm text-foreground shadow-xl";
  shadow.style.left = "0";
  shadow.textContent = tab?.innerText.trim() ?? "";
  shadow.setAttribute("aria-hidden", "true");
  shadow.dataset.detachedTab = "";
  if (tab && typeof pointer === "number" && tab.hasPointerCapture(pointer) === false) {
    try {
      tab.setPointerCapture(pointer);
    } catch {
      /* No active pointer for synthetic inputs. */
    }
  }
  let point: Point | null = null;
  const follow = (event: PointerEvent) => {
    if (pointer !== undefined && event.pointerId !== pointer) return;
    const y = event.clientY;
    const threshold = point?.detached ? 10 : 42;
    const detached = !!strip && (y < strip.top - threshold || y > strip.bottom + threshold);
    point = {
      x: event.clientX,
      y,
      detached,
      screen: { x: Math.round(event.screenX), y: Math.round(event.screenY) },
    };
    if (detached && tab) {
      if (!shadow.isConnected) document.body.append(shadow);
      shadow.style.transform = `translate3d(${event.clientX + 10}px,${y + 8}px,0)`;
      tab.style.opacity = "0.35";
    } else {
      shadow.remove();
      tab?.style.removeProperty("opacity");
    }
  };
  window.addEventListener("pointermove", follow, true);
  window.addEventListener("pointerup", follow, true);
  return {
    point: () => point,
    stop: () => {
      shadow.remove();
      tab?.style.removeProperty("opacity");
      if (tab && typeof pointer === "number" && tab.hasPointerCapture(pointer))
        tab.releasePointerCapture(pointer);
      window.removeEventListener("pointermove", follow, true);
      window.removeEventListener("pointerup", follow, true);
    },
  };
}

/**
 * Opens a tab dragged out of the app window in a window of its own, where it was dropped.
 * dnd-kit reports only the movement its modifiers allow, which stays in the tab strip, so the
 * pointer is followed here.
 */
export function useTabDragOut(
  surfaces: readonly RightPanelSurface[],
  onOpen:
    | ((
        surface: RightPanelSurface,
        options: { readonly atCursor: boolean; readonly dropPoint?: { x: number; y: number } },
      ) => void)
    | undefined,
) {
  const drag = useRef<TrackedDrag | null>(null);
  const finish = () => {
    const current = drag.current;
    drag.current = null;
    current?.stop();
    return current?.point() ?? null;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- removes the window pointer listeners of a drag cut short by the tab strip unmounting
  useEffect(
    () => () => {
      drag.current?.stop();
      drag.current = null;
    },
    [],
  );

  return {
    /** The tab strip's drag handlers; a tab dropped inside the window goes to `onDragEnd`. */
    handlers: (onDragEnd: (event: DragEndEvent) => void) => ({
      onDragStart: (start: Event) => {
        finish();
        if (onOpen) drag.current = trackPointer(start);
      },
      onDragCancel: () => {
        finish();
      },
      onDragEnd: (event: DragEndEvent) => {
        const point = finish();
        const surface =
          onOpen && point !== null && (outsideWindow(point) || point.detached)
            ? surfaces.find((entry) => entry.id === String(event.active.id))
            : undefined;
        if (surface && point)
          onOpen?.(surface, {
            atCursor: true,
            ...(window.desktopBridge?.additionalAppWindow !== undefined
              ? { dropPoint: point.screen }
              : {}),
          });
        else onDragEnd(event);
      },
    }),
  };
}
