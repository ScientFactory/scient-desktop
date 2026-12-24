import { MAX_PODCAST_SCRIPT_CHARACTERS } from "@t3tools/contracts/project";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { joinHostPath } from "~/components/files/filePath";
import { AudioPreview } from "~/components/files/AudioPreview";
import { WorkspaceAudioPreview } from "~/components/files/FilePreviewPanel";
import { PodcastRecordingDetails } from "./PodcastRecordingDetails";
import { podcastDocumentAudioStem, type PodcastDocument } from "./podcastDocument";
import { usePodcastAudio, type PodcastAudio } from "./usePodcastAudio";
import { PodcastNarratorStatus } from "./PodcastNarratorStatus";
import { PodcastScriptText } from "./PodcastScriptText";

/** Narration controls and the saved MP3 for a podcast Markdown document. */
export function PodcastDocumentAudio({
  path,
  cwd,
  environmentId,
  projectId,
  threadRef,
  onOpenFile,
  savedDocument,
  savedTranscript,
  showScript = true,
  renderPlayer,
}: {
  path: string;
  /** The folder `onOpenFile` resolves paths against. */
  cwd: string;
  environmentId: EnvironmentId;
  projectId: ProjectId | undefined;
  threadRef?: ScopedThreadRef | undefined;
  onOpenFile?: ((path: string) => void) | undefined;
  savedDocument: PodcastDocument;
  savedTranscript: string;
  showScript?: boolean;
  renderPlayer?: ((path: string) => ReactNode) | undefined;
}) {
  const episode = savedDocument.script
    ? { ...savedDocument, stem: podcastDocumentAudioStem(path, savedDocument) }
    : undefined;
  const oversized = savedDocument.script.length > MAX_PODCAST_SCRIPT_CHARACTERS;
  const audio = usePodcastAudio({
    environmentId,
    projectId,
    episode,
    transcript: savedTranscript,
    savedScriptCwd:
      episode && path.replaceAll("\\", "/") === `Podcasts/${episode.stem}.md` ? cwd : undefined,
  });
  // Episodes live in the project's main workspace, which may differ from the opened folder.
  const openSaved = audio.root === cwd ? onOpenFile : undefined;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {audio.stage && (
          <p role="status" className="text-sm">
            {audio.stage}
          </p>
        )}
        {audio.canStop && (
          <Button size="sm" variant="ghost" onClick={audio.stop}>
            <T>Stop</T>
          </Button>
        )}
      </div>
      {episode && oversized && onOpenFile && <ShortenScript onClick={() => onOpenFile(path)} />}
      {episode && !oversized && audio.checked && !audio.path && !audio.error && !audio.stage && (
        <>
          {!audio.canStart && (
            <p className="text-sm text-muted-foreground">
              <T>Generating audio requires permission to write project files.</T>
            </p>
          )}
          <PodcastNarratorStatus audio={audio} />
          <Button
            size="sm"
            variant="outline"
            disabled={!audio.canGenerate}
            onClick={() => audio.generate()}
          >
            <T>Generate podcast</T>
          </Button>
        </>
      )}
      {audio.progress && <PodcastAudioProgress {...audio.progress} />}
      {episode && (
        <AudioResult
          {...{ threadRef, environmentId, renderPlayer, audio }}
          onOpenFile={openSaved}
          retryDisabled={oversized}
          onRewrite={onOpenFile ? () => onOpenFile(path) : undefined}
        />
      )}
      {showScript && audio.path && savedDocument.script && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            <T>Script</T>
          </summary>
          <PodcastScriptText language={savedDocument.settings.language} className="mt-2">
            {savedDocument.script}
          </PodcastScriptText>
        </details>
      )}
    </div>
  );
}

function PodcastAudioProgress({ completed, total }: { completed: number; total: number }) {
  const gt = useGT();
  const label = gt`${{ completed }} of ${{ total }} audio parts ready`;
  return (
    <div className="grid gap-1">
      <div
        role="progressbar"
        aria-label={gt`Podcast audio generation`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={completed}
        aria-valuetext={label}
        className="h-1.5 overflow-hidden rounded-full bg-secondary"
      >
        <div
          className="h-full rounded-full bg-primary"
          style={{ width: `${total ? (completed / total) * 100 : 0}%` }}
        />
      </div>
      <p className="text-xs text-muted-foreground tabular-nums" role="status">
        {label}
      </p>
    </div>
  );
}

function AudioResult({
  audio,
  threadRef,
  environmentId,
  onOpenFile,
  retryDisabled,
  onRewrite,
  renderPlayer,
}: {
  audio: PodcastAudio;
  threadRef: ScopedThreadRef | undefined;
  environmentId: EnvironmentId;
  onOpenFile: ((path: string) => void) | undefined;
  retryDisabled: boolean;
  onRewrite: (() => void) | undefined;
  renderPlayer?: ((path: string) => ReactNode) | undefined;
}) {
  const gt = useGT();
  const { path, root, error } = audio;
  return (
    <>
      {audio.openingAudioUrl && !path && (
        <AudioPreview name={gt`Opening preview`} src={audio.openingAudioUrl} compact />
      )}
      {path && root && (
        <div className="space-y-3">
          <p role="status" className="text-sm">
            <T>Podcast ready</T>
          </p>
          {renderPlayer ? (
            renderPlayer(path)
          ) : (
            <PodcastRecordingDetails key={joinHostPath(root, path)}>
              <WorkspaceAudioPreview
                environmentId={environmentId}
                {...(threadRef ? { threadRef, draft: false as const } : { draft: true as const })}
                absolutePath={joinHostPath(root, path)}
                workspaceRoot={root}
                name={path.split("/").at(-1) ?? path}
                workspaceMutationId={null}
                refreshKey={0}
              />
            </PodcastRecordingDetails>
          )}
          {onOpenFile && (
            <Button size="sm" variant="outline" onClick={() => onOpenFile(path)}>
              <T>Open saved file</T>
            </Button>
          )}
        </div>
      )}
      {error && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">
            {error.message}
          </p>
          {!error.lookup && !error.invalidScript && !audio.staged && (
            <PodcastNarratorStatus audio={audio} />
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={
              retryDisabled ||
              (error.invalidScript && !onRewrite) ||
              (!error.lookup && !error.invalidScript && !audio.canGenerate)
            }
            onClick={() => {
              if (error.lookup) audio.retryLookup();
              else if (error.invalidScript) onRewrite?.();
              else audio.generate();
            }}
          >
            {error.lookup
              ? gt`Retry lookup`
              : error.invalidScript
                ? gt`Rewrite script`
                : audio.staged
                  ? gt`Retry saving`
                  : gt`Retry audio`}
          </Button>
        </div>
      )}
    </>
  );
}

function ShortenScript({ onClick }: { onClick: () => void }) {
  const gt = useGT();
  return (
    <div className="space-y-2">
      <p className="text-sm">
        {gt`This transcript exceeds the ${{ limit: MAX_PODCAST_SCRIPT_CHARACTERS.toLocaleString() }}-character narration limit.`}
      </p>
      <Button size="sm" onClick={onClick}>
        <T>Shorten script</T>
      </Button>
    </div>
  );
}
