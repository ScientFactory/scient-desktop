import {
  commentAnchorsOfStory,
  commentBodyText,
  commentItemsOf,
  commentsExtendedPartNameOf,
  commentsOfPart,
  commentsPartNameForStory,
  threadStateOfPart,
} from "@docx-editor.dev/core/store";

import type { WordPackage } from "./tree.ts";

export interface ThreadEntry {
  readonly id: string;
  readonly author: string;
  readonly text: string;
  readonly resolved: boolean;
  readonly parentId?: string;
  readonly start?: number;
  readonly end?: number;
}

// Use the same relationship, threading and range interpretation as the editor.
// Replies can have no independent range. Return them with their parent.
export function commentsIn(pkg: WordPackage, story: string) {
  const result = new Map<string, ThreadEntry[]>();
  const name = commentsPartNameForStory(pkg, story);
  const records = name && pkg.parts.get(name);
  const part = pkg.parts.get(story);
  if (!records || !part) return result;
  const extra = pkg.parts.get(commentsExtendedPartNameOf(pkg, story));
  const anchors = commentAnchorsOfStory(part);
  if (!anchors.length) return result;
  const items = commentItemsOf(
    commentsOfPart(records),
    anchors,
    extra ? threadStateOfPart(extra) : new Map(),
  );
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const item of items) {
    const parent = item.parentId ? byId.get(item.parentId) : undefined;
    const range = parent?.range ?? item.range;
    if (!range) continue;
    const { start, end } = range;
    const list = result.get(start.paragraphId) ?? [];
    list.push({
      id: item.comment.id,
      author: item.comment.author,
      text: commentBodyText(item.comment),
      resolved: parent?.resolved ?? item.resolved,
      ...(parent && { parentId: parent.comment.id }),
      ...(start.paragraphId === end.paragraphId && { start: start.offset, end: end.offset }),
    });
    result.set(start.paragraphId, list);
  }
  return result;
}

export function visibleComment(entry: ThreadEntry, offsets: readonly number[]): ThreadEntry {
  if (entry.start === undefined || entry.end === undefined) return entry;
  const at = (point: number) => {
    const index = offsets.findIndex((i) => i >= point);
    return index < 0 ? offsets.length - 1 : index;
  };
  return { ...entry, start: at(entry.start), end: at(entry.end) };
}
