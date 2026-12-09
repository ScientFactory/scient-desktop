import { page } from "vite-plus/test/browser";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { Sidebar, SidebarProvider, SidebarRail } from "./sidebar";

// The rail straddles the sidebar's inner edge, the one facing the content: the right edge left to
// right, the left edge right to left.
it.each(["ltr", "rtl"] as const)(
  "centres the rail on the sidebar's inner edge (%s)",
  async (dir) => {
    await page.viewport(1280, 800);
    document.documentElement.dir = dir;
    using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
    await using screen = await render(
      <SidebarProvider defaultOpen>
        <Sidebar collapsible="offcanvas" resizable={{ minWidth: 200, maxWidth: 600 }}>
          <SidebarRail />
        </Sidebar>
      </SidebarProvider>,
      { router: false /* no routes involved */ },
    );
    const panel = screen.container
      .querySelector<HTMLElement>('[data-slot="sidebar-container"]')!
      .getBoundingClientRect();
    const rail = screen.container
      .querySelector<HTMLElement>('[data-sidebar="rail"]')!
      .getBoundingClientRect();
    const innerEdge = dir === "ltr" ? panel.right : panel.left;
    // The panel's 1px border sits inside the edge.
    expect(Math.abs(rail.left + rail.width / 2 - innerEdge)).toBeLessThanOrEqual(1);
  },
);
