import { observeResize } from "../../lib/observeResize";
import { randomUUID } from "../../lib/utils";
import type { DesktopBridge } from "@t3tools/contracts";

type Surface = NonNullable<DesktopBridge["previewSurface"]>;

const covers = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="tooltip"]',
  "[data-detached-tab]",
  "[data-preview-notice]",
  '[data-slot$="-popup"]',
  '[data-slot$="-backdrop"]',
  '[data-slot="toast"]',
].join(",");

/** React portals render the guest outside its dialog. The matching slot, not the
 * placeholder, identifies the surface's ancestors in the visible UI. */
export function previewCovered(
  node: HTMLElement,
  tabId: string,
  rect: { x: number; y: number; width: number; height: number },
) {
  const { x, y, width, height } = rect;
  const slots = document.querySelectorAll<HTMLElement>(
    `[data-browser-surface-slot="${CSS.escape(tabId)}"]`,
  );
  const slot = Array.from(slots).find((el) => {
    const r = el.getBoundingClientRect();
    return r.right > x && r.left < x + width && r.top < y + height && r.bottom > y;
  });
  return Array.from(document.querySelectorAll<HTMLElement>(covers)).some((el) => {
    if (el.contains(node) || (slot && el.contains(slot))) return false;
    const r = el.getBoundingClientRect();
    const right = Math.min(x + width, r.right),
      bottom = Math.min(y + height, r.bottom);
    const left = Math.max(x, r.left),
      top = Math.max(y, r.top);
    if (right <= left || bottom <= top || getComputedStyle(el).visibility === "hidden")
      return false;
    // A pointer-transparent tooltip or dragged tab does not participate in hit testing.
    if (
      el.matches(
        '[data-preview-notice],[data-detached-tab],[role="tooltip"],[data-slot="tooltip-popup"],[data-slot="preview-card-popup"]',
      )
    )
      return true;
    const layers = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2);
    const overlayIndex = layers.findIndex((layer) => el.contains(layer));
    const pageIndex = layers.findIndex((layer) => node.contains(layer));
    return overlayIndex !== -1 && (pageIndex === -1 || overlayIndex < pageIndex);
  });
}

/** The DOM placeholder owns layout. The native page has the same clipped and scaled viewport. */
export function attachNativePreview(
  send: Surface,
  node: HTMLElement,
  tabId: string,
  partition: string,
  src: string,
) {
  const id = { tabId, lease: randomUUID() };
  const viewport = node.closest<HTMLElement>("[data-preview-viewport]")!;
  let disposed = false;
  let frame = 0;
  let last = "";
  const update = () => {
    frame = 0;
    const bounds = node.getBoundingClientRect();
    const clip = viewport.getBoundingClientRect();
    const x = Math.max(bounds.left, clip.left, 0);
    const y = Math.max(bounds.top, clip.top, 0);
    const width = Math.min(bounds.right, clip.right, window.innerWidth) - x;
    const height = Math.min(bounds.bottom, clip.bottom, window.innerHeight) - y;
    const visible = !node.hasAttribute("aria-hidden") && width > 0 && height > 0;
    // Native child views paint above the host. Yield to dialogs, menus and the drag preview.
    const obscured = visible && previewCovered(node, tabId, { x, y, width, height });
    // The cursor coordinates are relative to the slot, even with Find above it.
    const panel = visible
      ? document.querySelector<HTMLElement>(`[data-browser-surface-slot="${CSS.escape(tabId)}"]`)
          ?.parentElement
      : null;
    const marker = panel?.querySelector<HTMLElement>("[data-agent-browser-cursor]")?.dataset;
    const layout = {
      x: visible ? x : 0,
      y: visible ? y : 0,
      width: visible ? width : bounds.width,
      height: visible ? height : bounds.height,
      left: visible ? bounds.x - x : 0,
      top: visible ? bounds.y - y : 0,
      pageWidth: node.offsetWidth,
      pageHeight: node.offsetHeight,
      scale: bounds.width / Math.max(1, node.offsetWidth),
      visible: visible && !obscured,
      drawing: viewport.dataset.previewRendering === "active",
      agentLabel: panel?.querySelector("[data-preview-agent]")?.textContent ?? undefined,
      pointer: marker
        ? {
            // React already applied scale and scroll in slot coordinates. The
            // native layer starts at the clipped page inside that slot.
            x: Number(marker.pointerX) + clip.left - x,
            y: Number(marker.pointerY) + clip.top - y,
            opacity: Number(marker.pointerOpacity),
            click: Number(marker.pointerClick ?? -1),
          }
        : undefined,
    };
    const key = JSON.stringify(layout);
    if (last === key) return;
    last = key;
    if (obscured && !node.style.backgroundImage) {
      void send({ ...id, action: "cover" })
        .then((image) => {
          if (disposed || last !== key) return;
          if (typeof image === "string") {
            node.style.backgroundImage = "url(" + image + ")";
            node.style.backgroundSize = "100% 100%";
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!disposed && last === key)
            void send({ ...id, action: "layout", layout }).catch(() => {});
        });
      return;
    }
    if (!obscured) node.style.removeProperty("background-image");
    void send({ ...id, action: "layout", layout }).catch(() => {});
  };
  const schedule = () => {
    if (!disposed && !frame) frame = requestAnimationFrame(update);
  };
  let stopResize: (() => void) | undefined;
  const changes = new MutationObserver(schedule);
  const overlays = new MutationObserver(() => {
    if (!node.hasAttribute("aria-hidden")) schedule();
  });
  const focus = () => {
    void send({ ...id, action: "focus" }).catch(() => {});
  };
  const stopPress = window.desktopBridge?.onPreviewSurfacePress?.((lease) => {
    if (lease === id.lease)
      node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
  });
  const ready = send({ ...id, action: "mount", partition, src }).then((guest) => {
    if (disposed || !guest || typeof guest !== "number") return 0;
    stopResize = observeResize([node, viewport], schedule);
    changes.observe(viewport, { attributes: true, subtree: true });
    overlays.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-pointer-x",
        "data-pointer-y",
        "data-pointer-opacity",
        "data-pointer-click",
        "data-open",
        "data-closed",
        "hidden",
        "data-starting-style",
        "data-ending-style",
      ],
    });
    viewport.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    node.addEventListener("focus", focus);
    update();
    return guest;
  });
  return {
    ready,
    release: () => {
      disposed = true;
      stopPress?.();
      stopResize?.();
      node.style.removeProperty("background-image");
      changes.disconnect();
      overlays.disconnect();
      cancelAnimationFrame(frame);
      viewport.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      node.removeEventListener("focus", focus);
      void send({ ...id, action: "release" }).catch(() => {});
    },
  };
}
