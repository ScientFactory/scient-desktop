import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";

import {
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThreadNativeMetadata,
} from "./orchestrationV2.ts";
import { OrchestratorMcpThreadImportInput } from "./orchestratorMcp.ts";
import { ThreadWorkspaceDestination } from "./rpc.ts";
import { WorkspaceTaskFolderInput } from "./workspaceFolders.ts";
import { WorktreeMcpStatusResult } from "./worktreeMcp.ts";

const literal = "/repo/feature ";

const roundTrip = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: unknown) => {
  const codec = Schema.toCodecJson(schema);
  return Schema.decodeUnknownSync(codec)(
    JSON.parse(JSON.stringify(Schema.encodeUnknownSync(codec)(value))),
  );
};

describe("worktree paths keep edge whitespace across the wire", () => {
  it("reports the attached worktree as written", () => {
    const status = {
      attached: true,
      worktreePath: literal,
      branch: "feature",
      projectWorkspaceRoot: "/repo",
      defaultStartFromOrigin: true,
    };
    expect(roundTrip(WorktreeMcpStatusResult, status)).toEqual(status);
    expect(roundTrip(WorktreeMcpStatusResult, { ...status, worktreePath: null })).toEqual({
      ...status,
      worktreePath: null,
    });
  });

  it("looks up a task folder by the literal worktree path", () => {
    expect(roundTrip(WorkspaceTaskFolderInput, { worktreePath: literal })).toEqual({
      worktreePath: literal,
    });
    expect(() => roundTrip(WorkspaceTaskFolderInput, { worktreePath: "  " })).toThrow();
  });
});

describe("action folders keep edge whitespace", () => {
  it("keeps a session's folder, used to resume it, as written", () => {
    expect(roundTrip(OrchestrationV2ProviderSession.fields.cwd, literal)).toBe(literal);
    const metadata = { cwd: literal, cursorStoreCwd: literal };
    expect(roundTrip(OrchestrationV2ProviderThreadNativeMetadata, metadata)).toEqual(metadata);
    expect(() => roundTrip(OrchestrationV2ProviderSession.fields.cwd, " ")).toThrow();
  });

  it("imports a thread into the exact checkout named", () => {
    expect(roundTrip(OrchestratorMcpThreadImportInput.fields.worktreePath, literal)).toBe(literal);
  });

  it("moves a thread to the exact folder", () => {
    const destination = { type: "directory", path: literal };
    expect(roundTrip(ThreadWorkspaceDestination, destination)).toEqual(destination);
  });
});
