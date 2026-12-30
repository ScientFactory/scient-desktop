import { reviewItemKey, revisionItemsOf } from "@docx-editor.dev/core/store";

import type { ServerWindow } from "./serverWindow.ts";
import { paragraphsIn, reviewTargets } from "./word/read.ts";
import type { WordPackage } from "./word/tree.ts";
import { EditRefused } from "./refusal.ts";

export interface AgentReview {
  readonly op: "review";
  readonly paragraph: string;
  readonly revision: string;
  readonly decision: "accept" | "reject";
}

const items = (pkg: WordPackage) => revisionItemsOf(pkg.parts.get(pkg.mainDocumentPart)!);
type Item = ReturnType<typeof items>[number];

/** Locations shift with unrelated edits. The same proposals must still be there. */
function signature({ ranges, replyIds: _replies, text, ...revision }: Item, own: boolean) {
  return JSON.stringify([
    revision,
    own ? null : text,
    ranges.map(({ start, end }) => [start.paragraphId, end.paragraphId]),
  ]);
}

/** Check the engine's completed edit before the room or journal sees any of it. */
export function keepPending(before: WordPackage, after: WordPackage, own: ReadonlySet<string>) {
  checkDecisions(items(before), after, new Set(), own);
}

/** Comments and formatting split a run. Inserting a paragraph can copy its formatting. */
function keepsFormatting(before: Item, after: Item) {
  const coverage = (item: Item, paragraph: string) =>
    item.ranges.reduce(
      (total, { start, end }) =>
        start.paragraphId === paragraph ? total + end.offset - start.offset : total,
      0,
    );
  return (
    before.ranges.every(
      ({ start }) =>
        after.ranges.some((range) => range.start.paragraphId === start.paragraphId) &&
        coverage(after, start.paragraphId) >= coverage(before, start.paragraphId),
    ) &&
    (before.formattingChanges ?? []).every(({ property, value }) =>
      after.formattingChanges?.some(
        (change) => change.property === property && change.value === value,
      ),
    )
  );
}

function checkDecisions(
  pending: ReadonlyArray<Item>,
  after: WordPackage,
  decided: ReadonlySet<Item>,
  own: ReadonlySet<string> = new Set(),
) {
  if (pending.length === 0) return;
  const left = new Map(items(after).map((item) => [item.id, item]));
  for (const item of pending) {
    if (decided.has(item)) continue;
    const now = left.get(item.id);
    const revising =
      item.revisionKind === "insert" && item.addresses.every(({ id }) => own.has(id));
    if (
      now &&
      (item.revisionKind === "format"
        ? keepsFormatting(item, now)
        : signature(item, revising) === signature(now, revising))
    )
      continue;
    throw new EditRefused(
      "pending-suggestion",
      "This would change a pending suggestion. Read it with scient_word_read. Comment on it, or review it first. If reviewable is false, use Review in the editor.",
    );
  }
}

/** The server's window handles the other half of the replacement just as the page does. */
export function reviewSuggestion(view: ServerWindow, edit: AgentReview) {
  const paragraph = paragraphsIn(view.pkg).find(({ id }) => id === edit.paragraph);
  const revision = paragraph?.revisions.find(({ id }) => id === edit.revision);
  if (!revision || paragraph?.story !== "body")
    throw new EditRefused(
      "not-there",
      "This suggestion is not available here. Read the paragraph again with scient_word_read.",
    );
  if (!revision.reviewable)
    throw new EditRefused(
      "pending-suggestion",
      "This suggestion cannot be decided separately. Review it in the document.",
    );
  const before = view.pkg;
  const pending = items(before);
  const { wordIds, original, proposed, start } = revision;
  const chosen = reviewTargets(pending, paragraph.nodeId, paragraph.revisions, revision);
  // A review key includes the engine's local node id. A suggestion created in
  // this session can have a different id in the room, where we check decisions.
  const local = reviewTargets(
    items(view.window.copy()),
    view.window.localOf(paragraph.nodeId),
    paragraph.revisions,
    revision,
  );
  const first = local[0];
  if (!first || local.length !== chosen.length)
    throw new EditRefused(
      "pending-suggestion",
      "This suggestion cannot be decided separately. Review it in the document.",
    );
  const changes = view.edit("decide", () => {
    const key = reviewItemKey(first);
    view.run([
      edit.decision === "accept"
        ? { op: "acceptAllRevisions", key }
        : { op: "rejectAllRevisions", key },
    ]);
  });
  checkDecisions(pending, view.pkg, new Set(chosen));
  const expected =
    edit.decision === "accept"
      ? paragraph.text
      : paragraph.text.slice(0, start) + original + paragraph.text.slice(start + proposed.length);
  const now = paragraphsIn(view.pkg).find(({ id }) => id === paragraph.id);
  if (
    now?.text !== expected ||
    now.revisions.length !== paragraph.revisions.length - 1 ||
    now.revisions.some((item) => item.reviewable && item.wordIds.some((id) => wordIds.includes(id)))
  )
    throw new EditRefused(
      "pending-suggestion",
      "This suggestion cannot be decided separately. Review it in the document.",
    );
  return changes;
}
