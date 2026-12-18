import {
  postProcessEnvironmentTranscript,
  VoiceInputController,
  resolveVoiceInputState,
  voiceInputBlocksSubmission,
  type VoiceDraftSnapshot,
  type VoiceInputControllerDependencies,
  type VoiceRecordingHandler,
  type VoiceInputFailure,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type {
  CloudSpeechModelId,
  CloudSpeechProvider,
  ClientSettings,
  EnvironmentId,
  EnvironmentSpeechStatus,
  // SCIENT-FORK:START — the project's Words are read from its environment when recording starts.
  ProjectId,
  // SCIENT-FORK:END
  SpeechPostProcessingOptions,
  SpeechStreamText,
  // SCIENT-FORK:START — a ChatGPT sign-in is checked against the providers the caller reads.
  ServerProvider,
  // SCIENT-FORK:END
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentInternalError } from "@t3tools/contracts";
// SCIENT-FORK:START — Words, ChatGPT and Accounts engines, provider clean-up and analytics.
import type {
  ScientDictationContext,
  ScientDictationDestination,
} from "../scient/voice/dictationDestination";
import {
  cleanUpTranscript,
  DictationAnalytics,
  readDictationVocabulary,
  type ScientCleanup,
} from "../scient/voice/dictationSession";
import { settleDictationRecovery } from "../scient/voice/dictationRecovery";
import { copyTranscript, dropCopiedTranscripts } from "../scient/voice/copiedTranscripts";
import { requestDesktopMicrophonePermission } from "../scient/voice/microphoneAccess";
import { createScientDictationPlatform } from "../scient/voice/scientDictationPlatform";
import { useAudioChoice } from "./voiceConsent";
// SCIENT-FORK:END
import * as Schema from "effect/Schema";
import { useEffect, useSyncExternalStore } from "react";

import { toastManager } from "../components/ui/toast";
import { chooseRecordingMicrophone } from "./browserMicrophones";
import {
  createAppleSpeechVoiceInputPlatform,
  createBrowserVoiceInputPlatform,
} from "./browserVoiceInput";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import {
  bindAudioGrant,
  readCleanupGrant,
  readRawAudioChoice,
  useRawAudioChoice,
} from "./voiceConsent";
import { getMessages, msg, useMessages } from "gt-react";
import { translatableError } from "@t3tools/client-runtime/errors";

const isEnvironmentInternalError = Schema.is(EnvironmentInternalError);

export const IDLE_VOICE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

type DraftInput = {
  readonly text: string;
  readonly selection: { readonly start: number; readonly end: number };
};

/** What a recording needs from its editor, read once when it starts. */
export type VoiceRecordingContext = {
  readonly environmentId: EnvironmentId;
  readonly projectName: string | null;
  // SCIENT-FORK:START — the project's Words are read from its environment when recording starts.
  readonly projectId: ProjectId | null;
  /** Which ChatGPT sign-in a ChatGPT destination uses. */
  readonly scient: ScientDictationContext | null;
  // SCIENT-FORK:END
  readonly clientSettings: ClientSettings;
  readonly cleanup: boolean;
  readonly cleanupPrepared: PreparedConnection | null;
  /** False when the editor shows no live transcript, so the stream skips partial text. */
  readonly partialText: boolean;
};

export type VoiceInputTarget = {
  readonly attachRecording?: VoiceRecordingHandler | null;
  readonly ownerKey: string;
  /** Names the draft in the indicator shown while its editor is off screen. */
  readonly label: string | null;
  /** A target that can outlive its editor (a thread draft) keeps recording when the owner changes. */
  readonly persistent: boolean;
  readonly open: (() => void) | null;
  readonly waitForDraft?: VoiceInputControllerDependencies["waitForDraft"];
  readonly waitForSubmission?: VoiceInputControllerDependencies["waitForDraft"];
  readonly readDraft: () => DraftInput | null;
  readonly commitDraft: (text: string, selection: DraftInput["selection"]) => void;
  readonly readContext: () => VoiceRecordingContext;
  // SCIENT-FORK:START
  /** False while the draft cannot take text: its editor is disabled, or neither shown nor stored. */
  readonly accepts?: () => boolean;
  /** The stored copy of a draft that outlives its editor; it reads null once the draft is gone. */
  readonly stored?: {
    readonly read: () => string | null;
    readonly commit: (text: string) => void;
  };
  /** A Retry's stand-in for a draft that cannot take its text, which goes to the clipboard. */
  readonly scientClipboard?: true;
  // SCIENT-FORK:END
};

export type VoiceInputSessionSnapshot = {
  readonly state: VoiceInputState;
  readonly target: VoiceInputTarget | null;
  /** Wall-clock start of the current recording, so every view shows the same elapsed time. */
  readonly recordingStartedAt: number | null;
  /** The draft already held text when this recording began, so its meter must not cover it. */
  readonly draftHadText: boolean;
  readonly sendPending: boolean;
};

export type VoiceInputSessionActivity = {
  readonly level: number;
  /** Counts levels received, so a meter redraws its scrolling history even when the level repeats. */
  readonly levels: number;
  readonly preview: SpeechStreamText | null;
};

type SessionKey = {
  /** Apple Speech and attachment-only sessions don't need an environment. */
  readonly prepared: PreparedConnection | null;
  readonly grantId: string | null;
  readonly cloudProvider: CloudSpeechProvider | undefined;
  readonly cloudModel: CloudSpeechModelId | undefined;
  // SCIENT-FORK:START
  readonly scient?: ScientDictationDestination | undefined;
  // SCIENT-FORK:END
};

const SILENT_ACTIVITY: VoiceInputSessionActivity = { level: 0, levels: 0, preview: null };
/** More levels than any meter draws at once, newest last. */
const VOICE_LEVEL_HISTORY = 512;
export const SILENT_LEVEL_HISTORY: Float32Array = new Float32Array(VOICE_LEVEL_HISTORY);

function cleanupContext({ text, selection }: DraftInput): DraftInput {
  const limit = 1_024;
  const start = Math.max(0, Math.min(selection.start, text.length));
  const end = Math.max(start, Math.min(selection.end, text.length));
  const before = text.slice(Math.max(0, start - limit), start);
  const selected = text.slice(start, Math.min(end, start + limit));
  return {
    text: before + selected + text.slice(end, end + limit),
    selection: { start: before.length, end: before.length + selected.length },
  };
}

/**
 * The browser has one microphone, so every editor shares one dictation per destination. The
 * recording belongs to the target that started it, not to whichever editor is mounted now.
 */
export class VoiceInputSession {
  readonly key: SessionKey;
  private readonly controller: VoiceInputController;
  private target: VoiceInputTarget | null = null;
  private pendingSubmission: {
    readonly ownerKey: string;
    readonly submit: (text: string) => void;
    text?: string;
  } | null = null;
  private snapshot: VoiceInputSessionSnapshot = {
    state: IDLE_VOICE_STATE,
    target: null,
    recordingStartedAt: null,
    draftHadText: false,
    sendPending: false,
  };
  private activity = SILENT_ACTIVITY;
  // Kept here, not in a meter, so a meter that remounts (a thread switch) draws the same recording.
  private readonly levelHistory = new Float32Array(VOICE_LEVEL_HISTORY);
  private readonly listeners = new Set<() => void>();
  private readonly activityListeners = new Set<() => void>();
  private readonly levelListeners = new Set<() => void>();
  private disposed = false;
  private onSpeechStatus: ((status: EnvironmentSpeechStatus) => void) | undefined;
  // SCIENT-FORK:START
  private readonly analytics: DictationAnalytics;
  /** Holds a failed ChatGPT or Accounts dictation's pieces until its recovery is settled. */
  private readonly scientPlatform: ReturnType<typeof createScientDictationPlatform> | null;
  /** What the last press was for, read at once: its recording never looks at the editor again. */
  private pressedScient: ScientDictationContext | null = null;
  // SCIENT-FORK:END

  constructor(key: SessionKey) {
    this.key = key;
    // SCIENT-FORK:START
    this.analytics = new DictationAnalytics(
      key.scient?.kind === "chatgpt"
        ? "chatgpt"
        : key.scient || key.cloudProvider
          ? "other"
          : key.prepared
            ? "local-whisper"
            : "system",
    );
    // SCIENT-FORK:END
    const hasAudioConsent = key.grantId ? bindAudioGrant(key.grantId) : () => false;
    let recordingPreferences:
      | {
          // SCIENT-FORK:START
          readonly applySpelling: (text: string) => string;
          // SCIENT-FORK:END
          readonly cleanup: SpeechPostProcessingOptions | null;
          readonly cleanupGrant: string | null;
          readonly cleanupPrepared: PreparedConnection | null;
          // SCIENT-FORK:START
          readonly scientCleanup: ScientCleanup | null;
          // SCIENT-FORK:END
        }
      | undefined;
    const platformInput = {
      hasAudioConsent,
      getStatusListener: () => this.onSpeechStatus,
      getStreamingEnabled: () =>
        this.target?.readContext().clientSettings.speechStreaming ??
        DEFAULT_CLIENT_SETTINGS.speechStreaming,
      getPartialText: () => this.target?.readContext().partialText ?? true,
      // SCIENT-FORK:START — Words are read from the environment before each recording.
      getTranscriptionOptions: async (signal: AbortSignal) => {
        // SCIENT-FORK:END
        const context = this.target?.readContext();
        if (!context) throw translatableError(msg("Voice input has no draft to record into."));
        const settings = context.clientSettings;
        const cleanupGrant = context.cleanup ? readCleanupGrant() : null;
        const cleanupEnabled = cleanupGrant !== null;
        const cue = cleanupEnabled && context.cleanupPrepared ? settings.speechCorrectionWord : "";
        // SCIENT-FORK:START — Words come from the environment's Words list, and the clean-up runs
        // through the chat's provider when "Clean up dictation" is on.
        const { applySpelling, speechHints, hints } = await readDictationVocabulary({
          environmentId: context.environmentId,
          projectId: context.projectId,
          projectName: context.projectName,
          language: settings.speechLanguage,
          cue,
          signal,
        });
        const scientCleanup =
          context.cleanup && settings.voiceTranscriptCorrectionEnabled
            ? { environmentId: context.environmentId, language: settings.speechLanguage, hints }
            : null;
        // SCIENT-FORK:END
        recordingPreferences = {
          // SCIENT-FORK:START
          applySpelling,
          // SCIENT-FORK:END
          cleanupGrant,
          cleanupPrepared: context.cleanupPrepared,
          cleanup: cleanupEnabled
            ? {
                // SCIENT-FORK:START
                speechHints: hints,
                // SCIENT-FORK:END
                speechPostProcessingPrompt: settings.speechPostProcessingPrompt,
                ...(cue.trim() ? { speechCorrectionWord: cue } : {}),
              }
            : null,
          // SCIENT-FORK:START
          scientCleanup,
          // SCIENT-FORK:END
        };
        return {
          speechLanguage: settings.speechLanguage,
          speechTranslateToEnglish: settings.speechTranslateToEnglish,
          // SCIENT-FORK:START
          // SCIENT-FORK:END
          ...(speechHints.length > 0 ? { speechHints } : {}),
          speechRemoveFillerWords: settings.speechRemoveFillerWords,
          ...(cue.trim() ? { speechCorrectionWord: cue } : {}),
          speechSilenceFiltering: settings.speechSilenceFiltering,
          // SCIENT-FORK:START
          applySpelling,
          // SCIENT-FORK:END
        };
      },
      getMicrophoneId: chooseRecordingMicrophone,
      onLevel: (level: number) => {
        this.levelHistory.copyWithin(0, 1);
        this.levelHistory[VOICE_LEVEL_HISTORY - 1] = level;
        for (const listener of this.levelListeners) listener();
        this.publishActivity({ ...this.activity, level, levels: this.activity.levels + 1 });
      },
      onError: (failure: VoiceInputFailure) => {
        if (!this.disposed) void this.controller.interruptRecording(failure);
      },
    };
    // SCIENT-FORK:START — ChatGPT and Accounts engines dictate through `voice.dictate`.
    const scient = key.scient;
    this.scientPlatform = scient
      ? createScientDictationPlatform({
          ...platformInput,
          destination: scient,
          getContext: () => this.pressedScient,
          getDraft: () => this.target,
          keptReport: () => this.analytics.keptReport(),
        })
      : null;
    const platform =
      this.scientPlatform ??
      (key.prepared
        ? createBrowserVoiceInputPlatform({
            ...platformInput,
            prepared: key.prepared,
            cloudProvider: key.cloudProvider,
            cloudModel: key.cloudModel,
            onText: (preview) => {
              if (!this.disposed) this.publishActivity({ ...this.activity, preview });
            },
          })
        : createAppleSpeechVoiceInputPlatform(platformInput));
    // SCIENT-FORK:END
    const postProcess: NonNullable<VoiceInputControllerDependencies["postProcess"]> = (
      transcript,
      options,
    ) => {
      const preferences = recordingPreferences;
      // SCIENT-FORK:START
      const scientCleanup = preferences?.scientCleanup;
      if (scientCleanup) {
        if (!hasAudioConsent() || this.target?.ownerKey !== options.draft.ownerKey) return null;
        return cleanUpTranscript(transcript, scientCleanup, options.signal).then((outcome) => {
          this.analytics.corrected(outcome.kind);
          return preferences.applySpelling(outcome.text);
        });
      }
      // SCIENT-FORK:END
      if (
        !preferences?.cleanup ||
        !hasAudioConsent() ||
        preferences.cleanupGrant !== readCleanupGrant() ||
        this.target?.ownerKey !== options.draft.ownerKey
      )
        return null;
      if (!preferences.cleanupPrepared)
        return Promise.reject(
          translatableError(msg("The draft's environment is unavailable for transcript cleanup.")),
        );
      // SCIENT-FORK:START — the Words' spellings apply to the cleaned transcript too.
      return runEnvironmentSpeech(
        postProcessEnvironmentTranscript(
          preferences.cleanupPrepared,
          transcript,
          cleanupContext(options.draft),
          preferences.cleanup,
          () => hasAudioConsent() && preferences.cleanupGrant === readCleanupGrant(),
        ),
        options,
      ).then((result) => preferences.applySpelling(result.text));
      // SCIENT-FORK:END
    };
    this.controller = new VoiceInputController({
      retryFailedRecording: true,
      recorder: platform.recorder,
      canStart: () => !this.target?.attachRecording || readRawAudioChoice() === true,
      getRecordingHandler: () => {
        const target = this.target;
        const attach = target?.attachRecording;
        if (!target || !attach) return null;
        return async (uri, options) => {
          await attach(uri, options);
          const waiting = this.pendingSubmission && target.waitForSubmission?.(options.signal);
          if (waiting) await waiting;
          if (!options.signal.aborted && this.pendingSubmission?.ownerKey === target.ownerKey) {
            const draft = target.readDraft();
            if (draft) this.pendingSubmission.text = draft.text;
          }
        };
      },
      getTranscriber: () => (key.grantId ? platform.transcriber : null),
      // SCIENT-FORK:START — the desktop app asks the system for the microphone before capture.
      requestPermission: requestDesktopMicrophonePermission,
      // SCIENT-FORK:END
      configureRecording: async () => undefined,
      releaseRecording: async () => platform.cancelRecording(),
      deleteRecording: platform.deleteRecording,
      postProcess,
      onPostProcessingError: async (error) => {
        const m = await getMessages();
        const added = m(msg("The original transcript was added."));
        const detail = isEnvironmentInternalError(error) ? error.detail : undefined;
        toastManager.add({
          type: "warning",
          title: m(msg("Transcript cleanup failed")),
          description: detail ? `${detail} ${added}` : added,
        });
      },
      waitForDraft: (signal) => {
        const target = this.target;
        const waiting = this.pendingSubmission && target?.waitForSubmission?.(signal);
        if (!waiting) return target?.waitForDraft?.(signal);
        return waiting.then(() =>
          signal.aborted ? undefined : this.target?.waitForDraft?.(signal),
        );
      },
      readDraft: (): VoiceDraftSnapshot | null => {
        const target = this.target;
        const draft = target?.readDraft();
        return target && draft ? { ownerKey: target.ownerKey, ...draft } : null;
      },
      commitDraft: (text, selection) => {
        const ownerKey = this.target?.ownerKey ?? null;
        this.target?.commitDraft(text, selection);
        if (ownerKey !== null && this.pendingSubmission?.ownerKey === ownerKey) {
          this.pendingSubmission.text = text;
        }
      },
      // SCIENT-FORK:START — a Retry whose transcript reached the draft supersedes what was heard.
      onDraftCommitted: () => {
        this.analytics.draftCommitted();
        const recovery = this.scientPlatform?.recovery();
        if (recovery) settleDictationRecovery(recovery, "retried");
      },
      // SCIENT-FORK:END
      onStateChange: (state) => {
        if (this.disposed) return;
        // SCIENT-FORK:START — a destination that cannot run says so and leads to its settings,
        // since recording again would fail the same way. A recording kept because its ChatGPT
        // connection is signed out offers a sign-in beside Retry.
        if (
          state.phase === "error" &&
          (state.errorCode === "unavailable" ||
            (state.errorCode === undefined && this.scientPlatform?.unavailable()))
        )
          state = { ...state, errorCode: "unavailable", errorAction: "settings" };
        else if (
          state.phase === "error" &&
          state.errorCode === "transcription-failed" &&
          this.scientPlatform?.signInNeeded()
        )
          state = { ...state, errorAction: "settings" };
        if (!this.target?.attachRecording) this.analytics.observe(state);
        // SCIENT-FORK:END
        const recordingStartedAt =
          state.phase !== "recording" ? null : (this.snapshot.recordingStartedAt ?? Date.now());
        this.publish({
          ...this.snapshot,
          state,
          recordingStartedAt,
          sendPending: voiceInputBlocksSubmission(state) && this.pendingSubmission !== null,
        });
        if (this.target?.attachRecording) {
          for (const listener of registryListeners) listener();
        }
        // SCIENT-FORK:START — a recording only the person ends is held like a raw one.
        else if (this.scientPlatform) for (const listener of registryListeners) listener();
        // SCIENT-FORK:END
        if (state.phase !== "recording" && state.phase !== "transcribing")
          this.publishActivity(SILENT_ACTIVITY);
        if (state.phase === "error") {
          this.pendingSubmission = null;
          return;
        }
        if (state.phase === "idle" && this.pendingSubmission !== null) {
          const pending = this.pendingSubmission;
          this.pendingSubmission = null;
          if (pending.text !== undefined) pending.submit(pending.text);
        }
      },
    });
  }

  get state(): VoiceInputState {
    return this.controller.currentState;
  }

  get ownerKey(): string | null {
    return this.target?.ownerKey ?? null;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): VoiceInputSessionSnapshot => this.snapshot;

  readonly subscribeActivity = (listener: () => void): (() => void) => {
    this.activityListeners.add(listener);
    return () => this.activityListeners.delete(listener);
  };

  /** Notifies as each level joins the history, so a meter can draw it without a React render. */
  readonly subscribeLevel = (listener: () => void): (() => void) => {
    this.levelListeners.add(listener);
    return () => this.levelListeners.delete(listener);
  };

  readonly getActivity = (): VoiceInputSessionActivity => this.activity;

  /** The recording's levels so far, mutated in place as each one arrives. */
  readonly getLevelHistory = (): Float32Array => this.levelHistory;

  /** Starts recording into `target`, or does nothing while another draft holds the microphone. */
  start(
    target: VoiceInputTarget,
    onSpeechStatus?: (status: EnvironmentSpeechStatus) => void,
  ): Promise<void> {
    if (this.disposed) return Promise.resolve();
    // SCIENT-FORK:START — a Retry for a draft that cannot take the text now (no editor shows it,
    // or its editor is disabled, as a closed popup's is) lands on the clipboard. A copy note
    // goes once its text was copied; text the clipboard refused waits for Copy or ×.
    if (
      this.controller.currentState.phase === "error" &&
      this.target?.ownerKey === target.ownerKey &&
      this.scientPlatform?.recovery() &&
      (target.readDraft() === null || target.accepts?.() === false)
    )
      target = this.clipboardTarget(target);
    dropCopiedTranscripts();
    // SCIENT-FORK:END
    const busyElsewhere =
      voiceInputBlocksSubmission(this.controller.currentState) &&
      this.target?.ownerKey !== target.ownerKey;
    if (busyElsewhere) return Promise.resolve();
    this.pendingSubmission = null;
    this.target = target;
    this.onSpeechStatus = onSpeechStatus;
    // SCIENT-FORK:START
    const context = target.readContext();
    this.pressedScient = context.scient ?? null;
    this.analytics.begin(context.environmentId, context.clientSettings.speechLanguage);
    // SCIENT-FORK:END
    this.levelHistory.fill(0);
    for (const listener of this.levelListeners) listener();
    this.publishActivity(SILENT_ACTIVITY);
    const draftHadText = (target.readDraft()?.text.trim().length ?? 0) > 0;
    this.publish({ ...this.snapshot, target, draftHadText });
    return this.controller.start();
  }

  /** A newly mounted editor for the recording's draft replaces the target that started it. */
  adopt(target: VoiceInputTarget): void {
    if (this.disposed || this.target?.ownerKey !== target.ownerKey) return;
    // SCIENT-FORK:START — a Retry on its way to the clipboard keeps going there, unless the
    // editor that comes back can take its text.
    if (this.target.scientClipboard && target.accepts?.() === false) return;
    // SCIENT-FORK:END
    this.target = target;
    this.publish({ ...this.snapshot, target });
  }

  /** Only a successful transcript or recording attachment releases the queued send. */
  queueSubmission(ownerKey: string, submit: (text: string) => void): boolean {
    if (
      this.disposed ||
      this.target?.ownerKey !== ownerKey ||
      !voiceInputBlocksSubmission(this.controller.currentState)
    ) {
      return false;
    }
    this.pendingSubmission = { ownerKey, submit };
    this.publish({ ...this.snapshot, sendPending: true });
    if (this.controller.currentState.phase === "recording") {
      void this.controller.stop();
    }
    return true;
  }

  stop(): Promise<void> {
    return this.controller.stop();
  }

  cancel(): void {
    this.pendingSubmission = null;
    // SCIENT-FORK:START
    this.retireUnclaimedRetry();
    // SCIENT-FORK:END
    this.controller.cancel();
  }

  skipPostProcessing(): void {
    // SCIENT-FORK:START
    this.analytics.corrected("bypassed");
    // SCIENT-FORK:END
    this.controller.skipPostProcessing();
  }

  /** The editor for `ownerKey` now shows another draft; only a persistent target whose stored draft still exists keeps going. */
  ownerChanged(ownerKey: string): void {
    if (this.target?.ownerKey !== ownerKey) return;
    if (this.target.persistent && this.target.readDraft() !== null) return;
    // SCIENT-FORK:START
    if (this.scientKept()) return;
    // SCIENT-FORK:END
    this.pendingSubmission = null;
    // SCIENT-FORK:START
    this.retireUnclaimedRetry();
    // SCIENT-FORK:END
    this.controller.ownerChanged();
  }

  dispose(): void {
    this.disposed = true;
    this.pendingSubmission = null;
    // SCIENT-FORK:START
    this.retireUnclaimedRetry();
    // SCIENT-FORK:END
    this.controller.dispose();
    this.listeners.clear();
    this.activityListeners.clear();
  }

  // SCIENT-FORK:START
  /** Whether a recording kept for a ChatGPT sign-in still cannot use its connection with these providers. */
  scientSignInPending(providers: readonly ServerProvider[] | undefined): boolean {
    return this.scientPlatform?.signInPending(providers) ?? false;
  }

  /**
   * A recording that failed for a ChatGPT sign-in, and a Retry of it or one going to the clipboard
   * until that Retry completes. Only the person ends it: Retry, × or Esc, or a new recording,
   * which replaces it as in T3. An editor that closes, unmounts or turns inactive leaves it.
   */
  scientKept(): boolean {
    const { phase } = this.controller.currentState;
    const signIn = this.scientPlatform?.signInNeeded() ?? false;
    if (phase === "error") return signIn;
    if (phase === "idle" || phase === "recording") return false;
    return (
      (signIn || this.target?.scientClipboard === true) &&
      this.scientPlatform?.recovery()?.ownerKey === this.target?.ownerKey
    );
  }

  /**
   * Whether a recording kept for a sign-in can still go where it was pressed for. Once another
   * destination is chosen, its audio grant is gone, so it offers × only, and Copy for its text.
   */
  scientRetryRuns(chosenGrant: string | null): boolean {
    return !this.scientPlatform?.signInNeeded() || chosenGrant === this.key.grantId;
  }

  /** The text a failed recording's pieces transcribed before it failed, if any. */
  scientHeard(): string | null {
    return this.scientPlatform?.recovery()?.source?.heard().trim() || null;
  }

  /** Puts what a recording that can no longer be retried heard on the clipboard, and ends it. */
  scientCopyHeard(): void {
    const recovery = this.scientPlatform?.recovery();
    const heard = this.scientHeard();
    if (recovery) settleDictationRecovery(recovery, "retried");
    this.cancel();
    if (heard) copyTranscript(heard);
  }

  /** Stands in for a draft no editor shows: it reads empty and puts the text on the clipboard. */
  private clipboardTarget(pressed: VoiceInputTarget): VoiceInputTarget {
    const empty = { text: "", selection: { start: 0, end: 0 } };
    return {
      ownerKey: pressed.ownerKey,
      label: pressed.label,
      persistent: true,
      open: pressed.open,
      readContext: pressed.readContext,
      readDraft: () => empty,
      commitDraft: (text) => copyTranscript(text),
      accepts: () => true,
      scientClipboard: true,
    };
  }

  /**
   * A Retry closed while it waits for the failed recording's session to be released leaves T3
   * holding that recording for the next press. Interrupting it first puts the controller in error,
   * whose cancel releases the recording, so what it heard goes to its draft.
   */
  private retireUnclaimedRetry(): void {
    if (this.controller.currentState.phase === "preparing" && this.scientPlatform?.recovery())
      void this.controller.interruptRecording();
  }

  // SCIENT-FORK:END
  private publish(snapshot: VoiceInputSessionSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }

  private publishActivity(activity: VoiceInputSessionActivity): void {
    if (
      activity.level === this.activity.level &&
      activity.levels === this.activity.levels &&
      activity.preview === this.activity.preview
    )
      return;
    this.activity = activity;
    for (const listener of this.activityListeners) listener();
  }
}

const sessions = new Map<VoiceInputSession, number>();
const registryListeners = new Set<() => void>();

export function hasActiveVoiceInput(ownerKey: string): boolean {
  for (const session of sessions.keys()) {
    if (session.ownerKey === ownerKey && voiceInputBlocksSubmission(session.state)) return true;
  }
  return false;
}

export function hasActiveVoiceInputMatching(predicate: (ownerKey: string) => boolean): boolean {
  for (const session of sessions.keys()) {
    if (
      session.ownerKey !== null &&
      voiceInputBlocksSubmission(session.state) &&
      predicate(session.ownerKey)
    ) {
      return true;
    }
  }
  return false;
}

function sameKey(session: VoiceInputSession, key: SessionKey): boolean {
  return (
    session.key.prepared === key.prepared &&
    session.key.grantId === key.grantId &&
    session.key.cloudProvider === key.cloudProvider &&
    // SCIENT-FORK:START
    session.key.cloudModel === key.cloudModel &&
    sameScientDestination(session.key.scient, key.scient)
  );
}

function scientDestination(
  kind: ScientDictationDestination["kind"] | undefined,
  environmentId: EnvironmentId | undefined,
  engineId: string | undefined,
): ScientDictationDestination | undefined {
  if (!kind || !environmentId) return undefined;
  return kind === "engine"
    ? { kind, environmentId, engineId: engineId ?? "" }
    : { kind, environmentId };
}

function sameScientDestination(
  a: ScientDictationDestination | undefined,
  b: ScientDictationDestination | undefined,
): boolean {
  if (!a || !b) return a === b;
  return (
    a.kind === b.kind &&
    a.environmentId === b.environmentId &&
    (a.kind === "engine" && b.kind === "engine" ? a.engineId === b.engineId : true)
  );
}

// SCIENT-FORK:END
function findSession(key: SessionKey): VoiceInputSession | null {
  for (const session of sessions.keys()) if (sameKey(session, key)) return session;
  return null;
}

/** Every holder of a destination shares one session; the last release disposes it. */
function retainVoiceInputSession(key: SessionKey): () => void {
  const session = findSession(key) ?? new VoiceInputSession(key);
  sessions.set(session, (sessions.get(session) ?? 0) + 1);
  for (const listener of registryListeners) listener();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (sessions.get(session) ?? 1) - 1;
    if (count > 0) {
      sessions.set(session, count);
      return;
    }
    sessions.delete(session);
    session.dispose();
    for (const listener of registryListeners) listener();
  };
}

