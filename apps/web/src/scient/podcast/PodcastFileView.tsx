import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { PodcastDocumentAudio } from "./PodcastDialog";
import { podcastDocumentSources, readPodcastDocument } from "./podcastDocument";
import { PodcastSourceList } from "./PodcastSourceList";
import { usePodcastSourceOpening } from "./usePodcastSourceOpening";

export function PodcastFileView({
  contents,
  cwd,
  path,
  environmentId,
  projectId,
  threadRef,
  onOpenFile,
}: {
  contents: string;
  cwd: string;
  path: string;
  environmentId: EnvironmentId;
  projectId: ProjectId | undefined;
  threadRef: ScopedThreadRef;
  onOpenFile: (path: string) => void;
}) {
  const gt = useGT();
  const document = readPodcastDocument(contents);
  const openSource = usePodcastSourceOpening({
    environmentId,
    projectId,
    root: document?.sourceRoot ?? cwd,
    context: { threadRef, root: cwd, onOpenFile },
  });
  if (!document) {
    return (
      <p role="alert" className="p-4 text-sm text-muted-foreground">
        <T>Open Markdown to check the podcast settings in this file.</T>
      </p>
    );
  }
  const sources = podcastDocumentSources(document, gt`Pasted text`);
  const planningOccurrences = new Map<string, number>();
  return (
    <section className="scrollbar-gutter-both min-h-0 flex-1 overflow-auto p-4">
      <div className="mx-auto grid max-w-2xl gap-4">
        <PodcastDocumentAudio
          {...{ path, cwd, environmentId, projectId, threadRef, onOpenFile }}
          savedDocument={document}
          savedTranscript={contents}
        />
        {document.focus && (
          <div>
            <h2 className="mb-1 text-sm font-medium">
              <T>Episode brief</T>
            </h2>
            <p dir="auto" className="whitespace-pre-wrap text-start text-sm">
              {document.focus}
            </p>
          </div>
        )}
        {sources.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer">
              <T>Sources</T>
            </summary>
            <PodcastSourceList
              entries={sources}
              onOpen={(entry) => void openSource(entry)}
              finished
            />
          </details>
        )}
        {!!document.planning?.length && (
          <section className="space-y-2 text-sm">
            <h2 className="font-medium">
              <T>Planning conversation</T>
            </h2>
            {document.planning.map(({ request, reply }) => {
              const turn = JSON.stringify([request, reply]);
              const occurrence = (planningOccurrences.get(turn) ?? 0) + 1;
              planningOccurrences.set(turn, occurrence);
              return (
                <div key={turn + ":" + occurrence} className="space-y-2">
                  <p
                    dir="auto"
                    className="ms-8 whitespace-pre-wrap rounded-lg bg-muted p-2 text-start"
                  >
                    {request}
                  </p>
                  <p dir="auto" className="me-8 whitespace-pre-wrap p-2 text-start">
                    {reply}
                  </p>
                </div>
              );
            })}
          </section>
        )}
        {document.exchange && (
          <details className="text-sm">
            <summary className="cursor-pointer">
              <T>Saved context</T>
            </summary>
            <p dir="auto" className="mt-2 whitespace-pre-wrap text-start">
              {document.exchange}
            </p>
          </details>
        )}
      </div>
    </section>
  );
}
