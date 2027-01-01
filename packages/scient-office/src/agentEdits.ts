import type { AgentReview } from "./agentReview.ts";
import type { OfficeStep } from "./merge.ts";
import { textHunks } from "./merge.ts";
import { type OfficeChange, type OfficeEditor, refuseOverlaps } from "./officeDocument.ts";
import { OBJECT, paragraphContent, textAndReview, type WordParagraph } from "./word/read.ts";
import { EditRefused } from "./refusal.ts";

export interface OfficeAgentEditOptions {
  readonly author: string;
  readonly suggest?: boolean;
  /** Also check these previously read paragraphs, even when the command leaves them alone. */
  readonly dependsOn?: ReadonlyArray<string>;
}

interface Point {
  readonly paragraph: string;
  readonly offset: number;
}
export interface SelectedText {
  readonly from: Point;
  readonly to: Point;
  readonly text: string;
  /** The original editor boundaries, independent of the agent's view of the paragraph. */
  readonly model?: readonly [number, number];
}

/** Insertions occupy their visible ranges. A struck passage occupies only a
 * point, even when somebody struck it inside an insertion. */
function overlapsSuggestion(
  p: WordParagraph,
  from: number,
  to: number,
  operation: "selection" | "format",
) {
  return (
    p.insertions.some(({ start, end }) => start < to && end > from) ||
    p.revisions.some(
      ({ kind, start, proposed }) =>
        kind !== "format" &&
        kind !== "insert" &&
        (kind !== "paragraphMark" || operation === "selection") &&
        start < to &&
        (kind === "moveTo" ? start + proposed.length : start) > from,
    )
  );
}

/** A visible quote can include fields, pending suggestions or parts of a number. */
export function canReplaceSelection(p: WordParagraph, { from, to, text, model }: SelectedText) {
  return (
    p.story === "body" &&
    p.id === from.paragraph &&
    p.id === to.paragraph &&
    from.offset >= 0 &&
    from.offset < to.offset &&
    to.offset <= p.text.length &&
    // Matching text alone could authorize the other copy after a field or hidden run.
    model !== undefined &&
    p.offsets[from.offset] === model[0] &&
    p.offsets[to.offset - 1]! + 1 === model[1] &&
    text === p.text.slice(from.offset, to.offset) &&
    !/\p{Surrogate}/u.test(text) &&
    !text.includes(OBJECT) &&
    ![...p.within.keys()].some((offset) => from.offset <= offset && offset <= to.offset) &&
    numberAcross(p.text, from.offset) === null &&
    numberAcross(p.text, to.offset) === null &&
    !overlapsSuggestion(p, from.offset, to.offset, "selection")
  );
}

// Change only differing words, so formatting and cursors beside them stay in place.
function replaceAt(paragraph: string, start: number, old: string, replacement: string) {
  return textHunks(old, replacement).map((hunk): OfficeStep => ({
    op: "replace",
    paragraph,
    start: start + hunk.start,
    end: start + hunk.end,
    text: hunk.text,
  }));
}

/** A verified selection is its own read. It never authorizes a search or a larger edit. */
export function applySelectionEdit(
  editor: OfficeEditor,
  selection: SelectedText,
  replacement: string,
) {
  const { from, to, text } = selection;
  const [p, other] = editor.read().filter(({ id }) => id === from.paragraph);
  if (!p || other || !canReplaceSelection(p, selection))
    throw new EditRefused(
      "selection",
      "This request made no new edit. The selected text cannot be replaced here.",
    );
  if (replacement === text) return { edit: null, changed: [] };
  if (/[\r\n\uFFFC\p{Surrogate}]/u.test(replacement))
    throw new EditRefused(
      "characters",
      "This request made no new edit. Use plain text within one paragraph.",
    );
  const expected = p.text.slice(0, from.offset) + replacement + p.text.slice(to.offset);
  const edit = editor.edit(replaceAt(p.id, from.offset, text, replacement), {
    author: "Scient agent",
    expectedText: { paragraph: p.id, text: expected },
  });
  return { edit, changed: editor.read().filter(({ id }) => id === p.id) };
}

