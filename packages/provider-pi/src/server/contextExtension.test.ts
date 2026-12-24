import { expect, it } from "vite-plus/test";
import { piContextErrorMessage } from "./contextError.ts";

it("gives context failures an actionable explanation without misclassifying rate limits", () => {
  expect(
    piContextErrorMessage(
      "400 This endpoint's maximum context length is 1000000 tokens. However, you requested about 1001776 tokens",
    ),
  ).toContain("Compact this conversation");
  expect(piContextErrorMessage("429 rate limit: too many tokens")).toBe(
    "429 rate limit: too many tokens",
  );
  expect(piContextErrorMessage("Invalid API key")).toBe("Invalid API key");
});
