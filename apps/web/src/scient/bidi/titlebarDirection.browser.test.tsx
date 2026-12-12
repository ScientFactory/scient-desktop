// The title bar mirrors with the interface: the sidebar toggle sits at the window's start edge
// and the panel controls at its end edge, each past the operating system's window buttons on
// that side. The brand reads symbol then name in both directions.
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ScientStandaloneBrand } from "../branding/ScientStandaloneBrand";
import "../../index.css";

vi.mock(import("../../components/Sidebar"), () => ({ default: (() => null) as never }));

import { AppSidebarLayout } from "../../components/AppSidebarLayout";
import { WorkspaceTitlebarControls } from "../../components/chat/PanelLayoutControls";
import { SidebarChromeHeader } from "../../components/sidebar/SidebarChrome";
import { SidebarProvider } from "../../components/ui/sidebar";

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "ltr" | "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

const rect = (element: Element | null | undefined) => element!.getBoundingClientRect();

/** Distance from each window edge to the element, in pixels. */
function edges(element: Element | null | undefined) {
  const { left, right } = rect(element);
  return { fromLeft: Math.round(left), fromRight: Math.round(innerWidth - right) };
}

it.each(["ltr", "rtl"] as const)(
  "puts the sidebar toggle at the window's start edge (%s)",
  async (direction) => {
    await page.viewport(1280, 800);
    using _direction = interfaceDirection(direction);
    await using screen = await render(
      <AppSidebarLayout>
        <div />
      </AppSidebarLayout>,
    );
    const toggle = edges(screen.container.querySelector("[data-sidebar-control] button"));
    // Centered on the sidebar's icon column: content inset (0.5rem) + 0.5rem - (1.75rem - 1rem) / 2.
    expect(direction === "rtl" ? toggle.fromRight : toggle.fromLeft).toBe(10);
  },
);

it.each(["ltr", "rtl"] as const)(
  "puts the panel controls at the window's end edge, past the window buttons there (%s)",
  async (direction) => {
    await page.viewport(1280, 800);
    using _direction = interfaceDirection(direction);
    // macOS's window buttons take 90px at the left edge, as the window controls overlay reports it.
    const root = document.documentElement;
    root.style.setProperty("--workspace-native-controls-left", "90px");
    using _buttons = {
      [Symbol.dispose]: () => root.style.removeProperty("--workspace-native-controls-left"),
    };
    await using screen = await render(
      <SidebarProvider>
        <WorkspaceTitlebarControls
          showMaximizeControl={false}
          rightPanelOpen={false}
          animationsActive={false}
          maximized={false}
          onToggleMaximized={() => {}}
          maximizeShortcutLabel={null}
        >
          <button type="button">Panel</button>
        </WorkspaceTitlebarControls>
      </SidebarProvider>,
    );
    const controls = edges(screen.container.querySelector("[data-workspace-titlebar-controls]"));
    // The controls carry a 1px end margin.
    if (direction === "rtl") expect(controls.fromLeft).toBe(91);
    else expect(controls.fromRight).toBe(13);
  },
);

it.each(["ltr", "rtl"] as const)("keeps the standalone brand's order (%s)", async (direction) => {
  using _direction = interfaceDirection(direction);
  await using screen = await render(<ScientStandaloneBrand />);
  const [symbol, name] = [...screen.container.querySelector("[data-brand-lockup]")!.children];
  expect(rect(symbol).left).toBeLessThan(rect(name).left);
});

it.each(["ltr", "rtl"] as const)(
  "shows the brand symbol before its name, past the toggle (%s)",
  async (direction) => {
    await page.viewport(1280, 800);
    using _direction = interfaceDirection(direction);
    await using screen = await render(
      <SidebarProvider>
        <SidebarChromeHeader isElectron={false} />
      </SidebarProvider>,
    );
    const brand = screen.container.querySelector(".sidebar-brand");
    const [symbol, name] = [...brand!.children];
    expect(rect(symbol).left).toBeLessThan(rect(name).left);
    // Toggle inset (10px), toggle (1.75rem) and gap (0.75rem) before the brand.
    const start = edges(brand);
    expect(direction === "rtl" ? start.fromRight : start.fromLeft).toBe(50);
  },
);

it.each(["ltr", "rtl"] as const)(
  "slides the thread details toggle in from beside the closing panel (%s)",
  async (direction) => {
    await page.viewport(1280, 800);
    using _direction = interfaceDirection(direction);
    // The inline right panel sits at the window's end edge, still sliding closed.
    const panel = document.createElement("div");
    panel.dataset.previewPanelMode = "inline";
    panel.style.cssText = `position: fixed; top: 0; ${direction === "rtl" ? "left" : "right"}: 0; width: 400px; height: 100px`;
    document.body.append(panel);
    using _panel = { [Symbol.dispose]: () => panel.remove() };
    panel.animate([{ opacity: 1 }, { opacity: 1 }], { duration: 10_000 });
    const controls = (rightPanelOpen: boolean) => (
      <SidebarProvider>
        <WorkspaceTitlebarControls
          showMaximizeControl={false}
          rightPanelOpen={rightPanelOpen}
          animationsActive
          maximized={false}
          onToggleMaximized={() => {}}
          maximizeShortcutLabel={null}
        >
          {rightPanelOpen ? null : (
            <button type="button" data-thread-panel-toggle>
              Details
            </button>
          )}
        </WorkspaceTitlebarControls>
      </SidebarProvider>
    );
    await using screen = await render(controls(true));
    await screen.rerender(controls(false));

    const toggle = screen.container.querySelector("[data-thread-panel-toggle]")!;
    const [first] = (toggle.getAnimations()[0]!.effect as KeyframeEffect).getKeyframes();
    const shift = Number(/translateX\((-?[\d.]+)px\)/.exec(String(first!.transform))![1]);
    // Where the toggle rests once the slide is over.
    for (const animation of toggle.getAnimations()) animation.finish();
    const { left, right } = rect(toggle);
    const panelBox = rect(panel);
    // It starts 12px from the panel's inner edge, where the header's toggle sat.
    if (direction === "rtl") expect(left + shift).toBeCloseTo(panelBox.right + 12, 0);
    else expect(right + shift).toBeCloseTo(panelBox.left - 12, 0);
  },
);
