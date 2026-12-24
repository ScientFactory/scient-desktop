import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TextGenerationError } from "@t3tools/contracts/git";
import { createModelSelection } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { makeAntigravityAcpVoiceTranscriptCorrection } from "./AntigravityAcpVoiceTranscriptCorrection.ts";

const modelSelection = createModelSelection(ProviderInstanceId.make("antigravity"), "gemini-test");

it.effect("maps provider failures without exposing their details", () =>
  Effect.gen(function* () {
    const correction = makeAntigravityAcpVoiceTranscriptCorrection(() =>
      Effect.fail(
        new TextGenerationError({
          operation: "correctVoiceTranscript",
          detail: "private provider details",
        }),
      ),
    );
    const result = yield* correction
      .correct({ transcript: "hello", modelSelection })
      .pipe(Effect.result);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.kind).toBe("provider-error");
      expect(result.failure.message).not.toContain("private provider details");
    }
  }),
);
