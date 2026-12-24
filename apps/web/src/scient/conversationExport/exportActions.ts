import type { DesktopAssetCopyResult } from "@t3tools/contracts/ipc";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientConversationExportFile } from "@t3tools/contracts/scientConversationExport";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { getMessages, msg } from "gt-react";

import { toastManager } from "../../components/ui/toast";
import type { MessageResolver } from "../../i18n/messages";
import { namedClipboardTarget, writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../../localApi";
import { exportConversation, exportFileUrl } from "./client";
import { copyMarkdownRequest } from "./exportDialog.logic";

export function exportErrorMessage(error: unknown, resolve: MessageResolver): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : resolve(msg("The conversation could not be exported."));
}

export function localTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * Saves a produced export with the same path every document uses: the native
 * Save Copy dialog on desktop, a download in the browser.
 */
export async function saveConversationExport(
  environmentId: EnvironmentId,
  file: ScientConversationExportFile,
): Promise<DesktopAssetCopyResult> {
  const url = exportFileUrl(environmentId, file.relativeUrl);
  if (url === null) return { _tag: "failed", reason: "source-unavailable" };
  return ensureLocalApi().documents.saveAssetCopy({ url, suggestedFileName: file.fileName });
}

/**
 * Copy ▸ Conversation as Markdown: copies the whole conversation as text-only
 * Markdown and reports the outcome in a toast.
 */
export async function copyConversationMarkdown(threadRef: ScopedThreadRef): Promise<void> {
  const m = await getMessages();
  try {
    const result = await exportConversation(
      threadRef.environmentId,
      copyMarkdownRequest(threadRef.threadId, localTimeZone()),
    );
    const copied = await writeTextToClipboard(
      result.text ?? "",
      namedClipboardTarget("conversation Markdown"),
    );
    if (!copied) throw new Error(m(msg("The conversation has nothing to copy yet.")));
    toastManager.add(
      result.warnings.length > 0
        ? {
            type: "warning",
            title: m(msg("Markdown copied with notes")),
            description: result.warnings.map((warning) => warning.message).join("\n"),
          }
        : { type: "success", title: m(msg("Markdown copied")) },
    );
  } catch (cause) {
    toastManager.add({
      type: "error",
      title: m(msg("Could not copy the conversation")),
      description: exportErrorMessage(cause, m),
    });
  }
}

const SAVE_FAILURE_MESSAGES: Record<
  Extract<DesktopAssetCopyResult, { _tag: "failed" }>["reason"],
  string
> = {
  "dialog-failed": msg("The save dialog could not be opened."),
  "network-failed": msg("The export could not be downloaded from the server."),
  "source-changed": msg("The export changed while it was being saved. Export again."),
  "source-unavailable": msg("The export is no longer available. Export again."),
  "write-failed": msg("The file could not be written."),
};

export function saveFailureMessage(
  result: Extract<DesktopAssetCopyResult, { _tag: "failed" }>,
  resolve: MessageResolver,
): string {
  return resolve(SAVE_FAILURE_MESSAGES[result.reason]);
}
