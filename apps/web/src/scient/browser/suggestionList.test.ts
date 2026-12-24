import { describe, expect, it } from "vite-plus/test";

import { isPlainSearch } from "./suggestionList";

describe("isPlainSearch", () => {
  it.each(["crispr", "מחקר איכותני"])("sends %s", (text) => {
    expect(isPlainSearch(text)).toBe(true);
  });

  it.each([
    "nature.com",
    "https://intranet.example/private?token=abc",
    "mailto:someone@example.com",
  ])("keeps %s to itself", (text) => {
    expect(isPlainSearch(text)).toBe(false);
  });
});
