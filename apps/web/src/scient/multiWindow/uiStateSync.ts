import type { StoreApi } from "zustand";

import type { PersistedUiState, UiState } from "../../uiStateStore";
import {
  createCrossWindowStateSync,
  mergeWindowEntries,
  mergeWindowValue,
  onStorageKey,
  sameJson,
} from "./crossWindowMerge";

const UI_STATE_FIELDS = [
  "projectExpandedById",
  "projectOrder",
  "sidebarProjectScopeKeys",
  "threadLastVisitedAtById",
  "defaultAdvertisedEndpointKey",
  "pullRequestMergeMethod",
] as const satisfies ReadonlyArray<keyof UiState>;

/** A visit in either window counts; a thread marked unread here since the last save stays unread. */
const resolveThreadVisit =
  (unreadHere: ReadonlySet<string>) =>
  (
    local: string | undefined,
    synced: string | undefined,
    stored: string | undefined,
    threadId: string,
  ): string | undefined => {
    if (local === undefined || stored === undefined || unreadHere.has(threadId)) return local;
    const visitedHere = synced === undefined || Date.parse(local) > Date.parse(synced);
    return visitedHere && Date.parse(stored) > Date.parse(local) ? stored : local;
  };

function mergeUiState(
  local: UiState,
  synced: UiState,
  stored: UiState,
  localOnlyProjectExpansionKeys: ReadonlySet<string>,
  unreadHere: ReadonlySet<string>,
): UiState {
  const value = <K extends keyof UiState>(field: K) =>
    mergeWindowValue(local[field], synced[field], stored[field]);
  const merged: UiState = {
    projectExpandedById: mergeWindowEntries(
      local.projectExpandedById,
      synced.projectExpandedById,
      stored.projectExpandedById,
      { isLocalOnly: (key) => localOnlyProjectExpansionKeys.has(key) },
    ),
    projectOrder: value("projectOrder"),
    sidebarProjectScopeKeys: value("sidebarProjectScopeKeys"),
    threadLastVisitedAtById: mergeWindowEntries(
      local.threadLastVisitedAtById,
      synced.threadLastVisitedAtById,
      stored.threadLastVisitedAtById,
      { resolveChanged: resolveThreadVisit(unreadHere) },
    ),
    defaultAdvertisedEndpointKey: value("defaultAdvertisedEndpointKey"),
    pullRequestMergeMethod: value("pullRequestMergeMethod"),
  };
  return UI_STATE_FIELDS.every((field) => merged[field] === local[field]) ? local : merged;
}

function pickUiState(state: UiState): UiState {
  return Object.fromEntries(
    UI_STATE_FIELDS.map((field) => [field, state[field]]),
  ) as unknown as UiState;
}

export function createUiStateWindowSync(options: {
  readonly key: string;
  readonly parse: (persisted: PersistedUiState) => UiState;
  readonly persist: (state: UiState) => void;
  readonly localOnlyProjectExpansionKeys: ReadonlyArray<string>;
}) {
  const localOnlyKeys = new Set(options.localOnlyProjectExpansionKeys);
  // Threads marked unread here since the last save; that mark beats another window's visit.
  const unreadHere = new Set<string>();
  // Each window keeps its own project scope. Storage holds the latest one chosen in any
  // window, which new windows and the next launch start from.
  const desktop =
    typeof window !== "undefined" && window.desktopBridge?.additionalAppWindow !== undefined;
  let ownExpanded: UiState["projectExpandedById"] | undefined;
  let ownScope: string[] | null = null;
  const readRaw = (): string | null => {
    try {
      return typeof window === "undefined" ? null : window.localStorage.getItem(options.key);
    } catch {
      return null;
    }
  };
  const parseStored = (raw: string | null): UiState | null => {
    try {
      return raw ? options.parse(JSON.parse(raw) as PersistedUiState) : null;
    } catch {
      return null;
    }
  };
  const sync = createCrossWindowStateSync<UiState>({
    read: () => parseStored(readRaw()),
    merge: (local, synced, stored) =>
      mergeUiState(
        local,
        {
          ...synced,
          projectExpandedById: ownExpanded ?? synced.projectExpandedById,
          sidebarProjectScopeKeys: ownScope ?? synced.sidebarProjectScopeKeys,
        },
        stored,
        localOnlyKeys,
        unreadHere,
      ),
    adopt: (local, synced, stored) =>
      mergeUiState(
        local,
        synced,
        {
          ...stored,
          ...(desktop ? { projectExpandedById: local.projectExpandedById } : {}),
          sidebarProjectScopeKeys: local.sidebarProjectScopeKeys,
        },
        localOnlyKeys,
        unreadHere,
      ),
  });

  return {
    /** Records why this window last changed a thread's visit marker. */
    markVisit: (threadId: string, action: "visit" | "unread"): void => {
      if (action === "unread") unreadHere.add(threadId);
      else unreadHere.delete(threadId);
    },
    persist: (state: UiState): void => {
      const local = pickUiState(state);
      const before = readRaw();
      options.persist(sync.mergeForWrite(local));
      const after = readRaw();
      // `persist` swallows write errors (a full quota); a failed write leaves storage as it was.
      if (after !== before) {
        sync.didWrite(local);
        unreadHere.clear();
        if (desktop) ownExpanded = local.projectExpandedById;
      }
      // Storage can already hold this window's choice, so the bytes need not change.
      if (sameJson(parseStored(after)?.sidebarProjectScopeKeys, local.sidebarProjectScopeKeys)) {
        ownScope = local.sidebarProjectScopeKeys;
      }
    },
    attach: <S extends UiState>(store: StoreApi<S>): void => {
      sync.setBaseline(pickUiState(store.getState()));
      if (desktop) ownExpanded = store.getState().projectExpandedById;
      ownScope = store.getState().sidebarProjectScopeKeys;
      onStorageKey(options.key, () => {
        const local = pickUiState(store.getState());
        const merged = sync.adoptStored(local);
        if (merged === local) return;
        const patch: Partial<UiState> = {};
        for (const field of UI_STATE_FIELDS) {
          if (merged[field] !== local[field]) Object.assign(patch, { [field]: merged[field] });
        }
        store.setState(patch as Partial<S>);
      });
    },
  };
}
