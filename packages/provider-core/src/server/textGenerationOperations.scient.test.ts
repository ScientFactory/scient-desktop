import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import { decodeJsonReply, fromRunner } from "./textGenerationOperations.ts";

it.effect("uses a native correction object while preserving the legacy string contract", () =>
  Effect.gen(function* () {
    const segments = [
      { id: "0-2", start: 1.25, end: 2.5, text: "Ana Bell", uncertain: false, protected: true },
    ];
    const service = fromRunner("Stub", (request) =>
      decodeJsonReply(
        request,
        "Stub",
        request.structuredCorrection
          ? JSON.stringify({ segments, suggestions: [] })
          : '{"transcription":"Anna Bell"}',
      ),
    );
    const input = {
      cwd: ".",
      prompt: "Correct the segment.",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "configured",
      },
    };
    const corrected = yield* service.generateTranscriptionPostProcessing({
      ...input,
      structuredCorrection: "initial",
    });
    assert.deepEqual(JSON.parse(corrected.transcription), { segments, suggestions: [] });
    assert.deepEqual(yield* service.generateTranscriptionPostProcessing(input), {
      transcription: "Anna Bell",
    });
  }),
);

const podcastInput = {
  cwd: ".",
  modelSelection: {
    instanceId: ProviderInstanceId.make("grok-work"),
    model: "configured-writer",
  },
};
const podcastOpening =
  "TITLE: Field Notes\r\nPLAN: 1. Methods | 2. Results\r\n\r\nHost 1: Welcome.";
const podcastContinuation =
  'Host 2: The logger returned {"reply":"ready"}.\n\nHost 1: We measured again.';

it.effect("accepts the plain opening and continuation from the chosen podcast writer", () =>
  Effect.gen(function* () {
    for (const [prompt, text, reply] of [
      ["Write a TITLE and PLAN, then the opening.", podcastOpening, podcastOpening],
      ["Return only the continuation.", podcastContinuation, podcastContinuation],
      [
        "Return only the continuation.",
        JSON.stringify({ reply: podcastContinuation }),
        podcastContinuation,
      ],
    ] as const) {
      const service = fromRunner("Stub", (request) => {
        assert.strictEqual(request.prompt, prompt);
        assert.deepEqual(request.modelSelection, podcastInput.modelSelection);
        return decodeJsonReply(request, "Stub", text);
      });
      assert.deepEqual(yield* service.generatePodcastText({ ...podcastInput, prompt }), { reply });
    }
  }),
);

it.effect("requires the reply envelope when the podcast writer enforces a schema", () =>
  Effect.gen(function* () {
    const input = { ...podcastInput, prompt: "Write the opening." };
    const generate = (text: string) =>
      fromRunner("Stub", (request) => decodeJsonReply(request, "Stub", text), {
        enforcesOutputSchema: true,
      }).generatePodcastText(input);
    assert.deepEqual(yield* generate(JSON.stringify({ reply: podcastOpening })), {
      reply: podcastOpening,
    });
    const failure = yield* generate(podcastOpening).pipe(Effect.flip);
    assert.strictEqual(failure.detail, "Stub returned invalid structured output.");
  }),
);
