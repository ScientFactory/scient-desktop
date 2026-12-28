import { useAtomValue } from "@effect/atom-react";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AccountId } from "@t3tools/contracts/scient/accounts";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { lazy, Suspense, useEffect, useRef } from "react";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { usePreviewSession } from "~/components/preview/usePreviewSession";
import { useThreadPreviewState } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
const ConnectionBrowser = lazy(() =>
  import("./ConnectionBrowser").then(({ ConnectionBrowser }) => ({ default: ConnectionBrowser })),
);
const HandoffBrowser = lazy(() =>
  import("./HandoffBrowser").then(({ HandoffBrowser }) => ({ default: HandoffBrowser })),
);

type Target = ScopedThreadRef & {
  readonly tabId: string;
  readonly name: string;
  readonly accountId?: AccountId;
};
const shown = Atom.make<Target | null>(null).pipe(Atom.keepAlive);

// Background threads have browser sessions, but no chat route to navigate to.
export function showBackgroundBrowser(target: Target) {
  const previous = appAtomRegistry.get(shown);
  if (
    previous?.environmentId === target.environmentId &&
    previous.threadId === target.threadId &&
    previous.tabId === target.tabId &&
    previous.accountId === target.accountId
  )
    return;
  appAtomRegistry.set(shown, target);
}

export function showPublisher(
  environmentId: EnvironmentId,
  tabId: string,
  name: string,
  automatic = false,
) {
  if (automatic && appAtomRegistry.get(shown)) return;
  showBackgroundBrowser({
    environmentId,
    threadId: ThreadId.make("scient-paper-get"),
    tabId,
    name,
  });
}

function LiveTab({ target }: { target: Target }) {
  usePreviewSession(target);
  const state = useThreadPreviewState(target);
  const session = state.sessions[target.tabId];
  const dismiss = () => {
    if (appAtomRegistry.get(shown) === target) appAtomRegistry.set(shown, null);
  };
  const seen = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release only this owner when the external tab closes.
  useEffect(() => {
    if (session) {
      seen.current = true;
      return;
    }
    if (!state.listLoaded) return;
    const release = () => {
      if (appAtomRegistry.get(shown) === target) appAtomRegistry.set(shown, null);
    };
    // An existing owner's cached list may briefly predate the new tab's open event.
    if (seen.current || !target.accountId) return release();
    const timer = setTimeout(release, 5000);
    return () => clearTimeout(timer);
  }, [session, state.listLoaded, target]);
  if (!session) return null;
  if (target.accountId)
    return (
      <Suspense fallback={null}>
        <ConnectionBrowser
          threadRef={target}
          tabId={target.tabId}
          accountId={target.accountId}
          name={target.name}
          onDismiss={dismiss}
        />
      </Suspense>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {("url" in session.navStatus && URL.parse(session.navStatus.url)?.host) || target.name}
          </DialogTitle>
        </DialogHeader>
        <Suspense fallback={null}>
          <HandoffBrowser
            environmentId={target.environmentId}
            threadId={target.threadId}
            tabId={target.tabId}
            shownInPanel={false}
            className="h-[min(65dvh,36rem)]"
            fallback={null}
          />
        </Suspense>
      </DialogPopup>
    </Dialog>
  );
}

export function BackgroundBrowserHost() {
  const target = useAtomValue(shown);
  return target ? (
    <LiveTab
      key={JSON.stringify([target.environmentId, target.threadId, target.tabId])}
      target={target}
    />
  ) : null;
}
