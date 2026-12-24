import { TextGenerationError } from "@t3tools/contracts/git";
import type { ProjectPodcastTextInput } from "@t3tools/contracts/project";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { TextGeneration } from "../../textGeneration/TextGeneration.ts";

export const generatePodcastText = Effect.fn("WorkspacePodcast.generateText")(function* (
  generation: TextGeneration["Service"] | undefined,
  input: ProjectPodcastTextInput,
) {
  const generate = generation?.generatePodcastText;
  if (!generate) {
    return yield* new TextGenerationError({
      operation: "generatePodcastText",
      detail: "Podcast text generation is unavailable.",
    });
  }
  const files = yield* FileSystem.FileSystem;
  const cwd = yield* files.makeTempDirectoryScoped({ prefix: "scient-podcast-" }).pipe(
    Effect.mapError(
      (cause) =>
        new TextGenerationError({
          operation: "generatePodcastText",
          detail: "Could not prepare podcast generation.",
          cause,
        }),
    ),
  );
  return yield* generate({ ...input, cwd });
}, Effect.scoped);
