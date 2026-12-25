import type { FileCommentLineAnnotation } from "~/components/files/fileCommentAnnotations";
import { fileLineRange } from "~/reviewCommentContext";

/** Adds to `dropped` the sent comments whose code no longer reads the same at their new lines. */
export function noteChangedFileComments(
  dropped: Set<string>,
  moved: ReadonlyArray<FileCommentLineAnnotation>,
  previous: ReadonlyArray<FileCommentLineAnnotation>,
  before: string,
  after: string,
): void {
  const previousEntries = new Map(
    previous.flatMap(({ metadata }) => metadata.entries.map((entry) => [entry.id, entry] as const)),
  );
  const code = (contents: string, { startLine, endLine }: { startLine: number; endLine: number }) =>
    fileLineRange(contents, startLine, endLine).join("\n");
  for (const entry of moved.flatMap(({ metadata }) => metadata.entries)) {
    const old = previousEntries.get(entry.id);
    if (entry.kind !== "draft" && !(old && code(before, old) === code(after, entry))) {
      dropped.add(entry.id);
    }
  }
}

/** The annotations without the dropped comments, or the same array when it holds none. */
export function withoutDroppedFileComments(
  annotations: FileCommentLineAnnotation[],
  dropped: ReadonlySet<string>,
): FileCommentLineAnnotation[] {
  if (!annotations.some(({ metadata }) => metadata.entries.some(({ id }) => dropped.has(id)))) {
    return annotations;
  }
  return annotations.flatMap((annotation) => {
    const entries = annotation.metadata.entries.filter(({ id }) => !dropped.has(id));
    return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
  });
}
