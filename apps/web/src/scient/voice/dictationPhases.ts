import type { VoicePhase } from "./useScientVoiceController";

/** How long "No speech heard" stays before it clears itself. */
export const NO_SPEECH_NOTE_MS = 2_500;

export const isDictating = (phase: VoicePhase) =>
  phase === "requesting-permission" ||
  phase === "recording" ||
  phase === "transcribing" ||
  phase === "correcting";

/** Phases as T3's voice fields name them. Model setup has no place in a field, so it reads as idle. */
export const FIELD_DICTATION_PHASES = {
  idle: "idle",
  "setup-prompt": "idle",
  downloading: "idle",
  "requesting-permission": "preparing",
  recording: "recording",
  transcribing: "transcribing",
  correcting: "post-processing",
} as const;
