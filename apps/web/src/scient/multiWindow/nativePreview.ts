import { observeResize } from "../../lib/observeResize";
import { randomUUID } from "../../lib/utils";
import type { DesktopBridge } from "@t3tools/contracts";

type Surface = NonNullable<DesktopBridge["previewSurface"]>;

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
    const obscured =
      visible &&
      Array.from(
        document.querySelectorAll(
          '[role="dialog"],[role="menu"],[role="listbox"],[data-detached-tab],[data-base-ui-portal]',
        ),
      ).some((el) => {
        if (el.contains(node)) return false;
        const r = el.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.height > 0 &&
          r.right > x &&
          r.bottom > y &&
          r.left < x + width &&
          r.top < y + height
        );
      });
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
    overlays.observe(document.body, { childList: true, subtree: true });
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
