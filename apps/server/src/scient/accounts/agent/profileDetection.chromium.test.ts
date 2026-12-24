import { afterAll, beforeAll, expect, it } from "@effect/vitest";
import { chromium, type Browser } from "playwright-core";

import { classifyProfilePage } from "./profileClassification.ts";
import { profileDetectionScript, type ProfileDetection } from "./profileDetection.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(() => browser.close());

const url = "https://docs.google.com/spreadsheets/d/synthetic/edit";

const detect = async (status: number) => {
  const tab = await browser.newPage();
  try {
    // Google's access page, localized, signed in: no English words for the text check.
    await tab.route("**/*", (route) =>
      route.fulfill({
        status,
        contentType: "text/html; charset=utf-8",
        body: `<title>הגישה נדחתה</title><h1>נדרשת גישה</h1><p>מחובר בתור viteva@example.com</p>
          <form><textarea></textarea><button>שליחת בקשה</button></form>`,
      }),
    );
    await tab.goto(url);
    return await tab.evaluate<ProfileDetection>(profileDetectionScript);
  } finally {
    await tab.close();
  }
};

it("reads a refused document load as denied, whatever language the page is in", async () => {
  const refused = await detect(403);
  expect(refused.status).toBe(403);
  expect(classifyProfilePage(url, refused)).toBe("denied");
  expect(classifyProfilePage(url, await detect(200))).toBe("opens");
});
