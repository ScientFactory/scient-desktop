import { describe, expect, it } from "@effect/vitest";
import { XMLValidator } from "fast-xml-parser";
import { scientReferenceDocumentParts } from "./scientReferenceDocument.ts";

describe("scientReferenceDocument", () => {
  it("is well-formed XML in every part", () => {
    for (const [name, contents] of scientReferenceDocumentParts()) {
      expect(XMLValidator.validate(contents), name).toBe(true);
    }
  });
});
