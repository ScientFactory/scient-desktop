import { useDirection } from "@base-ui/react/direction-provider";
import { setLocale } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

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
});
