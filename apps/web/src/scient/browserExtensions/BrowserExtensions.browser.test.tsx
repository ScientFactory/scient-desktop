import "~/index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopBrowserExtension } from "@t3tools/contracts/scient/desktopBrowserExtensions";
import { createRef } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { PreviewChromeRow } from "../../components/preview/PreviewChromeRow";
import { Button } from "../../components/ui/button";
import { BrowserExtensionButtons } from "./BrowserExtensions";

const extensions = Array.from({ length: 8 }, (_, index): DesktopBrowserExtension => ({
  id: `extension-${index}`,
  name: `Extension ${index}`,
  status: "on",
  action: {},
}));
const noop = () => {};

it("keeps the menu and the address in a narrow panel, with the extension buttons that fit", async () => {
  // A window as wide as the app's: its controls are the size they are there.
  await page.viewport(1280, 800);
  const container = document.createElement("div");
  document.body.append(container);
  await using screen = await render(
    <PreviewChromeRow
      threadRef={{
        environmentId: EnvironmentId.make("env-1"),
        threadId: ThreadId.make("thread-1"),
      }}
      profileId="default"
      incognito={false}
      url="https://example.com/"
      loading={false}
      canGoBack
      canGoForward
      refreshDisabled={false}
      urlInputRef={createRef()}
      onBack={noop}
      onForward={noop}
      onRefresh={noop}
      onStopLoading={noop}
      onSubmit={noop}
      onCapture={noop}
      onPictureInPicture={noop}
      onPickElement={noop}
      extensionActions={<BrowserExtensionButtons tabId="tab-1" extensions={extensions} />}
      trailingActions={
        <>
          <Button size="icon-xs" aria-label="Annotate" />
          <Button size="icon-xs" aria-label="Open in system browser" />
          <Button size="icon-xs" aria-label="Menu" />
        </>
      }
    />,
    { container },
  );
  const box = (element: Element) => element.getBoundingClientRect();
  const shown = () => {
    const row = box(container.querySelector("[data-browser-extension-buttons]")!);
    const buttons = extensions.map(({ name }) => box(screen.getByLabelText(name).element()));
    // Whole and in the row, or on the line below it that is not shown: never cut.
    for (const each of buttons)
      expect(each.top >= row.bottom || (each.left >= row.left && each.right <= row.right)).toBe(
        true,
      );
    // One that is not shown takes no key.
    for (const { name } of extensions) {
      const button = screen.getByLabelText(name).element() as HTMLElement;
      expect(button.inert).toBe(box(button).top >= row.bottom);
    }
    return buttons.filter((each) => each.top < row.bottom).length;
  };
  const menu = () => box(screen.getByLabelText("Menu").element());
  const address = () => box(container.querySelector("[data-slot=input-group]")!);

  container.style.width = "900px";
  await expect.poll(shown).toBe(8);

  // The narrowest the panel goes.
  container.style.width = "362px";
  await expect.poll(shown).toBe(0);
  expect(menu().right).toBeLessThanOrEqual(box(container).right);
  expect(address().width).toBeGreaterThanOrEqual(80);

  container.style.width = "480px";
  await expect.poll(shown).toBe(4);
  expect(menu().right).toBeLessThanOrEqual(box(container).right);
});
