// SCIENT-OWNED: the interface font row's three lists stay clear of each other and show their text.
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { persistClientSettingsPatch } from "../../hooks/useSettings";
import { InterfaceFontWeightSelect } from "../../scient/typography/InterfaceFontWeightSelect";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { TypographySection } from "./TypographySettings";

const family = "A Font Family With A Name Longer Than Its List";
// The settings live in memory only: nothing is written to the device.
const keepInMemory = async () => {};

// Verdana is wider than the usual interface fonts: it stands for another system's font or
// for a wide interface font the person chose.
it.each([
  [1000, "ltr", "default"],
  [600, "ltr", "default"],
  [1000, "rtl", "default"],
  [600, "rtl", "default"],
  [1000, "ltr", "Verdana"],
  [600, "ltr", "Verdana"],
] as const)(
  "fits the three lists side by side in a %i px window, %s, %s font",
  async (width, dir, typeface) => {
    await using stack = new AsyncDisposableStack();
    document.documentElement.dir = dir;
    stack.defer(() => void document.documentElement.removeAttribute("dir"));
    if (typeface !== "default") {
      const style = document.head.appendChild(document.createElement("style"));
      style.textContent = `* { font-family: ${typeface} !important; }`;
      stack.defer(() => style.remove());
    }
    const previousViewport = { width: innerWidth, height: innerHeight };
    stack.defer(() => page.viewport(previousViewport.width, previousViewport.height));
    await page.viewport(width, 700);
    vi.stubGlobal("queryLocalFonts", async () => [{ family, style: "Regular" }]);
    stack.defer(() => void vi.unstubAllGlobals());
    await persistClientSettingsPatch({ fontFamilySans: family }, keepInMemory);
    stack.defer(() =>
      persistClientSettingsPatch(
        { fontFamilySans: DEFAULT_CLIENT_SETTINGS.fontFamilySans },
        keepInMemory,
      ),
    );
    await using screen = await render(
      <SettingsScopeProvider search={{}} onChange={() => {}}>
        <TypographySection />
      </SettingsScopeProvider>,
    );
    // Focusing the field asks for the installed fonts, which turns it into a list.
    await act(() =>
      (screen.getByLabelText("Interface font family").element() as HTMLElement).focus(),
    );
    const list = (name: string) => screen.getByRole("combobox", { name });
    await expect.element(list("Interface font family")).toHaveTextContent(family);
    const [font, size, weight] = [
      "Interface font family",
      "Interface font size",
      "Interface text weight",
    ].map((name) => list(name).element());
    // Side by side in either direction: no two lists share a column.
    const apart = (a: Element, b: Element) => {
      const [x, y] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
      return x.right <= y.left || y.right <= x.left;
    };
    expect(apart(font!, size!)).toBe(true);
    expect(apart(size!, weight!)).toBe(true);
    for (const trigger of [size!, weight!]) {
      const value = trigger.querySelector('[data-slot="select-value"]')!;
      expect(value.scrollWidth).toBeLessThanOrEqual(value.clientWidth);
    }
  },
);

it("keeps the weight list's width whatever weight is chosen, and shows only that weight", async () => {
  const widths: number[] = [];
  for (const [value, label] of [
    [300, "Light"],
    [400, "Regular"],
    [500, "Medium"],
  ] as const) {
    await using screen = await render(
      <InterfaceFontWeightSelect weight={{ value, onChange: () => {} }} />,
    );
    const trigger = screen.getByRole("combobox", { name: "Interface text weight" }).element();
    // innerText leaves out what is hidden, as a screen reader does.
    expect((trigger as HTMLElement).innerText.trim()).toBe(label);
    widths.push(trigger.getBoundingClientRect().width);
  }
  expect(new Set(widths).size).toBe(1);
});