function subscribeRegistry(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => registryListeners.delete(listener);
}

// A raw recording and its error belong to the draft until it finishes or is dismissed.
function activeRecording() {
  for (const session of sessions.keys()) {
    if (session.getSnapshot().target?.attachRecording && session.state.phase !== "idle")
      return session;
  }
  // SCIENT-FORK:START — so is a recording only the person ends, even once another destination is
  // chosen: every editor keeps its session, its own editor and the indicator still show it, and a
  // new press elsewhere replaces it as T3 replaces a failed raw one.
  for (const session of sessions.keys()) if (session.scientKept()) return session;
  // SCIENT-FORK:END
  return null;
}

export function useRetainedVoiceInputSession(input: {
  readonly prepared: PreparedConnection | null;
  readonly grantId: string | null;
  readonly onDevice?: boolean | undefined;
  readonly cloudProvider?: CloudSpeechProvider | undefined;
  readonly cloudModel?: CloudSpeechModelId | undefined;
  // SCIENT-FORK:START
  readonly scient?: ScientDictationDestination | undefined;
  // SCIENT-FORK:END
}) {
  const [rawAudio] = useRawAudioChoice();
  const recording = useSyncExternalStore(subscribeRegistry, activeRecording);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retain raw capture independently of changes to the transcription destination
  useEffect(() => (recording ? retainVoiceInputSession(recording.key) : undefined), [recording]);
  const { cloudProvider, cloudModel } = input;
  const prepared = input.onDevice ? null : input.prepared;
  const grantId = input.onDevice || prepared ? input.grantId : null;
  const ready = grantId !== null || rawAudio === true;
  // SCIENT-FORK:START — keyed by its fields: the grant decodes to a new object on every read.
  const scientKind = input.scient?.kind;
  const scientEnvironment = input.scient?.environmentId;
  const scientEngine = input.scient?.kind === "engine" ? input.scient.engineId : undefined;
  // SCIENT-FORK:END
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retains the shared recording session for this destination while mounted
  useEffect(() => {
    if (!ready || typeof navigator === "undefined") return;
    // SCIENT-FORK:START — the session is also keyed by its ChatGPT or Accounts engine.
    const scient = scientDestination(scientKind, scientEnvironment, scientEngine);
    return retainVoiceInputSession({ prepared, grantId, cloudProvider, cloudModel, scient });
  }, [
    ready,
    prepared,
    grantId,
    cloudProvider,
    cloudModel,
    scientKind,
    scientEnvironment,
    scientEngine,
  ]);
  const destinationSession = useSyncExternalStore(subscribeRegistry, () =>
    ready
      ? findSession({
          prepared,
          grantId,
          cloudProvider,
          cloudModel,
          scient: scientDestination(scientKind, scientEnvironment, scientEngine),
        })
      : null,
  );
  // SCIENT-FORK:END
  return { session: recording ?? destinationSession, destinationSession };
}

