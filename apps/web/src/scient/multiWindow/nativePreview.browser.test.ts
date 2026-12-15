import { expect, it } from "vite-plus/test";
import { previewCovered } from "./nativePreview";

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
    overlay.role = "tooltip";
    overlay.style.cssText = "position:fixed;inset:10px;z-index:103;pointer-events:none";
    expect(covered()).toBe(true);
    overlay.remove();
    expect(covered()).toBe(false);
  } finally {
    container.remove();
  }
});
