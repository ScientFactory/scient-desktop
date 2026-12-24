import type { PreviewTabId } from "@t3tools/contracts/preview";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { AccountSessionFiles } from "../../../scient/accounts/agent/sessionFiles.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import {
  PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS,
  PreviewAutomationBroker,
} from "../../PreviewAutomationBroker.ts";
import { invokePreviewOperation } from "../preview/handlers.ts";
import {
  editDoc,
  nameVersion,
  readDoc,
  readSheet,
  runMenu,
  writeSheet,
  type GooglePage,
} from "./operations.ts";
import { pageCall } from "./pageScripts.ts";
import { GoogleToolError } from "./GoogleToolError.ts";
import { ScientGoogleToolkit } from "./tools.ts";

type PageResult = { readonly ok?: unknown; readonly error?: string } | null;

/** A Google tab as the preview tools see it: every call is checked for the tab's profile access. */
const previewGooglePage = Effect.fn("GoogleTools.page")(function* (
  tabId: PreviewTabId | undefined,
) {
  const context = yield* Effect.context<McpInvocationContext | PreviewAutomationBroker>();
  const invocation = yield* AgentInvocationContext;
  const files = yield* AccountSessionFiles;
  const failed = (error: { readonly message: string }) =>
    new GoogleToolError({ message: error.message });
  // Docs selection spans requests. The server checks the same monotonic clock
  // after any wait for the person, including a short gesture that already ended.
  let scientSelectionSince: number | undefined;
  const page: GooglePage = {
    call: <A>(op: Parameters<typeof pageCall>[0], args?: unknown, timeoutMs?: number) =>
      Clock.currentTimeMillis.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (op === "docFind") scientSelectionSince = performance.now();
          }),
        ),
        Effect.flatMap((now) =>
          invokePreviewOperation<PageResult>(
            "evaluate",
            // Leave time for the browser to return the result before it turns into a job.
            {
              ...(op === "docPaste" || op === "docComment" ? { scientSelectionSince } : {}),
              expression: pageCall(
                op,
                args,
                now + (timeoutMs ?? PREVIEW_AUTOMATION_DEFAULT_TIMEOUT_MS) - 1500,
              ),
            },
            timeoutMs,
            tabId,
          ),
        ),
        Effect.provide(context),
        Effect.mapError(failed),
        Effect.flatMap(({ result }) =>
          result?.error !== undefined
            ? Effect.fail(new GoogleToolError({ message: result.error }))
            : // The page runtime returns each operation's own shape under `ok`.
              Effect.succeed(result?.ok as A),
        ),
      ),
    press: (key) =>
      invokePreviewOperation("press", { key, scientSelectionSince }, undefined, tabId).pipe(
        Effect.provide(context),
        Effect.mapError(failed),
        Effect.asVoid,
      ),
    save: (name, contents) =>
      files.write(invocation.threadId, name, contents).pipe(Effect.mapError(failed)),
  };
  return page;
});

export const ScientGoogleToolkitHandlersLive = ScientGoogleToolkit.toLayer(
  Effect.succeed({
    google_sheet_read: ({ tabId, sheets }) =>
      previewGooglePage(tabId).pipe(Effect.flatMap((page) => readSheet(page, { sheets }))),
    google_sheet_write: ({ tabId, ...input }) =>
      previewGooglePage(tabId).pipe(Effect.flatMap((page) => writeSheet(page, input))),
    google_doc_read: ({ tabId }) => previewGooglePage(tabId).pipe(Effect.flatMap(readDoc)),
    google_doc_edit: ({ tabId, ...input }) =>
      previewGooglePage(tabId).pipe(Effect.flatMap((page) => editDoc(page, input))),
    google_menu: ({ tabId, ...input }) =>
      previewGooglePage(tabId).pipe(Effect.flatMap((page) => runMenu(page, input))),
    google_checkpoint: ({ tabId, name }) =>
      previewGooglePage(tabId).pipe(Effect.flatMap((page) => nameVersion(page, name))),
  }),
);
