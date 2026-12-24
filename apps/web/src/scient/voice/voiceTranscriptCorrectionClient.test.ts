import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  correctVoiceTranscript,
  makeVoiceTranscriptCorrectionClient,
} from "./voiceTranscriptCorrectionClient.ts";

const environmentId = EnvironmentId.make("primary");

describe("correctVoiceTranscript", () => {
  it("falls back to the exact local transcript on every provider failure", async () => {
    const result = await correctVoiceTranscript({
      enabled: true,
      correctionClient: { correct: async () => Promise.reject(new Error("offline")) },
      environmentId,
      transcript: "keep  this raw",
      signal: new AbortController().signal,
    });

    expect(result).toEqual({ kind: "fallback", text: "keep  this raw" });
  });
});

describe("makeVoiceTranscriptCorrectionClient", () => {
  it("lets Use original stop waiting without waiting for the RPC", async () => {
    const run = vi.fn(() => new Promise<never>(() => undefined));
    const client = makeVoiceTranscriptCorrectionClient(run);
    const abortController = new AbortController();
    const pending = client.correct({
      environmentId,
      transcript: "raw",
      signal: abortController.signal,
    });

    abortController.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
