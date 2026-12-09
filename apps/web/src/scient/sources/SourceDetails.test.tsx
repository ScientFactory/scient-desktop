import { describe, expect, it, vi } from "vite-plus/test";

import { safeSourceExternalUrl } from "./SourceDetails.tsx";

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);

describe("safeSourceExternalUrl", () => {
  it("allows web links and rejects active or malformed schemes", () => {
    expect(safeSourceExternalUrl("https://example.com/article")).toBe(
      "https://example.com/article",
    );
    expect(safeSourceExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeSourceExternalUrl("not a URL")).toBeNull();
  });
});
