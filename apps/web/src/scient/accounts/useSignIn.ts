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
import { universityDetails } from "@t3tools/shared/scientPaperLinks";
import { universityHandoff } from "./universityView";
import { accountsState } from "./accountsState";
import { useAccountCommand, useAccounts } from "./useAccounts";
import { showBackgroundBrowser } from "./BackgroundBrowser";
import { useScratchThread } from "./useScratchThread";

/**
 * The user's own sign-in to a row, beside the conversation or in a new one. Scient types what it
 * may, resumes a sign-in already waiting at a code, and the person finishes in the tab it shows.
 */
const backgroundThread = (id: string) =>
  [
    "scient-paper-get",
    "scient-accounts-renewal",
    "scient-accounts-check",
    "scient-connector-sessions",
  ].includes(id);

export function useSignIn(environmentId: EnvironmentId) {
  const current = useAccountCommand(accountsState.signInAsPerson, environmentId);
  const older = useAccountCommand(accountsState.universitySignIn, environmentId);
  const navigate = useNavigate();
  const snapshot = useAccounts(environmentId).data;
  const signIn = (snapshot?.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_1 ? current : older;
  const scratchThread = useScratchThread(environmentId);
  return async (
    accountId: AccountId,
    options: {
      readonly university?: true;
      readonly threadId?: ThreadId;
      readonly discardIfUnfinished?: true;
    } = {},
  ) => {
    const row = snapshot?.accounts.find((item) => item.accountId === accountId);
    // A scratch conversation navigates immediately. Keep its loading browser in
    // place, so an automatic sign-in never strands the person on an empty draft.
    const quiet =
      signIn === current &&
      options.threadId !== undefined &&
      (options.university || (row && universityDetails(row.details)));
    const active = snapshot?.attempts?.find(
      (item) => item.accountId === accountId && item.state === "person",
    );
    if (active) {
      if (row && universityDetails(row.details) && !universityHandoff(accountId, snapshot))
        return true;
      if (backgroundThread(active.threadId) && snapshot?.supportsPaperHandoff) {
        showBackgroundBrowser({
          environmentId,
          threadId: active.threadId,
          tabId: active.tabId,
          name: row?.name ?? "",
        });
        return true;
      }
      const owner = scopeThreadRef(environmentId, active.threadId);
      useRightPanelStore.getState().openBrowser(owner, active.tabId);
      if (options.threadId !== active.threadId)
        await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(owner) });
      return true;
    }
    const pending =
      snapshot?.supportsPaperHandoff &&
      snapshot.attempts?.find((item) => item.accountId === accountId && item.state === "pending");
    const thread = options.threadId
      ? scopeThreadRef(environmentId, options.threadId)
      : pending
        ? scopeThreadRef(environmentId, pending.threadId)
        : await scratchThread();
    if (!thread) return false;
    const panels = useRightPanelStore.getState();
    // Where the person pressed Sign in, beside the conversation: the panel goes back there after.
    const startedFrom = options.threadId
      ? selectActiveRightPanelSurface(panels.byThreadKey, thread)?.id
      : undefined;
    // A new conversation opens straight onto its browser, loading, rather than an empty chat.
    if (!options.threadId && !pending) {
      panels.requestMaximize(thread);
      panels.openBrowser(thread, null);
    }
    const started = await signIn({
      accountId,
      ...(quiet ? { quietUniversity: true as const } : {}),
      threadId: thread.threadId,
      ...(options.discardIfUnfinished ? { discardIfUnfinished: true } : {}),
    });
    if (!started.ok) {
      if (!options.threadId) panels.closeSurface(thread, "browser:new");
      return false;
    }
    if (started.value.finished) return true;
    if (
      started.value.threadId &&
      (backgroundThread(started.value.threadId) ||
        (pending && started.value.threadId !== options.threadId))
    ) {
      if (!options.threadId && !pending) panels.closeSurface(thread, "browser:new");
      showBackgroundBrowser({
        environmentId,
        threadId: started.value.threadId,
        tabId: started.value.tabId,
        name: row?.name ?? "",
      });
      return true;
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
