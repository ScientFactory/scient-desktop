import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { PodcastsPage } from "./PodcastCollection";
import { useThreadPodcastHasEpisode } from "./podcastComposerJobs";
import { ThreadPodcastComposer } from "./ThreadPodcastComposer";
import { openThreadPodcast, updatePodcastDraft, useThreadPodcastDraft } from "./threadPodcastDraft";

export function ThreadPodcastPanel({
  project,
  cwd,
  threadRef,
  collection,
  onOpenFile,
  chatModel,
  onDraftPrompt,
}: {
  project: EnvironmentProject | null;
  cwd: string | undefined;
  threadRef: ScopedThreadRef;
  collection: "all" | "project" | undefined;
  onOpenFile: (path: string) => void;
  chatModel: ModelSelection | null | undefined;
  onDraftPrompt: (request: string) => void;
}) {
  const hasCurrentEpisode = useThreadPodcastHasEpisode(threadRef);
  const key = scopedThreadKey(threadRef);
  const { savedEpisode } = useThreadPodcastDraft(key);

  if (collection) {
    return (
      <PodcastsPage
        key={collection}
        threadRef={threadRef}
        {...(cwd ? { sourceContext: { threadRef, root: cwd, onOpenFile } } : {})}
        {...(project
          ? {
              scopeProject: project,
              ...(collection === "project" && { project }),
              ...((hasCurrentEpisode || savedEpisode) && {
                onResume: () => {
                  if (hasCurrentEpisode) updatePodcastDraft(key, { showEpisode: true });
                  openThreadPodcast(threadRef);
                },
              }),
            }
          : {})}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {project && cwd && (
        <ThreadPodcastComposer
          {...{ project, threadRef, chatModel, onDraftPrompt, onOpenFile }}
          sourceRoot={cwd}
        />
      )}
    </div>
  );
}
