/// <reference lib="dom" />
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

test(
  "A thread that ran in the Sections view is near the top of the default view too",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const oldest = await t3.thread({ project, title: "Oldest thread", messages: ["first"] });
    await t3.thread({ project, title: "Middle thread", messages: ["first"] });
    await t3.thread({ project, title: "Newest thread", messages: ["first"] });

    const titles = () =>
      browser.evaluate(() =>
        [...document.querySelectorAll("[data-sidebar-row]")].flatMap(
          (row) => /(Oldest|Middle|Newest) thread/.exec(row.textContent ?? "")?.[0] ?? [],
        ),
      );
    const read = async (title: string) => {
      await browser.locator("[data-sidebar-row]").filter({ hasText: title }).tap();
      await expect(screen.getByRole("textbox")).toBeVisible();
    };
    await t3.open();
    for (const title of ["Oldest thread", "Middle thread", "Newest thread"]) await read(title);
    // A read thread keeps its place for three seconds after you leave it. Outlast that, or the
    // pending move would reorder the rows after the switch by itself.
    await t3.open();
    await runPromise(Effect.sleep("5 seconds"));
    await expect.poll(titles).toEqual(["Newest thread", "Middle thread", "Oldest thread"]);

    const sections = screen.getByRole("button", "Group by section");
    await sections.tap();
    await read("Oldest thread");
    await runPromise(
      makeState(T3_HOME).cli(["thread", "send", oldest.threadId, "second", "--wait", "--json"]),
    );
    await screen.getByText("second", { exact: true }).first().waitFor();
    // Back in the default view, the thread is neither working nor unread.
    await sections.tap();
    await app.screenshot("default-view-after-run");
    await browser.emulateMedia({ colorScheme: "dark" });
    await app.screenshot("default-view-after-run-dark");
    await expect.poll(titles).toEqual(["Oldest thread", "Newest thread", "Middle thread"]);
  },
);
