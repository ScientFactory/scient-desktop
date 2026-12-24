import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { setThreadsFavorite } from "./threadFavorites";

export type FavoriteMenuId = "favorite" | "unfavorite";

/** Unstars when every thread is starred, otherwise stars them all. */
export function favoriteMenuItem(
  allFavorite: boolean,
  resolve: MessageResolver,
): ContextMenuItem<FavoriteMenuId> {
  return allFavorite
    ? { id: "unfavorite", label: resolve(msg("Remove from favorites")) }
    : { id: "favorite", label: resolve(msg("Add to favorites")) };
}

/** Favorites are this client's own, so they need no grant on the thread's server. */
function isFavoriteMenuId(id: string): id is FavoriteMenuId {
  return id === "favorite" || id === "unfavorite";
}

export function handleFavoriteMenuAction(id: string, refs: readonly ScopedThreadRef[]): boolean {
  if (!isFavoriteMenuId(id)) return false;
  void setThreadsFavorite(refs, id === "favorite");
  return true;
}
