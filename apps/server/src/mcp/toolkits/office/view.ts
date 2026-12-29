import {
  wordSnapshotBytes,
  type OfficeAgentEdit,
  type WordParagraph,
} from "@scientfactory/scient-office";
import { WordPageResult, type WordPageRequest } from "@t3tools/contracts/scientDocumentHost";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DocumentHostBroker } from "../../../scient/documents/DocumentHostBroker.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { OfficeStore } from "../../../scient/office/OfficeStore.ts";
import { ScientOfficeToolError } from "./tools.ts";

const error = (message: string) => new ScientOfficeToolError({ message });
const decode = Schema.decodeUnknownEffect(WordPageResult);

// Cache a single response per live document, even when undo retains old packages. A different version,
// projection or target must not reuse the previous page.
const rendered = new WeakMap<object, { key: readonly unknown[]; result: WordPageResult }>();

export const viewWord = Effect.fn("ScientOfficeToolkit.view")(function* (
  cwd: string,
  input: {
    readonly path: string;
    readonly version?: string;
    readonly pages?: readonly number[];
    readonly around?: string;
    readonly mode?: WordPageRequest["mode"];
    readonly layoutOnly?: boolean;
  },
) {
  const started = performance.now();
  if (input.pages && input.around) return yield* error("Choose pages or around, not both.");
  const store = yield* OfficeStore;
  const invocation = yield* AgentInvocationContext;
  const address = { cwd, path: input.path };
  const snapshot = () =>
    store.snapshot(address, invocation.threadId).pipe(Effect.mapError((e) => error(e.message)));
  const { pkg, version, status, cacheOwner, pending } = yield* snapshot();
  const busy = () =>
    error(
      "Typing is still being synchronized. Wait for the current text before inspecting the page.",
    );
  if (pending) return yield* busy();
  const stale = () =>
    error("The Word draft changed. Read the current version and inspect it again.");
  if (input.version !== undefined && input.version !== version) return yield* stale();
  const query = {
    mode: input.mode ?? "proposed",
    layoutOnly: input.layoutOnly ?? false,
    ...(input.pages && { pages: input.pages }),
    ...(input.around && { around: input.around }),
  };
  const key = [invocation.threadId, version, query.mode, query.around, query.pages?.join(",")];
  const last = rendered.get(cacheOwner);
  const cached =
    last !== undefined &&
    (query.layoutOnly || last.result.images.length > 0) &&
    last.key.every((value, index) => value === key[index]);
  let result: WordPageResult;
  let state = status;
  if (cached) result = query.layoutOnly ? { ...last.result, images: [] } : last.result;
  else {
    const broker = yield* DocumentHostBroker;
    const bytes = yield* Effect.try({
      try: () => Buffer.from(wordSnapshotBytes(pkg)).toString("base64"),
      catch: () => error("Could not capture the current Word draft."),
    });
    const raw = yield* broker
      .invoke({
        scope: invocation,
        operation: "documentWordView",
        input: { ...query, bytes },
        timeoutMs: 30_000,
      })
      .pipe(
        Effect.mapError((e) =>
          error(
            e._tag === "PreviewAutomationNoAvailableHostError" ||
              e._tag === "PreviewAutomationUnsupportedClientError"
              ? "Open this project in the current Scient desktop app to inspect Word pages."
              : e.message,
          ),
        ),
      );
    result = yield* decode(raw).pipe(
      Effect.mapError(() => error("The desktop returned an invalid Word page.")),
    );
    const pages = result.pages.map((p) => p.page);
    if (
      !pages.length ||
      pages.length > 4 ||
      new Set(pages).size !== pages.length ||
      result.pages.some((p) => p.width <= 0 || p.height <= 0) ||
      pages.some((n) => n < 1 || n > result.pageCount) ||
      result.images.length !== (query.layoutOnly ? 0 : pages.length) ||
      (!query.around && pages.join(",") !== [...new Set(query.pages ?? [1])].join(",")) ||
      result.images.some((image, index) => {
        const header = Buffer.from(image.data.slice(0, 32), "base64");
        const page = result.pages[index]!;
        return (
          header.length !== 24 ||
          header.readBigUInt64BE(0) !== 0x89504e470d0a1a0an ||
          header.readUInt32BE(16) !== page.width ||
          header.readUInt32BE(20) !== page.height
        );
      })
    )
      return yield* error("The requested Word pages were not returned.");
    const current = yield* snapshot();
    if (current.pending) return yield* busy();
    if (current.version !== version || current.pkg !== pkg) return yield* stale();
    if (result.images.reduce((sum, i) => sum + i.data.length, 0) <= 8 * 1024 * 1024)
      rendered.set(cacheOwner, { key, result });
    state = current.status;
  }
  return {
    ...result,
    version,
    mode: query.mode,
    cached,
    elapsedMs: Math.round(performance.now() - started),
    saved: state.saved,
    ...(state.saveProblem && { saveProblem: state.saveProblem }),
  };
});

// This is a hint, never an automatic renderer round-trip on the write path.
export function inspectionHint(
  edits: readonly OfficeAgentEdit[],
  changed: readonly WordParagraph[],
) {
  for (const edit of edits) {
    const id =
      edit.op === "insert" ? ("before" in edit ? edit.before : edit.after) : edit.paragraph;
    const target = changed.find((p) => p.id === id);
    switch (edit.op) {
      case "insertBlocks":
      case "insert":
        return {
          reason: "Check the inserted content",
          around: changed.find((p) => p.id !== id)?.id ?? id,
        };
      case "delete":
        return { reason: "Check pagination near the deletion" };
      case "format":
      case "setStyle":
        return { reason: "Formatting changed", around: id };
      case "review":
      case "replace":
        if (target?.cell) return { reason: "Check table fit", around: id };
        if (target?.headingLevel) return { reason: "Check heading placement", around: id };
        if (edit.op === "review" && edit.decision === "accept") break;
        if (
          /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(
            (target?.text ?? "") + (edit.op === "replace" ? edit.old + edit.new : ""),
          )
        )
          return { reason: "Check direction and punctuation", around: id };
        if (
          edit.op === "review" ||
          Math.abs(edit.new.length - edit.old.length) >= 40 ||
          edits.length >= 10
        )
          return { reason: "Check wrapping and pagination", around: id };
        break;
    }
  }
  return undefined;
}
