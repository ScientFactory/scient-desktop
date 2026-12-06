import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  VOICE_AUDIO_BASE64_MAX_CHARS,
  VOICE_TRANSCRIPT_CORRECTION_MAX_CHARS,
  VoiceTranscribeRequest,
  VoiceTranscriptCorrectionRequest,
  voiceLanguageRequestFields,
} from "./voice.ts";

const decodeVoiceRequest = Schema.decodeUnknownSync(VoiceTranscribeRequest);
const decodeCorrectionRequest = Schema.decodeUnknownSync(VoiceTranscriptCorrectionRequest);

describe("VoiceTranscribeRequest", () => {
  it("rejects an oversized base64 payload at the IPC schema", () => {
    expect(() =>
      decodeVoiceRequest({
        audioBase64: "A".repeat(VOICE_AUDIO_BASE64_MAX_CHARS + 1),
        mimeType: "audio/wav",
        sampleRateHz: 24_000,
        durationMs: 180_000,
      }),
    ).toThrow();
  });
});

describe("VoiceTranscriptCorrectionRequest", () => {
  it("rejects empty and oversized transcripts", () => {
    expect(() => decodeCorrectionRequest({ transcript: "   " })).toThrow();
    expect(() =>
      decodeCorrectionRequest({
        transcript: "A".repeat(VOICE_TRANSCRIPT_CORRECTION_MAX_CHARS + 1),
      }),
    ).toThrow();
  });

  it("sends new language hints in a field older environments can ignore", () => {
    const { transcript, language } = VoiceTranscriptCorrectionRequest.fields;
    const decodeLegacy = Schema.decodeUnknownSync(Schema.Struct({ transcript, language }));
    const request = { transcript: "kumusta", ...voiceLanguageRequestFields("fil") };

    expect(decodeCorrectionRequest(request)).toEqual({
      transcript: "kumusta",
      extendedLanguage: "fil",
    });
    expect(decodeLegacy(request)).toEqual({ transcript: "kumusta" });
    expect(decodeLegacy({ ...request, ...voiceLanguageRequestFields("he") })).toEqual({
      transcript: "kumusta",
      language: "he",
    });
  });
});
