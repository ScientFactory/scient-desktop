import { expect, it } from "vite-plus/test";
import { attachNativePreview, previewCovered } from "./nativePreview";

it("keeps a dialog's own guest live and yields to higher overlays", () => {
  const container = document.createElement("div");
  document.body.append(container);
  try {
    container.innerHTML =
      '<div role="dialog" style="position:fixed;inset:0;z-index:100"><div data-browser-surface-slot="tab" style="position:fixed;inset:0"></div></div><div data-browser-surface-overlay="tab" data-base-ui-portal style="position:fixed;inset:0;pointer-events:none"></div><div data-preview-tab style="position:fixed;inset:0;z-index:101"></div>';
    const node = container.querySelector<HTMLElement>("[data-preview-tab]")!;
    const covered = () => previewCovered(node, "tab", { x: 0, y: 0, width: 250, height: 250 });
    expect(covered()).toBe(false);
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:10px;z-index:102";
    overlay.role = "alertdialog";
    container.append(overlay);
    expect(covered()).toBe(true);
    overlay.style.zIndex = "99";
    expect(covered()).toBe(false);
    overlay.removeAttribute("role");
    overlay.dataset.slot = "dialog-backdrop";
    expect(covered()).toBe(false);
    overlay.style.zIndex = "103";
    expect(covered()).toBe(true);
    overlay.removeAttribute("data-slot");
    overlay.role = "tooltip";
    overlay.style.cssText = "position:fixed;inset:10px;z-index:103;pointer-events:none";
    expect(covered()).toBe(true);
    overlay.remove();
    expect(covered()).toBe(false);
  } finally {
    container.remove();
  }
});

it("places the agent cursor relative to a scaled device page inside its slot", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  container.innerHTML =
    '<div data-browser-surface-slot="device"></div><div data-agent-browser-cursor data-pointer-x="80" data-pointer-y="70" data-pointer-opacity="1"></div>' +
    '<div data-preview-viewport style="position:fixed;left:20px;top:20px;width:200px;height:200px"><div data-page style="position:absolute;left:30px;top:40px;width:200px;height:200px;transform:scale(.5);transform-origin:top left"></div></div>';
  const layouts: unknown[] = [];
  const surface = attachNativePreview(
    async (request) => {
      if (request.action === "layout") layouts.push(request.layout);
      return 1;
    },
    container.querySelector<HTMLElement>("[data-page]")!,
    "device",
    "test",
    "about:blank",
  );
  try {
    await surface.ready;
    expect(layouts[0]).toMatchObject({ scale: 0.5, pointer: { x: 50, y: 30 } });
  } finally {
    surface.release();
    container.remove();
  }
});
