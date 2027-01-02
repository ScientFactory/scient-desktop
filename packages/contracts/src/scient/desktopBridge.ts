import type { DesktopBrowserExtensionsBridge } from "./desktopBrowserExtensions.ts";
import {
  AssetCopyRequest,
  AssetCopyResult,
  PdfBytesCopyRequest,
  type PdfBytesCopyRequest as PdfBytesCopyRequestType,
  type AssetCopyRequest as AssetCopyRequestType,
  type AssetCopyResult as AssetCopyResultType,
} from "@scientfactory/document-artifacts";

import type {
  DesktopConversationFileReleaseRequest,
  DesktopConversationFileUploadCancelRequest,
  DesktopConversationFileUploadRequest,
  DesktopConversationFileUploadResult,
  DesktopOpenedConversationFile,
} from "../scientConversationImport.ts";
import type {
  DesktopDocumentPageRenderInput,
  DesktopDocumentPageRenderOutcome,
} from "../scientDocumentExport.ts";
import type { ClientSettings } from "../settings.ts";
import type { DesktopBrowserDownloadsBridge } from "./browserDownloads.ts";
import type { DesktopAccountsBridge } from "./desktopAccountsBridge.ts";
import type { DesktopFeedbackBridge } from "./feedback.ts";
import type { DesktopVoiceBridge } from "./desktopVoiceBridge.ts";
import type { KeepAwakeChoice, KeepAwakeState } from "../scientKeepAwake.ts";

export const DesktopAssetCopyRequestSchema = AssetCopyRequest;
export type DesktopAssetCopyRequest = AssetCopyRequestType;
export const DesktopAssetCopyResultSchema = AssetCopyResult;
export type DesktopAssetCopyResult = AssetCopyResultType;
export const DesktopPdfBytesCopyRequestSchema = PdfBytesCopyRequest;
export type DesktopPdfBytesCopyRequest = PdfBytesCopyRequestType;

/** What the restored workspace lets the user reach; booleans only, for the local restart trace. */
interface WorkspaceInteraction {
  /** The restored project's own control is visible, enabled, not inert and not covered. */
  readonly projectControlsVisible: boolean;
  /** The chat composer is editable, visible, not inert and not covered. */
  readonly composerUsable: boolean;
  /** The window is not locked for a restart (`document.body.inert`). */
  readonly windowUnlocked: boolean;
}

/** Scient members of the desktop bridge; ipc.ts's DesktopBridge extends this interface. */
export interface ScientDesktopBridge {
  completeProviderReturn?: (url: string, connected: boolean) => Promise<void>;
  prepareProviderReturn?: () => Promise<string | null>;
  pickProjectZip?: () => Promise<string | null>;
  localDriveFolder?: () => Promise<string | null>;
  providerSignInBrowsers?: () => Promise<{
    readonly defaultChrome: boolean;
    readonly profiles: ReadonlyArray<{ readonly directory: string; readonly name: string }>;
  } | null>;
  openProviderChrome?: (url: string, directory: string | null) => Promise<boolean>;

