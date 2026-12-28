import { DEFAULT_RECORDING_DEFAULTS } from "@t3tools/contracts/settings";
import { type RecordingSessionType } from "@t3tools/contracts/recordingSession";
import {
  downloadEnvironmentSpeechModel,
  getEnvironmentSpeechModels,
} from "@t3tools/client-runtime/voice-input";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ClockIcon, DownloadIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { andFinally, fail } from "../../lib/compilerSafe";
import { formatBytes } from "../../lib/formatBytes";
import {
  isTranscriptionRequestError,
  transcriptionCommand,
  type RecordingStatus,
} from "../../rpc/transcription";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { readPreparedConnection } from "../../state/session";
import { awaitingEngine, startTranscription } from "./startTranscription";
import { useRecordingRead } from "./useRecordingRead";

const running = (stage: RecordingStatus["state"]["stage"]) =>
  stage === "decoding" || stage === "transcribing" || stage === "writing";

/**
 * Where a session's transcription stands, on its page: progress with Cancel, a failure's reason
 * with Try again, or Transcribe for parts never transcribed. Nothing shows once all are done.
 */
export function TranscriptionStatus({
  project,
  parts,
  queued,
  sessionType,
  onChange,
}: {
  project: string;
  /** Each part's newest transcript, if it has one. */
  parts: readonly { source: string; latest: RecordingStatus | undefined }[];
  /** A part waits its turn behind another transcription. */
  queued: boolean;
  sessionType?: RecordingSessionType | undefined;
  onChange: () => void;
}) {
  const gt = useGT();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"start" | "unreadable">();
  const [needsEngine, setNeedsEngine] = useState(() =>
    parts.some(({ source }) => awaitingEngine.has(source)),
  );
  const active = parts.find(({ latest }) => latest && running(latest.state.stage))?.latest;
  const failed = parts.find(({ latest }) => latest?.state.stage === "failed")?.latest;
  const untranscribed = parts.filter(
    ({ latest }) => !latest || ["canceled", "interrupted", "paused"].includes(latest.state.stage),
  );
  const start = async (sources: readonly string[], previousId?: string) => {
    if (pending) return;
    setPending(true);
    setError(undefined);
    await andFinally(
      async () => {
        try {
          const outcome = await startTranscription(project, sources, {
            ...(sessionType ? { sessionType } : {}),
            ...(previousId ? { previousId } : {}),
          });
          setNeedsEngine(outcome === "no-engine");
          if (outcome !== "no-engine") for (const source of sources) awaitingEngine.delete(source);
          onChange();
        } catch (cause) {
          setError(
            isTranscriptionRequestError(cause) && cause.code === "io" ? "unreadable" : "start",
          );
        }
      },
      () => setPending(false),
    );
  };
  const cancel = async (id: string) => {
    setPending(true);
    await andFinally(
      async () => {
        try {
          await transcriptionCommand("cancel", project, { id });
          onChange();
        } catch {
          setError("start");
        }
      },
      () => setPending(false),
    );
  };

  if (needsEngine)
    return (
      <EngineChoice
        project={project}
        onReady={() => {
          setNeedsEngine(false);
          void start(untranscribed.map(({ source }) => source));
        }}
      />
    );
  if (active) {
    const { completed, total, speakers } = active.state;
    const percent = speakers
      ? Math.min(100, Math.round(speakers.progress * 100))
      : total
        ? Math.min(100, Math.round((completed / total) * 100))
        : undefined;
    return (
      <StatusRow>
        <span className="text-sm">
          {speakers?.phase === "download"
            ? gt`Downloading the speaker model`
            : speakers || active.job.speakersOnly
              ? gt`Finding speakers`
              : active.job.correctionOnly
                ? gt`Correcting`
                : gt`Transcribing`}
        </span>
        <span
          role="progressbar"
          aria-label={gt`Transcription progress`}
          aria-valuenow={percent}
          className="h-1 min-w-16 max-w-64 flex-1 overflow-hidden rounded-full bg-muted-foreground/20"
        >
          <span
            className="block h-full rounded-full bg-primary motion-safe:transition-[width]"
            style={{ width: `${percent ?? 0}%` }}
          />
        </span>
        {percent !== undefined && (
          <span className="text-xs tabular-nums text-muted-foreground">{percent}%</span>
        )}
        <span className="flex-1" />
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => void cancel(active.job.id)}
        >
          {gt`Cancel`}
        </Button>
      </StatusRow>
    );
  }
  if (queued)
    return (
      <StatusRow>
        <ClockIcon aria-hidden className="size-4 text-muted-foreground" />
        <span className="text-sm text-muted-foreground">{gt`Waiting to transcribe`}</span>
      </StatusRow>
    );
  if (failed)
    return (
      <StatusRow>
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">
          {failed.state.error?.message ?? gt`Transcription stopped.`}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => void start([failed.job.source], failed.job.id)}
        >
          {gt`Try again`}
        </Button>
        {error && <ErrorText kind={error} />}
      </StatusRow>
    );
  if (untranscribed.length)
    return (
      <StatusRow>
        <span className="flex-1" />
        {error && <ErrorText kind={error} />}
        <Button
          size="sm"
          disabled={pending}
          onClick={() => void start(untranscribed.map(({ source }) => source))}
        >
          {gt`Transcribe`}
        </Button>
      </StatusRow>
    );
  return null;
}

