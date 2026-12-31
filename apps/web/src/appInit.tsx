import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { createBrowserHistory, createHashHistory } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import { getMessages, onLocaleChange } from "gt-react";

import { applyAppearanceContrast } from "./appearanceContrast";
import { applyAppearanceFontVariables, TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "./appearanceFonts";
import { startElectronBrowserHost } from "./browser/ElectronBrowserHost";
import { startBrowserProfileReporting } from "./browser/BrowserProfileReporter";
import { startPreviewTitleRecording } from "./browserHistoryStore";
import { setServerRelayTelemetry } from "./cloud/publicConfig";
import { startClientErrorReporting } from "./lib/clientErrorReporting";
import { startFollowingWorkspaceDefaults } from "./lib/followWorkspaceDefaults";
import { startTelemetry } from "./lib/telemetryFleet";
import {
  dismissChatOverlays,
  retainThreadOverlaysForThread,
} from "./components/chat/threadOverlayRetention";
import { resolveWindowTitleThreadStatus } from "./components/Sidebar.logic";
import { startSshPasswordPromptQueue } from "./components/desktop/SshPasswordPromptDialog";
import { startKeybindingsUpdateToasts } from "./components/KeybindingsUpdateToast";
import { startThreadNotifications } from "./components/ThreadNotificationCoordinator";
import { startAgentOpenedPreviews } from "./components/preview/agentOpenedPreviews";
import {
  getAppModalReturnThreadTarget,
  isAppModalPage,
  startMainAppLocationTracking,
} from "./components/sidebar/mainAppLocation";
import { APP_BASE_NAME, APP_DISPLAY_NAME, APP_STAGE_LABEL } from "./branding";
import { resolveServerBackedAppDisplayName, resolveWindowTitle } from "./branding.logic";
import { isElectron } from "./env";
// SCIENT-FORK:START desktop-reload-save-coordination
import { startDesktopReloadHandling } from "./lib/desktopReload";
// SCIENT-FORK:END desktop-reload-save-coordination
// SCIENT-FORK:START — Scient Accounts: saved sign-ins and session checks run in the background.
import { startAccountWatchers } from "./scient/accounts/accountWatchers";
// SCIENT-FORK:END
// SCIENT-FORK:START — a window opened for a side panel tab shows it.
import { startTabTransfers } from "./scient/multiWindow/tabTransfer";
import { applyPanelTabWindowRequest } from "./scient/multiWindow/panelTabWindow";
// SCIENT-FORK:END
import { navigateHistory, skipEmbeddedPages } from "./navigationHistory";
import { registerMenuAction } from "./shortcuts/dispatcher";
import {
  subscribeComposerDraftModelReconciliation,
  subscribeDraftThreadPromotion,
  subscribeMovedComposerDrafts,
  useComposerDraftStore,
} from "./composerDraftStore";
import { environmentCatalog } from "./connection/catalog";
import { startDefaultThemeAdoption } from "./hooks/useDefaultTheme";
import { startEnvironmentThemeRepaint } from "./hooks/useEnvironmentTheme";
import { startThemeBackground } from "./themeBackground";
import { readLocalStorageValue, subscribeLocalStorageKey } from "./hooks/useLocalStorage";
import { startHostEnvironmentLookup } from "./state/primaryEnvironment";
import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettingsHydration,
  startModelPreferencesMigration,
  startClientWordsMigration,
  subscribeClientSettings,
} from "./hooks/useSettings";
import { syncBrowserChromeTheme } from "./hooks/useTheme";
import { startThreadVisitedMigration } from "./hooks/useThreadVisitedMigration";
import { installDesktopPasteAsText } from "./lib/desktopPasteAsText";
import { syncDocumentPinchZoomAttribute } from "./lib/pinchZoom";
import {
  syncDocumentElectronPlatformClasses,
  syncDocumentWindowControlsOverlayClass,
} from "./lib/windowControlsOverlay";
import { startProviderAuthDelivery } from "./providerAuthDelivery";
import { getRouter, type AppRouter } from "./router";
import { isThreadPoppedOut, useThreadPopoutStore } from "./threadPopoutStore";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { environmentProjects } from "./state/projects";
import { primaryRelayTracingAllowedAtom, primaryServerConfigAtom } from "./state/server";
import { environmentShell } from "./state/shell";
import { startWorkspaceFocus } from "./lib/workspaceFocus";
// SCIENT-FORK: setI18nLanguage applies the language setting.
import { setI18nLanguage, startI18n, whenLocaleReady } from "./i18n/runtime";
import { guardDomAgainstPageTranslation } from "./lib/pageTranslationGuard";
import { registerOpenFavoriteEditorCommand } from "./components/chat/OpenInPickerShortcut";
import {
  environmentThreadShells,
  installIdleThreadPages,
  threadEnvironment,
} from "./state/threads";
import { resolveActiveThreadRouteRef, resolveThreadRouteTarget } from "./threadRoutes";
import { msg } from "gt-react";
import { ensureClientSettingsHydrated } from "./hooks/useSettings";
import { isLocalEnvironmentDisabled } from "./localEnvironment";

