// SCIENT-OWNED: what Scient adds to T3's voice session. Words come from the environment's Words
// list, clean-up asks the chat's provider (and keeps the transcript as heard when it fails), and
// each dictation reports the same analytics events Scient has always sent.

import type { VoiceInputErrorCode, VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScientAnalyticsUiEvent } from "@t3tools/contracts/scientAnalytics";
import { dictationSpelling } from "@t3tools/shared/speech";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { beginVoiceAnalytics, recordVoiceRecordingAnalytics } from "../analytics/client";
import { readDictationWords } from "../transcription/readDictationWords";
import { dictationRequestLanguage } from "./scientDictationPlatform";
import {
  correctVoiceTranscript,
  makeVoiceTranscriptCorrectionClient,
  type VoiceTranscriptCorrectionOutcome,
  voiceTranscriptCorrectionCommand,
} from "./voiceTranscriptCorrectionClient";

const MAX_HINTS = 16;
const MAX_HINT_LENGTH = 160;

/** Words and recognition hints for one recording, read when it starts. */
export async function readDictationVocabulary(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly projectName: string | null;
  readonly language: string;
  /** Spoken cue that starts an instruction to the clean-up, recognized like a Word. */
  readonly cue: string;
  readonly signal: AbortSignal;
}) {
  const { words, hints } = await readDictationWords(
    input.environmentId,
    input.projectId,
    input.language,
    input.signal,
  );
  input.signal.throwIfAborted();
  const speechHints = [...new Set([input.cue.trim(), ...hints, input.projectName?.trim() ?? ""])]
    .filter((term) => term.length > 0 && term.length <= MAX_HINT_LENGTH)
    .slice(0, MAX_HINTS);
  return { applySpelling: dictationSpelling(words), speechHints, hints };
}

export type ScientCleanup = {
  readonly environmentId: EnvironmentId;
  readonly language: string;
  readonly hints: readonly string[];
};

const correctionClient = makeVoiceTranscriptCorrectionClient((target) =>
  runAtomCommand(appAtomRegistry, voiceTranscriptCorrectionCommand, target, {
    reportFailure: false,
  }),
);

/** Clean-up through the chat's provider. It never fails: a failure keeps the transcript as heard. */
export function cleanUpTranscript(
  transcript: string,
  cleanup: ScientCleanup,
  signal: AbortSignal,
): Promise<VoiceTranscriptCorrectionOutcome> {
  const language = dictationRequestLanguage(cleanup.language);
  return correctVoiceTranscript({
    enabled: true,
    correctionClient,
    environmentId: cleanup.environmentId,
    transcript,
    ...(language ? { language } : {}),
    ...(cleanup.hints.length ? { hints: cleanup.hints } : {}),
    signal,
  });
}

export type DictationEngineClass = "local-whisper" | "chatgpt" | "system" | "other";
type CorrectionOutcome = VoiceTranscriptCorrectionOutcome["kind"] | "bypassed" | "cancelled";

const PERMISSION_ERRORS = new Set<VoiceInputErrorCode | undefined>(["microphone-blocked"]);
const RECORDING_ERRORS = new Set<VoiceInputErrorCode | undefined>([
  "microphone-blocked",
  "microphone-missing",
  "microphone-failed",
  "microphone-disconnected",
]);

/**
 * Reports one session's dictations from the controller's phases. A Retry of a failed dictation is
 * a job of its own marked `retry`; the heard text kept from a failed one is a `partial` job that
 * ends cancelled, so it never counts as a whole transcription.
 */
export class DictationAnalytics {
  private phase: VoiceInputState["phase"] = "idle";
  private environmentId: EnvironmentId | null = null;
  private languageMode: "automatic" | "explicit" = "automatic";
  private record: (event: ScientAnalyticsUiEvent) => void = () => {};
  private recordingStartedAt = 0;
  private startedAt = 0;
  private audioDurationMs = 0;
  private transcriptionDurationMs: number | undefined;
  private correctionStartedAt: number | undefined;
  private correctionOutcome: CorrectionOutcome = "disabled";
  private committed = false;
  private recovery: "retry" | undefined;

  constructor(private readonly engineClass: DictationEngineClass) {}

  /** A recording starts for a draft on this environment. */
  begin(environmentId: EnvironmentId, speechLanguage: string): void {
    this.environmentId = environmentId;
    this.languageMode = speechLanguage === "auto" ? "automatic" : "explicit";
    this.committed = false;
    this.transcriptionDurationMs = undefined;
    this.correctionStartedAt = undefined;
    this.correctionOutcome = "disabled";
    this.recovery = undefined;
  }

  corrected(outcome: CorrectionOutcome): void {
    this.correctionOutcome = outcome;
  }

  draftCommitted(): void {
    this.committed = true;
  }

