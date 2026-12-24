"use client";

import type { PdfSourceDescriptor } from "@scientfactory/document-artifacts";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, useMessages } from "gt-react";
import { LoaderCircle, RefreshCw } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import type { MessageResolver } from "~/i18n/messages";

import { resolveMarkdownDirectionHint } from "../bidi/contentDirection";
import {
  HTML_PDF_SOURCE_MAY_HAVE_CHANGED,
  htmlPdfRelationId,
  type HtmlPdfSourceRelation,
  useHtmlPdfSourceStore,
} from "../documentExport/htmlPdfSourceStore";
import { ScientPdfReader } from "./ScientPdfReader";

function updateActionPresentation(relation: HtmlPdfSourceRelation, resolve: MessageResolver) {
  switch (relation.updatePhase) {
    case "updating":
      return { label: resolve(msg("Updating PDF from HTML…")), tone: null } as const;
    case "update-available":
      return {
        label: resolve(msg("Source changed. Update PDF from HTML")),
        tone: "warning",
      } as const;
    case "failed":
      return { label: resolve(msg("Retry PDF update from HTML")), tone: "destructive" } as const;
    case "idle":
      return { label: resolve(msg("Update PDF from HTML")), tone: null } as const;
  }
}

function GeneratedPdfTitleRow(props: {
  readonly title: string;
  readonly relation: HtmlPdfSourceRelation | undefined;
  readonly onRequestUpdate: () => void;
}) {
  const m = useMessages();
  const updating = props.relation?.updatePhase === "updating";
  const updateAction = props.relation ? updateActionPresentation(props.relation, m) : null;
  const updateMessage =
    props.relation?.updateMessage === HTML_PDF_SOURCE_MAY_HAVE_CHANGED
      ? m(HTML_PDF_SOURCE_MAY_HAVE_CHANGED)
      : props.relation?.updateMessage;
  const titleDirection = resolveMarkdownDirectionHint(props.title) ?? "ltr";

  return (
    <div
      className="flex h-10 min-h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-background px-2 in-data-[preview-panel-mode=inline]:mb-3 in-data-[preview-panel-mode=inline]:h-7 in-data-[preview-panel-mode=inline]:min-h-7 in-data-[preview-panel-mode=inline]:border-b-transparent"
      data-generated-pdf-title-row
      data-surface-subheader
      dir={titleDirection}
    >
      <span
        className="min-w-0 flex-1 truncate px-1 text-start text-xs text-muted-foreground"
        dir={titleDirection}
      >
        {props.title}
      </span>
      {props.relation && updateAction ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant={
                  updateAction.tone === "warning"
                    ? "ghost-warning"
                    : updateAction.tone === "destructive"
                      ? "ghost-destructive-action"
                      : "ghost"
                }
                size="icon-xs"
                className="shrink-0"
                onClick={props.onRequestUpdate}
                aria-label={updateAction.label}
                aria-busy={updating}
                disabled={updating}
                data-html-pdf-update-phase={props.relation.updatePhase}
              />
            }
          >
            {updating ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
          </TooltipTrigger>
          <TooltipPopup>
            {updateMessage ? `${updateAction.label}: ${updateMessage}` : updateAction.label}
          </TooltipPopup>
        </Tooltip>
      ) : null}
      {props.relation && props.relation.updatePhase !== "idle" ? (
        <span className="sr-only" role="status" aria-live="polite">
          {updateMessage ?? updateAction?.label}
        </span>
      ) : null}
    </div>
  );
}

export function GeneratedPdfPreview(props: {
  readonly source: PdfSourceDescriptor & { readonly _tag: "generated-pdf" };
  readonly threadRef: ScopedThreadRef;
}) {
  const relationId = htmlPdfRelationId(props.threadRef, props.source.logicalDocumentKey);
  const relation = useHtmlPdfSourceStore((state) => state.relations[relationId]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <GeneratedPdfTitleRow
        title={props.source.title}
        relation={relation}
        onRequestUpdate={() => {
          if (relation) useHtmlPdfSourceStore.getState().requestUpdate(relation.id);
        }}
      />
      <ScientPdfReader
        source={props.source}
        readerScope={props.threadRef.threadId}
        citeThread={props.threadRef}
      />
    </div>
  );
}