/** Writes appearance settings onto the document, touching only the groups that changed. */
function startClientAppearance(): void {
  const root = document.documentElement;
  let applied: ClientSettings | null = null;
  let appliedSeparateFonts: boolean | null = null;
  const apply = () => {
    const settings = getClientSettings();
    const previous = applied;
    applied = settings;
    const separateFonts = readLocalStorageValue(
      TYPOGRAPHY_ADVANCED_STORAGE_KEY,
      false,
      Schema.Boolean,
    );
    const previousSeparateFonts = appliedSeparateFonts;
    appliedSeparateFonts = separateFonts;
    if (previous?.diffColorScheme !== settings.diffColorScheme) {
      root.dataset.diffColorScheme = settings.diffColorScheme;
    }
    if (previous?.chatWidth !== settings.chatWidth) {
      root.dataset.chatWidth = settings.chatWidth;
    }
    if (previous?.htmlPreviewWidth !== settings.htmlPreviewWidth) {
      root.dataset.htmlPreviewWidth = settings.htmlPreviewWidth;
    }
    if (previous?.appearanceContrast !== settings.appearanceContrast) {
      applyAppearanceContrast(root, settings.appearanceContrast);
    }
    if (previous?.glassOpacity !== settings.glassOpacity) {
      root.style.setProperty("--glass-opacity", `${settings.glassOpacity}%`);
      if (settings.glassOpacity === 100) {
        root.style.setProperty("--glass-blur", "0px");
        root.style.setProperty("--glass-backdrop-filter", "none");
      } else {
        root.style.removeProperty("--glass-blur");
        root.style.removeProperty("--glass-backdrop-filter");
      }
    }
    if (
      previous?.fontFamilySans !== settings.fontFamilySans ||
      previous.fontFamilyCode !== settings.fontFamilyCode ||
      previous.fontFamilyComposer !== settings.fontFamilyComposer ||
      previous.fontSizeInterface !== settings.fontSizeInterface ||
      previous.fontSizePrompt !== settings.fontSizePrompt ||
      previous.fontWeightInterface !== settings.fontWeightInterface ||
      previous.fontSizeCode !== settings.fontSizeCode ||
      previous.fontSmoothing !== settings.fontSmoothing ||
      previousSeparateFonts !== separateFonts
    ) {
      applyAppearanceFontVariables(root, {
        sans: settings.fontFamilySans,
        code: settings.fontFamilyCode,
        composer: settings.fontFamilyComposer,
        sizeInterface: settings.fontSizeInterface,
        // SCIENT-FORK:START — interface weight shares the single appearance subscription.
        weightInterface: settings.fontWeightInterface,
        // SCIENT-FORK:END
        sizePrompt: settings.fontSizePrompt,
        sizeCode: settings.fontSizeCode,
        smoothing: settings.fontSmoothing,
        separate: separateFonts,
      });
    }
  };
  subscribeClientSettings(apply);
  subscribeLocalStorageKey(TYPOGRAPHY_ADVANCED_STORAGE_KEY, apply);
  apply();
}

function readOpenThreadRef(router: AppRouter): ScopedThreadRef | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  return resolveActiveThreadRouteRef(target, draft);
}

/** The thread whose chat is mounted, including an unsent draft and the one under Settings or Usage. */
function readMountedThreadRef(router: AppRouter): ScopedThreadRef | null {
  const { matches } = router.state;
  const target = matches.some((match) => isAppModalPage(match.pathname))
    ? getAppModalReturnThreadTarget()
    : resolveThreadRouteTarget(matches.at(-1)?.params ?? {});
  if (target?.kind !== "draft") return target?.threadRef ?? null;
  const drafts = useComposerDraftStore.getState();
  const draft = drafts.getDraftSession(target.draftId);
  return draft
    ? scopeThreadRef(draft.environmentId, draft.threadId)
    : drafts.getPromotedDraftRedirect(target.draftId);
}

/**
 * Names the open thread and its project in the window title, or the app when none is open.
 * Screen readers read it on Alt+Tab, so it can lead with the thread and what it's doing.
 */
