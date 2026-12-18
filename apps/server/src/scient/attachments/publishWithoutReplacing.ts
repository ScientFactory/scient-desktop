import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";

import { makeKeyedLock } from "./keyedLock.ts";

/**
 * Link errors meaning the file system has no hard links: FAT and exFAT, some network shares and
 * FUSE mounts. Windows reports a FAT volume's refusal as `EISDIR`.
 */
const LINKS_UNSUPPORTED = new Set(["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EISDIR"]);

/** Whether a link error allows a move instead. One with no code, which Node never gives, does. */
const linksUnsupported = (error: PlatformError.PlatformError) => {
  const cause: unknown = error.reason.cause;
  const code =
    typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
  return typeof code === "string" ? LINKS_UNSUPPORTED.has(code) : code === undefined;
};

/** One publication per destination at a time. */
const withDestinationLock = makeKeyedLock();

/**
 * Puts a finished upload at `finalPath` unless a file is already there, and says whether it did.
 * Publications of one file run one at a time and, once started, to their end, so none replaces
 * another. Where hard links are unsupported the upload is moved whole; other link errors fail.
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
        Effect.catchIf(linksUnsupported, () =>
          fileSystem
            .exists(finalPath)
            .pipe(
              Effect.flatMap((taken) =>
                taken
                  ? Effect.succeed(false)
                  : fileSystem.rename(partPath, finalPath).pipe(Effect.as(true)),
              ),
            ),
        ),
      ),
    ),
    Effect.logDebug("Waiting for another upload of this file to be published."),
  );
