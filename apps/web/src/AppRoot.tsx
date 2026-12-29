import { RouterProvider } from "@tanstack/react-router";
import { isElectron } from "./env";
import { startDesktopUpdateLaunchNotice } from "./components/sidebar/updateEverythingRun";
import { useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { startBackgroundThreadAnnouncements } from "./components/BackgroundThreadAnnouncer";
import { startHostFreezeToasts } from "./components/HostFreezeToastCoordinator";
import { startLegacyThreadMigrationToast } from "./components/LegacyThreadMigrationToast";
import { startPermissionUpdateNotices } from "./components/PermissionUpdateNotice";
import { startGuideRunNotifications } from "./components/pullRequest/guide/PullRequestGuideRunCoordinator";
import { installChatRouteCommands } from "./shortcuts/chatRouteCommands";
import { installCommandPaletteCommands } from "./shortcuts/commandPaletteCommands";
// SCIENT-FORK:START — remind once when a database holds space Settings > Storage can reclaim.
import { startDatabaseStorageReminders } from "./scient/storage/databaseStorageReminder";
// SCIENT-FORK:END
import { useStableCallback } from "./hooks/useStableCallback";
import { appAtomRegistry } from "./rpc/atomRegistry";

import { ElectronBrowserHost } from "./browser/ElectronBrowserHost";
import { QuitHoldOverlay } from "./components/QuitHoldOverlay";
import { Alert, AlertTitle } from "./components/ui/alert";
import { Kbd } from "./components/ui/kbd";
import { isMacPlatform } from "./lib/utils";
import { I18nProvider } from "./i18n/I18nProvider";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry";
// SCIENT-FORK:START — the document lifecycle uses its independent host rail.
import { HtmlPdfLifecycleHost } from "./scient/documentExport/HtmlPdfLifecycleHost";
// SCIENT-FORK:END
// SCIENT-FORK:START — every window answers the server's editor flush requests.
import { EditorFlushHosts } from "./scient/editorFlush/EditorFlushHosts";
// SCIENT-FORK:END
import type { AppRouter } from "./router";

function AppNotifications({ router }: { readonly router: AppRouter }) {
  const m = useStableCallback(useMessages());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep notification history and shortcut registrations across language changes.
  useEffect(() => {
    const stop = [
      installChatRouteCommands(router, m),
      installCommandPaletteCommands(router, { messages: m }),
      startBackgroundThreadAnnouncements(appAtomRegistry, router, m),
      startHostFreezeToasts(m),
      startLegacyThreadMigrationToast(m),
      startPermissionUpdateNotices(router, m),
      // SCIENT-FORK:START — see startDatabaseStorageReminders.
      startDatabaseStorageReminders(router, m),
      // SCIENT-FORK:END
      startGuideRunNotifications(appAtomRegistry, router, m),
    ];
    if (isElectron) stop.push(startDesktopUpdateLaunchNotice(m));
    return () => {
      for (const unsubscribe of stop) unsubscribe();
    };
  }, [router, m]);
  return null;
}

function FullscreenExitHint() {
  const gt = useGT();
  const [visible, setVisible] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listen for native window fullscreen transitions.
  useEffect(() => {
    let timer: number | undefined;
    const onGuestExit = () => onFullscreenChange(true);
    const reset = () => {
      window.clearTimeout(timer);
      document.removeEventListener("fullscreenchange", onGuestExit);
    };
    const onFullscreenChange = (fullscreen: boolean) => {
      reset();
      if (fullscreen && document.fullscreenElement?.tagName === "WEBVIEW") {
        document.addEventListener("fullscreenchange", onGuestExit);
      }
      const show = fullscreen && !document.fullscreenElement;
      setVisible(show);
      if (show) timer = window.setTimeout(() => setVisible(false), 3000);
    };
    const bridge = window.desktopBridge;
    const unsubscribe = bridge?.onWindowFullscreenStateChange?.(onFullscreenChange);
    if (bridge?.getWindowFullscreenState?.()) onFullscreenChange(true);
    return () => {
      reset();
      unsubscribe?.();
    };
  }, []);

  if (!visible) return null;
  return (
    <div
      popover="manual"
      ref={(hint) => hint?.showPopover()}
      className="pointer-events-none fixed inset-x-0 top-16 bottom-auto mx-auto overflow-visible border-0 bg-transparent p-0"
    >
      <Alert role="status" surface="glass">
        <AlertTitle>
          {gt`Exit full screen`} <Kbd>F11</Kbd>
        </AlertTitle>
      </Alert>
    </div>
  );
}

// Keep webviews outside the router but inside its atom registry so route changes preserve them.
export function AppRoot({ router }: { readonly router: AppRouter }) {
  return (
    <I18nProvider>
      <AppAtomRegistryProvider>
        <AppNotifications router={router} />
        <RouterProvider router={router} />
        {/* SCIENT-FORK:START — the standalone sign-in has no editors, previews or desktop commands. */}
        {router.state.location.pathname !== "/finish" && (
          <>
            <HtmlPdfLifecycleHost />
            <EditorFlushHosts />
            <ElectronBrowserHost />
            <QuitHoldOverlay />
            {isElectron && !isMacPlatform(navigator.platform) ? <FullscreenExitHint /> : null}
          </>
        )}
        {/* SCIENT-FORK:END */}
      </AppAtomRegistryProvider>
    </I18nProvider>
  );
}
