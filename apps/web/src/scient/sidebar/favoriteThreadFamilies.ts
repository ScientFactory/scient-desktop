import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { VisibleThreadListThread } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentShell } from "../../state/shell";
import { threadFamilies } from "../../state/threads";
import { favoriteThreadsMissingFromShell } from "./favoriteThreadFamilies.logic";

const NO_MISSING = "[]";

// Keyed by the environments and favorites in scope; its value is a JSON key, so a shell update
// that leaves the missing set unchanged does not re-render or remount.
const missingFavoritesAtom = Atom.family((key: string) => {
  const [environmentIds, favoriteKeys] = JSON.parse(key) as [
    ReadonlyArray<EnvironmentId>,
    ReadonlyArray<string>,
  ];
  return Atom.make((get) => {
    return JSON.stringify(
      favoriteThreadsMissingFromShell({
        favoriteKeys,
        shells: new Map(
          environmentIds.map(
            (environmentId) =>
              [environmentId, get(environmentShell.stateValueAtom(environmentId))] as const,
          ),
        ),
      }),
    );
  }).pipe(Atom.withLabel(`sidebar-missing-favorites:${key}`));
});

const NO_FAVORITES_ATOM = Atom.make(NO_MISSING);

/** What the Favorites count needs of a starred thread read by itself. */
export type FavoriteThreadRow = VisibleThreadListThread;

const NO_ROWS: ReadonlyArray<FavoriteThreadRow> = [];

// The rows the family reads found for the missing starred threads, or null while any read is
// pending or failed: a count from part of them would be wrong.
const missingFavoriteRowsAtom = Atom.family((missingKey: string) =>
  Atom.make((get): ReadonlyArray<FavoriteThreadRow> | null => {
    const keys = JSON.parse(missingKey) as ReadonlyArray<string>;
    if (keys.length === 0) return NO_ROWS;
    const rows: FavoriteThreadRow[] = [];
    for (const key of keys) {
      const ref = parseScopedThreadKey(key);
      if (ref === null) continue;
      const result = get(threadFamilies.familyAtom(ref.environmentId, ref.threadId));
      if (threadFamilyRead(result) !== "settled") return null;
      // An archived or deleted thread has no row in its family.
      const thread = selectEnvironmentQueryData(result)?.threads.find(
        (candidate) => candidate.id === ref.threadId,
      );
      if (thread !== undefined) {
        rows.push({
          environmentId: ref.environmentId,
          id: thread.id,
          projectId: thread.projectId,
          lineage: thread.lineage,
          // Only its presence matters to the list's filter.
          archivedAt: thread.archivedAt === null ? null : DateTime.formatIso(thread.archivedAt),
        });
      }
    }
    return rows;
  }).pipe(Atom.withLabel(`sidebar-missing-favorite-rows:${missingKey}`)),
);

/**
 * Reads, one family each, the starred threads the shown environments' shells left out (older
 * settled), never the history around them. Returns their rows for the Favorites count, or null
 * until every read answers. With `mergeIntoList` (Favorites in scope) they also join the list.
 */
export function useFavoriteThreadFamilies(input: {
  readonly favoriteKeys: ReadonlySet<string>;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly mergeIntoList: boolean;
}): ReadonlyArray<FavoriteThreadRow> | null {
  const environmentIds = [...input.environmentIds].sort();
  const scopeKey =
    input.favoriteKeys.size === 0 || environmentIds.length === 0
      ? null
      : JSON.stringify([environmentIds, [...input.favoriteKeys].sort()]);
  const missingKey = useAtomValue(
    scopeKey === null ? NO_FAVORITES_ATOM : missingFavoritesAtom(scopeKey),
  );
  const rows = useAtomValue(missingFavoriteRowsAtom(missingKey));
  const mountKey = input.mergeIntoList ? missingKey : NO_MISSING;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the families of starred threads the shell left out into the thread family registry while Favorites is in scope
  useEffect(() => {
    const releases = (JSON.parse(mountKey) as ReadonlyArray<string>).flatMap((key) => {
      const ref = parseScopedThreadKey(key);
      return ref === null
        ? []
        : [threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId)];
    });
    return () => {
      for (const release of releases) release();
    };
  }, [mountKey]);
  return rows;
}
