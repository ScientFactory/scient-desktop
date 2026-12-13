import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { getOrphanedWorktreePathForThread } from "./worktreeCleanup";

const thread = (id: string, worktreePath: string | null) => ({
  id: ThreadId.make(id),
  worktreePath,
});

describe("getOrphanedWorktreePathForThread with edge whitespace", () => {
  // `/repo/feature ` and `/repo/feature` are separate worktrees; deletion force-removes the path.
  it("returns the deleted thread's own worktree, not its trimmed sibling", () => {
    const literal = "/tmp/repo/worktrees/feature ";
    expect(
      getOrphanedWorktreePathForThread(
        [thread("imported", literal), thread("elsewhere", "/tmp/repo/worktrees/other")],
        ThreadId.make("imported"),
        [{ workspaceRoot: "/tmp/repo" }],
      ),
    ).toBe(literal);
  });

  it("keeps a worktree whose name only differs by edge whitespace from a used sibling", () => {
    const threads = [
      thread("imported", "/tmp/repo/worktrees/feature "),
      thread("sibling", "/tmp/repo/worktrees/feature"),
    ];
    expect(getOrphanedWorktreePathForThread(threads, ThreadId.make("imported"))).toBeNull();
    expect(getOrphanedWorktreePathForThread(threads, ThreadId.make("sibling"))).toBeNull();
  });

  it("treats a blank worktree path as no worktree", () => {
    expect(
      getOrphanedWorktreePathForThread([thread("blank", "   ")], ThreadId.make("blank")),
    ).toBeNull();
  });
});
