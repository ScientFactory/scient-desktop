import { useAtomValue } from "@effect/atom-react";
import type { ArchivedThreadSnapshotsState } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { orchestrationEnvironment } from "~/state/orchestration";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";

import { createArchivedRelationshipsAtomFamily } from "./archivedRelationships";

const archivedRelationshipsAtom = createArchivedRelationshipsAtomFamily({
  initialConfigValueAtom: environmentSession.initialConfigValueAtom,
  threadOutlineAtom: environmentThreadDetails.threadOutlineAtom,
  archivedShellSnapshotAtom: orchestrationEnvironment.archivedShellSnapshot,
  hiddenThreadTagsAtom: serverEnvironment.hiddenThreadTagsAtom,
  hiddenThreadKeysAtom: environmentThreadShells.hiddenThreadKeysAtom,
  liveThreadRefsAtom: environmentThreadShells.threadRefsAtom,
  anyEnvironmentHidingAtom: environmentThreadShells.anyEnvironmentHidingAtom,
  labelPrefix: "web:archived-relationships",
});

const selectThreads = (state: ArchivedThreadSnapshotsState) => state.snapshots[0]?.snapshot.threads;

export function useArchivedRelationships(ref: ScopedThreadRef) {
  return useAtomValue(archivedRelationshipsAtom(ref), selectThreads);
}
