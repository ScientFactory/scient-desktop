import { useDirection } from "@base-ui/react/direction-provider";
import { setLocale } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { PSEUDO_RTL_STORAGE_KEY } from "~/scient/bidi/interfaceDirection";

import { render } from "../../test/render";
import { I18nProvider } from "./I18nProvider";

function DirectionProbe() {
  return <output>{useDirection()}</output>;
}

describe("I18nProvider", () => {
  it.each([
    ["en", "ltr"],
    ["he", "rtl"],
  ])("gives Base UI components the direction of %s", async (locale, direction) => {
    await setLocale(locale);
    await using screen = await render(
      <I18nProvider>
        <DirectionProbe />
      </I18nProvider>,
      { locale: false },
    );
    await expect.element(screen.getByRole("status")).toHaveTextContent(direction);
    await expect.poll(() => document.documentElement.dir).toBe(direction);
  });

  it("keeps the development pseudo-locale's direction on the document after GT sets its own", async () => {
    await setLocale("en");
    localStorage.setItem(PSEUDO_RTL_STORAGE_KEY, "1");
    using _pseudo = { [Symbol.dispose]: () => localStorage.removeItem(PSEUDO_RTL_STORAGE_KEY) };
    await using screen = await render(
      <I18nProvider>
        <DirectionProbe />
      </I18nProvider>,
      { locale: false },
    );
    await expect.element(screen.getByRole("status")).toHaveTextContent("rtl");
    await expect.poll(() => document.documentElement.dir).toBe("rtl");
  });
});
