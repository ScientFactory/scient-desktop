import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { toastManager } from "~/components/ui/toast";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useRightPanelStore } from "~/rightPanelStore";
import { readProject, readThreadShells } from "~/state/entities";
import { openLibrarySource } from "../sources/librarySourceRequest";
import type { PodcastSourceResult } from "./podcastSourceReport";

export type PodcastSourceContext = {
  threadRef: ScopedThreadRef;
  root: string;
  onOpenFile: (path: string) => void;
};

export function usePodcastSourceOpening({
  environmentId,
  projectId,
  root,
  context,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | undefined;
  root: string;
  context?: PodcastSourceContext | undefined;
}) {
  const gt = useGT();
  const router = useRouter();
  const openProjectDraft = useNewThreadHandler();
  return async ({ path, sourceId }: Pick<PodcastSourceResult, "path" | "sourceId">) => {
    if (!path && !sourceId) return;
    if (path && (/^(?:[\\/]|[a-z]:)/iu.test(path) || path.split(/[\\/]/u).includes(".."))) {
      toastManager.add({
        type: "error",
        title: gt`This source is outside the podcast workspace.`,
      });
      return;
    }
    const open = (threadRef: ScopedThreadRef) => {
      if (sourceId) openLibrarySource({ threadRef, root, sourceId });
      else if (path) useRightPanelStore.getState().openFile(threadRef, path);
    };
    if (context?.threadRef.environmentId === environmentId && context.root === root) {
      if (!sourceId && path) context.onOpenFile(path);
      else open(context.threadRef);
      return;
    }
    const project = projectId && readProject(scopeProjectRef(environmentId, projectId));
    if (!project) {
      toastManager.add({ type: "error", title: gt`The podcast project is unavailable.` });
      return;
    }
    const existing = readThreadShells().find(
      (thread) =>
        thread.environmentId === environmentId &&
        thread.projectId === project.id &&
        (thread.worktreePath ?? project.workspaceRoot) === root,
    );
    try {
      if (existing) {
        await router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: existing.id },
        });
        open(scopeThreadRef(environmentId, existing.id));
      } else if (root === project.workspaceRoot) {
        // Use the project viewer in an unsent draft when there is no existing chat to host it.
        const draft = await openProjectDraft(scopeProjectRef(environmentId, project.id), {
          envMode: "local",
          worktreePath: null,
        });
        if (draft) open(scopeThreadRef(environmentId, draft.threadId));
      } else {
        toastManager.add({
          type: "error",
          title: gt`The worktree used for this source is unavailable.`,
        });
      }
    } catch {
      toastManager.add({ type: "error", title: gt`Couldn’t open the podcast source.` });
    }
  };
}
