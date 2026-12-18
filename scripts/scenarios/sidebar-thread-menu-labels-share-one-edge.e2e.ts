/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "The sidebar thread menu starts Move to section where the other labels start",
  WEB,
  async ({ t3, app, browser }) => {
    const project = await t3.project("demo");
    const thread = await t3.thread({ project, title: "Alpha", messages: ["a"] });
    await t3.open(thread);

    const rowSelector = `[data-sidebar-row$=":${thread.threadId}"]`;
    await browser.locator(rowSelector).waitFor();
    await browser.evaluate((selector) => {
      const bounds = document.querySelector(selector)!.getBoundingClientRect();
      document.querySelector(selector)!.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: bounds.x + 40,
          clientY: bounds.y + 20,
        }),
      );
      return null;
    }, rowSelector);
    const label = (text: string) =>
      browser.locator(`[data-context-menu="true"] button:has-text("${text}") span.flex-1`);
    await label("Move to section").waitFor();

    await app.screenshot("thread-menu-light");
    await browser.emulateMedia({ colorScheme: "dark" });
    await app.screenshot("thread-menu-dark");

    const left = async (text: string) => (await label(text).boundingBox())!.x;
    expect(await left("Move to section")).toBe(await left("Rename"));
  },
);
