import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { CodexAppServerConnection } from "../provider/CodexProvider.ts";
import { RateLimited } from "./job.ts";
import { openSpeakerRecognizer } from "./speakerRecognizer.ts";
import { sampleRate } from "./windows.ts";

type Answer = { readonly segments?: readonly object[]; readonly error?: string };

function codex(answers: readonly Answer[], account: object | null = { type: "chatgpt" }) {
  const handlers = new Map<string, (payload: unknown) => Effect.Effect<void>>();
  const requests: { method: string; params: any }[] = [];
  let turns = 0;
  const client = {
    awaitTermination: Effect.never,
    handleServerNotification: (method: string, handler: never) =>
      Effect.sync(() => void handlers.set(method, handler)),
    request: (method: string, params: unknown) =>
      Effect.gen(function* () {
        requests.push({ method, params });
        if (method === "account/read") return { account };
        if (method === "config/read")
          return { config: { mcp_servers: { mail: { command: "synthetic" } } } };
        if (method === "thread/start") return { thread: { id: `thread-${turns}` } };
        const threadId = `thread-${turns}`;
        const { segments, error } = answers[turns++]!;
        if (segments)
          yield* handlers.get("item/completed")!({
            threadId,
            item: { type: "agentMessage", text: JSON.stringify({ segments }) },
          });
        yield* handlers.get("turn/completed")!({
          threadId,
          turn: error
            ? { status: "failed", error: { message: "", codexErrorInfo: error } }
            : { status: "completed", error: null },
        });
        return {};
      }),
  } as unknown as CodexAppServerConnection["client"];
  return { connect: () => Effect.succeed({ client, version: undefined }), requests };
}

const said = (speaker: string, start: number, end: number, text: string) => ({
  speaker,
  start_seconds: start,
  end_seconds: end,
  text,
});
const minute = new Float32Array(60 * sampleRate);

it.effect("asks again when a transcript stops early and flags one that still does", () =>
  Effect.gen(function* () {
    const { connect, requests } = codex([
      { segments: [said("Speaker 1", 0, 12, "Only the opening.")] },
      {
        segments: [
          said(" Dana ", 30, 44, "Then the rest."),
          said("Speaker 1", -2, 12, "The opening."),
        ],
      },
    ]);
    const recognize = yield* openSpeakerRecognizer(connect, "audio-model", "he");
    expect(yield* recognize(minute)).toEqual([
      { speaker: "Speaker 1", start: 0, end: 12, text: "The opening." },
      { speaker: "Dana", start: 30, end: 44, text: "Then the rest.", needsReview: true },
    ]);
    const threads = requests.filter(({ method }) => method === "thread/start");
    expect(threads).toHaveLength(2);
    expect(threads[0]!.params).toMatchObject({
      model: "audio-model",
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "never",
      config: { "mcp_servers.mail.enabled": false, "features.hooks": false },
    });
  }),
);

it.effect("sends known voices before the recording", () =>
  Effect.gen(function* () {
    const { connect, requests } = codex([{ segments: [said("Dana", 0, 59, "Everything.")] }]);
    const recognize = yield* openSpeakerRecognizer(connect, "audio-model", "he");
    yield* recognize(minute, {
      terms: ["Technion"],
      speakers: { nextNumber: 3, voices: [{ speaker: "Dana", pcm: new Float32Array(sampleRate) }] },
    });
    const { input } = requests.find(({ method }) => method === "turn/start")!.params;
    expect(input.map((item: { type: string; text?: string }) => item.text ?? item.type)).toEqual([
      expect.stringContaining("voice samples"),
      'Voice sample of "Dana":',
      "localAudio",
      "The recording to transcribe:",
      "localAudio",
      expect.stringMatching(/Hebrew[^]*"Speaker 3"[^]*Technion/u),
    ]);
  }),
);

it.effect("pauses at the plan's limit and reports a missing sign-in", () =>
  Effect.gen(function* () {
    const limited = codex([{ error: "usageLimitExceeded" }]);
    const recognize = yield* openSpeakerRecognizer(limited.connect, "audio-model", "auto");
    expect(yield* recognize(minute).pipe(Effect.flip)).toBeInstanceOf(RateLimited);
    const signedOut = codex([], null);
    expect(
      yield* openSpeakerRecognizer(signedOut.connect, "audio-model", "auto").pipe(Effect.flip),
    ).toMatchObject({ reason: "signed-out" });
  }),
);