function startDocumentTitle(router: AppRouter): void {
  const readOnGuestPage = () => router.state.matches.some((match) => match.routeId === "/guest");
  let openThreadRef = readOpenThreadRef(router);
  let onGuestPage = readOnGuestPage();
  const write = async () => {
    if (!isClientSettingsHydrated() || getClientSettings().broadcastMode) {
      if (document.title !== APP_DISPLAY_NAME) document.title = APP_DISPLAY_NAME;
      return;
    }
    const m = await getMessages();
    // GuestPage titles the tab after the shared thread.
    if (onGuestPage || getClientSettings().broadcastMode) return;
    const thread =
      openThreadRef === null
        ? null
        : appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(openThreadRef));
    const project =
      thread === null
        ? null
        : appAtomRegistry.get(
            environmentProjects.projectAtom(
              scopeProjectRef(thread.environmentId, thread.projectId),
            ),
          );
    const title = resolveWindowTitle({
      appDisplayName: resolveServerBackedAppDisplayName({
        baseName: APP_BASE_NAME,
        fallbackDisplayName: APP_DISPLAY_NAME,
        fallbackStageLabel: APP_STAGE_LABEL,
        primaryServerVersion:
          appAtomRegistry.get(primaryServerConfigAtom)?.environment.serverVersion ?? null,
      }),
      projectTitle: project ? (scratchProjectDefaultLabel(project, m) ?? project.title) : null,
      threadTitle: thread?.title ?? null,
      ...(getClientSettings().screenReaderWindowTitle && {
        screenReader: {
          threadStatus: thread === null ? null : resolveWindowTitleThreadStatus(thread, m),
        },
      }),
      desktop: isElectron,
    });
    // Projects change whenever any project does; most changes leave the title alone.
    if (document.title !== title) document.title = title;
  };
  // The open thread's own shell, since the shell lists skip threads hidden by a tag filter.
  let unsubscribeOpenThread = () => {};
  const watchOpenThread = () => {
    unsubscribeOpenThread();
    unsubscribeOpenThread =
      openThreadRef === null
        ? () => {}
        : appAtomRegistry.subscribe(
            environmentThreadShells.quietThreadShellAtom(openThreadRef),
            write,
          );
  };
  // The draft store changes on every keystroke; only a new open thread matters here.
  const updateOpenThread = () => {
    const next = readOpenThreadRef(router);
    const nextOnGuestPage = readOnGuestPage();
    if (
      nextOnGuestPage === onGuestPage &&
      (next && scopedThreadKey(next)) === (openThreadRef && scopedThreadKey(openThreadRef))
    ) {
      return;
    }
    openThreadRef = next;
    onGuestPage = nextOnGuestPage;
    watchOpenThread();
    write();
  };
  watchOpenThread();
  appAtomRegistry.subscribe(primaryServerConfigAtom, write, { immediate: true });
  appAtomRegistry.subscribe(environmentProjects.projectsAtom, write);
  subscribeClientSettings(write);
  subscribeClientSettingsHydration(write);
  onLocaleChange(write);
  router.subscribe("onResolved", updateOpenThread);
  useComposerDraftStore.subscribe(updateOpenThread);
}

/**
 * Each route paints its own surface, which the browser chrome samples once it is on screen.
 * onRendered only fires for a new href; onResolved also covers `router.invalidate()`, which
 * can swap the root between the bare outlet and the shell at the same address.
 */
function startBrowserChromeThemeSync(router: AppRouter): void {
  const resync = () => window.requestAnimationFrame(syncBrowserChromeTheme);
  router.subscribe("onRendered", resync);
  router.subscribe("onResolved", resync);
}

/**
 * Chat overlays belong to the thread they were opened in, so they drop when its view goes: the
 * route leaves the thread, or its pop-out closes.
 */
function startThreadOverlayRetention(router: AppRouter): void {
  const retain = () => {
    const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    const draftSession =
      target?.kind === "draft"
        ? useComposerDraftStore.getState().getDraftSession(target.draftId)
        : null;
    const threadRef =
      target?.kind === "server"
        ? target.threadRef
        : draftSession
          ? scopeThreadRef(draftSession.environmentId, draftSession.threadId)
          : null;
    retainThreadOverlaysForThread(threadRef ? scopedThreadKey(threadRef) : null);
  };
  router.subscribe("onResolved", retain);
  useThreadPopoutStore.subscribe((next, previous) => {
    if (next.popouts.length >= previous.popouts.length) return;
    for (const popout of previous.popouts) {
      if (!next.popouts.includes(popout)) dismissChatOverlays(popout.key);
    }
    retain();
  });
}

/**
 * Starts every app-lifetime service once, before the first render, and returns the router.
 * They run for the life of the page, so their disposers are dropped here.
 */
