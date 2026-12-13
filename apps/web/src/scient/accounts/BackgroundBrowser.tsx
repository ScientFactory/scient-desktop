import { useAtomValue } from "@effect/atom-react";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { lazy, Suspense, useEffect } from "react";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { usePreviewSession } from "~/components/preview/usePreviewSession";
import { useThreadPreviewState } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
const HandoffBrowser = lazy(() =>
  import("./HandoffBrowser").then(({ HandoffBrowser }) => ({ default: HandoffBrowser })),
);

type Target = ScopedThreadRef & { readonly tabId: string; readonly name: string };
const shown = Atom.make<Target | null>(null).pipe(Atom.keepAlive);

// Background threads have browser sessions, but no chat route to navigate to.
export function showBackgroundBrowser(target: Target) {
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
  const gone = state.listLoaded && !session;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release this dialog’s registry entry when the external browser closes its tab.
  useEffect(() => {
    if (gone && appAtomRegistry.get(shown) === target) appAtomRegistry.set(shown, null);
  }, [gone, target]);
  if (!session) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && appAtomRegistry.get(shown) === target) appAtomRegistry.set(shown, null);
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
  return target ? <LiveTab key={target.tabId} target={target} /> : null;
}
