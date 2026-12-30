import type { OfficeAgentEdit, WordParagraph } from "@scientfactory/scient-office";
import type { OfficeStatus } from "@t3tools/contracts/scientOffice";
import * as Effect from "effect/Effect";

import { OfficeStore } from "../../../scient/office/OfficeStore.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { consumeAgentWorkspace } from "../../../scient/operations/AgentWorkspaceScope.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { wordContext } from "./context.ts";
import { viewWord, inspectionHint } from "./view.ts";
import { ScientOfficeToolError, ScientOfficeToolkit } from "./tools.ts";

/** A copy another program wrote anew can differ in hundreds of places. */
const MOST_NOT_ADDED = 50;

const failed = Effect.mapError(
  (error: { readonly message: string }) => new ScientOfficeToolError({ message: error.message }),
);
const selectionError = (message: string) =>
  new ScientOfficeToolError({
    message: `${message} If the handle expired, check scient_word_context. Retry only for the same range and version using selection.handle and new. Never fall back to search or a paragraph rewrite.`,
  });
const statusFields = ({ saved, saveProblem }: Pick<OfficeStatus, "saved" | "saveProblem">) => ({
  saved,
  ...(saveProblem === undefined ? {} : { saveProblem }),
});
const doneFields = ({
  result,
  version,
  isRepeated,
  superseded,
  status,
}: Effect.Success<ReturnType<OfficeStore["Service"]["edit"]>>) => ({
  version,
  changed: shown(result.changed),
  ...(isRepeated ? { repeated: true } : {}),
  ...(superseded.length === 0 ? {} : { superseded }),
  ...statusFields(status),
});
const shown = (paragraphs: ReadonlyArray<WordParagraph>) =>
  paragraphs.map(
    ({ id, text, style, revisions, story, headingLevel, section, cell, comments }) => ({
      ...(headingLevel !== undefined && { headingLevel }),
      ...(section && { section }),
      ...(cell && { cell }),
      ...(comments?.length && { comments }),
      id,
      text,
      style,
      ...(story !== "body" && { readOnlyPart: story }),
      ...(revisions.length > 0 && { revisions }),
    }),
  );
// Keep the text literal and the row bound to its own ID, even for tabs, newlines and RTL.
function compactRow({ id, text, style, ...metadata }: ReturnType<typeof shown>[number]) {
  const details = style === "Normal" ? metadata : { ...metadata, style };
  return Object.keys(details).length ? ([id, text, details] as const) : ([id, text] as const);
}
const scope = Effect.gen(function* () {
  const { binding, scopeRevision } = yield* consumeAgentWorkspace().pipe(failed);
  const { threadId } = yield* AgentInvocationContext;
  return {
    cwd: binding.canonicalRoot,
    actor: `agent:${threadId}`,
    bindingId: binding.bindingId,
    authorityGeneration: binding.authorityGeneration,
    scopeRevision,
  };
});

/** The person can turn Word editing off for this machine. Reading and inspecting stay. */
const editingAllowed = Effect.gen(function* () {
  const { wordEditingEnabled } = yield* (yield* ServerSettingsService).getSettings.pipe(failed);
  if (!wordEditingEnabled)
    return yield* new ScientOfficeToolError({
      message:
        "This request changed nothing. Word editing is turned off on this machine in Settings → Labs → Word editing. Tell the user, who can turn it on. If you sent it before and got no answer, read the document: the earlier request may have been done.",
    });
});

