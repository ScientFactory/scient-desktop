/**
 * Snapshots retain only typed display fields for inline references. Drop installation-local IDs,
 * roots, revisions, and editor positions rather than exporting authority-bearing context.
 */
import {
  CONVERSATION_REFERENCE_URL_PREFIX,
  type ConversationAttachment,
  type ConversationInlineReference,
} from "@t3tools/contracts/scientConversationExport";
import {
  isComputeCitation,
  isBrowserCitation,
  isOfficeCitation,
  isFileCitation,
  isPdfCitation,
  pdfCitationText,
  type PdfCitation,
} from "@t3tools/contracts/fileCitations";
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import { collectComposerCitations } from "@t3tools/shared/composerCitations";
import { computeCitationPlaceLabel } from "@t3tools/shared/computeCitations";
import { officeQuotePlace } from "@t3tools/shared/officeCitations";
import {
  collectComposerContextReferences,
  sanitizeComposerContextLabel,
} from "@t3tools/shared/composerContextReferences";
import { isWindowsAbsolutePath } from "@t3tools/shared/path";

import { boundText, type TextBounds } from "./boundedText.ts";
import { escapeMarkdownText } from "./markdownAst.ts";
import { redactScientAssetUrls } from "./storagePaths.ts";

const CONTEXT_TEXT_BOUNDS: TextBounds = {
  headLines: 60,
  tailLines: 20,
  headChars: 12_000,
  tailChars: 4_000,
};

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || isWindowsAbsolutePath(path);
}

function basename(path: string): string {
  return path.split(/[\\/]/u).findLast((part) => part.length > 0) ?? path;
}

/**
 * A path shown relative to the project. Absolute paths inside one of `roots`
 * lose the root; any other absolute path keeps only its file name, so no
 * machine-specific directory leaves the installation.
 */