  /** Local restart measurement; absent when no matching update restart is pending. */
  getRestartReadinessToken?: () => Promise<{
    readonly attemptId: string;
    readonly launchId: string;
  } | null>;
  /**
   * The workspace is connected, hydrated and local. Ends this launch's startup timing; with a
   * restart token it also ends that update restart's measurement.
   */
  reportWorkspaceReady?: (input: {
    readonly attemptId?: string;
    readonly launchId?: string;
    readonly projectRestored: boolean;
    readonly interaction?: WorkspaceInteraction;
  }) => Promise<boolean>;
  /** The workspace that completed an update restart, observed again once it has settled. */
  reportWorkspaceSettled?: (input: {
    readonly attemptId: string;
    readonly launchId: string;
    readonly interaction: WorkspaceInteraction;
  }) => Promise<boolean>;
  onPrepareUpdateSave?: (
    listener: (input: { readonly requestId: string; readonly lockForRestart: boolean }) => void,
  ) => () => void;
  onReleaseUpdateSave?: (listener: (requestId: string) => void) => () => void;
  completeUpdateSave?: (input: {
    readonly requestId: string;
    readonly saved: boolean;
  }) => Promise<boolean>;
  /** Scient: reads the keep-awake state, after applying a thread's choice when one is given. */
  keepAwake?: (choice?: KeepAwakeChoice) => Promise<KeepAwakeState>;
  getAutomaticUpdates?: () => boolean;
  setAutomaticUpdates?: (enabled: boolean) => Promise<void>;
  onUpdateNotice?: (listener: (visible: boolean) => void) => () => void;
  /** Scient: dismiss the inline sidebar update ready card for 24h across all windows and restarts. */
  dismissUpdateReadyCard?: (version: string) => Promise<void>;
  /** Scient: notified when Scient returns to the foreground after being away/unfocused/sleeping. */
  onForegroundReturn?: (
    listener: (event: { readonly awayMs: number; readonly returnedAt: number }) => void,
  ) => () => void;
  /** Scient: reports recent in-app user interaction so background inactivity timers reset accurately. */
  reportUserActivity?: () => Promise<void>;
  /** Scient: this machine's "Keep Scient running in the background" switch. */
  getKeepRunningInBackground?: () => boolean;
  setKeepRunningInBackground?: (enabled: boolean) => Promise<void>;
  /**
   * Scient: shows the threads with an unread answer on the app icon; zero clears it. `image` is
   * the Windows taskbar overlay. Resolves whether the platform accepted it.
   */
  setUnreadAnswerBadge?: (badge: {
    readonly count: number;
    readonly image: string | null;
  }) => Promise<boolean>;
  /** Scient: how many runs quitting would stop, so Quit can ask first. */
  setRunningWork?: (count: number) => Promise<void>;
  // Conversation files the OS opened with Scient.
  /** Scient: removes and returns the `.scic` files opened with Scient that await import. */
  takeOpenedConversationFiles?: () => Promise<ReadonlyArray<DesktopOpenedConversationFile>>;
  /** Scient: called when the OS opens another `.scic` with Scient; then take them. */
  onConversationFilesOpened?: (listener: () => void) => () => void;
  /** Scient: streams an opened `.scic` to a signed import upload URL. */
  uploadOpenedConversationFile?: (
    request: DesktopConversationFileUploadRequest,
  ) => Promise<DesktopConversationFileUploadResult>;
  /** Scient: stops one upload attempt, or keeps it from starting; that attempt ends `cancelled`. */
  cancelOpenedConversationFileUpload?: (
    request: DesktopConversationFileUploadCancelRequest,
  ) => Promise<void>;
  /** Scient: gives up an opened `.scic`; its token then fails `file-unavailable`. */
  releaseOpenedConversationFile?: (request: DesktopConversationFileReleaseRequest) => Promise<void>;
  saveAssetCopy: (request: DesktopAssetCopyRequest) => Promise<DesktopAssetCopyResult>;
  /** Optional while an older desktop shell hosts a newer reader. Uses the native Save dialog. */
  savePdfBytesCopy?: (request: PdfBytesCopyRequestType) => Promise<DesktopAssetCopyResult>;
  /** Optional while older desktop shells can host a newer web client. */
  revealSavedAsset?: (path: string) => Promise<void>;
  /**
   * Print one captured Scient document page in a hidden, isolated window.
   * Optional while older desktop shells can host a newer web client.
   */
  renderDocumentPagePdf?: (
    input: DesktopDocumentPageRenderInput,
  ) => Promise<DesktopDocumentPageRenderOutcome>;
  /** Write an already-encoded PNG image to the native system clipboard. */
  copyPngToClipboard?: (png: Uint8Array) => Promise<void>;
  /** Optional while older desktop shells can host a newer web client. */
  reloadMainWindow?: (ignoreCache: boolean) => Promise<boolean>;
  /** Optional while older desktop shells can host a newer web client. */
  onReloadBlocked?: (listener: () => void) => () => void;
  /**
   * Desktop-only local voice transcription surface. Present iff the renderer is
   * hosted by the Electron desktop build; web builds have `voice === undefined`.
   */
  voice?: DesktopVoiceBridge;
  /** Scient Accounts: browser profile details, sign-in capture and fill. Desktop only. */
  accounts?: DesktopAccountsBridge;
  /** Scient Browser: what people downloaded on this computer. Desktop only. */
  browserDownloads?: DesktopBrowserDownloadsBridge;
  /** Scient: feedback and problem reports to the Scient team. Desktop only. */
  feedback?: DesktopFeedbackBridge;
  /**
   * Scient: opens another full app window. `route` is an app path such as
   * `/<environmentId>/<threadId>`; `atCursor` opens the window under the pointer
   * instead of beside the current one. Resolves whether a window opened.
   */
  readonly additionalAppWindow?: boolean;
  setWindowThread?: (key: string | null) => Promise<number>;
  receivesPreviewReveal?: (key: string, request: string) => Promise<boolean>;
  locateTabDrop?: (point: { x: number; y: number }) => Promise<{
    screen: { x: number; y: number };
    target: { id: number; x: number; y: number } | null;
  } | null>;
  browserExtensions?: DesktopBrowserExtensionsBridge;
  onPreviewSurfacePress?: (listener: (lease: string) => void) => () => void;
  previewSurface?: (request: {
    tabId: string;
    lease: string;
    action: "mount" | "layout" | "release" | "focus" | "cover";
    partition?: string | undefined;
    src?: string | undefined;
    layout?:
      | {
          x: number;
          y: number;
          width: number;
          height: number;
          left: number;
          top: number;
          pageWidth: number;
          pageHeight: number;
          scale: number;
          visible: boolean;
          /** The tab its window shows, also while a menu or dialog covers the page. */
          selected?: boolean | undefined;
          drawing: boolean;
          agentLabel?: string | undefined;
          pointer?: { x: number; y: number; opacity: number; click: number } | undefined;
        }
      | undefined;
  }) => Promise<number | string>;
  openNewWindow?: (
    route?: string,
    options?: { readonly atCursor?: boolean; readonly dropPoint?: { x: number; y: number } },
  ) => Promise<boolean>;
  /** Scient: another app window saved client settings. */
  onClientSettingsChanged?: (listener: (settings: ClientSettings) => void) => () => void;
  /** Scient: another app window saved the connection catalog; read it again before writing. */
  onConnectionCatalogChanged?: (listener: () => void) => () => void;
}
