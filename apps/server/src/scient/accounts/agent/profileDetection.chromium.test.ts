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

// Google's access page, localized, signed in: no English words for the text check.
const localized = `<title>הגישה נדחתה</title><h1>נדרשת גישה</h1><p>מחובר בתור viteva@example.com</p>
          <form><textarea></textarea><button>שליחת בקשה</button></form>`;

const detect = async (status: number, body = localized) => {
  const tab = await browser.newPage();
  try {
    await tab.route("**/*", (route) =>
      route.fulfill({
        status,
        contentType: "text/html; charset=utf-8",
        body,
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

const article = `<title>403 Forbidden - HTTP | MDN</title><h1>403 Forbidden</h1>
  <p>${"The server understood the request but refused to process it. ".repeat(50)}</p>`;

it.each([
  { page: "a long reference about a refusal", html: article, result: "opens" },
  {
    page: "a refusal answered as 200",
    html: "<p>You are not authorized to view this document.</p>",
    result: "denied",
  },
  {
    page: "a refusal among long menus",
    html: `<nav>${"<a href=x>Department</a> ".repeat(300)}</nav><main>Access denied</main>`,
    result: "denied",
  },
  {
    page: "a refusal in an alert among long menus",
    html: `<nav>${"<a href=x>Department</a> ".repeat(300)}</nav><div role="alert">Access denied</div>`,
    result: "denied",
  },
  {
    page: "a refusal in a dialog over a long page",
    html: `${article}<div role="dialog">You need access</div>`,
    result: "denied",
  },
])("reads $page as $result", async ({ html, result }) => {
  expect(classifyProfilePage(url, await detect(200, html))).toBe(result);
});
