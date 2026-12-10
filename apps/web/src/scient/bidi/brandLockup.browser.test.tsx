// The Scient brand reads symbol then name in every interface direction: a mark does not mirror.
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SidebarProvider } from "../../components/ui/sidebar";
import { SidebarChromeHeader } from "../../components/sidebar/SidebarChrome";
import { ScientStandaloneBrand } from "../branding/ScientStandaloneBrand";
import "../../index.css";

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "ltr" | "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

/** Whether the lockup's first child (the symbol) sits left of its second (the name). */
function symbolBeforeName(lockup: Element | null) {
  const [symbol, name] = [...lockup!.children];
  return symbol!.getBoundingClientRect().left < name!.getBoundingClientRect().left;
}

it.each(["ltr", "rtl"] as const)("keeps the standalone brand's order (%s)", async (direction) => {
  using _direction = interfaceDirection(direction);
  await using screen = await render(<ScientStandaloneBrand />);
  expect(symbolBeforeName(screen.container.querySelector("[data-brand-lockup]"))).toBe(true);
});

it.each(["ltr", "rtl"] as const)("keeps the sidebar brand's order (%s)", async (direction) => {
  await page.viewport(1280, 800);
  using _direction = interfaceDirection(direction);
  await using screen = await render(
    <SidebarProvider>
      <SidebarChromeHeader isElectron={false} />
    </SidebarProvider>,
  );
  expect(symbolBeforeName(screen.container.querySelector(".sidebar-brand"))).toBe(true);
});
