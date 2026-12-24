import { useEffect, useEffectEvent } from "react";
import type { AccountsSnapshot } from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { articleUniversities } from "@t3tools/shared/scientAccountSignIn";
import { accountsState } from "./accountsState";
import { useAccountCommand } from "./useAccounts";

/** Long enough for an article page to name its DOI. */
const PAGE_SETTLE_MS = 2_500;

/**
 * Brings a journal article the person opened in through their university, once per journal: the
 * server reloads it on the university's way in when the page is an article, signing back in first
 * when that session has ended. Pages outside journals never leave this computer.
 */
export function useUniversityBrowsing(input: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef;
  tabId: string;
  profileId: string;
  url: string;
  snapshot: AccountsSnapshot | null | undefined;
  enabled: boolean;
}) {
  const browse = useAccountCommand(accountsState.universityBrowse, input.environmentId);
  const ask = useEffectEvent((url: string) => {
    if (
      !input.snapshot ||
      articleUniversities(input.snapshot, input.profileId, Date.now()).length === 0
    )
      return;
    void browse({
      threadId: input.threadRef.threadId,
      tabId: input.tabId,
      profileId: input.profileId,
      url,
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ask once the page has settled on an address; a newer address cancels the question.
  useEffect(() => {
    if (!input.enabled || !input.url.startsWith("https://")) return;
    const timer = setTimeout(() => ask(input.url), PAGE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [input.enabled, input.url]);
}
