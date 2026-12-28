import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type * as Atom from "effect/reactivity/Atom";
import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  resetBrowserHistoryForTests,
  startPreviewTitleRecording,
  useBrowserHistoryStore,
} from "./browserHistoryStore";
import { startAgentOpenedPreviews } from "./components/preview/agentOpenedPreviews";
import { usePreviewMiniPlayerStore } from "./previewMiniPlayerStore";
import {
  applyPreviewServerSnapshot,
  beginPreviewSessionClose,
  cancelPreviewSessionClose,
  clearThreadPreviewState,
  onThreadPreviewCleared,
  previewStateAtom,
  previewThreadRefsAtom,
  readActivePreviewSessions,
  readThreadPreviewState,
  reconcilePreviewServerSessions,
  resetPreviewStateForTests,
  type ThreadPreviewState,
  whenPreviewTabClosed,
} from "./previewStateStore";
import { useRightPanelStore } from "./rightPanelStore";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { environmentServerConfigsAtom } from "./state/server";

const environmentId = EnvironmentId.make("env");
const thread = (id: string) => scopeThreadRef(environmentId, ThreadId.make(id));
const url = "https://example.test/";
const tab = (ref: ScopedThreadRef, title: string): PreviewSessionSnapshot => ({
  threadId: ref.threadId,
  tabId: "tab",
  navStatus: { _tag: "Success", url, title },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-01-01T00:00:00.000Z",
  runtime: "server",
  reveal: true,
});
const list = (ref: ScopedThreadRef, revision: number, ...sessions: PreviewSessionSnapshot[]) =>
  reconcilePreviewServerSessions(ref, { serverEpoch: "server", revision, sessions });

function follow() {
  const stack = new DisposableStack();
  const configs = appAtomRegistry.ensureNode(environmentServerConfigsAtom);
  const previous = configs.value();
  const config = {
    environment: { environmentId, capabilities: { serverBrowser: true } },
    settings: DEFAULT_SERVER_SETTINGS,
  } as ServerConfig;
  configs.setInitialValue(new Map([[environmentId, config]]));
  stack.defer(() => configs.setInitialValue(previous));
  stack.defer(startAgentOpenedPreviews());
  stack.defer(startPreviewTitleRecording());
  return stack;
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetPreviewStateForTests();
  resetBrowserHistoryForTests();
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  useRightPanelStore.setState({ byThreadKey: {} });
});

it("releases idle preview observers without forgetting the server baseline, history or a failed close", async () => {
  using _services = follow();
  const ref = thread("reopen");
  const key = scopedThreadKey(ref);
  const atom = previewStateAtom(key);
  const history = useBrowserHistoryStore.getState();
  history.registerThreadProject(ref, "project");
  history.recordVisit("project", url, 1);
  const title = () => useBrowserHistoryStore.getState().byProjectKey.project?.[0]?.title;
  const floating = () => usePreviewMiniPlayerStore.getState().byThreadKey[key]?.content;

  list(ref, 1, tab(ref, "Restored"));
  expect(floating()).toBeUndefined();
  expect(title()).toBe("Restored");
  for (let cycle = 1; cycle <= 20; cycle++) {
    const revision = cycle * 2;
    list(ref, revision);
    expect(floating()).toBeUndefined();
    expect(appAtomRegistry.get(previewThreadRefsAtom).has(key)).toBe(false);
    if (cycle === 1) {
      const idle = readThreadPreviewState(ref);
      await vi.waitFor(() => expect(appAtomRegistry.has(atom)).toBe(false));
      // A new object here would rerender every view that comes back to the thread.
      expect(readThreadPreviewState(ref)).toBe(idle);
    }
    list(ref, revision - 1, tab(ref, "Stale"));
    expect(readThreadPreviewState(ref).snapshot).toBeNull();
    expect(readThreadPreviewState(ref).recentlySeenUrls).toEqual([url]);
    const reopened = tab(ref, `Reopened ${cycle}`);
    list(ref, revision + 1, reopened);
    expect(floating()).toMatchObject({ kind: "browser", tabId: "tab" });
    expect(title()).toBe(`Reopened ${cycle}`);
  }

  const snapshot = readThreadPreviewState(ref).snapshot;
  beginPreviewSessionClose(ref, "tab");
  await vi.waitFor(() => expect(appAtomRegistry.has(atom)).toBe(false));
  applyPreviewServerSnapshot(ref, tab(ref, "Stale close"));
  expect(readThreadPreviewState(ref).snapshot).toBeNull();
  cancelPreviewSessionClose(ref, snapshot, "tab");
  expect(readThreadPreviewState(ref).snapshot).toEqual(snapshot);
  expect(floating()).toBeUndefined();
});

it("does not let a late window election float a restored tab with a reused key", async () => {
  using _services = follow();
  const ref = thread("election");
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const receivesPreviewReveal = vi.fn(() => promise);
  vi.stubGlobal("window", {
    desktopBridge: { additionalAppWindow: false, receivesPreviewReveal },
  });
  list(ref, 1);
  list(ref, 2, tab(ref, "Requested"));
  expect(receivesPreviewReveal).toHaveBeenCalledOnce();
  clearThreadPreviewState(ref);
  list(ref, 1, tab(ref, "Restored"));
  // Resolve both elections in order; the second reveal proves the first reply was drained.
  const later = thread("later");
  list(later, 1);
  list(later, 2, tab(later, "New request"));
  resolve(true);
  await vi.waitFor(() =>
    expect(
      usePreviewMiniPlayerStore.getState().byThreadKey[scopedThreadKey(later)]?.content,
    ).toMatchObject({ kind: "browser", tabId: "tab" }),
  );
  const key = scopedThreadKey(ref);
  expect(usePreviewMiniPlayerStore.getState().byThreadKey[key]).toBeUndefined();
  expect(useRightPanelStore.getState().byThreadKey[key]?.surfaces ?? []).toEqual([]);
});

