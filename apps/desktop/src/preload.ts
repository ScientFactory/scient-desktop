import type {
  DesktopBridge,
  DesktopPreviewAnnotationVoiceEvent,
  DesktopPreviewFindResultEvent,
  DesktopPreviewOpenLinkEvent,
  DesktopPreviewPointerEvent,
  DesktopPreviewRecordingInputEvent,
  // SCIENT-FORK: Scient Browser — Google sign-in is stopped and explained.
  DesktopPreviewSignInBlockedEvent,
  DesktopPreviewTabState,
  DesktopSnapShotEvent,
} from "@t3tools/contracts/ipc";
import { exposeClerkBridge } from "@clerk/electron/preload";
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";

// SCIENT-FORK:START — Scient Accounts: expose the desktop accounts bridge.
import { makeDesktopAccountsBridge } from "./scient/accounts/preloadBridge.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — feedback reports to the Scient team.
import { makeDesktopFeedbackBridge } from "./scient/feedback/preloadBridge.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Browser: the downloads list.
import { makeBrowserDownloadsBridge } from "./scient/browser/downloadsPreloadBridge.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — several app windows share one desktop process.
import { makeMultiWindowBridge } from "./scient/multiWindow/preloadBridge.ts";
import { makeBrowserExtensionsBridge } from "./scient/browserExtensions/preloadBridge.ts";
// SCIENT-FORK:END
import * as IpcChannels from "./ipc/channels.ts";
import { makeDesktopVoiceBridge } from "./scient/voice/preloadBridge.ts";
import { installSpellingSampler, type SampleOutcome } from "./scient/spelling/preloadSampler.ts";

declare const __T3CODE_BUILD_CONNECT_CONFIG__: NonNullable<DesktopBridge["connectConfig"]> | null;

const SNAP_SHOT_EVENT_TYPES = new Set([
  "requested",
  "started",
  "ready",
  "failed",
  "shortcut-changed",
]);
function isSnapShotEvent(value: unknown): value is DesktopSnapShotEvent {
  if (typeof value !== "object" || value === null) return false;
  const { type, id } = value as { type?: unknown; id?: unknown };
  return (
    typeof type === "string" &&
    SNAP_SHOT_EVENT_TYPES.has(type) &&
    (id === undefined || typeof id === "string")
  );
}

exposeClerkBridge({ passkeys: true });

// oxlint-disable-next-line t3code/no-global-process-runtime -- Electron exposes the client platform in its sandboxed preload process.
const clientPlatform = process.platform;

// SCIENT-FORK:START — spelling dictionaries follow the language being written.
if (clientPlatform !== "darwin") {
  const spellingSampler = installSpellingSampler((sample): Promise<SampleOutcome> =>
    ipcRenderer
      .invoke(IpcChannels.NOTE_SPELLING_SAMPLE_CHANNEL, sample)
      .then((outcome: SampleOutcome) => outcome)
      .catch(() => "failed"),
  );
  ipcRenderer.on(IpcChannels.SPELLING_DICTIONARY_READY_CHANNEL, spellingSampler.dictionaryReady);
}
// SCIENT-FORK:END

const syncHtmlFullscreen = () => {
  const element = document.fullscreenElement;
  // A preview guest's fullscreen surfaces here as its <webview>, which stays inside the window.
  void ipcRenderer.invoke(
    IpcChannels.SYNC_HTML_FULLSCREEN_CHANNEL,
    element?.classList.contains("recording-stage")
      ? "recording"
      : element !== null && element.tagName !== "WEBVIEW",
  );
};
// A reload or renderer crash never reports the old document's exit, so each document reports its start.
syncHtmlFullscreen();
document.addEventListener("fullscreenchange", syncHtmlFullscreen);

let primaryPasteEnabled = true;
try {
  primaryPasteEnabled =
    ipcRenderer.sendSync(IpcChannels.GET_PRIMARY_PASTE_ENABLED_CHANNEL) !== false;
} catch {}

if (!primaryPasteEnabled) {
  // Blink pastes the PRIMARY selection on a middle-click mouseup unless it is default-prevented.
  window.addEventListener(
    "mouseup",
    (event) => {
      if (event.button === 1) event.preventDefault();
    },
    true,
  );
}

function unwrapEnsureSshEnvironmentResult(result: unknown) {
  if (
    typeof result === "object" &&
    result !== null &&
    "type" in result &&
    result.type === IpcChannels.SSH_PASSWORD_PROMPT_CANCELLED_RESULT
  ) {
    const message =
      "message" in result && typeof result.message === "string"
        ? result.message
        : "SSH authentication cancelled.";
    throw new Error(message);
  }
  return result as Awaited<ReturnType<DesktopBridge["ensureSshEnvironment"]>>;
}

// Toggling this setting relaunches the app; cache per window to avoid repeated sync IPC.
let cachedLocalEnvironmentEnabled: boolean | undefined;

