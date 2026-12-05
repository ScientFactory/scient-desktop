import {
  MAX_PODCAST_SCRIPT_CHARACTERS,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { type ReactNode, useEffect, useEffectEvent, useRef } from "react";
import { Button } from "~/components/ui/button";
import { joinHostPath } from "~/components/files/filePath";
import { WorkspaceAudioPreview } from "~/components/files/FilePreviewPanel";
import { newMessageId } from "~/lib/utils";
import { podcastDocumentAudioStem, type PodcastDocument } from "./podcastDocument";
import type { PodcastVersion } from "./podcastVersions";
import { viewedPodcastRender, usePodcastActivity } from "./podcastActivity";
import { usePodcastAudio } from "./usePodcastAudio";
import { PodcastNarratorStatus } from "./PodcastNarratorStatus";
import { PodcastScriptText } from "./PodcastScriptText";
import { openLibrarySource } from "../sources/librarySourceRequest";

function documentAudioVersion(path: string, document: PodcastDocument): PodcastVersion {
  return {
    ...document,
    library: [...document.library],
    id: newMessageId(),
    number: 1,
    run: undefined,
    stem: podcastDocumentAudioStem(path, document),
    ...(document.episodeId ? { episodeId: document.episodeId } : {}),
    ...(document.scriptVersionId ? { scriptVersionId: document.scriptVersionId } : {}),
    oversized: document.script.length > MAX_PODCAST_SCRIPT_CHARACTERS,
    unreadable: false,
  };
}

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
  const version = savedDocument.script ? documentAudioVersion(path, savedDocument) : undefined;
  const audio = usePodcastAudio(
    threadRef ?? environmentId,
    cwd,
    version,
    projectId,
    false,
    undefined,
    undefined,
    {
      savedTranscript,
    },
  );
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
      {version?.oversized && onOpenFile && <ShortenScript onClick={() => onOpenFile(path)} />}
      {version &&
        !version.oversized &&
        audio.checked &&
        !audio.path &&
        !audio.error &&
        !audio.stage && (
          <>
            <PodcastNarratorStatus audio={audio} />
            <Button
              size="sm"
              variant="outline"
              disabled={!audio.canGenerate}
              onClick={audio.generate}
            >
              <T>Generate podcast</T>
            </Button>
          </>
        )}
      {audio.progress && <PodcastAudioProgress {...audio.progress} />}
      {version && (
        <AudioResult
          {...{ cwd, threadRef, environmentId, version, onOpenFile }}
          audio={audio}
          renderPlayer={renderPlayer}
          onRewrite={onOpenFile ? () => onOpenFile(path) : undefined}
        />
      )}
      {showScript && audio.path && version?.script && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            <T>Script</T>
          </summary>
          <PodcastScriptText language={version.settings.language} className="mt-2">
            {version.script}
          </PodcastScriptText>
        </details>
      )}
    </div>
  );
}

function VersionSources({
  sources,
  onOpenFile,
}: {
  sources: readonly string[];
  onOpenFile: (path: string) => void;
}) {
  if (!sources.length) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {sources.map((path) => (
        <button
          key={path}
          type="button"
          aria-label={path}
          onClick={() => onOpenFile(path)}
          className="max-w-full break-all rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground"
        >
          {path.split("/").at(-1)}
        </button>
      ))}
    </div>
  );
}

