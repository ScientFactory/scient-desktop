import { useDirection } from "@base-ui/react/direction-provider";
import { describe, expect, it, vi } from "vite-plus/test";

import { PSEUDO_RTL_STORAGE_KEY } from "~/scient/bidi/interfaceDirection";

import { render } from "../../test/render";

// useSyncExternalStore needs the same snapshot object until the store changes.
const state = vi.hoisted(() => ({
  snapshot: { locale: "en", formattingLocale: undefined },
}));

vi.mock("./runtime", () => ({
  getFormattingLocale: () => undefined,
  getI18nSnapshot: () => state.snapshot,
  subscribeI18n: () => () => {},
}));

function DirectionProbe() {
  return <output>{useDirection()}</output>;
}

describe("I18nProvider", () => {
  it.each([
    ["en", "ltr"],
    ["he", "rtl"],
  ])("gives Base UI components the direction of %s", async (locale, direction) => {
    state.snapshot = { locale, formattingLocale: undefined };
    const { I18nProvider } = await import("./I18nProvider");
    await using screen = await render(
      <I18nProvider>
        <DirectionProbe />
      </I18nProvider>,
    );
    await expect.element(screen.getByRole("status")).toHaveTextContent(direction);
  });

  it("keeps the development pseudo-locale's direction on the document after GT sets its own", async () => {
    state.snapshot = { locale: "en", formattingLocale: undefined };
    localStorage.setItem(PSEUDO_RTL_STORAGE_KEY, "1");
    using _pseudo = { [Symbol.dispose]: () => localStorage.removeItem(PSEUDO_RTL_STORAGE_KEY) };
    const { I18nProvider } = await import("./I18nProvider");
    await using screen = await render(
      <I18nProvider>
        <DirectionProbe />
      </I18nProvider>,
    );
    await expect.element(screen.getByRole("status")).toHaveTextContent("rtl");
    await expect.poll(() => document.documentElement.dir).toBe("rtl");
  });
});
