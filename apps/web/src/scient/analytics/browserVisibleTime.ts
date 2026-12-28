/**
 * A built-in browser tab's time on screen per site. Each `browser.site.viewed` is one on-screen
 * stretch: sent when the tab stops being shown, the window is hidden or the view goes away, so
 * a quit or reload loses at most the stretch in progress. Host names only, never the address,
 * title or page.
 */
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { browserSite } from "@t3tools/shared/scientBrowserSite";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useThreadPreviewState } from "~/previewStateStore";
import { recordScientAnalyticsInContext, scientAnalyticsProductContext } from "./client";

/** A tab that showed more sites than this reports the ones it showed longest. */
const MAX_SITES_PER_TAB = 16;

export interface BrowserSiteView {
  readonly site: string;
  readonly visibleMs: number;
}

/** Sums one tab's on-screen time per site; pure, so tests drive it with their own clock. */
export function createBrowserVisibleTime() {
  const totals = new Map<string, number>();
  let site: string | undefined;
  let since: number | undefined;
  const pause = (now: number) => {
    if (since !== undefined && site !== undefined)
      totals.set(site, (totals.get(site) ?? 0) + Math.max(0, now - since));
    since = undefined;
  };
  return {
    /** The tab now shows `url`, on screen or not. */
    update(onScreen: boolean, url: string | undefined, now: number) {
      pause(now);
      site = url === undefined ? undefined : browserSite(url);
      if (onScreen && site !== undefined) since = now;
    },
    /** The view went away: each site's time, longest first; counting starts again from zero. */
    end(now: number): ReadonlyArray<BrowserSiteView> {
      pause(now);
      const views = [...totals.entries()]
        .filter(([, visibleMs]) => visibleMs > 0)
        .toSorted((left, right) => right[1] - left[1])
        .slice(0, MAX_SITES_PER_TAB)
        .map(([viewed, visibleMs]) => ({ site: viewed, visibleMs }));
      totals.clear();
      return views;
    },
  };
}

/** Reports a hosted tab's on-screen time per site each time it leaves the screen. */
export function useBrowserVisibleTime(
  threadRef: ScopedThreadRef,
  tabId: string,
  shown: boolean,
): void {
  const snapshot = useThreadPreviewState(threadRef).sessions[tabId];
  const url = snapshot?.navStatus._tag === "Idle" ? undefined : snapshot?.navStatus.url;
  const [tracker] = useState(createBrowserVisibleTime);
  // The consent context in force when the tab came on screen; unset while it is off screen.
  const stretch = useRef<{ readonly context: string | undefined }>(undefined);
  const track = useEffectEvent((tabShown: boolean, tabUrl: string | undefined) => {
    const onScreen = tabShown && document.visibilityState !== "hidden";
    if (onScreen && stretch.current === undefined)
      stretch.current = { context: scientAnalyticsProductContext(threadRef.environmentId) };
    tracker.update(onScreen, tabUrl, Date.now());
  });
  const refresh = useEffectEvent(() => track(shown, url));
  const report = useEffectEvent(() => {
    const context = stretch.current?.context;
    stretch.current = undefined;
    const views = tracker.end(Date.now());
    if (context === undefined) return;
    const profileId = snapshot?.profileId;
    const tab = {
      owner: snapshot?.automationOwner === undefined ? "user" : "agent",
      runtime: snapshot?.runtime ?? "desktop",
      profile:
        profileId === undefined || profileId === DEFAULT_BROWSER_PROFILE_ID
          ? "main"
          : profileId === INCOGNITO_BROWSER_PROFILE_ID
            ? "incognito"
            : "other",
    };
    for (const view of views)
      recordScientAnalyticsInContext(threadRef.environmentId, context, {
        name: "browser.site.viewed",
        properties: { ...tab, site: view.site, visibleMs: view.visibleMs },
      });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- feeds the tab's shown state and address to its on-screen time
  useEffect(() => {
    track(shown, url);
    if (!shown) report();
  }, [shown, url]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows window visibility and reports the tab's on-screen time when its view goes away
  useEffect(() => {
    const onVisibility = () => {
      refresh();
      if (document.visibilityState === "hidden") report();
    };
    const onPageHide = () => report();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      report();
    };
  }, []);
}
