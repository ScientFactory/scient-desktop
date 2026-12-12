import { T } from "gt-react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { Menu, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { SharedTooltipProvider, SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { LatexCompilerMenu } from "../latex/LatexCompilerControl";
import { EnglishInterfaceScope } from "./EnglishInterfaceScope";
import "../../index.css";

it("keeps a LaTeX menu English and left to right in a Hebrew interface", async () => {
  document.documentElement.dir = "rtl";
  using _direction = {
    [Symbol.dispose]: () => document.documentElement.removeAttribute("dir"),
  };
  await using screen = await render(
    <>
      <span data-testid="outside">
        <T>Compiler</T>
      </span>
      <EnglishInterfaceScope>
        <Menu open>
          <MenuTrigger>LaTeX</MenuTrigger>
          <MenuPopup data-testid="document-menu">
            <LatexCompilerMenu
              source=""
              report={null}
              offline={false}
              blockedReason={null}
              busy={false}
              onChange={() => {}}
              rootPath={null}
              onOpenRoot={null}
              capabilityError={null}
            />
          </MenuPopup>
        </Menu>
      </EnglishInterfaceScope>
    </>,
    { locale: "he" },
  );

  // The rest of the app is Hebrew.
  await expect.element(screen.getByTestId("outside")).not.toHaveTextContent("Compiler");
  const popup = page.getByTestId("document-menu");
  await expect.element(popup).toHaveTextContent("Compiler");
  // The menu is portaled to <body>, outside the surface's `dir="ltr"`.
  const popupElement = popup.element() as HTMLElement;
  expect(screen.container.contains(popupElement)).toBe(false);
  expect(getComputedStyle(popupElement).direction).toBe("ltr");
  expect(popupElement.closest("[lang]")?.getAttribute("lang")).toBe("en");
});

// The app mounts the shared tooltip once, at its root: a link inside Compute still opens it English
// and left to right, as the scope's other popups.
it("opens a shared tooltip from inside the scope English and left to right", async () => {
  document.documentElement.dir = "rtl";
  using _direction = {
    [Symbol.dispose]: () => document.documentElement.removeAttribute("dir"),
  };
  const url = "https://example.com/docs/";
  await using _screen = await render(
    <SharedTooltipProvider>
      <EnglishInterfaceScope>
        <SharedTooltipTrigger render={<a href="#link">Documentation</a>} label={url} />
      </EnglishInterfaceScope>
    </SharedTooltipProvider>,
    { locale: "he" },
  );

  await page.getByText("Documentation").hover();
  const popup = page.getByText(url);
  await expect.element(popup).toBeVisible();
  const popupElement = popup.element() as HTMLElement;
  expect(getComputedStyle(popupElement).direction).toBe("ltr");
  expect(popupElement.closest("[lang]")?.getAttribute("lang")).toBe("en");
});
