import { describe, expect, it } from "@effect/vitest";

import { parseMcpElicitationUrl } from "./mcpElicitationUrl.ts";

describe("parseMcpElicitationUrl", () => {
  it("accepts https and http that reaches the environment's localhost", () => {
    expect(parseMcpElicitationUrl("https://auth.example.com/authorize?state=1")).toEqual({
      url: "https://auth.example.com/authorize?state=1",
      host: "auth.example.com",
    });
    for (const url of [
      "http://localhost:4321/callback",
      "http://127.0.0.2:4321/callback",
      "http://[::1]:4321/callback",
    ]) {
      expect(parseMcpElicitationUrl(url)?.url).toBe(url);
    }
  });

  it("refuses other schemes, other http hosts, and links that hide their host", () => {
    for (const url of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "http://example.com/authorize",
      "https://user:secret@example.com/",
      "https://@example.com/",
      // The parser reads the extra slash as an empty authority and the rest as user:password@host.
      "https:///user:secret@example.com/",
      "https:example.com",
      " https://example.com/",
      "https://example.com/\nnext",
    ]) {
      expect(parseMcpElicitationUrl(url)).toBeUndefined();
    }
  });
});
