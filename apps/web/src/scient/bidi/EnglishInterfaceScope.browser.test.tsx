import "../../index.css";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { SharedTooltipProvider, SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { EnglishInterfaceScope } from "./EnglishInterfaceScope";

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
