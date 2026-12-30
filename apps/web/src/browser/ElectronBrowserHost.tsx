import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopPreviewBridge, DesktopPreviewOpenLinkEvent } from "@t3tools/contracts/ipc";
import { FILL_PREVIEW_VIEWPORT } from "@t3tools/contracts/preview";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { type ComponentProps, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { isElectron } from "~/env";
import { useClientSettingsHydrated } from "~/hooks/useSettings";
import { useDesktopHostedPreviewSessions } from "~/components/preview/usePreviewSession";
import {
  readActivePreviewSessions,
  type ThreadPreviewState,
  useActivePreviewSessions,
} from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { readPreviewTunnelUrl } from "~/state/previewTunnel";
import { useEnvironmentScope } from "~/state/session";

import { onLocaleChange } from "gt-react";
import { readAnnotationLabels, readPreviewAnnotationTheme } from "./annotationTheme";
import { useBrowserDefaults } from "./browserDefaults";
import { useBrowserPointerStore } from "./browserPointerStore";
import { useBrowserSurfaceStore } from "./browserSurfaceStore";
import { HostedBrowserWebview } from "./HostedBrowserWebview";
import { openUrlInPreview } from "./openFileInPreview";
import { rendersServerTabNatively } from "./previewRuntime";
import { previewRuntimeTabId } from "./previewRuntimeTabId";
// SCIENT-FORK:START — one app window hosts each desktop preview tab's webview.
import { hostsPreviewTab, PreviewWindowHost } from "../scient/multiWindow/PreviewWindowHost";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Browser: Google sign-in is stopped and explained.
import type { DesktopPreviewSignInBlockedEvent } from "@t3tools/contracts/ipc";
import { noteGoogleSignInBlocked, noteTabState } from "../scient/accounts/googleSignInBlocked";
// SCIENT-FORK:END

/** Every session this window renders as a hosted webview, in a fixed (non-display) order. */
function hostedBrowserSessions(
  previewByThreadKey: Record<string, ThreadPreviewState>,
  primaryEnvironmentId: EnvironmentId | null,
) {
  const activeSessions = Object.entries(previewByThreadKey).flatMap(([threadKey, previewState]) => {
    const threadRef = parseScopedThreadKey(threadKey);
    return threadRef
      ? Object.values(previewState.sessions)
          .filter(
            (snapshot) =>
              snapshot.runtime !== "server" ||
              rendersServerTabNatively(threadRef.environmentId, primaryEnvironmentId, snapshot),
          )
          .map((snapshot) => ({
            threadRef,
            snapshot,
            runtimeTabId: previewRuntimeTabId(threadRef, previewState.serverEpoch, snapshot.tabId),
            pictureInPicture:
              previewState.desktopByTabId[snapshot.tabId]?.pictureInPicture ?? false,
            zoomFactor: previewState.desktopByTabId[snapshot.tabId]?.zoomFactor ?? 1,
          }))
      : [];
  });
  // Electron destroys a moved webview's guest, so the render order must not follow the server's
  // updatedAt order. Any fixed order works; this one is not a display order.
  return activeSessions.toSorted((left, right) =>
    left.runtimeTabId < right.runtimeTabId ? -1 : left.runtimeTabId > right.runtimeTabId ? 1 : 0,
  );
}

function startAnnotationThemeSync(preview: DesktopPreviewBridge): () => void {
  let lastSerializedTheme = "";
  let labels: Record<string, string> = {};
  let revision = 0;
  const syncTheme = () => {
    const theme = { ...readPreviewAnnotationTheme(), labels };
    const serializedTheme = JSON.stringify(theme);
    if (serializedTheme === lastSerializedTheme) return;
    lastSerializedTheme = serializedTheme;
    void preview.setAnnotationTheme(theme).catch(() => {
      lastSerializedTheme = "";
    });
  };
  const syncLabels = () => {
    const current = ++revision;
    void readAnnotationLabels()
      .then((next) => {
        if (revision !== current) return;
        labels = next;
        syncTheme();
      })
      .catch(() => undefined);
  };
  const unsubscribe = onLocaleChange(syncLabels);
  syncLabels();
  // App services start before the first paint, when the theme styles may not be applied yet.
  const frameId = window.requestAnimationFrame(syncTheme);
  const observer = new MutationObserver(syncTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "dir"],
  });
  const headObserver = new MutationObserver(syncTheme);
  headObserver.observe(document.head, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  return () => {
    revision++;
    unsubscribe();
    window.cancelAnimationFrame(frameId);
    observer.disconnect();
    headObserver.disconnect();
  };
}

