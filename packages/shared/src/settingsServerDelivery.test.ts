import { McpServerName } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { extensionSettingsServers, maskSettingsServerSecrets } from "./settingsServerDelivery.ts";

describe("extensionSettingsServers", () => {
  it("lists only sensitive values as secrets, with a header's token without its scheme", () => {
    const [server] = extensionSettingsServers("pi", [
      {
        name: McpServerName.make("lab"),
        transport: {
          type: "http",
          url: "https://lab.example/mcp",
          headers: [
            { name: "Authorization", value: "Bearer t0k", sensitive: true },
            { name: "Accept-Language", value: "en", sensitive: false },
          ],
        },
      },
    ]);
    expect(server?.secrets).toEqual(["Bearer t0k", "t0k"]);
  });
});

describe("maskSettingsServerSecrets", () => {
  it("masks every secret, however short, in strings, keys and numbers", () => {
    expect(
      maskSettingsServerSecrets(
        { text: "key 42 and k9k9", 42: "k9", list: [4242, 7, "ok"], nested: { deep: "x-k9-x" } },
        ["k9", "42"],
      ),
    ).toEqual({
      text: "key [REDACTED] and [REDACTED][REDACTED]",
      "[REDACTED]": "[REDACTED]",
      list: ["[REDACTED]", 7, "ok"],
      nested: { deep: "x-[REDACTED]-x" },
    });
  });

  it("masks the longest secret first and leaves values without one as they are", () => {
    expect(maskSettingsServerSecrets("Bearer abc; abc", ["abc", "Bearer abc"])).toBe(
      "[REDACTED]; [REDACTED]",
    );
    const value = { text: "nothing here" };
    expect(maskSettingsServerSecrets(value, [])).toBe(value);
    expect(maskSettingsServerSecrets(value, ["absent"])).toEqual(value);
  });
});
