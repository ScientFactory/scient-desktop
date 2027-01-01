import { useAtomValue } from "@effect/atom-react";
import { lazy, Suspense } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";

import { cloudShareDialogThreadAtom } from "./shareDialogState";

// The dialog's preview renders Markdown, math and code, so it loads when first opened.
const LazyShareLinkDialog = lazy(() =>
  import("./ShareLinkDialog").then((module) => ({ default: module.ShareLinkDialogSignedIn })),
);

/** Rendered once at the app root; the thread menu opens it for one thread. */
export function ShareLinkDialogHost() {
  const threadRef = useAtomValue(cloudShareDialogThreadAtom);
  if (threadRef === null) return null;
  return (
    <Suspense fallback={null}>
      <LazyShareLinkDialog
        key={`${threadRef.environmentId}:${threadRef.threadId}`}
        threadRef={threadRef}
        onClose={() => appAtomRegistry.set(cloudShareDialogThreadAtom, null)}
      />
    </Suspense>
  );
}
