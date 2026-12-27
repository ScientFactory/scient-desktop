import { ASSISTANT_CITATION_MAX_TEXT_LENGTH as limit } from "@t3tools/contracts/assistantCitations";
import { create } from "zustand";
import type { BrowserCitation } from "@t3tools/contracts/fileCitations";
import type { BrowserQuoteSelection } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { use, useEffect, useEffectEvent, useId, type ReactElement } from "react";
import { msg, useGT } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { textDirection } from "~/textDirection";
import { toastManager } from "~/components/ui/toast";
import { useComposerHandleContext } from "~/composerHandleContext";
import { previewBridge } from "~/components/preview/previewBridge";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { previewNavStatus, readThreadPreviewState, setActivePreviewTab } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { readHtmlPdfRelation } from "../documentExport/htmlPdfSourceStore";
import { SideChatCitationContext } from "./sideChatCitation";

// A rendered page can contain generated text. Never assign HTML source offsets to it.
export function browserQuoteSource(
  ref: ScopedThreadRef,
  tabId: string,
  href: string,
): string | null {
  const url = URL.parse(href);
  if (!url || !["http:", "https:"].includes(url.protocol)) return null;
  const relation = readHtmlPdfRelation(ref, tabId);
  const asset = relation?.authorizedUrl ? URL.parse(relation.authorizedUrl) : null;
  if (relation && asset && asset.origin === url.origin && asset.pathname === url.pathname) {
    return relation.source._tag === "workspace-html"
      ? relation.source.absolutePath
      : relation.source.canonicalPath;
  }
  // Preview grants and website query parameters must not become part of a saved quote.
  if (url.pathname.startsWith("/api/assets/")) {
    // Follow links within an HTML preview without saving its temporary grant.
    const relative = url.pathname.split("/").slice(4).join("/");
    return relative && relative.length <= 4096 ? relative : null;
  }
  const address = url.origin + url.pathname;
  return address.length > 4096 ? url.origin : address;
}

// Chromium can substitute the full address for a missing page title.
export function browserQuoteTitle(href: string, title: string): string {
  const url = URL.parse(href);
  const label = title.trim();
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    label.includes("/api/assets/") ||
    label.includes(url.host + url.pathname) ||
    label.includes(url.href) ||
    (url.search && label.includes(url.search)) ||
    (url.hash && label.includes(url.hash))
  )
    return "";
  return label.slice(0, 512);
}

export function useBrowserQuotes(
  ref: ScopedThreadRef,
  tabId: string | null,
  runtimeId: string | null,
  url: string,
) {
  const gt = useGT();
  const composer = useComposerHandleContext();
  const sideChat = use(SideChatCitationContext);
  const ask = gt`Ask in chat`;
  const side = sideChat ? gt`Ask in side chat` : null;
  const tooLong = gt`Select up to 8,000 characters`;
  const receive = useEffectEvent(
    (id: string, selection: BrowserQuoteSelection, href: string, title: string) => {
      // Other mounted views also hear this event. Only its owner should warn.
      if (id !== runtimeId) return;
      if (!tabId || !composer || href !== url) {
        toastManager.add({
          type: "warning",
          title: gt`Could not add the citation`,
          description: gt`Select the passage again and retry.`,
        });
        return;
      }
      const source = browserQuoteSource(ref, tabId, href) ?? gt`Browser`;
      const citation: BrowserCitation = {
        kind: "browser",
        version: 1,
        environmentId: ref.environmentId,
        threadId: ref.threadId,
        tabId,
        source,
        title: browserQuoteTitle(href, title),
        text: selection.text,
      };
      if (selection.side && sideChat) {
        sideChat(citation);
        return;
      }
      const page = document.querySelector<HTMLElement>(`[data-preview-tab="${CSS.escape(id)}"]`);
      if (page && !selection.side) {
        const range = document.createRange();
        range.selectNode(page);
        const resolveRects = () => {
          const rect = page.getBoundingClientRect();
          return [
            new DOMRect(
              rect.left + selection.x * rect.width,
              rect.top + selection.y * rect.height,
              1,
              Math.max(1, (selection.bottom - selection.y) * rect.height),
            ),
          ];
        };
        if (
          composer.current?.citeText(citation, {
            source: page,
            viewport: page,
            range,
            resolveRects,
          })
        )
          return;
      }
      toastManager.add({
        type: "warning",
        title: gt`Could not add the citation`,
        description: gt`The chat input is not ready. Your selection is unchanged.`,
      });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe only while this tab owns a visible composer.
  useEffect(() => {
    if (
      !runtimeId ||
      !composer ||
      !previewBridge?.onBrowserQuote ||
      !previewBridge.setBrowserQuoteOptions
    )
      return;
    const unsubscribe = previewBridge.onBrowserQuote(receive);
    const configure = previewBridge.setBrowserQuoteOptions;
    void configure({ tabId: runtimeId, ask, side, tooLong, limit }).catch(() => undefined);
    return () => {
      unsubscribe();
      void configure({ tabId: runtimeId, ask: "", side: null, tooLong: "", limit }).catch(
        () => undefined,
      );
    };
  }, [runtimeId, composer, ask, side, tooLong]);
}

// Hand off to Find even when opening a background tab mounts a new PreviewView.
export const useBrowserQuoteFind = create<{ request: { tabId: string; query: string } | null }>(
  () => ({ request: null }),
);

export function openBrowserQuote(
  citation: BrowserCitation,
  runAfterPendingSave: (id: string, run: () => void) => void,
  m: MessageResolver,
) {
  const { tabId, environmentId, threadId } = citation;
  const ref = { environmentId, threadId };
  runAfterPendingSave("browser:" + tabId, () => {
    useBrowserQuoteFind.setState({ request: null });
    const state = readThreadPreviewState(ref);
    const nav = previewNavStatus(
      state.sessions[tabId] ?? null,
      state.desktopByTabId[tabId] ?? null,
    );
    if (
      !state.sessions[tabId] ||
      nav._tag !== "Success" ||
      (browserQuoteSource(ref, tabId, nav.url) ?? m(msg("Browser"))) !== citation.source ||
      !previewBridge
    ) {
      toastManager.add({
        type: "info",
        title: m(msg("The original page is no longer open")),
        description: citation.text.slice(0, 200),
      });
      return;
    }
    setActivePreviewTab(ref, tabId);
    useRightPanelStore.getState().openBrowser(ref, tabId);
    const runtimeId = previewRuntimeTabId(ref, state.serverEpoch, tabId);
    const query = citation.text.trim().split(/\r?\n/)[0]!.slice(0, 1000);
    const request = { tabId: runtimeId, query };
    useBrowserQuoteFind.setState({ request });
    // A closed panel or unavailable Find must not replay this search on a later visit.
    setTimeout(() => {
      if (useBrowserQuoteFind.getState().request === request)
        useBrowserQuoteFind.setState({ request: null });
    }, 3000);
  });
}

export function BrowserCitationHoverCard({
  citation,
  trigger,
}: {
  citation: BrowserCitation;
  trigger: ReactElement;
}) {
  const id = useId();
  return (
    <Tooltip>
      <TooltipTrigger render={trigger} aria-describedby={id} />
      <TooltipPopup id={id} side="top" className="max-w-72">
        <span className="block truncate font-medium" dir="auto">
          {citation.source}
        </span>
        <span
          className="line-clamp-4 whitespace-pre-wrap text-muted-foreground"
          dir={textDirection(citation.text)}
        >
          {citation.text}
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}
