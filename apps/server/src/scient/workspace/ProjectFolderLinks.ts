// @effect-diagnostics nodeBuiltinImport:off -- Effect's symlink cannot ask for a Windows junction, and its stat reads file IDs as lossy numbers.
import * as NodeFSP from "node:fs/promises";

import { isNetworkPath } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

/**
 * A worktree for a project folder that is not a repository stands in for it with links to the
 * folder's entries. Windows lets a process make a symbolic link only with Developer Mode on or
 * as an administrator, so without either every such worktree used to fail. There, a folder is
 * linked with a junction and a file with a hard link instead: neither needs a privilege, Node and
 * Git treat a junction as a link (removing one never removes what it leads to), and a hard link
 * shares the original's data, so a change written in place shows in both.
 */
export class ProjectFolderLinkError extends Schema.TaggedError<ProjectFolderLinkError>()(
  "ProjectFolderLinkError",
  {
    entry: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const DEVELOPER_MODE =
  "turn on Developer Mode (Windows Settings → System → For developers) and try again";

/** The system's error code (`EPERM`, `EXDEV`) behind a platform error, when it kept one. */
const errorCode = ({ reason }: PlatformError.PlatformError): unknown => {
  const cause: unknown = "cause" in reason ? reason.cause : undefined;
  return typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
};

/** Windows' refusal to make a symbolic link without the privilege (EPERM). */
const isPrivilegeRefusal = (error: PlatformError.PlatformError) =>
  error.reason._tag === "PermissionDenied" || errorCode(error) === "EPERM";

const refused = (entry: string, why: string, advice: string, cause?: unknown) =>
  new ProjectFolderLinkError({
    entry,
    detail: `Could not link ${entry} into the worktree. Windows makes symbolic links only with Developer Mode on or as an administrator, and ${why}. To fix this, ${advice}.`,
    cause,
  });

/**
 * Links `link` to `source`: a symbolic link where the system allows one, as before. On Windows
 * without the privilege, a junction for a folder or a hard link for a file. Anything else fails
 * with what went wrong and how to fix it.
 */
export const linkProjectEntry = (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly onWindows: boolean;
  readonly source: string;
  readonly link: string;
}): Effect.Effect<void, PlatformError.PlatformError | ProjectFolderLinkError> => {
  const { fileSystem, source, link } = input;
  return fileSystem.symlink(source, link).pipe(
    Effect.catchIf(
      (error) => input.onWindows && isPrivilegeRefusal(error),
      (symlinkError) =>
        Effect.gen(function* () {
          const info = yield* fileSystem
            .stat(source)
            .pipe(
              Effect.mapError((cause) =>
                refused(source, "what it leads to could not be read", DEVELOPER_MODE, cause),
              ),
            );
          if (info.type === "Directory") {
            // A junction to a share is made but leads nowhere: junctions reach local volumes only.
            if (isNetworkPath(source))
              return yield* refused(
                source,
                "a junction, which needs neither, cannot lead to a network folder",
                DEVELOPER_MODE,
                symlinkError,
              );
            yield* Effect.tryPromise({
              try: () => NodeFSP.symlink(source, link, "junction"),
              catch: (cause) =>
                refused(source, "a junction could not be made either", DEVELOPER_MODE, cause),
            });
            // A mapped network drive passes the check above; a junction to it does not resolve.
            const reached = yield* fileSystem.stat(link).pipe(Effect.option);
            if (Option.isNone(reached) || reached.value.type !== "Directory") {
              yield* fileSystem.remove(link).pipe(Effect.ignore);
              return yield* refused(
                source,
                "a junction, which needs neither, cannot lead to a folder on a network drive",
                DEVELOPER_MODE,
                symlinkError,
              );
            }
            return;
          }
          if (info.type !== "File")
            return yield* refused(
              source,
              "it is neither a file nor a folder, so it cannot be linked another way",
              DEVELOPER_MODE,
              symlinkError,
            );
          yield* fileSystem
            .link(source, link)
            .pipe(
              Effect.mapError((cause) =>
                errorCode(cause) === "EXDEV"
                  ? refused(
                      source,
                      "a hard link, which needs neither, only works when the worktree location is on the same drive as the project",
                      `${DEVELOPER_MODE}, or choose a worktree location on the project's drive in Settings → Worktrees`,
                      cause,
                    )
                  : refused(source, "a hard link could not be made either", DEVELOPER_MODE, cause),
              ),
            );
        }),
    ),
  );
};

/**
 * Whether `file` is a hard link to `original`: the same file under another name, which removing
 * `file` leaves in place. Anything that cannot be read, or differs, is not one.
 */
export const isHardLinkTo = (file: string, original: string): Effect.Effect<boolean> =>
  Effect.promise(async () => {
    try {
      const [left, right] = await Promise.all([
        NodeFSP.lstat(file, { bigint: true }),
        NodeFSP.lstat(original, { bigint: true }),
      ]);
      return (
        left.isFile() &&
        right.isFile() &&
        left.ino !== 0n &&
        left.ino === right.ino &&
        left.dev === right.dev &&
        left.nlink >= 2n &&
        left.size === right.size &&
        left.mtimeNs === right.mtimeNs
      );
    } catch {
      return false;
    }
  });