const IDLE_SNAPSHOT: VoiceInputSessionSnapshot = {
  state: IDLE_VOICE_STATE,
  target: null,
  recordingStartedAt: null,
  draftHadText: false,
  sendPending: false,
};
const noSubscription = () => () => {};

export function useVoiceInputSessionSnapshot(
  session: VoiceInputSession | null,
): VoiceInputSessionSnapshot {
  const m = useMessages();
  const snapshot = useSyncExternalStore(
    session?.subscribe ?? noSubscription,
    session ? session.getSnapshot : () => IDLE_SNAPSHOT,
  );
  // SCIENT-FORK:START — a sign-in failure whose destination is no longer chosen is no longer a
  // transcription to retry, by the pill or the mic: it offers × only, and a press records anew.
  const chosenGrant = useChosenAudioGrant();
  const resolved = resolveVoiceInputState(snapshot.state, m);
  const { errorCode: _retried, ...withoutRetry } = resolved;
  const state =
    resolved.phase === "error" && session?.scientRetryRuns(chosenGrant) === false
      ? { ...withoutRetry, errorAction: null }
      : resolved;
  // SCIENT-FORK:END
  return state === snapshot.state ? snapshot : { ...snapshot, state };
}

export function useVoiceInputSessionActivity<T>(
  session: VoiceInputSession | null,
  ownerKey: string | null,
  select: (activity: VoiceInputSessionActivity) => T,
): T {
  // Activity changes many times a second, so only the owning editor reads it, and only the part
  // it shows: a reader of the live text does not re-render for each level.
  const owns = useSyncExternalStore(
    session?.subscribe ?? noSubscription,
    () => session !== null && ownerKey !== null && session.ownerKey === ownerKey,
  );
  return useSyncExternalStore(owns && session ? session.subscribeActivity : noSubscription, () =>
    select(owns && session ? session.getActivity() : SILENT_ACTIVITY),
  );
}

