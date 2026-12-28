export {
  VoiceInputController,
  resolveVoiceInputState,
  MICROPHONE_PERMISSION_ERROR,
  voiceInputBlocksSubmission,
  type VoiceDraftSnapshot,
  type VoiceInputControllerDependencies,
  type VoiceInputErrorCode,
  type VoiceInputFailure,
  type VoiceInputPhase,
  type VoiceInputState,
  type VoiceRecorder,
  type VoiceRecordingHandler,
  type VoiceRecorderStatus,
} from "./controller.ts";
export {
  cancelEnvironmentSpeechModelDownload,
  downloadEnvironmentSpeechModel,
  getEnvironmentSpeechModels,
  getCloudSpeechKeys,
  getCloudSpeechModels,
  requireCloudSpeechKey,
  setCloudSpeechKey,
  startOpenRouterSignIn,
  finishOpenRouterSignIn,
  getOpenRouterSignInStatus,
  transcribeCloudPcm,
  getEnvironmentSpeechStatus,
  getEnvironmentSpeechStreamUrl,
  getSpeechModelDownloadOutcome,
  installEnvironmentSpeechModel,
  linkEnvironmentSpeechModels,
  postProcessEnvironmentTranscript,
  removeEnvironmentSpeechModel,
  selectEnvironmentSpeechModel,
  prewarmEnvironmentSpeech,
  unloadEnvironmentSpeechModel,
  transcribeEnvironmentPcm,
  updateEnvironmentSpeechAcceleration,
  updateEnvironmentSpeechModelUnloadTimeout,
} from "./environment.ts";
export {
  activeAudioChoice,
  AudioChoice,
  AudioDestination,
  AudioGrant,
  pendingAudioGrant,
  VOICE_AUDIO_GRANT_STORAGE_KEY,
  voiceAudioGrantSavedKey,
} from "./destination.ts";
export { openSpeechStream } from "./stream.ts";
export {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type PreparedVoiceTranscription,
  type VoiceStreamingSession,
  type VoiceTranscriber,
  type VoiceTranscriptionErrorCode,
  type VoiceTranscriptionOptions,
} from "./transcription.ts";

export {
  cancelSpeechSynthesisModelDownload,
  downloadSpeechSynthesisModel,
  getSpeechSynthesisModels,
  getSpeechSynthesisTimings,
  isSpeechModelBusyError,
  speechModelDownloadErrorDetail,
  speakSpeechMath,
  linkSpeechSynthesisModels,
  prepareSpeechSynthesis,
  removeSpeechSynthesisModel,
  startSpeechSynthesis,
} from "./environment.ts";
// SCIENT-FORK:START — a failed dictation's heard text lands in its draft the way a transcript does;
// ChatGPT and Accounts engines are destinations in T3's audio grant.
export { resolveTranscriptCommit } from "./controller.ts";
export type { ScientDictationDestination } from "./scientDictationDestination.ts";
// SCIENT-FORK:END
