import { beginUiWork } from "../analytics/work";
import { exportFileName } from "@scientfactory/conversation";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { DesktopAssetCopyResult } from "@t3tools/contracts/ipc";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ScientDocumentCaptureId,
  ScientDocumentPdfPublished,
} from "@t3tools/contracts/scientDocumentExport";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import type { useNavigate } from "@tanstack/react-router";
import { getMessages, msg } from "gt-react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import type { MessageResolver } from "~/i18n/messages";
import { ensureLocalApi } from "~/localApi";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { assetEnvironment } from "~/state/assets";
import { scientDocumentPdfEnvironment } from "~/state/scientDocumentPdf";
import { readPreparedConnection } from "~/state/session";

import { saveFailureMessage } from "../conversationExport/exportActions";
import { pdfSourceAssetResource } from "../pdf/pdfSource";
import { scientGeneratedPdfSurface } from "../rightPanel/surfaces";
import { summarizeDocumentWarnings } from "./markdownPdfExport";
import { showInOwningThread } from "./showInOwningThread";

/**
 * Delivering a published document PDF the way every export is delivered: the
 * native Save dialog on desktop, a download in a browser. The PDF stays in
 * Scient's generated-document store, so the notice can offer to open it in
 * the reader.
 */

export type DocumentPdfDelivery =
  | { readonly _tag: "cancelled" }
  | {
      readonly _tag: "delivered";
      /** "Export saved" or "Download started", as for every other format. */
      readonly title: string;
      /** Which of the two; picks the notice title when the export has notes. */
      readonly outcome?: "saved" | "download-started";
      /** The saved path, or the downloaded file's name. */
      readonly description: string;
    };

export interface DocumentPdfDeliveryDependencies {
  readonly saveCopy: (
    published: ScientDocumentPdfPublished,
    suggestedFileName: string,
  ) => Promise<DesktopAssetCopyResult>;
}

/** The name the Save dialog suggests for a conversation's PDF, as for its other formats. */
export function conversationPdfFileName(title: string): string {
  return exportFileName(title, ".pdf");
}

/** The name the Save dialog suggests for a project file's PDF: the file's own name. */
export function markdownPdfFileName(relativePath: string): string {
  const name = relativePath.split(/[\\/]/u).at(-1) ?? "";
  return exportFileName(name.replace(/\.(?:md|markdown)$/iu, ""), ".pdf");
}

/** Saves a published PDF under `suggestedFileName`; a failure throws its readable message. */
export async function deliverDocumentPdf(
  dependencies: DocumentPdfDeliveryDependencies,
  published: ScientDocumentPdfPublished,
  suggestedFileName: string,
): Promise<DocumentPdfDelivery> {
  const saved = await dependencies.saveCopy(published, suggestedFileName);
  const m = await getMessages();
  switch (saved._tag) {
    case "cancelled":
      return { _tag: "cancelled" };
    case "failed":
      throw new Error(saveFailureMessage(saved, m));
    case "saved":
      return {
        _tag: "delivered",
        title: m(msg("Export saved")),
        outcome: "saved",
        description: saved.path,
      };
    case "download-started":
      return {
        _tag: "delivered",
        title: m(msg("Download started")),
        outcome: "download-started",
        description: suggestedFileName,
      };
  }
}

const commandOptions = { reportFailure: false, reportDefect: false } as const;

/** Offers a published PDF through this client's Save dialog or download. */
export async function saveDocumentPdfCopy(
  environmentId: EnvironmentId,
  published: ScientDocumentPdfPublished,
  suggestedFileName: string,
): Promise<DesktopAssetCopyResult> {
  const connection = readPreparedConnection(environmentId);
  if (connection === null) return { _tag: "failed", reason: "source-unavailable" };
  const resource = pdfSourceAssetResource(published.source);
  if (resource === null) return { _tag: "failed", reason: "source-unavailable" };
  const issued = await executeAtomQuery(
    appAtomRegistry,
    assetEnvironment.createUrl({ environmentId, input: { resource } }),
    { ...commandOptions, refresh: true },
  );
  if (issued._tag === "Failure") return { _tag: "failed", reason: "source-unavailable" };
  const url = resolveAssetUrl(connection.httpBaseUrl, issued.value.relativeUrl);
  if (url === null) return { _tag: "failed", reason: "source-unavailable" };
  // The stored PDF's own name is internal; the title-based name is what every export suggests.
  const report = beginUiWork(environmentId, "document");
  const result = await ensureLocalApi().documents.saveAssetCopy({ url, suggestedFileName });
  report(
    result._tag === "saved"
      ? "exported"
      : result._tag === "download-started"
        ? "download"
        : result._tag,
  );
  return result;
}

/**
 * The notice for a saved document PDF: the save result, any export notes, and
 * an Open action that shows the PDF in the thread that owns it.
 */
export function documentPdfSavedNotice(input: {
  readonly delivery: Extract<DocumentPdfDelivery, { readonly _tag: "delivered" }>;
  readonly published: ScientDocumentPdfPublished;
  readonly threadRef: ScopedThreadRef;
  readonly navigate: ReturnType<typeof useNavigate>;
  readonly m: MessageResolver;
}) {
  const { delivery, published, threadRef, navigate, m } = input;
  const actionProps = {
    children: m(msg({ context: "verb, opens the exported PDF" })`Open`),
    onClick: () =>
      showInOwningThread(navigate, threadRef, () => openDocumentPdf(threadRef, published)),
  };
  return published.warnings.length > 0
    ? {
        type: "warning" as const,
        title:
          delivery.outcome === "download-started"
            ? m(msg("Download started with notes"))
            : m(msg("Export saved with notes")),
        description: summarizeDocumentWarnings(published.warnings),
        actionProps,
      }
    : {
        type: "success" as const,
        title: delivery.title,
        description: delivery.description,
        actionProps,
      };
}

/** Opens a published PDF in the reader of the conversation it was exported from. */
export function openDocumentPdf(
  threadRef: ScopedThreadRef,
  published: ScientDocumentPdfPublished,
): void {
  if (published.source._tag !== "generated-pdf") return;
  useRightPanelStore.getState().openScient(threadRef, scientGeneratedPdfSurface(published.source));
}

/** Frees a capture this desktop did not print. */
export async function releaseDocumentPdfCapture(
  environmentId: EnvironmentId,
  captureId: ScientDocumentCaptureId,
): Promise<void> {
  const result = await runAtomCommand(
    appAtomRegistry,
    scientDocumentPdfEnvironment.release,
    { environmentId, input: { captureId } },
    commandOptions,
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
}
