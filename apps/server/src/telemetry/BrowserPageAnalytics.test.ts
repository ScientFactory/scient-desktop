import type { PreviewEvent, PreviewSessionSnapshot } from "@t3tools/contracts";
import { it as effectIt } from "@effect/vitest";
import { browserSite } from "@t3tools/shared/scientBrowserSite";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import { describe, expect, it } from "vite-plus/test";

import { PreviewManager } from "../preview/Manager.ts";
import { AnalyticsService } from "./AnalyticsService.ts";
import * as BrowserPageAnalytics from "./BrowserPageAnalytics.ts";
import { createBrowserPageMapper } from "./BrowserPageAnalytics.ts";
import { BrowserTabNoteBoard, BrowserTabNotes } from "./BrowserTabNotes.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";

const base = {
  threadId: "thread",
  tabId: "tab",
  createdAt: "2026-11-17T00:00:00.000Z",
  serverEpoch: "epoch",
  revision: 1,
} as const;

const snapshot = (
  navStatus: PreviewSessionSnapshot["navStatus"],
  extra: Partial<PreviewSessionSnapshot> = {},
): PreviewSessionSnapshot =>
  ({
    threadId: "thread",
    tabId: "tab",
    navStatus,
    canGoBack: false,
    canGoForward: false,
    updatedAt: base.createdAt,
    ...extra,
  }) as PreviewSessionSnapshot;

const navigated = (
  navStatus: PreviewSessionSnapshot["navStatus"],
  extra?: Partial<PreviewSessionSnapshot>,
) => ({ ...base, type: "navigated", snapshot: snapshot(navStatus, extra) }) as PreviewEvent;

describe("browserSite", () => {
  it("keeps a public host only and folds local and non-web addresses", () => {
    expect(browserSite("https://Accounts.Google.com/signin?continue=private")).toBe(
      "accounts.google.com",
    );
    for (const local of [
      "http://localhost:3000/",
      "http://127.0.0.1:8080/x",
      "http://192.168.1.4/",
      "http://100.101.2.3/",
      "http://[::1]:5173/",
      "http://[fd12::1]/",
      "http://devbox/",
      "http://printer.local/",
    ])
      expect(browserSite(local)).toBe("local");
    // Public addresses are one site, whichever the address.
    for (const address of [
      "http://8.8.8.8/",
      "http://100.128.0.1/",
      "https://[2001:db8::1]:8443/x",
      "http://0x08080808/",
    ])
      expect(browserSite(address)).toBe("ip");
    expect(browserSite("file:///Users/someone/report.html")).toBe("file");
    expect(browserSite("about:blank")).toBe("internal");
    expect(browserSite("not a url")).toBeUndefined();
  });
});

