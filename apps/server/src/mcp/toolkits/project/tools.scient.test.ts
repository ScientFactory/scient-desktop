import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { ProjectToolkit } from "./tools.ts";

describe("scient_thread_launch workspace strategy", () => {
  const decode = Schema.decodeUnknownSync(
    Schema.toCodecJson(ProjectToolkit.tools.scient_thread_launch.parametersSchema),
  );
  const launch = (worktreePath: string) =>
    decode({
      environmentId: "local",
      title: "Launch",
      workspaceStrategy: { type: "existing_worktree", worktreePath },
    });

  it("keeps edge whitespace in an existing worktree path", () => {
    expect(launch("/repo/feature ").workspaceStrategy).toEqual({
      type: "existing_worktree",
      worktreePath: "/repo/feature ",
    });
  });

  it("still rejects a blank existing worktree path", () => {
    expect(() => launch("   ")).toThrow();
  });
});