function openLinkInPreview({
  tabId,
  url,
  background,
  // SCIENT-FORK:START — an extension's link opens in the profile the extension runs in.
  profileId,
  // SCIENT-FORK:END
}: DesktopPreviewOpenLinkEvent): void {
  // SCIENT-FORK:START — every app window hears the page's request; the window hosting it opens it.
  if (!hostsPreviewTab(tabId)) return;
  // SCIENT-FORK:END
  const source = hostedBrowserSessions(
    readActivePreviewSessions(),
    appAtomRegistry.get(primaryEnvironmentIdAtom),
  ).find((session) => session.runtimeTabId === tabId);
  if (!source) return;
  void openUrlInPreview({
    threadRef: source.threadRef,
    url,
    openPreview: (input) => runAtomCommand(appAtomRegistry, previewEnvironment.open, input),
    // SCIENT-FORK:START — an extension's link opens in the profile the extension runs in.
    profileId: profileId ?? source.snapshot.profileId,
    // SCIENT-FORK:END
    background,
  });
}

// SCIENT-FORK:START — Scient Browser: Google sign-in is stopped and explained.
function signInBlockedInPreview(event: DesktopPreviewSignInBlockedEvent): void {
  if (!hostsPreviewTab(event.tabId)) return;
  const source = hostedBrowserSessions(
    readActivePreviewSessions(),
    appAtomRegistry.get(primaryEnvironmentIdAtom),
  ).find((session) => session.runtimeTabId === event.tabId);
  if (source) noteGoogleSignInBlocked(source.threadRef.environmentId, event);
}
// SCIENT-FORK:END

/** App-lifetime listeners for the desktop preview bridge: annotation theme, agent pointer, links. */
export function startElectronBrowserHost(): () => void {
  const preview = window.desktopBridge?.preview;
  if (!preview) return () => {};
  const disposers = [
    startAnnotationThemeSync(preview),
    preview.onPointerEvent((event) => {
      useBrowserPointerStore.getState().apply(event);
    }),
    preview.onOpenLink(openLinkInPreview),
    // SCIENT-FORK:START — Scient Browser: Google sign-in is stopped and explained.
    preview.onSignInBlocked(signInBlockedInPreview),
    preview.onStateChange(noteTabState),
    // SCIENT-FORK:END
    preview.onTunnelAccessRequest(({ requestId, environmentId }) => {
      void readPreviewTunnelUrl(environmentId).then((url) =>
        preview.resolveTunnelAccess(requestId, url),
      );
    }),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

export function ElectronBrowserHost() {
  const previewByThreadKey = useActivePreviewSessions();
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  useDesktopHostedPreviewSessions(primaryEnvironmentId);
  // SCIENT-FORK:START — Scient Browser: a tab asleep since a restart loads once it is shown. The
  // server wakes the ones an agent uses.
  const shown = useBrowserSurfaceStore(
    useShallow(({ byTabId }) => Object.keys(byTabId).filter((id) => byTabId[id]!.visible)),
  );
  const sessions = hostedBrowserSessions(previewByThreadKey, primaryEnvironmentId).filter(
    ({ snapshot, runtimeTabId }) => !snapshot.asleep || shown.includes(runtimeTabId),
  );
  // SCIENT-FORK:END

  if (!isElectron) return null;
  return (
    <div className="contents" data-electron-browser-host>
      {sessions.map(({ threadRef, snapshot, runtimeTabId, pictureInPicture, zoomFactor }) => {
        const url = snapshot.navStatus._tag === "Idle" ? null : snapshot.navStatus.url;
        return (
          <AuthorizedBrowserWebview
            key={runtimeTabId}
            threadRef={threadRef}
            tabId={snapshot.tabId}
            runtimeTabId={runtimeTabId}
            initialUrl={url}
            viewport={snapshot.viewport ?? FILL_PREVIEW_VIEWPORT}
            pictureInPicture={pictureInPicture}
            profileId={snapshot.profileId}
            zoomFactor={zoomFactor}
            serverDriven={snapshot.runtime === "server"}
            {...(snapshot.runtime === "server"
              ? {
                  serverRendering: {
                    colorScheme: snapshot.colorScheme ?? "system",
                    zoomFactor: snapshot.zoomFactor ?? 1,
                  },
                }
              : {})}
          />
        );
      })}
    </div>
  );
}

function AuthorizedBrowserWebview(props: ComponentProps<typeof HostedBrowserWebview>) {
  const canOperatePreview = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthPreviewOperateScope,
  );
  const profileId = useTabProfileId(props.profileId);
  // SCIENT-FORK:START — one app window hosts each desktop preview tab's webview.
  return canOperatePreview ? (
    <PreviewWindowHost
      threadRef={props.threadRef}
      tabId={props.tabId}
      runtimeTabId={props.runtimeTabId}
      serverDriven={props.serverDriven === true}
    >
      <HostedBrowserWebview {...props} profileId={profileId} />
    </PreviewWindowHost>
  ) : null;
  // SCIENT-FORK:END
}

// Latch after hydration: Electron fixes the partition when the guest attaches.
function useTabProfileId(profileId: string | undefined): string | undefined {
  const hydrated = useClientSettingsHydrated();
  const defaultProfileId = useBrowserDefaults().profileId;
  const [fallback, setFallback] = useState<string | undefined>(undefined);
  if (profileId === undefined && hydrated && fallback === undefined) {
    setFallback(defaultProfileId);
  }
  return profileId ?? fallback;
}
