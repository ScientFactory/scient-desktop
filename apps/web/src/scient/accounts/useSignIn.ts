import { useNavigate } from "@tanstack/react-router";
import { buildThreadRouteParams } from "~/threadRoutes";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  ACCOUNT_CONNECTION_THREAD,
  ACCOUNTS_PROTOCOL_1,
  type AccountId,
  type AccountSaveResult,
} from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { universityDetails } from "@t3tools/shared/scientPaperLinks";
import { universityHandoff } from "./universityView";
import { accountsState } from "./accountsState";
import { useAccountCommand, useAccounts } from "./useAccounts";
import { showBackgroundBrowser } from "./BackgroundBrowser";
import { useScratchThread } from "./useScratchThread";

const backgroundThread = (id: string) =>
  [
    ACCOUNT_CONNECTION_THREAD,
    "scient-paper-get",
    "scient-accounts-renewal",
    "scient-accounts-check",
    "scient-connector-sessions",
  ].includes(id);

/** Explicit connections only. Browsing and autofill stay in the tab that requested them. */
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
      readonly hujiSetupVersion?: string;
      readonly threadId?: ThreadId;
      /** The save that made the row just for this sign-in: it goes again if nothing comes of it. */
      readonly made?: AccountSaveResult;
    } = {},
  ) => {
    const row = snapshot?.accounts.find((item) => item.accountId === accountId);
    const dialog = snapshot?.supportsSignInDialog && signIn === current;
    const quiet =
      signIn === current &&
      (dialog || options.threadId !== undefined) &&
      (options.university || (row && universityDetails(row.details)));
    const present = (threadId: ThreadId, tabId: string) =>
      showBackgroundBrowser({
        environmentId,
        threadId,
        tabId,
        name: row?.name ?? "",
        ...(dialog ? { accountId } : {}),
      });
    const active = snapshot?.attempts?.find(
      (item) => item.accountId === accountId && item.state === "person",
    );
    if (active) {
      if (row && universityDetails(row.details) && !universityHandoff(accountId, snapshot))
        return true;
      if (backgroundThread(active.threadId) && (dialog || snapshot?.supportsPaperHandoff)) {
        present(active.threadId, active.tabId);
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
    // The server resumes a pending attempt in its original tab and returns that owner.
    // Only a legacy server needs a conversation to host a new connection.
    const thread = dialog
      ? scopeThreadRef(environmentId, ACCOUNT_CONNECTION_THREAD)
      : options.threadId
        ? scopeThreadRef(environmentId, options.threadId)
        : pending
          ? scopeThreadRef(environmentId, pending.threadId)
          : await scratchThread();
    if (!thread) return false;
    const panels = useRightPanelStore.getState();
    // Where the person pressed Sign in, beside the conversation: the panel goes back there after.
    const startedFrom =
      !dialog && options.threadId
        ? selectActiveRightPanelSurface(panels.byThreadKey, thread)?.id
        : undefined;
    // A new conversation opens straight onto its browser, loading, rather than an empty chat.
    const placeholder = !dialog && !options.threadId && !pending;
    if (placeholder) {
      panels.requestMaximize(thread);
      panels.openBrowser(thread, null);
    }
    const started = await signIn({
      accountId,
      ...(quiet ? { quietUniversity: true as const } : {}),
      ...(options.hujiSetupVersion ? { hujiSetupVersion: options.hujiSetupVersion } : {}),
      threadId: thread.threadId,
      ...(options.made ? { discardIfUnfinished: true } : {}),
      ...(options.made?.account ? { madeAt: options.made.account.updatedAt } : {}),
    });
    if (!started.ok) {
      if (placeholder) panels.closeSurface(thread, "browser:new");
      return false;
    }
    if (started.value.finished) return true;
    const owner = started.value.threadId ?? thread.threadId;
    const resumed = owner !== thread.threadId;
    if (placeholder && (resumed || backgroundThread(owner)))
      panels.closeSurface(thread, "browser:new");
    if (
      backgroundThread(owner) ||
      (!dialog && started.value.threadId && pending && owner !== options.threadId)
    ) {
      present(owner, started.value.tabId);
      return true;
    }
    // A simultaneous start can return a tab already open in a normal conversation.
    const ref = scopeThreadRef(environmentId, owner);
    if (resumed && owner !== options.threadId) {
      await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
    }
    panels.openBrowser(ref, started.value.tabId, resumed ? undefined : startedFrom);
    return true;
  };
}
