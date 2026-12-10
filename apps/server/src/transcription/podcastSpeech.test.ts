import { expect, it, vi } from "vite-plus/test";
import { renderCloudSpeech } from "./podcastSpeech.ts";

const fixture = vi.hoisted(() => ({
  fetch: vi.fn<(url: string, options: { body: string }) => Promise<Response>>(),
  connect: vi.fn<(url: string, options: unknown, emit: (message: object) => void) => void>(),
  send: vi.fn<(message: string) => void>(),
}));

vi.mock("undici", () => ({
  fetch: fixture.fetch,
  WebSocket: class {
    onmessage?: (message: { data: string }) => void;
    onclose = null;
    send = fixture.send;
    close() {}
    constructor(url: string, options: unknown) {
      fixture.connect(url, options, (data) => this.onmessage?.({ data: JSON.stringify(data) }));
    }
  },
}));

it("sends Hebrew passages to OpenAI Realtime with separate voices and decodes their PCM", async () => {
  fixture.connect.mockClear();
  fixture.send.mockClear();
  for (const [speaker, voice, text] of [
    ["first", "marin", "יש 12 דגימות."],
    ["second", "cedar", "נכון, בקבוצה השנייה היו 7 דגימות."],
  ] as const) {
    const result = renderCloudSpeech(
      { provider: "openai", speaker, text, language: "he" },
      "test-key",
      new AbortController().signal,
    );
    const [url, options, emit] = fixture.connect.mock.lastCall!;
    expect(url).toBe("wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini");
    expect(options).toEqual({ headers: { Authorization: "Bearer test-key" } });
    emit({ type: "session.created" });
    expect(JSON.parse(fixture.send.mock.lastCall![0])).toMatchObject({
      type: "response.create",
      response: {
        output_modalities: ["audio"],
        instructions: expect.stringContaining("The episode language is he."),
        audio: { output: { voice, format: { type: "audio/pcm", rate: 24000 } } },
        input: [{ role: "user", content: [{ type: "input_text", text }] }],
      },
    });
    const pcm = Buffer.from([1, 0, 5, 0]);
    emit({ type: "response.output_audio.delta", delta: pcm.toString("base64") });
    emit({ type: "response.done", response: { status: "completed" } });
    const wav = Buffer.from(await result);
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.subarray(44)).toEqual(pcm);
  }
});

it("rejects incomplete Realtime output even after receiving audio", async () => {
  const result = renderCloudSpeech(
    { provider: "openai", speaker: "first", text: "שלום", language: "he" },
    "test-key",
    new AbortController().signal,
  );
  const [, , emit] = fixture.connect.mock.lastCall!;
  emit({ type: "response.output_audio.delta", delta: "AAA=" });
  emit({ type: "response.done", response: { status: "incomplete" } });
  await expect(result).rejects.toThrow("OpenAI did not finish this passage.");
});

it.each([
  {
    provider: "xai",
    url: "https://api.x.ai/v1/tts",
    language: "fr",
    text: "Voici le résultat.",
    first: { voice_id: "eve" },
    second: { voice_id: "rex" },
  },
  {
    provider: "openrouter",
    url: "https://openrouter.ai/api/v1/audio/speech",
    language: "en",
    text: "Here is the result.",
    first: { voice: "en_paul_neutral" },
    second: { voice: "gb_jane_neutral" },
  },
] as const)("uses the selected $provider endpoint and voices", async (provider) => {
  for (const speaker of ["first", "second"] as const) {
    const audio = Buffer.from("synthetic audio");
    fixture.fetch.mockResolvedValueOnce(new Response(Uint8Array.from(audio).buffer));
    const result = await renderCloudSpeech(
      { provider: provider.provider, language: provider.language, text: provider.text, speaker },
      "test-key",
      new AbortController().signal,
    );
    const [url, request] = fixture.fetch.mock.lastCall!;
    expect(url).toBe(provider.url);
    expect(request).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { Authorization: "Bearer test-key" },
    });
    expect(JSON.parse(request.body)).toEqual({
      ...provider[speaker],
      ...(provider.provider === "xai"
        ? { text: provider.text, language: provider.language }
        : {
            model: "mistralai/voxtral-mini-tts-2603",
            input: provider.text,
            response_format: "mp3",
          }),
    });
    expect(result).toEqual(audio);
  }
});
