import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  isBuiltInBrowserProfileId,
  resolveBrowserProfiles,
  type BrowserProfile,
} from "@t3tools/contracts/browserProfile";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BrowserProfileRecord } from "@t3tools/contracts/scient/accounts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { accountsState } from "./accountsState";

type Records = ReadonlyArray<Pick<BrowserProfileRecord, "profileId" | "retired" | "removed">>;

const NONE: ReadonlySet<string> = new Set();

/** Profiles merged into Main, or removed (with Undo, or for good): none of them is in use. */
const retiredIn = (records: Records): ReadonlySet<string> =>
  new Set(
    records.flatMap((record) => (record.retired || record.removed ? [record.profileId] : [])),
  );

/** Profiles this desktop's server says the fold merged into Main; none until it answers. */
const retiredAtom = Atom.make((get) => {
  const primary = get(primaryEnvironmentIdAtom);
  if (primary === null) return NONE;
  const snapshot = AsyncResult.getOrElse(
    get(accountsState.snapshot({ environmentId: primary, input: {} })),
    () => null,
  );
  return snapshot ? retiredIn(snapshot.profiles) : NONE;
}).pipe(Atom.keepAlive, Atom.withLabel("accounts:retired-profiles"));

export const useRetiredProfiles = () => useAtomValue(retiredAtom);

/** The profiles in use: the client's list without those merged into Main. */
export function activeProfiles(
  list: ReadonlyArray<BrowserProfile>,
  retired: ReadonlySet<string> | Records = appAtomRegistry.get(retiredAtom),
) {
  const merged = "has" in retired ? retired : retiredIn(retired);
  return resolveBrowserProfiles(list).filter((profile) => !merged.has(profile.id));
}

const ANSWER_WAIT_MS = 3_000;
const answered = (primary: EnvironmentId) =>
  AsyncResult.getOrElse(
    appAtomRegistry.get(accountsState.snapshot({ environmentId: primary, input: {} })),
    () => null,
  ) !== null;

/**
 * A profile merged into Main opens as Main. An open made before Accounts answers waits for it, up
 * to 3 s, then goes ahead. Every open passes here, so the desktop's partition lookup needn't check.
 */
export async function activeProfileId(profileId: string) {
  const primary = appAtomRegistry.get(primaryEnvironmentIdAtom);
  if (primary !== null && !isBuiltInBrowserProfileId(profileId) && !answered(primary))
    await new Promise<void>((resolve) => {
      const stops: Array<() => void> = [];
      const done = () => {
        for (const stop of stops) stop();
        resolve();
      };
      const timer = setTimeout(done, ANSWER_WAIT_MS);
      stops.push(
        () => clearTimeout(timer),
        appAtomRegistry.subscribe(
          accountsState.snapshot({ environmentId: primary, input: {} }),
          () => answered(primary) && done(),
        ),
      );
    });
  return appAtomRegistry.get(retiredAtom).has(profileId) ? DEFAULT_BROWSER_PROFILE_ID : profileId;
}
