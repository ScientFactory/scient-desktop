import { describe, expect, it } from "vite-plus/test";

import { DRIVER_OPTIONS, driverOptionMatchesQuery } from "./providerDriverMeta";

function matchingLabels(query: string): ReadonlyArray<string> {
  return DRIVER_OPTIONS.filter((definition) => driverOptionMatchesQuery(definition, query)).map(
    (definition) => definition.label,
  );
}

describe("driverOptionMatchesQuery", () => {
  it("finds providers by the company or account people know", () => {
    expect(matchingLabels("ChatGPT")).toEqual(["Codex"]);
    expect(matchingLabels("openai")).toEqual(["Codex"]);
    expect(matchingLabels("gemini")).toEqual(["Antigravity"]);
    expect(matchingLabels("Google")).toEqual(["Antigravity"]);
    expect(matchingLabels("anthropic")).toEqual(["Claude"]);
  });
});