contextBridge.exposeInMainWorld("desktopBridge", {
  connectConfig: __T3CODE_BUILD_CONNECT_CONFIG__,
  isCustomFrontend: () => ipcRenderer.sendSync(IpcChannels.IS_CUSTOM_FRONTEND_CHANNEL) === true,
  restoreBundledFrontend: () => ipcRenderer.invoke(IpcChannels.RESTORE_BUNDLED_FRONTEND_CHANNEL),
  // SCIENT-FORK:START — consented update restarts: save barriers and restart receipts.
  getRestartReadinessToken: () =>
    ipcRenderer.invoke(IpcChannels.GET_RESTART_READINESS_TOKEN_CHANNEL),
  reportWorkspaceReady: (input) =>
    ipcRenderer.invoke(IpcChannels.REPORT_WORKSPACE_READY_CHANNEL, input),
  reportWorkspaceSettled: (input) =>
    ipcRenderer.invoke(IpcChannels.REPORT_WORKSPACE_SETTLED_CHANNEL, input),
  onPrepareUpdateSave: (listener) => {
    const handle = (_event: Electron.IpcRendererEvent, input: unknown) => {
      if (typeof input !== "object" || input === null) return;
      const { requestId, lockForRestart } = input as {
        requestId?: unknown;
        lockForRestart?: unknown;
      };
      if (
        typeof requestId === "string" &&
        requestId.length > 0 &&
        requestId.length <= 128 &&
        typeof lockForRestart === "boolean"
      )
        listener({ requestId, lockForRestart });
    };
    ipcRenderer.on(IpcChannels.PREPARE_UPDATE_SAVE_CHANNEL, handle);
    return () => ipcRenderer.removeListener(IpcChannels.PREPARE_UPDATE_SAVE_CHANNEL, handle);
  },
  onReleaseUpdateSave: (listener) => {
    const handle = (_event: Electron.IpcRendererEvent, requestId: unknown) => {
      if (typeof requestId === "string" && requestId.length > 0 && requestId.length <= 128)
        listener(requestId);
    };
    ipcRenderer.on(IpcChannels.RELEASE_UPDATE_SAVE_CHANNEL, handle);
    return () => ipcRenderer.removeListener(IpcChannels.RELEASE_UPDATE_SAVE_CHANNEL, handle);
  },
  completeUpdateSave: (input) =>
    ipcRenderer.invoke(IpcChannels.COMPLETE_UPDATE_SAVE_CHANNEL, input),
  // SCIENT-FORK:END
  chooseCustomFrontend: () => ipcRenderer.invoke(IpcChannels.CHOOSE_CUSTOM_FRONTEND_CHANNEL),
  getDatabaseMigrationProgress: () =>
    ipcRenderer.invoke(IpcChannels.GET_DATABASE_MIGRATION_PROGRESS_CHANNEL),
  getAppBranding: () => {
    const result = ipcRenderer.sendSync(IpcChannels.GET_APP_BRANDING_CHANNEL);
    if (typeof result !== "object" || result === null) {
      return null;
    }
    return result as ReturnType<DesktopBridge["getAppBranding"]>;
  },
  getRelayTelemetryEnabled: () => {
    const enabled = ipcRenderer.sendSync(IpcChannels.GET_RELAY_TELEMETRY_ENABLED_CHANNEL);
    return enabled === null ? null : enabled === true;
  },
  getClientPlatform: () => clientPlatform,
  restartAudioService: () => ipcRenderer.invoke(IpcChannels.RESTART_AUDIO_SERVICE_CHANNEL),
  // SCIENT-FORK:START — keep the computer awake while threads work.
  keepAwake: (choice) => ipcRenderer.invoke(IpcChannels.KEEP_AWAKE_CHANNEL, choice),
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Scient keeps running in the background.
  getAutomaticUpdates: () => ipcRenderer.sendSync(IpcChannels.GET_AUTOMATIC_UPDATES) === true,
  setAutomaticUpdates: (enabled) => ipcRenderer.invoke(IpcChannels.SET_AUTOMATIC_UPDATES, enabled),
  onUpdateNotice: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, visible: unknown) =>
      listener(visible === true);
    ipcRenderer.on(IpcChannels.UPDATE_NOTICE, handler);
    return () => {
      ipcRenderer.removeListener(IpcChannels.UPDATE_NOTICE, handler);
    };
  },
  dismissUpdateReadyCard: (version) =>
    ipcRenderer.invoke(IpcChannels.UPDATE_DISMISS_READY_CARD_CHANNEL, version),
  onForegroundReturn: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (typeof payload !== "object" || payload === null) return;
      const { awayMs, returnedAt } = payload as { awayMs?: unknown; returnedAt?: unknown };
      if (
        typeof awayMs === "number" &&
        Number.isFinite(awayMs) &&
        awayMs >= 0 &&
        typeof returnedAt === "number" &&
        Number.isFinite(returnedAt)
      ) {
        listener({ awayMs, returnedAt });
      }
    };
    ipcRenderer.on(IpcChannels.UPDATE_FOREGROUND_RETURN_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(IpcChannels.UPDATE_FOREGROUND_RETURN_CHANNEL, handler);
    };
  },
  reportUserActivity: () => ipcRenderer.invoke(IpcChannels.UPDATE_USER_ACTIVITY_CHANNEL),
  getKeepRunningInBackground: () =>
    ipcRenderer.sendSync(IpcChannels.GET_KEEP_RUNNING_IN_BACKGROUND_CHANNEL) === true,
  setKeepRunningInBackground: (enabled) =>
    ipcRenderer.invoke(IpcChannels.SET_KEEP_RUNNING_IN_BACKGROUND_CHANNEL, enabled),
  // SCIENT-FORK:END
  // SCIENT-FORK:START — the unread-answer app badge.
  setUnreadAnswerBadge: (badge) =>
    ipcRenderer.invoke(IpcChannels.SET_UNREAD_ANSWER_BADGE_CHANNEL, badge),
  setRunningWork: (count) => ipcRenderer.invoke(IpcChannels.SET_RUNNING_WORK_CHANNEL, count),
  // SCIENT-FORK:END
  // SCIENT-FORK:START — conversation files the OS opened with Scient.
  takeOpenedConversationFiles: () =>
    ipcRenderer.invoke(IpcChannels.TAKE_OPENED_CONVERSATION_FILES_CHANNEL),
  onConversationFilesOpened: (listener) => {
    const wrappedListener = () => listener();
    ipcRenderer.on(IpcChannels.CONVERSATION_FILES_OPENED_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.CONVERSATION_FILES_OPENED_CHANNEL, wrappedListener);
    };
  },
  uploadOpenedConversationFile: (request) =>
    ipcRenderer.invoke(IpcChannels.UPLOAD_OPENED_CONVERSATION_FILE_CHANNEL, request),
  cancelOpenedConversationFileUpload: (request) =>
    ipcRenderer.invoke(IpcChannels.CANCEL_OPENED_CONVERSATION_FILE_UPLOAD_CHANNEL, request),
  releaseOpenedConversationFile: (request) =>
    ipcRenderer.invoke(IpcChannels.RELEASE_OPENED_CONVERSATION_FILE_CHANNEL, request),
  // SCIENT-FORK:END
  setNotificationBadge: (badge) =>
    ipcRenderer.invoke(IpcChannels.SET_NOTIFICATION_BADGE_CHANNEL, badge),
  onNotificationBadgeClear: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IpcChannels.SET_NOTIFICATION_BADGE_CHANNEL, handler);
    return () => ipcRenderer.removeListener(IpcChannels.SET_NOTIFICATION_BADGE_CHANNEL, handler);
  },
  threadNotifications: {
    show: (notification) =>
      ipcRenderer.invoke(IpcChannels.SHOW_THREAD_NOTIFICATION_CHANNEL, notification),
    close: (id) => ipcRenderer.invoke(IpcChannels.CLOSE_THREAD_NOTIFICATION_CHANNEL, id),
    setReady: (ready) => ipcRenderer.invoke(IpcChannels.THREAD_NOTIFICATION_READY_CHANNEL, ready),
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, event: Parameters<typeof listener>[0]) =>
        listener(event);
      ipcRenderer.on(IpcChannels.THREAD_NOTIFICATION_EVENT_CHANNEL, handler);
      return () =>
        ipcRenderer.removeListener(IpcChannels.THREAD_NOTIFICATION_EVENT_CHANNEL, handler);
    },
  },
  onSystemResume: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IpcChannels.SYSTEM_RESUME_CHANNEL, handler);
    return () => ipcRenderer.removeListener(IpcChannels.SYSTEM_RESUME_CHANNEL, handler);
  },
  onTrackpadScrollBegin: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IpcChannels.TRACKPAD_SCROLL_BEGIN_CHANNEL, handler);
    return () => ipcRenderer.removeListener(IpcChannels.TRACKPAD_SCROLL_BEGIN_CHANNEL, handler);
  },
  onTrackpadScrollEnd: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IpcChannels.TRACKPAD_SCROLL_END_CHANNEL, handler);
    return () => ipcRenderer.removeListener(IpcChannels.TRACKPAD_SCROLL_END_CHANNEL, handler);
  },
  flushLocalStorage: () => ipcRenderer.invoke(IpcChannels.FLUSH_LOCAL_STORAGE_CHANNEL),
  revealWindow: () => ipcRenderer.invoke(IpcChannels.REVEAL_WINDOW_CHANNEL),
  allowThreadPopout: (name) => ipcRenderer.invoke(IpcChannels.ALLOW_THREAD_POPOUT_CHANNEL, name),
  revealThreadPopout: (name) => ipcRenderer.invoke(IpcChannels.REVEAL_THREAD_POPOUT_CHANNEL, name),
  getPrimaryPasteEnabled: () => primaryPasteEnabled,
  getSystemLocale: () => {
    const result = ipcRenderer.sendSync(IpcChannels.GET_SYSTEM_LOCALE_CHANNEL);
    return typeof result === "string" ? result : null;
  },
  getPreferredSystemLanguages: () => {
    const result: unknown = ipcRenderer.sendSync(
      IpcChannels.GET_PREFERRED_SYSTEM_LANGUAGES_CHANNEL,
    );
    return Array.isArray(result) ? result.filter((tag) => typeof tag === "string") : [];
  },
  getLocalEnvironmentBootstraps: () => {
    const result = ipcRenderer.sendSync(IpcChannels.GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL);
    if (!Array.isArray(result)) {
      return [];
    }
    return result as ReturnType<DesktopBridge["getLocalEnvironmentBootstraps"]>;
  },
  getLocalEnvironmentBearerToken: (rejectedToken) =>
    ipcRenderer.invoke(IpcChannels.GET_LOCAL_ENVIRONMENT_BEARER_TOKEN_CHANNEL, rejectedToken),
  getLocalEnvironmentEnabled: () => {
    cachedLocalEnvironmentEnabled ??=
      ipcRenderer.sendSync(IpcChannels.GET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL) !== false;
    return cachedLocalEnvironmentEnabled;
  },
  setLocalEnvironmentEnabled: (enabled) => {
    cachedLocalEnvironmentEnabled = undefined;
    return ipcRenderer.invoke(IpcChannels.SET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL, enabled);
  },
  getHostEnvironmentId: () => ipcRenderer.invoke(IpcChannels.GET_HOST_ENVIRONMENT_ID_CHANNEL),
  getClientSettings: () => ipcRenderer.invoke(IpcChannels.GET_CLIENT_SETTINGS_CHANNEL),
  setClientSettings: (settings) =>
    ipcRenderer.invoke(IpcChannels.SET_CLIENT_SETTINGS_CHANNEL, settings),
  requestSnapShotPermissions: (includeAccessibility) =>
    ipcRenderer.invoke(IpcChannels.REQUEST_SNAP_SHOT_PERMISSIONS_CHANNEL, includeAccessibility),
  getSnapShotState: () => ipcRenderer.invoke(IpcChannels.GET_SNAP_SHOT_STATE_CHANNEL),
  setupSnapShot: (action) => ipcRenderer.invoke(IpcChannels.SETUP_SNAP_SHOT_CHANNEL, action),
  previewSnapShotConfig: (request) =>
    ipcRenderer.invoke(IpcChannels.PREVIEW_SNAP_SHOT_CONFIG_CHANNEL, request),
  applySnapShotConfig: (id) => ipcRenderer.invoke(IpcChannels.APPLY_SNAP_SHOT_CONFIG_CHANNEL, id),
  checkSnapShotShortcut: (shortcut) =>
    ipcRenderer.invoke(IpcChannels.CHECK_SNAP_SHOT_SHORTCUT_CHANNEL, shortcut),
  setSnapShotShortcutSuppressed: (suppressed) =>
    ipcRenderer.invoke(IpcChannels.SET_SNAP_SHOT_SHORTCUT_SUPPRESSED_CHANNEL, suppressed),
  listPendingSnapShots: () => ipcRenderer.invoke(IpcChannels.LIST_PENDING_SNAP_SHOTS_CHANNEL),
  readSnapShot: (id) => ipcRenderer.invoke(IpcChannels.READ_SNAP_SHOT_CHANNEL, id),
  setSnapShotAnimationDestination: (destination) =>
    ipcRenderer.invoke(IpcChannels.SET_SNAP_SHOT_ANIMATION_DESTINATION_CHANNEL, destination),
  dismissSnapShotAnimation: (id) =>
    ipcRenderer.invoke(IpcChannels.DISMISS_SNAP_SHOT_ANIMATION_CHANNEL, id),
  acknowledgeSnapShot: (id) => ipcRenderer.invoke(IpcChannels.ACKNOWLEDGE_SNAP_SHOT_CHANNEL, id),
  getConnectionCatalog: () => ipcRenderer.invoke(IpcChannels.GET_CONNECTION_CATALOG_CHANNEL),
  setConnectionCatalog: (catalog, sshTunnelClaim) =>
    ipcRenderer.invoke(
      IpcChannels.SET_CONNECTION_CATALOG_CHANNEL,
      sshTunnelClaim === undefined ? catalog : { catalog, sshTunnelClaim },
    ),
  discoverSshHosts: () => ipcRenderer.invoke(IpcChannels.DISCOVER_SSH_HOSTS_CHANNEL),
  resolveSshHost: (alias) => ipcRenderer.invoke(IpcChannels.RESOLVE_SSH_HOST_CHANNEL, alias),
  ensureSshEnvironment: async (target, options) =>
    unwrapEnsureSshEnvironmentResult(
      await ipcRenderer.invoke(IpcChannels.ENSURE_SSH_ENVIRONMENT_CHANNEL, {
        target,
        ...(options === undefined ? {} : { options }),
      }),
    ),
  releaseSshTunnelClaim: (claim) =>
    ipcRenderer.invoke(IpcChannels.RELEASE_SSH_TUNNEL_CLAIM_CHANNEL, claim),
  disconnectSshEnvironment: (target) =>
    ipcRenderer.invoke(IpcChannels.DISCONNECT_SSH_ENVIRONMENT_CHANNEL, target),
  fetchSshEnvironmentDescriptor: (httpBaseUrl) =>
    ipcRenderer.invoke(IpcChannels.FETCH_SSH_ENVIRONMENT_DESCRIPTOR_CHANNEL, { httpBaseUrl }),
  bootstrapSshBearerSession: (httpBaseUrl, credential) =>
    ipcRenderer.invoke(IpcChannels.BOOTSTRAP_SSH_BEARER_SESSION_CHANNEL, {
      httpBaseUrl,
      credential,
    }),
  fetchSshSessionState: (httpBaseUrl, bearerToken) =>
    ipcRenderer.invoke(IpcChannels.FETCH_SSH_SESSION_STATE_CHANNEL, { httpBaseUrl, bearerToken }),
  onSshPasswordPrompt: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, request: unknown) => {
      if (typeof request !== "object" || request === null) return;
      listener(request as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(IpcChannels.SSH_PASSWORD_PROMPT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.SSH_PASSWORD_PROMPT_CHANNEL, wrappedListener);
    };
  },
  onSshPasswordPromptSettled: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, requestId: unknown) => {
      if (typeof requestId !== "string") return;
      listener(requestId);
    };

    ipcRenderer.on(IpcChannels.SSH_PASSWORD_PROMPT_SETTLED_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.SSH_PASSWORD_PROMPT_SETTLED_CHANNEL, wrappedListener);
    };
  },
  resolveSshPasswordPrompt: (requestId, password) =>
    ipcRenderer.invoke(IpcChannels.RESOLVE_SSH_PASSWORD_PROMPT_CHANNEL, { requestId, password }),
  getServerExposureState: () => ipcRenderer.invoke(IpcChannels.GET_SERVER_EXPOSURE_STATE_CHANNEL),
  setServerExposureMode: (mode) =>
    ipcRenderer.invoke(IpcChannels.SET_SERVER_EXPOSURE_MODE_CHANNEL, mode),
  setTailscaleServeEnabled: (input) =>
    ipcRenderer.invoke(IpcChannels.SET_TAILSCALE_SERVE_ENABLED_CHANNEL, input),
  getAdvertisedEndpoints: () => ipcRenderer.invoke(IpcChannels.GET_ADVERTISED_ENDPOINTS_CHANNEL),
  getWslState: () => ipcRenderer.invoke(IpcChannels.GET_WSL_STATE_CHANNEL),
  setWslBackendEnabled: (enabled) =>
    ipcRenderer.invoke(IpcChannels.SET_WSL_BACKEND_ENABLED_CHANNEL, enabled),
  setWslDistro: (distro) => ipcRenderer.invoke(IpcChannels.SET_WSL_DISTRO_CHANNEL, distro),
  setWslOnly: (enabled) => ipcRenderer.invoke(IpcChannels.SET_WSL_ONLY_CHANNEL, enabled),
  pickFolder: (options) => ipcRenderer.invoke(IpcChannels.PICK_FOLDER_CHANNEL, options),
  toLocalBackendPath: (backendId, path) =>
    ipcRenderer.invoke(IpcChannels.TO_LOCAL_BACKEND_PATH_CHANNEL, { backendId, path }),
  pickProjectFavicon: (initialPath) =>
    ipcRenderer.invoke(IpcChannels.PICK_PROJECT_FAVICON_CHANNEL, initialPath),
  saveAssetCopy: (request) => ipcRenderer.invoke(IpcChannels.SAVE_ASSET_COPY_CHANNEL, request),
  savePdfBytesCopy: (request) =>
    ipcRenderer.invoke(IpcChannels.SAVE_PDF_BYTES_COPY_CHANNEL, request),
  revealSavedAsset: (path) => ipcRenderer.invoke(IpcChannels.REVEAL_SAVED_ASSET_CHANNEL, path),
  renderDocumentPagePdf: (input) =>
    ipcRenderer.invoke(IpcChannels.RENDER_DOCUMENT_PAGE_PDF_CHANNEL, input),
  pickThemeFiles: () => ipcRenderer.invoke(IpcChannels.PICK_THEME_FILES_CHANNEL, undefined),
  getPathForFile: (file: File) => {
    try {
      const filePath = webUtils.getPathForFile(file);
      return typeof filePath === "string" && filePath.trim().length > 0 ? filePath : null;
    } catch {
      return null;
    }
  },
  setTheme: (theme) => ipcRenderer.invoke(IpcChannels.SET_THEME_CHANNEL, theme),
  copyPngToClipboard: (png) => ipcRenderer.invoke(IpcChannels.COPY_PNG_TO_CLIPBOARD_CHANNEL, png),
  // SCIENT-FORK:START — leave the choice on this device.
  completeProviderReturn: (url: string, connected: boolean) =>
    ipcRenderer.invoke(IpcChannels.COMPLETE_PROVIDER_RETURN, { url, connected }),
  prepareProviderReturn: () => ipcRenderer.invoke(IpcChannels.PREPARE_PROVIDER_RETURN),
  pickProjectZip: () => ipcRenderer.invoke(IpcChannels.PICK_PROJECT_ZIP),
  localDriveFolder: () => ipcRenderer.invoke(IpcChannels.LOCAL_DRIVE_FOLDER),
  providerSignInBrowsers: () => ipcRenderer.invoke(IpcChannels.PROVIDER_SIGN_IN_BROWSERS),
  openProviderChrome: (url: string, directory: string | null) =>
    ipcRenderer.invoke(IpcChannels.OPEN_PROVIDER_CHROME, { url, directory }),
  // SCIENT-FORK:END
  receiveProviderAuthCallback: (url: string) =>
    ipcRenderer.invoke(IpcChannels.RECEIVE_PROVIDER_AUTH_CALLBACK_CHANNEL, url),
  cancelProviderAuthCallback: (url: string) =>
    ipcRenderer.invoke(IpcChannels.CANCEL_PROVIDER_AUTH_CALLBACK_CHANNEL, url),
  startFileDrag: (input) => ipcRenderer.invoke(IpcChannels.START_FILE_DRAG_CHANNEL, input),
  openExternal: (url: string) => ipcRenderer.invoke(IpcChannels.OPEN_EXTERNAL_CHANNEL, url),
  readMedia: (url: string) => ipcRenderer.invoke(IpcChannels.READ_MEDIA_CHANNEL, url),
  ...(clientPlatform === "linux" && (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP)
    ? { takeWslImagePaste: () => ipcRenderer.invoke(IpcChannels.TAKE_WSL_IMAGE_PASTE_CHANNEL) }
    : {}),
  writeClipboardPng: (png: Uint8Array) =>
    ipcRenderer.invoke(IpcChannels.WRITE_CLIPBOARD_PNG_CHANNEL, png),
  copyFile: (input) => ipcRenderer.invoke(IpcChannels.COPY_FILE_CHANNEL, input),
  checkSystemPermission: (pane: string) =>
    ipcRenderer.invoke(IpcChannels.CHECK_SYSTEM_PERMISSION_CHANNEL, pane),
  appleSpeech: {
    supportedLocales: () =>
      ipcRenderer.invoke(IpcChannels.APPLE_SPEECH_AVAILABLE_CHANNEL, undefined),
    prepare: (locale: string) =>
      ipcRenderer.invoke(IpcChannels.APPLE_SPEECH_PREPARE_CHANNEL, locale),
    transcribe: (input: { locale: string; pcm: Uint8Array }) =>
      ipcRenderer.invoke(IpcChannels.APPLE_SPEECH_TRANSCRIBE_CHANNEL, input),
  },
  openSystemSettings: (pane: string) =>
    ipcRenderer.invoke(IpcChannels.OPEN_SYSTEM_SETTINGS_CHANNEL, pane),
  probeRemoteEditors: () => ipcRenderer.invoke(IpcChannels.PROBE_REMOTE_EDITORS_CHANNEL, undefined),
  pasteAsText: (threadPopoutName) =>
    ipcRenderer.invoke(IpcChannels.PASTE_AS_TEXT_CHANNEL, threadPopoutName),
  onMenuAction: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (typeof action !== "string") return;
      listener(action);
    };

    ipcRenderer.on(IpcChannels.MENU_ACTION_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.MENU_ACTION_CHANNEL, wrappedListener);
    };
  },
  reloadMainWindow: (ignoreCache) =>
    ipcRenderer.invoke(IpcChannels.RELOAD_MAIN_WINDOW_CHANNEL, ignoreCache),
  onReloadBlocked: (listener) => {
    const wrappedListener = () => listener();
    ipcRenderer.on(IpcChannels.RELOAD_BLOCKED_CHANNEL, wrappedListener);
    return () => ipcRenderer.removeListener(IpcChannels.RELOAD_BLOCKED_CHANNEL, wrappedListener);
  },
  onSnapShotEvent: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, event: unknown) => {
      if (!isSnapShotEvent(event)) return;
      listener(event);
    };

    ipcRenderer.on(IpcChannels.SNAP_SHOT_EVENT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.SNAP_SHOT_EVENT_CHANNEL, wrappedListener);
    };
  },
  onQuitShortcut: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, hint: unknown) => {
      if (typeof hint !== "object" || hint === null || !("state" in hint)) return;
      if (hint.state === "up") {
        listener({ state: "up" });
        return;
      }
      if (
        hint.state === "down" &&
        "mode" in hint &&
        (hint.mode === "hold" || hint.mode === "double-click")
      ) {
        listener({ state: "down", mode: hint.mode });
      }
    };

    ipcRenderer.on(IpcChannels.QUIT_SHORTCUT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.QUIT_SHORTCUT_CHANNEL, wrappedListener);
    };
  },
  getWindowFullscreenState: () =>
    ipcRenderer.sendSync(IpcChannels.GET_WINDOW_FULLSCREEN_STATE_CHANNEL) === true,
  getWindowZoomFactor: () => webFrame.getZoomFactor(),
  onWindowFullscreenStateChange: (listener, threadPopoutName) => {
    const wrappedListener = (
      _event: Electron.IpcRendererEvent,
      fullscreen: unknown,
      frameName: unknown,
    ) => {
      if (typeof fullscreen !== "boolean" || frameName !== threadPopoutName) return;
      listener(fullscreen);
    };

    ipcRenderer.on(IpcChannels.WINDOW_FULLSCREEN_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.WINDOW_FULLSCREEN_STATE_CHANNEL, wrappedListener);
    };
  },
  onWindowHiddenStateChange: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, hidden: unknown) => {
      if (typeof hidden === "boolean") listener(hidden);
    };

    ipcRenderer.on(IpcChannels.WINDOW_HIDDEN_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.WINDOW_HIDDEN_STATE_CHANNEL, wrappedListener);
    };
  },
  getUpdateState: () => ipcRenderer.invoke(IpcChannels.UPDATE_GET_STATE_CHANNEL),
  setUpdateChannel: (channel, minimumVersion) =>
    ipcRenderer.invoke(IpcChannels.UPDATE_SET_CHANNEL_CHANNEL, { channel, minimumVersion }),
  checkForUpdate: () => ipcRenderer.invoke(IpcChannels.UPDATE_CHECK_CHANNEL),
  downloadUpdate: () => ipcRenderer.invoke(IpcChannels.UPDATE_DOWNLOAD_CHANNEL),
  installUpdate: (expectedVersion) =>
    ipcRenderer.invoke(IpcChannels.UPDATE_INSTALL_CHANNEL, {
      ...(expectedVersion === undefined ? {} : { expectedVersion }),
      clickedAtMs: Math.floor(performance.timeOrigin + performance.now()),
    }),
  cliCommand: {
    getState: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_GET_STATE_CHANNEL),
    install: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_INSTALL_CHANNEL),
    uninstall: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_UNINSTALL_CHANNEL),
    addToPath: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_ADD_TO_PATH_CHANNEL),
  },
  onUpdateState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(IpcChannels.UPDATE_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.UPDATE_STATE_CHANNEL, wrappedListener);
    };
  },
  webLinks: {
    setReady: (ready) => ipcRenderer.invoke(IpcChannels.WEB_LINK_READY_CHANNEL, ready),
    onOpen: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, url: unknown) => {
        if (typeof url === "string") listener(url);
      };
      ipcRenderer.on(IpcChannels.WEB_LINK_OPEN_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(IpcChannels.WEB_LINK_OPEN_CHANNEL, wrappedListener);
      };
    },
  },
  appActivation: {
    setReady: (ready) =>
      ipcRenderer.invoke(IpcChannels.DESKTOP_APP_ACTIVATION_READY_CHANNEL, ready),
    complete: (response) =>
      ipcRenderer.invoke(IpcChannels.DESKTOP_APP_ACTIVATION_COMPLETE_CHANNEL, response),
    onRequest: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, request: unknown) => {
        if (typeof request !== "object" || request === null) return;
        listener(request as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(IpcChannels.DESKTOP_APP_ACTIVATION_REQUEST_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(
          IpcChannels.DESKTOP_APP_ACTIVATION_REQUEST_CHANNEL,
          wrappedListener,
        );
      };
    },
  },
  preview: {
    setForwardedShortcuts: (shortcuts) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_FORWARDED_SHORTCUTS_CHANNEL, shortcuts),
    createTab: (tabId, defaults) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CREATE_TAB_CHANNEL, {
        tabId,
        zoomFactor: defaults?.zoomFactor,
        serverTab: defaults?.serverTab,
        colorScheme: defaults?.colorScheme,
      }),
    closeTab: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_CLOSE_TAB_CHANNEL, { tabId }),
    registerWebview: (tabId, webContentsId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_REGISTER_WEBVIEW_CHANNEL, { tabId, webContentsId }),
    navigate: (tabId, url) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_NAVIGATE_CHANNEL, { tabId, url }),
    goBack: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_GO_BACK_CHANNEL, { tabId }),
    goForward: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_GO_FORWARD_CHANNEL, { tabId }),
    refresh: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_REFRESH_CHANNEL, { tabId }),
    stopLoading: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_STOP_LOADING_CHANNEL, { tabId }),
    zoomIn: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_ZOOM_IN_CHANNEL, { tabId }),
    zoomOut: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_ZOOM_OUT_CHANNEL, { tabId }),
    resetZoom: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_RESET_ZOOM_CHANNEL, { tabId }),
    setZoomFactor: (tabId, zoomFactor) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_ZOOM_FACTOR_CHANNEL, { tabId, zoomFactor }),
    hardReload: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_HARD_RELOAD_CHANNEL, { tabId }),
    setColorScheme: (tabId, colorScheme) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_COLOR_SCHEME_CHANNEL, { tabId, colorScheme }),
    setAudioMuted: (tabId, audioMuted) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_AUDIO_MUTED_CHANNEL, { tabId, audioMuted }),
    findInPage: (tabId, text, { forward, newSession }) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_FIND_IN_PAGE_CHANNEL, {
        tabId,
        text,
        forward,
        newSession,
      }),
    stopFindInPage: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_STOP_FIND_IN_PAGE_CHANNEL, { tabId }),
    setShown: (tabId, shown) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_SHOWN_CHANNEL, { tabId, shown }),
    setCaptureDrawn: (tabId, drawn) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_CAPTURE_DRAWN_CHANNEL, { tabId, drawn }),
    openDevTools: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_OPEN_DEVTOOLS_CHANNEL, { tabId }),
    closeDevTools: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CLOSE_DEVTOOLS_CHANNEL, { tabId }),
    listBrowserImportSources: () => ipcRenderer.invoke(IpcChannels.PREVIEW_IMPORT_SOURCES_CHANNEL),
    importBrowserCookies: (input) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_IMPORT_COOKIES_CHANNEL, input),
    clearCookies: (environmentId, profileId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CLEAR_COOKIES_CHANNEL, { environmentId, profileId }),
    clearCache: (environmentId, profileId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CLEAR_CACHE_CHANNEL, { environmentId, profileId }),
    getPreviewConfig: (environmentId, profileId, tunnelLoopback) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_GET_CONFIG_CHANNEL, {
        environmentId,
        profileId,
        tunnelLoopback,
      }),
    onTunnelAccessRequest: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, request: unknown) => {
        if (typeof request !== "object" || request === null) return;
        listener(request as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(
          IpcChannels.PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL,
          wrappedListener,
        );
    },
    resolveTunnelAccess: (requestId, url) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_TUNNEL_ACCESS_RESOLVE_CHANNEL, { requestId, url }),
    forwardPort: (environmentId, remotePort) =>
      ipcRenderer.invoke(IpcChannels.PORT_FORWARD_START_CHANNEL, { environmentId, remotePort }),
    stopPortForward: (environmentId, remotePort) =>
      ipcRenderer.invoke(IpcChannels.PORT_FORWARD_STOP_CHANNEL, { environmentId, remotePort }),
    listPortForwards: () => ipcRenderer.invoke(IpcChannels.PORT_FORWARD_LIST_CHANNEL),
    sharesLoopback: (environmentId) =>
      ipcRenderer.invoke(IpcChannels.PORT_FORWARD_SHARES_LOOPBACK_CHANNEL, { environmentId }),
    onPortForwards: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, forwards: unknown) => {
        if (!Array.isArray(forwards)) return;
        listener(forwards);
      };
      ipcRenderer.on(IpcChannels.PORT_FORWARD_CHANGE_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PORT_FORWARD_CHANGE_CHANNEL, wrappedListener);
    },
    setAnnotationTheme: (theme) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_ANNOTATION_THEME_CHANNEL, { theme }),
    setBrowserQuoteOptions: (options) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_QUOTE_OPTIONS_CHANNEL, options),
    onBrowserQuote: (listener) => {
      const receive = (_event: Electron.IpcRendererEvent, ...args: Parameters<typeof listener>) =>
        listener(...args);
      ipcRenderer.on(IpcChannels.PREVIEW_QUOTE_CHANNEL, receive);
      return () => ipcRenderer.off(IpcChannels.PREVIEW_QUOTE_CHANNEL, receive);
    },
    setAnnotationSendEnabled: (tabId, enabled) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_ANNOTATION_SEND_ENABLED_CHANNEL, {
        tabId,
        enabled,
      }),
    annotationVoice: {
      onEvent: (listener) => {
        const onEvent = (_event: Electron.IpcRendererEvent, tabId: string, value: unknown) => {
          if (typeof tabId !== "string" || typeof value !== "object" || value === null) return;
          listener(tabId, value as DesktopPreviewAnnotationVoiceEvent);
        };
        ipcRenderer.on(IpcChannels.PREVIEW_ANNOTATION_VOICE_EVENT_CHANNEL, onEvent);
        return () => ipcRenderer.off(IpcChannels.PREVIEW_ANNOTATION_VOICE_EVENT_CHANNEL, onEvent);
      },
      update: (state) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_ANNOTATION_VOICE_STATE_CHANNEL, state),
    },
    pickElement: (tabId, voice) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_PICK_ELEMENT_CHANNEL, { tabId, voice }),
    cancelPickElement: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CANCEL_PICK_ELEMENT_CHANNEL, { tabId }),
    captureScreenshot: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CAPTURE_SCREENSHOT_CHANNEL, { tabId }),
    exportPdf: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_EXPORT_PDF_CHANNEL, { tabId }),
    renderHtmlPdf: (sourceUrl) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_RENDER_HTML_PDF_CHANNEL, { sourceUrl }),
    // SCIENT-FORK:START — Scient Library page read, and the tab hover-card thumbnail.
    readLibraryPage: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_LIBRARY_PAGE_CHANNEL, { tabId }),
    captureTabThumbnail: (tabId, url) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_TAB_THUMBNAIL_CHANNEL, { tabId, url }),
    // SCIENT-FORK:END
    revealArtifact: (path) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_REVEAL_ARTIFACT_CHANNEL, { path }),
    copyArtifactToClipboard: (path) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_COPY_ARTIFACT_CHANNEL, { path }),
    readArtifact: (artifactId, maxBytes) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_READ_ARTIFACT_CHANNEL, { artifactId, maxBytes }),
    pictureInPicture: {
      open: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_PICTURE_IN_PICTURE_OPEN_CHANNEL, { tabId }),
      close: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_PICTURE_IN_PICTURE_CLOSE_CHANNEL, { tabId }),
    },
    recording: {
      onInput: (listener) => {
        const wrappedListener = (_event: Electron.IpcRendererEvent, event: unknown) => {
          if (typeof event !== "object" || event === null) return;
          listener(event as DesktopPreviewRecordingInputEvent);
        };
        ipcRenderer.on(IpcChannels.PREVIEW_RECORDING_INPUT_CHANNEL, wrappedListener);
        return () =>
          ipcRenderer.removeListener(IpcChannels.PREVIEW_RECORDING_INPUT_CHANNEL, wrappedListener);
      },
      startScreencast: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_RECORDING_START_CHANNEL, { tabId }),
      stopScreencast: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_RECORDING_STOP_CHANNEL, { tabId }),
      save: (tabId, mimeType, data) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_RECORDING_SAVE_CHANNEL, {
          tabId,
          mimeType,
          data,
        }),
    },
    onStateChange: (listener) => {
      const wrappedListener = (
        _event: Electron.IpcRendererEvent,
        tabId: unknown,
        state: unknown,
      ) => {
        if (typeof tabId !== "string" || typeof state !== "object" || state === null) return;
        listener(tabId, state as DesktopPreviewTabState);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_STATE_CHANGE_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_STATE_CHANGE_CHANNEL, wrappedListener);
    },
    onPointerEvent: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, pointerEvent: unknown) => {
        if (typeof pointerEvent !== "object" || pointerEvent === null) return;
        listener(pointerEvent as DesktopPreviewPointerEvent);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_POINTER_EVENT_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_POINTER_EVENT_CHANNEL, wrappedListener);
    },
    onOpenLink: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, linkEvent: unknown) => {
        if (typeof linkEvent !== "object" || linkEvent === null) return;
        listener(linkEvent as DesktopPreviewOpenLinkEvent);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_OPEN_LINK_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_OPEN_LINK_CHANNEL, wrappedListener);
    },
    onFindResult: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, findEvent: unknown) => {
        if (typeof findEvent !== "object" || findEvent === null) return;
        listener(findEvent as DesktopPreviewFindResultEvent);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_FIND_RESULT_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_FIND_RESULT_CHANNEL, wrappedListener);
    },
    // SCIENT-FORK:START — Scient Browser: Google sign-in is stopped and explained.
    onSignInBlocked: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, blocked: unknown) => {
        if (typeof blocked !== "object" || blocked === null) return;
        listener(blocked as DesktopPreviewSignInBlockedEvent);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_SIGN_IN_BLOCKED_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_SIGN_IN_BLOCKED_CHANNEL, wrappedListener);
    },
    // SCIENT-FORK:END
  },
  voice: makeDesktopVoiceBridge(ipcRenderer),
  // SCIENT-FORK:START — Scient Accounts: mount the desktop accounts bridge.
  accounts: makeDesktopAccountsBridge(ipcRenderer),
  // SCIENT-FORK:END
  // SCIENT-FORK:START — feedback reports to the Scient team.
  feedback: makeDesktopFeedbackBridge(ipcRenderer),
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Scient Browser: the downloads list.
  browserDownloads: makeBrowserDownloadsBridge(ipcRenderer),
  // SCIENT-FORK:END
  // SCIENT-FORK:START — several app windows share one desktop process.
  ...makeMultiWindowBridge(ipcRenderer),
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Chrome extensions in the browser (docs/internals/browser-extensions.md).
  browserExtensions: makeBrowserExtensionsBridge(ipcRenderer),
  // SCIENT-FORK:END
} satisfies DesktopBridge);
