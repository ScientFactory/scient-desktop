import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ModelSelection, ScopedThreadRef } from "@t3tools/contracts";
import { useQuietThreadProjection } from "~/state/entities";
import { SavedThreadPodcast } from "./PodcastDialog";
import { PodcastsPage, ThreadPodcastComposer, useThreadPodcastHasEpisode } from "./PodcastsPage";
import { usePodcastActivity } from "./podcastActivity";
import { podcastVersions } from "./podcastVersions";
import { openThreadPodcast, updatePodcastDraft } from "./threadPodcastDraft";

export function ThreadPodcastPanel({
  project,
  cwd,
  threadRef,
  detailThreadRef,
  collection,
  onOpenFile,
  chatModel,
  onDraftPrompt,
}: {
  project: EnvironmentProject | null;
  cwd: string | undefined;
  threadRef: ScopedThreadRef;
  detailThreadRef: ScopedThreadRef | null;
  collection: "all" | "project" | undefined;
  onOpenFile: (path: string) => void;
  chatModel: ModelSelection | null | undefined;
  onDraftPrompt: (request: string) => void;
}) {
  const hasCurrentEpisode = useThreadPodcastHasEpisode(threadRef);
  const legacyStem = usePodcastActivity(threadRef).target?.stem;
  const projection = useQuietThreadProjection(
    !collection && legacyStem ? detailThreadRef : null,
  )?.projection;

  if (collection) {
    return (
      <PodcastsPage
        key={collection}
        {...(cwd ? { sourceContext: { threadRef, root: cwd, onOpenFile } } : {})}
        {...(project
          ? {
              scopeProject: project,
              ...(collection === "project" && { project }),
              ...(hasCurrentEpisode && {
                onResume: () => {
                  updatePodcastDraft(scopedThreadKey(threadRef), { showEpisode: true });
                  openThreadPodcast(threadRef);
                },
              }),
            }
          : {})}
      />
    );
  }

  const legacyEpisode = legacyStem
    ? podcastVersions(projection, threadRef.threadId).find((episode) => episode.stem === legacyStem)
    : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {project && cwd && (
        <ThreadPodcastComposer
          {...{ project, threadRef, chatModel, onDraftPrompt, onOpenFile }}
          sourceRoot={cwd}
        />
      )}
      {legacyEpisode && (
        <div className="min-h-0 overflow-y-auto p-4">
          <SavedThreadPodcast
            key={legacyEpisode.stem}
            environmentId={threadRef.environmentId}
            projectId={project?.id}
            {...{ cwd, threadRef, onOpenFile }}
            version={legacyEpisode}
            onRevise={() => {
              if (project && cwd)
                openThreadPodcast(threadRef, { text: legacyEpisode.script ?? "" });
            }}
          />
        </div>
      )}
    </div>
  );
}
