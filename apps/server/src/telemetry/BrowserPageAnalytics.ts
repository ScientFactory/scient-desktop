/**
 * Page loads, tabs, blocked pages and downloads in Scient's browser, from the preview manager's
 * events and `BrowserTabNotes`. Read after the fact, so it can never slow or fail a page.
 */
import {
  INCOGNITO_BROWSER_PROFILE_ID,
  DEFAULT_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import type { PreviewEvent, PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { browserSite } from "@t3tools/shared/scientBrowserSite";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";

import { PreviewManager } from "../preview/Manager.ts";
import { AnalyticsService } from "./AnalyticsService.ts";
import { rememberBounded } from "./BoundedMap.ts";
import { type BrowserFeature, type BrowserTabNote, BrowserTabNotes } from "./BrowserTabNotes.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";

const MAX_TRACKED_TABS = 500;
/** Past this many distinct sites a tab's count stops growing; `siteCount` then reads as at least. */
const MAX_SITES_PER_TAB = 200;
/** Chromium's error names, such as ERR_NAME_NOT_RESOLVED; any other description stays home. */
const CHROMIUM_ERROR = /^(?:net::)?(ERR_[A-Z0-9_]{1,60})$/u;

interface TabState {
  /** Who opened the tab; `takenOver` says a person then took over an agent's tab. */
  owner: "agent" | "user";
  takenOver: boolean;
  /** Another tab's page opened this one. */
  popup: boolean;
  /** The Scient feature that opened the tab, once it says so (after the tab opened). */
  openedFor: BrowserFeature | undefined;
  runtime: string;
  headless: boolean;
  profile: "main" | "incognito" | "other";
  openedAt: number;
  loadStartedAt: number | undefined;
  /** The current navigation already reported its failure; the desktop repeats it on later reports. */
  failureReported: boolean;
  loads: number;
  failures: number;
  readonly sites: Set<string>;
}

const profileKind = (snapshot: PreviewSessionSnapshot): TabState["profile"] =>
  snapshot.profileId === undefined || snapshot.profileId === DEFAULT_BROWSER_PROFILE_ID
    ? "main"
    : snapshot.profileId === INCOGNITO_BROWSER_PROFILE_ID
      ? "incognito"
      : "other";

/** What a tab's snapshot says about who opened it and where it runs. */
function describe(state: TabState, snapshot: PreviewSessionSnapshot): void {
  state.owner = snapshot.automationOwner === undefined ? "user" : "agent";
  state.popup = snapshot.openerTabId !== undefined;
  state.runtime = snapshot.runtime ?? "desktop";
  state.headless = snapshot.headless === true;
  state.profile = profileKind(snapshot);
}

export interface BrowserPageObservation {
  readonly name:
    | "browser.page.loaded"
    | "browser.tab.closed"
    | "browser.page.blocked"
    | "browser.download.started"
    | "browser.download.finished";
  readonly properties: Readonly<Record<string, string | number | boolean>>;
}

/** Turns preview events and tab notes into observations; pure, so tests drive it directly. */
export function createBrowserPageMapper() {
  const tabs = new Map<string, TabState>();
  /** Tabs already closed, so a late note does not bring one back. */
  const closedTabs = new Map<string, true>();
  const tabOf = (tabId: string, now: number) => {
    let state = tabs.get(tabId);
    if (state === undefined) {
      state = {
        owner: "user",
        takenOver: false,
        popup: false,
        openedFor: undefined,
        runtime: "desktop",
        headless: false,
        profile: "main",
        openedAt: now,
        loadStartedAt: undefined,
        failureReported: false,
        loads: 0,
        failures: 0,
        sites: new Set(),
      };
      rememberBounded(tabs, tabId, state, MAX_TRACKED_TABS);
    }
    return state;
  };
  const common = (state: TabState) => ({
    owner: state.owner,
    ...(state.takenOver ? { takenOver: true } : {}),
    ...(state.popup ? { popup: true } : {}),
    runtime: state.runtime,
    headless: state.headless,
    profile: state.profile,
  });
  const page = (
    state: TabState,
    now: number,
    url: string,
    fields: Readonly<Record<string, string | number | boolean>>,
  ): BrowserPageObservation => {
    const site = browserSite(url);
    if (site !== undefined && state.sites.size < MAX_SITES_PER_TAB) state.sites.add(site);
    const startedAt = state.loadStartedAt;
    state.loadStartedAt = undefined;
    return {
      name: "browser.page.loaded",
      properties: {
        ...common(state),
        ...(site === undefined ? {} : { site }),
        ...(startedAt === undefined ? {} : { loadMs: Math.max(0, now - startedAt) }),
        ...fields,
      },
    };
  };

  const observe = (event: PreviewEvent, now: number): ReadonlyArray<BrowserPageObservation> => {
    switch (event.type) {
      case "opened":
      case "navigated": {
        if (event.type === "opened") closedTabs.delete(event.tabId);
        const state = tabOf(event.tabId, now);
        describe(state, event.snapshot);
        const status = event.snapshot.navStatus;
        if (status._tag === "Loading") {
          state.loadStartedAt ??= now;
          state.failureReported = false;
          return [];
        }
        // A reload of a title or a same-page update reports Success again without loading.
        if (status._tag !== "Success" || state.loadStartedAt === undefined) return [];
        state.loads += 1;
        return [page(state, now, status.url, { outcome: "loaded" })];
      }
      case "failed": {
        const state = tabOf(event.tabId, now);
        if (state.failureReported) return [];
        state.failureReported = true;
        const download = event.download !== undefined;
        if (!download) state.failures += 1;
        const errorName = CHROMIUM_ERROR.exec(event.description.trim())?.[1];
        return [
          page(state, now, event.url, {
            outcome: download ? "download" : "failed",
            errorCode: event.code,
            // Only the server browser supplies this fixed marker from its page crash event.
            ...(state.runtime === "server" &&
            !download &&
            event.code === -2 &&
            event.description === "Page crashed"
              ? { rendererCrashed: true }
              : {}),
            ...(errorName === undefined ? {} : { errorName }),
          }),
        ];
      }
      case "closed": {
        const state = tabs.get(event.tabId);
        tabs.delete(event.tabId);
        rememberBounded(closedTabs, event.tabId, true, MAX_TRACKED_TABS);
        if (state === undefined) return [];
        return [
          {
            name: "browser.tab.closed",
            properties: {
              ...common(state),
              ...(state.openedFor === undefined ? {} : { openedFor: state.openedFor }),
              lifetimeMs: Math.max(0, now - state.openedAt),
              pageLoads: state.loads,
              pageFailures: state.failures,
              siteCount: state.sites.size,
            },
          },
        ];
      }
      default:
        return [];
    }
  };

  /** A note can arrive before the tab's own events: notes and events travel separately. */
  const observeNote = (
    note: BrowserTabNote,
    now: number,
  ): ReadonlyArray<BrowserPageObservation> => {
    switch (note.type) {
      case "taken-over": {
        const state = tabs.get(note.tabId);
        if (state?.owner === "agent") state.takenOver = true;
        return [];
      }
      case "opened-for":
        if (!closedTabs.has(note.tabId)) tabOf(note.tabId, now).openedFor = note.feature;
        return [];
      case "blocked": {
        const state = tabs.get(note.tabId);
        const site = browserSite(note.url);
        return [
          {
            name: "browser.page.blocked",
            properties: {
              ...(state === undefined ? {} : common(state)),
              ...(site === undefined ? {} : { site }),
              block: note.block,
              openedFor: note.feature,
            },
          },
        ];
      }
      case "download-started":
        return [
          {
            name: "browser.download.started",
            properties: { runtime: "server", downloadRef: note.downloadRef },
          },
        ];
      case "download": {
        const state = tabs.get(note.tabId);
        const fileSite = browserSite(note.url);
        const site =
          fileSite === undefined || fileSite === "internal" ? browserSite(note.pageUrl) : fileSite;
        return [
          {
            name: "browser.download.finished",
            properties: {
              ...(state === undefined ? {} : common(state)),
              ...(state?.openedFor === undefined ? {} : { openedFor: state.openedFor }),
              ...(site === undefined ? {} : { site }),
              downloadRef: note.downloadRef,
              outcome: note.outcome,
              ...(note.sizeBytes === undefined ? {} : { sizeBytes: note.sizeBytes }),
            },
          },
        ];
      }
    }
  };
  return {
    observe,
    observeNote,
    clear: () => {
      tabs.clear();
      closedTabs.clear();
    },
  };
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const analytics = yield* AnalyticsService;
    if (!(yield* ScientAnalyticsAvailability).available) return;
    const manager = yield* PreviewManager;
    const board = yield* BrowserTabNotes;
    const mapper = createBrowserPageMapper();
    const record = (observations: ReadonlyArray<BrowserPageObservation>) =>
      Effect.forEach(observations, (observation) =>
        analytics.record(observation.name, observation.properties),
      );
    const events = yield* manager.subscribeEvents;
    yield* PubSub.take(events).pipe(
      Effect.flatMap((event) =>
        Effect.flatMap(Clock.currentTimeMillis, (now) => record(mapper.observe(event, now))),
      ),
      Effect.catchCause((cause) => Effect.logDebug("A browser page was not counted", { cause })),
      Effect.forever,
      Effect.forkScoped,
    );
    // Writers only enqueue, so a note never waits on analytics.
    const notes = yield* Queue.unbounded<BrowserTabNote>();
    yield* Effect.acquireRelease(
      Effect.sync(() => board.listen((note) => Queue.offerUnsafe(notes, note))),
      (stop) => Effect.sync(stop),
    );
    yield* Queue.take(notes).pipe(
      Effect.flatMap((note) =>
        Effect.flatMap(Clock.currentTimeMillis, (now) => record(mapper.observeNote(note, now))),
      ),
      Effect.catchCause((cause) => Effect.logDebug("A browser note was not counted", { cause })),
      Effect.forever,
      Effect.forkScoped,
    );
  }),
);