function projectRelativePath(path: string, roots: ReadonlyArray<string>): string {
  const normalized = path.replace(/\\/gu, "/");
  if (!isAbsolutePath(path)) return normalized.replace(/^\.\//u, "");
  for (const root of roots) {
    const prefix = root.replace(/\\/gu, "/").replace(/\/+$/u, "");
    if (prefix.length > 0 && normalized.startsWith(`${prefix}/`)) {
      return normalized.slice(prefix.length + 1);
    }
  }
  return basename(normalized);
}

/** A project-relative path where there is one, else the PDF's own name: never a local absolute path. */
function pdfExcerptDocument(citation: PdfCitation, roots: ReadonlyArray<string>): string {
  const { document } = citation.target;
  const locator = document.locator;
  if (locator._tag === "workspace" || locator._tag === "source") {
    return projectRelativePath(`${locator.workspaceRoot}/${locator.relativePath}`, [
      locator.workspaceRoot,
      ...roots,
    ]);
  }
  return document.fileName;
}

export interface InlineReferenceProjection {
  readonly text: string;
  readonly references: ReadonlyArray<ConversationInlineReference>;
  /** References that could not be projected; their labels were kept as text. */
  readonly skipped: number;
}

interface Occurrence {
  readonly start: number;
  readonly end: number;
  readonly render: (id: string) => {
    readonly reference: ConversationInlineReference | null;
    readonly label: string;
    readonly image: boolean;
  };
}

function projectRecord(
  record: ComposerContextRecord | undefined,
  label: string,
  attachments: ReadonlyArray<ConversationAttachment>,
  roots: ReadonlyArray<string>,
  id: string,
): ConversationInlineReference | null {
  if (!record || "payload" in record) return null;
  const base = { id, label };
  switch (record.kind) {
    case "image":
    case "file": {
      const attachment = attachments.find((candidate) => candidate.localId === record.attachmentId);
      return attachment
        ? {
            _tag: "attachment",
            ...base,
            attachmentLocalId: attachment.localId,
            image: record.kind === "image",
          }
        : null;
    }
    case "terminal":
      return {
        _tag: "terminal",
        ...base,
        terminal: record.terminalLabel.slice(0, 255),
        lineStart: record.lineStart,
        lineEnd: record.lineEnd,
        text: boundText(record.text, CONTEXT_TEXT_BOUNDS),
      };
    case "mention":
      return { _tag: "mention", ...base, path: projectRelativePath(record.path, roots) };
    case "skill":
      return { _tag: "skill", ...base, name: record.name };
    case "review-comment":
      return {
        _tag: "review-comment",
        ...base,
        filePath: projectRelativePath(record.filePath, roots),
        rangeLabel: record.rangeLabel,
        comment: boundText(record.text, CONTEXT_TEXT_BOUNDS),
        diff: boundText(record.diff, CONTEXT_TEXT_BOUNDS),
      };
    case "element":
      return {
        _tag: "page-element",
        ...base,
        pageUrl: redactScientAssetUrls(record.pageUrl),
        pageTitle: record.pageTitle === null ? null : redactScientAssetUrls(record.pageTitle),
        tagName: record.tagName,
        selector: record.selector,
      };
    case "preview-annotation":
      return {
        _tag: "preview-annotation",
        ...base,
        pageUrl: redactScientAssetUrls(record.pageUrl),
        pageTitle: record.pageTitle === null ? null : redactScientAssetUrls(record.pageTitle),
        comment: boundText(record.comment, CONTEXT_TEXT_BOUNDS),
        targetSummary: record.targetSummary,
      };
    default:
      return null;
  }
}

/**
 * Rewrites a stored message's inline references. `roots` are the thread's
 * workspace root and worktree, used to make paths project-relative.
 */
export function projectInlineReferences(input: {
  readonly text: string;
  readonly records: ReadonlyArray<ComposerContextRecord>;
  readonly attachments: ReadonlyArray<ConversationAttachment>;
  readonly roots: ReadonlyArray<string>;
}): InlineReferenceProjection {
  const recordsById = new Map(input.records.map((record) => [record.contextId, record] as const));
  const occurrences: Occurrence[] = [
    ...collectComposerContextReferences(input.text).map((occurrence): Occurrence => ({
      start: occurrence.start,
      end: occurrence.end,
      render: (id) => {
        const label = sanitizeComposerContextLabel(occurrence.label, occurrence.kind);
        const reference = projectRecord(
          recordsById.get(occurrence.contextId),
          label,
          input.attachments,
          input.roots,
          id,
        );
        return {
          reference,
          label,
          image: reference?._tag === "attachment" && reference.image && occurrence.image,
        };
      },
    })),
    ...collectComposerCitations(input.text).map((match): Occurrence => ({
      start: match.start,
      end: match.end,
      render: (id) => {
        const citation = match.citation;
        if (isPdfCitation(citation)) {
          const pages = citation.target.selector.pages;
          return {
            label: "PDF quote",
            image: false,
            reference: {
              _tag: "pdf-excerpt",
              id,
              label: "PDF quote",
              document: pdfExcerptDocument(citation, input.roots),
              firstPage: pages[0]!.page,
              lastPage: pages.at(-1)!.page,
              text: pdfCitationText(citation),
              comment: citation.comment ?? null,
            },
          };
        }
        if (isFileCitation(citation)) {
          return {
            label: "File quote",
            image: false,
            reference: {
              _tag: "file-excerpt",
              id,
              label: "File quote",
              path: projectRelativePath(
                isAbsolutePath(citation.path) ? citation.path : `${citation.cwd}/${citation.path}`,
                [citation.cwd, ...input.roots],
              ),
              startLine: citation.startLine,
              endLine: citation.endLine,
              unsaved: citation.origin === "draft",
              text: citation.text,
              comment: citation.comment ?? null,
            },
          };
        }
        if (isBrowserCitation(citation)) {
          // Like a table, a rendered page has a place in words rather than source lines.
          const source = isAbsolutePath(citation.source)
            ? projectRelativePath(citation.source, input.roots)
            : citation.source;
          const place = [citation.title, source].filter(Boolean).join(" · ").trim();
          return {
            label: "Browser quote",
            image: false,
            reference: {
              _tag: "compute-excerpt",
              id,
              label: "Browser quote",
              place: place.length > 4_096 ? place.slice(0, 4_095) + "…" : place,
              text: citation.text,
              comment: citation.comment ?? null,
            },
          };
        }
        if (isOfficeCitation(citation)) {
          const document =
            "attachment" in citation
              ? citation.attachment.name
              : projectRelativePath(
                  isAbsolutePath(citation.path)
                    ? citation.path
                    : `${citation.cwd}/${citation.path}`,
                  [citation.cwd, ...input.roots],
                );
          if (citation.unit === "cells" || citation.unit === "rows") {
            // Cells have no page: the export gives their place in words, as for a Compute quote.
            const label = citation.unit === "cells" ? "Sheet quote" : "Table quote";
            const place = `${document} · ${officeQuotePlace(citation)}`;
            return {
              label,
              image: false,
              reference: {
                _tag: "compute-excerpt",
                id,
                label,
                // Column names can each be as long as the export allows a whole place to be.
                place: place.length > 4_096 ? `${place.slice(0, 4_095)}…` : place,
                text: citation.text,
                comment: citation.comment ?? null,
              },
            };
          }
          // The export's page quote: a document and the page the quote is on.
          const label = citation.unit === "slide" ? "Slide quote" : "Word quote";
          return {
            label,
            image: false,
            reference: {
              _tag: "pdf-excerpt",
              id,
              label,
              document,
              firstPage: citation.page,
              lastPage: citation.page,
              text: citation.text,
              comment: citation.comment ?? null,
            },
          };
        }
        if (isComputeCitation(citation)) {
          // A run's ids mean nothing outside this installation, so its place stays in words.
          return {
            label: "Compute quote",
            image: false,
            reference: {
              _tag: "compute-excerpt",
              id,
              label: "Compute quote",
              place: computeCitationPlaceLabel(citation),
              text: citation.text,
              comment: citation.comment ?? null,
            },
          };
        }
        return {
          label: "Assistant quote",
          image: false,
          reference: {
            _tag: "message-excerpt",
            id,
            label: "Assistant quote",
            text: citation.text,
            comment: citation.comment ?? null,
          },
        };
      },
    })),
  ].toSorted((left, right) => left.start - right.start);

  const references: ConversationInlineReference[] = [];
  let skipped = 0;
  let text = "";
  let cursor = 0;
  for (const occurrence of occurrences) {
    if (occurrence.start < cursor) continue;
    const id = `r${references.length + 1}`;
    const rendered = occurrence.render(id);
    text += input.text.slice(cursor, occurrence.start);
    if (rendered.reference === null) {
      skipped += 1;
      text += escapeMarkdownText(rendered.label);
    } else {
      references.push(rendered.reference);
      text += `${rendered.image ? "!" : ""}[${rendered.label}](${CONVERSATION_REFERENCE_URL_PREFIX}${id})`;
    }
    cursor = occurrence.end;
  }
  return { text: text + input.text.slice(cursor), references, skipped };
}
