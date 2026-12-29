import type { OfficeActor, WordParagraph } from "@scientfactory/scient-office";
import { type WordPanel, WordPoint } from "@t3tools/contracts/scientOffice";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { OfficeStore } from "../../../scient/office/OfficeStore.ts";

export const WordContextResult = Schema.Struct({
  documents: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      version: Schema.String,
      saved: Schema.Boolean,
      saveProblem: Schema.optionalKey(Schema.String),
      editors: Schema.Array(
        Schema.Struct({
          visible: Schema.Boolean,
          waitingDrafts: Schema.Int,
          pending: Schema.Boolean,
          selectionStale: Schema.optionalKey(Schema.Boolean),
          selection: Schema.optionalKey(
            Schema.Struct({ from: WordPoint, to: WordPoint, text: Schema.String }),
          ),
        }),
      ),
    }),
  ),
});

// The editor already projected out tracked deletions. Validate the captured text
// against this exact version, and never substitute a search hit in another paragraph.
function checked(panel: WordPanel, version: string, paragraphs: ReadonlyArray<WordParagraph>) {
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
  return text === selection.text ? { ...state, selection: { from, to, text } } : stale;
}

export const wordContext = Effect.fn("ScientOfficeToolkit.context")(function* (
  cwd: string,
  actor: OfficeActor,
  path?: string,
) {
  const store = yield* OfficeStore;
  const open = yield* store.context(cwd, actor, path);
  return {
    documents: open.map(({ path, version, status, editors, paragraphs }) => ({
      path,
      version,
      saved: status.saved,
      ...(status.saveProblem === undefined ? {} : { saveProblem: status.saveProblem }),
      editors: editors.map((panel) => checked(panel, version, paragraphs)),
    })),
  };
});
