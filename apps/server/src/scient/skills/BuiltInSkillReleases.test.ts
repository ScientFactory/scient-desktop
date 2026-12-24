// oxlint-disable effecttsgo/node-builtin-import -- Test compares embedded bytes with review files.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { BUILT_IN_DOCUMENT_LAB_SKILL_SOURCES } from "./BuiltInDocumentLabSkillSources.ts";
import { BUILT_IN_SKILL_SOURCES } from "./BuiltInSkillSources.ts";

describe("Scient built-in skill releases", () => {
  it("keeps bundle-safe bytes identical to the human-reviewable release files", async () => {
    for (const source of [...BUILT_IN_SKILL_SOURCES, ...BUILT_IN_DOCUMENT_LAB_SKILL_SOURCES]) {
      const root = NodePath.join(import.meta.dirname, "built-ins", source.directoryName);
      for (const [relativePath, contents] of Object.entries(source.files)) {
        await expect(NodeFSP.readFile(NodePath.join(root, relativePath), "utf8")).resolves.toBe(
          contents,
        );
      }
    }
  });
});
