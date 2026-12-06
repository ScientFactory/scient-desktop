import { describe, expect, it } from "vite-plus/test";

import { classifyToolActivity, mergeToolActivityData } from "./toolActivity.ts";

describe("toolActivity", () => {
  it("classifies from kind and toolName without sniffing titles", () => {
    expect(classifyToolActivity({ data: { kind: "read" } })).toBe("read");
    expect(classifyToolActivity({ data: { toolName: "Grep" } })).toBe("search");
    expect(classifyToolActivity({ data: { toolName: "Read" } })).toBe("read");
    for (const toolName of ["github.read_file", "mongodb.find", "mcp__github__read_file"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Find", data: {} })).toBe("other");
  });

  // SCIENT-FORK:START
  // regression: cac738b234 fix(timeline): refine trace symbols and thought typography
  it.each(["Edit", "Write", "MultiEdit", "edit", "write", "multi_edit"])(
    "classifies native %s tools without edit-kind metadata",
    (toolName) => {
      expect(
        classifyToolActivity({
          itemType: "dynamic_tool_call",
          data: { toolName, rawInput: { file_path: "src/example.ts" } },
        }),
      ).toBe("file_change");
    },
  );

  it("keeps namespaced edit tools and edit-like titles generic", () => {
    for (const toolName of ["github.edit", "mcp__other__Write", "other/MultiEdit", "EditReport"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Edit", data: {} })).toBe("other");
  });

  // SCIENT-FORK:END

  it("keeps the previous rawInput when a later update is empty and replaces it otherwise", () => {
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: {}, kind: "read" }),
    ).toEqual({
      rawInput: { path: "src/a.ts" },
      kind: "read",
    });
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });
});
