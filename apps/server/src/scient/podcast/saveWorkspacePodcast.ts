import { ProjectWriteFileError } from "@t3tools/contracts/project";
import * as Effect from "effect/Effect";
import type { WorkspaceFileSystem } from "../../workspace/WorkspaceFileSystem.ts";
import { workspaceEntryDisposition } from "../workspace/WorkspaceEntryPolicy.ts";

export const saveWorkspacePodcast = Effect.fn("WorkspacePodcast.save")(function* (
  files: WorkspaceFileSystem["Service"],
  input: {
    readonly cwd: string;
    readonly stem: string;
    readonly transcript: string;
    readonly audio: Uint8Array;
    /** Job publication must use the script already saved for this recording. */
    readonly requireExistingTranscript?: boolean;
  },
) {
  const { cwd, stem } = input;
  const audioPath = `Podcasts/${stem}.mp3`;
  const transcriptPath = `Podcasts/${stem}.md`;
  const pair = [
    [transcriptPath, new TextEncoder().encode(input.transcript)],
    [audioPath, input.audio],
  ] as const;
  const pending = [];
  // Check both files before writing either. A previous attempt can have published one
  // or both even when the client never got a successful response.
  for (const [relativePath, bytes] of pair) {
    const target = yield* files
      .inspectWriteTarget({ cwd, relativePath, expectedBytes: bytes })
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
    if (target.existingContents === "absent") {
      if (input.requireExistingTranscript && relativePath === transcriptPath)
        return yield* new ProjectWriteFileError({ cwd, relativePath, failure: "operation_failed" });
      pending.push({ relativePath, bytes });
    } else if (target.existingContents !== "matching") {
      return yield* new ProjectWriteFileError({ cwd, relativePath, failure: "path_exists" });
    }
  }
  for (const { relativePath, bytes } of pending) {
    yield* files.createBinaryFile({ cwd, relativePath, bytes, rejectSymlinks: true }).pipe(
      Effect.mapError(
        (cause) =>
          new ProjectWriteFileError({
            cwd,
            relativePath,
            failure: cause._tag === "WorkspaceFileExistsError" ? "path_exists" : "operation_failed",
            cause,
          }),
      ),
    );
  }
  for (const [relativePath, bytes] of pair) {
    const target = yield* files
      .inspectWriteTarget({ cwd, relativePath, expectedBytes: bytes })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProjectWriteFileError({
              cwd,
              relativePath,
              failure: "operation_failed",
              cause,
            }),
        ),
      );
    if (target.traversesSymlink || target.existingContents !== "matching")
      return yield* new ProjectWriteFileError({ cwd, relativePath, failure: "operation_failed" });
  }
  return { audioPath, transcriptPath };
});
