import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, type OrchestrationV2ShellSnapshot, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  countFavoriteThreads,
  favoriteThreadsMissingFromShell,
  isListedSettledInFavoritesScope,
} from "./favoriteThreadFamilies.logic";

const LOCAL = EnvironmentId.make("local");
const REMOTE = EnvironmentId.make("remote");

// Only the fields the check reads: the shell's rows and whether it cut older settled threads.
function shell(
  threadIds: ReadonlyArray<string>,
  options: { readonly cut?: boolean; readonly removed?: ReadonlyArray<string> } = {},
): EnvironmentShellState {
  const snapshot = {
    threads: threadIds.map((id) => ({ id: ThreadId.make(id) })),
    ...(options.cut === false
      ? {}
      : { olderSettled: { before: "2026-01-01T00:00:00.000Z", asOfSequence: 1, counts: [] } }),
  } as unknown as OrchestrationV2ShellSnapshot;
  return {
    ...EMPTY_SHELL_STATE,
    snapshot: Option.some(snapshot),
    generation: 1,
    removedAt: new Map((options.removed ?? []).map((id) => [ThreadId.make(id), 2] as const)),
  };
}

describe("favoriteThreadsMissingFromShell", () => {
  it("names starred threads a cut shell left out, and only those", () => {
    expect(
      favoriteThreadsMissingFromShell({
        favoriteKeys: ["local:old", "local:here", "remote:old"],
        shells: new Map([
          [LOCAL, shell(["here"])],
          [REMOTE, shell([])],
        ]),
      }),
    ).toEqual(["local:old", "remote:old"]);
  });

  it("reads nothing for environments out of scope, without a cut, or removed this session", () => {
    expect(
      favoriteThreadsMissingFromShell({
        favoriteKeys: ["local:archived", "remote:old", "local:gone"],
        // The remote environment is hidden, so it has no shell here.
        shells: new Map([[LOCAL, shell([], { removed: ["gone"] })]]),
      }),
    ).toEqual(["local:archived"]);
    // A shell that keeps every settled thread holds every starred thread that still lists.
    expect(
      favoriteThreadsMissingFromShell({
        favoriteKeys: ["local:archived"],
        shells: new Map([[LOCAL, shell([], { cut: false })]]),
      }),
    ).toEqual([]);
  });
});

describe("isListedSettledInFavoritesScope", () => {
  const row = (id: string) => ({ environmentId: LOCAL, id: ThreadId.make(id) });
  const belowFrontier = () => false;

  it("lists a starred row below the frontier and keeps the rule for the rest", () => {
    const favorites = new Set(["local:starred"]);
    expect(isListedSettledInFavoritesScope(row("starred"), favorites, belowFrontier)).toBe(true);
    expect(isListedSettledInFavoritesScope(row("other"), favorites, belowFrontier)).toBe(false);
    expect(isListedSettledInFavoritesScope(row("other"), favorites, () => true)).toBe(true);
  });

  it("keeps the frontier rule when Favorites is not in scope", () => {
    expect(isListedSettledInFavoritesScope(row("starred"), null, belowFrontier)).toBe(false);
  });
});

describe("countFavoriteThreads", () => {
  const thread = (id: string, overrides: { archivedAt?: string | null } = {}) => ({
    environmentId: LOCAL,
    id: ThreadId.make(id),
    projectId: "project",
    archivedAt: overrides.archivedAt ?? null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
  });
  const favorites = new Set(["local:loaded", "local:older", "local:archived", "local:merged"]);
  const delegatedUnderParent: ReadonlySet<string> = new Set();

  it("counts starred threads the shell left out before Favorites is chosen", () => {
    expect(
      countFavoriteThreads({
        favoriteKeys: favorites,
        loaded: [thread("loaded"), thread("not-starred")],
        unloaded: [thread("older")],
        delegatedUnderParent,
      }),
    ).toBe(2);
  });

  it("counts a read row once when it is also merged into the list", () => {
    expect(
      countFavoriteThreads({
        favoriteKeys: favorites,
        loaded: [thread("loaded"), thread("merged")],
        unloaded: [thread("merged")],
        delegatedUnderParent,
      }),
    ).toBe(2);
  });

  it("leaves out archived threads", () => {
    expect(
      countFavoriteThreads({
        favoriteKeys: favorites,
        loaded: [thread("archived", { archivedAt: "2026-01-01T00:00:00.000Z" })],
        unloaded: [],
        delegatedUnderParent,
      }),
    ).toBe(0);
  });

  it("has no count while the reads are unanswered, and zero without favorites", () => {
    expect(
      countFavoriteThreads({
        favoriteKeys: favorites,
        loaded: [thread("loaded")],
        unloaded: null,
        delegatedUnderParent,
      }),
    ).toBeNull();
    expect(
      countFavoriteThreads({
        favoriteKeys: new Set(),
        loaded: [thread("loaded")],
        unloaded: null,
        delegatedUnderParent,
      }),
    ).toBe(0);
  });
});
