import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { FAVORITES_SCOPE_KEY, splitFavoritesScope, withThreadsFavorite } from "./threadFavorites";

const ref = (environmentId: string, threadId: string) => ({
  environmentId: EnvironmentId.make(environmentId),
  threadId: ThreadId.make(threadId),
});

describe("splitFavoritesScope", () => {
  it("separates Favorites from the chosen projects wherever it sits", () => {
    expect(splitFavoritesScope([FAVORITES_SCOPE_KEY])).toEqual({
      favorites: true,
      projectKeys: [],
    });
    expect(splitFavoritesScope(["local:/a", FAVORITES_SCOPE_KEY, "local:/b"])).toEqual({
      favorites: true,
      projectKeys: ["local:/a", "local:/b"],
    });
  });
});

describe("withThreadsFavorite", () => {
  it("tells environments apart: the same thread id on another machine is another thread", () => {
    const favorites = withThreadsFavorite([ref("local", "a")], [ref("remote", "a")], true);
    expect(favorites).toEqual([ref("local", "a"), ref("remote", "a")]);
    expect(withThreadsFavorite(favorites, [ref("remote", "a")], false)).toEqual([
      ref("local", "a"),
    ]);
  });

  it("unstars only the named threads and keeps the list when none was starred", () => {
    const favorites = [ref("local", "a"), ref("local", "b")];
    expect(withThreadsFavorite(favorites, [ref("local", "a")], false)).toEqual([ref("local", "b")]);
    expect(withThreadsFavorite(favorites, [ref("local", "z")], false)).toBe(favorites);
  });
});
