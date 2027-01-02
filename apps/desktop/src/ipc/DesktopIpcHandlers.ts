// SCIENT-FORK:START — Scient Accounts: register the desktop accounts transport.
import { installAccountsIpc } from "../scient/accounts/ipc.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — the unread-answer badge owns the app icon (docs/internals/answer-attention.md).
import { installUnreadAnswerBadge } from "../scient/answerAttention/ipc.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — spelling dictionaries follow the language being written.
import { noteSpellingSample } from "../scient/spelling/ipc.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Browser: the downloads list.
import { installBrowserDownloadsIpc } from "../scient/browser/downloadsIpc.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — several app windows share one desktop process.
import {
  openNewWindow,
  previewSurface,
  windowThread,
  locateTabDrop,
} from "../scient/multiWindow/ipc.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Chrome extensions in the browser (docs/internals/browser-extensions.md).
import {
  browserExtensionsRequest,
  installBrowserExtensions,
} from "../scient/browserExtensions/ipc.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — conversation files the OS opened with Scient.
import {
  cancelOpenedConversationFileUpload,
  releaseOpenedConversationFile,
  takeOpenedConversationFiles,
  uploadOpenedConversationFile,
} from "../scient/conversationImport/openedConversationFiles.ts";
// SCIENT-FORK:END
import { copyFile, removeStaleCopies } from "./methods/copyFile.ts";
import { startFileDrag } from "./methods/fileDrag.ts";
import * as Effect from "effect/Effect";

// SCIENT-FORK:START — keep the computer awake while threads work.
import { keepAwake } from "../scient/keepAwake/DesktopKeepAwake.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient keeps running in the background.
import {
  getKeepRunningInBackground,
  setKeepRunningInBackground,
} from "../scient/backgroundRunning/DesktopBackgroundRunning.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Quit reads this computer's running work when the person quits.
import {
  installAutomaticUpdates,
  getAutomaticUpdates,
  setAutomaticUpdates,
} from "../scient/automaticUpdates/controller.ts";
import {
  reportUserActivity,
  ScientActivityTracker,
} from "../scient/automaticUpdates/activityTracker.ts";
import { installRunningWorkReader, setRunningWork } from "../scient/quitGuard/quitGuard.ts";
// SCIENT-FORK:END