export function startAppServices(): AppRouter {
  // Ahead of the history: the provider auth code must leave the address before anything reads it.
  startProviderAuthDelivery();
  // SCIENT-FORK:START — the panel tab request leaves the address before the router reads it.
  const ticket = isElectron ? applyPanelTabWindowRequest(window) : undefined;
  // SCIENT-FORK:END

  // Electron loads the app from a file-backed shell, so hash history avoids path resolution issues.
  const router = getRouter(
    skipEmbeddedPages(isElectron ? createHashHistory() : createBrowserHistory()),
  );
  // The desktop app sends these for macOS swipe gestures.
  registerMenuAction("navigation.back", () => navigateHistory("back"));
  registerMenuAction("navigation.forward", () => navigateHistory("forward"));

  if (isElectron) {
    startTabTransfers(router, ticket);
    syncDocumentElectronPlatformClasses(navigator.platform);
    syncDocumentWindowControlsOverlayClass();
    // SCIENT-FORK:START desktop-reload-save-coordination
    startDesktopReloadHandling();
    // SCIENT-FORK:END desktop-reload-save-coordination
  }

  syncDocumentPinchZoomAttribute();
  installDesktopPasteAsText(window.desktopBridge, window);
  guardDomAgainstPageTranslation();

  startClientAppearance();
  startI18n();
  // SCIENT-FORK:START — the runtime does not read app settings; see setI18nLanguage.
  const applyLanguageSetting = () => void setI18nLanguage(getClientSettings().language);
  subscribeClientSettings(applyLanguageSetting);
  applyLanguageSetting();
  // SCIENT-FORK:END
  if (isElectron && !isLocalEnvironmentDisabled()) {
    const writeConnectionLabel = async () => {
      await whenLocaleReady();
      const panel = document.getElementById("boot-shell-progress");
      if (!panel) return;
      const m = await getMessages();
      panel.dataset.connecting = m(msg("Connecting to environment"));
    };
    void writeConnectionLabel();
    void ensureClientSettingsHydrated().then(writeConnectionLabel, () => undefined);
  }
  void whenLocaleReady().then(() => startDocumentTitle(router));
  startKeybindingsUpdateToasts(router);
  startThreadNotifications(appAtomRegistry, router);
  startHostEnvironmentLookup();
  appAtomRegistry.subscribe(primaryRelayTracingAllowedAtom, setServerRelayTelemetry, {
    immediate: true,
  });
  startTelemetry();
  startClientErrorReporting();
  startEnvironmentThemeRepaint();
  startThemeBackground();
  startBrowserChromeThemeSync(router);
  // SCIENT-FORK:START — a sign-in viewer needs the paired client, never background task or account actions.
  if (!isElectron && window.location.pathname === "/finish") {
    // Start the ordinary app services in a fresh document if navigation leaves this viewer.
    router.subscribe("onResolved", ({ toLocation }) => {
      if (toLocation.pathname !== "/finish") window.location.reload();
    });
    return router;
  }
  // SCIENT-FORK:END
  startDefaultThemeAdoption();
  startModelPreferencesMigration();
  startClientWordsMigration();
  startFollowingWorkspaceDefaults();
  startAgentOpenedPreviews((host) => {
    if (router.state.status !== "idle" || isThreadPoppedOut(host)) return false;
    const mounted = readMountedThreadRef(router);
    return mounted === null || scopedThreadKey(mounted) !== scopedThreadKey(host);
  });
  if (isElectron) startElectronBrowserHost();
  startPreviewTitleRecording();
  startBrowserProfileReporting();
  registerOpenFavoriteEditorCommand();
  startThreadOverlayRetention(router);
  // Drafts promote as their server threads arrive, wherever the user is.
  subscribeDraftThreadPromotion({
    registry: appAtomRegistry,
    threadShellAtom: environmentThreadShells.quietThreadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
  });
  subscribeComposerDraftModelReconciliation({
    registry: appAtomRegistry,
    threadShellAtom: environmentThreadShells.threadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
    shellStateAtom: environmentShell.stateAtom,
    pendingThreadIdsAtom: threadEnvironment.pendingThreadIdsAtom,
  });
  subscribeMovedComposerDrafts({
    registry: appAtomRegistry,
    threadShellAtom: environmentThreadShells.quietThreadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
    catalogValueAtom: environmentCatalog.catalogValueAtom,
  });
  installIdleThreadPages();
  startMainAppLocationTracking(router);
  startWorkspaceFocus(router);
  startThreadVisitedMigration(appAtomRegistry);
  startSshPasswordPromptQueue();

  // SCIENT-FORK:START — Scient Accounts: saved sign-ins and session checks run in the background.
  startAccountWatchers(appAtomRegistry);
  // SCIENT-FORK:END

  return router;
}
