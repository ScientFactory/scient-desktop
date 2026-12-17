import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  openAppWindow,
  sharedLocalStorage,
  type SharedLocalStorage,
} from "../../../test/scientAppWindows";
import type { ThreadRightPanelState } from "../../rightPanelStore";

// Each window reloads the store and its own modules; the immutable contracts module is
// evaluated once and shared, as it would be by any two copies of the same app build.
const shared = vi.hoisted(() => ({
  contracts: undefined as Promise<typeof import("@t3tools/contracts")> | undefined,
}));
vi.mock(import("@t3tools/contracts"), (importOriginal) => (shared.contracts ??= importOriginal()));

const RIGHT_PANEL_STORAGE_KEY = "t3code:right-panel-state:v2";
const threadA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const threadB = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-B"));

async function openPanelWindow(storage: SharedLocalStorage) {
  const appWindow = await openAppWindow(storage, () => import("../../rightPanelStore"));
  const { useRightPanelStore } = appWindow.module;
  return {
    store: useRightPanelStore,
    surfaceIds: (ref: typeof threadA) =>
      useRightPanelStore
        .getState()
        .byThreadKey[scopedThreadKey(ref)]?.surfaces.map((surface) => surface.id) ?? [],
    receiveStorageEvent: () => appWindow.receiveStorageEvent(RIGHT_PANEL_STORAGE_KEY),
    [Symbol.dispose]: appWindow[Symbol.dispose],
  };
}

function storedState(storage: SharedLocalStorage) {
  const persisted = JSON.parse(storage.getItem(RIGHT_PANEL_STORAGE_KEY) ?? "{}") as {
    state?: { byThreadKey?: Record<string, ThreadRightPanelState> };
  };
  return persisted.state?.byThreadKey ?? {};
}

function storedThreadKeys(storage: SharedLocalStorage) {
  return Object.keys(storedState(storage)).toSorted();
}

function panelView(window: Awaited<ReturnType<typeof openPanelWindow>>, ref: typeof threadA) {
  const state = window.store.getState().byThreadKey[scopedThreadKey(ref)];
  return {
    isOpen: state?.isOpen,
    activeSurfaceId: state?.activeSurfaceId,
    maximized: state?.maximized ?? false,
  };
}

describe("side panel state across app windows", () => {
  it("keeps another window's thread when a stale window saves, then shows its tabs", async () => {
    const storage = sharedLocalStorage();
    using first = await openPanelWindow(storage);
    using second = await openPanelWindow(storage);

    first.store.getState().openBrowser(threadA, "tab-1");
    second.store.getState().open(threadB, "diff");
    expect(storedThreadKeys(storage)).toEqual(
      [scopedThreadKey(threadA), scopedThreadKey(threadB)].toSorted(),
    );

    expect(second.surfaceIds(threadA)).toEqual([]);
    second.receiveStorageEvent();
    expect(second.surfaceIds(threadA)).toEqual(first.surfaceIds(threadA));
    expect(second.surfaceIds(threadB)).toEqual(["diff"]);
  });

  it("keeps a tab another window added when a window that only switched tabs saves", async () => {
    const storage = sharedLocalStorage();
    using first = await openPanelWindow(storage);
    first.store.getState().open(threadA, "diff");
    first.store.getState().open(threadA, "files");
    using second = await openPanelWindow(storage);

    first.store.getState().open(threadA, "pull-requests");
    second.store.getState().activateSurface(threadA, "diff");

    const stored = storedState(storage)[scopedThreadKey(threadA)];
    expect(stored?.surfaces.map((surface) => surface.id)).toEqual([
      "diff",
      "files",
      "pull-requests",
    ]);
    expect(stored?.activeSurfaceId).toBe("diff");
    first.receiveStorageEvent();
    expect(panelView(first, threadA)).toMatchObject({ activeSurfaceId: "pull-requests" });
  });
});

it("keeps the desktop preview slot, close and restart layout local to each app window", async () => {
  const storage = sharedLocalStorage();
  const secondary = sharedLocalStorage();
  async function desktop(additionalAppWindow: boolean) {
    return openAppWindow(storage, async () => {
      Object.assign(window, { desktopBridge: { additionalAppWindow }, sessionStorage: secondary });
      return (await import("../../rightPanelStore")).useRightPanelStore;
    });
  }
  using a = await desktop(false);
  a.module.getState().openFile(threadA, "paper.pdf", undefined, "preview");
  using b = await desktop(true);
  const key = scopedThreadKey(threadA);
  expect(b.module.getState().byThreadKey[key]).toBeUndefined();
  b.module.getState().openFile(threadA, "paper.pdf", undefined, "preview");
  b.module.getState().setMaximized(threadA, true);
  a.module.getState().openFile(threadA, "notes.md", 23, "preview");
  b.receiveStorageEvent(RIGHT_PANEL_STORAGE_KEY);
  expect(b.module.getState().byThreadKey[key]).toMatchObject({
    activeSurfaceId: "file:paper.pdf",
    maximized: true,
  });
  a.module.getState().closeSurface(threadA, "file:notes.md");
  b.receiveStorageEvent(RIGHT_PANEL_STORAGE_KEY);
  using reload = await desktop(true);
  expect(reload.module.getState().byThreadKey[key]?.activeSurfaceId).toBe("file:paper.pdf");
  using restart = await desktop(false);
  expect(restart.module.getState().byThreadKey[key]?.isOpen ?? false).toBe(false);
});

it("moves a kept file into the drop slot and ignores a receipt for a replaced tab", async () => {
  const storage = sharedLocalStorage();
  using source = await openPanelWindow(storage);
  const store = source.store;
  const key = scopedThreadKey(threadA);
  store.getState().openFile(threadA, "paper.pdf", undefined, "preview");
  const surface = store.getState().byThreadKey[key]!.surfaces[0]!;
  store.getState().open(threadB, "diff");
  store.getState().transferIn(threadB, surface, 0);
  const received = store.getState().byThreadKey[scopedThreadKey(threadB)]!;
  expect(received.surfaces.map((item) => item.id)).toEqual(["file:paper.pdf", "diff"]);
  expect(received.surfaces[0]).not.toHaveProperty("tabMode");
  expect(received.activeSurfaceId).toBe(surface.id);
  store.getState().openFile(threadA, "notes.md", undefined, "preview");
  store.getState().transferOut(threadA, surface);
  expect(store.getState().byThreadKey[key]!.activeSurfaceId).toBe("file:notes.md");
  const current = store.getState().byThreadKey[key]!.surfaces[0]!;
  store.getState().transferOut(threadA, current);
  expect(store.getState().byThreadKey[key]?.surfaces ?? []).toEqual([]);
});
