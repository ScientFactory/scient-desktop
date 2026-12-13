import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { PodcastIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { AudioPreviewUnmountContext } from "~/components/files/AudioPreview";
import { WorkspaceAudioPreview } from "~/components/files/FilePreviewPanel";
import { joinHostPath } from "~/components/files/filePath";
import { useFileDownload } from "~/components/files/useFileDownload";
import { Button } from "~/components/ui/button";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { useRecordingRead } from "../recordings/useRecordingRead";
import { CollectionDetailBody, CollectionDetailHeader } from "../sources/CollectionDetail";
import { episodeKey, trashSuffix, type SavedEpisode } from "./podcastCollectionFiles";
import { PodcastDocumentAudio } from "./PodcastDialog";
import {
  podcastDocumentSources,
  readPodcastDocument,
  type PodcastDocument,
} from "./podcastDocument";
import { PodcastRecordingDetails } from "./PodcastRecordingDetails";
import { PodcastScriptText } from "./PodcastScriptText";
import { PodcastSourceList } from "./PodcastSourceList";
import { isTargetMinutes } from "./podcastVersions";
import { usePodcastSourceOpening, type PodcastSourceContext } from "./usePodcastSourceOpening";

export function focusEpisodeHeading(heading: HTMLHeadingElement | null) {
  heading?.focus();
}

export const playedSchema = Schema.Array(Schema.String);

const positionKey = (key: string) => "scient.podcasts.position." + key;
export const readPosition = (key: string) =>
  readLocalStorageValue(positionKey(key), 0, Schema.Number);
export const savePosition = (key: string, time: number) =>
  writeLocalStorageValue(positionKey(key), time, 0, Schema.Number);
const audioClock = (s: number) =>
  Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");

export function PodcastEpisodeDetail({
  episode,
  initialDocument,
  onBack,
  showTranscript,
  takePlayRequest,
  onTranscriptChange,
  sourceContext,
  toolbar,
  actions,
}: {
  episode: SavedEpisode;
  initialDocument?: PodcastDocument | undefined;
  onBack: () => void;
  showTranscript: boolean;
  takePlayRequest?: (() => boolean) | undefined;
  onTranscriptChange: (value: boolean) => void;
  sourceContext?: PodcastSourceContext | undefined;
  toolbar: ReactNode;
  actions: ReactNode;
}) {
  const gt = useGT();
  const { project, path, title, added, scriptPath } = episode;
  const cwd = project.workspaceRoot;
  const download = useFileDownload(project.environmentId);
  const [duration, setDuration] = useState(0);
  const read = useAtomCommand(projectEnvironment.readFileOrdered, { reportFailure: false });
  const transcript = useRecordingRead(scriptPath ? episode.key : "", async (signal) => {
    const result = await read(
      { environmentId: project.environmentId, input: { cwd, relativePath: scriptPath ?? "" } },
      { signal },
    );
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
    return result.value.contents;
  });
  const savedDocument = transcript.data ? readPodcastDocument(transcript.data) : undefined;
  const document = savedDocument ?? initialDocument;
  const sources = document ? podcastDocumentSources(document, gt`Pasted text`) : [];
  const sourceCount = sources.filter(({ status }) => status !== "unreadable").length;
  const openSource = usePodcastSourceOpening({
    environmentId: project.environmentId,
    projectId: project.id,
    root: document?.sourceRoot ?? cwd,
    context: sourceContext,
  });
  const metadata = [
    project.title,
    added !== null ? new Date(added).toLocaleDateString() : undefined,
    document && isTargetMinutes(document.settings.length)
      ? gt`Target ${{ minutes: document.settings.length }} min`
      : undefined,
    duration > 0 ? gt`Runtime ${{ duration: audioClock(duration) }}` : undefined,
    document ? (document.settings.hosts === 2 ? gt`Two hosts` : gt`Solo narration`) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <CollectionDetailHeader label={gt`Podcasts`} title={gt`Back to Podcasts`} onBack={onBack}>
        {toolbar}
      </CollectionDetailHeader>
      <CollectionDetailBody>
        <section aria-label={gt`Podcast episode`} className="mx-auto grid w-full max-w-2xl gap-4">
          <header className="grid gap-2">
            <div className="grid size-9 place-items-center rounded-md bg-primary/10 text-primary">
              <PodcastIcon aria-hidden="true" className="size-4" />
            </div>
            <div>
              <h2
                ref={focusEpisodeHeading}
                tabIndex={-1}
                dir="auto"
                className="break-words text-start text-lg font-semibold outline-none"
              >
                {title}
              </h2>
              <p className="text-xs text-muted-foreground">{metadata}</p>
            </div>
          </header>
          <div className="grid gap-2 rounded-lg border bg-card p-3 text-sm">
            {savedDocument?.scriptVersionId &&
            transcript.data &&
            scriptPath &&
            !trashSuffix.test(path) ? (
              <PodcastDocumentAudio
                path={scriptPath}
                cwd={cwd}
                environmentId={project.environmentId}
                projectId={project.id}
                savedDocument={savedDocument}
                savedTranscript={transcript.data}
                showScript={false}
                onOpenFile={sourceContext?.root === cwd ? sourceContext.onOpenFile : undefined}
                renderPlayer={(audioPath) => (
                  <>
                    <EpisodePlayer
                      project={project}
                      cwd={cwd}
                      path={audioPath}
                      takePlayRequest={takePlayRequest}
                      onDuration={setDuration}
                    />
                    {download && (
                      <Button size="sm" variant="outline" onClick={() => download(cwd, audioPath)}>
                        {gt`Download MP3`}
                      </Button>
                    )}
                  </>
                )}
              />
            ) : episode.hasAudio !== false &&
              (!scriptPath || transcript.data !== undefined || transcript.isError) ? (
              <EpisodePlayer
                project={project}
                cwd={cwd}
                path={path}
                onDuration={setDuration}
                takePlayRequest={scriptPath && transcript.isError ? undefined : takePlayRequest}
              />
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">{actions}</div>
              {download &&
                episode.hasAudio !== false &&
                (!scriptPath || transcript.data !== undefined || transcript.isError) &&
                !savedDocument?.scriptVersionId && (
                  <Button size="sm" variant="outline" onClick={() => download(cwd, path)}>
                    {gt`Download MP3`}
                  </Button>
                )}
            </div>
          </div>
          {(scriptPath || sources.length > 0) && (
            <div className="text-sm">
              {scriptPath && (
                <details
                  className="border-t py-2"
                  open={showTranscript}
                  onToggle={(event) => onTranscriptChange(event.currentTarget.open)}
                >
                  <summary className="cursor-pointer font-medium">{gt`Transcript`}</summary>
                  {document || transcript.data ? (
                    <PodcastScriptText language={document?.settings.language} className="mt-2">
                      {document?.script ?? transcript.data ?? ""}
                    </PodcastScriptText>
                  ) : (
                    <p className="mt-2">
                      {transcript.isError ? gt`Could not open the saved script.` : gt`Loading…`}
                    </p>
                  )}
                </details>
              )}
              {sources.length > 0 && (
                <details
                  className="border-t py-2"
                  open={sources.some((source) => source.status === "unreadable") || undefined}
                >
                  <summary className="cursor-pointer font-medium">
                    {gt`Sources`} <span className="text-muted-foreground">{sourceCount}</span>
                  </summary>
                  <PodcastSourceList
                    entries={sources}
                    onOpen={(entry) => void openSource(entry)}
                    finished
                  />
                </details>
              )}
            </div>
          )}
        </section>
      </CollectionDetailBody>
    </>
  );
}

export function EpisodePlayer({
  project,
  cwd,
  path,
  onDuration,
  onAudio,
  onPlaying,
  takePlayRequest,
  initialScript = false,
  scriptPath,
}: {
  project: EnvironmentProject;
  cwd: string;
  path: string;
  takePlayRequest?: (() => boolean) | undefined;
  onDuration?: (duration: number) => void;
  onAudio?: (audio: HTMLAudioElement) => void;
  onPlaying?: (value: boolean) => void;
  initialScript?: boolean;
  /** The script to offer beside the player, as on disk. */
  scriptPath?: string | undefined;
}) {
  const gt = useGT();
  const [show, setShow] = useState(initialScript);
  const key = episodeKey(project, path);
  const lastSaved = useRef(0);
  function remember(el: HTMLAudioElement) {
    if (!el.readyState || el.ended) return;
    const time = Math.floor(el.currentTime);
    if (time !== lastSaved.current && Number.isFinite(time)) {
      lastSaved.current = time;
      savePosition(key, time);
    }
  }
  const read = useAtomCommand(projectEnvironment.readFileOrdered, { reportFailure: false });
  const script = useRecordingRead(scriptPath && show ? scriptPath : "", async (signal) => {
    const result = await read(
      {
        environmentId: project.environmentId,
        input: { cwd, relativePath: scriptPath ?? "" },
      },
      { signal },
    );
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
    const draft = readPodcastDocument(result.value.contents);
    return { text: draft?.script ?? result.value.contents, language: draft?.settings.language };
  });
  return (
    <div
      className="mt-3 grid gap-2 text-sm"
      onLoadedMetadataCapture={(event) => {
        const el = event.target;
        if (!(el instanceof HTMLAudioElement)) return;
        onAudio?.(el);
        if (Number.isFinite(el.duration)) {
          onDuration?.(el.duration);
          const position = readPosition(key);
          if (position > 0 && position < el.duration) {
            el.currentTime = position;
            lastSaved.current = position;
          }
        }
        if (takePlayRequest?.()) void el.play().catch(() => onPlaying?.(false));
      }}
      onDurationChangeCapture={(event) => {
        const el = event.target;
        if (el instanceof HTMLAudioElement && Number.isFinite(el.duration))
          onDuration?.(el.duration);
      }}
      onPlayCapture={() => {
        onPlaying?.(true);
      }}
      onTimeUpdateCapture={(event) => {
        if (event.target instanceof HTMLAudioElement) remember(event.target);
      }}
      onSeekedCapture={(event) => {
        const el = event.target;
        if (el instanceof HTMLAudioElement && el.paused && !el.ended) {
          remember(el);
        }
      }}
      onPauseCapture={(event) => {
        onPlaying?.(false);
        const el = event.target;
        if (el instanceof HTMLAudioElement) {
          remember(el);
        }
      }}
      onEndedCapture={() => {
        onPlaying?.(false);
        lastSaved.current = 0;
        savePosition(key, 0);
        writeLocalStorageValue(
          "scient.podcasts.played",
          (previous) => [...new Set([...previous, key])],
          [] as readonly string[],
          playedSchema,
        );
      }}
    >
      <AudioPreviewUnmountContext
        value={(element) => {
          element.pause();
        }}
      >
        <PodcastRecordingDetails key={key}>
          <WorkspaceAudioPreview
            environmentId={project.environmentId}
            draft
            absolutePath={joinHostPath(cwd, path)}
            workspaceRoot={cwd}
            name={path.slice("Podcasts/".length)}
            workspaceMutationId={null}
            refreshKey={0}
          />
        </PodcastRecordingDetails>
      </AudioPreviewUnmountContext>
      {scriptPath && (
        <div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-expanded={show}
            onClick={() => setShow(!show)}
          >
            {show ? gt`Hide script` : gt`View script`}
          </Button>
        </div>
      )}
      {scriptPath &&
        show &&
        (script.data ? (
          <PodcastScriptText language={script.data.language}>{script.data.text}</PodcastScriptText>
        ) : (
          <p>{script.isError ? gt`Could not open the saved script.` : gt`Loading…`}</p>
        ))}
    </div>
  );
}
