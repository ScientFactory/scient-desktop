import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { ScientSourceAttachmentPreviewResult } from "./scientSources.ts";

const decodeScientSourceAttachmentPreviewResult = Schema.decodeUnknownSync(
  ScientSourceAttachmentPreviewResult,
);

describe("Scient sources contracts", () => {
  it("returns a signed preview URL without a host filesystem path", () => {
    const decoded = decodeScientSourceAttachmentPreviewResult({
      relativeUrl: "/api/assets/source-token/abcdef.pdf",
      expiresAt: 1_786_000_000_000,
      absolutePath: "/project/.scient/sources/files/sha256/ab/abcdef.pdf",
    });
    expect(decoded).toEqual({
      relativeUrl: "/api/assets/source-token/abcdef.pdf",
      expiresAt: 1_786_000_000_000,
    });
    expect(decoded).not.toHaveProperty("absolutePath");
  });
});
