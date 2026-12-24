import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import type { BrowserCitation } from "@t3tools/contracts/fileCitations";
import { mSource } from "gt-react";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import {
  browserQuoteSource,
  browserQuoteTitle,
  openBrowserQuote,
  useBrowserQuoteFind,
} from "./browserQuote";

vi.mock("../documentExport/htmlPdfSourceStore", () => ({
  readHtmlPdfRelation: () => ({
    authorizedUrl: "http://localhost:5000/api/assets/temporary/report.html",
    source: { _tag: "workspace-html", absolutePath: "/project/report.html" },
  }),
}));
const ref = { environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("thread") };
it("only attributes the tracked HTML page to its file and never saves its temporary URL", () => {
  expect(
    browserQuoteSource(ref, "tab", "http://localhost:5000/api/assets/temporary/report.html#intro"),
  ).toBe("/project/report.html");
  expect(
    browserQuoteSource(ref, "tab", "http://localhost:5000/api/assets/other/report.html"),
  ).not.toContain("other");
  expect(browserQuoteSource(ref, "tab", "https://example.com/second?q=test#intro")).toBe(
    "https://example.com/second",
  );
});

it("keeps the relative sibling name without the preview grant or query", () => {
  expect(
    browserQuoteSource(
      ref,
      "tab",
      "http://localhost:5000/api/assets/temporary/book/chapter2.html?q=1#part",
    ),
  ).toBe("book/chapter2.html");
  expect(browserQuoteSource(ref, "tab", "data:text/html,private")).toBeNull();
});

it("does not keep Chromium's URL fallback title or signed addresses", () => {
  const url = "https://example.com/page?query=private#part";
  for (const title of [
    url,
    url.slice(8),
    "example.com/page?query=private",
    "/api/assets/grant/file.html",
  ]) {
    expect(browserQuoteTitle(url, title)).toBe("");
  }
  expect(browserQuoteTitle(url, "  Field notes  ")).toBe("Field notes");
});

const browser = vi.hoisted(() => ({
  url: "http://localhost:5000/api/assets/temporary/chapter2.html",
  activate: vi.fn(),
  open: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("~/components/preview/previewBridge", () => ({ previewBridge: {} }));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: browser.toast } }));
vi.mock("~/previewStateStore", () => ({
  readThreadPreviewState: () => ({
    sessions: { tab: {} },
    desktopByTabId: {},
    serverEpoch: "epoch",
  }),
  previewNavStatus: () => ({ _tag: "Success", url: browser.url }),
  setActivePreviewTab: browser.activate,
}));
vi.mock("~/rightPanelStore", () => ({
  useRightPanelStore: { getState: () => ({ openBrowser: browser.open }) },
}));

it("finds a sibling quote in its original tab and expires only the unconsumed request", () => {
  vi.useFakeTimers();
  const citation: BrowserCitation = {
    ...ref,
    kind: "browser",
    version: 1,
    tabId: "tab",
    title: "",
    source: "chapter2.html",
    text: "First line\nNext",
  };
  const open = (quote: BrowserCitation) => openBrowserQuote(quote, (_id, run) => run(), mSource);
  const request = () => useBrowserQuoteFind.getState().request;
  try {
    open(citation);
    expect(browser.activate).toHaveBeenCalledWith(ref, "tab");
    expect(browser.open).toHaveBeenCalledWith(ref, "tab");
    expect(request()).toEqual({
      tabId: previewRuntimeTabId(ref, "epoch", "tab"),
      query: "First line",
    });
    vi.advanceTimersByTime(2000);
    open({ ...citation, text: "Second" });
    vi.advanceTimersByTime(1100);
    expect(request()?.query).toBe("Second");
    vi.runAllTimers();
    expect(request()).toBeNull();
    open({ ...citation, source: "chapter3.html" });
    expect(request()).toBeNull();
    expect(browser.toast).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    useBrowserQuoteFind.setState({ request: null });
  }
});
