import {
  isBrowserCitation,
  type BrowserCitation,
  isComputeCitation,
  isOfficeCitation,
  isPdfCitation,
  type FileCitation,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { openBrowserQuote } from "~/scient/chat/browserQuote";
import {
  formatFileCitationHref,
  parseFileCitationHref,
  formatBrowserCitationHref,
  parseBrowserCitationHref,
} from "@t3tools/shared/composerCitations";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import type { ParsedLocation } from "@tanstack/react-router";
import { msg, useMessages } from "gt-react";
import { useEffect, useRef } from "react";
import { useRightPanelStore } from "~/rightPanelStore";
import type { MessageResolver } from "~/i18n/messages";
import { randomUUID } from "~/lib/utils";
import { cancelComputeQuoteReveal } from "~/scient/compute/computeQuoteReveal";
import { isWindowsAbsolutePath, normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { toastManager } from "~/components/ui/toast";
import {
  computeCitationFromLocation,
  openComputeCitation,
} from "~/scient/compute/computeCitationNavigation";
import { officeCitationFromLocation, openOfficeCitation } from "~/scient/office/officeQuote";
import {
  openPdfCitation,
  pdfCitationActivation,
  pdfCitationFromLocation,
  supersedePdfCitationNavigation,
} from "~/scient/pdf/anchors/pdfCitationNavigation";

declare module "@tanstack/react-router" {
  interface HistoryState {
    fileCitationActivation?: string;
  }
}

const PREFIX = "file-citation=";
export function fileCitationHash(citation: FileCitation | BrowserCitation): string {
  if (isBrowserCitation(citation))
    return PREFIX + Base64Url.encode(formatBrowserCitationHref(citation));
  return PREFIX + Base64Url.encode(formatFileCitationHref(citation));
}

export function fileCitationFromLocation(href: string): FileCitation | null {
  return readDocumentLink(href, parseFileCitationHref);
}

function readDocumentLink<T>(href: string, parse: (link: string) => T | null): T | null {
  const index = href.indexOf("#");
  const hash = index < 0 ? "" : href.slice(index + 1);
  if (!hash.startsWith(PREFIX) || hash.length > 330_000) return null;
  try {
    return parse(Result.getOrThrow(Base64Url.decodeString(hash.slice(PREFIX.length))));
  } catch {
    return null;
  }
}

export function fileCitationNavigation(citation: FileCitation | BrowserCitation) {
  return {
    to: "/$environmentId/$threadId" as const,
    params: { environmentId: citation.environmentId, threadId: citation.threadId },
    hash: fileCitationHash(citation),
    resetScroll: false,
    state: { fileCitationActivation: randomUUID() },
  };
}

/** Use the captured workspace, never resolve the basename in whichever project is active. */
export function openFileCitation(
  citation: FileCitation,
  currentCwd: string,
  runAfterPendingSave: (surfaceId: string, run: () => void) => void,
  m: MessageResolver,
): void {
  const sameWorkspace =
    normalizeProjectPathForComparison(currentCwd) ===
    normalizeProjectPathForComparison(citation.cwd);
  // This is a literal file path, not a Markdown/terminal link with # or :line syntax.
  const root = citation.cwd.replace(isWindowsAbsolutePath(citation.cwd) ? /[\\/]+$/ : /\/+$/, "");
  const path =
    sameWorkspace || citation.path.startsWith("/") || isWindowsAbsolutePath(citation.path)
      ? citation.path
      : `${root}/${citation.path}`;
  runAfterPendingSave(`file:${path}`, () => {
    useRightPanelStore.getState().openFile(
      { environmentId: citation.environmentId, threadId: citation.threadId },
      path,
      citation.latex || citation.sourceSelection ? citation.startLine : undefined,
      sameWorkspace
        ? {
            fileCitation: citation,
            ...(citation.sourceSelection
              ? { latexPreviewMode: "source" as const, htmlPreviewMode: "source" as const }
              : {}),
            ...(citation.latex
              ? {
                  latexRootRelativePath: citation.latex.rootRelativePath,
                  latexPreviewMode: citation.sourceSelection
                    ? ("source" as const)
                    : ("split" as const),
                }
              : {}),
          }
        : undefined,
    );
    if (!sameWorkspace)
      toastManager.add({
        type: "info",
        title: m(msg("Opening the original workspace file")),
        description: m(
          msg("This conversation has moved to another workspace. The saved quote is unchanged."),
        ),
      });
  });
}

function locationFileCitation(href: string) {
  return (
    readDocumentLink(
      href,
      (link) => parseFileCitationHref(link) ?? parseBrowserCitationHref(link),
    ) ??
    pdfCitationFromLocation(href) ??
    computeCitationFromLocation(href) ??
    officeCitationFromLocation(href)
  );
}

/** Selects a file citation link's location only, so other navigation re-renders nothing. */
export function selectFileCitationHref(location: ParsedLocation): string | null {
  return locationFileCitation(location.href) === null ? null : location.href;
}

/** A file citation activation re-keys the request, so a repeated click opens it again. */
export function selectFileCitationKey(location: ParsedLocation): string | null {
  if (locationFileCitation(location.href) === null) return null;
  return (
    location.state.fileCitationActivation ??
    location.state.assistantCitationActivation ??
    location.state.__TSR_key ??
    null
  );
}

/** Reuse route activation: copied links and repeated clicks also open the exact source. */
export function useFileCitationTarget(
  ref: ScopedThreadRef | null,
  location: { href: string; key: string | undefined },
  currentCwd: string | undefined,
  runAfterPendingSave: (surfaceId: string, run: () => void) => void,
): void {
  const m = useMessages();
  const citation = locationFileCitation(location.href);
  const handled = useRef<string | null>(null);
  // Leaving the thread abandons the PDF quote this view started, if it is
  // still the latest. The cleanup waits a task: React's development replay
  // re-runs this effect for the same thread at once, which is not leaving it.
  // A view replaced by another never cancels the newer view's quote.
  const threadKey = ref ? `${ref.environmentId}\0${ref.threadId}` : null;
  const started = useRef<number | null>(null);
  const leaving = useRef<{ key: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- abandons this hook's PDF citation activation on a deferred timer when the thread changes or it unmounts
  useEffect(() => {
    const abandonOwn = () => {
      if (started.current !== null && started.current === pdfCitationActivation()) {
        supersedePdfCitationNavigation();
      }
      started.current = null;
    };
    const pending = leaving.current;
    if (pending) {
      clearTimeout(pending.timer);
      leaving.current = null;
      if (pending.key !== threadKey) abandonOwn();
    }
    if (threadKey === null) return;
    return () => {
      leaving.current = {
        key: threadKey,
        timer: setTimeout(() => {
          leaving.current = null;
          abandonOwn();
        }, 0),
      };
    };
  }, [threadKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the cited PDF or file through the citation navigation registry when the router location changes
  useEffect(() => {
    if (
      !citation ||
      !ref ||
      currentCwd === undefined ||
      citation.environmentId !== ref.environmentId ||
      citation.threadId !== ref.threadId
    )
      return;
    const key = `${location.key ?? ""}:${location.href}`;
    if (handled.current === key) return;
    handled.current = key;
    cancelComputeQuoteReveal();
    if (isPdfCitation(citation)) {
      started.current = openPdfCitation(citation, currentCwd, runAfterPendingSave, m);
    } else {
      // A later quote supersedes a PDF quote still waiting for its document.
      supersedePdfCitationNavigation();
      if (isBrowserCitation(citation)) {
        openBrowserQuote(citation, runAfterPendingSave, m);
      } else if (isComputeCitation(citation)) {
        openComputeCitation(citation, currentCwd, runAfterPendingSave, m);
      } else if (isOfficeCitation(citation)) {
        openOfficeCitation(citation, currentCwd, runAfterPendingSave);
      } else {
        openFileCitation(citation, currentCwd, runAfterPendingSave, m);
      }
    }
  }, [citation, ref, location.href, location.key, currentCwd, runAfterPendingSave, m]);
}
