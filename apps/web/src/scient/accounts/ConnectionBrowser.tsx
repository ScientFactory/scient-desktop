import {
  ACCOUNT_CONNECTION_THREAD,
  type AccountId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { googleSignInPage } from "@t3tools/shared/scientGoogleSignIn";
import { accountHandoffInstruction } from "@t3tools/shared/scientSignInPage";
import { useGT, useMessages } from "gt-react";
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
  const dismiss = async () => {
    // A resumed paper or renewal owns its tab. Only close tabs created for this dialog.
    if (threadId === ACCOUNT_CONNECTION_THREAD) {
      const result = await close({ environmentId, input: { threadId, tabId } });
      if (result._tag === "Failure") return;
    }
    onDismiss();
  };
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) void dismiss();
      }}
    >
      <DialogPopup
        padding="none"
        gap="none"
        className="flex max-h-[90dvh] max-w-[59rem] flex-col overflow-hidden"
      >
        <header className="relative flex max-h-[40dvh] shrink-0 flex-col gap-1 overflow-y-auto border-b px-12 py-3 text-center">
          <DialogTitle size="compact">
            <bdi className="block truncate">{title}</bdi>
          </DialogTitle>
          {host && !cover ? (
            <div dir="ltr" className="break-all text-xs text-muted-foreground">
              {host}
            </div>
          ) : null}
          {host && !cover ? (
            <div className="absolute start-2 top-2 flex items-center">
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
            <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
              <span>{accountHandoffInstruction(handoff, messages)}</span>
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
              />
            </div>
          ) : null}
        </header>
        <div className="relative flex h-[min(75dvh,44rem)] min-h-0 flex-col">
          {cover ? (
            <UniversitySignInCover name={cover} />
          ) : (
            <HandoffBrowser
              environmentId={environmentId}
              threadId={threadId}
              tabId={tabId}
              shownInPanel={false}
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
