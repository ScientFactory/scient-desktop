import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { AssetResource } from "./assets.ts";

const decodeAssetResource = Schema.decodeUnknownSync(AssetResource);
const decodeLegacyWorkspaceFile = Schema.decodeUnknownSync(
  Schema.TaggedStruct("workspace-file", {
    threadId: Schema.String,
    path: Schema.String,
  }),
);

describe("AssetResource", () => {
  it("accepts both locators during a rolling client/server upgrade", () => {
    const resource = decodeAssetResource({
      _tag: "workspace-file",
      cwd: "/workspace",
      relativePath: "reports/paper.pdf",
      threadId: "thread-1",
      path: "/workspace/reports/paper.pdf",
    });

    expect(resource).toMatchObject({ cwd: "/workspace", relativePath: "reports/paper.pdf" });
    expect(decodeLegacyWorkspaceFile(resource)).toEqual({
      _tag: "workspace-file",
      threadId: "thread-1",
      path: "/workspace/reports/paper.pdf",
    });
  });

  it("rejects incomplete or unsafe environment capabilities", () => {
    expect(() =>
      decodeAssetResource({ _tag: "environment-file", path: "/tmp/file.txt" }),
    ).toThrow();
    expect(() =>
      decodeAssetResource({
        _tag: "environment-file",
        path: "/tmp/file\0.txt",
        access: "exact",
      }),
    ).toThrow();
  });
});