function PodcastAudioProgress({ completed, total }: { completed: number; total?: number }) {
  const gt = useGT();
  const label =
    total !== undefined
      ? gt("{completed} of {total} audio parts ready", { completed, total })
      : completed === 1
        ? gt("1 audio part ready")
        : completed > 0
          ? gt("{completed} audio parts ready", { completed })
          : undefined;
  return (
    <div className="grid gap-1">
      <div
        role="progressbar"
        aria-label={gt("Podcast audio generation")}
        aria-valuemin={total === undefined ? undefined : 0}
        aria-valuemax={total}
        aria-valuenow={total === undefined ? undefined : completed}
        aria-valuetext={label}
        className="h-1.5 overflow-hidden rounded-full bg-secondary"
      >
        {total === undefined ? (
          <div className="h-full w-1/4 rounded-full bg-primary motion-safe:animate-[podcast-progress_1.8s_ease-in-out_infinite_alternate] motion-reduce:mx-auto" />
        ) : (
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${(completed / total) * 100}%` }}
          />
        )}
      </div>
      {label && (
        <p className="text-xs text-muted-foreground tabular-nums" role="status">
          {label}
        </p>
      )}
    </div>
  );
}

function VersionHeader({
  threadRef,
  cwd,
  version,
  onOpenFile,
}: {
  threadRef: ScopedThreadRef;
  cwd: string | undefined;
  version: PodcastVersion;
  onOpenFile: (path: string) => void;
}) {
  const gt = useGT();
  const header = useRef<HTMLElement>(null);
  const activity = usePodcastActivity(threadRef);
  const terminal = activity.renders.some(
    (item) => item.stem === version.stem && item.status !== "rendering",
  );
  const target = activity.target?.stem === version.stem;
  const markViewed = useEffectEvent(() => {
    viewedPodcastRender(threadRef, version.stem);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A result is acknowledged only once its version is visible.
  useEffect(() => {
    if ((!terminal && !target) || !header.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) markViewed();
    });
    observer.observe(header.current);
    return () => observer.disconnect();
  }, [terminal, target]);
  return (
    <header ref={header} id={version.stem} className="space-y-1.5">
      <h2 className="text-sm font-semibold">{gt("Podcast")}</h2>
      {version.focus && (
        <p className="ms-auto w-fit max-w-[80%] rounded-2xl bg-message px-3 py-2 text-sm whitespace-pre-wrap break-words text-message-foreground">
          {version.focus}
        </p>
      )}
      {version.library.map((record) =>
        cwd ? (
          <Button
            key={record.id}
            size="xs"
            variant="link"
            onClick={() => openLibrarySource({ threadRef, root: cwd, sourceId: record.id })}
          >
            {record.title}
          </Button>
        ) : (
          <span key={record.id} className="text-xs text-muted-foreground">
            {record.title}{" "}
          </span>
        ),
      )}
      <VersionSources sources={version.sources} onOpenFile={onOpenFile} />
    </header>
  );
}

function GenerateAudio({ audio }: { audio: ReturnType<typeof usePodcastAudio> }) {
  const { stopped, canSave, canGenerate, generate } = audio;
  return (
    <div className="space-y-2">
      <p role="status" className="text-sm">
        {stopped ? (
          <T>The script is ready. Audio generation stopped.</T>
        ) : (
          <T>The script is ready.</T>
        )}
      </p>
      {!canSave && (
        <p className="text-sm text-muted-foreground">
          <T>Generating audio requires permission to write project files.</T>
        </p>
      )}
      <PodcastNarratorStatus audio={audio} />
      <Button size="sm" disabled={!canGenerate} onClick={generate}>
        <T>Generate audio</T>
      </Button>
    </div>
  );
}

function AudioResult({
  audio,
  cwd,
  threadRef,
  environmentId,
  onOpenFile,
  version,
  onRewrite,
  renderPlayer,
}: {
  audio: ReturnType<typeof usePodcastAudio>;
  cwd: string | undefined;
  threadRef: ScopedThreadRef | undefined;
  environmentId: EnvironmentId;
  onOpenFile: ((path: string) => void) | undefined;
  version: PodcastVersion;
  onRewrite: (() => void) | undefined;
  renderPlayer?: ((path: string) => ReactNode) | undefined;
}) {
  const gt = useGT();
  return (
    <>
      {audio.path && cwd && (
        <div className="space-y-3">
          <p role="status" className="text-sm">
            <T>Podcast ready</T>
          </p>
          {renderPlayer ? (
            renderPlayer(audio.path)
          ) : (
            <WorkspaceAudioPreview
              environmentId={environmentId}
              {...(threadRef ? { threadRef, draft: false as const } : { draft: true as const })}
              absolutePath={joinHostPath(cwd, audio.path)}
              workspaceRoot={cwd}
              name={audio.path.split("/").at(-1) ?? audio.path}
              workspaceMutationId={null}
              refreshKey={0}
            />
          )}
          {onOpenFile && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => audio.path && onOpenFile(audio.path)}
            >
              <T>Open saved file</T>
            </Button>
          )}
          {audio.missingTranscript && !audio.error && (
            <Button
              size="sm"
              variant="outline"
              disabled={!audio.canSave || audio.saving}
              onClick={audio.restore}
            >
              <T>Restore transcript</T>
            </Button>
          )}
        </div>
      )}
      {audio.error && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">
            {audio.error.message}
          </p>
          {!audio.error.lookup &&
            !audio.error.invalidScript &&
            !audio.pending &&
            !audio.missingTranscript && <PodcastNarratorStatus audio={audio} />}
          <Button
            size="sm"
            variant="outline"
            disabled={
              !version.script ||
              version.oversized ||
              (audio.error.invalidScript && !onRewrite) ||
              (!audio.error.lookup &&
                !audio.error.invalidScript &&
                !(audio.missingTranscript ? audio.canSave : audio.canGenerate))
            }
            onClick={() => {
              if (audio.error?.lookup) audio.retryLookup();
              else if (audio.error?.invalidScript) onRewrite?.();
              else if (audio.missingTranscript) audio.restore();
              else audio.generate();
            }}
          >
            {audio.error.lookup
              ? gt("Retry lookup")
              : audio.missingTranscript
                ? gt("Retry restoring transcript")
                : audio.error.invalidScript
                  ? gt("Rewrite script")
                  : audio.error.rendered
                    ? gt("Retry saving")
                    : gt("Retry audio")}
          </Button>
          {audio.error.rendered && audio.pending && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const rendered = audio.pending;
                if (!rendered) return;
                const url = URL.createObjectURL(new Blob([rendered.mp3], { type: "audio/mpeg" }));
                const link = document.createElement("a");
                link.href = url;
                link.download = version.stem + ".mp3";
                link.click();
                window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
              }}
            >
              <T>Download rendered MP3</T>
            </Button>
          )}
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
        {gt("This transcript exceeds the {limit}-character narration limit.", {
          limit: MAX_PODCAST_SCRIPT_CHARACTERS.toLocaleString(),
        })}
      </p>
      <Button size="sm" onClick={onClick}>
        <T>Shorten script</T>
      </Button>
    </div>
  );
}
export function SavedThreadPodcast({
  projectId,
  environmentId,
  cwd,
  threadRef,
  version,
  onRevise,
  onOpenFile,
}: {
  environmentId: EnvironmentId;
  cwd: string | undefined;
  threadRef: ScopedThreadRef;
  version: PodcastVersion;
  projectId: ProjectId | undefined;
  onRevise: (shorten: boolean) => void;
  onOpenFile: (path: string) => void;
}) {
  const audio = usePodcastAudio(threadRef, cwd, version, projectId);
  return (
    <section className="space-y-2 border-b pb-4">
      <VersionHeader {...{ threadRef, cwd, version, onOpenFile }} />
      <AudioResult
        {...{ audio, cwd, threadRef, environmentId, onOpenFile }}
        version={version}
        onRewrite={() => onRevise(false)}
      />
      {audio.stage && (
        <div className="grid gap-1.5">
          <div className="flex items-center gap-2">
            <p role="status">{audio.stage}</p>
            {audio.canStop && (
              <Button size="xs" variant="ghost" onClick={audio.stop}>
                <T>Stop</T>
              </Button>
            )}
          </div>
          {audio.progress && <PodcastAudioProgress {...audio.progress} />}
        </div>
      )}

      {version.script ? (
        <>
          {version.oversized && <ShortenScript onClick={() => onRevise(true)} />}
          {!version.oversized && audio.checked && !audio.path && !audio.stage && !audio.error && (
            <GenerateAudio audio={audio} />
          )}
          <details className="text-sm">
            <summary>
              <T>Transcript</T>
            </summary>
            <PodcastScriptText language={version.settings.language}>
              {version.script}
            </PodcastScriptText>
          </details>
        </>
      ) : (
        <p className="text-sm">
          <T>No completed transcript.</T>
        </p>
      )}
    </section>
  );
}
