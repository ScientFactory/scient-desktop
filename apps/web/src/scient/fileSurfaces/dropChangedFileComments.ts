import type { Editor } from "@pierre/diffs/edit";

import type {
  FileCommentAnnotationGroup,
  FileCommentLineAnnotation,
} from "~/components/files/fileCommentAnnotations";
import { fileLineRange } from "~/reviewCommentContext";

type FileEditor = Editor<"file", FileCommentAnnotationGroup, undefined>;

/**
 * Comments an outside change dropped, for each undo history that could bring them back. Pierre
 * keeps a history across mounts, and two views of a file have one each.
 */
const droppedByHistory = new WeakMap<object, Set<string>>();

function droppedIn(editor: FileEditor): Set<string> {
  const history = editor.getEditState()?.document;
  const dropped = (history && droppedByHistory.get(history)) ?? new Set<string>();
  if (history) droppedByHistory.set(history, dropped);
  return dropped;
}

const entriesOf = (annotations: ReadonlyArray<FileCommentLineAnnotation>) =>
  annotations.flatMap(({ metadata }) => metadata.entries);

/** Drops the sent comments whose code the change from `before` to `after` replaced or removed. */
export function noteChangedFileComments(
  editor: FileEditor,
  moved: ReadonlyArray<FileCommentLineAnnotation>,
  previous: ReadonlyArray<FileCommentLineAnnotation>,
  before: string,
  after: string,
): void {
  const dropped = droppedIn(editor);
  const movedEntries = new Map(entriesOf(moved).map((entry) => [entry.id, entry]));
  const code = (contents: string, { startLine, endLine }: { startLine: number; endLine: number }) =>
    fileLineRange(contents, startLine, endLine).join("\n");
  for (const entry of entriesOf(previous)) {
    if (entry.kind === "draft") {
      if (fileLineRange(after, 1, entry.endLine).length < entry.endLine) dropped.add(entry.id);
      continue;
    }
    const now = movedEntries.get(entry.id);
    if (!(now && code(before, entry) === code(after, now))) {
      dropped.add(entry.id);
    }
  }
}

/** The annotations without the dropped comments, or the same array when it holds none. */
export function withoutDroppedFileComments(
  editor: FileEditor,
  annotations: FileCommentLineAnnotation[],
): FileCommentLineAnnotation[] {
  const dropped = droppedIn(editor);
  if (!entriesOf(annotations).some(({ id }) => dropped.has(id))) return annotations;
  return annotations.flatMap((annotation) => {
    const entries = annotation.metadata.entries.filter(({ id }) => !dropped.has(id));
    return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
  });
}

/** Drops the composer's comments a file opens without, whose code changed while it was closed. */
export function noteOpenedFileComments(
  editor: FileEditor,
  comments: ReadonlyArray<{ readonly id: string }>,
  shown: ReadonlyArray<FileCommentLineAnnotation>,
): void {
  const dropped = droppedIn(editor);
  const shownIds = new Set(entriesOf(shown).map(({ id }) => id));
  for (const { id } of comments) {
    if (shownIds.has(id)) dropped.delete(id);
    else dropped.add(id);
  }
}
