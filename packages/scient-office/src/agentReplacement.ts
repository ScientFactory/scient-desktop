import type { AutomationEndpoint } from "@docx-editor.dev/core/automation";
import {
  enclosedBookmarkDeletions,
  listBookmarks,
  paragraphTextOf,
} from "@docx-editor.dev/core/store";

import type { WordTree } from "./ordered/tree.ts";
import type { ServerWindow } from "./serverWindow.ts";
import { isText, type WordNode } from "./word/tree.ts";
import { EditRefused } from "./refusal.ts";

const protectedContent = new Map([
  ["sdt", "content control"],
  ["hyperlink", "hyperlink"],
  ["commentReference", "comment"],
]);

/** A replacement can remove an entire thread, link or tagged value while producing
 * exactly the requested plain text. Check the pending document before publication. */
export function keepInlineObjects(node: WordNode | undefined, after: WordTree): void {
  if (!node || isText(node)) return;
  const name = protectedContent.get(node.localName);
  if (name && !after.node(node.id))
    throw new EditRefused(
      "linked-content",
      `This would remove a Word ${name}. Replace its text separately. Nothing was changed.`,
    );
  for (const child of node.children) keepInlineObjects(child, after);
}

/** Keep the original bookmark pair and the run formatting when replacing its text.
 * The native engine otherwise deletes the pair or leaves it around only the tracked deletion. */
export function replaceBookmarked(
  view: ServerWindow,
  paragraphId: string,
  range: { start: AutomationEndpoint; end: AutomationEndpoint },
  old: string,
  text: string,
  author: string | undefined,
) {
  const { paragraph, offset: start } = range.start;
  const end = range.end.offset;
  const part = view.pkg.parts.get(view.pkg.mainDocumentPart)!;
  const enclosed = enclosedBookmarkDeletions(
    part,
    { paragraphId, offset: start },
    { paragraphId, offset: end },
    [paragraphId],
  );
  if (!enclosed.length && (author === undefined || !text)) return false;
  const marks = new Map(listBookmarks(part).map((mark) => [mark.name, mark]));
  const affected = new Set(enclosed.map(({ name }) => name));
  // An unchanged prefix is outside the agent's diff. A tracked replacement of
  // the final word still needs to move the bookmark end past the insertion.
  if (author !== undefined && text)
    for (const mark of marks.values())
      if (
        mark.start.paragraphId === paragraphId &&
        mark.end.paragraphId === paragraphId &&
        mark.start.offset < start &&
        mark.end.offset === end
      )
        affected.add(mark.name);
  if (!affected.size) return false;
  const points = new Set<number>();
  let holdEnd = false;
  for (const name of affected) {
    const mark = marks.get(name);
    if (!mark || mark.copies !== 1)
      throw new EditRefused(
        "bookmark",
        "This bookmark is ambiguous. Resolve the duplicate in Word first. Nothing was changed.",
      );
    if (mark.start.offset === mark.end.offset) points.add(mark.start.offset);
    else if (mark.start.offset <= start && mark.end.offset === end && text) holdEnd = true;
    else
      throw new EditRefused(
        "bookmark",
        `This would erase bookmark “${name}”. Replace just the bookmarked text or edit outside it. Nothing was changed.`,
      );
  }
  if (author !== undefined && !holdEnd) return false;
  const before = paragraphTextOf(part, paragraphId);
  const unsafe = "Could not preserve the Word bookmark. Edit a smaller range. Nothing was changed.";
  if (!before || before.slice(start, end) !== old || /[\r\n\uFFFC]/u.test(old + text))
    throw new EditRefused("bookmark", unsafe);
  const replace = (a: number, b: number, value: string) =>
    view.run([
      {
        op: "replaceSpan",
        span: { start: { paragraph, offset: a }, end: { paragraph, offset: b } },
        text: value,
      },
    ]);
  if (author === undefined) {
    // Trim from right to left at point bookmarks (including Word's _GoBack) so each
    // survives at the end of the new text. No operation crosses a point.
    let last = end;
    for (const point of [...points].sort((a, b) => b - a)) {
      replace(point, last, "");
      last = point;
    }
    if (!holdEnd) replace(start, last, text);
    else {
      // A temporary leading space keeps the range nonempty while the original
      // letters supply the formatting. All steps share one unpublished edit.
      view.run([{ op: "insertText", at: range.start, text: " " }]);
      replace(start + 1, last + 1, text);
      replace(start, start + 1, "");
    }
  } else {
    // A tracked insertion goes after its deletion. Hold the end marker open
    // with a trailing space, including for a single Unicode character.
    const tail = [...old].at(-1)!;
    view.run([{ op: "setChangeTrackingMode", mode: "Off" }]);
    view.run([{ op: "insertText", at: range.start, text: " " }]);
    replace(end + 1 - tail.length, end + 1, tail + " ");
    replace(start, start + 1, "");
    // Use the editor's tracked replacement so an adjacent pending change stays independent.
    view.run([{ op: "setChangeTrackingMode", mode: "TrackMineOnly", author }]);
    replace(start, end, text);
    view.run([{ op: "setChangeTrackingMode", mode: "Off" }]);
    replace(end + text.length, end + text.length + 1, "");
    view.run([{ op: "setChangeTrackingMode", mode: "TrackMineOnly", author }]);
  }
  const after = view.pkg.parts.get(view.pkg.mainDocumentPart)!;
  const now = new Map(listBookmarks(after).map((mark) => [mark.name, mark]));
  const inserted = author === undefined ? text : old + text;
  if (paragraphTextOf(after, paragraphId) !== before.slice(0, start) + inserted + before.slice(end))
    throw new EditRefused("bookmark", unsafe);
  for (const name of affected) {
    const was = marks.get(name)!;
    const mark = now.get(name);
    if (
      !mark ||
      mark.copies !== 1 ||
      mark.markerId !== was.markerId ||
      mark.start.paragraphId !== paragraphId ||
      mark.end.paragraphId !== paragraphId ||
      (was.start.offset === was.end.offset
        ? mark.start.offset !== mark.end.offset ||
          mark.end.offset !== (author === undefined ? start + inserted.length : was.end.offset)
        : mark.start.offset !== was.start.offset || mark.end.offset !== start + inserted.length)
    )
      throw new EditRefused("bookmark", unsafe);
  }
  return true;
}
