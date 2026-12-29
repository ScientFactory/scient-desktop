import {
  acceptedTextRanges,
  type EditorSelectionRange,
  type ParagraphText,
} from "@docx-editor.dev/core";

import type { WordClient } from "@scientfactory/scient-office/session";
import type { WordAnchor } from "@t3tools/contracts/scientOffice";
import { createAssistantTextSelector } from "~/lib/assistantTextSelection";
import type { WordEditor } from "./WordReviewCards";

// Selection offsets include revisions and hidden runs. Every point inside a deletion
// maps to the same boundary between the two surviving stretches of text.
function acceptedOffset(paragraph: ParagraphText, offset: number) {
  let end = 0;
  for (const span of paragraph.acceptedSpans) {
    if (span.start >= offset) break;
    end = span.acceptedStart + Math.min(offset - span.start, span.length);
  }
  return end;
}

/** In All Markup selectedText concatenates both halves of a replacement ("50" and "60"
 * become "5060"). In Proposed it pads a deletion with spaces. Use neither as quote text. */
export function wordPassage(editor: WordEditor, selection: EditorSelectionRange | null) {
  if (!selection) return null;
  let { anchor: from, head: to } = selection;
  let paragraphs: readonly ParagraphText[];
  if (from.blockId === to.blockId) {
    if (from.offset === to.offset) return null;
    const paragraph = editor.getParagraphText(from.blockId);
    if (!paragraph) return null;
    paragraphs = [paragraph];
    if (from.offset > to.offset) [from, to] = [to, from];
  } else {
    const all = editor.getParagraphs();
    const a = all.findIndex((p) => p.blockId === from.blockId);
    const b = all.findIndex((p) => p.blockId === to.blockId);
    if (a < 0 || b < 0) return null;
    if (a > b) [from, to] = [to, from];
    paragraphs = all.slice(Math.min(a, b), Math.max(a, b) + 1);
    // Model order can include a text box outside the selected story. Never include it.
    const model = paragraphs
      .map((p, index) =>
        p.text.slice(
          index === 0 ? from.offset : 0,
          index === paragraphs.length - 1 ? to.offset : undefined,
        ),
      )
      .join("\n");
    const displayed = editor.query({ type: "selectedText" });
    if (model.length !== displayed.length) return null;
    for (let i = 0; i < model.length; i++) {
      if (model[i] !== displayed[i] && displayed[i] !== " ") return null;
    }
  }

  const first = paragraphs[0]!;
  const last = paragraphs.at(-1)!;
  const text = paragraphs.map((p) => p.acceptedText).join("\n");
  const start = acceptedOffset(first, from.offset);
  const end = text.length - last.acceptedText.length + acceptedOffset(last, to.offset);
  const passage = createAssistantTextSelector(text, start, end);
  if (!passage) return null;
  // Original can show only the old value. Do not attribute the hidden replacement to it.
  if (
    editor.snapshot().reviewDisplayMode === "original" &&
    editor.query({ type: "selectedText" }) !== passage.text
  )
    return null;
  return {
    ...passage,
    from: { blockId: from.blockId, offset: start },
    to: { blockId: to.blockId, offset: acceptedOffset(last, to.offset) },
  };
}

/** Search only accepted text, and leave gaps in the highlight around deletions. */
export function wordQuoteRanges(editor: WordEditor, text: string) {
  if (!text) return [];
  let match: { paragraph: ParagraphText; start: number } | undefined;
  for (const paragraph of editor.getParagraphs()) {
    const start = paragraph.acceptedText.indexOf(text);
    if (start < 0) continue;
    if (match || paragraph.acceptedText.indexOf(text, start + 1) >= 0) return [];
    match = { paragraph, start };
  }
  return match ? acceptedTextRanges(match.paragraph, match.start, match.start + text.length) : [];
}

/** The page uses local block IDs. Agent reads address Word's persistent paragraph IDs. */
export function wordAnchor(
  word: WordClient,
  passage: ReturnType<typeof wordPassage>,
): WordAnchor | undefined {
  const { opened, isWaiting, version } = word.view();
  const win = opened?.session.window;
  if (
    !passage ||
    !win ||
    isWaiting ||
    !version ||
    opened.documentId !== word.had.documentId ||
    win.pending.length
  )
    return;
  const point = ({ blockId, offset }: typeof passage.from) => {
    const place = win.placeOf(win.nameOf(blockId), offset);
    return place && { paragraph: place.paragraphId, offset };
  };
  const from = point(passage.from);
  const to = point(passage.to);
  if (!from || !to) return;
  return { version, from, to };
}
