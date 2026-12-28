import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RecordingEngineSelection } from "@t3tools/contracts/settings";
import type {
  RecordingSessionCommand,
  RecordingSessionResult,
  RecordingSessionType,
} from "@t3tools/contracts/recordingSession";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TranscriptionWord } from "@t3tools/contracts/transcriptionWords";
import * as Schema from "effect/Schema";

import { readDesktopPrimaryBearerToken } from "../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary/target";

type Job = {
  id: string;
  source: string;
  recording?: string;
  transcriptOnly?: true;
  correctionOnly?: true;
  /** A version that only labelled or renamed the speakers of the one before. */
  speakersOnly?: true;
  input: { size: number };
  settings: {
    language: string;
    engine: string;
    model: string;
    rule?: "meetily" | "fixed" | "short" | "long";
    providerInstanceId?: ProviderInstanceId;
    rangeStart?: number;
    rangeEnd?: number;
  };
  correction?: {
    mode: "off" | "quick" | "thorough";
    notes?: string;
    modelSelection?: ModelSelection;
  };
};

export type RecordingStatus = {
  job: Job;
  created?: number;
  reviewCount?: number;
  /** The voices a completed transcript names, in order of first word. */
  speakers?: string[];
  duration?: number;
  modelName?: string;
  snippet?: string;
  matchTime?: number;
  state: {
    stage:
      | "decoding"
      | "writing"
      | "transcribing"
      | "completed"
      | "canceled"
      | "interrupted"
      | "paused"
      | "failed";
    completed: number;
    total?: number;
    error?: { message: string };
    /** Finding speakers: fetching the model, then listening, each 0–1. */
    speakers?: { phase: "download" | "listen"; progress: number };
  };
};

type Segment = {
  id: string;
  start: number;
  end: number;
  text: string;
  language: string;
  speaker?: string | null;
};

type Subtitle = { stream: number } | { file: string; format?: "zoom-vtt" | "teams-docx" };

