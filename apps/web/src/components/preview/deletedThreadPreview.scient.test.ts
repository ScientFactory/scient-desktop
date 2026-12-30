import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  PreviewEvent,
  PreviewListResult,
  PreviewSessionSnapshot,
} from "@t3tools/contracts/preview";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  __testing,
  clearThreadPreviewState,
  readThreadPreviewState,
  resetPreviewStateForTests,
} from "~/previewStateStore";
import { previewEnvironment } from "~/state/preview";

import { createPreviewSessionSyncAtom, desktopHostedPreviewSyncAtom } from "./usePreviewSession";

const environmentId = EnvironmentId.make("env-deleted-preview");
const thread = (id: string) => scopeThreadRef(environmentId, ThreadId.make(id));
const tab = (threadId: ThreadId): PreviewSessionSnapshot => ({
  threadId,
  tabId: "tab",
  navStatus: { _tag: "Success", url: "https://example.test/", title: "Page" },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-01-01T00:00:00.000Z",
  runtime: "server",
});
const event = (type: "navigated" | "closed", threadId: ThreadId, revision: number) => {
  const base = {
    threadId,
    tabId: "tab",
    createdAt: "2026-01-01T00:00:01.000Z",
    serverEpoch: "epoch",
    revision,
  };
  return AsyncResult.success<PreviewEvent>(
    type === "closed" ? { type, ...base } : { type, ...base, snapshot: tab(threadId) },
  );
};
const list = (threadId: ThreadId): PreviewListResult => ({
  sessions: [tab(threadId)],
  serverEpoch: "epoch",
  revision: 1,
});
const nothing = __testing.EMPTY_THREAD_PREVIEW_STATE;

afterEach(() => {
  vi.useRealTimers();
  resetPreviewStateForTests();
});

it.each(["mounted", "idle"])("stops a deleted thread's %s sync until it expires", async (mode) => {
  vi.useFakeTimers();
  const ref = thread(mode);
  const listAtom = Atom.make<AsyncResult.AsyncResult<PreviewListResult>>(
    AsyncResult.success(list(ref.threadId)),
  ).pipe(Atom.keepAlive);
  const eventsAtom = Atom.make<AsyncResult.AsyncResult<PreviewEvent>>(AsyncResult.initial()).pipe(
    Atom.keepAlive,
  );
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const syncAtom = createPreviewSessionSyncAtom({
    list: () => listAtom,
    events: () => eventsAtom,
    idleTtlMs: 10_000,
  })(scopedThreadKey(ref));
  const listeners = () =>
    [listAtom, eventsAtom].map((atom) => registry.getNodes().get(atom)?.listeners.size ?? 0);

  let unmount = registry.mount(syncAtom);
  await Promise.resolve();
  expect(Object.keys(readThreadPreviewState(ref).sessions)).toEqual(["tab"]);
  if (mode === "idle") {
    unmount();
    await vi.advanceTimersByTimeAsync(1_000);
  }

  clearThreadPreviewState(ref);
  expect(listeners()).toEqual([0, 0]);
  registry.set(eventsAtom, event("closed", ref.threadId, 2));
  registry.set(listAtom, AsyncResult.success({ ...list(ref.threadId), revision: 2 }));
  // The view can still render before navigation leaves the deleted thread.
  const remount = registry.mount(syncAtom);
  await Promise.resolve();
  expect(readThreadPreviewState(ref)).toBe(nothing);

  unmount();
  remount();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(registry.has(syncAtom)).toBe(false);
  unmount = registry.mount(syncAtom);
  await Promise.resolve();
  expect(readThreadPreviewState(ref).listLoaded).toBe(true);
  unmount();
});

it("releases a deleted thread's background sync and ignores its late page events", async () => {
  const ref = thread("background");
  const other = thread("other");
  const listAtom = (threadId: ThreadId) =>
    previewEnvironment.list({ environmentId, input: { threadId } });
  const eventAtom = previewEnvironment.events({ environmentId, input: {} });
  const registry = AtomRegistry.make({
    initialValues: [
      [eventAtom, event("navigated", ref.threadId, 1), { skipInitialRun: true }],
      [listAtom(ref.threadId), AsyncResult.success(list(ref.threadId)), { skipInitialRun: true }],
      [
        listAtom(other.threadId),
        AsyncResult.success(list(other.threadId)),
        { skipInitialRun: true },
      ],
    ],
  });
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const events = registry.ensureNode(eventAtom);
  const listNode = (threadId: ThreadId) => registry.ensureNode(listAtom(threadId));
  using _host = {
    [Symbol.dispose]: registry.mount(desktopHostedPreviewSyncAtom(environmentId)),
  };
  await vi.waitFor(() =>
    expect(Object.keys(readThreadPreviewState(ref).sessions)).toEqual(["tab"]),
  );

  clearThreadPreviewState(ref);
  expect(listNode(ref.threadId).listeners.size).toBe(0);
  events.setInitialValue(event("navigated", ref.threadId, 2));
  events.setInitialValue(event("closed", ref.threadId, 3));
  expect(readThreadPreviewState(ref)).toBe(nothing);
  expect(listNode(ref.threadId).listeners.size).toBe(0);

  events.setInitialValue(event("navigated", other.threadId, 4));
  await vi.waitFor(() =>
    expect(Object.keys(readThreadPreviewState(other).sessions)).toEqual(["tab"]),
  );
});
