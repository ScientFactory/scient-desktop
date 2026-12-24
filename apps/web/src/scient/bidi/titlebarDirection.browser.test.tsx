// The title bar mirrors with the interface: the sidebar toggle sits at the window's start edge
// and the panel controls at its end edge, each past the operating system's window buttons on
// that side. The brand reads symbol then name in both directions.
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import "../../index.css";

vi.mock(import("../../components/Sidebar"), () => ({ default: (() => null) as never }));

import { WorkspaceTitlebarControls } from "../../components/chat/PanelLayoutControls";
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