export const ScientOfficeToolkitHandlersLive = ScientOfficeToolkit.toLayer({
  scient_word_view: Effect.fn("ScientOfficeToolkit.inspect")(function* (input) {
    const { cwd } = yield* scope;
    return yield* viewWord(cwd, input);
  }),
  scient_word_context: Effect.fn("ScientOfficeToolkit.openDocuments")(function* (input) {
    return yield* wordContext(yield* scope, input.path).pipe(failed);
  }),
  scient_word_read: Effect.fn("ScientOfficeToolkit.read")(function* (input) {
    const store = yield* OfficeStore;
    const { cwd, actor } = yield* scope;
    const phrases = typeof input.query === "string" ? [input.query] : input.query;
    const queries = phrases?.map((q) => q.toLowerCase());
    const ids = input.ids && new Set(input.ids);
    const matches = (text: string) => {
      const lower = text.toLowerCase();
      return queries?.some((query) => lower.includes(query));
    };
    if (input.around && input.offset !== undefined)
      return yield* new ScientOfficeToolError({ message: "Choose around or offset, not both." });
    let offset = input.offset ?? 0;
    const limit = input.limit ?? (input.around ? 5 : 200);
    let total = 0;
    const { paragraphs, status, notAdded, version } = yield* store
      .read({ cwd, path: input.path }, actor, (all) => {
        const found = all.filter((p) => {
          if (ids && !ids.has(p.id)) return false;
          if (input.section && p.section !== input.section && p.id !== input.section) return false;
          if (input.table && p.cell?.table !== input.table) return false;
          switch (input.view) {
            case "tables":
              if (!p.cell) return false;
              break;
            case "outline":
              if (p.headingLevel === undefined) return false;
              break;
            case "comments":
              if (!p.comments?.length) return false;
              break;
            case "changes":
              if (!p.revisions.length) return false;
              break;
          }
          return !queries || matches(p.text) || p.comments?.some((c) => matches(c.text));
        });
        total = found.length;
        if (input.around) {
          const index = found.findIndex((p) => p.id === input.around);
          if (index < 0)
            throw new Error(
              "Paragraph not found with these filters. Read the current draft again.",
            );
          offset = Math.max(0, index - Math.floor(limit / 2));
        }
        return found.slice(offset, offset + limit);
      })
      .pipe(failed);
    const rows = shown(paragraphs);
    return {
      paragraphs: input.compact ? rows.map(compactRow) : rows,
      total,
      version,
      offset,
      truncated: offset > 0 || offset + paragraphs.length < total,
      ...(notAdded.length === 0
        ? {}
        : {
            notAdded: notAdded
              .slice(-MOST_NOT_ADDED)
              .map(({ kind, paraId, base, mine, theirs }) => ({
                kind,
                ...(paraId === undefined ? {} : { paragraph: paraId }),
                before: base,
                now: mine,
                theirs,
              })),
          }),
      ...statusFields(status),
    };
  }),
  scient_word_edit: Effect.fn("ScientOfficeToolkit.edit")(function* (input) {
    yield* editingAllowed;
    const store = yield* OfficeStore;
    const current = yield* scope;
    const { cwd, actor } = current;
    const { paragraph, old, new: replacement, occurrence } = input;
    if (input.selection !== undefined) {
      if (
        replacement === undefined ||
        Object.keys(input).some((key) => key !== "selection" && key !== "new" && key !== "path")
      )
        return yield* selectionError(
          "This request made no new edit. A selection needs new and cannot be mixed with other edits or options.",
        );
      const done = yield* store
        .replaceSelection(current, input.selection, replacement, input.path)
        .pipe(Effect.mapError(({ message }) => selectionError(message)));
      const { edit } = done.result;
      return { path: done.path, ...(edit === null ? {} : { edit }), ...doneFields(done) };
    }
    if (input.path === undefined)
      return yield* new ScientOfficeToolError({
        message: "Supply the project-relative path. For selected text send only selection and new.",
      });
    // Expand before the native request is keyed. Retries, suggested edits, stale
    // checks and undo then follow exactly the ordinary single-batch path.
    const edits: OfficeAgentEdit[] = [];
    if (input.edits === undefined) {
      if (paragraph === undefined || old === undefined || replacement === undefined)
        return yield* new ScientOfficeToolError({
          message: "Supply paragraph, old and new for one replacement, or an edits array.",
        });
      edits.push({
        op: "replace",
        paragraph,
        old,
        new: replacement,
        ...(occurrence !== undefined && { occurrence }),
      });
    } else if (
      paragraph !== undefined ||
      old !== undefined ||
      replacement !== undefined ||
      occurrence !== undefined
    )
      return yield* new ScientOfficeToolError({
        message:
          "Use either a single replacement or edits. In a batch, put paragraph, old, new and occurrence on each replacement. Keep dependsOn and suggest at the top level.",
      });
    for (const item of input.edits ?? []) {
      if (item.op === "insert") {
        const { before, after, ...insert } = item;
        if (before !== undefined && after === undefined) edits.push({ ...insert, before });
        else if (after !== undefined && before === undefined) edits.push({ ...insert, after });
        else
          return yield* new ScientOfficeToolError({
            message: "Choose before or after for an insertion.",
          });
      } else if (item.op === "replaceAcross") {
        const { paragraphs, old, new: replacement, occurrence } = item;
        if (new Set(paragraphs).size !== paragraphs.length)
          return yield* new ScientOfficeToolError({
            message: "Use each paragraph ID only once in replaceAcross.",
          });
        for (const paragraph of paragraphs)
          edits.push({
            op: "replace",
            paragraph,
            old,
            new: replacement,
            ...(occurrence !== undefined && { occurrence }),
          });
      } else edits.push(item);
      if (edits.length > 100)
        return yield* new ScientOfficeToolError({
          message: "Limit the batch to 100 edits including each replaceAcross paragraph.",
        });
    }
    const done = yield* store
      .edit({ cwd, path: input.path }, actor, edits, {
        author: "Scient agent",
        ...(input.dependsOn !== undefined && { dependsOn: input.dependsOn }),
        ...(input.suggest === undefined ? {} : { suggest: input.suggest }),
      })
      .pipe(failed);
    const { edit } = done.result;
    const inspect =
      edit && !done.isRepeated && !done.superseded.length
        ? inspectionHint(edits, done.result.changed)
        : undefined;
    return { ...(inspect && { inspect }), ...(edit === null ? {} : { edit }), ...doneFields(done) };
  }),
  scient_word_undo: Effect.fn("ScientOfficeToolkit.undo")(function* (input) {
    yield* editingAllowed;
    const store = yield* OfficeStore;
    const { cwd, actor } = yield* scope;
    return doneFields(yield* store.undo({ cwd, path: input.path }, actor, input.edit).pipe(failed));
  }),
});
