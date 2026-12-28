import { expect, it } from "@effect/vitest";
import { chromium } from "playwright-core";
import { googleDetectionScript } from "./googleAccounts.ts";
import type { ProfileDetection } from "./profileDetection.ts";

it("only trusts the visible Google account button, even when hidden labels and metadata disagree", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <meta name="user-login" content="wrong@example.com">
      <div hidden><a href="https://accounts.google.com/SignOutOptions" aria-label="Google (hidden@example.com)">Hidden</a></div>
      <a href="https://accounts.google.com/SignOutOptions?hl=he" aria-label="Google (visible@example.com)">Account</a>`);
    const detect = () => page.evaluate<ProfileDetection>(googleDetectionScript);
    expect((await detect()).identity).toBe("visible@example.com");
    await page.locator("body > a").evaluate((button) => button.remove());
    expect((await detect()).identity).toBeUndefined();
  } finally {
    await browser.close();
  }
});