type RecordingSource = {
  source: string;
  size: number;
  created: number;
  queued?: boolean;
  duration?: number;
  /** The name the person gave it. */
  title?: string;
};
type Commands = {
  session: { command: RecordingSessionCommand; response: RecordingSessionResult };
  "suggest-title": { id: string; response: { title: string | null } };
  /** Corrects the newest transcript with the saved Correction model; Quick unless asked. */
  correct: { id: string; mode?: "quick"; response: RecordingStatus };
  /** Labels who spoke when with a local speaker model, as the next version. */
  "find-speakers": { id: string; speakers?: number; response: RecordingStatus };
  /** Names a speaker on every line; another speaker's name merges the two. */
  "speaker-rename": { id: string; speaker: string; name: string; response: RecordingStatus };
  inventory: {
    language: string;
    details?: boolean;
    response: {
      mediaAvailable?: boolean;
      local: {
        id: string;
        name: string;
        installed: boolean;
        grade?: string;
        size?: number;
        languages?: readonly string[];
        accuracy?: Readonly<Record<string, { grade: string; errorPercent: number }>>;
        secondsPer30s: { accelerated: number | null; cpu?: number | null };
      }[];
      chatgpt: { enabled: boolean; signedIn: boolean | null };
      cloud: {
        id: string;
        provider: string;
        model: string;
        accountName?: string;
        origin?: string;
        audioHourUsd?: number;
      }[];
      recommendations: Record<string, { id: string; installed: boolean; role?: string }>;
    };
  };
  "sample-language": { source: string; response: { detectedLanguage: string | null } };
  "discover-subtitles": {
    source: string;
    response: {
      duration?: number;
      tracks: { stream: number; supported: boolean; language?: string }[];
      sidecars: { file: string; language?: string }[];
    };
  };
  "assess-subtitles": {
    source: string;
    model: string;
    subtitles: Subtitle;
    response: {
      assessment: {
        correction?: { offset: number; scale: number };
        quality: {
          recommendation: "use-subtitles" | "both" | "transcribe-only";
          audioLanguage?: string | null;
          subtitleLanguage?: string | null;
          coverage?: number | null;
          wordErrorRate?: number | null;
        } | null;
      };
    };
  };
  "correction-estimate": {
    source: string;
    language: string;
    mode: "thorough";
    resume?: string;
    correctionModel?: ModelSelection;
    useWords?: boolean;
    response: {
      estimateId?: string;
      estimate?: { wallSeconds: number; textCostUsd?: number | null };
      unavailable?: string;
    };
  };
  "words-list": {
    level: "global" | "project" | "recording";
    id?: string;
    response: readonly TranscriptionWord[];
  };
  "import-transcript": {
    file: string;
    source?: string;
    format?: "zoom-vtt" | "teams-docx";
    previousId?: string;
    response: RecordingStatus;
  };
  "use-subtitles": { source: string; subtitles: Subtitle; response: RecordingStatus };
  start: {
    source: string;
    engine: "local" | "chatgpt" | "cloud";
    model: string;
    language: string;
    cloudEngineId?: string;
    providerInstanceId?: ProviderInstanceId;
    resume?: string;
    revisionMode?: "resume" | "rerun";
    rule?: "meetily" | "fixed" | "short";
    range?: { start: number; end: number };
    notes?: string;
    subtitles?: Subtitle;
    subtitleMode?: "both";
    mode?: "off" | "quick" | "thorough";
    correctionModel?: ModelSelection;
    estimateId?: string;
    useWords?: boolean;
    response: RecordingStatus;
  };
  "start-batch": {
    source: string;
    sources: readonly string[];
    engine: "local" | "chatgpt" | "cloud";
    model: string;
    language: string;
    cloudEngineId?: string;
    providerInstanceId?: ProviderInstanceId;
    mode?: "off";
    correctionModel?: ModelSelection;
    useWords?: boolean;
    response: { queued: number };
  };
  "capture-chunk": {
    id: string;
    format: "webm" | "m4a";
    index: number;
    bytes: string;
    response: object;
  };
  "capture-recover": { response: object };
  "capture-touch": { id: string; response: object };
  "capture-mark": { id: string; time: number; response: object };
  "capture-start": {
    id: string;
    language?: string;
    sessionType?: RecordingSessionType;
    response: {
      language: string;
      /** The engine live captions use: the recording default for the language. */
      captions?: LessonCaptionEngine;
      /** No engine transcribes the lesson when it ends. */
      transcription?: "unavailable";
      /** Whether a spoken question can go to OpenAI with the user's own key. */
      talk: { openai: boolean };
    };
  };
  "capture-caption": {
    id: string;
    window: number;
    start: number;
    end: number;
    text: string;
    response: object;
  };
  "capture-talk": { id: string; sdpOffer: string; response: { sdpAnswer: string } };
  "capture-finish": {
    id: string;
    lesson?: {
      language: string;
      sessionType?: RecordingSessionType;
      title?: string;
      prefer?: RecordingEngineSelection;
    };
    response: { source?: string; transcription?: "started" | "queued" | "unavailable" };
  };
  "capture-discard": { id: string; response: object };
  /** Transcribes with the saved settings; several wait their turn. */
  "start-default": {
    sources: readonly string[];
    language?: string;
    sessionType?: RecordingSessionType;
    prefer?: RecordingEngineSelection;
    /** Chosen for this transcription only, as for Transcribe again. */
    engine?: RecordingEngineSelection;
    previousId?: string;
    response: { transcription: "started" | "queued" };
  };
  "media-register": {
    source: string;
    onlyInProject?: true;
    response: { media: RecordingSource[] };
  };
  "media-list": { found?: true; response: { media: RecordingSource[] } };
  "recording-rename": { source: string; title: string; response: { media: RecordingSource[] } };
  "recording-trash": { source: string; response: { trashed: true } };
  pause: { id: string; response: RecordingStatus };
  cancel: { id: string; response: RecordingStatus };
  list: { includeCreated: true; query?: string; source?: string; response: RecordingStatus[] };
  status: { id: string; response: RecordingStatus };
  revision: {
    id: string;
    response: {
      segments: Segment[];
      reviewItems?: { segmentId: string; before: string; after: string; reason: string }[];
    };
  };
  "review-accept": { id: string; item: number; response: RecordingStatus };
  "review-reject": { id: string; item: number; response: RecordingStatus };
};