it("keeps both thread indexes in step when an observer throws or changes the thread again", () => {
  const ref = thread("observed");
  const key = scopedThreadKey(ref);
  const failure = new Error("observer failed");
  const indexed = () => [
    appAtomRegistry.get(previewThreadRefsAtom).has(key),
    key in readActivePreviewSessions(),
  ];
  let onIndex: () => void = () => {
    throw failure;
  };
  using stack = new DisposableStack();
  stack.defer(appAtomRegistry.subscribe(previewThreadRefsAtom, () => onIndex()));

  expect(() => list(ref, 1, tab(ref, "Opened"))).toThrow(failure);
  expect(readThreadPreviewState(ref).snapshot?.tabId).toBe("tab");
  expect(indexed()).toEqual([true, true]);

  onIndex = () => {};
  whenPreviewTabClosed(ref, "tab", () => {
    throw failure;
  });
  expect(() => list(ref, 2)).toThrow(failure);
  expect(readThreadPreviewState(ref)).toMatchObject({ snapshot: null, serverRevision: 2 });
  expect(indexed()).toEqual([false, false]);

  // A newer list applied while the thread is being indexed wins over the one that indexed it.
  onIndex = () => {
    onIndex = () => {};
    list(ref, 4);
  };
  list(ref, 3, tab(ref, "Superseded"));
  expect(readThreadPreviewState(ref)).toMatchObject({ snapshot: null, serverRevision: 4 });
  expect(indexed()).toEqual([false, false]);

  list(ref, 5, tab(ref, "Reopened"));
  whenPreviewTabClosed(ref, "tab", () => {
    list(ref, 7, tab(ref, "Replacement"));
    throw failure;
  });
  expect(() => list(ref, 6)).toThrow(failure);
  expect(readThreadPreviewState(ref)).toMatchObject({ activeTabId: "tab", serverRevision: 7 });
  expect(indexed()).toEqual([true, true]);
});

it("stops all of a deleted thread's work and forgets its tabs even when some of it fails", () => {
  const ref = thread("deleted");
  const failures = [new Error("first stop failed"), new Error("tab observer failed")];
  list(ref, 1, tab(ref, "Open"));
  const lastStop = vi.fn();
  onThreadPreviewCleared(ref, () => {
    removeLast();
    throw failures[0];
  });
  const removeLast = onThreadPreviewCleared(ref, lastStop);
  whenPreviewTabClosed(ref, "tab", () => {
    throw failures[1];
  });

  expect(() => clearThreadPreviewState(ref)).toThrow(expect.objectContaining({ errors: failures }));
  expect(lastStop).toHaveBeenCalledOnce();
  expect(readThreadPreviewState(ref)).toMatchObject({ snapshot: null, listLoaded: false });
  expect(appAtomRegistry.get(previewThreadRefsAtom).has(scopedThreadKey(ref))).toBe(false);
  expect(readActivePreviewSessions()).toEqual({});
});

it("drops deleted and read-only thread nodes across repeated service lifetimes, keeping live tabs", async () => {
  const live = thread("live");
  const liveKey = scopedThreadKey(live);
  const liveTab = tab(live, "Live");
  list(live, 1, liveTab);
  const closed = vi.fn();
  const retired: Array<Atom.Atom<ThreadPreviewState>> = [];
  for (let cycle = 0; cycle < 5; cycle++) {
    using _services = follow();
    for (let i = 0; i < 20; i++) {
      const ref = thread(`${cycle}:${i}`);
      const key = scopedThreadKey(ref);
      retired.push(previewStateAtom(key));
      list(ref, 1, tab(ref, "Temporary"));
      whenPreviewTabClosed(ref, "tab", closed);
      if (i % 2 === 0) beginPreviewSessionClose(ref, "tab");
      clearThreadPreviewState(ref);
      expect(readThreadPreviewState(ref)).toMatchObject({
        listLoaded: false,
        recentlySeenUrls: [],
        suppressedTabIds: new Set(),
      });
      const unread = thread(`read:${cycle}:${i}`);
      retired.push(previewStateAtom(scopedThreadKey(unread)));
      readThreadPreviewState(unread);
    }
    expect([...appAtomRegistry.get(previewThreadRefsAtom).keys()]).toEqual([liveKey]);
    expect(Object.keys(readActivePreviewSessions())).toEqual([liveKey]);
  }
  expect(closed).toHaveBeenCalledTimes(100);
  await vi.waitFor(() => expect(retired.filter((atom) => appAtomRegistry.has(atom))).toEqual([]));
  expect(appAtomRegistry.getNodes().get(previewStateAtom(liveKey))?.listeners.size ?? 0).toBe(0);
  expect(readThreadPreviewState(live).snapshot).toEqual(liveTab);
});
