import { canReplaceSelection, type WordParagraph } from "@scientfactory/scient-office";
import type { WordPanel } from "@t3tools/contracts/scientOffice";

// The editor already projected out tracked deletions. Validate the captured text
// against this exact version, and never substitute a search hit in another paragraph.
export function checkedPanel(
  panel: WordPanel,
  version: string,
  paragraphs: ReadonlyArray<WordParagraph>,
  bind?: () => string,
) {
  const { visible, waitingDrafts, pending, selection } = panel;
  const state = { visible, waitingDrafts, pending };
  if (!visible || !selection) return state;
  const stale = { ...state, selectionStale: true };
  if (pending || selection.version !== version || !selection.text.trim()) return stale;
  const { from, to } = selection;
  const a = paragraphs.findIndex((p) => p.id === from.paragraph);
  const b = paragraphs.findIndex((p) => p.id === to.paragraph);
  if (
    a < 0 ||
    b < a ||
    (a === b && from.offset >= to.offset) ||
    a !== paragraphs.findLastIndex((p) => p.id === from.paragraph) ||
    b !== paragraphs.findLastIndex((p) => p.id === to.paragraph) ||
    from.offset > paragraphs[a]!.text.length ||
    to.offset > paragraphs[b]!.text.length
  )
    return stale;
  const span = paragraphs.slice(a, b + 1);
  if (span.some((p) => p.story !== "body")) return stale;
  const text = span
    .map((p, i) =>
      p.text.slice(i === 0 ? from.offset : 0, i === span.length - 1 ? to.offset : undefined),
    )
    .join("\n");
  if (text !== selection.text) return stale;
  const handle =
    bind && !waitingDrafts && a === b && canReplaceSelection(span[0]!, selection)
      ? bind()
      : undefined;
  return { ...state, selection: { from, to, text, ...(handle && { handle }) } };
}
