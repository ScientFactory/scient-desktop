import type { FileCommentLineAnnotation } from "~/components/files/fileCommentAnnotations";
import { fileLineRange } from "~/reviewCommentContext";

/** Comments an outside change dropped. Kept as long as Pierre keeps undo history: across mounts. */
const dropped = new Set<string>();

const entriesOf = (annotations: ReadonlyArray<FileCommentLineAnnotation>) =>
  annotations.flatMap(({ metadata }) => metadata.entries);

/** Drops the sent comments whose code the change from `before` to `after` replaced or removed. */
export function noteChangedFileComments(
  moved: ReadonlyArray<FileCommentLineAnnotation>,
  previous: ReadonlyArray<FileCommentLineAnnotation>,
  before: string,
  after: string,
): void {
  const movedEntries = new Map(entriesOf(moved).map((entry) => [entry.id, entry]));
  const code = (contents: string, { startLine, endLine }: { startLine: number; endLine: number }) =>
    fileLineRange(contents, startLine, endLine).join("\n");
  for (const entry of entriesOf(previous)) {
    const now = movedEntries.get(entry.id);
    if (entry.kind !== "draft" && !(now && code(before, entry) === code(after, now))) {
      dropped.add(entry.id);
    }
  }
}

/** The annotations without the dropped comments, or the same array when it holds none. */
export function withoutDroppedFileComments(
  annotations: FileCommentLineAnnotation[],
): FileCommentLineAnnotation[] {
  if (!entriesOf(annotations).some(({ id }) => dropped.has(id))) return annotations;
  return annotations.flatMap((annotation) => {
    const entries = annotation.metadata.entries.filter(({ id }) => !dropped.has(id));
    return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
  });
}

/** The annotations of a file just opened, none of them dropped any longer. */
export function restoreDroppedFileComments(
  annotations: FileCommentLineAnnotation[],
): FileCommentLineAnnotation[] {
  for (const { id } of entriesOf(annotations)) dropped.delete(id);
  return annotations;
}
