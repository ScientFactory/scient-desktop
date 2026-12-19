import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";

import { makeKeyedLock } from "./keyedLock.ts";

/**
 * Link errors after which a move is tried: what volumes without hard links report (FAT, exFAT, SMB,
 * FUSE; FAT on Windows as `EISDIR`), though `EPERM` also means protected or immutable files. None
 * proves links are missing; the move publishes the file whole, or fails the upload.
 */
const MOVE_INSTEAD = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EISDIR", "EXDEV"]);

/** Whether a link error allows a move instead: only one with a code Node gives for it does. */
const moveInstead = (error: PlatformError.PlatformError) => {
  const cause: unknown = error.reason.cause;
  const code =
    typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
  return typeof code === "string" && MOVE_INSTEAD.has(code);
};

/** One publication per destination at a time. */
const withDestinationLock = makeKeyedLock();

/**
 * Puts a finished upload at `finalPath` unless a file is already there, and says whether it did.
 * Publications of one file run one at a time and, once started, to their end, so none replaces
 * another. After a link error that allows it, the upload is moved whole; other link errors fail.
 */
export const publishWithoutReplacing = (
  fileSystem: FileSystem.FileSystem,
  partPath: string,
  finalPath: string,
) =>
  withDestinationLock(
    finalPath,
    Effect.uninterruptible(
      fileSystem.link(partPath, finalPath).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
        Effect.catchIf(moveInstead, (linkError) =>
          fileSystem.exists(finalPath).pipe(
            Effect.flatMap((taken) =>
              taken
                ? Effect.succeed(false)
                : fileSystem.rename(partPath, finalPath).pipe(Effect.as(true)),
            ),
            // The move's failure alone would hide why it was tried.
            Effect.tapError((cause) =>
              Effect.logWarning("Failed to move an upload into place after its link was refused.", {
                linkError,
                cause,
              }),
            ),
          ),
        ),
      ),
    ),
    Effect.logDebug("Waiting for another upload of this file to be published."),
  );