// Editors register the owner they show, so the indicator appears only while its draft is off screen.
const presentedOwners = new Map<string, number>();
const presentationListeners = new Set<() => void>();

export function presentVoiceOwner(ownerKey: string): () => void {
  presentedOwners.set(ownerKey, (presentedOwners.get(ownerKey) ?? 0) + 1);
  for (const listener of presentationListeners) listener();
  return () => {
    const count = (presentedOwners.get(ownerKey) ?? 1) - 1;
    if (count > 0) presentedOwners.set(ownerKey, count);
    else presentedOwners.delete(ownerKey);
    for (const listener of presentationListeners) listener();
  };
}

function subscribePresentation(listener: () => void): () => void {
  presentationListeners.add(listener);
  return () => presentationListeners.delete(listener);
}

export function useVoiceOwnerPresented(ownerKey: string | null): boolean {
  return useSyncExternalStore(
    subscribePresentation,
    () => ownerKey !== null && presentedOwners.has(ownerKey),
  );
}

export function backgroundVoiceInput() {
  for (const session of sessions.keys()) {
    if (
      session.ownerKey !== null &&
      !presentedOwners.has(session.ownerKey) &&
      voiceInputBlocksSubmission(session.state)
    )
      return session;
  }
  return null;
}

// SCIENT-FORK:START
/** Whether `ownerKey`'s recording is one only the person ends, which an editor going inactive keeps. */
export function voiceInputKept(ownerKey: string): boolean {
  for (const session of sessions.keys())
    if (session.ownerKey === ownerKey && session.scientKept()) return true;
  return false;
}

/** The audio grant the person has chosen now, which a kept sign-in failure's Retry needs. */
export function useChosenAudioGrant(): string | null {
  const choice = useAudioChoice();
  return choice && choice !== "off" ? choice.id : null;
}

// SCIENT-FORK:END
export function hasPresentedActiveVoiceInput(): boolean {
  for (const session of sessions.keys()) {
    if (
      session.ownerKey !== null &&
      presentedOwners.has(session.ownerKey) &&
      voiceInputBlocksSubmission(session.state)
    ) {
      return true;
    }
  }
  return false;
}
