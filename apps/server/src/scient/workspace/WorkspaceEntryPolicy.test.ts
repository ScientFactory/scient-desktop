import { describe, expect, it } from "vite-plus/test";

import {
  type WorkspaceEntryDisposition,
  workspaceEntryDisposition,
} from "./WorkspaceEntryPolicy.ts";

const ordinaryFiles = (reasonCode: string): WorkspaceEntryDisposition => ({
  visibility: "ordinary",
  mutation: "files",
  reasonCode,
});

const ordinaryOwner = (reasonCode: string): WorkspaceEntryDisposition => ({
  visibility: "ordinary",
  mutation: "owner",
  reasonCode,
});

const internalOwner = (reasonCode: string): WorkspaceEntryDisposition => ({
  visibility: "internal",
  mutation: "owner",
  reasonCode,
});

describe("workspaceEntryDisposition", () => {
  // regression: 4d231554f5 feat(server): define workspace entry visibility policy
  it.each([
    ["README.md", ordinaryFiles("workspace.project-material")],
    [".env", ordinaryFiles("workspace.project-material")],
    [".scient/project.json", ordinaryOwner("scient.project-identity")],
    [".git/config", internalOwner("tool.git")],
    ["node_modules/pkg/index.js", internalOwner("dependency.node-modules")],
    [".scient-next/userdata/state.sqlite", internalOwner("scient.runtime-state")],
    [".scient/project-init.json", internalOwner("scient.project-transaction")],
    [".scient/sources/records/source.json", ordinaryOwner("scient.sources-durable-data")],
    [".scient/sources/operations/import.json", internalOwner("scient.sources-runtime")],
  ] satisfies ReadonlyArray<readonly [string, WorkspaceEntryDisposition]>)(
    "classifies %s without broad name heuristics",
    (relativePath, expected) => {
      expect(workspaceEntryDisposition(relativePath)).toEqual(expected);
    },
  );

  it("normalizes Windows separators without treating lookalikes as internals", () => {
    expect(workspaceEntryDisposition("packages\\app\\node_modules\\pkg")).toEqual(
      internalOwner("dependency.node-modules"),
    );
    expect(workspaceEntryDisposition("notes\\.git-history.md")).toEqual(
      ordinaryFiles("workspace.project-material"),
    );
  });

  // regression: 4d231554f5 feat(server): define workspace entry visibility policy
  it("defaults unknown in-workspace material to visible and Files-owned", () => {
    expect(workspaceEntryDisposition(".unknown/cache/history.json")).toEqual(
      ordinaryFiles("workspace.project-material"),
    );
    expect(workspaceEntryDisposition(".scient/future-subsystem/evidence.json")).toEqual(
      ordinaryFiles("scient.unknown-project-material"),
    );
  });
});
