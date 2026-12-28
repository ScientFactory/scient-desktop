import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import {
  filterVisibleThreadListThreads,
  type VisibleThreadListThread,
} from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";

/**
 * Starred threads a cut shell (`olderSettled`) left out, as scoped thread keys. Without a cut a
 * missing thread is archived or gone, as is one removed this session. Only the raw shell counts,
 * so the rows a read merges in cannot release that read again.
 */
export function favoriteThreadsMissingFromShell(input: {
  readonly favoriteKeys: ReadonlyArray<string>;
  readonly shells: ReadonlyMap<EnvironmentId, EnvironmentShellState>;
}): ReadonlyArray<string> {
  const presentByEnvironment = new Map<EnvironmentId, ReadonlySet<ThreadId> | null>();
  const present = (environmentId: EnvironmentId, state: EnvironmentShellState) => {
    let ids = presentByEnvironment.get(environmentId);
    if (ids === undefined) {
      const snapshot = Option.getOrNull(state.snapshot);
      ids =
        snapshot?.olderSettled === undefined
          ? null
          : new Set(snapshot.threads.map((thread) => thread.id));
      presentByEnvironment.set(environmentId, ids);
    }
    return ids;
  };
  const missing: string[] = [];
  for (const key of input.favoriteKeys) {
    const ref = parseScopedThreadKey(key);
    if (ref === null) continue;
    const state = input.shells.get(ref.environmentId);
    if (state === undefined) continue;
    const ids = present(ref.environmentId, state);
    if (ids === null || ids.has(ref.threadId) || state.removedAt.has(ref.threadId)) continue;
    missing.push(scopedThreadKey(ref));
  }
  return missing.sort();
}

/**
 * Whether the Settled shelf lists a row now. A starred thread in scope is read by itself, so it
 * lists once loaded, even below the older-settled frontier of the projects beside it; rows of
 * those projects loaded later sort around it. Other rows keep the frontier rule.
 */
export function isListedSettledInFavoritesScope<
  T extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(thread: T, favoriteKeys: ReadonlySet<string> | null, isListed: (thread: T) => boolean): boolean {
  return (
    (favoriteKeys !== null &&
      favoriteKeys.has(
        scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id }),
      )) ||
    isListed(thread)
  );
}

const NO_SCOPED_PROJECTS: ReadonlySet<string> = new Set();

/**
 * How many threads Favorites lists: starred threads loaded here, plus those read by themselves
 * because their shell left them out. Null while those reads are unanswered, so the picker shows no
 * count rather than a short one. Both go through the list's own filter, so archived threads,
 * threads shown under a parent and unfiled threads never count.
 */
export function countFavoriteThreads<
  T extends VisibleThreadListThread,
  U extends VisibleThreadListThread,
>(input: {
  readonly favoriteKeys: ReadonlySet<string>;
  readonly loaded: ReadonlyArray<T>;
  readonly unloaded: ReadonlyArray<U> | null;
  readonly delegatedUnderParent: ReadonlySet<string>;
}): number | null {
  if (input.favoriteKeys.size === 0) return 0;
  if (input.unloaded === null) return null;
  const options = {
    scopedProjectKeys: NO_SCOPED_PROJECTS,
    scopedThreadKeys: input.favoriteKeys,
    delegatedUnderParent: input.delegatedUnderParent,
  };
  const keyOf = (thread: VisibleThreadListThread) =>
    scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
  const loadedKeys = new Set(input.loaded.map(keyOf));
  // A merged row is loaded too; count it once.
  const extra = input.unloaded.filter((thread) => !loadedKeys.has(keyOf(thread)));
  return (
    filterVisibleThreadListThreads(input.loaded, options).length +
    filterVisibleThreadListThreads(extra, options).length
  );
}
