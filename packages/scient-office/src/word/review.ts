import type {
  ReviewItemPlacement,
  ReviewRevisionPlacement,
} from "@docx-editor.dev/core/contracts/editor";
import type { EditorModule } from "@docx-editor.dev/core/contracts/modules";
import { collectReviewItems, revisionItemsOf } from "@docx-editor.dev/core/store";

import { suggestionsIn, textOf } from "../ordered/suggestions.ts";
import type { WordWindow } from "../ordered/window.ts";
import { attributeOf } from "./props.ts";
import { isText, type WordElement } from "./tree.ts";

/** Turns on comments and tracked changes, with the engine's own reading of them. */
export const wordReview: EditorModule = {
  id: "scient-review",
  review: {
    // Our cards open it. The editor would also for an edit that is taken back at once.
    pane: { opening: "manual" },
    displayModes: ["all-markup", "proposed", "original", "simple-markup"],
    collectReviewItems,
    revisionItemsOfParagraph: (part, paragraphId) =>
      revisionItemsOf(part).filter((item) =>
        item.ranges.some(
          ({ start, end }) => start.paragraphId === paragraphId || end.paragraphId === paragraphId,
        ),
      ),
  },
};

/**
 * The engine can split a deletion at a content control and pair just one
 * piece with the insertion. A decision on any piece applies to the whole suggestion.
 * Show that scope, keeping the engine's key for the actual command.
 */
export function reviewCards(items: readonly ReviewItemPlacement[], window: WordWindow | null) {
  if (!window) return items;
  const byParagraph = new Map<string, ReviewRevisionPlacement[]>();
  for (const card of items) {
    if (
      card.kind !== "revision" ||
      (card.revisionKind !== "delete" && card.revisionKind !== "replace")
    )
      continue;
    const { ranges } = card.item;
    const id = ranges[0]?.start.paragraphId;
    if (!id || ranges.some(({ start, end }) => start.paragraphId !== id || end.paragraphId !== id))
      continue;
    const cards = byParagraph.get(id) ?? [];
    cards.push(card);
    byParagraph.set(id, cards);
  }
  const merged = new Map<string, ReviewRevisionPlacement | null>();
  for (const [id, cards] of byParagraph) {
    if (cards.length < 2) continue;
    const paragraph = window.shown.node(window.nameOf(id));
    if (!paragraph || isText(paragraph)) continue;
    // Revision numbers are local to a paragraph and Word can reuse them.
    const byNumber = new Map<string, ReviewRevisionPlacement | null>();
    for (const card of cards)
      for (const { id } of card.item.addresses) byNumber.set(id, byNumber.has(id) ? null : card);
    const cardOf = (node: WordElement) => byNumber.get(attributeOf(node, "id") ?? "");
    for (const { author, goes, comes } of suggestionsIn(paragraph)) {
      if (goes.length < 2) continue;
      const pieces = new Set<ReviewRevisionPlacement>();
      for (const node of goes) {
        const card = cardOf(node);
        if (!card || card.author !== author) {
          pieces.clear();
          break;
        }
        pieces.add(card);
      }
      const all = [...pieces];
      // Only the engine's replacement key anchors a reply to the inserted words.
      const pairs = all.filter((card) => card.revisionKind === "replace");
      const pair = pairs[0];
      const command = pair ?? all[0];
      if (!command || all.length < 2 || command.anchorY === null) continue;
      if (pairs.length !== (comes.length ? 1 : 0)) continue;
      if (pair && (pair.text !== textOf(comes) || comes.some((node) => cardOf(node) !== pair)))
        continue;
      if (all.reduce((n, card) => n + card.item.addresses.length, 0) !== goes.length + comes.length)
        continue;
      const text = all.map((card) => (card === pair ? card.replacedText : card.text)).join("");
      if (text !== textOf(goes)) continue;
      for (const card of all) merged.set(card.key, null);
      merged.set(command.key, {
        ...command,
        ...(pair ? { replacedText: text } : { text }),
        isActive: all.some((card) => card.isActive),
        replyIds: all.flatMap((card) => card.replyIds),
      });
    }
  }
  if (!merged.size) return items;
  return items.flatMap((card) => {
    const replacement = merged.get(card.key);
    return replacement === null ? [] : (replacement ?? card);
  });
}