/** What an agent may ask for. Paragraph IDs come from a read. */
export type OfficeAgentEdit =
  | AgentReview
  | Extract<OfficeChange, { op: "replyComment" | "resolveComment" }>
  | { readonly op: "setStyle"; readonly paragraph: string; readonly style: string }
  | {
      readonly op: "insertBlocks";
      readonly paragraph: string;
      readonly at: "before" | "after";
      readonly blocks: ReadonlyArray<
        | { readonly kind: "paragraph"; readonly text: string; readonly style?: string | undefined }
        | { readonly kind: "table"; readonly rows: ReadonlyArray<ReadonlyArray<string>> }
      >;
    }
  | {
      readonly op: "replace";
      readonly occurrence?: number | undefined;
      readonly paragraph: string;
      readonly old: string;
      readonly new: string;
    }
  | (({ readonly after: string } | { readonly before: string }) & {
      readonly op: "insert";
      readonly text: ReadonlyArray<string>;
      readonly style?: string | undefined;
    })
  | { readonly op: "delete"; readonly paragraph: string }
  | {
      readonly op: "format";
      readonly occurrence?: number | undefined;
      readonly paragraph: string;
      readonly text: string;
      readonly bold?: boolean | undefined;
      readonly italic?: boolean | undefined;
      readonly underline?: boolean | undefined;
    }
  | {
      readonly op: "comment";
      readonly occurrence?: number | undefined;
      readonly paragraph: string;
      readonly text: string;
      readonly comment: string;
    };

/**
 * Applies all of an agent's edits or none. With `suggest`, text changes become tracked changes.
 * `seen` holds textAndReview for each paragraph the agent read. If any named paragraph
 * changed since then, the agent must read it again.
 */
