import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { narratePodcastPassage } from "./narratePodcastPassage.ts";

type Instance = Effect.Success<ReturnType<ProviderInstanceRegistry["Service"]["getInstance"]>>;
const agentId = ProviderInstanceId.make("scient");
const registry = (instance: Partial<NonNullable<Instance>> | undefined) => ({
  getInstance: () => Effect.succeed(instance as Instance),
});
const passage = {
  projectId: ProjectId.make("project"),
  engineId: agentId,
  provider: "grok",
  text: "Welcome to the episode.",
  speaker: "second",
} as const;

it.effect("narrates a Grok passage with the agent's Grok sign-in, never a cloud key", () =>
  Effect.gen(function* () {
    const spoken: string[] = [];
    const result = yield* narratePodcastPassage(
      registry({
        enabled: true,
        narrateGrok: (text, speaker) =>
          Effect.sync(() => {
            spoken.push(speaker + ":" + text);
            return Uint8Array.of(1, 2, 3);
          }),
      }),
      {
        narrate: () => Effect.die("Grok must not use a cloud engine"),
      },
      passage,
    );
    expect(result.audio).toEqual(Uint8Array.of(1, 2, 3));
    expect(spoken).toEqual(["second:Welcome to the episode."]);

    const missing = yield* Effect.flip(
      narratePodcastPassage(registry({ enabled: true }), undefined, passage),
    );
    expect(missing.detail).toBe("Grok narration through Scient Agent is unavailable.");
    const french = yield* Effect.flip(
      narratePodcastPassage(registry({ enabled: true }), undefined, {
        ...passage,
        language: "fr",
      }),
    );
    expect(french.detail).toBe("This engine cannot narrate the episode language.");
  }),
);
