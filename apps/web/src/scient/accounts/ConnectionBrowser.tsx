import { ACCOUNT_CONNECTION_THREAD, type AccountId } from "@t3tools/contracts/scient/accounts";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { googleSignInPage } from "@t3tools/shared/scientGoogleSignIn";
import { accountHandoffInstruction } from "@t3tools/shared/scientSignInPage";
import { useGT, useMessages } from "gt-react";
import { InfoIcon } from "lucide-react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { useRendersServerTabNatively } from "~/browser/previewRuntime";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { previewBridge } from "~/components/preview/previewBridge";
import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { readLocalApi } from "~/localApi";
import { previewNavStatus, useThreadPreviewState } from "~/previewStateStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";
import { accountsState } from "./accountsState";
import { BrowserAccountControls } from "./BrowserAccountControls";
import { GoogleSignInBlockedNotice } from "./GoogleSignInRecovery";
import { useGoogleSignInBlocked } from "./googleSignInBlocked";
import { HandoffBrowser } from "./HandoffBrowser";
import { HandoffCodeButtons } from "./HandoffCodes";
import { useAccounts, useAccountCommand } from "./useAccounts";
import {
  UniversitySignInCover,
  useUniversityCover,
  useUniversityRestart,
} from "./UniversitySignInCover";

/** Present the original tab. Its profile, redirects and sign-in attempt stay with the browser. */
export function ConnectionBrowser({
  threadRef,
  tabId,
  accountId,
  name,
  onDismiss,
}: {
  threadRef: ScopedThreadRef;
  tabId: string;
  accountId: AccountId;
  name: string;
  onDismiss: () => void;
}) {
  const { environmentId, threadId } = threadRef;
  const gt = useGT();
  const messages = useMessages();
  const { data, canWrite } = useAccounts(environmentId);
  const close = useAtomCommand(previewEnvironment.close, "preview close");
  const typeSaved = useAccountCommand(accountsState.typeSavedInHandoff, environmentId);
  const show = useAccountCommand(accountsState.showHandoff, environmentId);
  const state = useThreadPreviewState(threadRef);
  const session = state.sessions[tabId];
  const native = useRendersServerTabNatively(environmentId, session ?? null);
  const streamed = session?.runtime === "server" && !native;
  const runtimeId = previewRuntimeTabId(threadRef, state.serverEpoch, tabId);
  const nav = previewNavStatus(
    session ?? null,
    streamed ? null : (state.desktopByTabId[tabId] ?? null),
  );
  const url = nav._tag === "Idle" ? "" : nav.url;
  const host = URL.parse(url)?.host;
  const defaults = useBrowserDefaults();
  const profileId = session?.profileId ?? defaults.profileId;
  const profile = defaults.profiles.find((item) => item.id === profileId);
  const cover = useUniversityCover(threadRef, tabId, url);
  const blocked = useGoogleSignInBlocked((state) => state.byTabId[runtimeId]);
  const restartUrl = useUniversityRestart(threadRef, tabId, blocked?.restartUrl ?? null);
  const handoff = data?.handoffs?.find(
    (entry) =>
      entry.accountId === accountId && entry.threadId === threadId && entry.tabId === tabId,
  );
  const title =
    data?.accounts.find((row) => row.accountId === accountId)?.name || name || gt`Sign in`;
  const notice = gt`What you type here isn't kept.`;
  // The page already asks for credentials or a code. Only add information the site can't show.
  const explain = handoff && (handoff.number || handoff.codeIssue || handoff.notLoaded);
  const dismiss = () => {
    // The dialog must close even when a remote computer is offline. The command reports failures.
    onDismiss();
    if (threadId === ACCOUNT_CONNECTION_THREAD)
      void close({ environmentId, input: { threadId, tabId } });
  };
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogPopup
        padding="none"
        gap="none"
        className="flex max-h-[90dvh] max-w-[min(52rem,118.4dvh)] flex-col overflow-hidden"
      >
        <header className="flex max-h-[40dvh] min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 overflow-y-auto border-b bg-muted/30 py-2 ps-4 pe-12 text-xs">
          <DialogTitle className="sr-only">{title}</DialogTitle>
          <div className="flex min-w-0 flex-1 basis-32 items-center gap-1.5">
            <bdi dir={host && !cover ? "ltr" : "auto"} className="min-w-0 break-all font-medium">
              {host && !cover ? host : title}
            </bdi>
            {streamed ? (
              <Tooltip>
                <TooltipTrigger
                  render={<Button size="icon-xs" variant="ghost" aria-label={notice} />}
                >
                  <InfoIcon />
                </TooltipTrigger>
                <TooltipPopup>{notice}</TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
          {host && !cover ? (
            <div className="flex items-center">
              <BrowserAccountControls
                environmentId={environmentId}
                threadRef={threadRef}
                tabId={streamed ? tabId : runtimeId}
                previewTabId={tabId}
                profileId={profileId}
                url={url}
                serverTab={streamed}
              />
            </div>
          ) : null}
          {handoff && !cover ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 empty:hidden [&_button]:h-auto [&_button]:min-h-6 [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:wrap-anywhere">
              {explain ? (
                <span role="status">{accountHandoffInstruction(handoff, messages)}</span>
              ) : null}
              {handoff.notLoaded ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canWrite}
                  onClick={() => void show({ handoffId: handoff.handoffId })}
                >{gt`Open in browser`}</Button>
              ) : null}
              {handoff.useSaved !== undefined && handoff.useSavedRevision !== undefined ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canWrite}
                  onClick={() =>
                    void typeSaved({
                      handoffId: handoff.handoffId,
                      revision: handoff.useSavedRevision ?? "",
                    })
                  }
                >
                  {handoff.useSaved
                    ? gt`Use saved ${{ username: handoff.useSaved }}`
                    : gt`Use saved password`}
                </Button>
              ) : null}
              <HandoffCodeButtons
                environmentId={environmentId}
                handoff={handoff}
                canWrite={canWrite}
                inToolbar
                subtle
              />
            </div>
          ) : null}
        </header>
        {/* The page is 1280 by 800: the same shape leaves no empty bands around it. In a short window
            the dialog is narrower too, 1.6 times this height. */}
        <div className="relative flex aspect-[8/5] max-h-[74dvh] min-h-0 flex-col">
          {cover ? (
            <UniversitySignInCover name={cover} />
          ) : (
            <HandoffBrowser
              environmentId={environmentId}
              threadId={threadId}
              tabId={tabId}
              shownInPanel={false}
              streamNoticeInToolbar
              className="min-h-0 flex-1"
              fallback={null}
            >
              {blocked &&
              blocked.pageUrl === url &&
              (blocked.context !== "tab" ||
                googleSignInPage(url) === "rejected" ||
                blocked.page === "transit") ? (
                <GoogleSignInBlockedNotice
                  environmentId={environmentId}
                  profile={{
                    id: profileId,
                    name: profile?.name ?? gt`Removed profile`,
                    incognito: profile?.kind === "incognito",
                  }}
                  restartUrl={restartUrl}
                  onOpenExternal={(target) =>
                    void readLocalApi()
                      ?.shell.openExternal(target)
                      .catch(() => undefined)
                  }
                  onSignedIn={(target) => void previewBridge?.navigate(runtimeId, target)}
                  onDismiss={() => useGoogleSignInBlocked.getState().dismiss(runtimeId)}
                />
              ) : null}
            </HandoffBrowser>
          )}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