export async function transcriptionCommand<Action extends keyof Commands>(
  action: Action,
  project: string,
  input: Omit<Commands[Action], "response">,
  signal?: AbortSignal,
): Promise<Commands[Action]["response"]> {
  return postTranscription(
    "/api/transcription/jobs",
    action === "assess-subtitles"
      ? {
          ...input,
          action: "start",
          project,
          subtitleMode: action,
          engine: "local",
          language: "auto",
        }
      : { ...input, action, project },
    signal,
  ) as Promise<Commands[Action]["response"]>;
}

async function postTranscription(
  endpoint: string,
  body: object,
  signal?: AbortSignal,
): Promise<unknown> {
  const token = await readDesktopPrimaryBearerToken();
  const response = await fetch(resolvePrimaryEnvironmentHttpUrl(endpoint), {
    method: "POST",
    credentials: token ? "omit" : "include",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    const detail =
      typeof body === "object" && body !== null
        ? (body as { code?: unknown; message?: unknown })
        : {};
    throw new TranscriptionRequestError({
      status: response.status,
      ...(typeof detail.code === "string" ? { code: detail.code } : {}),
      ...(typeof detail.message === "string" ? { detail: detail.message } : {}),
    });
  }
  return response.json();
}

/** A refused transcription request, with the server's reason when it gave one. */
export class TranscriptionRequestError extends Schema.TaggedError<TranscriptionRequestError>()(
  "TranscriptionRequestError",
  {
    status: Schema.Number,
    code: Schema.optional(Schema.String),
    detail: Schema.optional(Schema.String),
  },
) {
  // The status stays in the message: callers tell a refusal (4xx) from a failure by it.
  override get message(): string {
    return `Transcription request failed (${this.status}).`;
  }
}
export const isTranscriptionRequestError = Schema.is(TranscriptionRequestError);

export type LessonCaptionEngine =
  | { kind: "local"; modelId: string }
  | { kind: "cloud"; engineId: string }
  | { kind: "chatgpt"; instanceId: ProviderInstanceId };

export type RecordingNoteRecipe =
  | "summary"
  | "study-notes"
  | "action-items"
  | "lesson"
  | "meeting"
  | "interview";

export function listSessionNotes(project: string, id: string, signal: AbortSignal) {
  return postTranscription(
    "/api/transcription/notes",
    { action: "session-list", project, id },
    signal,
  ) as Promise<RecordingNote[]>;
}

export function makeSessionNotes(
  project: string,
  id: string,
  version: number,
  recipe?: RecordingNoteRecipe,
  modelSelection?: ModelSelection,
) {
  return postTranscription("/api/transcription/notes", {
    action: "session-make",
    project,
    id,
    version,
    ...(recipe ? { recipe } : {}),
    ...(modelSelection ? { modelSelection } : {}),
  }) as Promise<{ threadId: string } | { needsModel: true }>;
}

/** A thread for spoken questions during a lesson, which knows where its live captions are. */
export function startLessonTalkThread(project: string, capture: string) {
  return postTranscription("/api/transcription/notes", {
    action: "lesson-talk",
    project,
    capture,
  }) as Promise<{ needsModel: true } | { threadId: string }>;
}
export type RecordingNote = {
  threadId: string;
  path: string;
  recipe: RecordingNoteRecipe;
  text: string | null;
};

export function listRecordingNotes(project: string, id: string, signal: AbortSignal) {
  return postTranscription(
    "/api/transcription/notes",
    { action: "list", project, id },
    signal,
  ) as Promise<RecordingNote[]>;
}

export function makeRecordingNotes(
  project: string,
  id: string,
  recipe: RecordingNoteRecipe,
  modelSelection?: ModelSelection,
) {
  return postTranscription("/api/transcription/notes", {
    action: "make",
    project,
    id,
    recipe,
    ...(modelSelection ? { modelSelection } : {}),
  }) as Promise<{ needsModel: true } | { threadId: string }>;
}

export function listRecordingThreads(project: string, id: string) {
  return postTranscription("/api/transcription/notes", { action: "links", project, id }) as Promise<
    ThreadId[]
  >;
}

export async function linkRecordingThread(
  project: string,
  id: string,
  threadId: string,
  range?: { start: number; end: number },
) {
  await postTranscription("/api/transcription/notes", {
    action: "link",
    project,
    id,
    threadId,
    range,
  });
}
