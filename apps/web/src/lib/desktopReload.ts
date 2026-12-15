import { getMessages, msg, useMessages } from "gt-react";
import { useEffect, useLayoutEffect, useRef } from "react";

import { toastManager } from "~/components/ui/toast";
import {
  usePendingSurfaceDeparture,
  type PendingSurfaceDepartureOptions,
} from "~/scient/fileSurfaces/usePendingSurfaceDeparture";

let beforeReload: ((reload: () => void) => void) | null = null;

/** The chat surface owns pending-file truth while mounted; other routes reload directly. */
export function requestDesktopReload(ignoreCache: boolean): void {
  const reload = () => {
    const nativeReload = window.desktopBridge?.reloadMainWindow;
    if (!nativeReload) {
      window.location.reload();
      return;
    }
    void nativeReload(ignoreCache)
      .then(async (accepted) => {
        if (!accepted) {
          const m = await getMessages();
          toastManager.add({ type: "warning", title: m(msg("Could not reload the app window")) });
        }
      })
      .catch(async (error: unknown) => {
        console.error("Could not reload the app window.", error);
        const m = await getMessages();
        toastManager.add({ type: "error", title: m(msg("Could not reload the app window")) });
      });
  };
  if (beforeReload) beforeReload(reload);
  else reload();
}

export function startDesktopReloadHandling(): void {
  window.desktopBridge?.onMenuAction((action) => {
    if (action === "reload-main" || action === "force-reload-main") {
      requestDesktopReload(action === "force-reload-main");
    }
  });
  window.desktopBridge?.onReloadBlocked?.(() => {
    void getMessages().then((m) =>
      toastManager.add({
        type: "warning",
        title: m(msg("Reload paused")),
        description: m(msg("A file has pending changes. Save or resolve them, then try again.")),
      }),
    );
  });
}

/** Reuses the same save barrier that protects file and route departure. */
export function useDesktopReloadGuard(
  pendingSurfaceIds: ReadonlySet<string>,
  options: PendingSurfaceDepartureOptions,
  describeAttention: (id: string) => string | undefined,
): void {
  const m = useMessages();
  const currentRef = useRef({ pendingSurfaceIds, options });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps currentRef in step with the latest pending surfaces and options for the reload handler
  useLayoutEffect(() => {
    currentRef.current = { pendingSurfaceIds, options };
  }, [pendingSurfaceIds, options]);
  const runAfterPendingSave = usePendingSurfaceDeparture(pendingSurfaceIds, {
    ...options,
    onAttention: (id) => {
      options.onAttention?.(id);
      toastManager.add({
        type: "warning",
        title: m(msg("Reload paused")),
        description:
          describeAttention(id) ??
          m(
            msg(
              "A file needs attention before Scient can reload. Resolve its save notice, then try again.",
            ),
          ),
      });
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this component as the module-level beforeReload handler and unregisters on unmount
  useEffect(() => {
    const handler = (reload: () => void) => {
      const finish = () => {
        const { pendingSurfaceIds, options } = currentRef.current;
        const pending = options.getPendingSurfaceIds?.() ?? pendingSurfaceIds;
        if (pending.size > 0) {
          runAfterPendingSave([...pending], finish);
        } else {
          reload();
        }
      };
      finish();
    };
    beforeReload = handler;
    return () => {
      if (beforeReload === handler) beforeReload = null;
    };
  }, [runAfterPendingSave]);
}
