// oxlint-disable effecttsgo/node-builtin-import -- Stream archive members to exclusive files and check their CRC without buffering the archive.
import * as NodeFS from "node:fs";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeZlib from "node:zlib";
import { isNetworkPath } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { openZipArchive } from "../zipArchive.ts";

class ZipImportError extends Schema.TaggedError<ZipImportError>()("ZipImportError", {
  detail: Schema.String,
}) {
  override get message() {
    return this.detail;
  }
}
const zipError = (message: string) => new ZipImportError({ detail: message });
const invalid = () => zipError("This ZIP is damaged or uses an unsupported format.");
const unsafe = () => zipError("This ZIP contains an unsafe path, a link or conflicting names.");
const tooLarge = () =>
  zipError("Choose a ZIP with at most 20,000 entries and 2 GiB of expanded files.");

// Validate and extract in a private, scoped folder before claiming any user-visible destination.
export const stageProjectZip = Effect.fn("ProjectZip.stage")(function* (
  source: string,
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!path.isAbsolute(source) || isNetworkPath(source) || !/\.zip$/i.test(source))
    return yield* zipError("Choose a local ZIP file.");
  const stat = yield* fs.stat(source).pipe(Effect.mapError(invalid));
  if (stat.type !== "File") return yield* invalid();
  const archive = yield* openZipArchive(source, invalid, { normalizeWindowsPaths: true });
  if (archive.entryCount > 20_000) return yield* tooLarge();
  const paths = new Map<string, string>();
  const entries = new Set<string>();
  let bytes = 0;
  let files = 0;
  for (;;) {
    const entry = yield* archive.next;
    if (!entry) break;
    const directory = entry.fileName.endsWith("/");
    const parts = entry.fileName.replace(/\/$/, "").split("/");
    const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
    if (entry.isEncrypted()) return yield* zipError("Unlock the ZIP before importing it.");
    if (
      (mode && mode !== (directory ? 0o040000 : 0o100000)) ||
      (entry.externalFileAttributes & 0x400) !== 0 ||
      parts.length > 64 ||
      parts.some(
        (part) =>
          !part ||
          part.toLowerCase() === ".git" ||
          /[. ]$|[\x00-\x1f\\:*?"<>|]/u.test(part) ||
          /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part),
      )
    ) {
      return yield* unsafe();
    }
    if (parts[0] === "__MACOSX" || parts.at(-1) === ".DS_Store") continue;
    if (parts[0]?.toLowerCase() === ".scient")
      return yield* zipError(
        "This archive already contains Scient project data. Extract it and choose its folder instead.",
      );
    // Check implicit directories too, so the same ZIP has the same layout on every host.
    let prefix = "";
    for (const [index, part] of parts.entries()) {
      prefix += "/" + part;
      const key = prefix.normalize("NFC").toLowerCase();
      const spelling = prefix + (directory || index < parts.length - 1 ? "/" : "");
      if (paths.has(key) && paths.get(key) !== spelling) return yield* unsafe();
      paths.set(key, spelling);
    }
    if (entries.has(prefix)) return yield* unsafe();
    entries.add(prefix);
    const destination = path.join(root, ...parts);
    yield* fs
      .makeDirectory(directory ? destination : path.dirname(destination), { recursive: true })
      .pipe(Effect.mapError(unsafe));
    if (directory) continue;
    bytes += entry.uncompressedSize;
    if (bytes > 2 * 1024 ** 3) return yield* tooLarge();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const stream = yield* archive.streamEntry(entry);
        yield* Effect.tryPromise({
          try: async (signal) => {
            let size = 0;
            let crc = 0;
            await NodeStreamPromises.pipeline(
              stream,
              async function* (chunks) {
                for await (const chunk of chunks) {
                  const data = chunk as Buffer;
                  size += data.length;
                  if (size > entry.uncompressedSize) throw invalid();
                  crc = NodeZlib.crc32(data, crc);
                  yield data;
                }
              },
              NodeFS.createWriteStream(destination, {
                flags: "wx",
                mode: (entry.externalFileAttributes >>> 16) & 0o111 ? 0o700 : 0o600,
              }),
              { signal },
            );
            if (size !== entry.uncompressedSize || crc !== entry.crc32) throw invalid();
          },
          catch: invalid,
        });
      }),
    );
    files++;
  }
  if (!files) return yield* zipError("The ZIP has no files to import.");
  const names = yield* fs.readDirectory(root).pipe(Effect.mapError(invalid));
  if (names.length === 1 && names[0]) {
    const child = path.join(root, names[0]);
    if ((yield* fs.stat(child).pipe(Effect.mapError(invalid))).type === "Directory") {
      if (
        (yield* fs.readDirectory(child).pipe(Effect.mapError(invalid))).some(
          (name) => name.toLowerCase() === ".scient",
        )
      )
        return yield* unsafe();
      return child;
    }
  }
  return root;
});
