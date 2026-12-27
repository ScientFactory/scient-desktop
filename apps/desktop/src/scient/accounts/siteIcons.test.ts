import { describe, expect, it } from "vite-plus/test";

import { iconHost } from "./siteIcons.ts";

describe("iconHost", () => {
  it.each([
    [" Example.COM ", "example.com"],
    ["localhost", null],
    ["127.0.0.1", null],
    ["printer.local", null],
    ["example.com:8080", null],
    ["https://example.com", null],
  ])("%s → %s", (site, expected) => {
    expect(iconHost(site)).toBe(expected);
  });
});
