import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { AccountsSnapshot } from "@t3tools/contracts/scient/accounts";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { pickBrowserProfile, profileRows } from "@t3tools/shared/scientBrowserProfileChoice";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { BrowserDefaults } from "~/browser/browserDefaults";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadShells } from "~/state/threads";
import { accountsState } from "./accountsState";

const SNAPSHOT_WAIT_MS = 1_500;

export async function accountsSnapshot(threadRef: ScopedThreadRef) {
  const input = { environmentId: threadRef.environmentId, input: { omitExternalIdentities: true } };
  const current = appAtomRegistry.get(accountsState.snapshot(input));
  if (AsyncResult.isSuccess(current)) return current.value;
  // A locked or unreachable store must not hold up opening a link.
  const read = await Promise.race([
    runAtomCommand(appAtomRegistry, accountsState.readSnapshot, input, { reportFailure: false }),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), SNAPSHOT_WAIT_MS)),
  ]);
  return read?._tag === "Success" ? read.value : undefined;
}

/**
 * The profile for a tab the user opens without naming one: their switch for this site in this
 * conversation, this conversation's or the project's profile while it has a row for the site, else
 * Main, then the default (`pickBrowserProfile`).
 */
export async function openProfileId(
  threadRef: ScopedThreadRef,
  url: string | undefined,
  defaults: BrowserDefaults,
): Promise<string> {
  const snapshot: AccountsSnapshot | undefined = await accountsSnapshot(threadRef).catch(
    () => undefined,
  );
  if (!snapshot) return defaults.profileId;
  return pickBrowserProfile({
    url,
    threadId: threadRef.threadId,
    projectId: appAtomRegistry.get(environmentThreadShells.threadShellAtom(threadRef))?.projectId,
    profiles: defaults.profiles
      .filter((profile) => profile.kind !== "incognito")
      .map((profile) => profile.id),
    rows: profileRows(snapshot.accounts),
    choices: snapshot.profileChoices,
    defaultProfileId: defaults.profileId,
  }).profileId;
}
