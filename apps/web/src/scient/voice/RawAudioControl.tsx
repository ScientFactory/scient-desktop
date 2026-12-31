import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useLayoutEffect } from "react";
import {
  ComposerSpeechButton,
  ComposerSpeechRecordingPill,
} from "../../components/chat/ComposerSpeechButton";
import { useDictationShortcut } from "../../speech/useDictationShortcut";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import type { ScientVoiceComposerControlProps } from "./ScientVoiceComposerControl";
import { useVoiceRecording } from "./voiceRecording";

export function RawAudioControl(props: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  ownerKey: string;
  disabled: boolean;
  presented: boolean;
  shortcut: NonNullable<ScientVoiceComposerControlProps["shortcut"]>;
  onBusyChange: (busy: boolean) => void;
  persistentDraft?: Parameters<typeof useEnvironmentSpeechInput>[0]["persistentDraft"];
  attachAudio: NonNullable<Parameters<typeof useEnvironmentSpeechInput>[0]["attachAudio"]>;
}) {
  // A dictation in another thread holds the microphone.
  const disabled = useVoiceRecording() !== null || props.disabled;
  const audio = useEnvironmentSpeechInput({
    // This control draws the microphone level while recording.
    readsLevel: true,
    environmentId: props.environmentId,
    projectId: props.projectId,
    ownerKey: props.ownerKey,
    disabled,
    presented: props.presented,
    acceptsAudio: true,
    attachAudio: props.attachAudio,
    persistentDraft: props.persistentDraft,
    cleanup: false,
    // A recording is a file. Never replace the draft or send its text for cleanup.
    readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
    commitDraft: () => {},
  });
  const shortcutLabel = useDictationShortcut({
    ...props.shortcut,
    enabled: audio.rawAudio,
    speech: audio,
    disabled: disabled || !audio.rawAudio,
  });
  const { onBusyChange } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- submission must wait for the recording to reach its draft
  useLayoutEffect(() => {
    onBusyChange(audio.blocksSubmission);
    return () => onBusyChange(false);
  }, [audio.blocksSubmission, onBusyChange]);
  const start = () => {
    if (audio.rawAudio) void audio.start();
  };
  return (
    <>
      <ComposerSpeechRecordingPill
        rawAudio
        state={audio.state}
        progress={null}
        level={audio.level}
        recordingStartedAt={audio.recordingStartedAt}
        finishShortcutLabel={shortcutLabel}
        cancelShortcutLabel="Esc"
        onStart={start}
        onStop={() => void audio.stop()}
        onCancel={audio.cancel}
        onSkipPostProcessing={audio.skipPostProcessing}
      />
      <ComposerSpeechButton
        rawAudio
        state={audio.state}
        shortcutLabel={shortcutLabel}
        disabled={disabled || !audio.available}
        onStart={start}
      />
    </>
  );
}
