// Dictation in the desktop browser's annotation comment. The comment lives in the preview guest,
// so this answers to the names PreviewAnnotationSpeech mirrors there; see useEnvironmentSpeechInput.
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { DesktopPreviewAnnotationVoiceState } from "@t3tools/contracts/ipc";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useRawRecordingActive } from "../../speech/voiceInputSession";
import { FIELD_DICTATION_PHASES, isDictating, NO_SPEECH_NOTE_MS } from "./dictationPhases";
import { useDictationReady, useDictationSetup } from "./useDictationSetup";
import { useScientVoiceController } from "./useScientVoiceController";
import { buildVoiceDraftReplacement } from "./voiceComposerInsert";
import { useVoiceRecordingLevels } from "./voiceRecording";

interface DraftSelection {
  readonly start: number;
  readonly end: number;
}

export function useAnnotationDictation(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly ownerKey: string;
  readonly readDraft: () => { readonly text: string };
  readonly commitDraft: (next: string, selection: DraftSelection) => void;
}) {
  const gt = useGT();
  const setup = useDictationSetup(input);
  const ready = useDictationReady(setup) && !setup.disconnected;
  const rawRecordingActive = useRawRecordingActive();
  const controller = useScientVoiceController({
    ...setup.controller,
    localFieldKey: input.ownerKey,
    // The guest relays its own keys; Enter in this window belongs to this window.
    escapeHandledByShortcut: true,
    takesEnter: () => false,
    onTranscript: (transcript) => {
      const { replacement } = buildVoiceDraftReplacement(input.readDraft().text, transcript);
      input.commitDraft(replacement, { start: replacement.length, end: replacement.length });
    },
  });
  const { errorKind, retry } = controller;
  const level = useVoiceRecordingLevels(controller.recordingId).at(-1) ?? 0;

  const clearError = useEffectEvent(controller.clearError);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer clears the "no speech" note
  useEffect(() => {
    if (errorKind !== "no-speech") return;
    const timer = window.setTimeout(clearError, NO_SPEECH_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [errorKind]);

  // The guest has no room to choose a model, so one that went missing sends people to Settings.
  const needsModel = controller.phase === "setup-prompt";
  const error = needsModel
    ? gt`Download a speech model in Settings, then retry.`
    : controller.errorMessage;
  const signInNeeded = errorKind === "sign-in" && setup.controller.chatGpt === null;
  const settingsNeeded = needsModel || signInNeeded || (errorKind === "settings" && !ready);
  const state = {
    phase: error === null ? FIELD_DICTATION_PHASES[controller.phase] : ("error" as const),
    error,
    errorAction:
      error === null ? null : settingsNeeded ? ("settings" as const) : ("retry" as const),
  } satisfies {
    phase: DesktopPreviewAnnotationVoiceState["phase"];
    error: string | null;
    errorAction: DesktopPreviewAnnotationVoiceState["errorAction"];
  };
  const busy = isDictating(controller.phase);
  return {
    available:
      busy || error !== null || (ready && !controller.busyElsewhere && !rawRecordingActive),
    state,
    preview: null,
    /** Typing goes on; the transcript is added at the end. */
    freezesEditor: false,
    blocksSubmission: busy,
    level,
    setup: null,
    /** Where the guest's Settings button leads. The failed recording stays for a retry. */
    settingsPath: signInNeeded
      ? ("/settings/providers" as const)
      : ("/settings/transcription" as const),
    start: useStableCallback(() => (retry ?? controller.activate)()),
    stop: useStableCallback(() => controller.stop(false)),
    cancel: useStableCallback(() => {
      if (error !== null && !needsModel) controller.discardFailure();
      else void controller.cancel();
    }),
    bindRecording: () => controller.startedRecording,
    skipPostProcessing: controller.useOriginal,
  };
}
