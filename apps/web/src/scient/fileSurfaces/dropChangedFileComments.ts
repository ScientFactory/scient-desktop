import type { FileCommentLineAnnotation } from "~/components/files/fileCommentAnnotations";
import { fileLineRange } from "~/reviewCommentContext";

/** Keeps the draft being written and the comments whose code reads the same at their new lines. */
export function dropChangedFileComments(
  moved: ReadonlyArray<FileCommentLineAnnotation>,
  previous: ReadonlyArray<FileCommentLineAnnotation>,
  before: string,
  after: string,
): FileCommentLineAnnotation[] {
  const previousEntries = new Map(
    previous.flatMap(({ metadata }) => metadata.entries.map((entry) => [entry.id, entry] as const)),
  );
  const code = (contents: string, { startLine, endLine }: { startLine: number; endLine: number }) =>
    fileLineRange(contents, startLine, endLine).join("\n");
  return moved.flatMap((annotation) => {
    const entries = annotation.metadata.entries.filter((entry) => {
      const old = previousEntries.get(entry.id);
      return entry.kind === "draft" || (old && code(before, old) === code(after, entry));
    });
    return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
  });
}
