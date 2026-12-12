import { useNavigate } from "@tanstack/react-router";
import { buildThreadRouteParams } from "~/threadRoutes";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  ACCOUNTS_PROTOCOL_1,
  type AccountId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";

import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { accountsState } from "./accountsState";
import { useAccountCommand, useAccounts } from "./useAccounts";
import { useScratchThread } from "./useScratchThread";

/**
 * The user's own sign-in to a row, beside the conversation or in a new one. Scient types what it
 * may, resumes a sign-in already waiting at a code, and the person finishes in the tab it shows.
 */
export function useSignIn(environmentId: EnvironmentId) {
  const current = useAccountCommand(accountsState.signInAsPerson, environmentId);
  const older = useAccountCommand(accountsState.universitySignIn, environmentId);
  const navigate = useNavigate();
  const snapshot = useAccounts(environmentId).data;
  const signIn = (snapshot?.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_1 ? current : older;
  const scratchThread = useScratchThread(environmentId);
  return async (
    accountId: AccountId,
    options: { readonly threadId?: ThreadId; readonly discardIfUnfinished?: true } = {},
  ) => {
    const active = snapshot?.attempts?.find(
      (item) => item.accountId === accountId && item.state === "person",
    );
    if (active) {
      const owner = scopeThreadRef(environmentId, active.threadId);
      useRightPanelStore.getState().openBrowser(owner, active.tabId);
      if (options.threadId !== active.threadId)
        await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(owner) });
      return true;
    }
    const thread = options.threadId
      ? scopeThreadRef(environmentId, options.threadId)
      : await scratchThread();
    if (!thread) return false;
    const panels = useRightPanelStore.getState();
    // Where the person pressed Sign in, beside the conversation: the panel goes back there after.
    const startedFrom = options.threadId
      ? selectActiveRightPanelSurface(panels.byThreadKey, thread)?.id
      : undefined;
    // A new conversation opens straight onto its browser, loading, rather than an empty chat.
    if (!options.threadId) {
      panels.requestMaximize(thread);
      panels.openBrowser(thread, null);
    }
    const started = await signIn({
      accountId,
      threadId: thread.threadId,
      ...(options.discardIfUnfinished ? { discardIfUnfinished: true } : {}),
    });
    if (!started.ok) {
      if (!options.threadId) panels.closeSurface(thread, "browser:new");
      return false;
    }
    if (started.value.threadId && started.value.threadId !== thread.threadId) {
      if (!options.threadId) panels.closeSurface(thread, "browser:new");
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, started.value.threadId)),
      });
    }
    panels.openBrowser(
      scopeThreadRef(environmentId, started.value.threadId ?? thread.threadId),
      started.value.tabId,
      started.value.threadId === undefined || started.value.threadId === thread.threadId
        ? startedFrom
        : undefined,
    );
    return true;
  };
}
