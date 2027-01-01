import { expect, it } from "vite-plus/test";
import { attachNativePreview, previewCover } from "./nativePreview";

it("keeps a dialog's own guest live and yields to higher overlays", () => {
  const container = document.createElement("div");
  document.body.append(container);
  try {
    container.innerHTML =
      '<div role="dialog" style="position:fixed;inset:0;z-index:100"><div data-browser-surface-slot="tab" style="position:fixed;inset:0"></div></div><div data-browser-surface-overlay="tab" data-base-ui-portal style="position:fixed;inset:0;pointer-events:none"></div><div data-preview-tab style="position:fixed;inset:0;z-index:101"></div>';
    const node = container.querySelector<HTMLElement>("[data-preview-tab]")!;
    const covered = () => previewCover(node, "tab", { x: 0, y: 0, width: 250, height: 250 });
    expect(covered()).toBe("none");
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:10px;z-index:102";
    overlay.role = "alertdialog";
    container.append(overlay);
    expect(covered()).toBe("blocking");
    overlay.style.zIndex = "99";
    expect(covered()).toBe("none");
    overlay.removeAttribute("role");
    overlay.dataset.slot = "dialog-backdrop";
    expect(covered()).toBe("none");
    overlay.style.zIndex = "103";
    expect(covered()).toBe("blocking");
    overlay.removeAttribute("data-slot");
    overlay.role = "tooltip";
    overlay.style.cssText = "position:fixed;inset:10px;z-index:103;pointer-events:none";
    expect(covered()).toMatchObject({ x: 0, y: 0, width: 250, height: 10 });
    overlay.role = "alertdialog";
    overlay.dataset.slot = "toast";
    overlay.style.cssText = "position:fixed;top:0;left:110px;width:140px;height:60px;z-index:103";
    expect(covered()).toEqual({ x: 0, y: 60, width: 250, height: 190 });
    const menu = overlay.cloneNode() as HTMLElement;
    menu.removeAttribute("data-slot");
    menu.role = "menu";
    container.append(menu);
    expect(covered()).toBe("blocking");
    menu.remove();
    overlay.remove();
    const drag = document.createElement("div");
    drag.dataset.detachedTab = "";
    container.append(drag);
    expect(covered()).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    drag.remove();
    expect(covered()).toBe("none");
  } finally {
    container.remove();
  }
});

it("sends the full page size on mount before a hidden tab has ever been shown", async () => {
  const viewport = document.createElement("div");
  viewport.dataset.previewViewport = "hidden";
  viewport.style.cssText = "position:fixed;left:-100000px;top:-100000px;visibility:hidden";
  const node = document.createElement("div");
  node.setAttribute("aria-hidden", "true");
  node.style.cssText = "width:720px;height:480px;transform:scale(.5)";
  viewport.append(node);
  document.body.append(viewport);
  const requests: unknown[] = [];
  const surface = attachNativePreview(
    async (request) => {
      requests.push(request);
      return 1;
    },
    node,
    "hidden",
    "test",
    "about:blank",
  );
  try {
    await surface.ready;
    expect(requests[0]).toMatchObject({
      action: "mount",
      layout: { visible: false, pageWidth: 720, pageHeight: 480, scale: 0.5 },
    });
    expect(requests[1]).toMatchObject({ action: "layout", layout: { visible: false } });
  } finally {
    surface.release();
    viewport.remove();
  }
});
