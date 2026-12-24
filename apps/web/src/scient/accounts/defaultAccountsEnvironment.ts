import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "~/connection/catalog";
import { environmentSummaries } from "~/state/presentation";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";

export function createDefaultAccountsEnvironmentIdAtom(input: {
  readonly localEnvironmentIdAtom: Atom.Atom<EnvironmentId | null>;
  readonly catalogValueAtom: Atom.Atom<{ readonly entries: ReadonlyMap<EnvironmentId, unknown> }>;
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
}) {
  return Atom.make((get) => {
    const local = get(input.localEnvironmentIdAtom);
    if (local !== null) return local;
    const connected = new Set(get(input.connectedEnvironmentIdsAtom));
    for (const environmentId of get(input.catalogValueAtom).entries.keys()) {
      if (connected.has(environmentId)) return environmentId;
    }
    return null;
  });
}

/** The computer the Accounts page opens on when its address names none (`selectSingleEnvironmentScope`). */
export const defaultAccountsEnvironmentIdAtom = createDefaultAccountsEnvironmentIdAtom({
  localEnvironmentIdAtom,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
});
