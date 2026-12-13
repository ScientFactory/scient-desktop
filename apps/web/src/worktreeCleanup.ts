// SCIENT-FORK:START — containment keeps a POSIX worktree name's edge whitespace.
import { isSameOrInsideWorktreePath } from "@t3tools/shared/scientWorktreePath";
// SCIENT-FORK:END

import type { Project, ThreadShell } from "./types";

export function getOrphanedWorktreePathForThread(
  threads: ReadonlyArray<Pick<ThreadShell, "id" | "worktreePath">>,
  threadId: ThreadShell["id"],
  projects: ReadonlyArray<Pick<Project, "workspaceRoot">> = [],
): string | null {
  const targetThread = threads.find((thread) => thread.id === threadId);
  if (!targetThread) {
    return null;
  }

  // SCIENT-FORK:START — removal force-deletes this path, so keep it as written: an imported
  // `/repo/feature ` is not its sibling `/repo/feature`.
  const targetWorktreePath = targetThread.worktreePath;
  if (!targetWorktreePath?.trim()) {
    return null;
  }
  // SCIENT-FORK:END

  // Confirming deletion force-removes the folder, including any project or
  // other thread's checkout inside it.
  // SCIENT-FORK:START — literal containment: `/repo/feature /nested` lies inside
  // `/repo/feature `, and `/repo/feature` does not.
  const isShared =
    threads.some(
      (thread) =>
        thread.id !== threadId &&
        thread.worktreePath !== null &&
        isSameOrInsideWorktreePath(targetWorktreePath, thread.worktreePath),
    ) ||
    projects.some((project) =>
      isSameOrInsideWorktreePath(targetWorktreePath, project.workspaceRoot),
    );
  // SCIENT-FORK:END

  return isShared ? null : targetWorktreePath;
}

export function formatWorktreePathForDisplay(worktreePath: string): string {
  const trimmed = worktreePath.trim();
  if (!trimmed) {
    return worktreePath;
  }
  // SCIENT-FORK:START — quote a name with edge whitespace, so `"feature "` reads apart from its
  // sibling `feature`.
  const literalName =
    worktreePath
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) ?? "";
  if (literalName.trim().length > 0 && literalName !== literalName.trim()) {
    return JSON.stringify(literalName);
  }
  // SCIENT-FORK:END

  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/");
  const lastPart = parts[parts.length - 1]?.trim() ?? "";
  return lastPart.length > 0 ? lastPart : trimmed;
}