// SCIENT-FORK:START — local browser choices.
import {
  completeProviderReturn,
  prepareProviderReturn,
  providerSignInBrowsers,
  openProviderChrome,
} from "../scient/providerBrowser.ts";
// SCIENT-FORK:END
import { receiveProviderAuthCallback, cancelProviderAuthCallback } from "./methods/providerAuth.ts";
import {
  appleSpeechAvailable,
  appleSpeechPrepare,
  appleSpeechTranscribe,
} from "./methods/appleSpeech.ts";
import * as DesktopIpc from "./DesktopIpc.ts";
// SCIENT-FORK:START — a local folder picker shortcut, no Drive authorization.
import { localDriveFolder } from "../scient/localDrive.ts";
import { LOCAL_DRIVE_FOLDER } from "./channels.ts";
import * as DriveSchema from "effect/Schema";
// SCIENT-FORK:END
import * as ThreadNotificationsIpc from "./methods/threadNotifications.ts";
import * as DesktopThreadNotifications from "../app/DesktopThreadNotifications.ts";
import { getClientSettings, setClientSettings } from "./methods/clientSettings.ts";
import { getConnectionCatalog, setConnectionCatalog } from "./methods/connectionCatalog.ts";
import {
  renderDocumentPagePdf,
  revealSavedAsset,
  saveAssetCopy,
  savePdfBytesCopy,
} from "./methods/documentArtifacts.ts";
import {
  getHostEnvironmentId,
  getLocalEnvironmentEnabled,
  setLocalEnvironmentEnabled,
} from "./methods/localEnvironment.ts";
import {
  getAdvertisedEndpoints,
  getServerExposureState,
  setServerExposureMode,
  setTailscaleServeEnabled,
} from "./methods/serverExposure.ts";
import {
  bootstrapSshBearerSession,
  disconnectSshEnvironment,
  discoverSshHosts,
  ensureSshEnvironment,
  fetchSshEnvironmentDescriptor,
  fetchSshSessionState,
  releaseSshTunnelClaim,
  resolveSshHost,
  resolveSshPasswordPrompt,
} from "./methods/sshEnvironment.ts";
import {
  checkForUpdate,
  dismissUpdateReadyCard,
  downloadUpdate,
  getUpdateState,
  installUpdate,
  setUpdateChannel,
} from "./methods/updates.ts";
import {
  copyPngToClipboard,
  getAppBranding,
  isCustomFrontend,
  restoreBundledFrontend,
  chooseCustomFrontend,
  getDatabaseMigrationProgress,
  getLocalEnvironmentBootstraps,
  getLocalEnvironmentBearerToken,
  installRelayTelemetryEnabled,
  getSystemLocale,
  getPreferredSystemLanguages,
  getPrimaryPasteEnabled,
  getWindowFullscreenState,
  openExternal,
  readMedia,
  takeWslImagePaste,
  writeClipboardPng,
  restartAudioService,
  openSystemSettings,
  checkSystemPermission,
  pasteAsText,
  reloadMainWindow,
  probeRemoteEditors,
  flushLocalStorage,
  revealWindow,
  allowThreadPopout,
  revealThreadPopout,
  pickFolder,
  toLocalBackendPath,
  pickProjectFavicon,
  pickProjectZip,
  pickThemeFiles,
  setTheme,
  syncHtmlFullscreen,
} from "./methods/window.ts";
import {
  acknowledgeSnapShot,
  checkSnapShotShortcut,
  dismissSnapShotAnimation,
  getSnapShotState,
  setupSnapShot,
  previewSnapShotConfig,
  applySnapShotConfig,
  listPendingSnapShots,
  readSnapShot,
  requestSnapShotPermissions,
  setSnapShotAnimationDestination,
  setSnapShotShortcutSuppressed,
} from "./methods/snapShot.ts";
// SCIENT-FORK:START — Scient Library: read a tab for "Save to Library".
import { readLibraryPageMethod } from "../scient/sources/libraryPage.ts";
// SCIENT-FORK:END
import * as PreviewIpc from "./methods/preview.ts";
import * as VoiceIpc from "./methods/voice.ts";
import * as AppActivationIpc from "./methods/appActivation.ts";
import * as WebLinksIpc from "./methods/webLinks.ts";
// SCIENT-FORK:START — consented update restarts: save barriers and restart receipts.
import * as RestartReadinessIpc from "./methods/restartReadiness.ts";
import * as UpdateSaveIpc from "./methods/updateSave.ts";
// SCIENT-FORK:END
import { getWslState, setWslBackendEnabled, setWslDistro, setWslOnly } from "./methods/wsl.ts";
import {
  getCliCommandState,
  installCliCommand,
  uninstallCliCommand,
  addCliCommandToPath,
} from "./methods/cliCommand.ts";

