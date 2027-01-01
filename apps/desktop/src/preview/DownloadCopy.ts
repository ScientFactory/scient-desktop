// oxlint-disable effecttsgo/node-builtin-import -- Node exposes the exclusive-copy flag that FileSystem.copyFile lacks.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

class PreviewDownloadCopyError extends Schema.TaggedError<PreviewDownloadCopyError>()(
  "PreviewDownloadCopyError",
  { source: Schema.String, directory: Schema.String, cause: Schema.Defect() },
) {}

// Linux allows 255 bytes; this leaves room for a number, and for names a sync client adds to.
const MAX_NAME_BYTES = 240;
const MAX_EXTENSION_BYTES = 32;

/** The longest start of `stem` that fits, ending on a whole character. */
const shortenStem = (stem: string, maxBytes: number): string => {
  let kept = "";
  let bytes = 0;
  for (const character of stem) {
    bytes += Buffer.byteLength(character);
    if (bytes > maxBytes) break;
    kept += character;
  }
  return kept.trimEnd();
};

/**
 * Puts a finished download where Playwright looks for it, for an agent waiting on that download.
 * Never makes the folder: a closed tab's is gone, and then nobody is waiting.
 */
export async function handOverDownload(source: string, target: string): Promise<void> {
  try {
    await NodeFSP.link(source, target);
  } catch {
    // Another disk, or one without links. The name appears only once the file is whole.
    const partial = `${target}.partial`;
    try {
      await NodeFSP.copyFile(source, partial, NodeFS.constants.COPYFILE_EXCL);
      await NodeFSP.rename(partial, target);
    } catch {
      await NodeFSP.rm(partial, { force: true }).catch(() => undefined);
    }
  }
}

const isExistingDestination = Schema.is(Schema.Struct({ code: Schema.Literal("EEXIST") }));

/** Copies a completed download without overwriting a name claimed by any other writer. */
export const copyDownloadToDirectory = Effect.fn("PreviewManager.copyDownloadToDirectory")(
  function* (source: string, fileName: string, directory: string) {
    const path = yield* Path.Path;
    const named = path.extname(fileName);
    const extension = Buffer.byteLength(named) <= MAX_EXTENSION_BYTES ? named : "";
    const stem =
      shortenStem(
        path.basename(fileName, extension),
        MAX_NAME_BYTES - Buffer.byteLength(extension),
      ) || "download";
    yield* Effect.tryPromise({
      try: () => NodeFSP.mkdir(directory, { recursive: true }),
      catch: (cause) => new PreviewDownloadCopyError({ source, directory, cause }),
    });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const target = path.join(
        directory,
        attempt === 0 ? `${stem}${extension}` : `${stem} (${attempt})${extension}`,
      );
      const copied = yield* Effect.tryPromise({
        try: () => NodeFSP.copyFile(source, target, NodeFS.constants.COPYFILE_EXCL),
        catch: (cause) => new PreviewDownloadCopyError({ source, directory, cause }),
      }).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => isExistingDestination(error.cause),
          () => Effect.succeed(false),
        ),
      );
      if (copied) return target;
    }
    return yield* new PreviewDownloadCopyError({
      source,
      directory,
      cause: new Error("No available download filename within the 100-name limit."),
    });
  },
);
