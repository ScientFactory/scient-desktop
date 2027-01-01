import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ClientSettings } from "@t3tools/contracts/settings";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { persistClientSettingsUpdate, useClientSettings } from "~/hooks/useSettings";

/**
 * The Favorites row's key in the sidebar's stored project scope. It sits beside project keys, so
 * Favorites keeps the scope's per-window persistence; it names no project, so a client without
 * Favorites drops it like a missing project.
 */
export const FAVORITES_SCOPE_KEY = "scient:favorites";

/** The stored scope split into the Favorites row and the project keys. */
export function splitFavoritesScope(keys: readonly string[]): {
  readonly favorites: boolean;
  readonly projectKeys: readonly string[];
} {
  if (!keys.includes(FAVORITES_SCOPE_KEY)) return { favorites: false, projectKeys: keys };
  return { favorites: true, projectKeys: keys.filter((key) => key !== FAVORITES_SCOPE_KEY) };
}

type FavoriteThreads = ClientSettings["sidebarFavoriteThreads"];

const EMPTY_KEYS: ReadonlySet<string> = new Set();
const keySetByList = new WeakMap<FavoriteThreads, ReadonlySet<string>>();

/** Scoped thread keys of the starred threads; one set per stored list. */
function favoriteThreadKeySet(favorites: FavoriteThreads): ReadonlySet<string> {
  if (favorites.length === 0) return EMPTY_KEYS;
  let keys = keySetByList.get(favorites);
  if (keys === undefined) {
    keys = new Set(favorites.map((ref) => scopedThreadKey(ref)));
    keySetByList.set(favorites, keys);
  }
  return keys;
}

const selectFavorites = (settings: ClientSettings) => settings.sidebarFavoriteThreads;

export function useFavoriteThreadKeys(): ReadonlySet<string> {
  return favoriteThreadKeySet(useClientSettings(selectFavorites));
}

export function useIsThreadFavorite(ref: ScopedThreadRef | null): boolean {
  return useClientSettings((settings) =>
    ref === null
      ? false
      : settings.sidebarFavoriteThreads.some(
          (favorite) =>
            favorite.environmentId === ref.environmentId && favorite.threadId === ref.threadId,
        ),
  );
}

/** The starred list with `refs` starred or unstarred; each thread appears at most once. */
export function withThreadsFavorite(
  favorites: FavoriteThreads,
  refs: readonly ScopedThreadRef[],
  favorite: boolean,
): FavoriteThreads {
  const changed = new Map(refs.map((ref) => [scopedThreadKey(ref), ref] as const));
  const kept = favorites.filter((entry) => !changed.has(scopedThreadKey(entry)));
  if (!favorite) return kept.length === favorites.length ? favorites : kept;
  return [
    ...kept,
    ...[...changed.values()].map((ref) => ({
      environmentId: ref.environmentId,
      threadId: ref.threadId,
    })),
  ];
}

/** Stars or unstars threads, reapplied to newer settings another window saved meanwhile. */
export function setThreadsFavorite(
  refs: readonly ScopedThreadRef[],
  favorite: boolean,
): Promise<unknown> {
  return persistClientSettingsUpdate((current) => ({
    ...current,
    sidebarFavoriteThreads: withThreadsFavorite(current.sidebarFavoriteThreads, refs, favorite),
  }));
}

export function toggleThreadFavorite(ref: ScopedThreadRef, favorite: boolean): Promise<unknown> {
  return setThreadsFavorite([ref], !favorite);
}
