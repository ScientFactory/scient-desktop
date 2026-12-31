// Dictation in a comment or review field of the desktop app. It answers to the same names as T3's
// text-field speech, so the forms work with either; see useTextFieldSpeech.
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef, type ReactNode } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { useDictationShortcut } from "../../speech/useDictationShortcut";
import type { useTextFieldSpeech } from "../../speech/useTextFieldSpeech";
import { useRawRecordingActive } from "../../speech/voiceInputSession";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { dictationTakesEnter, isEditingElsewhere } from "./dictationEnter";
import { FIELD_DICTATION_PHASES, isDictating } from "./dictationPhases";
import { DictationWaveform, VoiceControlView } from "./ScientVoiceComposerControl";
import { useDictationReady, useDictationSetup } from "./useDictationSetup";
import { useScientVoiceController } from "./useScientVoiceController";
import { buildVoiceDraftReplacement } from "./voiceComposerInsert";
import { isRecordingFor } from "./voiceRecording";

export function useFieldDictation(input: Parameters<typeof useTextFieldSpeech>[0]) {
  const { textareaRef, disabled = false } = input;
  const setup = useDictationSetup({
    environmentId: input.environmentId,
    projectId: input.projectId,
  });
  const ready = useDictationReady(setup);
  const busyElsewhereRaw = useRawRecordingActive();
  // What to do with the finished text when its form was submitted before the words arrived.
  const submitRef = useRef<((text: string) => void) | null>(null);
  const readText = () => textareaRef.current?.value ?? input.text;
  const controller = useScientVoiceController({
    ...setup.controller,
    localFieldKey: input.ownerKey,
    escapeHandledByShortcut: true,
    takesEnter: (event) =>
      dictationTakesEnter(
        event.target,
        textareaRef.current?.closest("form") ?? textareaRef.current,
      ),
    onTranscript: (transcript) => {
      const { replacement } = buildVoiceDraftReplacement(readText(), transcript);
      input.onTextChange(replacement);
      const submit = submitRef.current;
      submitRef.current = null;
      if (submit) submit(replacement);
      else requestAnimationFrame(() => focusEnd(textareaRef.current));
    },
  });
  const { phase } = controller;
  // Cancelled, failed or heard nothing: a later dictation must not submit for this one.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a dictation that ended without words drops the submit waiting for them
  useEffect(() => {
    if (phase === "idle") submitRef.current = null;
  }, [phase]);
  const busy = isDictating(phase);
  const busyElsewhere = controller.busyElsewhere || busyElsewhereRaw;
  const available = ready && !setup.disconnected;
  const cancel = useStableCallback(() => void controller.cancel());
  const shortcutLabel = useDictationShortcut({
    keybindings: useAtomValue(primaryServerKeybindingsAtom),
    terminalOpen: false,
    disabled: disabled || busyElsewhere,
    targetRef: textareaRef,
    speech: {
      available,
      state: { phase },
      start: controller.activate,
      stop: () => controller.stop(false),
      cancel,
      bindRecording: () => controller.startedRecording,
    },
  });
  return {
    dictation: {
      controller,
      shortcutLabel,
      busyElsewhere,
      available,
      shown: available || busy || !!controller.retry || !!controller.errorMessage,
    },
    state: { phase: FIELD_DICTATION_PHASES[phase] },
    /** The words so far decide whether the levels fit inside the field. */
    draftHadText: input.text.length > 0,
    preparing: phase === "requesting-permission",
    blocksSubmission: busy,
    /** Typing goes on; the transcript is added at the end. */
    freezesEditor: false,
    cancel,
    submitAfterDictation: useStableCallback((submit: (text: string) => void) => {
      if (disabled || phase === "requesting-permission") return;
      if (!busy) {
        submit(readText());
        return;
      }
      submitRef.current = submit;
      void controller.stop(false);
      // Pressed as the microphone opened, which ends nothing: a later stop must not submit.
      if (isRecordingFor(controller.ownerKey)) submitRef.current = null;
    }),
  };
}

export type FieldDictation = ReturnType<typeof useFieldDictation>;

/** The transcript takes the caret only if the person has not moved on to type somewhere else. */
function focusEnd(field: HTMLTextAreaElement | null): void {
  if (!field?.isConnected || isEditingElsewhere(field)) return;
  field.focus({ preventScroll: true });
  field.setSelectionRange(field.value.length, field.value.length);
}

export function FieldDictationControls({
  speech: { dictation, draftHadText },
  disabled,
}: {
  readonly speech: FieldDictation;
  readonly disabled: boolean;
}): ReactNode {
  if (!dictation.shown) return null;
  const busy = isDictating(dictation.controller.phase);
  return (
    <VoiceControlView
      controller={dictation.controller}
      disabled={disabled || (!busy && !dictation.available)}
      busyElsewhere={dictation.busyElsewhere}
      shortcutLabel={dictation.shortcutLabel}
      presentation="compact"
      levels={draftHadText}
      className={
        dictation.controller.errorMessage !== null
          ? // A line above the form's buttons, which stay where they are.
            "order-first basis-full [&_[role=alert]]:max-w-none"
          : // Its own line where the form's buttons leave it no room.
            busy
            ? "min-w-48 flex-1"
            : ""
      }
    />
  );
}

/** The microphone's levels on the first line of an empty field, whose box is `relative`. */
export function FieldDictationMeter({
  recordingId,
  inset = "field",
}: {
  readonly recordingId: string | null;
  readonly inset?: "field" | "flush";
}): ReactNode {
  return recordingId === null ? null : (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 top-1 flex",
        inset === "field" ? "px-3" : "px-1",
      )}
    >
      <DictationWaveform recordingId={recordingId} />
    </div>
  );
}

export function FieldDictationLevels({
  speech: { dictation, draftHadText },
  inset,
  children,
}: {
  readonly speech: FieldDictation;
  readonly inset?: "field" | "flush";
  readonly children: ReactNode;
}): ReactNode {
  const recordingId = draftHadText ? null : dictation.controller.recordingId;
  return (
    <div className={cn("relative", recordingId && "[&_textarea]:placeholder:text-transparent")}>
      {children}
      <FieldDictationMeter recordingId={recordingId} {...(inset ? { inset } : {})} />
    </div>
  );
}
