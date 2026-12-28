import type { StoreApi } from "zustand";

import { layoutStorage } from "./windowPreferences";
import { createJSONStorage } from "zustand/middleware";
import { createTabMergedStorage } from "../../lib/storage";
import type { ThreadRightPanelState } from "../../rightPanelStore";
import { onStorageKey, readStoredState, stableJson } from "./crossWindowMerge";

type Entries<V> = Readonly<Record<string, V>>;
type ThreadPanel = ThreadRightPanelState;

interface RightPanelMemory {
  readonly byThreadKey: Record<string, ThreadPanel>;
}

type PersistedStore<S> = StoreApi<S> & {
  readonly persist: { readonly getOptions: () => { readonly partialize?: (state: S) => unknown } };
};

const NO_ENTRY: ThreadPanel = { isOpen: false, activeSurfaceId: null, surfaces: [] };

/** Each window's view of a thread's tabs; the rest of the entry is shared. */
function splitView(entry: ThreadPanel | undefined) {
  const { isOpen, activeSurfaceId, maximized = false, ...tabs } = entry ?? NO_ENTRY;
  return { view: { isOpen, activeSurfaceId, maximized }, tabs };
}

const tabsKey = (entry: ThreadPanel | undefined) => stableJson(splitView(entry).tabs);
const NO_TABS = tabsKey(undefined);

const entryKey = (entry: ThreadPanel | undefined) =>
  entry === undefined ? "" : stableJson(splitView(entry));

/** `theirs`'s tabs as `own` showed them; a tab closed elsewhere gives way to its neighbour. */
function withOwnView(
  own: ThreadPanel | undefined,
  theirs: ThreadPanel | undefined,
): ThreadPanel | undefined {
  if (tabsKey(theirs) === NO_TABS) return undefined;
  const { view: theirView, tabs } = splitView(theirs);
  const { surfaces } = tabs;
  const exists = (id: string | null): id is string =>
    id !== null && surfaces.some((surface) => surface.id === id);
  const ownActive = own?.activeSurfaceId ?? null;
  const ownIndex = own?.surfaces.findIndex((surface) => surface.id === ownActive) ?? -1;
  const activeSurfaceId = exists(ownActive)
    ? ownActive
    : ownIndex >= 0 && surfaces.length > 0
      ? surfaces[Math.min(ownIndex, surfaces.length - 1)]!.id
      : exists(theirView.activeSurfaceId)
        ? theirView.activeSurfaceId
        : (surfaces[0]?.id ?? null);
  return {
    ...tabs,
    isOpen: (own?.isOpen ?? false) && surfaces.length > 0,
    activeSurfaceId,
    ...(own?.maximized ? { maximized: true as const } : {}),
  };
}

function mergeThreadPanels(
  local: Entries<ThreadPanel>,
  synced: Entries<ThreadPanel>,
  stored: Entries<ThreadPanel>,
): Entries<ThreadPanel> {
  let next: Record<string, ThreadPanel> | null = null;
  for (const key of new Set([...Object.keys(local), ...Object.keys(stored)])) {
    const own = Object.hasOwn(local, key) ? local[key] : undefined;
    const base = Object.hasOwn(synced, key) ? synced[key] : undefined;
    if (tabsKey(own) !== tabsKey(base)) continue;
    const value = withOwnView(own, Object.hasOwn(stored, key) ? stored[key] : undefined);
    if (entryKey(value) === entryKey(own)) continue;
    next ??= { ...local };
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next ?? local;
}

/** Applies the persisted entries that `merged` changed to the in-memory record. */
function patchEntries<V>(
  memory: Record<string, V>,
  local: Entries<V>,
  merged: Entries<V>,
): Record<string, V> {
  if (merged === local) return memory;
  const next = { ...memory };
  for (const key of new Set([...Object.keys(local), ...Object.keys(merged)])) {
    const value = merged[key];
    if (value === local[key]) continue;
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

/**
 * App windows share each thread's side panel tabs, while each window keeps its own view of them:
 * the selected tab, whether the panel is open or maximized, and the thread details panel. A save
 * keeps what other windows changed, and a window adopts other windows' tab changes.
 */
export function createRightPanelWindowSync(options: {
  readonly key: string;
  readonly version: number;
}) {
  // Desktop windows have independent strips. Web clients share the tabs, keeping their own view.
  if (typeof window !== "undefined" && window.desktopBridge?.additionalAppWindow !== undefined) {
    return {
      storage: createJSONStorage<Record<string, Record<string, unknown>>>(layoutStorage),
      attach: () => {},
      forget: () => {},
    };
  }
  const storage = createTabMergedStorage({
    mergeChanged: (field, value, previous, stored) => {
      if (field !== "byThreadKey") return value;
      const own = value as ThreadPanel;
      if (tabsKey(own) !== tabsKey(previous as ThreadPanel)) return own;
      return withOwnView(own, stored as ThreadPanel | undefined);
    },
  });

  return {
    forget: storage.forget,
    storage,
    attach: <S extends RightPanelMemory>(store: PersistedStore<S>): void => {
      onStorageKey(options.key, () => {
        const stored = readStoredState(
          window.localStorage,
          options.key,
          options.version,
        ) as RightPanelMemory | null;
        if (!stored) return;
        const state = store.getState();
        const partialize = store.persist.getOptions().partialize;
        const local = (partialize ? partialize(state) : state) as RightPanelMemory;
        const baseline = storage.baseline()?.byThreadKey as Entries<ThreadPanel> | undefined;
        const merged = mergeThreadPanels(
          local.byThreadKey,
          baseline ?? {},
          stored.byThreadKey ?? {},
        );
        if (merged === local.byThreadKey) return;
        store.setState({
          byThreadKey: patchEntries(state.byThreadKey, local.byThreadKey, merged),
        } as Partial<S>);
      });
    },
  };
}
