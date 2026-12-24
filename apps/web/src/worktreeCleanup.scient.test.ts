import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { getOrphanedWorktreePathForThread } from "./worktreeCleanup";

const thread = (id: string, worktreePath: string | null) => ({
  id: ThreadId.make(id),
  worktreePath,
});

describe("getOrphanedWorktreePathForThread with edge whitespace", () => {
  // `/repo/feature ` and `/repo/feature` are separate worktrees; deletion force-removes the path.

  it("tells sibling worktrees apart when their names differ only by edge whitespace", () => {
    const threads = [
      thread("imported", "/tmp/repo/worktrees/feature "),
      thread("sibling", "/tmp/repo/worktrees/feature"),
    ];
    expect(getOrphanedWorktreePathForThread(threads, ThreadId.make("imported"))).toBe(
      "/tmp/repo/worktrees/feature ",
    );
    expect(getOrphanedWorktreePathForThread(threads, ThreadId.make("sibling"))).toBe(
      "/tmp/repo/worktrees/feature",
    );
  });

  it("keeps a worktree with another thread's checkout inside it", () => {
    const threads = [
      thread("imported", "/tmp/repo/worktrees/feature "),
      thread("nested", "/tmp/repo/worktrees/feature /nested"),
    ];
    expect(getOrphanedWorktreePathForThread(threads, ThreadId.make("imported"))).toBeNull();
  });

  it("keeps a worktree with a project inside it", () => {
    for (const workspaceRoot of [
      "/tmp/repo/worktrees/feature ",
      "/tmp/repo/worktrees/feature /",
      "/tmp/repo/worktrees/feature /packages/app",
    ]) {
      expect(
        getOrphanedWorktreePathForThread(
          [thread("imported", "/tmp/repo/worktrees/feature ")],
          ThreadId.make("imported"),
          [{ workspaceRoot }],
        ),
      ).toBeNull();
    }
  });

  it("still matches Windows paths across separators and case", () => {
    const threads = [
      thread("imported", "C:\\repo\\worktrees\\feature"),
      thread("nested", "c:/repo/worktrees/feature/nested/"),
    ];
    expect(getOrphanedWorktreePathForThread(threads, ThreadId.make("imported"))).toBeNull();
  });

  it("treats a blank worktree path as no worktree", () => {
    expect(
      getOrphanedWorktreePathForThread([thread("blank", "   ")], ThreadId.make("blank")),
    ).toBeNull();
  });
});