export const installDesktopIpcHandlers = Effect.fn("desktop.ipc.installHandlers")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  // SCIENT-FORK:START — keep the computer awake while threads work.
  yield* ipc.handle(keepAwake);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Scient keeps running in the background.
  yield* ipc.handleSync(getKeepRunningInBackground);
  yield* ipc.handle(setKeepRunningInBackground);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — replaces upstream's installNotificationBadge(): one owner for the app icon.
  yield* installUnreadAnswerBadge();
  yield* installRunningWorkReader;
  yield* ipc.handleSync(getAutomaticUpdates);
  yield* ipc.handle(setAutomaticUpdates);
  yield* ipc.handle(reportUserActivity);
  const activityTracker = yield* Effect.serviceOption(ScientActivityTracker);
  if (activityTracker._tag === "Some") {
    yield* activityTracker.value.register;
  }
  yield* installAutomaticUpdates;
  yield* ipc.handle(setRunningWork);
  // SCIENT-FORK:END
  yield* (yield* DesktopThreadNotifications.DesktopThreadNotifications).register;
  yield* ipc.handle(ThreadNotificationsIpc.show);
  yield* ipc.handle(ThreadNotificationsIpc.close);
  yield* ipc.handle(ThreadNotificationsIpc.setReady);
  yield* PreviewIpc.installPreviewEventForwarding();

  // SCIENT-FORK:START — spelling dictionaries follow the language being written.
  yield* ipc.handle(noteSpellingSample);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Scient Library: read a tab for "Save to Library".
  yield* ipc.handle(readLibraryPageMethod);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — conversation files the OS opened with Scient.
  yield* ipc.handle(takeOpenedConversationFiles);
  yield* ipc.handle(uploadOpenedConversationFile);
  yield* ipc.handle(cancelOpenedConversationFileUpload);
  yield* ipc.handle(releaseOpenedConversationFile);
  // SCIENT-FORK:END
  yield* ipc.handle(AppActivationIpc.setReady);
  yield* ipc.handle(AppActivationIpc.complete);
  yield* ipc.handle(WebLinksIpc.setReady);
  // SCIENT-FORK:START — consented update restarts: save barriers and restart receipts.
  yield* ipc.handle(RestartReadinessIpc.getToken);
  yield* ipc.handle(RestartReadinessIpc.reportReady);
  yield* ipc.handle(RestartReadinessIpc.reportSettled);
  yield* ipc.handle(UpdateSaveIpc.complete);
  // SCIENT-FORK:END

  yield* ipc.handleSync(getAppBranding);
  yield* ipc.handleSync(isCustomFrontend);
  yield* ipc.handle(restoreBundledFrontend);
  yield* ipc.handle(chooseCustomFrontend);
  yield* ipc.handle(getDatabaseMigrationProgress);
  yield* installRelayTelemetryEnabled();
  yield* ipc.handleSync(getSystemLocale);
  yield* ipc.handleSync(getPreferredSystemLanguages);
  yield* ipc.handleSync(getPrimaryPasteEnabled);
  yield* ipc.handleSync(getWindowFullscreenState);
  yield* ipc.handleSync(getLocalEnvironmentBootstraps);
  yield* ipc.handleSync(getLocalEnvironmentEnabled);
  yield* ipc.handle(setLocalEnvironmentEnabled);
  yield* ipc.handle(getHostEnvironmentId);
  yield* ipc.handle(getLocalEnvironmentBearerToken);

  yield* ipc.handle(startFileDrag);
  yield* ipc.handle(copyFile);
  yield* removeStaleCopies.pipe(Effect.forkScoped);
  yield* ipc.handle(restartAudioService);
  yield* ipc.handle(getClientSettings);
  yield* ipc.handle(setClientSettings);
  yield* ipc.handle(getConnectionCatalog);
  yield* ipc.handle(getSnapShotState);
  yield* ipc.handle(setupSnapShot);
  yield* ipc.handle(previewSnapShotConfig);
  yield* ipc.handle(applySnapShotConfig);
  yield* ipc.handle(requestSnapShotPermissions);
  yield* ipc.handle(checkSnapShotShortcut);
  yield* ipc.handle(setSnapShotShortcutSuppressed);
  yield* ipc.handle(listPendingSnapShots);
  yield* ipc.handle(readSnapShot);
  yield* ipc.handle(setSnapShotAnimationDestination);
  yield* ipc.handle(dismissSnapShotAnimation);
  yield* ipc.handle(acknowledgeSnapShot);
  yield* ipc.handle(setConnectionCatalog);

  yield* ipc.handle(discoverSshHosts);
  yield* ipc.handle(resolveSshHost);
  yield* ipc.handle(ensureSshEnvironment);
  yield* ipc.handle(disconnectSshEnvironment);
  yield* ipc.handle(releaseSshTunnelClaim);
  yield* ipc.handle(fetchSshEnvironmentDescriptor);
  yield* ipc.handle(bootstrapSshBearerSession);
  yield* ipc.handle(fetchSshSessionState);
  yield* ipc.handle(resolveSshPasswordPrompt);

  yield* ipc.handle(getServerExposureState);
  yield* ipc.handle(setServerExposureMode);
  yield* ipc.handle(setTailscaleServeEnabled);
  yield* ipc.handle(getAdvertisedEndpoints);

  yield* ipc.handle(getWslState);
  yield* ipc.handle(setWslBackendEnabled);
  yield* ipc.handle(setWslDistro);
  yield* ipc.handle(setWslOnly);

  yield* ipc.handle(pickFolder);
  // SCIENT-FORK:START — resolve the local Drive mount on demand.
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: LOCAL_DRIVE_FOLDER,
      payload: DriveSchema.Undefined,
      result: DriveSchema.NullOr(DriveSchema.String),
      handler: () => localDriveFolder,
    }),
  );
  // SCIENT-FORK:END
  yield* ipc.handle(toLocalBackendPath);
  yield* ipc.handle(pickProjectZip);
  yield* ipc.handle(pickProjectFavicon);
  yield* ipc.handle(saveAssetCopy);
  yield* ipc.handle(savePdfBytesCopy);
  yield* ipc.handle(revealSavedAsset);
  yield* ipc.handle(renderDocumentPagePdf);
  yield* ipc.handle(pickThemeFiles);
  yield* ipc.handle(setTheme);
  yield* ipc.handle(copyPngToClipboard);
  yield* ipc.handle(openExternal);
  yield* ipc.handle(readMedia);
  yield* ipc.handle(takeWslImagePaste);
  yield* ipc.handle(writeClipboardPng);
  // SCIENT-FORK:START — local browser choices.
  yield* ipc.handle(prepareProviderReturn);
  yield* ipc.handle(completeProviderReturn);
  yield* ipc.handle(providerSignInBrowsers);
  yield* ipc.handle(openProviderChrome);
  // SCIENT-FORK:END
  yield* ipc.handle(receiveProviderAuthCallback);
  yield* ipc.handle(cancelProviderAuthCallback);
  yield* ipc.handle(openSystemSettings);
  yield* ipc.handle(checkSystemPermission);
  yield* ipc.handle(appleSpeechAvailable);
  yield* ipc.handle(appleSpeechPrepare);
  yield* ipc.handle(appleSpeechTranscribe);
  yield* ipc.handle(pasteAsText);
  yield* ipc.handle(reloadMainWindow);
  yield* ipc.handle(flushLocalStorage);
  yield* ipc.handle(revealWindow);
  // SCIENT-FORK:START — several app windows share one desktop process.
  yield* ipc.handle(openNewWindow);
  yield* ipc.handle(previewSurface);
  yield* ipc.handle(windowThread);
  yield* ipc.handle(locateTabDrop);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Chrome extensions in the browser (docs/internals/browser-extensions.md).
  yield* installBrowserExtensions();
  yield* ipc.handle(browserExtensionsRequest);
  // SCIENT-FORK:END
  yield* ipc.handle(allowThreadPopout);
  yield* ipc.handle(revealThreadPopout);
  yield* ipc.handle(syncHtmlFullscreen);
  yield* ipc.handle(probeRemoteEditors);
  yield* ipc.handle(getUpdateState);
  yield* ipc.handle(setUpdateChannel);
  yield* ipc.handle(downloadUpdate);
  yield* ipc.handle(installUpdate);
  yield* ipc.handle(checkForUpdate);
  yield* ipc.handle(dismissUpdateReadyCard);
  yield* ipc.handle(getCliCommandState);
  yield* ipc.handle(installCliCommand);
  yield* ipc.handle(uninstallCliCommand);
  yield* ipc.handle(addCliCommandToPath);

  yield* ipc.handle(VoiceIpc.hasLegacyModels);
  yield* ipc.handle(VoiceIpc.removeLegacyModels);
  yield* ipc.handle(VoiceIpc.hadLegacySelection);
  yield* ipc.handle(VoiceIpc.requestMicrophoneAccess);
  // SCIENT-FORK:START — Scient Accounts: install handlers beside the voice bridge.
  yield* installAccountsIpc();
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Scient Browser: the downloads list.
  yield* installBrowserDownloadsIpc();
  // SCIENT-FORK:END

  for (const previewMethod of PreviewIpc.methods) {
    // Explicit types preserve the error/service union of these heterogeneous preview methods.
    yield* ipc.handle<
      Effect.Error<ReturnType<(typeof PreviewIpc.methods)[number]["handler"]>>,
      Effect.Services<ReturnType<(typeof PreviewIpc.methods)[number]["handler"]>>
    >(previewMethod);
  }
  yield* ipc.handle(PreviewIpc.listBrowserImportSources);
  yield* ipc.handle(PreviewIpc.importBrowserCookies);
});
