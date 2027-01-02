import { describe, expect, it, vi } from "vite-plus/test";

import {
  openAppWindow,
  sharedLocalStorage,
  type SharedLocalStorage,
} from "../../../test/scientAppWindows";
import "../../../test/scientWindowPackages";
import { PERSISTED_STATE_KEY, type PersistedUiState } from "../../uiStateStore";

async function openUiStateWindow(storage: SharedLocalStorage) {
  const appWindow = await openAppWindow(storage, () => import("../../uiStateStore"));
  return {
    store: appWindow.module.useUiStateStore,
    save: appWindow.unload,
    receiveStorageEvent: () => appWindow.receiveStorageEvent(PERSISTED_STATE_KEY),
    [Symbol.dispose]: appWindow[Symbol.dispose],
  };
}

function stored(storage: SharedLocalStorage): PersistedUiState {
  return JSON.parse(storage.getItem(PERSISTED_STATE_KEY) ?? "{}") as PersistedUiState;
}

describe("UI state across app windows", () => {
  it("keeps another window's sidebar order when a stale window saves, then adopts it", async () => {
    const storage = sharedLocalStorage();
    storage.setItem(PERSISTED_STATE_KEY, JSON.stringify({ projectOrder: ["a", "b", "c"] }));
    using first = await openUiStateWindow(storage);
    using second = await openUiStateWindow(storage);

    first.store.getState().reorderProjects(
      ["a", "b", "c"].map((physicalProjectKey) => ({
        memberProjects: [{ physicalProjectKey, workspaceRoot: "/" + physicalProjectKey }],
      })),
      2,
      0,
    );
    first.save();
    second.store.getState().setPullRequestMergeMethod("squash");
    second.save();
    expect(stored(storage)).toMatchObject({
      projectOrder: ["c", "a", "b"],
      pullRequestMergeMethod: "squash",
    });

    second.receiveStorageEvent();
    expect(second.store.getState().projectOrder).toEqual(["c", "a", "b"]);
    // Adopting alone must not write a potentially stale snapshot back.
    const write = vi.spyOn(storage, "setItem");
    second.save();
    expect(write).not.toHaveBeenCalled();
  });

  it("adopts another window's save except a field this window has not saved yet", async () => {
    const storage = sharedLocalStorage();
    using first = await openUiStateWindow(storage);
    using second = await openUiStateWindow(storage);

    second.store.getState().setPullRequestMergeMethod("rebase");
    first.store.getState().setPullRequestMergeMethod("squash");
    first.store.getState().setProjectExpanded("project", false);
    first.save();
    second.receiveStorageEvent();
    expect(second.store.getState().projectExpandedById).toEqual({ project: false });
    expect(second.store.getState().pullRequestMergeMethod).toBe("rebase");

    second.save();
    expect(stored(storage)).toMatchObject({
      projectExpandedById: { project: false },
      pullRequestMergeMethod: "rebase",
    });
  });

  it("saves the later visit of either window, and an unread mark made here", async () => {
    const storage = sharedLocalStorage();
    storage.setItem(
      PERSISTED_STATE_KEY,
      JSON.stringify({
        threadLastVisitedAtById: {
          visited: "2026-10-30T10:00:00.000Z",
          unread: "2026-10-30T12:00:00.000Z",
        },
      }),
    );
    using first = await openUiStateWindow(storage);
    using second = await openUiStateWindow(storage);

    first.store.getState().markThreadVisited("visited", "2026-10-30T12:00:00.000Z");
    first.store.getState().markThreadVisited("unread", "2026-10-30T13:00:00.000Z");
    first.save();
    second.store.getState().markThreadVisited("visited", "2026-10-30T11:00:00.000Z");
    second.store.getState().markThreadUnread("unread", "2026-10-30T11:00:00.000Z");
    second.save();

    expect(stored(storage).threadLastVisitedAtById).toEqual({
      visited: "2026-10-30T12:00:00.000Z",
      unread: "2026-10-30T10:59:59.999Z",
    });
  });

  it("defers a save on a failed read and merges pending changes on the next save", async () => {
    const storage = sharedLocalStorage();
    using first = await openUiStateWindow(storage);
    using second = await openUiStateWindow(storage);
    first.store.getState().setSidebarProjectScopeKeys(["other"]);
    first.store.getState().setPullRequestMergeMethod("squash");
    first.save();
    const before = storage.getItem(PERSISTED_STATE_KEY);

    second.store.getState().setProjectExpanded("local", false);
    const read = vi.spyOn(storage, "getItem").mockImplementation(() => {
      throw new Error("Storage temporarily unavailable");
    });
    second.save();
    read.mockRestore();
    expect(storage.getItem(PERSISTED_STATE_KEY)).toBe(before);

    first.store.getState().setPullRequestMergeMethod("rebase");
    first.save();
    second.store.getState().setDefaultAdvertisedEndpointKey("endpoint");
    second.save();
    expect(stored(storage)).toMatchObject({
      sidebarProjectScopeKeys: ["other"],
      pullRequestMergeMethod: "rebase",
      projectExpandedById: { local: false },
      defaultAdvertisedEndpointKey: "endpoint",
    });
  });

  it("retries a failed debounced read on unload without another local edit", async () => {
    const storage = sharedLocalStorage();
    using appWindow = await openUiStateWindow(storage);
    vi.useFakeTimers();
    try {
      appWindow.store.getState().setProjectExpanded("local", false);
      vi.spyOn(storage, "getItem").mockImplementationOnce(() => {
        throw new Error("Storage temporarily unavailable");
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(storage.getItem(PERSISTED_STATE_KEY)).toBeNull();
      storage.setItem(PERSISTED_STATE_KEY, JSON.stringify({ projectOrder: ["b", "a"] }));
      appWindow.save();
      expect(stored(storage)).toMatchObject({
        projectExpandedById: { local: false },
        projectOrder: ["b", "a"],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves legacy preferences after an unavailable initial read", async () => {
    const storage = sharedLocalStorage();
    const legacy = "t3code:renderer-state:v8";
    storage.setItem(legacy, JSON.stringify({ projectOrder: ["b", "a"] }));
    vi.spyOn(storage, "getItem").mockImplementationOnce(() => {
      throw new Error("Storage temporarily unavailable");
    });
    using appWindow = await openUiStateWindow(storage);
    expect(appWindow.store.getState().projectOrder).toEqual([]);
    appWindow.store.getState().setPullRequestMergeMethod("squash");
    appWindow.save();
    expect(stored(storage)).toMatchObject({
      projectOrder: ["b", "a"],
      pullRequestMergeMethod: "squash",
    });
    expect(storage.getItem(legacy)).toBeNull();
  });

  it("saves a change on the next write after a failed one", async () => {
    const storage = sharedLocalStorage();
    storage.setItem(PERSISTED_STATE_KEY, JSON.stringify({ projectOrder: ["a", "b", "c"] }));
    using appWindow = await openUiStateWindow(storage);

    appWindow.store.getState().reorderProjects(
      ["a", "b", "c"].map((physicalProjectKey) => ({
        memberProjects: [{ physicalProjectKey, workspaceRoot: "/" + physicalProjectKey }],
      })),
      2,
      0,
    );
    vi.spyOn(storage, "setItem").mockImplementationOnce(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    appWindow.save();
    expect(stored(storage).projectOrder).toEqual(["a", "b", "c"]);

    appWindow.store.getState().setPullRequestMergeMethod("squash");
    appWindow.save();
    expect(stored(storage)).toMatchObject({
      projectOrder: ["c", "a", "b"],
      pullRequestMergeMethod: "squash",
    });
  });
});