export function applyAgentEdits(
  editor: OfficeEditor,
  edits: ReadonlyArray<OfficeAgentEdit>,
  options: OfficeAgentEditOptions,
  seen: ReadonlyMap<string, string>,
): { readonly edit: string | null; readonly changed: WordParagraph[] } {
  const paragraphs = new Map(editor.read().map((p) => [p.id, p]));
  const targets = new Set(
    edits.map((edit) =>
      edit.op === "insert" ? ("after" in edit ? edit.after : edit.before) : edit.paragraph,
    ),
  );
  const paragraphOf = (id: string) => {
    const paragraph = paragraphs.get(id);
    if (paragraph === undefined)
      throw new EditRefused("not-there", `Paragraph ${id} is not in the document. Read it again.`);
    if (targets.has(id) && paragraph.story !== "body")
      throw new EditRefused(
        "read-only-part",
        `Paragraph ${id} is in ${paragraph.story}. The live agent tools can only edit the document body.`,
      );
    return paragraph;
  };
  // Read-only parts can supply evidence for a change in the body.
  const required = new Set([...targets, ...(options.dependsOn ?? [])]);
  const stale = [...required].flatMap((id) => {
    const [now, had] = [paragraphOf(id), seen.get(id)];
    if (had === textAndReview(now)) return [];
    return [
      had === undefined
        ? `Paragraph ${id} was not read yet. It reads: ${now.text}`
        : `Paragraph ${id} was changed since you read it, and now reads: ${now.text}`,
    ];
  });
  if (stale.length > 0)
    throw new EditRefused(
      "stale",
      `Nothing was changed. ${stale.join("\n")}\nReread with scient_word_read and recheck any claims against the latest text before retrying.`,
    );
  const find = (id: string, quote: string, occurrence?: number) => {
    const { text } = paragraphOf(id);
    if (occurrence !== undefined && (!Number.isSafeInteger(occurrence) || occurrence < 1 || !quote))
      throw new EditRefused("invalid", "Choose a positive occurrence of a nonempty quote.");
    let start = text.indexOf(quote);
    for (let n = 1; n < (occurrence ?? 1) && start >= 0; n++)
      start = text.indexOf(quote, start + quote.length);
    if (start < 0) throw new EditRefused("quote-missing", `Paragraph ${id} now reads: ${text}`);
    if (occurrence === undefined && quote !== text && text.includes(quote, start + 1))
      throw new EditRefused(
        "quote-ambiguous",
        `"${quote}" occurs more than once in paragraph ${id}. Quote more of it.`,
      );
    const end = start + quote.length;
    const cut = numberAcross(text, start) ?? numberAcross(text, end);
    if (cut !== null)
      throw new EditRefused(
        "quote-cut",
        `"${quote}" is only a part of ${cut} in paragraph ${id}. Quote all of it.`,
      );
    return { paragraph: id, start, end };
  };
  // Two replacements by all they quote, not only by the words that change.
  refuseOverlaps(
    edits.flatMap((edit) =>
      edit.op === "replace"
        ? [{ op: edit.op, ...find(edit.paragraph, edit.old, edit.occurrence) }]
        : [],
    ),
  );
  const review = edits.find((edit) => edit.op === "review");
  const changes = edits.flatMap((edit): OfficeChange[] => {
    switch (edit.op) {
      case "review":
        if (edits.length !== 1 || options.suggest)
          throw new EditRefused(
            "invalid",
            "Accept or reject one suggestion in a separate command without suggest.",
          );
        return [];
      case "replace": {
        const at = find(edit.paragraph, edit.old, edit.occurrence);
        return replaceAt(at.paragraph, at.start, edit.old, edit.new);
      }
      case "insert":
        return [
          {
            op: "insert",
            paragraph: "after" in edit ? edit.after : edit.before,
            at: "after" in edit ? "after" : "before",
            text: edit.text,
            style: edit.style,
          },
        ];
      case "setStyle":
        return [{ op: "style", paragraph: edit.paragraph, style: edit.style }];
      case "replyComment":
      case "resolveComment":
        if (
          !paragraphOf(edit.paragraph).comments?.some(
            (entry) => entry.id === edit.commentId && entry.parentId === undefined,
          )
        )
          throw new EditRefused(
            "not-there",
            "Read the paragraph again and use the root comment ID of its thread.",
          );
        return [edit];
      case "insertBlocks": {
        const { paragraph, at, blocks } = edit;
        if (!blocks.length) throw new EditRefused("invalid", "Provide at least one block.");
        const batch: OfficeChange[] = [];
        let group: { style?: string | undefined; text: string[] } | undefined;
        for (const block of blocks) {
          if (block.kind === "table") {
            if (options.suggest || paragraphOf(paragraph).cell)
              throw new EditRefused(
                "table",
                "Insert a table outside other tables, without suggest.",
              );
            group = undefined;
            batch.push({ op: "table", paragraph, at, rows: block.rows });
          } else {
            if (!group || group.style !== block.style) {
              group = { style: block.style, text: [] };
              batch.push({ op: "insert", paragraph, at, ...group });
            }
            group.text.push(block.text);
          }
        }
        return batch;
      }
      case "delete":
        return [{ op: "delete", paragraph: edit.paragraph }];
      case "format": {
        const { bold, italic, underline } = edit;
        const at = find(edit.paragraph, edit.text, edit.occurrence);
        if (overlapsSuggestion(paragraphOf(edit.paragraph), at.start, at.end, "format"))
          throw new EditRefused(
            "pending-suggestion",
            "Accept or reject the pending suggestion before formatting it, or comment on it.",
          );
        return [{ op: "format", ...at, bold, italic, underline }];
      }
      case "comment":
        return [
          {
            op: "comment",
            ...find(edit.paragraph, edit.text, edit.occurrence),
            comment: edit.comment,
          },
        ];
    }
  });
  const { author, suggest } = options;
  const edit = review
    ? editor.review(review)
    : editor.edit(changes, { author, ...(suggest && { suggest }) });
  return {
    edit,
    changed: editor.read().filter((p) => {
      const before = paragraphs.get(p.id);
      return before === undefined || paragraphContent(before) !== paragraphContent(p);
    }),
  };
}

/** The number this place is in the middle of: whoever quotes `10` does not mean a part of `100`. */
function numberAcross(text: string, at: number): string | null {
  for (const { 0: number, index } of text.matchAll(/\d+(?:[.,]\d+)*/gu))
    if (index < at && at < index + number.length) return number;
  return null;
}
