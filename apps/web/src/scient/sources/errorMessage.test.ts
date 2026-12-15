import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { scientSourcesErrorMessage } from "./errorMessage";

describe("Scient Sources error messages", () => {
  it("redacts tagged decoder failures even when they are not Error instances", () => {
    expect(
      scientSourcesErrorMessage(
        {
          _tag: "RemoteEnvironmentAuthInvalidJsonError",
          message: "https://example.test/?token=synthetic-secret",
          cause: { response: "private synthetic source content" },
        },
        false,
        mSource,
      ),
    ).toBe(
      "Scient received source data that this app version cannot read. Update or reconnect the selected environment, then try again.",
    );
  });
});
