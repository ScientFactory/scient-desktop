import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { FAVORITES_SCOPE_KEY, splitFavoritesScope, withThreadsFavorite } from "./threadFavorites";

const ref = (environmentId: string, threadId: string) => ({
  environmentId: EnvironmentId.make(environmentId),
  threadId: ThreadId.make(threadId),
});

describe("splitFavoritesScope", () => {
  it("keeps a scope without Favorites as it is", () => {
    const keys = ["local:/a", "local:/b"];
    expect(splitFavoritesScope(keys)).toEqual({ favorites: false, projectKeys: keys });
    expect(splitFavoritesScope([])).toEqual({ favorites: false, projectKeys: [] });
  });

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
  it("stars each thread once, also when it is starred again or listed twice", () => {
    const starred = withThreadsFavorite([ref("local", "a")], [ref("local", "a")], true);
    expect(starred).toEqual([ref("local", "a")]);
    expect(
      withThreadsFavorite([], [ref("local", "b"), ref("local", "b"), ref("local", "c")], true),
    ).toEqual([ref("local", "b"), ref("local", "c")]);
  });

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
