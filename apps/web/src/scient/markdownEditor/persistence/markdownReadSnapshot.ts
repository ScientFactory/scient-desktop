import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import type { ProjectReadFileResult } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";

export class MarkdownReadSnapshotError extends Schema.TaggedError<MarkdownReadSnapshotError>()(
  "MarkdownReadSnapshotError",
  { reason: Schema.Literals(["incomplete", "encoding"]) },
) {
  override get message(): string {
    return this.reason === "incomplete"
      ? "The complete file could not be read. Editing is paused to protect its original contents."
      : "This file cannot be edited as UTF-8 without changing its original bytes. It is available read-only.";
  }
}

/** The text whose UTF-8 bytes hash to the revision, its BOM put back, and if it is all of them. */
function revisionText(snapshot: ProjectReadFileResult) {
  const encoder = new TextEncoder();
  for (const contents of [snapshot.contents, `\uFEFF${snapshot.contents}`]) {
    const bytes = encoder.encode(contents);
    if (`sha256:${bytesToHex(sha256(bytes))}` === snapshot.revision)
      return { contents, whole: bytes.byteLength === snapshot.byteLength };
  }
  return null;
}

/**
 * Editable text must round-trip to the bytes represented by the server's CAS
 * revision. Its non-fatal decoder can replace malformed UTF-8 or strip a BOM;
 * only the latter is recoverable, and only when the raw hash proves it.
 */
export function normalizeMarkdownReadSnapshot(
  snapshot: ProjectReadFileResult,
): ProjectReadFileResult {
  if (snapshot.truncated || snapshot.readOnly) return snapshot;
  const text = revisionText(snapshot);
  if (text === null) throw new MarkdownReadSnapshotError({ reason: "encoding" });
  if (!text.whole) throw new MarkdownReadSnapshotError({ reason: "incomplete" });
  return text.contents === snapshot.contents ? snapshot : { ...snapshot, contents: text.contents };
}

/** The file's text whose UTF-8 bytes are exactly the file's, its BOM put back, or null. */
export function exactUtf8Text(snapshot: ProjectReadFileResult): string | null {
  if (snapshot.truncated) return null;
  const text = revisionText(snapshot);
  return text?.whole ? text.contents : null;
}
