// The side panel's resize line sits on the panel's inner edge, half on each side of it, in both
// reading directions: right to left, the panel's inner edge is its right edge.
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { PreviewPanelShell } from "./PreviewPanelShell";

it.each(["ltr", "rtl"] as const)(
  "includes the border in a nine-pixel grab area entirely on the preview side (%s)",
  async (dir) => {
    const previous = document.documentElement.dir;
    document.documentElement.dir = dir;
    using _dir = { [Symbol.dispose]: () => void (document.documentElement.dir = previous) };
    await using screen = await render(
      <div style={{ display: "flex", height: 300 }}>
        <main style={{ flex: 1 }} />
        <PreviewPanelShell mode="inline" open defaultWidth={320} widthStorageKey="test-divider">
          <div style={{ position: "relative", height: "100%" }}>
            <div className="absolute inset-0 z-30" data-testid="page" />
            <div className="drag-region absolute inset-x-0 top-0 z-40 h-10" data-testid="header" />
            <div className="absolute inset-x-0 bottom-0 z-50 h-10" data-testid="selection" />
          </div>
        </PreviewPanelShell>
      </div>,
      { router: false },
    );
    const panel = screen.container.querySelector("[data-preview-panel-mode]")!;
    const handle = panel.querySelector("[role=separator]")!;
    const line = handle.querySelector("span")!.getBoundingClientRect();
    const rect = panel.getBoundingClientRect();
    const edge = dir === "rtl" ? rect.right : rect.left;
    const inward = dir === "rtl" ? -1 : 1;
    expect(line.width).toBe(1);
    expect((line.left + line.right) / 2).toBeCloseTo(edge + inward, 1);
    expect(handle.getBoundingClientRect().width).toBe(9);
    // Electron applies native drag regions in document order.
    expect(
      panel.querySelector("[data-testid=header]")!.compareDocumentPosition(handle) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const hit = (offset: number, y: number) =>
      document.elementFromPoint(edge + inward * offset - (dir === "rtl" ? 1 : 0), y);
    for (const [surface, y] of [
      ["header", rect.top + 15],
      ["page", rect.top + 150],
    ] as const) {
      expect(hit(-1, y)).toBe(screen.container.querySelector("main"));
      expect(hit(0, y)).toBe(handle);
      expect(hit(8, y)).toBe(handle);
      expect(hit(9, y)).toBe(panel.querySelector(`[data-testid=${surface}]`));
    }
    expect(hit(4, rect.bottom - 15)).toBe(panel.querySelector("[data-testid=selection]"));
  },
);

it.each(["ltr", "rtl"] as const)(
  "keeps the native page and near-edge scrollbars clear of the divider (%s)",
  async (dir) => {
    const previous = document.documentElement.dir;
    document.documentElement.dir = dir;
    using _dir = { [Symbol.dispose]: () => void (document.documentElement.dir = previous) };
    await using screen = await render(
      <div style={{ display: "flex", height: 300 }}>
        <main style={{ flex: 1 }} />
        <PreviewPanelShell mode="inline" open defaultWidth={320} widthStorageKey="test-divider">
          <div data-right-panel-surface-content="" data-scient-surface="preview">
            <div data-browser-surface-slot="test" style={{ height: 40 }} />
          </div>
          <div data-right-panel-surface-content="" data-scient-surface="terminal">
            <div dir="ltr" style={{ height: 40, overflowY: "scroll" }} />
          </div>
          <div data-right-panel-surface-content="" data-scient-surface="file">
            <div dir="ltr" style={{ height: 40, overflowY: "scroll" }} />
          </div>
        </PreviewPanelShell>
      </div>,
      { router: false },
    );
    const handle = screen.container.querySelector("[role=separator]")!;
    expect(getComputedStyle(handle).getPropertyValue("-webkit-app-region")).toBe("no-drag");
    const target = handle.getBoundingClientRect();
    for (const content of screen.container.querySelectorAll("[data-right-panel-surface-content]")) {
      const page = content.firstElementChild!.getBoundingClientRect();
      if (dir === "rtl") expect(page.right).toBe(target.left);
      else if (content.getAttribute("data-scient-surface") === "file")
        expect(page.left).toBe(target.left + 1);
      else expect(page.left).toBe(target.right);
    }
  },
);
