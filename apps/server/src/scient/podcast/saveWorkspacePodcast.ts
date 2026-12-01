import { ProjectWriteFileError, type ProjectSavePodcastInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { WorkspaceFileSystem } from "../../workspace/WorkspaceFileSystem.ts";
import { workspaceEntryDisposition } from "../workspace/WorkspaceEntryPolicy.ts";

export const saveWorkspacePodcast = Effect.fn("WorkspacePodcast.save")(function* (
  files: WorkspaceFileSystem["Service"],
  input: ProjectSavePodcastInput,
) {
  const { cwd, stem } = input;
  const audioPath = `Podcasts/${stem}.mp3`;
  const transcriptPath = `Podcasts/${stem}.md`;
  for (const relativePath of [transcriptPath, audioPath]) {
    const target = yield* files
      .inspectWriteTarget({ cwd, relativePath })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProjectWriteFileError({ cwd, relativePath, failure: "operation_failed", cause }),
        ),
      );
    if (
      target.traversesSymlink ||
      workspaceEntryDisposition(target.relativePath).mutation === "owner" ||
      workspaceEntryDisposition(target.canonicalRelativePath).mutation === "owner"
    ) {
      return yield* new ProjectWriteFileError({ cwd, relativePath, failure: "read_only_in_files" });
    }
  }
  for (const [relativePath, bytes, kind] of [
    [transcriptPath, new TextEncoder().encode(input.transcript), "transcript"],
    [audioPath, input.audio, "audio"],
  ] as const) {
    yield* files
      .createBinaryFile({ cwd, relativePath, bytes, mutationId: `podcast-${stem}-${kind}` })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProjectWriteFileError({ cwd, relativePath, failure: "operation_failed", cause }),
        ),
      );
  }
  return { audioPath, transcriptPath };
});
