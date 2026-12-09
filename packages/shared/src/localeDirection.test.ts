import { describe, expect, it } from "vite-plus/test";

import { localeDirection } from "./localeDirection.ts";

describe("localeDirection", () => {
  it.each([
    ["he", "rtl"],
    ["he-IL", "rtl"],
    ["HE_il", "rtl"],
    ["iw", "rtl"],
    ["ar-EG", "rtl"],
    ["he-Latn", "ltr"],
    ["en", "ltr"],
    ["fr", "ltr"],
    ["system", "ltr"],
    ["", "ltr"],
    ["not a locale", "ltr"],
  ] as const)("reads %s as %s", (locale, expected) => {
    expect(localeDirection(locale)).toBe(expected);
  });
});
