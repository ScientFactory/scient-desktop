// oxlint-disable effecttsgo/node-builtin-import -- bounded reads of agent-owned plugin metadata.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

class LocalPluginReadError extends Schema.TaggedError<LocalPluginReadError>()(
  "LocalPluginReadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read the plugin's local files.";
  }
}

/** Reads agent-owned plugin files; a failure is a typed error carrying the original cause. */
export const tryLocalPluginRead = <A>(read: () => Promise<A>) =>
  Effect.tryPromise({ try: read, catch: (cause) => new LocalPluginReadError({ cause }) });

/**
 * Reads an open file until end of file or `maxBytes + 1` bytes, so callers can detect a file that
 * grew past its limit. The buffer starts at the size `stat` reported and grows only if the file
 * did.
 */
export async function readOpenFileBounded(
  file: NodeFSP.FileHandle,
  size: number,
  maxBytes: number,
): Promise<Buffer> {
  let buffer = Buffer.alloc(Math.min(size, maxBytes) + 1);
  let total = 0;
  for (;;) {
    if (total === buffer.length) {
      if (total > maxBytes) break;
      const grown = Buffer.alloc(Math.min(buffer.length * 2, maxBytes + 1));
      buffer.copy(grown, 0, 0, total);
      buffer = grown;
    }
    const { bytesRead } = await file.read(buffer, total, buffer.length - total, total);
    if (!bytesRead) break;
    total += bytesRead;
  }
  return buffer.subarray(0, total);
}

const readPluginText = Effect.fn("readPluginText")(function* (
  path: string,
  maxBytes = 4 * 1024 * 1024,
) {
  return yield* tryLocalPluginRead(async () => {
    const file = await NodeFSP.open(path, NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > maxBytes)
        throw new Error("Plugin metadata is too large or not a file.");
      const bytes = await readOpenFileBounded(file, stat.size, maxBytes);
      if (bytes.length > maxBytes) throw new Error("Plugin metadata grew beyond its size limit.");
      return bytes.toString("utf8");
    } finally {
      await file.close();
    }
  });
});
export const readPluginJson = (path: string, maxBytes?: number) =>
  readPluginText(path, maxBytes).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))),
  );
