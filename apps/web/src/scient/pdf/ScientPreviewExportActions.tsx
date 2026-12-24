import { msg, T, useGT, useMessages } from "gt-react";
import type { Dispatch, SetStateAction, RefObject } from "react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Download, FileText } from "lucide-react";
import { useRef, useState } from "react";

import { MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import type { MessageResolver } from "~/i18n/messages";

import { readHtmlPdfRelation } from "../documentExport/htmlPdfSourceStore";
import { useBrowserPdfExport } from "../documentExport/useBrowserPdfExport";
import { announcePdfSaveCopyResult } from "./pdfSaveCopyNotification";
import { usePdfSaveCopy } from "./usePdfSaveCopy";

type PdfExportAction = "open" | "save";

export function ScientPreviewExportActions(props: {
  readonly disabled: boolean;
  readonly pageUrl: string;
  readonly tabId: string;
  readonly runtimeTabId: string | null;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const m = useMessages();
  const exportBrowserPdf = useBrowserPdfExport();
  const savePdfCopy = usePdfSaveCopy(props.threadRef.environmentId);
  const [exporting, setExporting] = useState(false);
  const exportPendingRef = useRef(false);

  const exportPdf = (action: PdfExportAction) =>
    createPreviewPdfExport({
      props,
      exportBrowserPdf,
      savePdfCopy,
      exportPendingRef,
      setExporting,
      m,
    })(action);

  return (
    <>
      <MenuSeparator />
      <MenuGroup>
        <MenuGroupLabel>{exporting ? gt`Exporting PDF…` : gt`Export to PDF`}</MenuGroupLabel>
        <MenuItem
          data-export-action="open"
          disabled={props.disabled || exporting}
          onClick={() => void exportPdf("open")}
        >
          <FileText />
          <T>Open PDF</T>
        </MenuItem>
        <MenuItem
          data-export-action="save"
          disabled={props.disabled || exporting}
          onClick={() => void exportPdf("save")}
        >
          <Download />
          <T>Save PDF…</T>
        </MenuItem>
      </MenuGroup>
    </>
  );
}

function createPreviewPdfExport({
  props,
  exportBrowserPdf,
  savePdfCopy,
  exportPendingRef,
  setExporting,
  m,
}: {
  props: Parameters<typeof ScientPreviewExportActions>[0];
  exportBrowserPdf: ReturnType<typeof useBrowserPdfExport>;
  savePdfCopy: ReturnType<typeof usePdfSaveCopy>;
  exportPendingRef: RefObject<boolean>;
  setExporting: Dispatch<SetStateAction<boolean>>;
  m: MessageResolver;
}) {
  return async (action: PdfExportAction) => {
    if (props.disabled || !props.runtimeTabId || !props.pageUrl || exportPendingRef.current) return;
    exportPendingRef.current = true;
    setExporting(true);
    const hadArtifact = Boolean(readHtmlPdfRelation(props.threadRef, props.tabId)?.artifactId);
    try {
      const result = await exportBrowserPdf({
        threadRef: props.threadRef,
        tabId: props.tabId,
        runtimeTabId: props.runtimeTabId,
        pageUrl: props.pageUrl,
        activate: action === "open",
        trigger: "user",
      });
      if (action === "save") {
        const saveResult = await savePdfCopy(result.source);
        announcePdfSaveCopyResult(saveResult, m, { warnings: result.receipt.warnings });
      } else if (result.receipt.warnings.length > 0) {
        toastManager.add({
          type: "warning",
          title: m(msg("PDF exported with warnings")),
          description: result.receipt.warnings.join(" · "),
        });
      } else {
        toastManager.add({
          type: "success",
          title: hadArtifact ? m(msg("PDF updated")) : m(msg("PDF exported")),
          data: { compact: true, dismissAfterVisibleMs: 2_500 },
        });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: action === "save" ? m(msg("Unable to save PDF")) : m(msg("Unable to export PDF")),
        description: error instanceof Error ? error.message : m(msg("An error occurred.")),
      });
    } finally {
      exportPendingRef.current = false;
      setExporting(false);
    }
  };
}
