import { expect, it } from "vite-plus/test";

import { storePageUrl, storeReviewUrl } from "./appStore.ts";

it("uses Scient's iOS listing and direct Android distribution", () => {
  const ios = "https://apps.apple.com/app/scient-ai-for-science/id6833696373";
  expect(storePageUrl("ios")).toBe(ios);
  expect(storeReviewUrl("ios")).toBe(ios + "?action=write-review");
  expect(storePageUrl("android")).toBe("https://scientfactory.com/mobile/");
  expect(storeReviewUrl("android")).toBeNull();
});
