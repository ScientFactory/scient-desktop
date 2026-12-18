// oxlint-disable effecttsgo/node-builtin-import -- Writes the packed reference document to read it back as a ZIP.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { XMLValidator } from "fast-xml-parser";

import { readZipEntries } from "./pandocTestSupport.ts";
import {
  scientReferenceDocument,
  scientReferenceDocumentParts,
} from "./scientReferenceDocument.ts";

describe("scientReferenceDocument", () => {
  it("is well-formed XML in every part", () => {
    for (const [name, contents] of scientReferenceDocumentParts()) {
      expect(XMLValidator.validate(contents), name).toBe(true);
    }
  });

  it.effect("packs a reproducible Word package", () =>
    Effect.gen(function* () {
      const first = yield* scientReferenceDocument;
      const second = yield* scientReferenceDocument;
      expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
      const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-reference-"));
      try {
        const target = NodePath.join(directory, "reference.docx");
        NodeFS.writeFileSync(target, first);
        const entries = yield* Effect.promise(() => readZipEntries(target));
        expect([...entries.keys()].toSorted()).toEqual([
          "[Content_Types].xml",
          "_rels/.rels",
          "word/_rels/document.xml.rels",
          "word/document.xml",
          "word/styles.xml",
        ]);
        expect(entries.get("word/document.xml")?.toString("utf8")).toContain('w:w="11906"');
      } finally {
        NodeFS.rmSync(directory, { recursive: true, force: true });
      }
    }),
  );
});