describe("createBrowserPageMapper", () => {
  it("reports each finished load once, failures with the browser's error, and the tab's life", () => {
    const mapper = createBrowserPageMapper();
    const page = { url: "https://example.org/private", title: "Private title" };
    expect(
      mapper.observe(
        {
          ...base,
          type: "opened",
          snapshot: snapshot({ _tag: "Loading", ...page }, { automationOwner: "agent-1" }),
        } as PreviewEvent,
        1_000,
      ),
    ).toEqual([]);
    const loaded = mapper.observe(
      navigated({ _tag: "Success", ...page }, { automationOwner: "agent-1" }),
      1_250,
    );
    // A later title update reports Success again without a new load.
    expect(mapper.observe(navigated({ _tag: "Success", ...page, title: "New" }), 1_300)).toEqual(
      [],
    );
    mapper.observe(
      navigated({ _tag: "Loading", url: "https://nowhere.example.com/", title: "" }),
      2_000,
    );
    const failed = mapper.observe(
      {
        ...base,
        type: "failed",
        url: "https://nowhere.example.com/",
        title: "",
        code: -105,
        description: "ERR_NAME_NOT_RESOLVED",
      } as PreviewEvent,
      2_400,
    );
    // The desktop repeats a failed load on later status reports; it is still one failure.
    expect(
      mapper.observe(
        {
          ...base,
          type: "failed",
          url: "https://nowhere.example.com/",
          title: "",
          code: -105,
          description: "ERR_NAME_NOT_RESOLVED",
        } as PreviewEvent,
        2_500,
      ),
    ).toEqual([]);
    const closed = mapper.observe({ ...base, type: "closed" } as PreviewEvent, 5_000);
    expect([...loaded, ...failed, ...closed]).toEqual([
      {
        name: "browser.page.loaded",
        properties: {
          owner: "agent",
          runtime: "desktop",
          headless: false,
          profile: "main",
          site: "example.org",
          loadMs: 250,
          outcome: "loaded",
        },
      },
      {
        name: "browser.page.loaded",
        properties: {
          owner: "user",
          runtime: "desktop",
          headless: false,
          profile: "main",
          site: "nowhere.example.com",
          loadMs: 400,
          outcome: "failed",
          errorCode: -105,
          errorName: "ERR_NAME_NOT_RESOLVED",
        },
      },
      {
        name: "browser.tab.closed",
        properties: {
          owner: "user",
          runtime: "desktop",
          headless: false,
          profile: "main",
          lifetimeMs: 4_000,
          pageLoads: 1,
          pageFailures: 1,
          siteCount: 2,
        },
      },
    ]);
    expect(JSON.stringify([loaded, failed, closed])).not.toMatch(/private|title/iu);
  });

  it("reports takeovers, popups, the feature a tab opened for, its blocks and its downloads", () => {
    const mapper = createBrowserPageMapper();
    const agentTab = { automationOwner: "agent-1", runtime: "server" as const };
    const opened = (navStatus: PreviewSessionSnapshot["navStatus"], tabId = "tab") =>
      ({
        ...base,
        tabId,
        type: "opened",
        snapshot: snapshot(navStatus, { ...agentTab, tabId }),
      }) as PreviewEvent;
    const page = { url: "https://journals.example.org/article/private", title: "Private" };
    mapper.observe(opened({ _tag: "Loading", ...page }), 0);
    mapper.observeNote({ type: "opened-for", tabId: "tab", feature: "papers" }, 10);
    expect(
      mapper.observeNote(
        {
          type: "blocked",
          tabId: "tab",
          url: "https://journals.example.org/article/private?token=x",
          block: "paywall",
          feature: "papers",
        },
        20,
      ),
    ).toEqual([
      {
        name: "browser.page.blocked",
        properties: {
          owner: "agent",
          runtime: "server",
          headless: false,
          profile: "main",
          site: "journals.example.org",
          block: "paywall",
          openedFor: "papers",
        },
      },
    ]);
    // A paper fetched in the page arrives as a blob address: the page's site counts it.
    expect(
      mapper.observeNote(
        {
          type: "download",
          tabId: "tab",
          url: "blob:https://journals.example.org/0f1e",
          pageUrl: page.url,
          outcome: "saved",
          sizeBytes: 2_400_000,
        },
        30,
      ),
    ).toEqual([
      {
        name: "browser.download.finished",
        properties: {
          owner: "agent",
          runtime: "server",
          headless: false,
          profile: "main",
          openedFor: "papers",
          site: "journals.example.org",
          outcome: "saved",
          sizeBytes: 2_400_000,
        },
      },
    ]);
    // A person takes over the agent's tab: later loads and the tab's close say so.
    mapper.observeNote({ type: "taken-over", tabId: "tab" }, 40);
    const loaded = mapper.observe(
      navigated({ _tag: "Success", ...page }, { ...agentTab, tabId: "tab" }),
      50,
    );
    expect(loaded[0]?.properties).toMatchObject({ owner: "agent", takenOver: true });
    expect(loaded[0]?.properties).not.toHaveProperty("openedFor");
    // A popup the page opened.
    mapper.observe(
      {
        ...base,
        tabId: "popup",
        type: "opened",
        snapshot: snapshot(
          { _tag: "Loading", url: "https://idp.example.org/sso", title: "" },
          { tabId: "popup", openerTabId: "tab" },
        ),
      } as PreviewEvent,
      60,
    );
    const popupClosed = mapper.observe(
      { ...base, tabId: "popup", type: "closed" } as PreviewEvent,
      70,
    );
    expect(popupClosed[0]?.properties).toMatchObject({ owner: "user", popup: true });
    const closed = mapper.observe({ ...base, type: "closed" } as PreviewEvent, 100);
    expect(closed[0]?.properties).toMatchObject({
      owner: "agent",
      takenOver: true,
      openedFor: "papers",
      pageLoads: 1,
    });
    // A person's own tab is never marked taken over.
    mapper.observe(
      {
        ...base,
        tabId: "own",
        type: "opened",
        snapshot: snapshot({ _tag: "Loading", ...page }, { tabId: "own" }),
      } as PreviewEvent,
      110,
    );
    mapper.observeNote({ type: "taken-over", tabId: "own" }, 120);
    const ownClosed = mapper.observe(
      { ...base, tabId: "own", type: "closed" } as PreviewEvent,
      130,
    );
    expect(ownClosed[0]?.properties).not.toHaveProperty("takenOver");
    expect(JSON.stringify([loaded, closed])).not.toMatch(/private|token|article/iu);
    // A note that arrives after its tab closed does not bring the tab back.
    mapper.observeNote({ type: "opened-for", tabId: "own", feature: "papers" }, 140);
    const late = mapper.observeNote(
      { type: "blocked", tabId: "own", url: page.url, block: "paywall", feature: "papers" },
      150,
    );
    expect(late[0]?.properties).not.toHaveProperty("owner");
  });
});

describe("BrowserPageAnalytics.layer", () => {
  effectIt.effect("records a tab note sent on the board", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const recorded = yield* Deferred.make<{
          readonly name: string;
          readonly properties: unknown;
        }>();
        const board = new BrowserTabNoteBoard();
        const events = yield* PubSub.unbounded<PreviewEvent>();
        yield* Layer.build(
          BrowserPageAnalytics.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(
                  AnalyticsService,
                  AnalyticsService.of({
                    ...makeTestAnalytics(),
                    record: (name, properties) =>
                      Deferred.succeed(recorded, { name, properties }).pipe(Effect.as(true)),
                    flush: Effect.void,
                  }),
                ),
                Layer.succeed(ScientAnalyticsAvailability, { available: true }),
                Layer.succeed(PreviewManager, {
                  subscribeEvents: PubSub.subscribe(events),
                } as unknown as PreviewManager["Service"]),
                Layer.succeed(BrowserTabNotes, board),
              ),
            ),
          ),
        );
        board.note({
          type: "blocked",
          tabId: "tab",
          url: "https://journals.example.org/article/private",
          block: "sign_in",
          feature: "papers",
        });
        expect(yield* Deferred.await(recorded)).toEqual({
          name: "browser.page.blocked",
          properties: { site: "journals.example.org", block: "sign_in", openedFor: "papers" },
        });
      }),
    ),
  );
});