  /**
   * Taken when a dictation fails: reports, once its heard text goes to its draft instead of a whole
   * transcript, in that recording's environment and language, whatever this session records by then.
   */
  keptReport(): () => void {
    const { environmentId, languageMode, startedAt, engineClass } = this;
    return () => {
      try {
        if (!environmentId) return;
        const record = beginVoiceAnalytics(environmentId);
        const event = (name: ScientAnalyticsUiEvent["name"], properties: Record<string, unknown>) =>
          record({
            name,
            properties: { voiceSchemaVersion: 2, ...properties, recovery: "partial" },
          } as ScientAnalyticsUiEvent);
        event("voice.transcription.started", { engineClass, languageMode });
        event("voice.transcription.cancelled", {
          stage: "transcribing",
          durationMs: performance.now() - startedAt,
        });
      } catch {
        // Dropped: the draft already has the text.
      }
    };
  }

  /** Analytics never interrupts dictation: a failure here must not reach the controller. */
  observe(state: VoiceInputState): void {
    try {
      this.track(state);
    } catch {
      // Dropped: the dictation goes on without this event.
    }
  }

  private track(state: VoiceInputState): void {
    const previous = this.phase;
    const next = state.phase;
    this.phase = next;
    if (previous === next) return;
    const now = performance.now();
    if (next === "recording") {
      this.recordingStartedAt = now;
      return;
    }
    // A Retry transcribes the failed recording again without recording.
    if (next === "transcribing" && (previous === "recording" || previous === "preparing")) {
      if (previous === "recording") this.audioDurationMs = now - this.recordingStartedAt;
      if (previous === "preparing") this.recovery = "retry";
      this.startedAt = now;
      this.record = this.environmentId ? beginVoiceAnalytics(this.environmentId) : () => {};
      this.emit("voice.transcription.started", {
        engineClass: this.engineClass,
        languageMode: this.languageMode,
      });
      return;
    }
    if (next === "post-processing") {
      this.transcriptionDurationMs = now - this.startedAt;
      this.correctionStartedAt = now;
      return;
    }
    const transcribing = previous === "transcribing" || previous === "post-processing";
    const timings = {
      durationMs: now - this.startedAt,
      transcriptionDurationMs: this.transcriptionDurationMs ?? now - this.startedAt,
      ...(this.correctionStartedAt === undefined
        ? {}
        : { correctionDurationMs: now - this.correctionStartedAt }),
    };
    if (next === "idle" && previous === "recording") {
      this.emitRecording("voice.recording.cancelled", {
        stage: "recording",
        durationMs: now - this.recordingStartedAt,
      });
    } else if (next === "idle" && transcribing && this.committed) {
      this.emit("voice.transcription.completed", {
        engineClass: this.engineClass,
        ...timings,
        correctionOutcome: this.correctionOutcome,
        audioDurationMs: this.audioDurationMs,
      });
      if (this.engineClass === "local-whisper" && !getClientSettings().voiceCatalogDictated)
        void updateClientSettings({ voiceCatalogDictated: true }).catch(() => undefined);
    } else if (next === "idle" && transcribing) {
      this.emit("voice.transcription.cancelled", {
        stage: previous === "post-processing" ? "correcting" : "transcribing",
        ...timings,
        ...(previous === "post-processing" ? { correctionOutcome: "cancelled" } : {}),
      });
    } else if (next === "error" && transcribing) {
      this.emit("voice.transcription.failed", {
        engineClass: this.engineClass,
        failureClass: state.errorCode === "no-speech" ? "audio" : "engine",
        stage: "transcribing",
        ...timings,
      });
    } else if (next === "error" && RECORDING_ERRORS.has(state.errorCode)) {
      this.emitRecording("voice.recording.failed", {
        engineClass: this.engineClass,
        failureClass: PERMISSION_ERRORS.has(state.errorCode) ? "permission" : "audio",
        stage: "recording",
      });
    }
  }

  /** A recording that never reached transcription is recorded on its own, not as a transcription. */
  private emitRecording(name: ScientAnalyticsUiEvent["name"], properties: Record<string, unknown>) {
    const environmentId = this.environmentId;
    if (!environmentId) return;
    try {
      recordVoiceRecordingAnalytics(environmentId, {
        name,
        properties: { voiceSchemaVersion: 2, ...properties },
      } as ScientAnalyticsUiEvent);
    } catch {
      // Analytics never interrupts dictation.
    }
  }

  private emit(name: ScientAnalyticsUiEvent["name"], properties: Record<string, unknown>) {
    try {
      this.record({
        name,
        properties: {
          voiceSchemaVersion: 2,
          ...(this.recovery ? { recovery: this.recovery } : {}),
          ...properties,
        },
      } as ScientAnalyticsUiEvent);
    } catch {
      // Analytics never interrupts dictation.
    }
  }
}