function StatusRow({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" className="flex min-h-9 flex-wrap items-center gap-2">
      {children}
    </div>
  );
}

function ErrorText({ kind }: { kind: "start" | "unreadable" }) {
  const gt = useGT();
  return (
    <span className="text-sm text-muted-foreground">
      {kind === "unreadable" ? gt`Could not read this recording.` : gt`Could not start. Try again.`}
    </span>
  );
}

/**
 * Asked once, when nothing can transcribe: a model for this computer, or a ChatGPT sign-in.
 * The download is remembered as the recording engine.
 */
function EngineChoice({ project, onReady }: { project: string; onReady: () => void }) {
  const gt = useGT();
  const defaults =
    usePrimarySettings((settings) => settings.recordingDefaults) ?? DEFAULT_RECORDING_DEFAULTS;
  const update = useUpdatePrimarySettings();
  const language = defaults.language ?? "auto";
  const inventory = useRecordingRead(project + language, (signal) =>
    transcriptionCommand("inventory", project, { language }, signal),
  );
  const recommended = inventory.data?.recommendations[language];
  const model = inventory.data?.local.find(({ id }) => id === recommended?.id);
  const [downloading, setDownloading] = useState(false);
  const [failed, setFailed] = useState(false);
  const progress = useRecordingRead(
    downloading && model ? model.id : "",
    async (signal) => {
      const environmentId = readPrimaryEnvironmentId();
      const prepared = environmentId && readPreparedConnection(environmentId);
      if (!prepared || !model) return undefined;
      const { models } = await runEnvironmentSpeech(getEnvironmentSpeechModels(prepared), {
        signal,
      });
      const entry = models.find(({ id }) => id === model.id);
      return entry?.downloaded !== undefined && entry.size
        ? Math.min(99, Math.floor((entry.downloaded / entry.size) * 100))
        : undefined;
    },
    1000,
  );
  const download = async () => {
    if (!model || downloading) return;
    setDownloading(true);
    setFailed(false);
    await andFinally(
      async () => {
        try {
          const environmentId = readPrimaryEnvironmentId();
          const prepared = environmentId && readPreparedConnection(environmentId);
          if (!prepared) fail("No connection");
          await runEnvironmentSpeech(downloadEnvironmentSpeechModel(prepared, model.id));
          update({
            recordingDefaults: {
              ...defaults,
              engines: { auto: { kind: "local", modelId: model.id } },
              models: {},
            },
          });
          onReady();
        } catch {
          setFailed(true);
        }
      },
      () => setDownloading(false),
    );
  };
  return (
    <StatusRow>
      <span className="text-sm">{gt`Transcribe with`}</span>
      {model && (
        <Button size="sm" variant="outline" disabled={downloading} onClick={() => void download()}>
          <DownloadIcon aria-hidden />
          {model.name}
          {downloading && progress.data !== undefined ? (
            <span className="tabular-nums text-muted-foreground">{progress.data}%</span>
          ) : model.size !== undefined ? (
            <span className="text-muted-foreground">{formatBytes(model.size)}</span>
          ) : null}
        </Button>
      )}
      <Button size="sm" variant="outline" render={<Link to="/settings/providers" />}>
        {gt`Sign in to ChatGPT`}
      </Button>
      {failed && (
        <span className="text-sm text-muted-foreground">{gt`Could not download the model.`}</span>
      )}
    </StatusRow>
  );
}
