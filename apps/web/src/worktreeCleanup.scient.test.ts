import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { formatWorktreePathForDisplay, getOrphanedWorktreePathForThread } from "./worktreeCleanup";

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

describe("formatWorktreePathForDisplay with edge whitespace", () => {
  it("quotes a name with edge whitespace so siblings read differently", () => {
    expect(formatWorktreePathForDisplay("/tmp/repo/worktrees/feature ")).toBe('"feature "');
    expect(formatWorktreePathForDisplay("/tmp/repo/worktrees/ feature/")).toBe('" feature"');
    expect(formatWorktreePathForDisplay("/tmp/repo/worktrees/feature")).toBe("feature");
    expect(formatWorktreePathForDisplay("C:\\repo\\feature\\")).toBe("feature");
    expect(formatWorktreePathForDisplay("/tmp/repo/ ")).toBe('" "');
  });
});
