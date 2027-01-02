// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Playwright callbacks run outside the Effect runtime.
// Screencasts ignore emulated device scale; real 2x keeps captures sharp.
// --disable-gpu uses cheaper software compositing while preserving SwiftShader WebGL.
import { graphemePrefix } from "@t3tools/shared/graphemes";
import {
  BrowserProfile,
  BrowserProfileId,
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
  findBrowserProfile,
  INCOGNITO_BROWSER_PROFILE_ID,
  isBuiltInBrowserProfileId,
  resolveBrowserProfiles,
} from "@t3tools/contracts/browserProfile";
import {
  FILL_PREVIEW_VIEWPORT,
  type PreviewReportProfilesInput,
  type PreviewReportStatusInput,
  PreviewViewportSetting as PreviewViewportSettingSchema,
  PreviewClearProfileError,
  type PreviewEvent,
  type PreviewNavStatus,
  type PreviewSessionSnapshot,
  type PreviewViewportSetting,
  type PreviewAppearancePreference,
  PREVIEW_TITLE_MAX_LENGTH,
  truncatePreviewTitle,
} from "@t3tools/contracts/preview";
import {
  PREVIEW_AUTOMATION_SERVER_OPERATIONS,
  type PreviewAutomationActionEvent,
  type PreviewAutomationClickInput,
  type PreviewAutomationDialogInput,
  type PreviewAutomationConsoleEntry,
  type PreviewAutomationDragInput,
  type PreviewAutomationEvaluateInput,
  type PreviewAutomationHoverInput,
  type PreviewAutomationLoadError,
  type PreviewAutomationNavigateInput,
  type PreviewAutomationNetworkEntry,
  type PreviewAutomationOpenInput,
  type PreviewAutomationDownload,
  type PreviewAutomationPasteInput,
  type PreviewAutomationPressInput,
  type PreviewAutomationRequest,
  type PreviewAutomationResizeInput,
  type PreviewAutomationScrollInput,
  type PreviewAutomationSelectInput,
  type PreviewAutomationSetColorSchemeInput,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotMetadata,
  type PreviewAutomationSnapshotPixels,
  type PreviewAutomationStatus,
  type PreviewAutomationTypeInput,
  type PreviewAutomationUploadInput,
  type PreviewAutomationWaitForInput,
  SERVER_BROWSER_AUTOMATION_CLIENT_ID,
} from "@t3tools/contracts/previewAutomation";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BrowserPdfExportError,
  BROWSER_PDF_EXPORT_MAX_BYTES,
  BrowserPdfExportSourceSignals,
  type ServerBrowserDocumentTarget,
  type ServerBrowserDocumentNavigateInput,
  type ServerBrowserPdfExportInput,
  type BrowserPdfExportResult,
} from "@t3tools/contracts/browserPdfExport";
import * as Result from "effect/Result";
import * as Base64Url from "effect/encoding/Base64Url";
// SCIENT-FORK:START — Scient Accounts: execute account operations over server and desktop CDP sessions.
import {
  clearAccountCookies,
  writeAccountCookie,
  readAccountCookies,
  typeAccountValue,
  accountsWorldEvaluation,
  isAccountsDetection,
  accountsWorldDispatch,
  waitForAccountPage,
  accountHistory,
  accountsOwnRequest,
  personRun,
  scientOwnWork,
  outsidePrivateHistory,
  statusOffPrivateHistory,
} from "../scient/accounts/agent/browserOperations.ts";
import {
  openProfileCookieJar,
  ProfileCookiesError,
  type ProfileCookieJar,
} from "../scient/accounts/profileCookieJar.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Browser: request details for agents studying a site.
import { networkStudyOf } from "../scient/browser/NetworkStudy.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Browser: a task's signed-in browsing stays in one persistent store.
import {
  bindableProfile,
  type PersistentBrowserBinding,
  PersistentBindingStore,
  persistentBindingRefused,
  persistentKeyOf,
  sameBinding,
} from "../scient/browser/PersistentBrowserBinding.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Browser: a restart keeps each conversation's tabs.
import { saveTabsOf } from "../scient/browser/SavedTabs.ts";
// SCIENT-FORK:END
import { publishBrowserPdfExport } from "../scient/documentArtifacts/BrowserPdfExportPublication.ts";
import type { GeneratedDocumentStore } from "../scient/documentArtifacts/GeneratedDocumentStore.ts";
import { AgentScope, agentScopeLauncherScript } from "@t3tools/shared/AgentScope";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { isHujiTrial, HUJI_TRIAL_THREAD } from "../scient/accounts/hujiTrial.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { appLinkUrl } from "@t3tools/shared/appLinks";
import { normalizePreviewUrl } from "@t3tools/shared/preview";
import { resolvePreviewViewport } from "@t3tools/shared/previewViewport";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type {
  CDPSession,
  ConsoleMessage,
  Download,
  FileChooser,
  Frame,
  Page,
} from "playwright-core";
// SCIENT-FORK: Scient keeps per-context sign-in and Accounts state.
import type { BrowserContext } from "playwright-core";

import { PENDING_ATTACHMENT_THREAD_SEGMENT } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { resolveRootCliCommand } from "../cli/invocation.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";
import * as PreviewAgentActivity from "./PreviewAgentActivity.ts";
import * as PreviewManager from "./Manager.ts";
import * as ServerBrowserPage from "./ServerBrowserPage.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";
import * as PreviewBrowserHost from "./PreviewBrowserHost.ts";
import {
  grantPreviewPermissions,
  pagePainting,
  presentAsChrome,
  ServerBrowserContexts,
} from "./ServerBrowserContexts.ts";
import { BrowserControlInterrupted, SessionControl, startDeadline } from "./SessionControl.ts";
// SCIENT-FORK:START — Temporary human intervention on built-in tabs.
import { BrowserActivity, PERSON_SESSION_METHOD } from "../scient/browser/BrowserActivity.ts";
import { publicProxy } from "../htmlRender/publicProxy.ts";
import {
  saveSiteCookies,
  signInSite,
  type IsolatedSignIn,
} from "../scient/browser/IsolatedSignIn.ts";
import * as SignInAttempts from "../scient/accounts/agent/signInAttempts.ts";
import { HumanControl, keepInterruption } from "../scient/browser/HumanControl.ts";
import { agentAskedToClose } from "../scient/browser/agentClose.ts";
import * as PageClipboard from "../scient/browser/PageClipboard.ts";
// SCIENT-FORK:END
// SCIENT-FORK: Scient Browser: an agent tab the desktop won't take falls back at once.
import { DesktopMisses } from "../scient/browser/DesktopMisses.ts";
import { installPdfDocumentNavigation, isPdfAssetUrl } from "./PdfDocumentNavigation.ts";
import { rawAsset } from "../rawAsset.ts";
// SCIENT-FORK:START — Scient analytics: takeovers and download ends, noted for browser analytics.
import { type BrowserDownloadOutcome, BrowserTabNotes } from "../telemetry/BrowserTabNotes.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Browser: an action that starts a download returns the file.
import { noteAction } from "../scient/browser/TargetIdentity.ts";
import { ActionDownloads, DOWNLOAD_ANSWER_MARGIN_MS } from "../scient/browser/ActionDownloads.ts";
import { DEFAULT_BROWSER_RECORDING_FRAME_RATE } from "@t3tools/contracts/preview";
import * as Function from "effect/Function";
// SCIENT-FORK:END

const isBrowserPdfExportError = Schema.is(BrowserPdfExportError);
const decodeBrowserPdfExportSourceSignals = Schema.decodeUnknownEffect(
  BrowserPdfExportSourceSignals,
);

type ServerBrowserContextsLike = Pick<
  ServerBrowserContexts,
  | "contextFor"
  | "scratchPage"
  | "connectDesktopPage"
  | "clearProfile"
  | "close"
  // SCIENT-FORK:START — Scient Accounts browser profiles.
  | "quarantineProfile"
  | "profileOf"
  | "isQuarantined"
  | "closeProfile"
  | "leases"
  | "contextGeneration"
  | "setGenerations"
  | "purgeProfile"
  | "quarantinedProfiles"
  | "bindingFor"
  | "checkBinding"
  | "boundContext"
  // SCIENT-FORK:END
> &
  Partial<Pick<ServerBrowserContexts, "signInContext">>;

interface ServerBrowserContextsFactory {
  readonly create: (
    options: ConstructorParameters<typeof ServerBrowserContexts>[0],
  ) => ServerBrowserContextsLike;
  readonly grantPreviewPermissions: typeof grantPreviewPermissions;
  readonly presentAsChrome: typeof presentAsChrome;
}

export const ServerBrowserContextsProvider = Context.Reference<ServerBrowserContextsFactory>(
  "t3/preview/ServerBrowser/ServerBrowserContextsProvider",
  {
    defaultValue: () => ({
      create: (options) => new ServerBrowserContexts(options),
      grantPreviewPermissions,
      presentAsChrome,
    }),
  },
);

const SERVER_HOST_CLIENT_ID = SERVER_BROWSER_AUTOMATION_CLIENT_ID;
// Each client's report is capped, but the saved catalog is their union, so it has no cap.
const SavedProfilesJson = Schema.fromJsonString(
  Schema.Struct({ profiles: Schema.Array(BrowserProfile), defaultProfileId: BrowserProfileId }),
);
const decodeSavedProfiles = Schema.decodeUnknownEffect(SavedProfilesJson);
const encodeSavedProfiles = Schema.encodeSync(SavedProfilesJson);
const RENDER_SCALE = 2;
// SCIENT-FORK: how long before the call's deadline a page script's answer is sent.
const EVALUATE_ANSWER_MARGIN_MS = 250;
// SCIENT-FORK:START — What a snapshot image of a tab is taken at, to read points in it.
const screenshotRendering = (tab: ServerTab) =>
  ({
    page: tab.page,
    cdp: tab.cdp,
    renderScale: tab.desktop ? "display" : RENDER_SCALE,
    zoomFactor: tab.zoomFactor,
  }) as const;
// SCIENT-FORK:END
// Chromium sends its next frame once one is acked, so the spacing of acks caps viewers near
// 30 fps however many unacked frames the host allows (headless Chromium three, desktop one).
const SCREENCAST_ACK_INTERVAL_MS = 33;
const SCREENCAST_SETTLE_MS = 200;
const SCREENCAST_MOTION_FRAMES = 4;
const SCREENCAST_MOTION_WINDOW_MS = 300;
const SCREENCAST_MOTION_QUALITY = 50;
const HOST_RECONNECT_DELAY = "1 second";
const DESKTOP_ATTACH_TIMEOUT = "10 seconds";
// A viewer still is best-effort; a capture Chromium never answers must not hold the capture lock.
const VIEWER_STILL_TIMEOUT_MS = 2_000;
const VIEWER_OUTPUT_LIMIT = 64;
const RECORDING_SCREENCAST = { format: "jpeg", quality: 90, everyNthFrame: 1 } as const;
const RECORDING_BINARY_EXPORT_MIN_BYTES = 8 * 1024 * 1024;
const RECORDING_DOWNLOAD_TIMEOUT_MS = 5_000;
const decodeViewportSetting = Schema.decodeUnknownSync(PreviewViewportSettingSchema);
const AGENT_CURSOR_MOVE_MS = 160;
const AGENT_CURSOR_CLICK_LEAD_MS = 40;
/** A dialog blocks page script, so a desktop size read gives up after this. */
const DESKTOP_VIEWPORT_READ_TIMEOUT = "1 second";
/**
 * A screencast that never acknowledges a pause or resume holds the capture lock no
 * longer than this. Twice this plus the 10 second snapshot deadline fits the broker's
 * 15 second budget.
 */
const SCREENCAST_SETTLE_TIMEOUT_MS = 2000;
/** A desktop page that keeps its size draws nothing on a resize, so the wait gives up. */
const DESKTOP_RESIZE_WAIT_MS = 1000;
/** Answered only once the guest paints a frame; one pixel keeps it cheap. */
const DESKTOP_PAINT_CAPTURE = {
  format: "jpeg",
  quality: 1,
  clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 },
} as const;
// A revealed tab's client opens the panel and attaches its stream a few round trips later, remote ones included.
const REVEAL_VIEWER_WAIT_MS = 1000;
// A desktop panel's shown report waits on the renderer's layout, which a busy machine can push past a second.
const REVEAL_DESKTOP_SHOWN_WAIT_MS = 3000;
const NOT_VISIBLE_REASON =
  "No client has this tab on screen: the user is not looking at this thread, or its browser panel shows something else. The tab stays in this thread's browser panel. If the user should see it, tell them to open it there; opening it again will not show it.";

// SCIENT-FORK: Scient Browser: the person's signed-in browser is named as what isn't there.
const DESKTOP_MISSED_WARNING =
  "The person's signed-in browser isn't available here: the Scient desktop app did not take this tab, usually because no Scient window is open. It runs in Scient's separate headless browser, which does not share the desktop app's sign-ins or cookies, and some sites refuse to sign in there. If the page needs the person's accounts, ask them to open the Scient window, then open the page again in a new tab (reuseExistingTab false).";

const sleepUntil = (deadline: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now())));

const EDITABLE_AT_POINT_SCRIPT = rawAsset("preview/editableAtPoint.raw.js");
// Larger selects keep the real press: their options would not fit the 8 MB viewer socket bound.
const SELECT_MENU_OPTION_LIMIT = 10_000;
const SELECT_MENU_LABEL_LIMIT = 150;
/**
 * Guards the dropdown select at a viewport point so the trusted press that follows runs page
 * handlers, then is cancelled after them; `pressed` records whether the page cancelled it first.
 * Follows same-origin frames; returns null where the native popup should open, including selects
 * in cross-origin, sandboxed, or rotated and skewed frames.
 */
const GUARD_SELECT_AT_POINT_SCRIPT = rawAsset("preview/guardSelectAtPoint.raw.js");
/** Describes a pressed select in viewport CSS px and keeps the offered options. */
const OFFER_SELECT_MENU_SCRIPT = rawAsset("preview/offerSelectMenu.raw.js");
const CHOOSE_SELECT_OPTION_SCRIPT = rawAsset("preview/chooseSelectOption.raw.js");
const UNATTACHED_FILL_VIEWPORT = { width: 1280, height: 800 } as const;
const NAVIGATION_TIMEOUT_MS = 15_000;
const DESKTOP_SETUP_TIMEOUT_MS = 15_000;
// Status reads run in the renderer; a busy page must not hold a status past the broker's grace.
const STATUS_READ_MS = 250;
const VIEWER_NAVIGATION_OPTIONS = { waitUntil: "commit", timeout: NAVIGATION_TIMEOUT_MS } as const;
const ACTION_TIMELINE_LIMIT = 50;

export class ServerBrowserTabNotFoundError extends Schema.TaggedError<ServerBrowserTabNotFoundError>()(
  "ServerBrowserTabNotFoundError",
  { threadId: Schema.String, tabId: Schema.String },
) {
  override get message(): string {
    return "The server preview tab does not exist.";
  }
}

const isTabNotFound = Schema.is(ServerBrowserTabNotFoundError);
const isHostSetupError = Schema.is(
  Schema.Union([
    PreviewBrowserHost.PreviewBrowserSandboxError,
    PreviewBrowserHost.PreviewBrowserLibrariesError,
    PreviewBrowserHost.PreviewBrowserRootError,
  ]),
);

class ServerBrowserDownloadsCleanupError extends Schema.TaggedError<ServerBrowserDownloadsCleanupError>()(
  "ServerBrowserDownloadsCleanupError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The server preview could not clear earlier downloads.";
  }
}

// SCIENT-FORK:START — Scient Accounts: a tab set up across a Clear is made again after it.
/** A tab's setup overlapped a Clear's rollover of its profile: it is made again, in the new data. */
class RolledOver extends Schema.TaggedError<RolledOver>()("ServerBrowserRolledOver", {}) {}
const isRolledOver = Schema.is(RolledOver);
// SCIENT-FORK
const isControlInterrupted = Schema.is(BrowserControlInterrupted);
// SCIENT-FORK:END

export class ServerBrowserLaunchError extends Schema.TaggedError<ServerBrowserLaunchError>()(
  "ServerBrowserLaunchError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The server preview browser could not start.";
  }
}

export type ServerBrowserViewerOutput =
  | {
      readonly _tag: "frame";
      readonly data: Uint8Array;
      readonly ack: Effect.Effect<void>;
      /** Called once the viewer has the frame, unlike `ack`, which a fast link runs early. */
      readonly onReceived?: () => void;
    }
  | { readonly _tag: "viewport"; readonly width: number; readonly height: number }
  | {
      readonly _tag: "control";
      readonly canOperate: boolean;
      readonly controller: "agent" | "you" | "another-viewer" | "unclaimed";
      readonly generation: number;
      readonly controllingViewerId?: string;
      // SCIENT-FORK:START — how many other windows watch the page
      readonly otherViewers?: number;
      readonly gestures?: true;
      // SCIENT-FORK:END
      readonly dialog: {
        readonly dialogId: string;
        readonly type: string;
        readonly message: string;
        readonly defaultValue: string;
        readonly authChallengeId?: string;
      } | null;
    }
  | {
      readonly _tag: "probe";
      readonly x: number;
      readonly y: number;
      readonly editable: boolean;
    }
  | { readonly _tag: "clipboard"; readonly text: string }
  | {
      readonly _tag: "pointer";
      readonly phase: "move" | "click";
      readonly x: number;
      readonly y: number;
      readonly sequence: number;
    }
  | {
      readonly _tag: "fileChooser";
      readonly id: string;
      readonly multiple: boolean;
      readonly accept: string;
    }
  | { readonly _tag: "fileChooserClosed"; readonly id: string }
  | {
      readonly _tag: "selectMenu";
      readonly id: string;
      readonly options: ReadonlyArray<{ readonly label: string; readonly disabled: boolean }>;
      readonly selectedIndex: number;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | { readonly _tag: "selectMenuClosed"; readonly id: string }
  | { readonly _tag: "popup"; readonly tabId: string }
  | {
      readonly _tag: "download";
      readonly id: string;
      readonly fileName: string;
      readonly sizeBytes: number;
    }
  | { readonly _tag: "gone" }
  | { readonly _tag: "reconnect" };

export interface ServerBrowserViewer {
  readonly output: Queue.Dequeue<ServerBrowserViewerOutput>;
  readonly input: (message: unknown) => Effect.Effect<void>;
  readonly setPaused: (paused: boolean) => Effect.Effect<void>;
  /** Changes the frame size cap without detaching, so control stays with this viewer. */
  readonly setFrameCap: (maxWidth: number, maxHeight: number) => Effect.Effect<void>;
}

export type ProfileReporter = (input: PreviewReportProfilesInput) => Effect.Effect<void>;

export class ServerBrowser extends Context.Service<
  ServerBrowser,
  {
    readonly exportDocumentPdf: (
      input: ServerBrowserPdfExportInput,
      generatedDocuments: GeneratedDocumentStore["Service"],
    ) => Effect.Effect<BrowserPdfExportResult, BrowserPdfExportError>;
    readonly navigateDocument: (
      input: ServerBrowserDocumentNavigateInput,
    ) => Effect.Effect<void, BrowserPdfExportError>;
    readonly attachViewer: (input: {
      readonly threadId: string;
      readonly tabId: string;
      readonly maxWidth: number;
      readonly maxHeight: number;
      readonly quality: number;
      readonly canOperate: boolean;
      readonly paused?: boolean;
      // SCIENT-FORK: A private sign-in is protected across viewer reconnects.
      readonly privateSignIn?: () => boolean;
      readonly signal?: AbortSignal;
    }) => Effect.Effect<
      ServerBrowserViewer,
      ServerBrowserTabNotFoundError | ServerBrowserLaunchError,
      Scope.Scope
    >;

    readonly answerFileChooser: (input: {
      readonly threadId: string;
      readonly tabId: string;
      readonly chooserId: string;
      readonly files: ReadonlyArray<{
        readonly name: string;
        readonly mimeType: string;
        readonly buffer: Buffer;
      }>;
    }) => Effect.Effect<boolean>;
    readonly openDownload: (input: {
      readonly threadId: string;
      readonly tabId: string;
      readonly downloadId: string;
    }) => Effect.Effect<Option.Option<{ readonly path: string; readonly fileName: string }>>;

    // SCIENT-FORK:START — Owner-requested private sign-in links.
    readonly canShareSignIn?: (threadId: string, tabId: string) => boolean;
    readonly openIsolatedSignIn?: (url: string) => Effect.Effect<IsolatedSignIn | undefined>;
    // SCIENT-FORK:END
    readonly clearProfile: (profileId: string) => Effect.Effect<void, PreviewClearProfileError>;
    // SCIENT-FORK:START — Scient Accounts: one profile's jar, for copies from another computer.
    readonly profileCookies?: (
      profileId: string,
      /** Round 6e: only this generation's jar; refused once the profile was cleared since. */
      generation?: number,
    ) => Effect.Effect<ProfileCookieJar, ProfileCookiesError, Scope.Scope>;
    /** Round 6b: which folder (generation) each profile's data is in, its close and purge. */
    readonly profileGenerations?: (generations: ReadonlyMap<string, number>) => Effect.Effect<void>;
    /** Fails when the close is refused, as for a fenced profile (round 6r). */
    readonly closeProfile?: (profileId: string) => Effect.Effect<void, ProfileCookiesError>;
    /** Whether its folders are gone: a purge that failed is tried again. */
    readonly purgeProfile?: (profileId: string, generation?: number) => Effect.Effect<boolean>;
    /** Round 6l: the profiles held until this server starts again. */
    readonly quarantinedProfiles?: () => ReadonlyArray<string>;
    // SCIENT-FORK:END

    readonly profileReporter: Effect.Effect<ProfileReporter, never, Scope.Scope>;
  }
>()("t3/preview/ServerBrowser") {}

interface PageSize {
  readonly width: number;
  readonly height: number;
}

/** An unknown size differs from nothing. */
const sizesDiffer = (left: PageSize | null | undefined, right: PageSize | null | undefined) =>
  !!left && !!right && (left.width !== right.width || left.height !== right.height);

interface SentFrame {
  readonly size: PageSize | null;
  /** The first frame of a new page size. */
  readonly resized: boolean;
}

interface ViewerState {
  readonly id: string;
  // SCIENT-FORK:START
  readonly returnControl: () => Promise<void>;
  readonly signal?: AbortSignal;
  readonly privateSignIn?: () => boolean;
  /** Input accepted from this viewer that has not reached the page yet. */
  landing: number;
  // SCIENT-FORK:END
  readonly canOperate: boolean;
  readonly pressedKeys: Map<string, { key: string; code: string }>;
  readonly pressedButtons: Map<"left" | "middle" | "right", { x: number; y: number }>;
  /** Handle for the guarded select under a held left press; its release offers the menu. */
  selectPress: string | null;
  /** Handle for the select and options this viewer was last offered; only that offer answers. */
  selectMenu: {
    readonly id: string;
    readonly objectId: string;
    readonly session: CDPSession;
  } | null;
  readonly push: (output: ServerBrowserViewerOutput) => void;
  readonly pause: () => Promise<void>;
  readonly resume: () => Promise<void>;
  paused: boolean;
  scrolledAt: number;

  requestedSize: { width: number; height: number; order: number } | null;
}

interface EncoderWindow {
  __t3Recorder: {
    cursor(x: number, y: number, click: boolean): void;
    frame(data: string, width: number): Promise<boolean>;
    stop(): Promise<{ mimeType: string | null; count: number; bytes: number }>;
    chunk(index: number): Promise<string>;
    download(): void;
  };
}

interface Recording {
  // SCIENT-FORK:START — A private sign-in ends an ordinary capture immediately.
  readonly view: { readonly signal: AbortSignal; readonly close: () => void };
  // SCIENT-FORK:END
  readonly encoder: Page;
  readonly session: CDPSession;
  readonly startedAt: string;
  readonly framesInFlight: Set<Promise<void>>;
  screencastParams: Promise<void>;
  stopping: boolean;
  crashed: boolean;
}

const recorderCrashed = (stage: string) =>
  new ServerBrowserPage.ServerBrowserOperationError({
    tag: "PreviewAutomationExecutionError",
    message: `The recording encoder crashed ${stage}; the recording was discarded.`,
  });

interface DialogResponse {
  readonly accept: boolean;
  /** Older clients do not name the dialog they answer. */
  readonly dialogId?: string | undefined;
  readonly promptText?: string | undefined;
  readonly authChallengeId?: string | undefined;
  readonly username?: string;
  readonly password?: string;
}

interface PendingDialog {
  readonly dialogId: string;
  readonly authChallengeId?: string;
  readonly type: string;
  readonly message: string;
  readonly defaultValue: string;
  readonly accept: (input: DialogResponse) => Promise<void>;
  readonly dismiss: () => Promise<void>;
}

interface ServerTab {
  readonly threadId: ThreadId;
  readonly tabId: string;
  readonly page: Page;
  readonly cdp: CDPSession;
  readonly frameSessions: Map<Frame, CDPSession>;
  /** Copy reads run in key order, outside the input queue. */
  copyReads: Promise<void>;
  /** When the last copy or cut key was acknowledged; the next one starts after it. */
  copyKeyedUntil: number;
  readonly createdAt: number;
  usedAt: number;
  readonly viewers: Set<ViewerState>;
  onViewerActive: (() => void) | null;
  readonly consoleEntries: Array<PreviewAutomationConsoleEntry>;
  readonly networkEntries: Array<PreviewAutomationNetworkEntry>;
  /** Requests the page made before the server listened, as last read from the page. */
  earlierRequests: ReadonlyArray<PreviewAutomationNetworkEntry>;
  readonly actionTimeline: Array<PreviewAutomationActionEvent>;
  readonly control: SessionControl;
  // SCIENT-FORK:START
  readonly human: HumanControl;
  readonly activityLifetime: AbortController;
  privateSignIn?: () => boolean;
  /** Someone on another device typed into this document; its traffic stays private with it. */
  guestDocument: boolean;
  /** Back could still bring that document's typed text back; reset before an agent goes on. */
  guestHistory: boolean;
  /** Set on a tab asleep since a restart: resolves once its address is back on the page. */
  wake: (() => Promise<unknown>) | null;
  temporaryViewer: ViewerState | null;
  guardInput: () => void;
  /** When, in epoch milliseconds, the running agent action gives up; its relayed input with it. */
  inputDeadline: number | undefined;
  // SCIENT-FORK:END
  agentOperating: boolean;
  fileChooserIntercepted: boolean;
  readonly onFileChooser: (chooser: FileChooser) => void;

  readonly isolatedContext: boolean;

  readonly desktop: { readonly close: () => Promise<void> } | null;
  /** A desktop app was connected but did not take the tab, so it runs without the user's profile. */
  readonly desktopMissed: boolean;
  readonly profileId: string | undefined;
  readonly openerTabId: string | undefined;

  // SCIENT-FORK: A desktop tab can reconnect while Playwright is copying a file.
  readonly downloads: { files: ServerDownload[]; copying: number };
  fileChooser: {
    readonly id: string;
    readonly chooser: FileChooser;
    readonly accept: string;
    readonly offeredTo: string | null;
  } | null;
  dialog: PendingDialog | null;
  /** Released when an HTTP auth challenge holds a navigation until it is answered. */
  readonly authWaiters: Set<() => void>;
  setting: PreviewViewportSetting;
  /** The setting a desktop tab was last sized for; `setting` may run ahead of it. */
  desktopSetting: PreviewViewportSetting;
  colorScheme: PreviewAppearancePreference;
  zoomFactor: number;
  /** Set once a resize is done, unlike Playwright's size, which changes before the page does. */
  announcedSize: PageSize | null;
  /** Last usable CSS size measured on the desktop. */
  desktopViewport: { readonly width: number; readonly height: number } | null;
  desktopViewportRead: Promise<ServerTab["desktopViewport"]>;
  /** A read queued behind `desktopViewportRead`, shared by every caller that waits for it. */
  desktopViewportNext: Promise<ServerTab["desktopViewport"]> | null;
  /** A page resize or load since the last read started; status measures again. */
  desktopViewportStale: boolean;
  /** Counts page resizes, loads and dialog closes, so a caller can tell one landed during a read. */
  desktopViewportChanges: number;
  desktopViewportMeasuredChanges: number;
  /** Settles at the desktop page's next main-frame resize. */
  desktopResize: PromiseWithResolvers<void>;
  /** The last resize failed undrawn, so the tab's setting is a size the page never took. */
  desktopResizeUndrawn: boolean;
  loading: boolean;
  loadError: PreviewAutomationLoadError | undefined;
  /** The renderer crash this page died of, or the one the page it replaced died of. */
  crash: PreviewAutomationLoadError | undefined;
  /** What Reload loads after a crash; the reported URL is shortened and drops data payloads. */
  crashedUrl: string | undefined;
  closing: boolean;
  /** What dropping the tab told its viewers, for one that was still attaching. */
  ended: "gone" | "reconnect" | null;
  /** Released when the tab ends, for attach steps still waiting on its page. */
  readonly endWaiters: Set<() => void>;
  recording: Recording | null;
  initialNavigation: Promise<void> | null;
  pendingInitialRequestUrl: string | null;
  navigationGeneration: number;
  // SCIENT-FORK:START — Scient Browser: Back can return a tab to its empty page.
  leftBlank: boolean;
  // SCIENT-FORK:END
  stoppedGeneration: number | null;
  /** The reported title a watch in the main document's isolated world waits to change from. */
  titleWatch: { readonly contextId: number; readonly title: string } | null;
  lastReport: PreviewReportStatusInput | null;

  abortedNavigation: {
    readonly url: string;
    readonly generation: number;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null;
  // SCIENT-FORK:START — Scient Browser: an action that starts a download returns the file.
  readonly actionDownloads: ActionDownloads;
  /** The newest main-frame navigation that committed or ended; a later one may still download. */
  settledGeneration: number;
  // SCIENT-FORK:END

  /** Agent starts still queued or running, so a stop sent meanwhile waits its turn. */
  pendingRecordingStarts: number;
  captureLock: Promise<void>;
  capturing: number;

  /** Absent for a desktop page, which its window paints. */
  readonly setPainting: ((painting: boolean) => void) | undefined;
  painting: boolean;
  /** When someone last started or stopped to need the page. */
  neededAt: number;
  /** Pieces of work on the page now. A page that does not paint never answers a click. */
  working: number;
  /** Settles once a page that paints again has caught up. */
  caughtUp: Promise<unknown>;
}

interface ServerDownload {
  readonly id: string;
  readonly fileName: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly url: string;
  readonly completedAt: string;
  // SCIENT-FORK:START — Scient Browser: an action that starts a download returns the file.
  readonly mimeType: string | undefined;
  // SCIENT-FORK:END
}

/** Read-only operations remain available during human control; evaluate requires control because scripts can mutate the page. */
const READ_OPERATIONS: ReadonlySet<PreviewAutomationRequest["operation"]> = new Set([
  "status",
  "snapshot",
  "waitFor",
  // SCIENT-FORK: inspecting recorded requests must not take control from a person.
  "networkList",
  "networkRequest",
]);

const AGENT_TAB_LIMIT = 8;
const SERVER_TAB_LIMIT = 32;
const AGENT_TAB_IDLE_MS = 30 * 60 * 1000;
const IDLE_SWEEP_INTERVAL = "1 minute";
/** Longer than almost every pause between two steps of an agent. */
const UNWATCHED_PAINT_MS = 2 * 60 * 1000;

const DOWNLOAD_LIMIT = 20;
const ABORTED_NAVIGATION_DOWNLOAD_WAIT_MS = 5_000;
const PAGE_CLOSE_GRACE_MS = 5_000;
const DOWNLOAD_MAX_BYTES = 1024 * 1024 * 1024;

const tabKey = (threadId: string, tabId: string) => `${threadId}\u0000${tabId}`;

const pushBounded = <A>(
  buffer: Array<A>,
  entry: A,
  limit = ServerBrowserPage.DIAGNOSTIC_BUFFER_LIMIT,
) => {
  buffer.push(entry);
  if (buffer.length > limit) buffer.splice(0, buffer.length - limit);
};

const viewportSettingsEqual = (left: PreviewViewportSetting, right: PreviewViewportSetting) =>
  left._tag === right._tag &&
  (left._tag === "fill" ||
    (right._tag !== "fill" && left.width === right.width && left.height === right.height));

const fixedViewportSize = (setting: PreviewViewportSetting) =>
  setting._tag === "fill" ? null : { width: setting.width, height: setting.height };

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;

const num = (value: unknown, fallback = 0) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const modifiersOf = (message: Record<string, unknown>) => {
  const value = num(message.modifiers);
  return Number.isInteger(value) && value >= 0 && value < 16 ? value : 0;
};

// Linux/headless Chromium needs commands for Cmd editing shortcuts and Ctrl copy/cut.
const editingCommand = (key: string, modifiers: number) => {
  const modifier = modifiers & 0b0111;
  if (modifier !== 2 && modifier !== 4) return null;
  const lower = key.toLowerCase();
  const command =
    lower === "c"
      ? "copy"
      : lower === "x"
        ? "cut"
        : modifier !== 4
          ? null
          : lower === "a"
            ? "selectAll"
            : lower === "z"
              ? modifiers & 8
                ? "redo"
                : "undo"
              : null;
  return command ? { commands: [command] } : null;
};

const TITLE_WORLD = "t3-preview-title";
const TITLE_BINDING = "__t3PreviewTitleChanged";
const titleTemplate = rawAsset("preview/titleChange.raw.js");
// Observe root replacement without subscribing to body subtree mutations.
const titleChange = (reported: string) =>
  titleTemplate
    .replace("__limit__", String(PREVIEW_TITLE_MAX_LENGTH))
    .replace("__binding__", TITLE_BINDING)
    .replace("__reported__", () => JSON.stringify(reported));

const CLIPBOARD_WORLD = "t3-preview-clipboard";
// Chromium shares its clipboard across contexts; capture real copy/cut keys in a page-inaccessible world instead.
const CLIPBOARD_SCRIPT = rawAsset("preview/previewClipboard.raw.js");

const make = Effect.gen(function* () {
  // SCIENT-FORK: Share the registry with Accounts before any phone viewer attaches.
  const {
    privateSignIns,
    // SCIENT-FORK: Scient Browser: a restart keeps each conversation's tabs.
    privateHistory,
    pending: pendingSignIns,
    trialHost,
  } = yield* SignInAttempts.SignInAttempts;
  const config = yield* ServerConfig.ServerConfig;
  const host = { platform: yield* HostProcess.Platform, arch: yield* HostProcess.Architecture };
  const manager = yield* PreviewManager.PreviewManager;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const previewBrowser = yield* PreviewBrowser.PreviewBrowser;
  const desktopChannel = yield* DesktopBrowserChannel.DesktopBrowserChannel;
  const nativeTrials = (yield* HostProcess.Environment).SCIENT_HUJI_BROWSER !== "managed";
  const operationHost = () =>
    nativeTrials && desktopChannel.available ? desktopChannel.openOperation : undefined;
  const selectHost = () => (operationHost() ? ("desktop" as const) : previewBrowser);
  trialHost.current = selectHost;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (trialHost.current === selectHost) delete trialHost.current;
    }),
  );
  const agentTurns = yield* (yield* PreviewAgentActivity.PreviewAgentActivity).changes;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const runSyncExit = Effect.runSyncExitWith(yield* Effect.context<never>());
  const launchServices = yield* Effect.context<
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
  >();
  // sudo resets the environment, so the command has to name this server's home.
  const setupCommand = yield* resolveRootCliCommand([
    ...PreviewBrowserHost.SETUP_ARGUMENTS,
    "--base-dir",
    config.baseDir,
  ]);
  const agentScope = yield* AgentScope;
  // SCIENT-FORK:START — Scient analytics: takeovers and download ends, noted for browser analytics.
  const tabNotes = yield* BrowserTabNotes;
  // SCIENT-FORK:END
  const launchersDir = NodePath.join(config.stateDir, "server-browser", "launchers");

  const tabs = new Map<string, ServerTab>();
  const pendingTabs = new Map<
    string,
    {
      readonly agentId: string | null;
      promise?: Promise<ServerTab>;
      // SCIENT-FORK:START — Scient Browser: the server loads an agent's first page itself.
      readonly firstUrl?: string;
      readonly checkOpen?: () => void;
      // SCIENT-FORK:END
      /** Rejects once a desktop page has kept the setup waiting too long. */
      stalled?: Promise<never>;
    }
  >();

  /** Recording starts still finding their tab, which takes a while when its page is reopening. */
  const startsFindingTab = new Set<{
    readonly request: PreviewAutomationRequest;
    // SCIENT-FORK: A different session of this thread can stop the same tab.
    readonly tabId: string | undefined;
    readonly found: Promise<ServerTab>;
  }>();

  const closedPendingTabs = new Set<string>();
  // SCIENT-FORK: A temporary browser is owned only by its invitation.
  const isolatedSignIns = new Map<string, BrowserContext>();
  /** Someone on another device is using this tab, on an invitation or on a shared card's link. */
  const signInElsewhere = (tab: ServerTab) =>
    isolatedSignIns.has(tab.threadId) || privateSignIns.claimed(tab.tabId);
  const adoptedPages = new Map<
    string,
    { readonly page: Page; readonly openerTabId: string; readonly desktopMissed: boolean }
  >();
  // SCIENT-FORK:START — Scient Browser: a desktop page's pop-up keeps its own window.
  /** Pop-ups waiting to be attached, by the tab opened for each. */
  const desktopPopups = new Map<string, string>();
  /** Tabs whose pop-up window is open, which closes with the tab's session. */
  const popupWindows = new Set<string>();
  const trialOpens = new WeakMap<PreviewAutomationRequest, PreviewSessionSnapshot["tabId"]>();
  // SCIENT-FORK:END
  const closedSessions = new Set<string>();
  // SCIENT-FORK: A temporary disconnect doesn't end the tab or its file copies.
  const detachedDownloads = new Map<string, ServerTab["downloads"]>();
  // SCIENT-FORK: tabs still on a page someone typed into from another device, open or lost.
  const guestTabs = new Set<string>();
  let hostConnectionId: string | null = null;
  let viewerResizeOrder = 0;

  const contextsProvider = yield* ServerBrowserContextsProvider;
  const contexts = contextsProvider.create({
    profilesDir: NodePath.join(config.stateDir, "server-browser", "profiles"),
    idleBrowserMs: 5 * 60_000,
    executable: () => runPromise(previewBrowser.executable),
    chrome: { version: PreviewBrowser.VERSION, platform: host.platform },
    // An agent scope keeps Chrome out of the server's memory protection and OOM score.
    launcher: async (executable) => {
      const launch = await runPromise(
        agentScope.wrap({ command: executable, args: [], name: "preview-browser" }),
      );
      if (launch.command === executable) return undefined;
      await NodeFSP.mkdir(launchersDir, { recursive: true });
      const launcher = NodePath.join(launchersDir, NodeCrypto.randomUUID());
      await NodeFSP.writeFile(launcher, agentScopeLauncherScript(launch), { mode: 0o700 });
      return { path: launcher, release: () => NodeFSP.rm(launcher, { force: true }) };
    },
    // Playwright's launch error drops Chrome's own output; its sandbox note survives.
    diagnose: (executable, cause) =>
      Effect.runPromiseWith(launchServices)(
        PreviewBrowserHost.diagnoseLaunchFailure({
          executable,
          setupCommand,
          output: /sandboxing failed/i.test(String(cause))
            ? PreviewBrowserHost.NO_SANDBOX_SIGNATURE
            : String(cause),
        }),
      ),
    onContextClose: (context) => {
      for (const tab of tabs.values()) {
        if (tab.page.context() === context) dropTab(tab, true);
      }
    },
  });

  // SCIENT-FORK:START — Scient Browser: a task's signed-in browsing stays in one persistent store.
  /**
   * A request keyed by its server caller keeps its own tabs and one profile. An open desktop window
   * draws them, with the sign-ins the person already has there. Without one they run in the server
   * profile store the key first used, kept across restarts; checked, never re-chosen.
   */
  const persistentBindings = new PersistentBindingStore(
    NodePath.join(config.stateDir, "server-browser", "persistent-bindings.json"),
    {
      onUnreadable: () =>
        runFork(
          Effect.logWarning(
            "Could not read persistent browser bindings. Kept the file and refused the open.",
          ),
        ),
    },
  );
  interface TabBinding {
    readonly key: string;
    readonly binding: PersistentBrowserBinding;
  }
  /** Each keyed tab's binding, by tab key; a crashed tab's replacement keeps it. */
  const tabBindings = new Map<string, TabBinding>();
  const tabBindingOf = (tab: ServerTab) => tabBindings.get(tabKey(tab.threadId, tab.tabId));
  const bindingForRequest = (tab: ServerTab, request: PreviewAutomationRequest) => {
    const key = persistentKeyOf(request.input);
    const bound = tabBindingOf(tab);
    if (key !== undefined && bound?.key !== key)
      throw persistentBindingRefused("otherStore", bound?.binding.profileId);
    return bound;
  };
  const checkTabBinding = async (tab: ServerTab, request: PreviewAutomationRequest) => {
    const bound = bindingForRequest(tab, request);
    if (bound && !tab.desktop) await contexts.checkBinding(bound.binding);
  };
  /** The key's store, recorded on its first use; the profile asked for must be the one it holds. */
  const bindPersistentKey = async (key: string, requested: string | undefined) => {
    const profileId = resolveOpenProfile(requested);
    if (!bindableProfile(profileId)) throw persistentBindingRefused("unsupported");
    const binding = await persistentBindings.bind(key, () => contexts.bindingFor(profileId));
    if (binding.profileId !== profileId)
      throw persistentBindingRefused("profileMismatch", binding.profileId);
    await contexts.checkBinding(binding);
    return { key, binding };
  };
  // SCIENT-FORK:END

  // Playwright cannot reload a crashed page, so a fresh page takes over its tab.
  const reopenCrashedTab = async (tab: ServerTab) => {
    if (tab.desktop) return dropTab(tab, true);
    const key = tabKey(tab.threadId, tab.tabId);
    if (tabs.get(key) !== tab) return;
    const crash = {
      url: ServerBrowserPage.withoutDataPayload(tab.page.url()).slice(0, 2048),
      code: -2,
      description: "Page crashed",
    };
    tab.crash = crash;
    const reopening = (async () => {
      // The session must name the crash before a new page reads it, or it would load the URL again.
      await runPromise(
        manager
          .reportStatus({
            threadId: tab.threadId,
            tabId: tab.tabId,
            serverControlled: true,
            navStatus: { _tag: "LoadFailed", title: "", ...crash },
            canGoBack: false,
            canGoForward: false,
          })
          .pipe(Effect.ignore),
      );
      dropTab(tab, false, true);
      // A context that is still closing would take the new page down with it.
      if (tab.isolatedContext) await tab.page.context().close().catch(Function.constVoid);
      const { sessions } = await runPromise(manager.list({ threadId: tab.threadId }));
      const snapshot = sessions.find(
        (session) => session.tabId === tab.tabId && session.runtime === "server",
      );
      if (!snapshot) {
        throw new ServerBrowserTabNotFoundError({ threadId: tab.threadId, tabId: tab.tabId });
      }
      return createTab(snapshot, tab.page.url());
    })().finally(() => {
      pendingTabs.delete(key);
      closedPendingTabs.delete(key);
    });
    // Reserved before the dead page leaves, so a lookup in between waits for its replacement.
    pendingTabs.set(key, { agentId: tab.control.agentId, promise: reopening });
    await reopening.catch(Function.constVoid);
  };

  // SCIENT-FORK:START — Scient Accounts: a Clear reopens the profile's tabs in its new data.
  /**
   * Closes a profile's context so its next page opens in the generation Clear moved it to, and
   * opens each of its tabs again there, same tab, same session, at the page it was on, as a
   * crashed tab is reopened. Lookups in between wait for the new page.
   */
  /** A profile's rollover in progress, which new pages wait for, and how many it has had. */
  const rollovers = new Map<string, Promise<void>>();
  const rolloverEpochs = new Map<string, number>();
  /**
   * Round 6m: a profile whose browser never confirmed it closed. Fenced at once for the life of
   * this server, and its tabs leave Scient.
   */
  const quarantineProfile = (profileId: string) => {
    contexts.quarantineProfile(profileId);
    // Each tab by the context its page is in, popups of popups too (round 6o).
    for (const tab of tabs.values())
      if (contexts.profileOf(tab.page.context()) === profileId) dropTab(tab, true);
  };
  /** Refuses a page in a held profile's own context, whatever tab or popup it came from. */
  const refuseHeldContext = (context: BrowserContext) => {
    const profileId = contexts.profileOf(context);
    if (profileId !== undefined && contexts.isQuarantined(profileId))
      throw new Error("This profile is unavailable until the server restarts.");
  };
  const reopenProfileTabs = async (profileId: string) => {
    // New pages in the profile wait for the rollover; one being set up meanwhile is made again
    // after it, before it is published, so none keeps the old data (round 6d).
    const rollover = Promise.withResolvers<void>();
    rollovers.set(profileId, rollover.promise);
    rolloverEpochs.set(profileId, (rolloverEpochs.get(profileId) ?? 0) + 1);
    const inProfile = [...tabs.values()].filter(
      (tab) => !tab.desktop && !tab.isolatedContext && (tab.profileId ?? "default") === profileId,
    );
    // SCIENT-FORK:START — Scient Browser: a keyed tab keeps to the data it was bound to; it closes.
    for (const tab of inProfile) if (tabBindingOf(tab)) dropTab(tab, true);
    const affected = inProfile.filter((tab) => tabs.get(tabKey(tab.threadId, tab.tabId)) === tab);
    // SCIENT-FORK:END
    const gate = Promise.withResolvers<void>();
    const reopened = affected.map((tab) => {
      const key = tabKey(tab.threadId, tab.tabId);
      // SCIENT-FORK: Restore from the live address. A display prefix can name a different page.
      const url = ServerBrowserPage.withoutDataPayload(tab.page.url());
      const promise = gate.promise
        .then(async () => {
          const { sessions } = await runPromise(manager.list({ threadId: tab.threadId }));
          const snapshot = sessions.find(
            (session) => session.tabId === tab.tabId && session.runtime === "server",
          );
          if (!snapshot)
            throw new ServerBrowserTabNotFoundError({ threadId: tab.threadId, tabId: tab.tabId });
          // The page it was on loads again, as a new tab's first page does, now in the new data.
          // SCIENT-FORK: Keep the full URL out of the bounded session snapshot.
          return createTab(snapshot, undefined, /^https?:/.test(url) ? url : undefined);
        })
        .finally(() => {
          pendingTabs.delete(key);
          closedPendingTabs.delete(key);
        });
      pendingTabs.set(key, { agentId: tab.control.agentId, promise });
      // Observed here, whoever else waits for it: a refused reopen never goes unhandled (6s).
      promise.catch(Function.constVoid);
      // Its session stays: the page is replaced, the tab is not closed.
      dropTab(tab, false, true);
      return promise;
    });
    try {
      await contexts.closeProfile(profileId);
    } finally {
      rollovers.delete(profileId);
      rollover.resolve();
      gate.resolve();
      // Drained however the close ended; a refused close still fails, typed, for its caller.
      await Promise.allSettled(reopened);
    }
  };
  // SCIENT-FORK:END

  const dialogStatus = (tab: ServerTab) =>
    tab.dialog
      ? {
          dialogId: tab.dialog.dialogId,
          type: tab.dialog.type,
          message: graphemePrefix(tab.dialog.message, 4_000),
          defaultValue: graphemePrefix(tab.dialog.defaultValue, 4_000),
          ...(tab.dialog.authChallengeId ? { authChallengeId: tab.dialog.authChallengeId } : {}),
        }
      : null;

  const updateFileChooserInterception = (tab: ServerTab) => {
    // Only agents and streamed controllers can answer intercepted uploads; native desktop views use the OS picker.
    const intercept = !tab.desktop || tab.agentOperating || tab.control.controller !== null;
    if (intercept === tab.fileChooserIntercepted) return;
    tab.fileChooserIntercepted = intercept;
    if (intercept) tab.page.on("filechooser", tab.onFileChooser);
    else tab.page.off("filechooser", tab.onFileChooser);
  };

  const broadcastControl = (tab: ServerTab) => {
    updateFileChooserInterception(tab);
    for (const viewer of tab.viewers)
      viewer.push({
        _tag: "control",
        canOperate: viewer.canOperate,
        controller:
          tab.control.controller === viewer.id
            ? "you"
            : tab.control.controller !== null
              ? "another-viewer"
              : tab.control.agentId !== null
                ? "agent"
                : "unclaimed",
        generation: tab.control.generation,
        ...(viewer.canOperate && tab.control.controller === viewer.id
          ? { controllingViewerId: viewer.id }
          : {}),
        // SCIENT-FORK:START — lets the one in control see that another window waits, and a newer
        // window know that taking over by a gesture ends by itself here.
        otherViewers: tab.viewers.size - 1,
        gestures: true,
        // SCIENT-FORK:END
        dialog: dialogStatus(tab),
      });
  };

  const resolveDialog = async (tab: ServerTab, input: DialogResponse) => {
    const dialog = tab.dialog;
    if (!dialog) throw new Error("No dialog is pending.");
    if (
      dialog.authChallengeId !== input.authChallengeId ||
      (input.dialogId !== undefined && dialog.dialogId !== input.dialogId)
    ) {
      throw new Error("The browser dialog has changed. Read its current status before responding.");
    }
    // A wrong password is challenged again at once, and an abandoned request cannot be answered.
    if (dialog.type === "auth") tab.dialog = null;
    try {
      if (input.accept) await dialog.accept(input);
      else await dialog.dismiss();
      if (tab.dialog === dialog) tab.dialog = null;
    } finally {
      if (tab.dialog !== dialog) {
        ServerBrowserPage.invalidateRefs(tab.page);
        broadcastControl(tab);
      }
    }
  };

  /** Credentials go straight to Chromium; they are never stored or reported in status. */
  const requestAuth = (
    tab: ServerTab,
    requestId: string,
    challenge: { readonly source?: string; readonly origin: string; readonly realm: string },
  ) => {
    const respond = (
      authChallengeResponse:
        | { response: "CancelAuth" }
        | { response: "ProvideCredentials"; username: string; password: string },
    ) =>
      tab.cdp
        .send("Fetch.continueWithAuth", { requestId, authChallengeResponse })
        .then(Function.constVoid);
    // Only one dialog can be answered at a time.
    if (tab.closing || tab.dialog) {
      void respond({ response: "CancelAuth" }).catch(Function.constVoid);
      return;
    }
    tab.dialog = {
      dialogId: NodeCrypto.randomUUID(),
      type: "auth",
      authChallengeId: NodeCrypto.randomUUID(),
      message: `${challenge.source === "Proxy" ? "The proxy " : ""}${challenge.origin} asks you to sign in.${challenge.realm ? ` It says: ${challenge.realm}` : ""}`,
      defaultValue: "",
      accept: (input) =>
        respond({
          response: "ProvideCredentials",
          username: input.username ?? "",
          password: input.password ?? "",
        }),
      dismiss: () => respond({ response: "CancelAuth" }),
    };
    broadcastControl(tab);
    for (const release of tab.authWaiters) release();
  };

  /** A sign-in prompt holds its navigation, so waiting for one ends when the prompt shows. */
  const settleOnAuth = (tab: ServerTab, start: () => Promise<unknown>): Promise<void> => {
    let release = Function.constVoid;
    const challenged = new Promise<void>((resolve) => {
      release = resolve;
      tab.authWaiters.add(resolve);
    });
    return Promise.race([
      start()
        .then(Function.constVoid)
        .finally(() => tab.authWaiters.delete(release)),
      challenged,
    ]);
  };

  /** Chromium holds input until an open dialog is answered, so waiting on it ends at a dialog. */
  const settleOnDialog = (tab: ServerTab, work: Promise<unknown>) =>
    ServerBrowserPage.orDialog(
      tab.page,
      tab.dialog ? Promise.race([work, undefined]) : work,
      Function.constVoid,
    );

  /** A page that is gone may never answer, so waiting on it ends with its tab. */
  const untilEnded = <A>(tab: ServerTab, work: Promise<A>) => {
    const { promise: ended, resolve } = Promise.withResolvers<void>();
    if (tab.ended) resolve();
    else tab.endWaiters.add(resolve);
    return Promise.race([work, ended]).finally(() => tab.endWaiters.delete(resolve));
  };

  // A tab's page starts on about:blank; going back there shows a blank page under the old URL.
  const canGoBack = (history: { currentIndex: number; entries: Array<{ url: string }> } | null) =>
    history !== null &&
    history.currentIndex > 0 &&
    !(history.currentIndex === 1 && history.entries[0]?.url === "about:blank");

  const report = (tab: ServerTab, navStatus: PreviewNavStatus) => {
    // SCIENT-FORK:START — Scient Browser: Back can return a tab to its empty page.
    if (navStatus._tag === "Success" || navStatus._tag === "LoadFailed") tab.leftBlank = true;
    // SCIENT-FORK:END
    const generation = tab.navigationGeneration;
    const loadError = tab.loadError;
    void tab.cdp
      .send("Page.getNavigationHistory")
      .catch(() => null)
      .then((history) => {
        // A status the dead page still had in flight must not replace the crash.
        if (tab.crash) return;
        if (
          navStatus._tag === "Success" &&
          (tab.navigationGeneration !== generation || tab.loadError !== loadError)
        )
          return;
        const index = history?.currentIndex ?? 0;
        const count = history?.entries.length ?? 0;
        const input = {
          threadId: tab.threadId,
          tabId: tab.tabId,
          serverControlled: true,
          navStatus,
          canGoBack: canGoBack(history),
          canGoForward: index < count - 1,
        };
        if (NodeUtil.isDeepStrictEqual(tab.lastReport, input)) return;
        tab.lastReport = input;
        runFork(manager.reportStatus(input).pipe(Effect.ignore));
      });
  };

  const reportLoaded = async (tab: ServerTab) => {
    const url = tab.page.url();
    // SCIENT-FORK:START — Scient Browser: Back can return a tab to its empty page.
    if (url === "about:blank") {
      // A new tab is blank too, while its first page loads.
      if (tab.leftBlank && !tab.loading) {
        tab.leftBlank = false;
        report(tab, { _tag: "Idle" });
      }
      return;
    }
    // SCIENT-FORK:END
    // Chromium's error page loads after `requestfailed` and must not clear LoadFailed.
    if (url.startsWith("chrome-error://")) return;
    // A navigation that starts and fails during the title read leaves the URL unchanged.
    const generation = tab.navigationGeneration;
    const loadError = tab.loadError;
    const title = truncatePreviewTitle(await tab.page.title().catch(() => ""));
    if (
      tab.navigationGeneration !== generation ||
      tab.loadError !== loadError ||
      tab.loading ||
      tab.page.url() !== url
    )
      return;
    report(tab, {
      _tag: "Success",
      url: ServerBrowserPage.withoutDataPayload(url).slice(0, 2048),
      title,
    });
    void watchTitle(tab, title);
  };

  // A title change fires no page event, so one watch per document reports the next one. It
  // answers through a binding: a desktop guest stays painted while any command is unanswered.
  const watchTitle = async (tab: ServerTab, title: string) => {
    // Chromium keeps one world per name and document, so a new document gets a new context.
    const world = await tab.cdp
      .send("Page.getFrameTree")
      .then(({ frameTree }) =>
        tab.cdp.send("Page.createIsolatedWorld", {
          frameId: frameTree.frame.id,
          worldName: TITLE_WORLD,
        }),
      )
      // Without Runtime.enable, a binding reaches only the worlds that exist when it is added.
      .then((world) =>
        tab.cdp
          .send("Runtime.addBinding", { name: TITLE_BINDING, executionContextName: TITLE_WORLD })
          .then(() => world),
      )
      .catch(() => null);
    if (!world) return;
    const watch = { contextId: world.executionContextId, title };
    if (tab.titleWatch?.contextId === watch.contextId && tab.titleWatch.title === title) return;
    tab.titleWatch = watch;
    const watching = await tab.cdp
      .send("Runtime.evaluate", { contextId: watch.contextId, expression: titleChange(title) })
      .then(
        ({ exceptionDetails }) => exceptionDetails === undefined,
        () => false,
      );
    if (!watching && tab.titleWatch === watch) tab.titleWatch = null;
  };

  const titleChanged = async (tab: ServerTab, contextId: number) => {
    if (tab.titleWatch?.contextId !== contextId) return;
    tab.titleWatch = null;
    // A dropped tab's page can still change its title while it unloads.
    if (!tab.closing && !tab.loadError) await reportLoaded(tab);
  };

  const reportLiveTabs = () => {
    const connectionId = hostConnectionId;
    if (connectionId === null) return;
    runFork(
      environment.getEnvironmentId.pipe(
        Effect.flatMap((environmentId) =>
          broker.focusHost({
            clientId: SERVER_HOST_CLIENT_ID,
            environmentId,
            connectionId,
            focused: true,
            liveTabs: [...tabs.values()].map((tab) => ({
              threadId: tab.threadId,
              tabId: tab.tabId,
              visible: tab.viewers.size > 0,
            })),
          }),
        ),
      ),
    );
  };

  // Desktop pages have no Playwright viewport; an isolated world keeps page script
  // from overriding the CSS size. A failed read answers null and keeps the last usable size.
  const readDesktopViewport = async (tab: ServerTab) => {
    const changes = tab.desktopViewportChanges;
    const readSize = async () => {
      const { frameTree } = await tab.cdp.send("Page.getFrameTree");
      const { executionContextId } = await tab.cdp.send("Page.createIsolatedWorld", {
        frameId: frameTree.frame.id,
        worldName: "t3-preview-viewport",
      });
      const { result } = await tab.cdp.send("Runtime.evaluate", {
        expression: "({ width: innerWidth, height: innerHeight })",
        contextId: executionContextId,
        returnByValue: true,
      });
      return asRecord(result.value);
    };
    const size = await runPromise(
      // A navigation can destroy the isolated world mid-read.
      Effect.promise(() => readSize().catch(() => null)).pipe(
        Effect.timeoutOption(DESKTOP_VIEWPORT_READ_TIMEOUT),
        Effect.map(Option.getOrNull),
      ),
    );
    const width = size?.width;
    const height = size?.height;
    if (typeof width === "number" && width > 0 && typeof height === "number" && height > 0) {
      tab.desktopViewportMeasuredChanges = changes;
      return (tab.desktopViewport = { width, height });
    }
    tab.desktopViewportStale = true;
    return null;
  };

  // Reads run one at a time, and callers that arrive during a read share the next one.
  const measureDesktopViewport = (tab: ServerTab) =>
    (tab.desktopViewportNext ??= tab.desktopViewportRead.then(() => {
      tab.desktopViewportNext = null;
      tab.desktopViewportStale = false;
      return (tab.desktopViewportRead = readDesktopViewport(tab));
    }));

  /** The size last measured; null while a desktop page's new size is still unread. */
  const currentPageSize = (tab: ServerTab): PageSize | null => {
    if (tab.desktop) {
      return tab.desktopViewportMeasuredChanges === tab.desktopViewportChanges
        ? tab.desktopViewport
        : null;
    }
    const size = tab.page.viewportSize();
    return (
      size && {
        width: Math.max(1, Math.round(size.width / tab.zoomFactor)),
        height: Math.max(1, Math.round(size.height / tab.zoomFactor)),
      }
    );
  };

  const layoutSize = async (tab: ServerTab) => {
    // A dialog blocks page script; its close measures again.
    if (tab.desktop) {
      return tab.dialog
        ? tab.desktopViewport
        : ((await measureDesktopViewport(tab)) ?? tab.desktopViewport);
    }
    return currentPageSize(tab);
  };

  // Page resizes and loads mark the size stale; only then does status read the page. One
  // during the read it waits for can leave that answer old, so it reads once more.
  const desktopStatusViewport = async (tab: ServerTab) => {
    const changes = tab.desktopViewportChanges;
    await (tab.desktopViewportStale || tab.dialog ? layoutSize(tab) : tab.desktopViewportRead);
    if (tab.desktopViewportChanges !== changes) await layoutSize(tab);
    return tab.desktopViewport;
  };

  const applyZoom = async (tab: ServerTab) => {
    if (tab.desktop) return;
    const layout = currentPageSize(tab);
    if (!layout) return;
    // Also for a return to 100%: Playwright skips a size it already set, so it would stay zoomed.
    await tab.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: layout.width,
      height: layout.height,
      deviceScaleFactor: RENDER_SCALE * tab.zoomFactor,
      mobile: false,
    });
  };

  const broadcastViewport = async (tab: ServerTab) => {
    const size = await layoutSize(tab);
    if (!size || tab.closing) return;
    tab.announcedSize = size;
    for (const viewer of tab.viewers) viewer.push({ _tag: "viewport", ...size });
  };

  const offerViewerSize = (
    tab: ServerTab,
    size: { readonly width: number; readonly height: number } | null,
  ) => {
    runFork(
      desktopChannel.viewerSize(
        { threadId: tab.threadId, tabId: tab.tabId },
        size && { width: size.width, height: size.height },
      ),
    );
  };

  const applySetting = async (tab: ServerTab, setting: PreviewViewportSetting) => {
    tab.setting = setting;

    const latest = [...tab.viewers]
      .map((viewer) => viewer.requestedSize)
      .filter((requested) => requested !== null)
      .sort((left, right) => right.order - left.order)[0];
    if (tab.desktop) {
      tab.desktopSetting = setting;
      offerViewerSize(tab, setting._tag === "fill" ? (latest ?? null) : null);
      return;
    }
    const size = fixedViewportSize(setting) ?? latest ?? UNATTACHED_FILL_VIEWPORT;
    await tab.page.setViewportSize({ width: size.width, height: size.height });
    if (tab.zoomFactor !== 1) await applyZoom(tab);
    await broadcastViewport(tab);
  };

  const applyRendering = async (tab: ServerTab, snapshot: PreviewSessionSnapshot) => {
    const colorScheme = snapshot.colorScheme ?? "system";
    if (colorScheme !== tab.colorScheme) {
      tab.colorScheme = colorScheme;
      await tab.page.emulateMedia({ colorScheme: colorScheme === "system" ? null : colorScheme });
    }
    const zoomFactor = snapshot.zoomFactor ?? 1;
    if (zoomFactor !== tab.zoomFactor && !tab.desktop) {
      tab.zoomFactor = zoomFactor;
      await applyZoom(tab);
      await broadcastViewport(tab);
    }
  };

  const sessionOpen = (tab: ServerTab) => !closedSessions.has(tabKey(tab.threadId, tab.tabId));

  // Closing the session makes the desktop destroy its webview, which drops an unload still in
  // progress, and `runBeforeUnload` resolves before it runs. So wait for the page's `pagehide`.
  // A CDP binding, not `exposeFunction`: Playwright creates that one's disposable under the page,
  // and when the desktop destroys the webview first, the orphaned create throws uncaught.
  const unloadDesktopPage = async ({ page, cdp }: ServerTab) => {
    const unloaded = Promise.withResolvers<void>();
    const timeout = setTimeout(unloaded.resolve, PAGE_CLOSE_GRACE_MS);
    const binding = `__t3PreviewUnloaded${NodeCrypto.randomUUID().replaceAll("-", "")}`;
    const onBinding = ({ name }: { name: string }) => {
      if (name === binding) unloaded.resolve();
    };
    cdp.on("Runtime.bindingCalled", onBinding);
    // A page that closes first takes its `pagehide` report with it.
    page.once("close", () => unloaded.resolve());
    void (async () => {
      await cdp.send("Runtime.addBinding", { name: binding });
      const { exceptionDetails } = await cdp.send("Runtime.evaluate", {
        expression: `addEventListener("pagehide", () => ${binding}(""))`,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.text);
      await page.close({ runBeforeUnload: true });
    })().catch(unloaded.resolve);
    await unloaded.promise;
    clearTimeout(timeout);
    cdp.off("Runtime.bindingCalled", onBinding);
  };

  const unloadingTabs = new WeakMap<ServerTab, Promise<void>>();
  yield* manager.registerBeforeClose((snapshots) =>
    Effect.suspend(() =>
      Effect.forEach(
        snapshots.map((snapshot) => {
          const key = tabKey(snapshot.threadId, snapshot.tabId);
          const tab = tabs.get(key);
          if (!tab) {
            const opening = pendingTabs.get(key);
            if (!opening) return;
            closedPendingTabs.add(key);
            if (!opening.promise) return;
            const settled = Promise.withResolvers<void>();
            const timeout = setTimeout(settled.resolve, PAGE_CLOSE_GRACE_MS);
            void opening.promise.finally(settled.resolve).catch(Function.constVoid);
            return settled.promise.finally(() => clearTimeout(timeout));
          }
          void tab.control.close().catch(Function.constVoid);
          if (!tab.desktop || tab.dialog !== null) return;
          const pending = unloadingTabs.get(tab);
          if (pending) return pending;
          tab.closing = true;
          const unloading = unloadDesktopPage(tab);
          unloadingTabs.set(tab, unloading);
          return unloading;
        }),
        (closing) => (closing === undefined ? Effect.void : Effect.promise(() => closing)),
        { concurrency: "unbounded", discard: true },
      ),
    ),
  );

  const dropTab = (tab: ServerTab, closeSession: boolean, reopening = false) => {
    const key = tabKey(tab.threadId, tab.tabId);
    if (tabs.get(key) !== tab) return;
    tabs.delete(key);
    if (closeSession && !reopening) privateSignIns.releaseDetails(tab.tabId);
    tab.closing = true;
    // SCIENT-FORK:START
    tab.activityLifetime.abort();
    // SCIENT-FORK:END
    tab.onViewerActive?.();
    clearAbortedNavigation(tab);
    // A desktop page outlives the connection unless its session closed with it.
    const end = (tab.ended =
      (tab.desktop || reopening) && !closeSession && sessionOpen(tab) ? "reconnect" : "gone");
    for (const viewer of tab.viewers) viewer.push({ _tag: end });
    for (const release of tab.endWaiters) release();
    void tab.control.close().catch(Function.constVoid);
    if (tab.desktop) void tab.desktop.close().catch(Function.constVoid);
    else {
      const page = tab.page;
      // `runBeforeUnload` returns before the page closes, so closing an isolated context
      // must wait for it. A pending dialog would block `beforeunload` from running at all.
      const closed = page.isClosed()
        ? Promise.resolve()
        : new Promise<void>((resolve) => page.once("close", () => resolve()));
      // A renderer that never finishes unloading would outlive its tab, so force it closed.
      const forceClose = setTimeout(
        () => void page.close().catch(Function.constVoid),
        PAGE_CLOSE_GRACE_MS,
      );
      void closed.then(() => clearTimeout(forceClose));
      void page
        // A crashed page never answers `beforeunload`, so that close would not finish.
        .close({ runBeforeUnload: tab.dialog === null && tab.crash === undefined })
        .catch(() => page.close())
        .catch(Function.constVoid);
      if (tab.isolatedContext)
        void closed.then(() => page.context().close()).catch(Function.constVoid);
    }
    // SCIENT-FORK:START — Retire this tab's capture and its private sign-in watcher together.
    if (tab.recording) void retireRecording(tab, tab.recording);
    // SCIENT-FORK:END
    // SCIENT-FORK:START
    if (
      end === "reconnect" &&
      tab.desktop &&
      (tab.downloads.files.length || tab.downloads.copying)
    ) {
      detachedDownloads.set(key, tab.downloads);
      // Detached tabs no longer count toward the live tab limit. Keep at most
      // one server's worth, oldest first, without evicting a tab being restored.
      if (detachedDownloads.size > SERVER_TAB_LIMIT) {
        for (const old of detachedDownloads.keys()) {
          if (pendingTabs.has(old)) continue;
          removeDownloads(old);
          break;
        }
      }
    } else {
      removeDownloads(key);
    }
    // SCIENT-FORK:END
    reportLiveTabs();
    // SCIENT-FORK:START — Scient Browser: a task's signed-in browsing stays in one persistent store.
    // A window that closes leaves the session open: its next page takes the key's server store.
    if (closeSession || !(reopening || (tab.desktop && sessionOpen(tab)))) tabBindings.delete(key);
    // SCIENT-FORK:END
    if (closeSession) {
      runFork(manager.close({ threadId: tab.threadId, tabId: tab.tabId }).pipe(Effect.ignore));
    }
  };

  // SCIENT-FORK:START — Scient Browser: an agent tab the desktop won't take falls back at once.
  const desktopMisses = new DesktopMisses();
  const noteDesktopClaim = (snapshot: PreviewSessionSnapshot) => (attached: boolean) => {
    if (attached) desktopMisses.attached(snapshot.threadId);
    else if (snapshot.automationOwner !== undefined) desktopMisses.missed(snapshot.threadId);
    return attached;
  };
  // SCIENT-FORK:END
  const desktopRenders = (snapshot: PreviewSessionSnapshot) =>
    // SCIENT-FORK: Scient Browser: an agent tab the desktop won't take falls back at once.
    desktopChannel.available &&
    !snapshot.headless &&
    (snapshot.automationOwner === undefined || desktopMisses.shouldWait(snapshot.threadId))
      ? runPromise(
          Effect.gen(function* () {
            const key = { threadId: snapshot.threadId, tabId: snapshot.tabId };
            // A reloaded desktop mounts a thread's tabs again only once an event for it arrives,
            // and a renderer still reloading misses events, so repeat it until the wait ends.
            if (!(yield* desktopChannel.isAttached(key))) {
              yield* manager
                .announce({ threadId: ThreadId.make(key.threadId), tabId: key.tabId })
                .pipe(Effect.ignore, Effect.repeat(Schedule.spaced("1 second")), Effect.forkScoped);
            }
            return yield* desktopChannel.awaitAttached(key, DESKTOP_ATTACH_TIMEOUT);
          }).pipe(Effect.scoped),
          // SCIENT-FORK: Scient Browser: an agent tab the desktop won't take falls back at once.
        ).then(noteDesktopClaim(snapshot))
      : Promise.resolve(false);

  // SCIENT-FORK:START — Scient Browser: a desktop page's pop-up is attached as the tab opened for it.
  const attachDesktopPopup = async (snapshot: PreviewSessionSnapshot, popupId: string) => {
    const key = { threadId: snapshot.threadId, tabId: snapshot.tabId };
    await runPromise(desktopChannel.adoptPopup(key, popupId));
    if (!(await runPromise(desktopChannel.awaitAttached(key, DESKTOP_ATTACH_TIMEOUT))))
      throw new Error("The pop-up closed before it opened.");
    return true;
  };

  /** A pop-up window an automated tab's page opened becomes a tab of the opener's thread and agent. */
  const adoptDesktopPopup = async ({
    opener: key,
    popupId,
    url,
  }: DesktopBrowserChannel.DesktopPopup) => {
    const openerKey = tabKey(key.threadId, key.tabId);
    const opener =
      tabs.get(openerKey) ?? (await pendingTabs.get(openerKey)?.promise?.catch(Function.constVoid));
    // A window no tab knows stays the person's own window, as before.
    if (!opener || opener.closing || signInElsewhere(opener)) return;
    const bound = tabBindingOf(opener);
    await runPromise(
      openTab({
        threadId: opener.threadId,
        ...(/^https?:/i.test(url) ? { url } : {}),
        runtime: "server",
        // Its own window draws it; clients stream it rather than draw another copy.
        headless: true,
        ...(opener.profileId === undefined ? {} : { profileId: opener.profileId }),
        colorScheme: opener.colorScheme,
        openerTabId: opener.tabId,
        reveal: false,
        ...(opener.control.agentId === null ? {} : { automationOwner: opener.control.agentId }),
        // A keyed task's pop-up is its task's too.
        ...(bound === undefined ? {} : { binding: bound }),
        beforePublish: (snapshot) =>
          desktopPopups.set(tabKey(snapshot.threadId, snapshot.tabId), popupId),
      }),
    ).catch((cause: unknown) =>
      runFork(Effect.logWarning("a desktop pop-up could not become a tab", { cause })),
    );
  };
  // SCIENT-FORK:END

  const connectDesktop = async (snapshot: PreviewSessionSnapshot) => {
    const scope = await runPromise(Scope.make());
    try {
      // SCIENT-FORK:START — Track only this connection's CDP input.
      const activity = new BrowserActivity();
      const endpoint = await runPromise(
        desktopChannel
          .endpoint({ threadId: snapshot.threadId, tabId: snapshot.tabId }, activity)
          .pipe(Scope.provide(scope)),
      );
      // SCIENT-FORK:END
      const connected = await contexts.connectDesktopPage(endpoint);
      return {
        page: connected.page,
        // SCIENT-FORK:START
        activity,
        // SCIENT-FORK:END
        close: async () => {
          await connected.browser.close().catch(Function.constVoid);
          await runPromise(Scope.close(scope, Exit.void));
        },
      };
    } catch (cause) {
      await runPromise(Scope.close(scope, Exit.void));
      throw cause;
    }
  };

  interface SetupDeadline {
    readonly start: () => void;
    readonly stalled: Promise<never>;
    readonly abandon: boolean;
  }

  const createTab = async (
    snapshot: PreviewSessionSnapshot,
    crashedUrl?: string,
    // SCIENT-FORK:START — Scient Browser: the server loads an agent's first page itself.
    firstUrl?: string,
    deadline?: SetupDeadline,
    // SCIENT-FORK:END
  ): Promise<ServerTab> => {
    // SCIENT-FORK:START — Scient Accounts: a tab set up across a Clear is made again after it.
    const profileKey = snapshot.profileId ?? "default";
    for (let attempt = 0; ; attempt++) {
      const epoch = rolloverEpochs.get(profileKey) ?? 0;
      // SCIENT-FORK:END
      const opened: Array<() => Promise<void>> = [];
      try {
        // SCIENT-FORK
        return await setUpTab(snapshot, opened, crashedUrl, epoch, firstUrl, deadline);
      } catch (cause) {
        // An unpublished tab is in no list, so nothing else would ever close it.
        for (const close of opened.reverse()) await close().catch(Function.constVoid);
        // SCIENT-FORK:START — Scient Accounts: a tab set up across a Clear is made again after it.
        if (isRolledOver(cause) && attempt < 3) {
          await rollovers.get(profileKey);
          continue;
        }
        // SCIENT-FORK:END
        throw cause;
      }
    }
  };

  const setUpTab = async (
    snapshot: PreviewSessionSnapshot,
    opened: Array<() => Promise<void>>,
    crashedUrl: string | undefined,
    /** The profile's rollover count when this began: a Clear since means it is made again. */
    epoch = 0,
    // SCIENT-FORK:START — Scient Browser: the server loads an agent's first page itself.
    /**
     * An agent's first page, which the server loads once its page is attached. A desktop tab
     * that loaded it on its own would save a download before the server could take it.
     */
    firstUrl?: string,
    // SCIENT-FORK:END
    deadline?: SetupDeadline,
  ): Promise<ServerTab> => {
    const adopted = adoptedPages.get(tabKey(snapshot.threadId, snapshot.tabId));
    adoptedPages.delete(tabKey(snapshot.threadId, snapshot.tabId));
    // SCIENT-FORK:START — Scient Browser: a desktop page's pop-up is attached as this tab.
    const popupId = desktopPopups.get(tabKey(snapshot.threadId, snapshot.tabId));
    desktopPopups.delete(tabKey(snapshot.threadId, snapshot.tabId));
    // Its window is this tab's from here: a setup that fails, attached or not, closes it too.
    // The snapshot remains headless so ordinary windows never mount this private tab.
    const trial =
      isHujiTrial(snapshot.threadId, snapshot.profileId) && !adopted && popupId === undefined;
    const operation = trial && operationHost();
    if (popupId !== undefined || operation)
      opened.push(() =>
        runPromise(
          desktopChannel.closeWindow({ threadId: snapshot.threadId, tabId: snapshot.tabId }),
        ),
      );
    if (operation) {
      const key = { threadId: snapshot.threadId, tabId: snapshot.tabId };
      await runPromise(operation(key));
      if (!(await runPromise(desktopChannel.awaitAttached(key, DESKTOP_ATTACH_TIMEOUT))))
        throw new Error("The isolated university browser did not open.");
    }
    const desktop =
      adopted === undefined &&
      (operation ||
        (popupId === undefined
          ? await desktopRenders(snapshot)
          : await attachDesktopPopup(snapshot, popupId)))
        ? await connectDesktop(snapshot)
        : null;
    // SCIENT-FORK:END
    if (desktop) opened.push(desktop.close);
    if (desktop) deadline?.start();
    const answered = <A>(step: Promise<A>) =>
      deadline?.abandon ? Promise.race([step, deadline.stalled]) : step;
    // Attaching over CDP emulates a light scheme; a tab on System follows the desktop's.
    if (desktop) await answered(desktop.page.emulateMedia({ colorScheme: null }));
    // Otherwise a desktop that attaches late, or has no channel to draw it, shows its own page.
    if (!desktop) {
      await runPromise(
        manager
          .markHeadless({ threadId: ThreadId.make(snapshot.threadId), tabId: snapshot.tabId })
          .pipe(Effect.ignore),
      );
    }
    const isolatedContext =
      adopted === undefined &&
      desktop === null &&
      ((snapshot.automationOwner !== undefined && snapshot.profileId === undefined) ||
        snapshot.profileId === INCOGNITO_BROWSER_PROFILE_ID);
    // SCIENT-FORK:START — Scient Accounts: during a Clear's rollover, a new page waits for it.
    if (adopted === undefined && desktop === null && !isolatedContext)
      await rollovers.get(snapshot.profileId ?? "default");
    // SCIENT-FORK:END
    // SCIENT-FORK:START — Scient Browser: a keyed tab without a window is made only in its store.
    const bound = desktop ? undefined : tabBindings.get(tabKey(snapshot.threadId, snapshot.tabId));
    const context =
      isolatedSignIns.get(snapshot.threadId) ??
      adopted?.page.context() ??
      desktop?.page.context() ??
      (bound
        ? await contexts.boundContext(bound.binding)
        : await contexts.contextFor(
            snapshot.profileId ?? "default",
            isolatedContext ? tabKey(snapshot.threadId, snapshot.tabId) : undefined,
          ));
    // A keyed tab's popup is in its opener's context: still the bound data, or nothing is made.
    if (bound && adopted) {
      await contexts.checkBinding(bound.binding);
      if (contexts.profileOf(context) !== bound.binding.profileId)
        throw persistentBindingRefused("otherStore", bound.binding.profileId);
    }
    // SCIENT-FORK:END
    if (isolatedContext) opened.push(() => context.close());
    if (adopted?.page.isClosed()) throw new Error("The popup closed before it opened.");
    // SCIENT-FORK:START — Scient Accounts: no page is made in a profile held meanwhile (6o).
    refuseHeldContext(context);
    // SCIENT-FORK:END
    const page = adopted?.page ?? desktop?.page ?? (await context.newPage());
    if (!desktop) opened.push(() => page.close());
    if (!desktop) await contextsProvider.grantPreviewPermissions(context, page);
    const cdp = await answered(context.newCDPSession(page));
    // SCIENT-FORK:START — Scient Browser: request details for agents studying a site.
    ServerBrowserPage.watchPage(page, cdp);
    await answered(networkStudyOf(page).watch(cdp));
    // SCIENT-FORK:END
    // Tried on Linux only. A page that does not draw again after a stop is lost to everyone.
    const setPainting = desktop || host.platform !== "linux" ? undefined : await pagePainting(page);
    page.setDefaultTimeout(NAVIGATION_TIMEOUT_MS);
    page.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
    const control = new SessionControl(
      snapshot.automationOwner ?? null,
      () => ServerBrowserPage.invalidateRefs(page),
      (run, agent, leavesPage, expired) => whilePainting(tab, run, agent, leavesPage, expired), // SCIENT-FORK
    );
    let pendingFileChooserOffer = Promise.resolve();
    const tab: ServerTab = {
      threadId: ThreadId.make(snapshot.threadId),
      tabId: snapshot.tabId,
      page,
      cdp,
      frameSessions: new Map(),
      copyReads: Promise.resolve(),
      copyKeyedUntil: 0,
      createdAt: Date.now(),
      usedAt: Date.now(),
      viewers: new Set(),
      onViewerActive: null,
      consoleEntries: [],
      networkEntries: [],
      earlierRequests: [],
      actionTimeline: [],
      control,
      // SCIENT-FORK:START
      human: new HumanControl(control),
      privateSignIn: () =>
        isolatedSignIns.has(snapshot.threadId) || privateSignIns.protected(snapshot.tabId),
      // A reattached desktop page can still hold the private document and its history.
      guestDocument: desktop !== null && guestTabs.has(snapshot.tabId),
      guestHistory: desktop !== null && guestTabs.has(snapshot.tabId),
      wake: null,
      activityLifetime: new AbortController(),
      temporaryViewer: null,
      guardInput: Function.constVoid,
      inputDeadline: undefined,
      // SCIENT-FORK:END
      agentOperating: false,
      fileChooserIntercepted: false,
      onFileChooser: (chooser) => {
        pendingFileChooserOffer = pendingFileChooserOffer
          .then(() => offerFileChooser(tab, chooser))
          .catch(Function.constVoid);
      },
      isolatedContext,
      desktop: desktop === null ? null : { close: desktop.close },
      desktopMissed: adopted?.desktopMissed ?? (desktopChannel.available && desktop === null),
      profileId: snapshot.profileId,
      // SCIENT-FORK:START — Scient Browser: a desktop page's pop-up keeps its own window.
      openerTabId:
        adopted?.openerTabId ?? (popupId === undefined ? undefined : snapshot.openerTabId),
      // SCIENT-FORK:END
      // SCIENT-FORK
      downloads: detachedDownloads.get(tabKey(snapshot.threadId, snapshot.tabId)) ?? {
        files: [],
        copying: 0,
      },
      fileChooser: null,
      dialog: null,
      authWaiters: new Set(),
      setting: snapshot.viewport ?? FILL_PREVIEW_VIEWPORT,
      desktopSetting: snapshot.viewport ?? FILL_PREVIEW_VIEWPORT,
      colorScheme: "system",
      zoomFactor: 1,
      announcedSize: null,
      desktopViewport: null,
      desktopViewportRead: Promise.resolve(null),
      desktopViewportNext: null,
      desktopViewportStale: true,
      desktopViewportChanges: 0,
      desktopViewportMeasuredChanges: -1,
      desktopResize: Promise.withResolvers<void>(),
      desktopResizeUndrawn: false,
      loading: false,
      loadError: undefined,
      // The page a crash left behind is blank; the session still names what crashed.
      crash:
        !desktop && !adopted && snapshot.navStatus._tag === "LoadFailed"
          ? {
              url: snapshot.navStatus.url,
              code: snapshot.navStatus.code,
              description: snapshot.navStatus.description,
            }
          : undefined,
      crashedUrl,
      closing: false,
      ended: null,
      endWaiters: new Set(),
      recording: null,
      pendingRecordingStarts: 0,
      initialNavigation: null,
      pendingInitialRequestUrl: null,
      navigationGeneration: 0,
      // SCIENT-FORK:START — Scient Browser: Back can return a tab to its empty page.
      leftBlank: false,
      // SCIENT-FORK:END
      stoppedGeneration: null,
      titleWatch: null,
      lastReport: null,
      abortedNavigation: null,
      // SCIENT-FORK:START — Scient Browser: an action that starts a download returns the file.
      actionDownloads: new ActionDownloads(),
      settledGeneration: 0,
      // SCIENT-FORK:END
      captureLock: Promise.resolve(),
      capturing: 0,
      setPainting,
      painting: true,
      neededAt: Date.now(),
      working: 0,
      caughtUp: Promise.resolve(),
    };
    if (!desktop)
      cdp.on("Fetch.authRequired", (event) =>
        requestAuth(tab, event.requestId, event.authChallenge),
      );
    // Desktop tabs keep the desktop shell's own handling of HTTP auth.
    await answered(installPdfDocumentNavigation(cdp, { handleAuthRequests: !desktop }));
    // The desktop's page is already a normal browser. A popup's first request
    // precedes this override, so its Sec-CH-UA brands still name HeadlessChrome.
    if (!desktop) await contextsProvider.presentAsChrome(cdp, host);
    if (!desktop) await recordCopies(cdp);
    // SCIENT-FORK:START — Desktop receives native input. Streamed presses are already
    // attributed by the viewer's control lease and only need the page's edit state.
    opened.push(async () => tab.activityLifetime.abort());
    await (desktop?.activity ?? new BrowserActivity()).watch(
      page,
      cdp,
      tab.human,
      tab.activityLifetime.signal,
      {
        assertWritable: () => tab.guardInput(),
        acceptsInput: () => desktop !== null && tab.control.controller === null,
        onInterrupt: () => broadcastControl(tab),
        action: () => tab.guardInput,
        deadline: () => tab.inputDeadline,
        acts: () => tab.agentOperating,
      },
    );
    // SCIENT-FORK:END
    cdp.on("Runtime.bindingCalled", ({ name, executionContextId }) => {
      if (name === TITLE_BINDING) return titleChanged(tab, executionContextId);
    });
    if (!desktop) {
      await page.setViewportSize(fixedViewportSize(tab.setting) ?? UNATTACHED_FILL_VIEWPORT);
    }
    await answered(applyRendering(tab, snapshot));
    if (desktop) {
      // The desktop resizes and zooms its webview itself; viewers map input with the new size.
      const remeasure = () => {
        tab.desktopViewportStale = true;
        tab.desktopViewportChanges += 1;
        if (tab.viewers.size > 0) return broadcastViewport(tab).catch(Function.constVoid);
        // Recording frames scale the cursor by this width, so keep it current mid-recording.
        if (tab.recording) return layoutSize(tab).catch(Function.constVoid);
      };
      cdp.on("Page.frameResized", () => {
        const drawn = tab.desktopResize;
        tab.desktopResize = Promise.withResolvers();
        drawn.resolve();
        return remeasure();
      });
      // A read a navigation broke has a fresh page to measure.
      cdp.on("Page.loadEventFired", remeasure);
      // Closing a dialog resizes nothing, and the host can close it without us.
      cdp.on("Page.javascriptDialogClosed", () => {
        const shown = tab.dialog !== null;
        tab.dialog = null;
        // A viewer keeps showing the dialog until it hears the dialog is gone.
        if (shown) broadcastControl(tab);
        return remeasure();
      });
      await answered(cdp.send("Page.enable"));
    }
    // SCIENT-FORK:START — guest input can appear in both console messages and exceptions.
    const keptPrivate = () => tab.guestDocument || tab.privateSignIn?.() === true;
    // SCIENT-FORK:END
    const recordConsole = (message: ConsoleMessage) => {
      if (keptPrivate()) return; // SCIENT-FORK
      pushBounded(tab.consoleEntries, {
        level: message.type(),
        text: ServerBrowserPage.consoleText(message).slice(0, 2_000),
        timestamp: new Date(message.timestamp()).toISOString(),
      });
    };
    const recordPageError = (error: Error) => {
      if (keptPrivate()) return; // SCIENT-FORK
      pushBounded(tab.consoleEntries, {
        level: "error",
        text: `Uncaught ${String(error)}`.slice(0, 2_000),
        timestamp: new Date().toISOString(),
        source: "exception",
      });
    };
    // Desktop pages and popups log before the server listens. Playwright keeps those messages;
    // listening as soon as each list arrives neither misses nor repeats one.
    if (desktop || adopted)
      for (const message of await answered(page.consoleMessages({ filter: "all" })))
        recordConsole(message);
    page.on("console", recordConsole);
    // Playwright reports what a page throws and never catches here, not as a console message.
    if (desktop || adopted)
      for (const error of await answered(page.pageErrors({ filter: "all" })))
        recordPageError(error);
    page.on("pageerror", recordPageError);
    // Playwright's `request.frame()` throws for a request issued before its frame exists, and a
    // throw from a page listener is uncaught, so such a request is not a main-frame navigation.
    const isMainFrameNavigation = (request: {
      isNavigationRequest(): boolean;
      frame(): unknown;
    }) => {
      try {
        return request.isNavigationRequest() && request.frame() === page.mainFrame();
      } catch {
        return false;
      }
    };
    // Chromium aborts an app link's request and keeps the page, so it is no navigation.
    const isMainNavigation = (request: {
      isNavigationRequest(): boolean;
      url(): string;
      frame(): unknown;
    }) => appLinkUrl(request.url()) === null && isMainFrameNavigation(request);
    const navigationGenerations = new WeakMap<object, number>();
    // SCIENT-FORK:START — Requests a private sign-in made, kept out of what agents read later. A
    // code typed over a link can still be sent after the link ends, from the same document.
    const privateRequests = new WeakSet<object>();
    // SCIENT-FORK:END
    page.on("request", (request) => {
      // SCIENT-FORK:START — Scient Browser: request details for agents studying a site. One made
      // during a private sign-in can hold the code its visitor typed, so it is never recorded.
      const earlier = request.redirectedFrom?.();
      if (keptPrivate() || (earlier && privateRequests.has(earlier))) privateRequests.add(request);
      else networkStudyOf(page).onRequest(request);
      // SCIENT-FORK:END
      if (appLinkUrl(request.url()) !== null && isMainFrameNavigation(request)) {
        // A redirect into an app link ends the navigation that led there.
        const redirectedFrom = request.redirectedFrom();
        const generation = redirectedFrom && navigationGenerations.get(redirectedFrom);
        if (generation) settleAbortedNavigation(tab, generation, request.url(), undefined);
        return;
      }
      if (!isMainNavigation(request)) return;
      // Playwright can deliver the first request after Stop has already settled its navigation.
      const stoppedInitialRequest =
        request.url() === tab.pendingInitialRequestUrl &&
        tab.stoppedGeneration === tab.navigationGeneration;
      tab.pendingInitialRequestUrl = null;
      navigationGenerations.set(request, ++tab.navigationGeneration);
      clearAbortedNavigation(tab);
      // A new navigation abandons a pending sign-in; release its paused request.
      if (tab.dialog?.type === "auth") {
        void tab.dialog.dismiss().catch(Function.constVoid);
        tab.dialog = null;
        broadcastControl(tab);
      }
      tab.loading = true;
      tab.loadError = undefined;
      tab.crash = undefined;
      tab.crashedUrl = undefined;
      if (stoppedInitialRequest) {
        tab.stoppedGeneration = tab.navigationGeneration;
        settleStoppedNavigation(tab, tab.navigationGeneration);
        return;
      }
      report(tab, {
        _tag: "Loading",
        url: ServerBrowserPage.withoutDataPayload(request.url()).slice(0, 2048),
        title: "",
      });
    });
    page.on("load", () => {
      tab.pendingInitialRequestUrl = null;
      tab.loading = false;
      void reportLoaded(tab);
    });
    // frameNavigated is cross-document only; a select's handle dies with its document.
    cdp.on("Page.frameNavigated", ({ frame }) => {
      // SCIENT-FORK: a page is there, whoever loaded it. Chromium's error page isn't one.
      if (!frame.parentId && !frame.unreachableUrl) tab.wake = null;
      // SCIENT-FORK:START — Left, the guest's page is never one Back returns to, for anyone.
      if (!frame.parentId && tab.guestDocument) {
        tab.guestDocument = false;
        guestTabs.delete(tab.tabId);
        void forgetGuestHistory(tab).catch(Function.constVoid);
      }
      // SCIENT-FORK:END
      if (!frame.parentId) for (const viewer of tab.viewers) withdrawSelectMenu(viewer);
    });
    page.on("framenavigated", (frame) => {
      const open = tab.fileChooser;
      if (open) {
        void isFileChooserCurrent(open.chooser).then((current) => {
          if (!current && tab.fileChooser?.chooser === open.chooser) closeFileChooser(tab);
        });
      }
      // SCIENT-FORK:START — Scient Browser: Back can leave a page that's still loading.
      if (frame === page.mainFrame() && page.url() === "about:blank") {
        if (tab.navigationGeneration > 0) {
          tab.loading = false;
          tab.leftBlank = true;
          // A page Back cancelled is no download to wait for; the empty page stays empty.
          clearAbortedNavigation(tab);
        }
      }
      // SCIENT-FORK:END
      // Same-document navigations (SPA routes) fire no load event.
      if (frame === page.mainFrame() && !tab.loading) void reportLoaded(tab);
      if (!desktop) void recordFrameCopies(tab, frame);
      // SCIENT-FORK:START — Scient Browser: a committed page is no download.
      if (frame === page.mainFrame()) settleNavigation(tab, tab.navigationGeneration);
      // SCIENT-FORK:END
    });
    // An adopted popup's frames may have loaded before the tab listened.
    if (adopted) for (const frame of page.frames()) void recordFrameCopies(tab, frame);
    page.on("requestfailed", (request) => {
      // SCIENT-FORK:START — Scient Browser: request details for agents studying a site.
      networkStudyOf(page).onFailed(request);
      // SCIENT-FORK:END
      const errorText = request.failure()?.errorText ?? "";
      // SCIENT-FORK
      if (!privateRequests.has(request))
        pushBounded(tab.networkEntries, {
          url: ServerBrowserPage.withoutDataPayload(request.url()),
          method: request.method(),
          status: null,
          failed: true,
          errorText,
          timestamp: new Date().toISOString(),
        });
      if (!isMainNavigation(request)) return;
      // Newer navigations own status; untracked initial popup requests yield to any tracked navigation.
      const generation = navigationGenerations.get(request) ?? 0;
      if (generation !== tab.navigationGeneration) return;
      // An aborted navigation is usually a download; its `download` event settles the status.
      if (errorText.includes("ERR_ABORTED")) {
        if (tab.stoppedGeneration === generation) {
          settleStoppedNavigation(tab, generation);
          return;
        }
        const url = request.url();
        const navigationGeneration = tab.navigationGeneration;
        clearAbortedNavigation(tab);
        tab.abortedNavigation = {
          url,
          generation: navigationGeneration,
          timer: setTimeout(() => {
            if (tab.abortedNavigation?.generation !== navigationGeneration) return;
            tab.abortedNavigation = null;
            if (!tab.closing) settleAbortedNavigation(tab, navigationGeneration, url, undefined);
          }, ABORTED_NAVIGATION_DOWNLOAD_WAIT_MS),
        };
        return;
      }
      tab.loading = false;
      const { code, description } = ServerBrowserPage.parseNetError(errorText);
      const url = ServerBrowserPage.withoutDataPayload(request.url()).slice(0, 2048);
      tab.loadError = { url, code, description };
      report(tab, { _tag: "LoadFailed", url, title: "", code, description });
      // SCIENT-FORK
      settleNavigation(tab, generation);
    });
    page.on("response", (response) => {
      // SCIENT-FORK:START — Scient Browser: request details for agents studying a site.
      if (privateRequests.has(response.request())) return;
      networkStudyOf(page).onResponse(response);
      // SCIENT-FORK:END
      // SCIENT-FORK:START — Scient Browser: a navigation's download has its response's type.
      if (response.request().isNavigationRequest())
        tab.actionDownloads.noteNavigationResponse(
          response.url(),
          response.headers()["content-type"],
        );
      // SCIENT-FORK:END
      pushBounded(tab.networkEntries, {
        url: ServerBrowserPage.withoutDataPayload(response.url()),
        method: response.request().method(),
        status: response.status(),
        failed: false,
        timestamp: new Date().toISOString(),
      });
    });
    page.on("dialog", (dialog) => {
      // Closing is already decided, so an unsaved-changes guard must not keep the page open.
      if (tab.closing && dialog.type() === "beforeunload") {
        void dialog.accept().catch(Function.constVoid);
        return;
      }
      if (tab.dialog?.type === "auth") void tab.dialog.dismiss().catch(Function.constVoid);
      tab.dialog = {
        dialogId: NodeCrypto.randomUUID(),
        type: dialog.type(),
        message: dialog.message(),
        defaultValue: dialog.defaultValue(),
        accept: (input) => dialog.accept(input.promptText),
        dismiss: () => dialog.dismiss(),
      };
      broadcastControl(tab);
    });
    // SCIENT-FORK: A sign-in from another device can never save a download or create another tab.
    page.on("download", (download) =>
      signInElsewhere(tab)
        ? void download.cancel().catch(Function.constVoid)
        : void saveDownload(tab, download),
    );
    updateFileChooserInterception(tab);
    // Popups become tabs and keep `window.opener`, so sign-in popups can report back.
    page.on("popup", (popup) => void adoptPopup(tab, popup));
    const key = tabKey(tab.threadId, tab.tabId);
    if (closedPendingTabs.delete(key)) {
      if (desktop) {
        tab.closing = true;
        await unloadDesktopPage(tab).catch(Function.constVoid);
      }
      await control.close().catch(Function.constVoid);
      throw new ServerBrowserTabNotFoundError({ threadId: tab.threadId, tabId: tab.tabId });
    }
    // SCIENT-FORK:START — Scient Accounts: a page made, or a popup adopted, in a profile held
    // meanwhile is never published there (rounds 6n, 6o).
    try {
      refuseHeldContext(page.context());
      // Stop during setup leaves no tab and sends no initial navigation.
      pendingTabs.get(key)?.checkOpen?.();
    } catch (cause) {
      await control.close().catch(Function.constVoid);
      throw cause;
    }
    // SCIENT-FORK:END
    // SCIENT-FORK:START — Scient Accounts: never published on the data a Clear just replaced.
    if (
      adopted === undefined &&
      desktop === null &&
      !isolatedContext &&
      (rolloverEpochs.get(snapshot.profileId ?? "default") ?? 0) !== epoch
    ) {
      await control.close().catch(Function.constVoid);
      throw new RolledOver();
    }
    // SCIENT-FORK:END
    page.on("close", () => dropTab(tab, true));
    page.on("crash", () =>
      trial || isolatedSignIns.has(tab.threadId) ? dropTab(tab, true) : reopenCrashedTab(tab),
    );
    // SCIENT-FORK: a pop-up's window closes with its session from here on.
    if (popupId !== undefined || operation) popupWindows.add(key);
    tabs.set(key, tab);
    detachedDownloads.delete(key); // SCIENT-FORK: the live tab owns the list again.
    reportLiveTabs();
    // Desktop pages and popups navigate on their own and can finish loading before these listeners attach.
    if (desktop || adopted) {
      // A page that never finishes loading fires no load event, so report what already committed.
      void reportLoaded(tab);
      void page.waitForLoadState("load").then(() => reportLoaded(tab), Function.constVoid);
    }
    // Existing desktop and popup PDFs can start loading before interception attaches.
    // SCIENT-FORK:START — Scient Browser: the server loads an agent's first page itself.
    const firstNavigation =
      firstUrl ??
      (snapshot.navStatus._tag === "Loading" &&
      ((!adopted && !desktop) || operation || isPdfAssetUrl(snapshot.navStatus.url))
        ? snapshot.navStatus.url
        : undefined);
    const loadFirst = (firstNavigation: string) => {
      tab.loading = true;
      const initialUrl = URL.parse(firstNavigation);
      if (initialUrl) initialUrl.hash = "";
      tab.pendingInitialRequestUrl = initialUrl?.href ?? null;
      const options = { waitUntil: "commit", timeout: NAVIGATION_TIMEOUT_MS } as const;
      const url = firstNavigation;
      // SCIENT-FORK:END
      tab.initialNavigation = settleOnAuth(tab, () =>
        ((desktop || adopted) && page.url() === url
          ? page.reload(options)
          : ServerBrowserPage.goTo(page, url, NAVIGATION_TIMEOUT_MS)
        ).catch((cause: unknown) => {
          throw ServerBrowserPage.toOperationError(cause, NAVIGATION_TIMEOUT_MS);
        }),
      );

      if (tab.control.agentId !== null) tab.control.track(tab.initialNavigation);
      else void tab.initialNavigation.catch(Function.constVoid);
      return tab.initialNavigation;
    };
    // SCIENT-FORK:START — Scient Browser: a restart keeps each conversation's tabs. The window
    // that draws one loads its address. Without a window, the first to use the tab does.
    if (firstNavigation !== undefined) void loadFirst(firstNavigation);
    else if (snapshot.asleep && snapshot.navStatus._tag === "Success") {
      const { url } = snapshot.navStatus;
      const load = async () => {
        if (desktop)
          return page.waitForURL(({ href }) => href !== "about:blank", {
            waitUntil: "domcontentloaded",
          });
        await loadFirst(url);
        const loaded = page.waitForLoadState("domcontentloaded");
        return ServerBrowserPage.orDialog(page, loaded, Function.constVoid);
      };
      let waking: Promise<unknown> | undefined;
      // One that failed is tried again by the next request.
      tab.wake = () => (waking ??= load().finally(() => (waking = undefined)));
    }
    // SCIENT-FORK:END
    return tab;
  };

  const downloadsRoot = NodePath.join(config.stateDir, "server-browser", "downloads");
  // Saved downloads are indexed in memory, so an earlier run's files can never be opened again.
  yield* Effect.tryPromise({
    try: () => NodeFSP.rm(downloadsRoot, { recursive: true, force: true }),
    catch: (cause) => new ServerBrowserDownloadsCleanupError({ cause }),
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("server preview could not clear earlier downloads", { cause }),
    ),
  );
  // Tab ids are opaque server strings; hashing keeps them out of the path.
  // SCIENT-FORK:START — a detached tab can close with no live Playwright page.
  const downloadDir = (key: string) =>
    NodePath.join(downloadsRoot, NodeCrypto.createHash("sha256").update(key).digest("hex"));
  const removeDownloads = (key: string) => {
    detachedDownloads.delete(key);
    void NodeFSP.rm(downloadDir(key), { recursive: true, force: true }).catch(Function.constVoid);
  };
  // SCIENT-FORK:END

  const clearAbortedNavigation = (tab: ServerTab) => {
    if (tab.abortedNavigation !== null) clearTimeout(tab.abortedNavigation.timer);
    tab.abortedNavigation = null;
  };

  // SCIENT-FORK:START — Scient Browser: an action waits while its navigation may still download.
  const settleNavigation = (tab: ServerTab, generation: number) => {
    tab.settledGeneration = Math.max(tab.settledGeneration, generation);
    tab.actionDownloads.wake();
  };
  // SCIENT-FORK:END

  const settleStoppedNavigation = (tab: ServerTab, generation: number) => {
    // SCIENT-FORK
    settleNavigation(tab, generation);
    if (tab.navigationGeneration !== generation || !tab.loading) return;
    clearAbortedNavigation(tab);
    tab.loading = false;
    if (tab.page.url() === "about:blank") report(tab, { _tag: "Idle" });
    else void reportLoaded(tab);
  };

  const settleAbortedNavigation = (
    tab: ServerTab,
    generation: number,
    url: string,
    offered: { readonly id: string; readonly fileName: string } | undefined,
  ) => {
    // SCIENT-FORK
    settleNavigation(tab, generation);
    if (tab.navigationGeneration !== generation) return;
    tab.loading = false;
    if (tab.page.url() !== "about:blank") {
      void reportLoaded(tab);
      return;
    }
    report(tab, {
      _tag: "LoadFailed",
      url: ServerBrowserPage.withoutDataPayload(url).slice(0, 2048),
      title: "",
      code: -3,
      description: "ERR_ABORTED",
      ...(offered === undefined ? {} : { download: offered }),
    });
  };

  const saveDownload = async (tab: ServerTab, download: Download) => {
    const id = NodeCrypto.randomUUID();
    // Clients and asset previews pick a viewer from the path's extension.
    const extension = NodePath.extname(download.suggestedFilename()).toLowerCase();
    // SCIENT-FORK: Only a live tab or the same store in transit can accept a late copy.
    const key = tabKey(tab.threadId, tab.tabId);
    const directory = downloadDir(key);
    const retained = () =>
      !tab.closing ||
      (tab.ended === "reconnect" &&
        (detachedDownloads.get(key) ?? tabs.get(key)?.downloads) === tab.downloads);
    const path = NodePath.join(
      directory,
      /^\.[a-z0-9]{1,10}$/.test(extension) ? `${id}${extension}` : id,
    );
    const navigation =
      download.url() === tab.abortedNavigation?.url ? tab.abortedNavigation.generation : null;
    if (navigation !== null) clearAbortedNavigation(tab);
    let offered: { readonly id: string; readonly fileName: string } | undefined;
    // SCIENT-FORK:START — Scient Browser: an action that starts a download returns the file.
    const fileName = download.suggestedFilename().slice(0, 255) || "download";
    const url = ServerBrowserPage.withoutDataPayload(download.url()).slice(0, 2048);
    const started = tab.actionDownloads.begin({ url, fileName }, download.url(), {
      navigation,
      personAt: tab.human.lastInputAt,
    });
    // SCIENT-FORK:END
    // SCIENT-FORK:START — Scient analytics: how the download ended.
    // Unrelated to the file's id. This pair can be counted even if the tab closes first.
    const downloadRef = NodeCrypto.randomBytes(8).toString("hex");
    tabNotes.note({ type: "download-started", tabId: tab.tabId, downloadRef });
    let ended: BrowserDownloadOutcome = "failed";
    let endedBytes: number | undefined;
    // SCIENT-FORK:END
    tab.downloads.copying++;
    try {
      if (await download.failure()) return;
      if (!retained()) {
        ended = "discarded";
        return;
      }
      await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
      // mkdir leaves the mode of a folder that already exists, such as one an older build made.
      await NodeFSP.chmod(directory, 0o700);
      await download.saveAs(path);
      // saveAs copies with the process umask; a download should stay readable by its owner only.
      await NodeFSP.chmod(path, 0o600);
      const { size } = await NodeFSP.stat(path);
      // SCIENT-FORK:START — Scient analytics: how the download ended.
      endedBytes = size;
      // SCIENT-FORK:END
      if (!retained() || size > DOWNLOAD_MAX_BYTES) {
        // SCIENT-FORK:START — Scient analytics: how the download ended.
        ended = !retained() ? "discarded" : "too_large";
        // SCIENT-FORK:END
        await NodeFSP.rm(path, { force: true });
        return;
      }
      // SCIENT-FORK:START — Scient Browser: an action that starts a download returns the file.
      const saved: ServerDownload = {
        id,
        fileName,
        path,
        sizeBytes: size,
        url,
        completedAt: new Date().toISOString(),
        mimeType: started.mimeType,
      };
      const { files } = tab.downloads;
      files.push(saved);
      started.saved(saved);
      // SCIENT-FORK:END
      // SCIENT-FORK:START — Scient analytics: how the download ended.
      ended = "saved";
      // SCIENT-FORK:END
      for (const evicted of files.splice(0, files.length - DOWNLOAD_LIMIT)) {
        await NodeFSP.rm(evicted.path, { force: true }).catch(Function.constVoid);
      }
      offered = { id, fileName: saved.fileName };
      const shownInTab =
        navigation === tab.navigationGeneration && tab.page.url() === "about:blank";
      if (shownInTab) return;
      const controller = [...tab.viewers].find((viewer) => viewer.id === tab.control.controller);
      controller?.push({
        _tag: "download",
        id,
        fileName: saved.fileName,
        sizeBytes: saved.sizeBytes,
      });
    } catch (cause) {
      await NodeFSP.rm(path, { force: true }).catch(Function.constVoid);
      runFork(Effect.logWarning("server preview download failed", { cause }));
    } finally {
      // SCIENT-FORK:START — Scient analytics: how the download ended.
      tab.downloads.copying--;
      tabNotes.note({
        type: "download",
        downloadRef,
        tabId: tab.tabId,
        url: download.url(),
        pageUrl: tab.page.url(),
        outcome: ended,
        ...(endedBytes === undefined ? {} : { sizeBytes: endedBytes }),
      });
      // SCIENT-FORK:END
      // SCIENT-FORK
      started.failed();
      if (navigation !== null && !tab.closing) {
        settleAbortedNavigation(tab, navigation, download.url(), offered);
      }
      // saveAs copies the artifact; cached profile contexts otherwise retain the original.
      await download.delete().catch(Function.constVoid);
    }
  };

  const fileChooserMessage = (tab: ServerTab): ServerBrowserViewerOutput | null =>
    tab.fileChooser
      ? {
          _tag: "fileChooser",
          id: tab.fileChooser.id,
          multiple: tab.fileChooser.chooser.isMultiple(),
          accept: tab.fileChooser.accept,
        }
      : null;

  // Not isConnected: upload helpers often click an input never added to the page. The handle's
  // context is destroyed with its document, so a replaced document rejects.
  const isFileChooserCurrent = (chooser: FileChooser) =>
    chooser
      .element()
      .evaluate(
        (element: { ownerDocument: unknown }) =>
          element.ownerDocument === (globalThis as unknown as { document: unknown }).document,
      )
      .catch(() => false);

  const offerFileChooser = async (tab: ServerTab, chooser: FileChooser) => {
    const previous = tab.fileChooser;
    const accept =
      (await chooser
        .element()
        .getAttribute("accept")
        .catch(() => null)) ?? "";
    if (!(await isFileChooserCurrent(chooser))) return;
    if (previous) closeFileChooser(tab);
    tab.fileChooser = {
      id: NodeCrypto.randomUUID(),
      chooser,
      accept: accept.slice(0, 1024),
      offeredTo: null,
    };
    pushFileChooser(tab);
  };

  const pushFileChooser = (tab: ServerTab) => {
    const open = tab.fileChooser;
    const controller = [...tab.viewers].find((viewer) => viewer.id === tab.control.controller);
    if (!open || !controller) return;
    if (open.offeredTo !== controller.id) {
      tab.fileChooser = { ...open, id: NodeCrypto.randomUUID(), offeredTo: controller.id };
      if (open.offeredTo !== null)
        for (const viewer of tab.viewers) viewer.push({ _tag: "fileChooserClosed", id: open.id });
    }
    const message = fileChooserMessage(tab);
    if (message) controller.push(message);
  };

  const closeFileChooser = (tab: ServerTab) => {
    const open = tab.fileChooser;
    if (!open) return;
    tab.fileChooser = null;
    for (const viewer of tab.viewers) viewer.push({ _tag: "fileChooserClosed", id: open.id });
  };

  const setChooserFiles = async (
    input: Parameters<ServerBrowser["Service"]["answerFileChooser"]>[0],
  ) => {
    const tab = tabs.get(tabKey(input.threadId, input.tabId));
    const open = tab?.fileChooser;
    if (
      !tab ||
      !open ||
      open.id !== input.chooserId ||
      open.offeredTo === null ||
      open.offeredTo !== tab.control.controller
    )
      return false;
    if (input.files.length > 0) {
      await open.chooser.setFiles(
        open.chooser.isMultiple() ? [...input.files] : input.files.slice(0, 1),
      );
    }
    if (tab.fileChooser?.chooser === open.chooser) closeFileChooser(tab);
    return true;
  };
  const uploadFiles = async (
    tab: ServerTab,
    input: PreviewAutomationUploadInput,
    // SCIENT-FORK
    assertCurrent: () => void,
  ) => {
    const relative = input.paths.find((path) => !NodePath.isAbsolute(path));
    if (relative !== undefined)
      throw new ServerBrowserPage.ServerBrowserOperationError({
        tag: "PreviewAutomationExecutionError",
        message: `Upload paths must be absolute: ${relative}`,
        // SCIENT-FORK: a fixed reason analytics keep.
        detail: { failureClass: "upload_precondition" },
      });
    // SCIENT-FORK
    if (await ServerBrowserPage.setInputFiles(tab.page, input, undefined, assertCurrent))
      return undefined;
    const open = tab.fileChooser;
    if (!open)
      throw new ServerBrowserPage.ServerBrowserOperationError({
        tag: "PreviewAutomationExecutionError",
        message:
          "No file picker is open. Click the page's upload control first, or pass the file input's locator.",
        // SCIENT-FORK: a fixed reason analytics keep.
        detail: { failureClass: "upload_precondition" },
      });
    if (input.paths.length > 1 && !open.chooser.isMultiple())
      throw new ServerBrowserPage.ServerBrowserOperationError({
        tag: "PreviewAutomationExecutionError",
        message: "This file picker accepts one file.",
        // SCIENT-FORK: a fixed reason analytics keep.
        detail: { failureClass: "upload_precondition" },
      });
    if (input.paths.length > 0)
      await open.chooser.setFiles([...input.paths], {
        timeout: input.timeoutMs ?? NAVIGATION_TIMEOUT_MS,
      });
    if (tab.fileChooser?.chooser === open.chooser) closeFileChooser(tab);
    return undefined;
  };

  const answerFileChooser: ServerBrowser["Service"]["answerFileChooser"] = (input) =>
    Effect.promise(() => setChooserFiles(input).catch(() => false));

  const openDownload: ServerBrowser["Service"]["openDownload"] = (input) =>
    Effect.sync(() => {
      const download = tabs
        .get(tabKey(input.threadId, input.tabId))
        ?.downloads.files.find((candidate) => candidate.id === input.downloadId);
      return download === undefined
        ? Option.none()
        : Option.some({ path: download.path, fileName: download.fileName });
    });

  const recordCopies = async (cdp: CDPSession) => {
    // Scripts for new documents run only while this session's Page domain is on.
    await cdp.send("Page.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: CLIPBOARD_SCRIPT,
      worldName: CLIPBOARD_WORLD,
      runImmediately: true,
    });
  };

  /** Out-of-process frames need their own copy-recording session until target closure. */
  const recordFrameCopies = async (tab: ServerTab, frame: Frame) => {
    if (frame === tab.page.mainFrame() || tab.frameSessions.has(frame)) return;

    const cdp = await tab.page
      .context()
      .newCDPSession(frame)
      .catch(() => null);
    if (!cdp) return;
    if (tab.frameSessions.has(frame) || frame.isDetached()) {
      await cdp.detach().catch(Function.constVoid);
      return;
    }
    tab.frameSessions.set(frame, cdp);
    cdp.on("close", () => {
      if (tab.frameSessions.get(frame) !== cdp) return;
      tab.frameSessions.delete(frame);

      if (!frame.isDetached()) void recordFrameCopies(tab, frame);
    });
    await recordCopies(cdp).catch(Function.constVoid);
  };

  const takeSessionCopies = async (cdp: CDPSession, since: number, until: number) => {
    const tree = await cdp.send("Page.getFrameTree").catch(() => null);
    if (!tree) return [];
    const frameIds = (node: typeof tree.frameTree): Array<string> => [
      node.frame.id,
      ...(node.childFrames ?? []).flatMap(frameIds),
    ];
    return Promise.all(
      frameIds(tree.frameTree).map((frameId) =>
        cdp
          .send("Page.createIsolatedWorld", { frameId, worldName: CLIPBOARD_WORLD })
          .then(({ executionContextId }) =>
            cdp.send("Runtime.evaluate", {
              contextId: executionContextId,
              expression: `globalThis.takeCopy?.(${since}, ${until})`,
              returnByValue: true,
            }),
          )
          .then(
            ({ result }) => (typeof result.value === "string" ? result.value : ""),
            () => "",
          ),
      ),
    );
  };

  const takeCopiedText = async (tab: ServerTab, since: number, until: number) => {
    const copies = await Promise.all(
      [tab.cdp, ...tab.frameSessions.values()].map((cdp) => takeSessionCopies(cdp, since, until)),
    );
    return copies.flat().find((text) => text.length > 0);
  };

  const adoptPopup = async (opener: ServerTab, popup: Page) => {
    if (opener.closing || signInElsewhere(opener)) {
      await popup.close().catch(Function.constVoid);
      return;
    }
    const url = popup.url();

    const controller = [...opener.viewers].find(
      (viewer) => viewer.id === opener.control.controller,
    );
    // SCIENT-FORK:START — Scient Browser: a keyed tab's popup keeps its opener's binding.
    const bound = tabBindingOf(opener);
    // SCIENT-FORK:END
    await runPromise(
      openTab({
        threadId: opener.threadId,
        ...(/^https?:/i.test(url) ? { url } : {}),
        runtime: "server",
        ...(opener.profileId === undefined ? {} : { profileId: opener.profileId }),
        // SCIENT-FORK:START — Scient Browser: a keyed tab's popup keeps its opener's binding.
        ...(bound === undefined ? {} : { headless: true, binding: bound }),
        // SCIENT-FORK:END
        colorScheme: opener.colorScheme,
        openerTabId: opener.tabId,
        ...(opener.control.agentId === null
          ? {}
          : { automationOwner: opener.control.agentId, reveal: false }),
        beforePublish: (snapshot) =>
          adoptedPages.set(tabKey(snapshot.threadId, snapshot.tabId), {
            page: popup,
            openerTabId: opener.tabId,
            desktopMissed: opener.desktopMissed,
          }),
      }),
    ).then(
      (tab) => {
        if (opener.control.agentId === null) controller?.push({ _tag: "popup", tabId: tab.tabId });
      },
      async () => {
        await popup.close().catch(Function.constVoid);
      },
    );
  };

  const ensureTab = (snapshot: PreviewSessionSnapshot): Promise<ServerTab> => {
    const key = tabKey(snapshot.threadId, snapshot.tabId);
    const pending = pendingTabs.get(key);
    if (pending?.promise) return pending.promise;
    const existing = tabs.get(key);
    if (existing) return Promise.resolve(existing);
    const stalled = Promise.withResolvers<never>();
    void stalled.promise.catch(Function.constVoid);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const opening = createTab(snapshot, undefined, pending?.firstUrl, {
      start: () => {
        const reason = "The page stopped responding while the tab was being set up.";
        clearTimeout(timer);
        timer = setTimeout(
          () =>
            stalled.reject(
              new ServerBrowserPage.ServerBrowserOperationError({
                tag: "PreviewAutomationTimeoutError",
                message: reason,
                detail: { timeoutMs: DESKTOP_SETUP_TIMEOUT_MS, reason },
              }),
            ),
          DESKTOP_SETUP_TIMEOUT_MS,
        );
      },
      stalled: stalled.promise,
      // `openTab` reserves its key and closes the session on failure, so its setup must end too:
      // Playwright never settles a session's pending commands, even once the socket closes.
      // Any other session outlives a failed setup, so that one waits for the page to recover.
      abandon: pending !== undefined,
    })
      .catch((cause: unknown) => {
        runFork(
          Effect.logWarning(
            isHostSetupError(cause) ? cause.message : "server preview tab failed to start",
            { cause },
          ),
        );
        throw cause;
      })
      .finally(() => {
        clearTimeout(timer);
        pendingTabs.delete(key);
        closedPendingTabs.delete(key);
      });
    pendingTabs.set(key, {
      agentId: snapshot.automationOwner ?? null,
      promise: opening,
      // SCIENT-FORK: The server loads an agent's first page itself.
      ...(pending?.firstUrl === undefined ? {} : { firstUrl: pending.firstUrl }),
      // SCIENT-FORK
      ...(pending?.checkOpen ? { checkOpen: pending.checkOpen } : {}),
      stalled: stalled.promise,
    });
    return opening;
  };

  /** Stops waiting for a stuck desktop page, whose setup goes on for the user. */
  const ensureTabUnlessStalled = (snapshot: PreviewSessionSnapshot) => {
    const opening = ensureTab(snapshot);
    const stalled = pendingTabs.get(tabKey(snapshot.threadId, snapshot.tabId))?.stalled;
    return stalled ? Promise.race([opening, stalled]) : opening;
  };

  const findTab = Effect.fn("ServerBrowser.findTab")(function* (
    threadId: string,
    tabId: string,
    ensure: (snapshot: PreviewSessionSnapshot) => Promise<ServerTab> = ensureTab,
  ) {
    const existing = tabs.get(tabKey(threadId, tabId));
    if (existing) return existing;
    const { sessions } = yield* manager.list({ threadId: ThreadId.make(threadId) });
    const snapshot = sessions.find(
      (session) => session.tabId === tabId && session.runtime === "server",
    );
    if (!snapshot) return yield* new ServerBrowserTabNotFoundError({ threadId, tabId });
    return yield* Effect.tryPromise({
      try: () => ensure(snapshot),
      catch: (cause) => (isTabNotFound(cause) ? cause : new ServerBrowserLaunchError({ cause })),
    });
  });

  const openingReservations = () =>
    [...pendingTabs.entries()].filter(([key]) => !tabs.has(key)).map(([, pending]) => pending);
  const serverAtTabLimit = () => tabs.size + openingReservations().length >= SERVER_TAB_LIMIT;
  const agentAtTabLimit = (agentSessionId: string) =>
    [...tabs.values()].filter((tab) => tab.control.agentId === agentSessionId).length +
      openingReservations().filter((pending) => pending.agentId === agentSessionId).length >=
    AGENT_TAB_LIMIT;
  const atTabLimit = (agentSessionId: string) =>
    serverAtTabLimit() || agentAtTabLimit(agentSessionId);

  const assertTabCapacity = (agentSessionId: string) => {
    if (atTabLimit(agentSessionId))
      throw new BrowserControlInterrupted({
        // SCIENT-FORK:START Scient names the close tool scient_preview_close.
        message: `Too many server browser tabs are open (${AGENT_TAB_LIMIT} per agent session, ${SERVER_TAB_LIMIT} per server). Close one with scient_preview_close or reuse one from preview_status tabs.`,
        // SCIENT-FORK:END
        reason: "tabLimit",
      });
  };

  const hasActiveViewer = (tab: ServerTab) => tab.viewers.values().some((viewer) => !viewer.paused);

  const isVisible = (tab: ServerTab, explicitReveal = false) =>
    hasActiveViewer(tab) || (tab.desktop !== null && desktopChannel.isShown(tab, !explicitReveal));

  const reclaimingTabs = new Set<ServerTab>();
  const idleAgentTabs = () => {
    const cutoff = Date.now() - AGENT_TAB_IDLE_MS;
    return [...tabs.values()].filter(
      (tab) =>
        tab.control.agentId !== null &&
        // SCIENT-FORK: A tab a person used is not an idle slot until they leave it as long.
        (!tab.human.usedByPerson || tab.human.quietFor >= AGENT_TAB_IDLE_MS) &&
        !reclaimingTabs.has(tab) &&
        // A paused viewer still holds the tab open.
        tab.viewers.size === 0 &&
        !isVisible(tab) &&
        tab.usedAt < cutoff,
    );
  };

  // The desktop app renders every server tab, so idle desktop agent tabs would otherwise
  // hold the server's budget forever. Hidden ones give up their slots, longest idle first,
  // only when an agent needs one and has room for it.
  const freeIdleAgentSlot = async (agentSessionId: string) => {
    if (!serverAtTabLimit() || agentAtTabLimit(agentSessionId)) return;
    const longestIdle = idleAgentTabs().sort((left, right) => left.usedAt - right.usedAt)[0];
    if (longestIdle) {
      reclaimingTabs.add(longestIdle);
      try {
        await runPromise(
          manager.close({ threadId: longestIdle.threadId, tabId: longestIdle.tabId }),
        );
        dropTab(longestIdle, false);
      } finally {
        reclaimingTabs.delete(longestIdle);
      }
    }
  };

  // A Playwright launch must settle before its capacity can be released.
  const openTab = Effect.fn("ServerBrowser.openTab")(function* (
    // SCIENT-FORK:START — Scient Browser: a keyed tab is made only in its bound server store, and
    // the server loads an agent's first page itself.
    {
      binding,
      firstUrl,
      ...input
    }: Parameters<typeof manager.open>[0] & {
      readonly binding?: TabBinding;
      readonly firstUrl?: string;
    },
    // SCIENT-FORK:END
    options: { readonly reclaimIdleSlot?: boolean; readonly checkOpen?: () => void } = {},
  ) {
    let key: string = NodeCrypto.randomUUID();
    // SCIENT-FORK
    const reservation = {
      agentId: input.automationOwner ?? null,
      ...(firstUrl === undefined ? {} : { firstUrl }),
      // SCIENT-FORK
      ...(options.checkOpen ? { checkOpen: options.checkOpen } : {}),
    };
    return yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: async () => {
          if (input.automationOwner !== undefined) {
            while (
              options.reclaimIdleSlot &&
              serverAtTabLimit() &&
              !agentAtTabLimit(input.automationOwner) &&
              idleAgentTabs().length > 0
            ) {
              await freeIdleAgentSlot(input.automationOwner);
            }
            assertTabCapacity(input.automationOwner);
          }
          pendingTabs.set(key, reservation);
        },
        catch: ServerBrowserPage.toOperationError,
      }),
      () =>
        manager
          .open({
            ...input,
            beforePublish: (snapshot) => {
              pendingTabs.delete(key);
              key = tabKey(snapshot.threadId, snapshot.tabId);
              pendingTabs.set(key, reservation);
              // SCIENT-FORK:START — Scient Browser: a keyed tab is made only in its bound server store.
              if (binding) tabBindings.set(key, binding);
              // SCIENT-FORK:END
              input.beforePublish?.(snapshot);
            },
          })
          .pipe(
            Effect.flatMap((snapshot) =>
              Effect.tryPromise({
                try: () => ensureTab(snapshot),
                catch: ServerBrowserPage.toOperationError,
              }).pipe(
                Effect.onError(() =>
                  manager
                    .close({ threadId: ThreadId.make(snapshot.threadId), tabId: snapshot.tabId })
                    .pipe(
                      Effect.ignore,
                      // SCIENT-FORK:START — Scient Browser: a keyed tab is made only in its bound server store.
                      Effect.ensuring(
                        Effect.sync(() =>
                          tabBindings.delete(tabKey(snapshot.threadId, snapshot.tabId)),
                        ),
                      ),
                      // SCIENT-FORK:END
                    ),
                ),
              ),
            ),
          ),
      () =>
        Effect.sync(() => {
          pendingTabs.delete(key);
        }),
    );
  }, Effect.uninterruptible);

  // Desktop browsing bypasses streamed viewers and server input tracking,
  // so these idle signals only apply to headless tabs.
  const closeIdleAgentTabs = () => {
    for (const tab of idleAgentTabs()) if (tab.desktop === null) dropTab(tab, true);
  };

  const needsPainting = (tab: ServerTab) =>
    tab.working > 0 || tab.recording !== null || [...tab.viewers].some((viewer) => !viewer.paused);

  const syncPainting = (tab: ServerTab) => {
    tab.neededAt = Date.now();
    if (tab.painting || !needsPainting(tab)) return;
    tab.painting = true;
    tab.setPainting?.(true);
    tab.caughtUp = ServerBrowserPage.catchUp(tab.page, tab.cdp);
  };

  // A headless page paints on the CPU whether or not anyone sees it, so an unwatched one stops.
  // Every sweep says so again, so a stop that got lost does not last.
  const stopUnwatchedTabs = () => {
    const cutoff = Date.now() - UNWATCHED_PAINT_MS;
    for (const tab of tabs.values()) {
      if (!tab.setPainting || needsPainting(tab) || tab.neededAt > cutoff) continue;
      tab.painting = false;
      tab.setPainting(false);
    }
  };

  const whilePainting = async <A>(
    tab: ServerTab,
    run: () => Promise<A>,
    agent: boolean,
    leavesPage: boolean,
    expired?: Promise<never>, // SCIENT-FORK
  ): Promise<A> => {
    tab.working += 1;
    if (agent) tab.usedAt = Date.now();
    syncPainting(tab);
    try {
      // `run` then checks that the request has time left and the tab still the same owner.
      // SCIENT-FORK: Release this action's painting claim at its deadline. Another action
      // may still need the same catch-up, so leave that shared promise alone.
      if (agent && !leavesPage && !tab.dialog)
        await (expired ? Promise.race([tab.caughtUp, expired]) : tab.caughtUp);
      return await run();
    } finally {
      tab.working -= 1;
      syncPainting(tab);
    }
  };

  const latestThreadTab = (threadId: string, agentSessionId?: string) => {
    const threadTabs = [...tabs.values()].filter((tab) => tab.threadId === threadId);
    return (
      threadTabs
        .filter((tab) => tab.control.agentId === agentSessionId)
        .sort((left, right) => right.createdAt - left.createdAt)[0] ??
      threadTabs.sort(
        (left, right) =>
          Number(isVisible(right)) - Number(isVisible(left)) || right.usedAt - left.usedAt,
      )[0]
    );
  };

  // SCIENT-FORK:START — Scient Browser: a restart keeps each conversation's tabs.
  /** A thread's tabs asleep since a restart, which have no page until someone uses them. */
  const sleepingTabs = async (threadId: string) =>
    (await runPromise(manager.list({ threadId: ThreadId.make(threadId) }))).sessions.flatMap(
      (session) => {
        const { navStatus } = session;
        const key = tabKey(threadId, session.tabId);
        return session.asleep && navStatus._tag === "Success" && !tabs.has(key)
          ? [{ ...session, navStatus }]
          : [];
      },
    );

  /**
   * The thread's status, its sleeping tabs listed for an agent to name. One it does name answers
   * from its record: whether the agent may use its profile is decided from that, so nothing wakes.
   */
  const withSleepingTabs = async (
    request: PreviewAutomationRequest,
    read: () => Promise<unknown>,
  ): Promise<unknown> => {
    const keyed = persistentKeyOf(request.input) !== undefined;
    const sleeping = keyed ? [] : await sleepingTabs(request.threadId);
    if (sleeping.length === 0) return read();
    const { agentSessionId, threadId } = request;
    const named = sleeping.find(({ tabId }) => tabId === request.tabId);
    const status = named
      ? {
          ...(await statusWithTitle(undefined, agentSessionId)),
          notVisibleReason: NOT_VISIBLE_REASON,
          tabId: named.tabId,
          url: named.navStatus.url,
          title: named.navStatus.title || null,
          tabs: (await statusWithTitle(latestThreadTab(threadId, agentSessionId), agentSessionId))
            .tabs,
        }
      : ((await read()) as PreviewAutomationStatus);
    const awake = status.tabs ?? [];
    const rows = sleeping
      .filter(({ tabId }) => !awake.some((tab) => tab.tabId === tabId))
      .map(({ tabId, navStatus, automationOwner, profileId }) => ({
        tabId,
        url: navStatus.url,
        owner: automationOwner === undefined ? ("unclaimed" as const) : ("agent" as const),
        ownedByCaller: automationOwner === agentSessionId,
        visible: false,
        ...(profileId === undefined ? {} : { profileId }),
      }));
    return { ...status, tabs: [...awake, ...rows] };
  };

  /** Before a request uses a tab that was asleep, its address is back, unless it leaves there. */
  const wakeTab = async (tab: ServerTab, request: PreviewAutomationRequest, deadlineMs: number) => {
    const { wake } = tab;
    if (!wake) return;
    if (!leavesPage(request)) {
      const woken = await runPromise(
        Effect.promise(() =>
          wake().then(
            () => undefined,
            (cause: unknown) => ({ cause }),
          ),
        ).pipe(Effect.timeoutOption(Math.max(0, deadlineMs - performance.now()))),
      );
      if (Option.isNone(woken))
        throw new ServerBrowserPage.ServerBrowserOperationError({
          tag: "PreviewAutomationTimeoutError",
          message: "The tab's page did not arrive in time.",
          detail: { reason: "Its page is still loading, so nothing was done there. Try again." },
        });
      if (woken.value) {
        // A page that didn't load can be looked at, but isn't the one to act on.
        if (onlyReads(request)) return;
        throw woken.value.cause;
      }
    }
    tab.wake = null;
  };
  // SCIENT-FORK:END

  const tabOwner = (tab: ServerTab) =>
    // SCIENT-FORK: Native input does not claim a streamed viewer.
    tab.control.controller !== null || tab.human.paused
      ? ("human" as const)
      : tab.control.agentId !== null
        ? ("agent" as const)
        : ("unclaimed" as const);

  const resolveReportedProfiles = (input: PreviewReportProfilesInput) => {
    const profiles = resolveBrowserProfiles(input.profiles);
    return {
      profiles,
      defaultProfileId:
        findBrowserProfile(profiles, input.defaultProfileId)?.id ?? DEFAULT_BROWSER_PROFILE_ID,
    };
  };

  // Clients report profiles only when they connect, so the catalog at the last report is
  // kept on disk for agents and scheduled tasks that open a profile after a restart.
  const savedProfilesPath = NodePath.join(
    config.stateDir,
    "server-browser",
    "reported-profiles.json",
  );
  const fileServices = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const saveProfilesLock = yield* Semaphore.make(1);
  let savedProfiles = yield* (yield* FileSystem.FileSystem).readFileString(savedProfilesPath).pipe(
    Effect.tapError((cause) =>
      cause.reason._tag === "NotFound"
        ? Effect.void
        : Effect.logWarning("failed to read saved browser profiles", {
            path: savedProfilesPath,
            cause,
          }),
    ),
    Effect.orElseSucceed(() => ""),
  );
  const reportsByClient = new Map<number, PreviewReportProfilesInput>();
  let nextClient = 0;
  let reportedProfiles: {
    readonly profiles: ReadonlyArray<BrowserProfile>;
    readonly defaultProfileId: string;
  } | null = yield* decodeSavedProfiles(savedProfiles).pipe(
    Effect.map(resolveReportedProfiles),
    Effect.tapError((cause) =>
      savedProfiles === ""
        ? Effect.void
        : Effect.logWarning("ignoring invalid saved browser profiles", {
            path: savedProfilesPath,
            cause,
          }),
    ),
    Effect.orElseSucceed(() => null),
  );
  // Only reports change what is saved, so the order clients disconnect in at shutdown,
  // even while a save waits for the lock, cannot shrink the saved catalog.
  let catalogToSave = reportedProfiles;
  // Agent recordings encode here, so they need the client's Browser recording frame rate. The
  // last report outlives the client, which lets agents record while no client is connected.
  let recordingFrameRate = DEFAULT_BROWSER_RECORDING_FRAME_RATE;
  // New agent tabs open at the client's Default browser viewport, kept the same way.
  let defaultViewport: PreviewViewportSetting = FILL_PREVIEW_VIEWPORT;

  // Each client reports only the profiles in its own settings, so the catalog is
  // their union while they stay connected. The last catalog stays usable after
  // every client disconnects, as a single report did before.
  const rebuildReportedProfiles = () => {
    const byId = new Map<string, BrowserProfile>();
    let latest: PreviewReportProfilesInput | undefined;
    for (const report of reportsByClient.values()) {
      for (const profile of report.profiles) byId.set(profile.id, profile);
      latest = report;
    }
    if (latest === undefined) return;
    reportedProfiles = resolveReportedProfiles({
      profiles: [...byId.values()],
      defaultProfileId: latest.defaultProfileId,
    });
  };

  const saveReportedProfiles = Effect.fn("ServerBrowser.saveReportedProfiles")(function* () {
    if (catalogToSave === null) return;
    const contents = encodeSavedProfiles({
      profiles: catalogToSave.profiles.filter((profile) => !isBuiltInBrowserProfileId(profile.id)),
      defaultProfileId: catalogToSave.defaultProfileId,
    });
    if (contents === savedProfiles) return;
    yield* writeFileStringAtomically({ filePath: savedProfilesPath, contents }).pipe(
      Effect.provideContext(fileServices),
      Effect.tap(() =>
        Effect.sync(() => {
          savedProfiles = contents;
        }),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("failed to save reported browser profiles", { cause }),
      ),
    );
  }, saveProfilesLock.withPermits(1));

  const profileReporter: ServerBrowser["Service"]["profileReporter"] = Effect.acquireRelease(
    Effect.sync(() => nextClient++),
    (client) =>
      Effect.sync(() => {
        reportsByClient.delete(client);
        rebuildReportedProfiles();
      }),
  ).pipe(
    Effect.map(
      (client): ProfileReporter =>
        (input) =>
          Effect.sync(() => {
            if (input.recordingFrameRate !== undefined)
              recordingFrameRate = input.recordingFrameRate;
            if (input.defaultViewport !== undefined) defaultViewport = input.defaultViewport;
            reportsByClient.delete(client);
            reportsByClient.set(client, input);
            rebuildReportedProfiles();
            catalogToSave = reportedProfiles;
          }).pipe(
            Effect.andThen(saveReportedProfiles),
            // A disconnect, even while an earlier save holds the lock, must not drop this
            // report's save or leave the saved-content cache stale.
            Effect.uninterruptible,
          ),
    ),
  );

  const profileStatus = () => {
    const profiles = reportedProfiles?.profiles ?? BUILT_IN_BROWSER_PROFILES;
    return {
      profiles: profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        ...(profile.kind === "incognito" ? { incognito: true } : {}),
      })),
      ...(reportedProfiles ? { defaultProfileId: reportedProfiles.defaultProfileId } : {}),
    };
  };

  const resolveOpenProfile = (requested: string | undefined): string | undefined => {
    if (requested === undefined) return reportedProfiles?.defaultProfileId;
    const profiles = reportedProfiles?.profiles ?? BUILT_IN_BROWSER_PROFILES;
    const wanted = requested.toLowerCase();
    const match =
      findBrowserProfile(profiles, requested) ??
      profiles.find((profile) => profile.name.toLowerCase() === wanted);
    if (match) return match.id;
    throw new ServerBrowserPage.ServerBrowserOperationError({
      tag: "PreviewAutomationUnknownProfileError",
      message: `No browser profile is named "${requested}". Use one of: ${profiles
        .map((profile) => `${profile.name} (id ${profile.id})`)
        .join(", ")}.`,
    });
  };

  const loadErrorOf = (tab: ServerTab): PreviewAutomationLoadError | undefined => {
    if (tab.crash) return tab.crash;
    if (!tab.page.url().startsWith("chrome-error://")) return undefined;
    // A desktop failure from before CDP attached is superseded by any navigation we observe.
    if (tab.loadError || !tab.desktop || tab.navigationGeneration > 0) return tab.loadError;
    const reported = desktopChannel.loadFailure({ threadId: tab.threadId, tabId: tab.tabId });
    return reported && { ...reported, url: ServerBrowserPage.withoutDataPayload(reported.url) };
  };

  const assertNavigationSucceeded = (tab: ServerTab) => {
    const failure = loadErrorOf(tab);
    if (failure) {
      const diagnosticUrl = URL.parse(failure.url);
      if (diagnosticUrl) {
        diagnosticUrl.username = "";
        diagnosticUrl.password = "";
        diagnosticUrl.search = "";
        diagnosticUrl.hash = "";
      }
      const url = diagnosticUrl
        ? ServerBrowserPage.withoutDataPayload(diagnosticUrl.href)
        : "the requested page";
      throw new ServerBrowserPage.ServerBrowserOperationError({
        tag: "PreviewAutomationExecutionError",
        message: `Navigation to ${url} failed: ${failure.description}`,
        // SCIENT-FORK: a fixed reason analytics keep.
        detail: { ...failure, url, failureClass: "navigation_network" },
      });
    }
  };

  const withinStatusDeadline = <A>(read: Promise<A>, late: () => A): Promise<A> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<A>((resolve) => {
      timer = setTimeout(() => resolve(late()), STATUS_READ_MS);
    });
    return Promise.race([read, deadline]).finally(() => clearTimeout(timer));
  };

  /**
   * Chromium answers a resize only once an open dialog or busy script is done. It still applies
   * then, so later work need not wait for it.
   */
  const dropViewerSize = async (tab: ServerTab) => {
    if (tab.closing) return;
    await withinStatusDeadline(
      applySetting(tab, tab.setting).catch(Function.constVoid),
      Function.constVoid,
    );
  };

  const statusUrlOf = (tab: ServerTab, loadError = loadErrorOf(tab)): string | null => {
    const url = ServerBrowserPage.withoutDataPayload(tab.page.url());
    return loadError?.url ?? (url === "about:blank" ? null : url);
  };

  // SCIENT-FORK:START — A temporary viewer can hand a tab back only after finishing input.
  // Any agent of the thread may act in the tab, so any is told.
  const intervention = (tab: ServerTab) => {
    const viewer = tab.temporaryViewer;
    if (
      !tab.human.paused ||
      tab.privateSignIn?.() ||
      tab.dialog ||
      tab.fileChooser ||
      (tab.control.controller !== null && !viewer)
    )
      return undefined;
    return tab.human.ready &&
      !viewer?.selectMenu &&
      !viewer?.landing &&
      !viewer?.pressedButtons.size &&
      !viewer?.pressedKeys.size
      ? ("ready" as const)
      : ("waiting" as const);
  };
  // SCIENT-FORK:END

  // SCIENT-FORK:START — Scient Accounts: no address or title read where a code Scient typed may show.
  const statusWithTitle = (
    tab: ServerTab | undefined,
    agentSessionId?: string,
    explicitReveal = false,
  ): Promise<PreviewAutomationStatus> =>
    tab === undefined
      ? readStatusWithTitle(tab, agentSessionId, explicitReveal)
      : statusOffPrivateHistory(
          [...tabs.values()]
            .filter((candidate) => candidate.threadId === tab.threadId)
            .map(withGuestPage),
          () => readStatusWithTitle(tab, agentSessionId, explicitReveal),
        );
  // A page another device typed into can echo it in its title or a dialog: as private, until left.
  const withGuestPage = (tab: ServerTab) => ({
    tabId: tab.tabId,
    page: tab.page,
    cdp: tab.cdp,
    get closing() {
      return tab.closing;
    },
    privateSignIn: () => tab.guestDocument || tab.privateSignIn?.() === true,
  });

  const readStatusWithTitle = async (
    // SCIENT-FORK:END
    tab: ServerTab | undefined,
    agentSessionId?: string,
    explicitReveal = false,
  ): Promise<PreviewAutomationStatus> => {
    if (!tab) {
      return {
        available: true,
        visible: false,
        tabId: null,
        url: null,
        title: null,
        loading: false,
        ...profileStatus(),
      };
    }
    const loadError = loadErrorOf(tab);
    const statusUrl = statusUrlOf(tab, loadError);
    const [viewport, title] = await Promise.all([
      // A late measurement still lands in desktopViewport for the next status.
      tab.desktop
        ? withinStatusDeadline(desktopStatusViewport(tab), () => tab.desktopViewport)
        : currentPageSize(tab),
      statusUrl === null || tab.dialog
        ? null
        : withinStatusDeadline(
            tab.page.title().catch(() => ""),
            () => "",
          ).then((title) => title || null),
    ]);
    tab.control.assertOpen();
    // Viewers and desktop reports can change during the title and viewport reads.
    const visible = isVisible(tab, explicitReveal);
    return {
      available: true,
      visible,
      ...(visible ? {} : { notVisibleReason: NOT_VISIBLE_REASON }),
      ...(tab.desktopMissed ? { profileWarning: DESKTOP_MISSED_WARNING } : {}),
      tabId: tab.tabId,
      url: statusUrl,
      title,
      loading: tab.loading,
      // SCIENT-FORK:START — Temporary gestures require a fresh observation.
      ...(tab.human.paused &&
      !tab.privateSignIn?.() &&
      (tab.control.controller === null || tab.temporaryViewer)
        ? { accountsNote: tab.human.guidance }
        : {}),
      // SCIENT-FORK:END
      ...(loadError ? { loadError } : {}),
      control: {
        owner: tabOwner(tab),
        ownedByCaller: tab.control.agentId === agentSessionId,
        generation: tab.control.generation,
        // SCIENT-FORK
        intervention: intervention(tab),
      },
      dialog: dialogStatus(tab),
      fileChooser: tab.fileChooser
        ? { multiple: tab.fileChooser.chooser.isMultiple(), accept: tab.fileChooser.accept }
        : null,
      viewportSetting: tab.setting,
      ...(viewport ? { viewport } : {}),
      tabs: [...tabs.values()]
        .filter((candidate) => candidate.threadId === tab.threadId && candidate.control.isOpen)
        .map((candidate) => ({
          tabId: candidate.tabId,
          url: statusUrlOf(candidate),
          ...(candidate.openerTabId === undefined ? {} : { openerTabId: candidate.openerTabId }),
          owner: tabOwner(candidate),
          ownedByCaller: candidate.control.agentId === agentSessionId,
          visible: candidate === tab ? visible : isVisible(candidate),
          ...(candidate.profileId === undefined ? {} : { profileId: candidate.profileId }),
        })),
      ...profileStatus(),
      // SCIENT-FORK:START — Scient Browser: an action that starts a download returns the file.
      downloadsPending: tab.downloads.copying > 0,
      downloads: tab.downloads.files.map(
        ({ fileName, path, sizeBytes, mimeType, url, completedAt }) => ({
          fileName,
          path,
          sizeBytes,
          ...(mimeType === undefined ? {} : { mimeType }),
          url,
          completedAt,
        }),
      ),
      // SCIENT-FORK:END
    };
  };

  const resolveNavigationUrl = (input: PreviewAutomationNavigateInput) => {
    if (input.url !== undefined) return normalizePreviewUrl(input.url);
    const target = input.target!;
    if (target.kind === "url") return normalizePreviewUrl(target.url);

    const path = target.path ?? "";
    return `${target.protocol ?? "http"}://localhost:${target.port}${path.startsWith("/") || path === "" ? path : `/${path}`}`;
  };

  /** A pending dialog also leaves the probe unanswered, but its script is waiting, not stuck. */
  // SCIENT-FORK: Recheck the caller before terminating a busy page.
  const leaveBusyPage = (
    tab: ServerTab,
    cdp: CDPSession,
    budgetMs?: number,
    assertCurrent?: () => void,
  ) =>
    tab.dialog
      ? Promise.resolve()
      : ServerBrowserPage.stopUnresponsiveScript(cdp, budgetMs, assertCurrent);

  const navigate = async (
    tab: ServerTab,
    url: string,
    readiness: "load" | "domContentLoaded" | "none",
    timeout: number,
    startedAt = performance.now(),
    // SCIENT-FORK:START
    assertCurrent: () => void = Function.constVoid,
    // SCIENT-FORK:END
  ) => {
    tab.pendingInitialRequestUrl = null;
    // SCIENT-FORK: A download is this navigation's only if it ended one begun from here.
    const startGeneration = tab.navigationGeneration;
    const remaining = () => Math.max(1, timeout - (performance.now() - startedAt));
    // SCIENT-FORK
    assertCurrent();
    await leaveBusyPage(tab, tab.cdp, remaining() / 2, assertCurrent);
    // SCIENT-FORK: The busy-page check can outlive an ownership change.
    assertCurrent();
    // Chromium would still open the page, although the agent hears that it did not.
    if (performance.now() - startedAt >= timeout)
      throw new DOMException("This navigation expired before it could start.", "TimeoutError");
    if (tab.dialog)
      throw new BrowserControlInterrupted({
        message: "A browser dialog is pending. Read preview_status and use preview_dialog first.",
        reason: "dialogPending",
      });
    const navigation = settleOnAuth(tab, () =>
      // SCIENT-FORK
      ServerBrowserPage.goTo(tab.page, url, remaining()),
    );
    if (readiness === "none") {
      tab.control.track(navigation);
      return;
    }
    // Once the target commits, a stalled subresource only delays readiness; report the loading tab.
    const ready = () =>
      tab.page
        .waitForLoadState(readiness === "domContentLoaded" ? "domcontentloaded" : "load", {
          timeout: remaining(),
        })
        .catch((cause: unknown) => {
          if (!(cause instanceof Error && cause.name === "TimeoutError")) throw cause;
        });
    // SCIENT-FORK:START — Scient Browser: a navigation that downloads returns the file.
    const loaded = navigation
      .then(async () => {
        if (tab.dialog?.type !== "auth") await settleOnAuth(tab, ready);
        return undefined;
      })
      .catch(async (cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause);
        const downloaded = message.includes("Download is starting")
          ? await tab.actionDownloads.after(
              { since: startedAt, navigation: startGeneration },
              startedAt + timeout - DOWNLOAD_ANSWER_MARGIN_MS,
              () => true,
            )
          : undefined;
        if (downloaded) return downloaded;
        // SCIENT-FORK:END
        if (message.includes("Download is starting")) {
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationExecutionError",
            message: `${url} is a file this browser cannot show, so it was downloaded instead. preview_status lists it under downloads.`,
            // SCIENT-FORK: a fixed reason analytics keep.
            detail: { failureClass: "navigation_download" },
          });
        }
        if (/ERR_[A-Z_]+/.test(message)) {
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationExecutionError",
            message: `Navigation to ${url} failed: ${ServerBrowserPage.parseNetError(message).description}`,
            // SCIENT-FORK: a fixed reason analytics keep.
            detail: { failureClass: "navigation_network" },
          });
        }
        throw ServerBrowserPage.toOperationError(cause, timeout);
      });
    const download = await ServerBrowserPage.orDialog(tab.page, loaded, () => undefined);
    // SCIENT-FORK:START — Scient Browser: a navigation that downloads returns the file.
    if (download) return download;
    assertNavigationSucceeded(tab);
    return undefined;
    // SCIENT-FORK:END
  };

  const withCaptureLock = <A>(tab: ServerTab, operation: () => Promise<A>): Promise<A> => {
    const run = tab.captureLock.then(() => {
      if (tab.closing) throw new Error("The preview tab closed.");
      return operation();
    });
    tab.captureLock = run.then(Function.constVoid, Function.constVoid);
    return run;
  };

  // Pointer positions are page CSS pixels, so zoom shrinks the width they scale against.
  const recordingCssWidth = (tab: ServerTab, fallback: number = UNATTACHED_FILL_VIEWPORT.width) => {
    if (tab.desktop) {
      return tab.desktopViewportMeasuredChanges === tab.desktopViewportChanges
        ? tab.desktopViewport?.width
        : undefined;
    }
    const width = tab.page.viewportSize()?.width;
    return width === undefined ? fallback : Math.max(1, Math.round(width / tab.zoomFactor));
  };

  const captureRecordingFrame = async (
    tab: ServerTab,
    capture: () => Promise<string | undefined>,
  ) => {
    if (tab.desktop) await layoutSize(tab);
    const width = recordingCssWidth(tab);
    if (width === undefined) return;
    const changes = tab.desktopViewportChanges;
    const data = await capture();
    if (data !== undefined && changes === tab.desktopViewportChanges) return [data, width] as const;
  };

  const startRecording = (tab: ServerTab, signal: AbortSignal): Promise<Recording> =>
    withCaptureLock(tab, async () => {
      signal.throwIfAborted();
      if (tab.recording?.crashed) {
        await retireRecording(tab, tab.recording);
        throw recorderCrashed("during the recording");
      }
      if (tab.recording) return tab.recording;
      const encoder = await contexts.scratchPage();
      let session: CDPSession | null = null;
      // SCIENT-FORK:START — Reserve before the first frame, including asynchronous setup.
      const view = privateSignIns.ordinaryView(tab.tabId);
      // SCIENT-FORK:END
      let encoderCrashed = false;
      let recording: Recording | null = null;
      encoder.once("crash", () => {
        encoderCrashed = true;
        if (!recording) return;
        recording.crashed = true;
        void recording.session.send("Page.stopScreencast").catch(Function.constVoid);
      });
      try {
        // SCIENT-FORK:START
        if (!view)
          throw new BrowserControlInterrupted({
            reason: "humanControl",
            message: "The user is signing in on this tab. Wait for scient_account_sign_in.",
          });
        // SCIENT-FORK:END
        await encoder.evaluate(ServerBrowserPage.recordingEncoderScript(recordingFrameRate));
        // Seed idle pages before returning so an immediate stop has a frame to encode.
        const firstFrame = await captureRecordingFrame(tab, () =>
          ServerBrowserPage.captureViewport(tab.cdp, {
            format: "jpeg",
            quality: RECORDING_SCREENCAST.quality,
          }),
        );
        if (firstFrame) {
          await encoder.evaluate(
            ([data, width]) =>
              (globalThis as unknown as EncoderWindow).__t3Recorder.frame(data, width),
            firstFrame,
          );
        }
        const opened = await tab.page.context().newCDPSession(tab.page);
        session = opened;
        const framesInFlight = new Set<Promise<void>>();
        // Chrome withholds frames while acks are outstanding, so ack on arrival and let a
        // slow encoder skip to the newest frame instead of throttling the capture.
        let pendingFrame: { data: string; width: number | undefined; changes: number } | null =
          null;
        const deliverPending = async () => {
          while (pendingFrame) {
            const next = pendingFrame;
            pendingFrame = null;
            let width = next.width;
            if (next.changes !== tab.desktopViewportChanges) continue;
            if (width === undefined && !tab.dialog) {
              await (tab.desktopViewportNext ?? tab.desktopViewportRead);
              if (next.changes !== tab.desktopViewportChanges) continue;
              if (tab.desktopViewportStale && !tab.dialog) await measureDesktopViewport(tab);
              if (next.changes !== tab.desktopViewportChanges) continue;
              width = recordingCssWidth(tab);
            }
            if (width === undefined) continue;
            const accepted = await encoder
              .evaluate(
                ([data, width]) =>
                  (globalThis as unknown as EncoderWindow).__t3Recorder.frame(data, width),
                [next.data, width] as const,
              )
              .catch(() => !encoderCrashed);
            if (!accepted) {
              pendingFrame = null;
              await opened.send("Page.stopScreencast").catch(Function.constVoid);
            }
          }
        };
        opened.on("Page.screencastFrame", (frame) => {
          void opened
            .send("Page.screencastFrameAck", { sessionId: frame.sessionId })
            .catch(Function.constVoid);
          if (recording?.stopping) return;
          const delivering = framesInFlight.size > 0;
          pendingFrame = {
            data: frame.data,
            width: recordingCssWidth(tab, frame.metadata.deviceWidth),
            changes: tab.desktopViewportChanges,
          };
          if (delivering) return;
          const delivered: Promise<void> = deliverPending().finally(() =>
            framesInFlight.delete(delivered),
          );
          framesInFlight.add(delivered);
        });
        await opened.send("Page.startScreencast", RECORDING_SCREENCAST);
        if (tab.closing) throw new Error("The tab closed while the recording started.");
        // SCIENT-FORK:START
        view.signal.throwIfAborted();
        // SCIENT-FORK:END
        if (encoderCrashed) throw recorderCrashed("while the recording started");
        signal.throwIfAborted();
        const current: Recording = {
          // SCIENT-FORK
          view,
          encoder,
          session: opened,
          startedAt: new Date().toISOString(),
          framesInFlight,
          screencastParams: Promise.resolve(),
          stopping: false,
          crashed: false,
        };
        recording = current;
        tab.recording = current;
        // SCIENT-FORK:START — A phone handoff discards the recording, even if it ends before stop.
        view.signal.addEventListener("abort", () => void retireRecording(tab, current), {
          once: true,
        });
        // SCIENT-FORK:END
        return current;
      } catch (cause) {
        // SCIENT-FORK
        view?.close();
        await encoder.close().catch(Function.constVoid);
        await session?.detach().catch(Function.constVoid);
        throw encoderCrashed ? recorderCrashed("while the recording started") : cause;
      }
    });

  // Like viewers, recordings queue a restart behind any unanswered stop even
  // after the snapshot stops waiting for that session.
  const setRecordingScreencast = (tab: ServerTab, recording: Recording, paused: boolean) => {
    recording.screencastParams = recording.screencastParams.then(async () => {
      if (
        tab.recording !== recording ||
        recording.crashed ||
        (!paused && (tab.capturing > 0 || recording.stopping))
      )
        return;
      await recording.session
        .send(
          paused ? "Page.stopScreencast" : "Page.startScreencast",
          paused ? undefined : RECORDING_SCREENCAST,
        )
        .catch(Function.constVoid);
    });
    return recording.screencastParams;
  };

  // A stalled viewer or recording keeps its own late answer; the capture goes on without it.
  const settleScreencasts = async (pending: ReadonlyArray<Promise<unknown> | undefined>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = await Promise.race([
      Promise.all(pending).then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), SCREENCAST_SETTLE_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    return settled;
  };

  const withScreencastsPaused = <A>(tab: ServerTab, capture: () => Promise<A>): Promise<A> =>
    withCaptureLock(tab, async () => {
      tab.capturing += 1;
      const recording = tab.recording;
      try {
        await settleScreencasts([
          ...[...tab.viewers].map((viewer) => viewer.pause()),
          recording ? setRecordingScreencast(tab, recording, true) : undefined,
        ]);
        return await capture();
      } finally {
        tab.capturing -= 1;

        await settleScreencasts([
          ...[...tab.viewers].map((viewer) => viewer.resume()),
          recording && tab.recording === recording
            ? setRecordingScreencast(tab, recording, false)
            : undefined,
        ]);
      }
    });

  const stopRecording = (tab: ServerTab) =>
    withCaptureLock(tab, async () => {
      const recording = tab.recording;
      if (!recording) {
        throw new ServerBrowserPage.ServerBrowserOperationError({
          tag: "PreviewAutomationRecordingNotActiveError",
          message: "No recording is active for this tab.",
        });
      }
      const crashedBeforeStop = recording.crashed;
      try {
        if (crashedBeforeStop) throw recorderCrashed("during the recording");
        recording.stopping = true;
        const screencastStopped = await settleScreencasts([
          setRecordingScreencast(tab, recording, true),
        ]);
        if (!screencastStopped) {
          runFork(
            Effect.logWarning("preview recording screencast stop timed out", { tabId: tab.tabId }),
          );
        }
        // SCIENT-FORK:START — A replaced store still stops capturing but exports nothing.
        const bound = tabBindingOf(tab);
        if (bound && !tab.desktop) await contexts.checkBinding(bound.binding);
        recording.view.signal.throwIfAborted();
        // SCIENT-FORK:END
        await (screencastStopped
          ? Promise.all(recording.framesInFlight)
          : settleScreencasts([...recording.framesInFlight]));
        // A screencast can miss the last paint when the page goes idle.
        if (screencastStopped && !tab.closing && !tab.dialog) {
          const finalFrame = await captureRecordingFrame(tab, () =>
            ServerBrowserPage.captureFinalRecordingFrame(tab.cdp, RECORDING_SCREENCAST.quality),
          );
          if (finalFrame) {
            await recording.encoder
              .evaluate(
                ([data, width]) =>
                  (globalThis as unknown as EncoderWindow).__t3Recorder.frame(data, width),
                finalFrame,
              )
              .catch(Function.constVoid);
          }
        }
        const { mimeType, count, bytes } = (await stopRecordingEncoder(
          recording,
          screencastStopped,
        )) ?? { mimeType: null, count: 0, bytes: 0 };
        // SCIENT-FORK:START — Protection may have begun while the encoder finished.
        recording.view.signal.throwIfAborted();
        // SCIENT-FORK:END
        // Checked before the transfer so an oversized video never lands in this process.
        if (bytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationRecordingTooLargeError",
            message: "The recording is larger than the attachment limit.",
          });
        }
        if (!mimeType || bytes === 0) {
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationExecutionError",
            message: screencastStopped
              ? "The recording captured no frames."
              : "The recording's screencast stop timed out; the recording was discarded.",
            // SCIENT-FORK: a fixed reason analytics keep.
            detail: { failureClass: "recording_no_frames" },
          });
        }
        const extension = mimeType.startsWith("video/mp4") ? "mp4" : "webm";
        const pendingId = `${PENDING_ATTACHMENT_THREAD_SEGMENT}-${NodeCrypto.randomUUID()}-${extension}`;
        const path = NodePath.join(config.attachmentsDir, `${pendingId}.${extension}`);
        await NodeFSP.mkdir(config.attachmentsDir, { recursive: true });
        if (bytes >= RECORDING_BINARY_EXPORT_MIN_BYTES) {
          const stagedPath = `${path}.partial`;
          try {
            const [download] = await Promise.all([
              recording.encoder.waitForEvent("download", {
                timeout: RECORDING_DOWNLOAD_TIMEOUT_MS,
              }),
              recording.encoder.evaluate(() =>
                (globalThis as unknown as EncoderWindow).__t3Recorder.download(),
              ),
            ]);
            await download.saveAs(stagedPath);
            if ((await NodeFSP.stat(stagedPath)).size !== bytes) {
              throw new Error("The recording download is incomplete.");
            }
            await NodeFSP.rename(stagedPath, path);
          } finally {
            await NodeFSP.rm(stagedPath, { force: true }).catch(Function.constVoid);
          }
        } else {
          const chunks: Array<Buffer> = [];
          for (let index = 0; index < count; index += 1) {
            const chunk = await recording.encoder.evaluate(
              (chunkIndex) =>
                (globalThis as unknown as EncoderWindow).__t3Recorder.chunk(chunkIndex),
              index,
            );
            chunks.push(Buffer.from(chunk, "base64"));
          }
          const data = Buffer.concat(chunks);
          if (data.byteLength !== bytes) throw new Error("The recording transfer is incomplete.");
          await NodeFSP.writeFile(path, data);
        }
        return {
          id: pendingId,
          tabId: tab.tabId,
          path,
          mimeType: mimeType.split(";")[0]!,
          sizeBytes: bytes,
          createdAt: new Date().toISOString(),
          uploadedAttachmentId: pendingId,
        };
      } catch (cause) {
        throw !crashedBeforeStop && recording.crashed
          ? recorderCrashed("while the recording was finishing")
          : cause;
      } finally {
        // SCIENT-FORK:START — Shared with early discard when a private sign-in begins.
        await retireRecording(tab, recording);
        // SCIENT-FORK:END
      }
    });

  const stopRecordingEncoder = async (recording: Recording, screencastStopped: boolean) => {
    const stopping = recording.encoder.evaluate(() =>
      (globalThis as unknown as EncoderWindow).__t3Recorder.stop(),
    );
    if (screencastStopped) return stopping;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const result = await Promise.race([
      stopping.catch((cause) => (!timedOut && recording.crashed ? Promise.reject(cause) : null)),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve(null);
        }, RECORDING_DOWNLOAD_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    return result;
  };

  // Retire before cleanup so a late queued restart cannot revive this
  // recording. Cleanup acknowledgements must not keep the capture lock.
  const retireRecording = async (tab: ServerTab, recording: Recording) => {
    // SCIENT-FORK:START — A private sign-in may have discarded it already.
    if (tab.recording !== recording) return;
    // SCIENT-FORK:END
    tab.recording = null;
    // SCIENT-FORK: Closing the view calls back here, so the recording is already gone.
    recording.view.close();
    await settleScreencasts([
      recording.session.detach().catch(Function.constVoid),
      recording.encoder.close().catch(Function.constVoid),
    ]);
  };

  let pointerSequence = 0;
  const pointerFor = (tab: ServerTab): ServerBrowserPage.PointerReporter | undefined => {
    if (!hasActiveViewer(tab) && !tab.recording && !tab.desktop) return undefined;
    return async ({ x, y }, phase) => {
      const encoder = tab.recording?.encoder;
      const hasViewer = hasActiveViewer(tab);
      if (!hasViewer && !encoder && !tab.desktop) return;
      // A desktop tab off screen still gets the cursor's position, but nobody sees it glide there.
      const watched =
        hasViewer || encoder || desktopChannel.isShown(tab) || desktopChannel.isRecording(tab);
      const show = (next: "move" | "click") => {
        const sequence = ++pointerSequence;
        for (const viewer of tab.viewers) {
          if (!viewer.paused) viewer.push({ _tag: "pointer", phase: next, x, y, sequence });
        }
        if (tab.desktop)
          runFork(
            desktopChannel.pointer(
              { threadId: tab.threadId, tabId: tab.tabId },
              { phase: next, x, y },
            ),
          );
        return encoder
          ?.evaluate(
            ([px, py, click]) =>
              (globalThis as unknown as EncoderWindow).__t3Recorder?.cursor(px, py, click),
            [x, y, next === "click"] as const,
          )
          .catch(Function.constVoid);
      };
      // A recording dispatches only once its cursor glide lands, so the video and the page agree.
      // The glide starts when the encoder page runs the call, so the wait starts after it has.
      // A closing or stalled encoder never answers, so that wait is capped at one glide.
      const glideMs = encoder ? ServerBrowserPage.RECORDING_CURSOR_GLIDE_MS : AGENT_CURSOR_MOVE_MS;
      const moved = show("move");
      if (watched) {
        await Promise.race([moved, sleepUntil(Date.now() + glideMs)]);
        await sleepUntil(Date.now() + glideMs);
      }
      if (phase !== "click") return;
      void show("click");
      if (watched) await sleepUntil(Date.now() + AGENT_CURSOR_CLICK_LEAD_MS);
    };
  };

  const recordAction = <A>(tab: ServerTab, action: string, run: () => Promise<A>): Promise<A> => {
    const event: {
      -readonly [K in keyof PreviewAutomationActionEvent]: PreviewAutomationActionEvent[K];
    } = {
      id: NodeCrypto.randomUUID(),
      action,
      status: "running",
      startedAt: new Date().toISOString(),
    };
    pushBounded(tab.actionTimeline, event, ACTION_TIMELINE_LIMIT);
    return run().then(
      (result) => {
        event.status = "succeeded";
        event.completedAt = new Date().toISOString();
        return result;
      },
      (cause: unknown) => {
        event.status = "failed";
        event.completedAt = new Date().toISOString();
        event.error = cause instanceof Error ? cause.message.split("\n")[0] : String(cause);
        throw cause;
      },
    );
  };

  // SCIENT-FORK:START — any agent of the thread acts in any of its tabs, as the person can: its
  // own, another session's, unclaimed or the person's. Who opened a tab decides only its cleanup
  // and limits, so an agent acts there in the opener's name. Only a person using it holds it.
  const actingAgent = (tab: ServerTab, agentSessionId: string) =>
    tab.control.agentId ?? agentSessionId;
  // SCIENT-FORK:END

  // SCIENT-FORK:START — A write waits while the person uses the tab and goes on once they
  // pause. A use that outlasts the call's time is handed back, for the agent to look again.
  const yieldToPerson = async (
    tab: ServerTab,
    request: PreviewAutomationRequest,
    deadlineMs: number,
    signInInspection = false,
  ) => {
    const writes = !onlyReads(request);
    if (writes && !(tab.control.agentId === null && personRun(request.agentSessionId))) {
      await tab.human.waitForPerson(deadlineMs - 1000);
      if (tab.human.busy)
        throw new BrowserControlInterrupted({
          reason: "humanControl",
          // An open dialog blocks the look the guidance asks for.
          message: tab.dialog
            ? "A human controls this tab and its dialog. Call preview_dialog again once they pause."
            : tab.human.guidance,
        });
    }
    // A person at a streamed view reserves control synchronously. Once they pause or leave, the
    // owner's next step releases it, drained first. Sign-in bookkeeping is safe meanwhile; only
    // its actual inspection can resume it.
    const temporary = tab.temporaryViewer;
    if (
      temporary &&
      // Any agent the thread lets act takes the tab back with its write; only the owner's look does.
      (writes ||
        ((request.operation === "snapshot" || signInInspection) &&
          tab.control.agentId === request.agentSessionId)) &&
      tab.human.ready &&
      !tab.dialog &&
      !tab.fileChooser
    ) {
      await offPrivateHistory(tab, request, async () => {
        if (
          temporary === tab.temporaryViewer &&
          tab.human.ready &&
          !tab.dialog &&
          !tab.fileChooser &&
          !temporary.selectMenu &&
          temporary.landing === 0 &&
          temporary.pressedButtons.size === 0 &&
          temporary.pressedKeys.size === 0
        ) {
          // The handback drains the work ahead, which can outlast this request. It goes on then.
          const deadline = startDeadline(deadlineMs, "handback");
          await Promise.race([temporary.returnControl(), deadline.passed]).finally(deadline.clear);
        }
      });
    }
    // The person left a page dialog open and paused: an answer is the agent's to give. Control
    // goes back at once; the release's drain waits for the dialog itself.
    if (
      temporary &&
      answersPageDialog(tab, request) &&
      tab.control.agentId === request.agentSessionId &&
      tab.human.ready &&
      !tab.fileChooser
    )
      await offPrivateHistory(tab, request, async () => {
        if (
          temporary === tab.temporaryViewer &&
          tab.control.controller === temporary.id &&
          tab.human.ready
        )
          void temporary.returnControl().catch(Function.constVoid);
      });
  };
  // SCIENT-FORK:END

  const requireTab = async (
    request: PreviewAutomationRequest,
    // SCIENT-FORK:START — a recording start still waiting for the person has not joined the queue.
    deadlineMs: number,
    signInInspection: boolean,
    // SCIENT-FORK:END
  ) => {
    if (!request.agentSessionId)
      throw new BrowserControlInterrupted({
        message: "The agent session is missing. Reconnect the provider.",
      });
    const owned = [...tabs.values()].filter(
      (tab) => tab.threadId === request.threadId && tab.control.agentId === request.agentSessionId,
    );
    if (!request.tabIdExplicit && owned.length > 1)
      throw new BrowserControlInterrupted({
        message:
          "Multiple tabs belong to this agent session. Pass a tabId from preview_open or preview_status tabs.",
        reason: "tabRequired",
      });
    const tab =
      request.tabId === undefined
        ? latestThreadTab(request.threadId, request.agentSessionId)
        : // SCIENT-FORK: A tab whose page can't start is not missing: say why, and keep it.
          await runPromise(
            findTab(request.threadId, request.tabId).pipe(
              Effect.catchTags({
                ServerBrowserTabNotFoundError: () => Effect.void,
                ServerBrowserLaunchError: (error) =>
                  Effect.fail(ServerBrowserPage.toOperationError(error.cause)),
              }),
            ),
          );
    if (!tab) {
      throw new ServerBrowserPage.ServerBrowserOperationError({
        tag: "PreviewAutomationTabNotFoundError",
        message: "No server preview tab is open for this thread. Call preview_open first.",
      });
    }
    if (
      // SCIENT-FORK:START — any agent of the thread acts in any of its tabs, as the person can,
      // and closes one when asked. Scient's own cleanup closes only its own tabs.
      request.operation === "close" &&
      !agentAskedToClose(request) &&
      // SCIENT-FORK:END
      !tab.control.agentMayAct(request.agentSessionId)
    )
      throw new BrowserControlInterrupted({
        // SCIENT-FORK: only a close is refused now.
        message: "This tab belongs to another agent session.",
        reason: "agentMismatch",
      });
    // SCIENT-FORK:START — Scient Browser: a keyed request acts only in a tab of its bound store.
    await checkTabBinding(tab, request);
    // SCIENT-FORK:END
    // SCIENT-FORK:START
    await yieldToPerson(tab, request, deadlineMs, signInInspection);
    if (tab.wake) await wakeTab(tab, request, deadlineMs);
    // SCIENT-FORK:END
    return tab;
  };

  const markUsed = (request: PreviewAutomationRequest) => {
    const now = Date.now();
    for (const tab of tabs.values()) {
      if (
        tab.threadId === request.threadId &&
        (tab.control.agentId === request.agentSessionId || tab.tabId === request.tabId)
      )
        tab.usedAt = now;
    }
  };

  // SCIENT-FORK:START — A paper fetch or account check can share the person's
  // session id. Only observations and exact-value cleanup may continue during edits.
  const signInObservation = (request: PreviewAutomationRequest) =>
    (request.operation === "evaluate" && isAccountsDetection(request.input)) ||
    request.operation === "accountWaitForLoad" ||
    request.operation === "accountHistory" ||
    (request.operation === "accountType" &&
      asRecord(request.input)?.text === "" &&
      typeof asRecord(request.input)?.expected === "string");
  /** Requests that leave the page as it is, unread: to another address, or closing it. */
  const leavesPage = (request: PreviewAutomationRequest) =>
    request.operation === "close" ||
    request.operation === "recordingStop" ||
    (request.operation === "navigate" &&
      (asRecord(request.input)?.url !== undefined ||
        asRecord(request.input)?.target !== undefined)) ||
    (request.operation === "open" && asRecord(request.input)?.url !== undefined);
  /** Dialogs the person left open whose text an agent was already shown. */
  const shownDialogs = new WeakSet<PendingDialog>();
  const onlyReads = (request: PreviewAutomationRequest) =>
    READ_OPERATIONS.has(request.operation) ||
    request.operation === "accountCookies" ||
    // A sign-in joins a tab as it is, the person's own included, before it looks at the page.
    (request.scientSignIn === true &&
      request.operation === "open" &&
      asRecord(request.input)?.url === undefined) ||
    signInObservation(request);
  // An agent leaves a page another device typed into without reading it first, which it can't.
  const leavesGuestPage = (tab: ServerTab, request: PreviewAutomationRequest) =>
    tab.guestDocument && !tab.privateSignIn?.() && leavesPage(request);
  // An HTTP sign-in the person left stays theirs: an agent can't give its credentials anyway.
  const answersPageDialog = (tab: ServerTab, request: PreviewAutomationRequest) =>
    request.operation === "dialog" && tab.dialog !== null && tab.dialog.type !== "auth";
  /** Work that needs no fresh look first: Scient's own, leaving a guest page, a page dialog. */
  const needsNoLook = (tab: ServerTab, request: PreviewAutomationRequest) =>
    scientOwnWork(request) ||
    leavesGuestPage(tab, request) ||
    answersPageDialog(tab, request) ||
    // Closing reads nothing, so a person who has left needs no fresh look; one still at it wins.
    agentAskedToClose(request);
  const writeGuard = (tab: ServerTab, request: PreviewAutomationRequest) => {
    if (onlyReads(request)) return Function.constVoid;
    const own = needsNoLook(tab, request);
    // In the person's own tab Scient acts on what they just did, a click or a password: no pause.
    const theirs = tab.control.agentId === null && personRun(request.agentSessionId);
    if (own && !theirs) tab.human.settle();
    const check = theirs
      ? Function.constVoid
      : tab.human.assertWritable(own || request.scientSignIn, request.input);
    const assertCurrent = () => {
      check();
      if (!request.scientSignIn && tab.privateSignIn?.())
        throw new BrowserControlInterrupted({
          reason: "humanControl",
          message: "The user is signing in on this tab. Wait for scient_account_sign_in.",
        });
    };
    assertCurrent();
    return assertCurrent;
  };
  /**
   * Stop cancels pending agent input, including a requested tab close. Scient's own cleanup
   * still finishes what it began.
   */
  const refuseAfterStop = (
    request: PreviewAutomationRequest & {
      readonly [PreviewAutomationBroker.callerSignal]?: AbortSignal;
    },
  ) => {
    if (
      request[PreviewAutomationBroker.callerSignal]?.aborted &&
      !onlyReads(request) &&
      !scientOwnWork(request) &&
      request.scientSignIn !== true
    )
      throw new BrowserControlInterrupted({
        message: "The call was stopped, so nothing more was sent.",
      });
  };
  // SCIENT-FORK:END

  // SCIENT-FORK: Record the same implicit target requireTab picks before a handoff can change it.
  const recordingTabId = (request: PreviewAutomationRequest) =>
    request.tabId ?? latestThreadTab(request.threadId, request.agentSessionId)?.tabId;

  const runOperation = async (
    request: PreviewAutomationRequest & {
      readonly [PreviewAutomationBroker.onEvaluationTarget]?: (tabId: string) => void;
      // SCIENT-FORK
      readonly [PreviewAutomationBroker.callerSignal]?: AbortSignal;
    },
    deadlineMs: number,
    signal: AbortSignal,
  ): Promise<unknown> => {
    const input = request.input;
    // SCIENT-FORK:START — Scient Browser: a tab asleep since a restart is no keyed task's.
    const keyed = persistentKeyOf(input) !== undefined;
    if (request.tabId !== undefined && (keyed || request.operation === "close")) {
      const sleeping = (await sleepingTabs(request.threadId)).find(
        ({ tabId }) => tabId === request.tabId,
      );
      if (sleeping && keyed) {
        if (request.tabIdExplicit) throw persistentBindingRefused("otherStore");
        return runOperation({ ...request, tabId: undefined }, deadlineMs, signal);
      }
      // Closed as it is, without a page.
      const own = sleeping?.automationOwner === request.agentSessionId;
      if (sleeping && (own || agentAskedToClose(request))) {
        if (agentAskedToClose(request)) refuseAfterStop(request);
        await runPromise(manager.close({ threadId: request.threadId, tabId: sleeping.tabId }));
        return {};
      }
    }
    // SCIENT-FORK:END
    switch (request.operation) {
      // SCIENT-FORK:START — sent upstream: status reconnects like the other operations, or
      // the broker forgets the agent's tab after a desktop detach.
      case "status": {
        const requested =
          request.tabId === undefined
            ? latestThreadTab(request.threadId, request.agentSessionId)
            : ((await runPromise(
                findTab(request.threadId, request.tabId).pipe(
                  Effect.catchTags({
                    ServerBrowserTabNotFoundError: () => Effect.void,
                  }),
                ),
              )) ?? undefined);
        const current =
          requested ??
          (request.tabIdExplicit
            ? undefined
            : latestThreadTab(request.threadId, request.agentSessionId));
        // Another request's tab can't stand in for this one's.
        const key = persistentKeyOf(input);
        if (current && key !== undefined) {
          if (!request.tabIdExplicit && tabBindingOf(current)?.key !== key)
            return statusWithTitle(undefined, request.agentSessionId);
          await checkTabBinding(current, request);
        }
        if (asRecord(input)?.urlOnly === true) {
          current?.control.assertOpen();
          return { url: current ? statusUrlOf(current) : null };
        }
        // SCIENT-FORK: Wait only for the interrupted tool, never inside the tab queue.
        if (current && asRecord(input)?.waitForQuiet === true)
          await current.human.waitForQuiet(
            () => intervention(current) === "waiting",
            deadlineMs - 1000,
          );
        return statusWithTitle(current, request.agentSessionId);
      }
      // SCIENT-FORK:END
      case "open": {
        if (!request.agentSessionId)
          throw new BrowserControlInterrupted({
            message: "The agent session is missing. Reconnect the provider.",
          });
        const open = input as PreviewAutomationOpenInput;
        const url = open.url === undefined ? undefined : normalizePreviewUrl(open.url);
        const reuse = open.reuseExistingTab ?? true;
        // SCIENT-FORK:START — Scient Browser: an open that downloads returns the file.
        const openedAt = performance.now();
        let download: PreviewAutomationDownload | undefined;
        // SCIENT-FORK:END
        // SCIENT-FORK:START — Scient Browser: a keyed open keeps the key's profile and tabs.
        const persistentKey = persistentKeyOf(input);
        const binding =
          persistentKey === undefined
            ? undefined
            : await bindPersistentKey(persistentKey, open.profileId);
        // SCIENT-FORK:END
        if (
          reuse &&
          !request.tabIdExplicit &&
          [...tabs.values()].filter(
            (tab) =>
              tab.threadId === request.threadId && tab.control.agentId === request.agentSessionId,
          ).length > 1
        )
          throw new BrowserControlInterrupted({
            message: "Multiple tabs are open. Pass tabId or reuseExistingTab=false.",
            reason: "tabRequired",
          });

        const found =
          reuse && request.tabId !== undefined
            ? await runPromise(
                findTab(request.threadId, request.tabId, (snapshot) =>
                  // Only a tab the agent named or owns gets reused, so do not wait for another.
                  request.tabIdExplicit || snapshot.automationOwner === request.agentSessionId
                    ? ensureTabUnlessStalled(snapshot)
                    : Promise.reject(new ServerBrowserTabNotFoundError(snapshot)),
                ).pipe(
                  Effect.catchTags({
                    ServerBrowserTabNotFoundError: () => Effect.void,
                    ServerBrowserLaunchError: (error) =>
                      Effect.fail(
                        ServerBrowserPage.isServerBrowserOperationError(error.cause)
                          ? error.cause
                          : error,
                      ),
                  }),
                ),
              )
            : undefined;
        if (reuse && request.tabIdExplicit && !found) {
          const { sessions } = await runPromise(
            manager.list({ threadId: ThreadId.make(request.threadId) }),
          );
          const desktop = sessions.some(
            (session) => session.tabId === request.tabId && session.runtime !== "server",
          );
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: desktop ? "PreviewAutomationExecutionError" : "PreviewAutomationTabNotFoundError",
            message: desktop
              ? "This tab belongs to the desktop runtime. This environment's server browser cannot control desktop tabs. Omit tabId to open a server tab instead."
              : "The requested server preview tab does not exist.",
            // SCIENT-FORK: a fixed reason analytics keep.
            ...(desktop ? { detail: { failureClass: "desktop_tab_on_server" } } : {}),
          });
        }
        // Reusing another session's tab requires explicit tabId; reading it grants no implicit takeover.
        // SCIENT-FORK:START — Scient Browser: a keyed open reuses only a tab of the same key and store.
        const owned =
          found && (request.tabIdExplicit || found.control.agentId === request.agentSessionId)
            ? found
            : undefined;
        const ownedBinding = owned && tabBindingOf(owned);
        const reusable =
          binding === undefined ||
          (ownedBinding?.key === binding.key && sameBinding(ownedBinding.binding, binding.binding));
        if (owned && !reusable && request.tabIdExplicit)
          throw persistentBindingRefused("otherStore", binding?.binding.profileId);
        const existing = reusable ? owned : undefined;
        // SCIENT-FORK:END
        const navigationTimeout = Math.min(request.timeoutMs, NAVIGATION_TIMEOUT_MS);
        // SCIENT-FORK:START — Scient Browser: a keyed open uses only the key's bound server store.
        const profileId = existing
          ? undefined
          : (binding?.binding.profileId ?? resolveOpenProfile(open.profileId));
        // SCIENT-FORK:END
        // SCIENT-FORK
        refuseAfterStop(request);
        if (!existing) closeIdleAgentTabs();
        const tab =
          existing ??
          (await runPromise(
            openTab(
              {
                threadId: request.threadId,
                // SCIENT-FORK: The server loads the first page, so a download from it is the agent's.
                ...(url ? { firstUrl: url } : {}),
                ...(profileId === undefined ? {} : { profileId }),
                viewport: defaultViewport,
                runtime: "server",
                reveal: false,
                automationOwner: request.agentSessionId,
                // SCIENT-FORK: an opening trial belongs to its request until Accounts receives it.
                ...(isHujiTrial(request.threadId, profileId)
                  ? {
                      beforePublish: (snapshot: PreviewSessionSnapshot) =>
                        trialOpens.set(request, snapshot.tabId),
                    }
                  : {}),
                // SCIENT-FORK:START — Scient Browser: a keyed open uses only the key's bound server store.
                ...(binding === undefined ? {} : { binding }),
                // SCIENT-FORK:END
              },
              // SCIENT-FORK
              { reclaimIdleSlot: true, checkOpen: () => refuseAfterStop(request) },
            ),
          ));
        if (existing?.dialog)
          throw new BrowserControlInterrupted({
            message:
              "A browser dialog is pending. Read preview_status and use preview_dialog first.",
            reason: "dialogPending",
          });
        // SCIENT-FORK:START — The person in a tab it reuses goes first, as for any other step.
        if (existing) await yieldToPerson(existing, request, deadlineMs);
        // Scient Accounts: nothing from a tab where a code Scient typed may show.
        if (existing?.wake) await wakeTab(existing, request, deadlineMs);
        const agentSessionId = request.agentSessionId;
        // Once the page is open, a person who began using it keeps it as they have it. The agent
        // still gets the tab, whose status asks it to look first.
        let opened = existing === undefined;
        const keptByPerson = async (cause: unknown) => {
          if (
            !opened ||
            !isControlInterrupted(cause) ||
            (cause.reason !== "humanControl" && cause.reason !== "interrupted")
          )
            throw cause;
          const status = await statusWithTitle(tab, agentSessionId);
          return download === undefined ? status : { ...status, download };
        };
        let assertCurrent: () => void;
        try {
          assertCurrent = writeGuard(tab, request);
        } catch (cause) {
          return await keptByPerson(cause);
        }
        // A sign-in joins an agent's tab whose person is still at its streamed view: joining only
        // observes, and its first look waits for their pause.
        const joinsPerson =
          existing !== undefined &&
          onlyReads(request) &&
          tab.temporaryViewer !== null &&
          tab.control.controller === tab.temporaryViewer.id;
        const agentOffPrivateHistory = <A>(
          run: () => Promise<A>,
          deadline: number,
          leavesPage: boolean,
        ) =>
          offPrivateHistory(tab, request, () =>
            joinsPerson
              ? tab.control.observe(run)
              : tab.control.agent(actingAgent(tab, agentSessionId), run, deadline, leavesPage),
          );
        return agentOffPrivateHistory(
          // SCIENT-FORK:END
          async () => {
            // SCIENT-FORK: Check again after the private-history lookup and queue.
            assertCurrent();
            // A new tab's first page may already show a dialog; report it.
            if (tab.dialog && existing)
              throw new BrowserControlInterrupted({
                message:
                  "A browser dialog is pending. Read preview_status and use preview_dialog first.",
                reason: "dialogPending",
              });
            if (existing) {
              // SCIENT-FORK:START — A navigation held for the person is refused if they go on.
              if (url) {
                const input = keepInterruption(() => {
                  refuseAfterStop(request);
                  assertCurrent();
                });
                tab.guardInput = input.check;
                try {
                  download = await input.run(() =>
                    navigate(tab, url, "load", navigationTimeout, undefined, input.check),
                  );
                } finally {
                  tab.guardInput = Function.constVoid;
                }
                opened = true;
              }
              // SCIENT-FORK:END
            } else {
              // A failed open returns no tabId; a leftover hidden tab would block later reuse.
              await Promise.resolve(tab.initialNavigation)
                .then(async () => {
                  if (url && !tab.dialog) {
                    const loaded = settleOnAuth(tab, () =>
                      tab.page.waitForLoadState("load", { timeout: navigationTimeout }),
                    );
                    await ServerBrowserPage.orDialog(tab.page, loaded, Function.constVoid).catch(
                      Function.constVoid,
                    );
                  }
                  assertNavigationSucceeded(tab);
                })
                .catch(async (cause: unknown) => {
                  // Playwright rejects downloads too; their tab must survive to save the file.
                  if (cause instanceof Error && cause.message.includes("Download is starting")) {
                    // SCIENT-FORK:START — Scient Browser: an open that downloads returns the file.
                    // Every navigation of a tab the open made is the open's.
                    download = await tab.actionDownloads.after(
                      { since: openedAt, navigation: 0 },
                      deadlineMs - DOWNLOAD_ANSWER_MARGIN_MS,
                      () => true,
                    );
                    if (download) return;
                    // SCIENT-FORK:END
                    throw cause;
                  }
                  // SCIENT-FORK: Even a short gesture makes this the person's tab to keep.
                  if (tab.human.usedByPerson)
                    throw new BrowserControlInterrupted({
                      reason: "humanControl",
                      message: tab.human.guidance,
                    });
                  assertCurrent();
                  await runPromise(manager.close({ threadId: tab.threadId, tabId: tab.tabId }));
                  dropTab(tab, false);
                  throw cause;
                });
            }
            const reveal = open.open ?? open.show;
            // SCIENT-FORK:START — explicit hidden opens also publish a fresh presentation intent.
            refuseAfterStop(request);
            assertCurrent();
            const { offscreen } = await runPromise(
              manager.requestReveal({
                threadId: tab.threadId,
                tabId: tab.tabId,
                force: reveal === true,
                reveal: reveal !== false,
              }),
            );
            // SCIENT-FORK:END
            if (reveal === true && !isVisible(tab, true)) {
              const remainingMs = Math.max(0, deadlineMs - performance.now());
              const { promise, resolve } = Promise.withResolvers<void>();
              tab.onViewerActive = resolve;
              const viewer = Effect.promise(() => promise);
              if (tab.desktop === null) {
                await runPromise(
                  Effect.timeoutOption(viewer, Math.min(REVEAL_VIEWER_WAIT_MS, remainingMs)),
                );
              } else {
                await runPromise(
                  Effect.raceAllFirst([
                    viewer,
                    offscreen.pipe(
                      Effect.andThen(() => (tab.viewers.size === 0 ? Effect.void : Effect.never)),
                    ),
                    desktopChannel.awaitShown(
                      tab,
                      Math.min(REVEAL_DESKTOP_SHOWN_WAIT_MS, remainingMs),
                    ),
                  ]),
                );
              }
              tab.onViewerActive = null;
            }
            // SCIENT-FORK:START — Scient Browser: an open that downloads returns the file.
            const status = await statusWithTitle(tab, request.agentSessionId, reveal === true);
            return download === undefined ? status : { ...status, download };
            // SCIENT-FORK:END
          },
          deadlineMs,
          Boolean(existing && url),
          // SCIENT-FORK
        ).catch(keptByPerson);
      }
      case "recordingStop": {
        if (
          !request.tabIdExplicit &&
          [...tabs.values()].filter(
            (candidate) =>
              candidate.threadId === request.threadId &&
              candidate.control.agentId === request.agentSessionId,
          ).length > 1
        )
          throw new BrowserControlInterrupted({
            message:
              "Multiple tabs belong to this agent session. Pass a tabId from preview_open or preview_status tabs.",
            reason: "tabRequired",
          });
        // SCIENT-FORK:START — Without a broker assignment our tab may still be reopening.
        // An assigned tab already has a target, even when the caller didn't name it.
        const earlierStarts = [...startsFindingTab];
        const remaining: typeof earlierStarts = [];
        for (const start of earlierStarts) {
          if (start.request.threadId !== request.threadId) continue;
          if (
            request.tabId === undefined &&
            start.request.agentSessionId === request.agentSessionId
          )
            await start.found.catch(Function.constVoid);
          else remaining.push(start);
        }
        const currentTabId = recordingTabId(request);
        const target =
          currentTabId === undefined ? undefined : tabs.get(tabKey(request.threadId, currentTabId));
        const matching = remaining.filter((start) => start.tabId === currentTabId);
        const fallback =
          !request.tabIdExplicit &&
          !target?.recording &&
          !target?.pendingRecordingStarts &&
          !matching.length;
        // A start that came first joins its tab's queue before this stop looks for it.
        for (const start of fallback ? remaining : matching)
          await start.found.catch(Function.constVoid);
        const targetTabId = recordingTabId(request);
        // SCIENT-FORK:END
        const recordings = [...tabs.values()].filter(
          (candidate) =>
            candidate.threadId === request.threadId &&
            (candidate.recording || candidate.pendingRecordingStarts > 0),
        );
        const tab =
          recordings.find((candidate) => candidate.tabId === targetTabId) ??
          (!request.tabIdExplicit && recordings.length === 1 ? recordings[0] : undefined);
        if (!tab) {
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationRecordingNotActiveError",
            message: "No recording is active for this thread.",
          });
        }
        // A stop cannot act twice (a retry finds no recording);
        // dropping a late one would leave capture running.
        // SCIENT-FORK:START — Scient Accounts: nothing from a tab where a code Scient typed may show.
        bindingForRequest(tab, request);
        return offPrivateHistory(tab, request, () =>
          tab.control.agent(actingAgent(tab, request.agentSessionId ?? ""), () =>
            stopRecording(tab),
          ),
        );
        // SCIENT-FORK:END
      }
    }
    // SCIENT-FORK:START — include the handoff in the wait for an earlier recording start.
    const signInRead = request.scientSignIn === true && signInObservation(request);
    const signInInspection = signInRead && request.operation === "evaluate";
    const found = requireTab(request, deadlineMs, signInInspection);
    const start =
      request.operation === "recordingStart"
        ? { request, tabId: recordingTabId(request), found }
        : undefined;
    if (start) startsFindingTab.add(start);
    // SCIENT-FORK:END
    let tab: ServerTab;
    try {
      tab = await found;
    } finally {
      if (start) startsFindingTab.delete(start);
    }
    // SCIENT-FORK:START
    const assertCurrent = writeGuard(tab, request);
    const resume = request.operation === "snapshot" && asRecord(input)?.resumeAfterGesture === true;
    if (resume && !tab.control.agentCanActNow(actingAgent(tab, request.agentSessionId!)))
      throw new BrowserControlInterrupted();
    // SCIENT-FORK:END
    request[PreviewAutomationBroker.onEvaluationTarget]?.(tab.tabId);
    // Closing must unblock an action waiting on a dialog, without queueing behind it.
    if (request.operation === "close") {
      // SCIENT-FORK:START — the agent closes the person's own tab when asked; Scient's cleanup doesn't.
      if (tab.control.agentId === null && !agentAskedToClose(request))
        throw new BrowserControlInterrupted({
          message: "This tab has no agent owner. Ask the user to close it in the browser panel.",
          reason: "unclaimedTab",
        });
      // SCIENT-FORK:END
      if (tab.control.controller !== null)
        throw new BrowserControlInterrupted({
          message: "A human controls this tab.",
          reason: "humanControl",
        });
      // SCIENT-FORK:START — Scient Accounts: nothing from a tab where a code Scient typed may show.
      return offPrivateHistory(tab, request, async () => {
        if (agentAskedToClose(request)) refuseAfterStop(request);
        assertCurrent();
        await runPromise(manager.close({ threadId: tab.threadId, tabId: tab.tabId }));
        dropTab(tab, false);
        return {};
      });
      // SCIENT-FORK:END
    }
    // Resolve dialogs outside the queue, with ownership checked, to unblock waiting clicks.
    if (request.operation === "dialog") {
      if (tab.control.controller !== null)
        throw new BrowserControlInterrupted({
          message: "A human controls this tab.",
          reason: "humanControl",
        });
      const response = input as PreviewAutomationDialogInput;
      if (tab.dialog?.type === "auth" && response.accept)
        throw new BrowserControlInterrupted({
          message: "Enter HTTP sign-in credentials in the Browser panel.",
          reason: "dialogPending",
        });
      const { dialogId, accept, promptText, authChallengeId } = response;
      // SCIENT-FORK:START — Scient Accounts: nothing from a tab where a code Scient typed may show.
      return offPrivateHistory(tab, request, async () => {
        refuseAfterStop(request);
        assertCurrent();
        // A dialog the person left: the agent reads what it asks before answering it.
        const left = tab.dialog;
        if (left && tab.human.paused && !tab.guestDocument && !shownDialogs.has(left)) {
          shownDialogs.add(left);
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationExecutionError",
            message: `The person left this ${left.type} dialog open: "${left.message.slice(0, 500)}". Answer it with preview_dialog if that is right, then call preview_snapshot.`,
          });
        }
        await resolveDialog(tab, { dialogId, accept, promptText, authChallengeId });
        return statusWithTitle(tab, request.agentSessionId);
      });
      // SCIENT-FORK:END
    }
    // SCIENT-FORK: any agent of the thread acts in the tab.
    const agentSessionId = actingAgent(tab, request.agentSessionId!);

    // SCIENT-FORK: Let the trusted sign-in engine observe a challenge during handoff.
    if (
      (READ_OPERATIONS.has(request.operation) || signInRead) &&
      !tab.control.agentCanActNow(agentSessionId)
    ) {
      return tab.control.observe(async () => {
        if (tab.dialog)
          throw new BrowserControlInterrupted({
            message: "A browser dialog is pending. Read preview_status.",
            reason: "dialogPending",
          });
        // SCIENT-FORK:START — Scient Accounts: no agent operation where a code Scient typed may show.
        return offPrivateHistory(tab, request, () =>
          executeTabOperation(tab, request, deadlineMs, signal),
        );
        // SCIENT-FORK:END
      });
    }
    const acting = tab.control.agent(
      agentSessionId,
      async () => {
        if (tab.dialog)
          throw new BrowserControlInterrupted({
            message:
              "A browser dialog is pending. Read preview_status and use preview_dialog first.",
            reason: "dialogPending",
          });
        const generation = tab.control.generation;
        // SCIENT-FORK: Scient's own evaluations only read; the agent's own script may act.
        tab.agentOperating =
          !READ_OPERATIONS.has(request.operation) &&
          !signInRead &&
          (request.operation !== "evaluate" || request.scientAgentScript === true);
        // SCIENT-FORK:START
        const input = keepInterruption(() => {
          refuseAfterStop(request);
          assertCurrent();
        });
        tab.guardInput = input.check;
        tab.inputDeadline = Date.now() + (deadlineMs - performance.now());
        // SCIENT-FORK:END
        updateFileChooserInterception(tab);
        try {
          // SCIENT-FORK:START — Scient Accounts: no agent operation where a code Scient typed may show.
          const execute = () =>
            offPrivateHistory(tab, request, () => {
              input.check();
              return input.run(() =>
                executeTabOperation(tab, request, deadlineMs, signal, input.check),
              );
            });
          // A failed or withheld snapshot cannot hand the page back.
          if (signInInspection) return await tab.human.observe(execute, true);
          if (resume) return await tab.human.resume(execute);
          return await (request.operation === "snapshot" && !accountsOwnRequest(request)
            ? tab.human.observe(execute)
            : execute());
          // SCIENT-FORK:END
        } finally {
          tab.agentOperating = false;
          // SCIENT-FORK:START
          if (!READ_OPERATIONS.has(request.operation)) noteAction(tab.page);
          tab.guardInput = Function.constVoid;
          tab.inputDeadline = undefined;
          // SCIENT-FORK:END
          updateFileChooserInterception(tab);
          if (generation !== tab.control.generation) ServerBrowserPage.invalidateRefs(tab.page);
        }
      },
      deadlineMs,
      request.operation === "navigate",
    );
    if (request.operation !== "recordingStart") return acting;
    tab.pendingRecordingStarts += 1;
    return acting.finally(() => {
      tab.pendingRecordingStarts -= 1;
    });
  };

  // SCIENT-FORK:START — Scient Accounts: nothing from a tab where a code Scient typed may show,
  // an agent's error included; Scient's own work and the person's own runs go ahead.
  const offPrivateHistory = <A>(
    tab: ServerTab,
    request: PreviewAutomationRequest,
    run: () => Promise<A>,
  ) =>
    (request.scientSignIn === true && request.operation !== "snapshot") ||
    (accountsOwnRequest(request) && !tab.privateSignIn?.())
      ? run()
      : outsidePrivateHistory(tab, () => offGuestPage(tab, request, run));

  /** What a shared sign-in's visitor typed stays on its page: agents only leave it, never Back. */
  const offGuestPage = async <A>(
    tab: ServerTab,
    request: PreviewAutomationRequest,
    run: () => Promise<A>,
  ) => {
    // Dismissing a dialog shows nothing and lets the agent leave the page.
    const dismisses = request.operation === "dialog" && asRecord(request.input)?.accept === false;
    if (tab.guestDocument && !leavesPage(request) && !dismisses)
      throw new ServerBrowserPage.ServerBrowserOperationError({
        tag: "PreviewAutomationExecutionError",
        message:
          "Someone finished a step on this page from another device, and what they typed may still be on it. Open the page again with preview_navigate before reading or using it.",
      });
    if (!tab.guestDocument) {
      await forgetGuestHistory(tab);
      return run();
    }
    const result = await run();
    if (!tab.guestDocument) await forgetGuestHistory(tab);
    return result;
  };
  const forgetGuestHistory = async (tab: ServerTab) => {
    if (!tab.guestHistory || tab.closing || tab.page.isClosed()) return;
    await tab.cdp.send("Page.resetNavigationHistory");
    tab.guestHistory = false;
  };
  // SCIENT-FORK:END

  const executeTabOperation = async (
    tab: ServerTab,
    // SCIENT-FORK: A cancelled script or wait leaves the tab's queue at once.
    request: PreviewAutomationRequest & {
      readonly [PreviewAutomationBroker.callerSignal]?: AbortSignal;
    },
    deadlineMs: number,
    signal: AbortSignal,
    // SCIENT-FORK:START
    assertCurrent: () => void = Function.constVoid,
    // SCIENT-FORK:END
  ) => {
    // One deadline for the whole action. Time spent queued behind other work, or waiting for a page
    // that wakes up, counts against it.
    const timeoutMs = Math.max(1, Math.floor(deadlineMs - performance.now()));
    const input: unknown = { ...(request.input as object), timeoutMs };
    switch (request.operation) {
      // SCIENT-FORK:START — Scient Accounts: keep credential fills out of action errors and read HttpOnly cookies.
      case "accountCookies":
        return readAccountCookies(tab.cdp, input);
      case "accountClearCookies":
        return clearAccountCookies(tab.cdp, input);
      case "accountWriteCookie":
        return writeAccountCookie(tab.cdp, input);
      case "accountType":
        return typeAccountValue(
          tab.page,
          tab.cdp,
          input,
          tab.recording !== null,
          () => tab.dialog,
          assertCurrent,
        );
      case "accountWaitForLoad":
        return waitForAccountPage(tab.page, input, timeoutMs);
      case "accountHistory":
        return accountHistory(tab.page, tab.cdp, input);
      // SCIENT-FORK:END
      // SCIENT-FORK:START — Scient Browser: request details for agents studying a site.
      case "networkList":
        return networkStudyOf(tab.page).list((input as { filter?: string }).filter);
      case "networkRequest":
        return networkStudyOf(tab.page).detail((input as { requestId: string }).requestId);
      // SCIENT-FORK:END
      case "navigate": {
        const navigateInput = request.input as PreviewAutomationNavigateInput;
        // SCIENT-FORK: A navigation that downloads returns the file.
        const download = await recordAction(tab, "navigate", () =>
          navigate(
            tab,
            resolveNavigationUrl(navigateInput),
            navigateInput.readiness ?? "load",
            navigateInput.timeoutMs ?? request.timeoutMs,
            // When the request came in.
            deadlineMs - request.timeoutMs,
            // SCIENT-FORK
            assertCurrent,
          ),
        );
        // SCIENT-FORK:START — Scient Browser: a navigation that downloads returns the file.
        const status = await statusWithTitle(
          tab,
          request.agentSessionId,
          PreviewAutomationBroker.explicitReveal in navigateInput,
        );
        return download === undefined ? status : { ...status, download };
        // SCIENT-FORK:END
      }
      case "resize": {
        const setting = resolvePreviewViewport(input as PreviewAutomationResizeInput);
        const from = fixedViewportSize(tab.setting);
        const to = fixedViewportSize(setting);
        const drawn = tab.desktopResize.promise;
        await runPromise(
          manager.resize({ threadId: tab.threadId, tabId: tab.tabId, viewport: setting }),
        );
        await applySetting(tab, setting);
        if (!tab.desktop) {
          return {
            tabId: tab.tabId,
            setting,
            viewport: currentPageSize(tab) ?? UNATTACHED_FILL_VIEWPORT,
          };
        }
        const changed =
          tab.desktopResizeUndrawn || from?.width !== to?.width || from?.height !== to?.height;
        const remainingMs = () => Math.max(0, deadlineMs - performance.now());
        const within = <A>(promise: Promise<A>, ms: number) =>
          runPromise(
            Effect.promise(() => promise).pipe(
              Effect.timeoutOption(ms),
              Effect.map(Option.getOrNull),
            ),
          );
        // The desktop draws the new size after the session update; its page resize says it has.
        // Half the time left keeps room for the read, which runs even if nothing was drawn,
        // because a page can keep another size than the one asked for.
        let undrawn = false;
        if (changed) {
          // Electron resizes no hidden guest it does not paint; a pending capture makes the desktop paint it.
          let waiting = true;
          void (async () => {
            while (waiting && !tab.closing) {
              await tab.cdp.send("Page.captureScreenshot", DESKTOP_PAINT_CAPTURE);
            }
          })().catch(Function.constVoid);
          try {
            undrawn =
              (await within(
                drawn.then(() => true),
                Math.min(DESKTOP_RESIZE_WAIT_MS, remainingMs() / 2),
              )) === null;
          } finally {
            waiting = false;
          }
        }
        const changes = tab.desktopViewportChanges;
        const measured = await within(measureDesktopViewport(tab), remainingMs());
        // A window that does not paint, such as a minimized one, never draws the new size.
        // Fill asks for no size, so only a fixed one can be missed.
        tab.desktopResizeUndrawn =
          undrawn &&
          to !== null &&
          (measured?.width !== to.width || measured?.height !== to.height);
        if (tab.desktopResizeUndrawn) {
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationExecutionError",
            message:
              "The desktop did not draw the page at the new size. Show or restore the Scient window and try again.",
          });
        }
        // Only a read after the draw, with no page resize or load during it, measures this resize.
        return {
          tabId: tab.tabId,
          setting,
          ...(measured && tab.desktopViewportChanges === changes ? { viewport: measured } : {}),
        };
      }
      case "setColorScheme": {
        const { colorScheme } = input as PreviewAutomationSetColorSchemeInput;
        const snapshot = await runPromise(
          manager.adjust({ threadId: tab.threadId, tabId: tab.tabId, colorScheme }),
        );
        await applyRendering(tab, snapshot);
        return { tabId: tab.tabId, colorScheme };
      }
      case "snapshot": {
        // SCIENT-FORK
        const snapshotInput = input as ServerBrowserPage.SnapshotRequest | undefined;
        const rendering = {
          ...tab,
          renderScale: tab.desktop ? "display" : RENDER_SCALE,
          // SCIENT-FORK
          deadlineMs,
          query: snapshotInput?.query,
          otherBytes: snapshotInput?.otherBytes,
          fullScreenshot: snapshotInput?.fullScreenshot,
        } as const;
        const snapshot = await withScreencastsPaused<
          | PreviewAutomationSnapshot
          | PreviewAutomationSnapshotMetadata
          | PreviewAutomationSnapshotPixels
        >(tab, () =>
          snapshotInput?.pixelsRequired === false
            ? ServerBrowserPage.snapshotMetadata(rendering)
            : snapshotInput?.pageDetailsRequired === false
              ? ServerBrowserPage.snapshotPixels(rendering)
              : ServerBrowserPage.snapshot(rendering),
        );
        let complete = snapshot;
        // A screenshot-only snapshot has no page details to complete.
        if ("networkEntries" in snapshot) {
          // Any navigation the server heard start is recorded in full.
          if (
            (tab.desktop || tab.openerTabId !== undefined) &&
            tab.navigationGeneration === 0 &&
            !tab.guestDocument &&
            !tab.privateSignIn?.()
          ) {
            const earlier = await ServerBrowserPage.earlierRequests(tab.page, tab.networkEntries);
            if (earlier && tab.navigationGeneration === 0) tab.earlierRequests = earlier;
          }
          complete = {
            ...snapshot,
            networkEntries: [...tab.earlierRequests, ...snapshot.networkEntries].slice(
              -ServerBrowserPage.DIAGNOSTIC_BUFFER_LIMIT,
            ),
          };
        }
        const loadError = loadErrorOf(tab);
        return loadError ? { ...complete, url: loadError.url, loadError } : complete;
      }
      case "click": {
        // SCIENT-FORK:START — Scient Accounts: a typed key is sent from its isolated world.
        const keySent = accountsWorldDispatch(tab.page, tab.cdp, input, deadlineMs, assertCurrent);
        if (keySent) return keySent;
        // SCIENT-FORK:END
        // SCIENT-FORK: a point in the snapshot image becomes a page point.
        const clickInput = await ServerBrowserPage.fromScreenshotPixels(
          screenshotRendering(tab),
          input as PreviewAutomationClickInput,
        );
        // SCIENT-FORK:START — Scient Browser: a click that downloads returns the file.
        const clickedAt = performance.now();
        const generation = tab.navigationGeneration;
        // SCIENT-FORK:END
        // SCIENT-FORK
        const { downloadLink, pending } = await recordAction(tab, "click", () =>
          // SCIENT-FORK
          ServerBrowserPage.click(
            tab.page,
            clickInput,
            pointerFor(tab),
            assertCurrent,
            request[PreviewAutomationBroker.callerSignal],
          ),
        );
        // SCIENT-FORK:START — Scient Browser: a click that downloads returns the file.
        // A dialog the click opened stops the page until it is answered.
        if (tab.dialog) return { dialog: dialogStatus(tab) };
        // A navigation the click started may still turn out to be a download, and a download
        // link's file starts without one.
        const download = await tab.actionDownloads.after(
          { since: clickedAt, navigation: generation },
          deadlineMs - DOWNLOAD_ANSWER_MARGIN_MS,
          () =>
            downloadLink === true ||
            (tab.navigationGeneration > generation &&
              tab.settledGeneration < tab.navigationGeneration),
        );
        if (download !== undefined) return { download };
        return pending ? { observationWarning: ServerBrowserPage.CLICK_PENDING } : undefined;
        // SCIENT-FORK:END
      }
      case "hover":
        return recordAction(tab, "hover", async () =>
          // SCIENT-FORK
          ServerBrowserPage.hover(
            tab.page,
            await ServerBrowserPage.fromScreenshotPixels(
              screenshotRendering(tab),
              input as PreviewAutomationHoverInput,
            ),
            pointerFor(tab),
            assertCurrent,
          ),
        );
      case "select":
        return recordAction(tab, "select", () =>
          // SCIENT-FORK
          ServerBrowserPage.select(tab.page, input as PreviewAutomationSelectInput, assertCurrent),
        );
      case "drag":
        return recordAction(tab, "drag", () =>
          // SCIENT-FORK
          ServerBrowserPage.drag(
            tab.page,
            input as PreviewAutomationDragInput,
            pointerFor(tab),
            assertCurrent,
          ),
        );
      case "upload":
        return recordAction(tab, "upload", () =>
          // SCIENT-FORK
          uploadFiles(tab, input as PreviewAutomationUploadInput, assertCurrent),
        );
      case "type":
        return recordAction(tab, "type", () =>
          // SCIENT-FORK
          ServerBrowserPage.type(tab.page, input as PreviewAutomationTypeInput, assertCurrent),
        );
      case "press":
        // SCIENT-FORK:START — Scient Accounts: a typed key is sent from its isolated world.
        return (
          accountsWorldDispatch(tab.page, tab.cdp, input, deadlineMs, assertCurrent) ??
          // SCIENT-FORK:END
          recordAction(
            tab,
            "press",
            () =>
              // SCIENT-FORK:START — Clipboard shortcuts use the tab's own clipboard.
              PageClipboard.press(
                tab.page,
                input as PreviewAutomationPressInput,
                host.platform,
                timeoutMs,
                assertCurrent,
              ),
            // SCIENT-FORK:END
          )
        );
      case "scroll":
        return recordAction(
          tab,
          "scroll",
          () =>
            // SCIENT-FORK:START — Wheel input at the target, shown with the agent's pointer.
            ServerBrowserPage.scroll(
              tab.page,
              input as PreviewAutomationScrollInput,
              timeoutMs,
              pointerFor(tab),
              assertCurrent,
            ),
          // SCIENT-FORK:END
        );
      // SCIENT-FORK:START — Each tab's own clipboard.
      case "paste":
        return recordAction(tab, "paste", () =>
          PageClipboard.paste(
            tab.page,
            (input as PreviewAutomationPasteInput).formats,
            Math.max(1, Math.floor(deadlineMs - performance.now())),
            assertCurrent,
          ),
        );
      case "copy":
      case "cut": {
        const kind = request.operation;
        return recordAction(tab, kind, () =>
          PageClipboard.copy(
            tab.page,
            kind,
            Math.max(1, Math.floor(deadlineMs - performance.now())),
            assertCurrent,
          ),
        );
      }
      // SCIENT-FORK:END
      case "evaluate":
        // SCIENT-FORK:START — Scient Accounts: the sign-in detection runs in its isolated world.
        return (
          accountsWorldEvaluation(tab.cdp, input, request.timeoutMs) ??
          // SCIENT-FORK:END
          ServerBrowserPage.evaluate(
            tab.page,
            tab.cdp,
            input as PreviewAutomationEvaluateInput,
            // SCIENT-FORK:START — Time spent waiting for the person or queued counts, and the
            // answer, which may name a job to wait on, must reach the broker before it gives up.
            Math.max(1, timeoutMs - EVALUATE_ANSWER_MARGIN_MS),
            // SCIENT-FORK:END
            // SCIENT-FORK:START
            assertCurrent,
            request[PreviewAutomationBroker.callerSignal],
            // SCIENT-FORK:END
          )
        );
      case "waitFor":
        return ServerBrowserPage.waitFor(
          tab.page,
          input as PreviewAutomationWaitForInput,
          // SCIENT-FORK
          request[PreviewAutomationBroker.callerSignal],
        );
      case "recordingStart": {
        const recording = await startRecording(tab, signal);
        return { tabId: tab.tabId, recording: true, startedAt: recording.startedAt };
      }
    }
  };

  const handleRequest = (connectionId: string, request: PreviewAutomationRequest) => {
    let answer: unknown;
    const perform = Effect.tryPromise({
      try: async (signal) => {
        try {
          const run = () => runOperation(request, performance.now() + request.timeoutMs, signal);
          // SCIENT-FORK
          answer =
            request.operation === "status" ? await withSleepingTabs(request, run) : await run();
          return answer;
        } finally {
          markUsed(request);
        }
      },
      catch: ServerBrowserPage.toOperationError,
    });
    const outcome =
      request.operation === "recordingStart"
        ? perform.pipe(
            // Running out of time aborts the start's signal, so it cannot record later.
            Effect.timeoutOrElse({
              duration: request.timeoutMs,
              orElse: () =>
                answer === undefined
                  ? Effect.fail(
                      new ServerBrowserPage.ServerBrowserOperationError({
                        tag: "PreviewAutomationTimeoutError",
                        message: "The recording start timed out.",
                        detail: { reason: "The start was cancelled and will not record." },
                      }),
                    )
                  : Effect.succeed(answer),
            }),
          )
        : perform;
    return outcome.pipe(
      Effect.match({
        onSuccess: (result) => ({ ok: true as const, result }),
        onFailure: (error) => ({
          ok: false as const,
          error: {
            _tag: error.tag,
            message: error.message,
            ...(error.detail === undefined ? {} : { detail: error.detail }),
          },
        }),
      }),
      // SCIENT-FORK:START — trial opens may outlive the caller or fail during navigation.
      Effect.flatMap((outcome) => {
        const tabId = trialOpens.get(request);
        const discard = tabId
          ? manager.close({ threadId: request.threadId, tabId }).pipe(Effect.ignore, Effect.asVoid)
          : undefined;
        const response = {
          clientId: SERVER_HOST_CLIENT_ID,
          connectionId,
          requestId: request.requestId,
          ...outcome,
        };
        return discard && !outcome.ok
          ? discard.pipe(Effect.andThen(broker.respond(response)))
          : broker.respond(response, discard);
      }),
      // SCIENT-FORK:END
      Effect.ignore,
    );
  };

  const mirrorManagerEvent = (event: PreviewEvent) =>
    Effect.promise(async () => {
      if (event.type === "opened" && event.snapshot.runtime === "server") {
        const key = tabKey(event.snapshot.threadId, event.snapshot.tabId);
        if (event.snapshot.automationOwner === undefined || pendingTabs.has(key) || tabs.has(key))
          await ensureTab(event.snapshot).catch(Function.constVoid);
        return;
      }
      const key = tabKey(event.threadId, event.tabId);
      const tab = tabs.get(key);
      // SCIENT-FORK:START — Scient Browser: a pop-up's window closes with its session.
      if (event.type === "closed" && popupWindows.delete(key))
        runFork(desktopChannel.closeWindow({ threadId: event.threadId, tabId: event.tabId }));
      // SCIENT-FORK:END
      if (event.type === "closed" && !tab && pendingTabs.has(key)) closedPendingTabs.add(key);
      // SCIENT-FORK
      if (event.type === "closed" && !tab && detachedDownloads.has(key)) removeDownloads(key);
      if (!tab) return;
      if (event.type === "closed") {
        closedSessions.add(key);
        dropTab(tab, false);
        closedSessions.delete(key);
        return;
      }
      if (event.type === "resized") {
        const setting = event.snapshot.viewport ?? FILL_PREVIEW_VIEWPORT;
        // Desktop tabs record the setting at once, so status need not wait behind an agent action.
        if (tab.desktop) tab.setting = setting;
        await tab.control
          .system(async () => {
            const applied = tab.desktop ? tab.desktopSetting : tab.setting;
            if (!viewportSettingsEqual(setting, applied)) await applySetting(tab, setting);
            await applyRendering(tab, event.snapshot);
            const request = event.request;
            if (request?.clear === "cookies") await tab.cdp.send("Network.clearBrowserCookies");
            if (request?.clear === "cache") await tab.cdp.send("Network.clearBrowserCache");
            if (request?.hardReload) {
              tab.pendingInitialRequestUrl = null;
              await leaveBusyPage(tab, tab.cdp);
              await tab.cdp.send("Page.reload", { ignoreCache: true });
            }
          })
          .catch((cause: unknown) =>
            runFork(Effect.logWarning("server preview could not apply a tab setting", { cause })),
          );
      }
    });

  const releaseViewerInput = async (viewer: ViewerState, session: CDPSession) => {
    for (const { key, code } of viewer.pressedKeys.values()) {
      await session
        .send("Input.dispatchKeyEvent", { type: "keyUp", key, code })
        .catch(Function.constVoid);
    }
    viewer.pressedKeys.clear();
    for (const [button, point] of viewer.pressedButtons) {
      await session
        .send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          button,
          ...point,
          buttons: 0,
          clickCount: 1,
        })
        .catch(Function.constVoid);
    }
    viewer.pressedButtons.clear();
    const press = viewer.selectPress;
    viewer.selectPress = null;
    if (press) releaseSelectHandle(viewer, session, press);
    withdrawSelectMenu(viewer);
  };

  const releaseSelectHandle = (viewer: ViewerState, session: CDPSession, objectId: string) => {
    if (objectId === viewer.selectPress || objectId === viewer.selectMenu?.objectId) return;
    void session.send("Runtime.releaseObject", { objectId }).catch(Function.constVoid);
  };

  const withdrawSelectMenu = (viewer: ViewerState) => {
    const offer = viewer.selectMenu;
    if (!offer) return;
    viewer.selectMenu = null;
    viewer.push({ _tag: "selectMenuClosed", id: offer.id });
    releaseSelectHandle(viewer, offer.session, offer.objectId);
  };

  // Chromium draws a select's popup outside the page, where the screencast never sees it, and on
  // a desktop host it is a native menu CDP cannot dismiss, so the press must not open it.
  const guardSelectPress = async (session: CDPSession, x: number, y: number) => {
    const { result } = await session.send("Runtime.evaluate", {
      expression: `(${GUARD_SELECT_AT_POINT_SCRIPT})(${x}, ${y}, ${SELECT_MENU_OPTION_LIMIT})`,
    });
    return result.objectId ?? null;
  };

  // Offered after the release, so options a page adds or replaces on mousedown or click count.
  const offerSelectMenu = async (session: CDPSession, viewer: ViewerState, objectId: string) => {
    const described = await session
      .send("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: OFFER_SELECT_MENU_SCRIPT,
        arguments: [{ value: SELECT_MENU_LABEL_LIMIT }, { value: SELECT_MENU_OPTION_LIMIT }],
        returnByValue: true,
      })
      .catch(() => null);
    const menu = described?.result.value as Omit<
      Extract<ServerBrowserViewerOutput, { _tag: "selectMenu" }>,
      "_tag" | "id"
    > | null;
    if (!menu) return;
    const previous = viewer.selectMenu;
    viewer.selectMenu = { id: NodeCrypto.randomUUID(), objectId, session };
    if (previous) releaseSelectHandle(viewer, previous.session, previous.objectId);
    viewer.push({ _tag: "selectMenu", id: viewer.selectMenu.id, ...menu });
  };

  const dispatchViewerInput = async (
    tab: ServerTab,
    session: CDPSession,
    viewer: ViewerState,
    raw: unknown,
  ) => {
    const message = asRecord(raw);
    if (!message) return;
    // SCIENT-FORK:START — A queued press cannot outlive its authenticated viewer. What it enters
    // belongs to the document it reaches; a release can follow one the press itself opened.
    viewer.signal?.throwIfAborted();
    if (
      viewer.privateSignIn &&
      (message.type === "text" ||
        (message.type === "key" && message.action !== "up") ||
        (message.type === "mouse" && message.action === "down"))
    ) {
      tab.guestDocument = true;
      tab.guestHistory = true;
      guestTabs.add(tab.tabId);
    }
    // SCIENT-FORK:END
    const modifiers = modifiersOf(message);
    switch (message.type) {
      case "mouse": {
        const action = message.action;
        const left = message.button === "left";
        if (left && action === "down") {
          const stale = viewer.selectPress;
          viewer.selectPress = null;
          if (stale) releaseSelectHandle(viewer, session, stale);
          if (!tab.dialog) {
            viewer.selectPress = await guardSelectPress(
              session,
              num(message.x),
              num(message.y),
            ).catch(() => null);
          }
        }
        const guarded = left && action === "down" ? viewer.selectPress : null;
        const type =
          action === "down" ? "mousePressed" : action === "up" ? "mouseReleased" : "mouseMoved";
        const button = ["none", "left", "middle", "right"].includes(String(message.button))
          ? (message.button as "none" | "left" | "middle" | "right")
          : "none";
        try {
          // SCIENT-FORK: The viewer could be revoked during the select lookup.
          viewer.signal?.throwIfAborted();
          await session.send("Input.dispatchMouseEvent", {
            type,
            x: num(message.x),
            y: num(message.y),
            button,
            buttons: num(message.buttons),
            clickCount: num(message.clickCount, type === "mouseMoved" ? 0 : 1),
            modifiers,
          });
        } finally {
          if (guarded) {
            await session
              .send("Runtime.callFunctionOn", {
                objectId: guarded,
                functionDeclaration: "function () { this.stop(); }",
              })
              .catch(Function.constVoid);
          }
        }
        if (button !== "none") {
          if (action === "down")
            viewer.pressedButtons.set(button, { x: num(message.x), y: num(message.y) });
          else if (action === "up") viewer.pressedButtons.delete(button);
        }
        const press = left && action === "up" ? viewer.selectPress : null;
        if (press) {
          viewer.selectPress = null;
          await offerSelectMenu(session, viewer, press);
          releaseSelectHandle(viewer, session, press);
        }
        return;
      }
      case "wheel":
        viewer.scrolledAt = Date.now();
        // The offered options sit where the select was; a scroll moves it away from them.
        withdrawSelectMenu(viewer);
        await session.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: num(message.x),
          y: num(message.y),
          deltaX: num(message.deltaX),
          deltaY: num(message.deltaY),
          modifiers,
        });
        return;
      case "key": {
        const key = typeof message.key === "string" ? message.key : "";
        const code = typeof message.code === "string" ? message.code : "";
        const text = typeof message.text === "string" ? message.text : undefined;
        if (message.action === "up") {
          await session.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, modifiers });
          viewer.pressedKeys.delete(code || key);
          return;
        }
        const command = editingCommand(key, modifiers);
        // SCIENT-FORK: Never read a copy from a private challenge.
        if (
          viewer.privateSignIn &&
          (command?.commands[0] === "copy" || command?.commands[0] === "cut")
        )
          return;
        const copying =
          !tab.desktop &&
          (command?.commands[0] === "copy" ||
            command?.commands[0] === "cut" ||
            (key === "Delete" && modifiers === 8));

        // Copy keys get disjoint millisecond windows so each frame's copy belongs to one key.
        if (copying)
          while (Date.now() <= tab.copyKeyedUntil) await sleepUntil(tab.copyKeyedUntil + 1);
        // SCIENT-FORK
        viewer.signal?.throwIfAborted();
        const since = Date.now();
        await session.send("Input.dispatchKeyEvent", {
          type: text ? "keyDown" : "rawKeyDown",
          key,
          code,
          modifiers,
          ...(text ? { text, unmodifiedText: text } : {}),
          ...command,
          windowsVirtualKeyCode: num(
            message.keyCode,
            key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0,
          ),
        });
        viewer.pressedKeys.set(code || key, { key, code });
        if (!copying) return;
        const until = Date.now();
        tab.copyKeyedUntil = until;
        // A busy frame answers late; its read must not hold later input.
        const read = tab.copyReads.then(async () => {
          const copied = await takeCopiedText(tab, since, until);
          // SCIENT-FORK
          if (copied && !viewer.signal?.aborted) viewer.push({ _tag: "clipboard", text: copied });
        });
        tab.copyReads = read;
        return () => read;
      }
      case "text":
        if (typeof message.text === "string" && message.text.length > 0) {
          await session.send("Input.insertText", { text: graphemePrefix(message.text, 10_000) });
        }
        return;
      case "resize": {
        const width = Math.min(Math.round(num(message.width)), 3840);
        const height = Math.min(Math.round(num(message.height)), 2160);
        if (width < 100 || height < 100) return;
        viewer.requestedSize = { width, height, order: ++viewerResizeOrder };
        if (tab.setting._tag !== "fill") return;
        if (tab.desktop) {
          offerViewerSize(tab, { width, height });
          return;
        }
        const current = tab.page.viewportSize();
        if (current?.width === width && current.height === height) return;
        await tab.page.setViewportSize({ width, height });
        // SCIENT-FORK
        viewer.signal?.throwIfAborted();
        if (tab.zoomFactor !== 1) await applyZoom(tab);
        await broadcastViewport(tab);
        return;
      }
      case "viewport": {
        const setting = decodeViewportSetting(message.setting);
        await runPromise(
          manager.resize({ threadId: tab.threadId, tabId: tab.tabId, viewport: setting }),
        );
        // SCIENT-FORK
        viewer.signal?.throwIfAborted();
        await applySetting(tab, setting);
        return;
      }
      // A stalled navigation must not block a corrected URL or further viewer input; only the
      // bounded wait for a page script that never yields comes first.
      case "navigate":
        if (typeof message.url === "string") {
          const url = normalizePreviewUrl(message.url);
          tab.pendingInitialRequestUrl = null;
          await leaveBusyPage(tab, session);
          // SCIENT-FORK
          viewer.signal?.throwIfAborted();
          tab.control.trackUntilHandoff(
            settleOnAuth(tab, () => tab.page.goto(url, VIEWER_NAVIGATION_OPTIONS)),
          );
        }
        return;
      case "history":
        if (
          num(message.delta) < 0 &&
          !canGoBack(await tab.cdp.send("Page.getNavigationHistory").catch(() => null))
        )
          return;
        tab.pendingInitialRequestUrl = null;
        await leaveBusyPage(tab, session);
        // SCIENT-FORK
        viewer.signal?.throwIfAborted();
        tab.control.trackUntilHandoff(
          settleOnAuth(tab, () =>
            num(message.delta) < 0
              ? tab.page.goBack(VIEWER_NAVIGATION_OPTIONS)
              : tab.page.goForward(VIEWER_NAVIGATION_OPTIONS),
          ),
        );
        return;
      case "stopLoading": {
        const generation = tab.navigationGeneration;
        tab.stoppedGeneration = generation;
        await session.send("Page.stopLoading");
        // Stopping a committed document need not emit Playwright's load or requestfailed events.
        settleStoppedNavigation(tab, generation);
        return;
      }
      case "reload":
        tab.pendingInitialRequestUrl = null;
        if (tab.crash) {
          tab.control.trackUntilHandoff(
            tab.page.goto(tab.crashedUrl ?? tab.crash.url, VIEWER_NAVIGATION_OPTIONS),
          );
          return;
        }
        await leaveBusyPage(tab, session);
        // SCIENT-FORK
        viewer.signal?.throwIfAborted();
        if (message.ignoreCache === true) {
          await session.send("Page.reload", { ignoreCache: true });
          return;
        }
        tab.control.trackUntilHandoff(
          settleOnAuth(tab, () => tab.page.reload(VIEWER_NAVIGATION_OPTIONS)),
        );
        return;
      case "selectMenu": {
        const offer = viewer.selectMenu;
        if (!offer || message.id !== offer.id || typeof message.index !== "number") return;
        viewer.selectMenu = null;
        await session
          .send("Runtime.callFunctionOn", {
            objectId: offer.objectId,
            functionDeclaration: CHOOSE_SELECT_OPTION_SCRIPT,
            arguments: [{ value: message.index }],
            userGesture: true,
          })
          .catch(Function.constVoid);
        releaseSelectHandle(viewer, session, offer.objectId);
        return;
      }
      case "probe": {
        const x = num(message.x);
        const y = num(message.y);
        const result = await session.send("Runtime.evaluate", {
          expression: `(${EDITABLE_AT_POINT_SCRIPT})(${x}, ${y})`,
          returnByValue: true,
        });
        viewer.push({ _tag: "probe", x, y, editable: result.result.value === true });
        return;
      }
    }
  };

  const attachViewer: ServerBrowser["Service"]["attachViewer"] = Effect.fn(
    "ServerBrowser.attachViewer",
  )(function* (input) {
    const tab = yield* findTab(input.threadId, input.tabId);
    // SCIENT-FORK
    void tab.wake?.().catch(Function.constVoid);
    // SCIENT-FORK: The authenticated stream proves its private claim before attachment.
    if (input.privateSignIn) tab.privateSignIn = input.privateSignIn;
    const output = yield* Queue.make<ServerBrowserViewerOutput>({
      capacity: VIEWER_OUTPUT_LIMIT,
      strategy: "dropping",
    });
    const session = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          const session = await untilEnded(tab, tab.page.context().newCDPSession(tab.page));
          if (!session) throw new Error("The preview tab closed.");
          return session;
        },
        catch: (cause) =>
          tab.ended === "gone"
            ? new ServerBrowserTabNotFoundError({ threadId: input.threadId, tabId: input.tabId })
            : new ServerBrowserLaunchError({ cause }),
      }),
      (session) =>
        Effect.promise(() =>
          session
            .send("Page.stopScreencast")
            .catch(Function.constVoid)
            .then(() => session.detach())
            .catch(Function.constVoid),
        ),
    );
    // SCIENT-FORK:START — The desktop relay never holds this person's own input for them.
    if (tab.desktop) {
      // Playwright types only Chromium's own methods; the desktop relay answers this one itself.
      const relayed = session as unknown as { send: (method: string) => Promise<unknown> };
      yield* Effect.promise(() => relayed.send(PERSON_SESSION_METHOD).catch(Function.constVoid));
    }
    // SCIENT-FORK:END
    const quality = Math.min(100, Math.max(1, Math.round(input.quality)));
    // Chromium may drop the final frame during a burst; send a still when it settles.
    let framesInFlight = 0;
    let nextAckAt = 0;
    const ackTurn = () => {
      const ackAt = Math.max(Date.now(), nextAckAt);
      nextAckAt = ackAt + SCREENCAST_ACK_INTERVAL_MS;
      return sleepUntil(ackAt);
    };
    let mayHaveDropped = false;
    let motion = false;
    const recentFrames: Array<number> = [];
    let lastFrameData: Buffer | null = null;
    let lastFrame: SentFrame | null = null;
    let receivedFrame: SentFrame | null = null;
    // A plain page can draw the same bytes at two sizes; the viewer still needs the second.
    const isDuplicateFrame = (data: Buffer, size: PageSize | null) =>
      data.byteLength > 0 &&
      lastFrameData !== null &&
      !sizesDiffer(size, lastFrame?.size) &&
      data.equals(lastFrameData);
    let screencastParams = Promise.resolve();
    let screencastScale = 1;
    let streamPaused = input.paused === true;
    let streamGeneration = 0;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let viewerClosed = false;
    let liveFrameGeneration = 0;
    let maxWidth = Math.max(1, Math.round(input.maxWidth));
    let maxHeight = Math.max(1, Math.round(input.maxHeight));
    const startScreencast = (scale: number) => {
      screencastScale = scale;
      screencastParams = screencastParams.then(async () => {
        if (tab.capturing > 0 || streamPaused || viewerClosed) return;
        await session.send("Page.stopScreencast").catch(Function.constVoid);
        if (tab.capturing > 0 || streamPaused || viewerClosed) return;
        await session
          .send("Page.startScreencast", {
            format: "jpeg",
            quality: screencastScale < 1 ? Math.min(quality, SCREENCAST_MOTION_QUALITY) : quality,
            maxWidth: Math.max(1, Math.round(maxWidth * screencastScale)),
            maxHeight: Math.max(1, Math.round(maxHeight * screencastScale)),
          })
          .catch(Function.constVoid);
      });
      return screencastParams;
    };
    const pushFrame = (data: Buffer, size: PageSize | null, ack: Effect.Effect<void>) => {
      if (isDuplicateFrame(data, size)) {
        runFork(ack);
        return "duplicate" as const;
      }
      const sent = { size, resized: sizesDiffer(size, lastFrame?.size) };
      const onReceived = () => {
        receivedFrame = sent;
      };
      if (Queue.offerUnsafe(output, { _tag: "frame", data, ack, onReceived })) {
        if (data.byteLength > 0) lastFrameData = data;
        lastFrame = sent;
        return "queued" as const;
      }
      runFork(ack);
      return "dropped" as const;
    };
    const scheduleSettle = () => {
      if (viewerClosed || streamPaused) return;
      if (settleTimer !== null) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = null;
        if (viewerClosed || streamPaused || (!motion && !mayHaveDropped)) return;
        mayHaveDropped = false;
        if (motion) {
          motion = false;
          recentFrames.length = 0;
          void startScreencast(1);
        }
        void pushStill(true);
      }, SCREENCAST_SETTLE_MS);
    };
    const pushStill = async (crispRecovery: boolean) => {
      const requestedGeneration = liveFrameGeneration;
      const requestedStreamGeneration = streamGeneration;
      let captureGeneration = requestedGeneration;
      let size: PageSize | null = null;
      const data = await withCaptureLock(tab, () => {
        if (
          viewerClosed ||
          streamPaused ||
          streamGeneration !== requestedStreamGeneration ||
          (!crispRecovery && liveFrameGeneration !== requestedGeneration)
        ) {
          return Promise.resolve(null);
        }
        captureGeneration = liveFrameGeneration;
        size = tab.announcedSize;
        return ServerBrowserPage.captureViewport(session, {
          format: "jpeg",
          quality,
          timeoutMs: VIEWER_STILL_TIMEOUT_MS,
          ...(tab.dialog === null ? { maxWidth, maxHeight } : {}),
        });
      }).catch(() => null);
      if (viewerClosed || streamPaused || streamGeneration !== requestedStreamGeneration || !data) {
        return;
      }
      if (liveFrameGeneration !== captureGeneration) {
        if (crispRecovery) {
          if (settleTimer !== null) {
            mayHaveDropped = true;
          } else {
            void pushStill(true);
          }
        }
        return;
      }
      if (
        pushFrame(Buffer.from(data, "base64"), size, Effect.void) === "dropped" &&
        !crispRecovery
      ) {
        mayHaveDropped = true;
        scheduleSettle();
      }
    };
    const refusedButtons = new Set<unknown>();
    let recovering = false;
    // A press aimed at a picture of another page size would land on something else. Its release
    // is refused with it, and moves and scrolls still pass, since they can make the page repaint.
    const refusesPress = (message: Record<string, unknown>, aimedAt: SentFrame | null) => {
      if (message.type !== "mouse") return false;
      if (message.action === "up") return refusedButtons.delete(message.button);
      if (message.action !== "down") return false;
      const current = currentPageSize(tab);
      // Chromium can draw the old content once at the new size, then always draws again.
      const transitional = aimedAt?.resized === true && aimedAt !== lastFrame;
      if (!transitional && !sizesDiffer(aimedAt?.size, current)) {
        refusedButtons.delete(message.button);
        return false;
      }
      refusedButtons.add(message.button);
      // Chromium can draw no frame after a resize, and an idle page never sends another.
      if (sizesDiffer(lastFrame?.size, current) && !recovering) {
        recovering = true;
        void pushStill(true).finally(() => {
          recovering = false;
        });
      }
      return true;
    };
    const viewer: ViewerState = {
      id: NodeCrypto.randomUUID(),
      canOperate: input.canOperate,
      // SCIENT-FORK
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.privateSignIn ? { privateSignIn: input.privateSignIn } : {}),
      landing: 0,
      // SCIENT-FORK:START — Explicit release and an expired gesture share the same drain.
      returnControl: async () => {
        if (tab.temporaryViewer === viewer) tab.temporaryViewer = null;
        if (tab.control.controller === viewer.id) tab.human.leave();
        const releasing = tab.control.release(viewer.id, async () => {
          await releaseViewerInput(viewer, session);
          viewer.requestedSize = null;
          await dropViewerSize(tab);
        });
        broadcastControl(tab);
        await releasing;
      },
      // SCIENT-FORK:END
      pressedKeys: new Map(),
      pressedButtons: new Map(),
      selectPress: null,
      selectMenu: null,
      push: (next) => {
        // Dropped frames must still release Chromium.
        if (Queue.offerUnsafe(output, next)) return;
        if (next._tag === "frame") {
          runFork(next.ack);
          if (!viewerClosed && !streamPaused) {
            mayHaveDropped = true;
            if (settleTimer === null) scheduleSettle();
          }
        }
        // State a stalled viewer cannot miss compacts its backlog. It runs
        // synchronously so an older compaction can never land after a newer one.
        else if (
          [
            "gone",
            "reconnect",
            "control",
            "viewport",
            "fileChooser",
            "selectMenu",
            "selectMenuClosed",
          ].includes(next._tag)
        ) {
          const dropped = runSyncExit(Queue.clear(output));
          if (dropped._tag === "Failure") return;
          const items = [...dropped.value, next];
          // Without its latest size and control the viewer cannot map input at all.
          const state = (["control", "viewport"] as const).flatMap(
            (tag) => items.findLast((item) => item._tag === tag) ?? [],
          );
          // Everything else is one-time; if it no longer fits, the oldest goes first.
          const rest = items.filter(
            (item) => item._tag !== "frame" && item._tag !== "control" && item._tag !== "viewport",
          );
          for (const item of [...rest.slice(state.length - VIEWER_OUTPUT_LIMIT), ...state])
            Queue.offerUnsafe(output, item);
          let droppedFrame = false;
          for (const item of dropped.value) {
            if (item._tag === "frame") {
              droppedFrame = true;
              lastFrameData = null;
              runFork(item.ack);
            }
          }
          if (droppedFrame && !viewerClosed && !streamPaused) {
            mayHaveDropped = true;
            if (settleTimer === null) scheduleSettle();
          }
        }
      },
      pause: () => {
        screencastParams = screencastParams.then(() =>
          session.send("Page.stopScreencast").then(Function.constVoid, Function.constVoid),
        );
        return screencastParams;
      },
      resume: () => startScreencast(screencastScale),
      paused: streamPaused,
      scrolledAt: 0,
      requestedSize: null,
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        tab.viewers.add(viewer);
        if (tab.ended) viewer.push({ _tag: tab.ended });
        syncPainting(tab);
        if (!viewer.paused) tab.onViewerActive?.();
        reportLiveTabs();
      }),
      () =>
        Effect.promise(async () => {
          tab.viewers.delete(viewer);
          // SCIENT-FORK:START — A disconnected stream has left the page.
          if (tab.temporaryViewer === viewer) tab.temporaryViewer = null;
          if (tab.control.controller === viewer.id) tab.human.leave();
          // SCIENT-FORK:END
          const leaving = tab.control.disconnect(viewer.id, async () => {
            await releaseViewerInput(viewer, session);
            viewer.requestedSize = null;
            // Without an agent, a returning viewer controls the tab at once and would resize it back.
            if (!tab.desktop && tab.control.agentId !== null) await dropViewerSize(tab);
          });
          // This cleanup waits for the answer, so the viewers who can give it hear first.
          if (tab.dialog) {
            broadcastControl(tab);
            reportLiveTabs();
          }
          await leaving;
          syncPainting(tab);
          if (tab.desktop && !tab.closing) await applySetting(tab, tab.setting);
          broadcastControl(tab);
          reportLiveTabs();
        }),
    );
    if (
      input.canOperate &&
      !input.signal?.aborted &&
      tab.control.agentId === null &&
      tab.control.controller === null
    ) {
      // A tab that closes first refuses control; the viewer still attaches to hear that it ended.
      yield* Effect.promise(() =>
        untilEnded(tab, settleOnDialog(tab, tab.control.take(viewer.id).catch(Function.constVoid))),
      );
    }
    broadcastControl(tab);
    pushFileChooser(tab);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        viewerClosed = true;
        if (settleTimer !== null) clearTimeout(settleTimer);
        settleTimer = null;
      }),
    );
    session.on("Page.screencastFrame", (frame) => {
      if (viewerClosed || streamPaused) {
        void session
          .send("Page.screencastFrameAck", { sessionId: frame.sessionId })
          .catch(Function.constVoid);
        return;
      }
      const hadInFlight = framesInFlight > 0;
      framesInFlight += 1;
      const data = Buffer.from(frame.data, "base64");
      const { deviceWidth, deviceHeight } = frame.metadata;
      // A desktop's metadata ignores its page zoom, so its frames take the size last measured.
      const size = tab.desktop
        ? currentPageSize(tab)
        : deviceWidth && deviceHeight
          ? { width: deviceWidth, height: deviceHeight }
          : null;
      const ack = Effect.promise(() =>
        ackTurn().then(() => {
          framesInFlight -= 1;
          return session
            .send("Page.screencastFrameAck", { sessionId: frame.sessionId })
            .catch(Function.constVoid);
        }),
      );
      liveFrameGeneration += 1;
      // Set before the duplicate return: Chromium may drop the changed frame behind a duplicate.
      if (hadInFlight) mayHaveDropped = true;
      if (isDuplicateFrame(data, size)) {
        runFork(ack);
        if (!motion || settleTimer === null) scheduleSettle();
        return;
      }
      const arrivedAt = Date.now();
      recentFrames.push(arrivedAt);
      while (recentFrames[0]! < arrivedAt - SCREENCAST_MOTION_WINDOW_MS) recentFrames.shift();
      if (!motion && recentFrames.length >= SCREENCAST_MOTION_FRAMES) {
        motion = true;
        void startScreencast(0.5);
      } else if (
        motion &&
        recentFrames.length <= 2 &&
        arrivedAt - viewer.scrolledAt > SCREENCAST_SETTLE_MS
      ) {
        motion = false;
        // The arriving frame is still downscaled; ensure settle sends a crisp still if idle.
        mayHaveDropped = true;
        recentFrames.length = 0;
        void startScreencast(1);
      }
      if (pushFrame(data, size, ack) === "dropped") mayHaveDropped = true;
      scheduleSettle();
    });
    void broadcastViewport(tab).catch(Function.constVoid);
    if (!streamPaused) {
      const generationBeforeStart = liveFrameGeneration;
      yield* Effect.promise(() => untilEnded(tab, startScreencast(1)));
      // An idle page does not repaint for a new screencast, so the viewer
      // starts from a still unless a live frame beat it.
      if (!viewerClosed && !streamPaused && liveFrameGeneration === generationBeforeStart) {
        yield* Effect.forkScoped(Effect.promise(() => pushStill(false)));
      }
    }
    const setPaused: ServerBrowserViewer["setPaused"] = Effect.fn("ServerBrowser.setPaused")(
      (paused: boolean) =>
        Effect.promise(async () => {
          if (viewerClosed || streamPaused === paused) return;
          streamPaused = paused;
          viewer.paused = paused;
          syncPainting(tab);
          if (!paused) tab.onViewerActive?.();
          streamGeneration += 1;
          const currentStreamGeneration = streamGeneration;
          if (paused) {
            if (settleTimer !== null) {
              clearTimeout(settleTimer);
              settleTimer = null;
            }
            motion = false;
            mayHaveDropped = false;
            recentFrames.length = 0;
            screencastScale = 1;
            lastFrameData = null;
            const stopping = viewer.pause();
            const releasing =
              tab.control.controller === viewer.id
                ? tab.control
                    .human(viewer.id, () => releaseViewerInput(viewer, session))
                    .catch(Function.constVoid)
                : Promise.resolve();
            // SCIENT-FORK:START — Hiding a page leaves it, once everything sent before has landed.
            // Only a tab with no agent stays the person's.
            if (tab.temporaryViewer === viewer) {
              let landed = false;
              void releasing.then(() => (landed = true));
              // A press that opened a dialog lands only when the dialog is answered.
              while (!landed && !tab.dialog && !viewerClosed)
                await Promise.race([releasing, new Promise((next) => setTimeout(next, 100))]);
              if (
                tab.temporaryViewer === viewer &&
                streamPaused &&
                streamGeneration === currentStreamGeneration
              )
                await viewer.returnControl().catch(Function.constVoid);
            }
            // SCIENT-FORK:END
            await Promise.all([stopping, releasing]);
            return;
          }
          lastFrameData = null;
          const generationBeforeStart = liveFrameGeneration;
          await startScreencast(1);
          if (
            !viewerClosed &&
            !streamPaused &&
            streamGeneration === currentStreamGeneration &&
            liveFrameGeneration === generationBeforeStart
          ) {
            void pushStill(false);
          }
        }),
    );
    const setFrameCap: ServerBrowserViewer["setFrameCap"] = Effect.fn("ServerBrowser.setFrameCap")(
      (nextWidth: number, nextHeight: number) =>
        Effect.promise(async () => {
          nextWidth = Math.max(1, Math.round(nextWidth));
          nextHeight = Math.max(1, Math.round(nextHeight));
          if (viewerClosed || (nextWidth === maxWidth && nextHeight === maxHeight)) return;
          maxWidth = nextWidth;
          maxHeight = nextHeight;
          if (streamPaused) return;
          const currentStreamGeneration = streamGeneration;
          const generationBeforeStart = liveFrameGeneration;
          await startScreencast(screencastScale);
          if (
            !viewerClosed &&
            !streamPaused &&
            streamGeneration === currentStreamGeneration &&
            liveFrameGeneration === generationBeforeStart
          ) {
            void pushStill(false);
          }
        }),
    );
    return {
      output,
      setPaused,
      setFrameCap,
      input: (raw: unknown) => {
        // Read before the input queues, while it is still the picture the viewer aimed at.
        const aimedAt = receivedFrame;
        return Effect.promise(async () => {
          // SCIENT-FORK: A revoked permit cannot claim control or answer a prompt.
          if (!viewer.canOperate || viewer.signal?.aborted) return;
          const message = asRecord(raw);
          if (!message) return;
          try {
            if (message.type === "takeControl") {
              // SCIENT-FORK:START — Never replace another person's lease with an automatic one.
              // Reserve before the incoming press queues.
              const temporary = message.temporary === true;
              if (
                temporary &&
                (streamPaused ||
                  tab.control.controller !== null ||
                  tab.control.agentId === null ||
                  message.generation !== tab.control.generation)
              ) {
                broadcastControl(tab);
                return;
              }
              const taking = tab.control.take(viewer.id);
              // Taking over an agent's tab ends by itself, like any gesture: nobody has to hand it
              // back. The button alone says nothing about what comes next, so it waits longer.
              if (tab.control.agentId !== null) {
                tab.temporaryViewer = viewer;
                tab.human.input(temporary ? {} : { editable: true });
              }
              // SCIENT-FORK:END
              broadcastControl(tab);
              await taking;
              // SCIENT-FORK:START — Scient analytics: a person took over an agent's tab.
              if (tab.control.agentId !== null)
                tabNotes.note({ type: "taken-over", tabId: tab.tabId });
              // SCIENT-FORK:END
              pushFileChooser(tab);
            } else if (message.type === "releaseControl") {
              // SCIENT-FORK:START
              await viewer.returnControl();
            } else if (message.type === "composition") {
              if (tab.temporaryViewer === viewer && typeof message.active === "boolean")
                tab.human.composition(message.active);
            } else if (message.type === "dialogEdit") {
              // The person types a dialog's answer in the viewer, not the page: still busy.
              if (tab.temporaryViewer === viewer && tab.dialog)
                tab.human.typing({ editable: true });
              // SCIENT-FORK:END
            } else if (
              message.type === "dialog" &&
              tab.control.controller === viewer.id &&
              typeof message.accept === "boolean"
            ) {
              // SCIENT-FORK: A page can ask for the code in a dialog.
              if (viewer.privateSignIn) {
                tab.guestDocument = true;
                tab.guestHistory = true;
                guestTabs.add(tab.tabId);
              }
              await resolveDialog(tab, {
                accept: message.accept,
                ...(typeof message.dialogId === "string" ? { dialogId: message.dialogId } : {}),
                ...(typeof message.promptText === "string"
                  ? { promptText: message.promptText }
                  : {}),
                ...(typeof message.authChallengeId === "string"
                  ? { authChallengeId: message.authChallengeId }
                  : {}),
                ...(typeof message.username === "string" ? { username: message.username } : {}),
                ...(typeof message.password === "string" ? { password: message.password } : {}),
              });
            } else {
              // SCIENT-FORK:START — Movement and layout traffic cannot keep an agent paused.
              if (tab.temporaryViewer === viewer) {
                if (
                  message.type === "mouse" &&
                  (message.action === "down" || message.action === "up")
                )
                  tab.human.input({
                    pressed: message.action === "down" || num(message.buttons) !== 0,
                  });
                else if (
                  message.type === "key" ||
                  message.type === "text" ||
                  message.type === "wheel" ||
                  message.type === "selectMenu" ||
                  message.type === "navigate" ||
                  message.type === "history" ||
                  message.type === "reload"
                )
                  tab.human.input();
              }
              // SCIENT-FORK:END
              const dispatch = async (input: Record<string, unknown>) => {
                await dispatchViewerInput(tab, session, viewer, input);
              };
              // SCIENT-FORK:START — The agent gets the tab back only once this has landed.
              const landing = async <A>(work: Promise<A>) => {
                viewer.landing += 1;
                try {
                  return await work;
                } finally {
                  viewer.landing -= 1;
                }
              };
              // SCIENT-FORK:END
              if (
                message.type === "mouse" &&
                message.action === "move" &&
                message.button === "none" &&
                message.buttons === 0
              ) {
                await tab.control.humanLatest(
                  viewer.id,
                  `hover:${modifiersOf(message)}`,
                  message,
                  dispatch,
                );
              } else if (message.type === "wheel") {
                // A reversal stays separate so scrolling clamped at an edge behaves as if unmerged.
                // SCIENT-FORK
                await landing(
                  tab.control.humanLatest(
                    viewer.id,
                    `wheel:${num(message.x)}:${num(message.y)}:${modifiersOf(message)}:${Math.sign(num(message.deltaX))}:${Math.sign(num(message.deltaY))}`,
                    message,
                    dispatch,
                    (waiting, next) => ({
                      ...next,
                      deltaX: num(waiting.deltaX) + num(next.deltaX),
                      deltaY: num(waiting.deltaY) + num(next.deltaY),
                    }),
                  ),
                );
              } else {
                // SCIENT-FORK
                const copyRead = await landing(
                  tab.control.human(viewer.id, async () =>
                    refusesPress(message, aimedAt)
                      ? undefined
                      : dispatchViewerInput(tab, session, viewer, message),
                  ),
                );
                await copyRead?.();
              }
            }
          } catch {
            broadcastControl(tab);
          }
        });
      },
    } satisfies ServerBrowserViewer;
  });

  // Subscribe before forking: a forked stream subscribes only once it runs, so a tab opened
  // right after startup would publish its `opened` event to no one and never load.
  const managerEvents = yield* manager.subscribeEvents;
  yield* Stream.fromSubscription(managerEvents).pipe(
    Stream.runForEach(mirrorManagerEvent),
    Effect.forkScoped,
  );
  if (
    !PreviewBrowserHost.sandboxDisabled(yield* HostProcess.Environment) &&
    (yield* PreviewBrowserHost.sandboxBlocked)
  ) {
    yield* Effect.logWarning(
      `This host blocks the sandbox Scient's browser runs in, so browser tabs and HTML previews will not start. Run \`${setupCommand}\` once to allow it.`,
    );
  }

  yield* desktopChannel.detached.pipe(
    Stream.runForEach((key) =>
      Effect.sync(() => {
        const tab = tabs.get(tabKey(key.threadId, key.tabId));
        // SCIENT-FORK: a pop-up whose window closed is gone, so its tab closes too.
        if (tab?.desktop) dropTab(tab, popupWindows.delete(tabKey(key.threadId, key.tabId)));
      }),
    ),
    Effect.forkScoped,
  );
  // SCIENT-FORK:START — Scient Browser: a desktop page's pop-up window becomes a tab agents can drive.
  yield* desktopChannel.popups.pipe(
    Stream.mapEffect((popup) => Effect.promise(() => adoptDesktopPopup(popup)), {
      concurrency: "unbounded",
    }),
    Stream.runDrain,
    Effect.forkScoped,
  );
  // SCIENT-FORK:END
  // The desktop keeps the tabs an agent uses focused until its turn ends, not just per command.
  yield* Stream.fromSubscription(agentTurns).pipe(
    Stream.runForEach((change) => desktopChannel.turn(change.threadId, change.active)),
    Effect.forkScoped,
  );
  // Reconnect returned pages immediately so all clients keep receiving URL and title changes.
  yield* desktopChannel.attached.pipe(
    Stream.runForEach((key) =>
      Effect.gen(function* () {
        // SCIENT-FORK: Scient Browser: a thread the desktop renders again waits for it again.
        desktopMisses.attached(key.threadId);
        if (tabs.has(tabKey(key.threadId, key.tabId))) return;
        const { sessions } = yield* manager.list({ threadId: ThreadId.make(key.threadId) });
        const snapshot = sessions.find(
          (session) => session.tabId === key.tabId && session.runtime === "server",
        );
        if (snapshot) yield* Effect.promise(() => ensureTab(snapshot).catch(Function.constVoid));
      }).pipe(Effect.ignore),
    ),
    Effect.forkScoped,
  );
  yield* Effect.sync(() => {
    closeIdleAgentTabs();
    stopUnwatchedTabs();
  }).pipe(Effect.repeat(Schedule.spaced(IDLE_SWEEP_INTERVAL)), Effect.forkScoped);
  const environmentId = yield* environment.getEnvironmentId;
  const hostSession = broker
    .connect(
      {
        clientId: SERVER_HOST_CLIENT_ID,
        environmentId,
        supportedOperations: [...PREVIEW_AUTOMATION_SERVER_OPERATIONS],
      },
      { preferred: true },
    )
    .pipe(
      Effect.flatMap((events) =>
        events.pipe(
          Stream.runForEach((event) => {
            if (event.type === "connected") {
              hostConnectionId = event.connectionId;
              return Effect.sync(reportLiveTabs);
            }
            return handleRequest(event.connectionId, event.request).pipe(
              Effect.forkScoped,
              Effect.asVoid,
            );
          }),
        ),
      ),
    );
  // The broker disconnects timed-out hosts, including slow first installs. Reconnect.
  yield* hostSession.pipe(
    Effect.exit,
    Effect.andThen(Effect.sleep(HOST_RECONNECT_DELAY)),
    Effect.forever,
    Effect.forkScoped,
  );
  // SCIENT-FORK:START — Scient Browser: a restart keeps each conversation's tabs, but not one a
  // person used privately, nor a keyed task's, whose store is bound only in memory.
  const tabsSaver = yield* saveTabsOf(manager, ({ threadId, tabId }) => {
    const key = tabKey(threadId, tabId);
    return (
      threadId === HUJI_TRIAL_THREAD ||
      tabBindings.has(key) ||
      guestTabs.has(tabId) ||
      tabs.get(key)?.privateSignIn?.() === true ||
      isolatedSignIns.has(threadId) ||
      privateSignIns.protected(tabId) ||
      privateHistory.has(tabId) ||
      pendingSignIns.values().some((attempt) => attempt.tabId === tabId)
    );
  });
  // SCIENT-FORK:END
  yield* Effect.addFinalizer(() =>
    // SCIENT-FORK: first the tabs as they are, since ending their pages closes them.
    tabsSaver.finish.pipe(
      Effect.ensuring(
        Effect.promise(async () => {
          await contexts.close();
        }),
      ),
    ),
  );

  const clearProfile = (profileId: string) =>
    Effect.tryPromise({
      try: () => contexts.clearProfile(profileId),
      catch: (cause) => new PreviewClearProfileError({ profileId, cause }),
    });

  // SCIENT-FORK:START — Scient Accounts: one profile's jar, held against tabs and clears.
  const profileCookies = (profileId: string, generation?: number) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          const lease = await contexts.leases.lease(profileId);
          // Held, the jar's generation can't change: a write bound to another one goes nowhere.
          if (generation !== undefined && contexts.contextGeneration(profileId) !== generation) {
            await lease.release();
            throw new Error("The profile was cleared since.");
          }
          try {
            return {
              ...(await openProfileCookieJar(lease.context, lease.stopping, undefined, () =>
                quarantineProfile(profileId),
              )),
              release: lease.release,
            };
          } catch (cause) {
            // A helper that didn't open in time leaves a context nobody can trust.
            await lease.release({ discard: true });
            throw cause;
          }
        },
        catch: (cause) => new ProfileCookiesError({ profileId, cause }),
      }),
      (held) =>
        Effect.promise(async () => {
          await held.close();
          await held.release({ discard: held.jar.quarantined() });
        }),
    ).pipe(Effect.map(({ jar }) => jar));
  // SCIENT-FORK:END

  // A document lease addresses an already live page. It never reopens a URL or
  // creates a replacement browser context when a tab or server generation changed.
  const documentLease = Effect.fn("ServerBrowser.documentLease")(function* (
    input: ServerBrowserDocumentTarget,
  ) {
    const state = yield* manager.list({ threadId: input.threadId });
    const tab = tabs.get(tabKey(input.threadId, input.tabId));
    const snapshot = state.sessions.find((item) => item.tabId === input.tabId);
    if (
      state.serverEpoch !== input.expectedServerEpoch ||
      !snapshot ||
      snapshot.runtime !== "server" ||
      !tab ||
      tab.closing ||
      tab.page.isClosed() ||
      tab.page.url() !== input.expectedSourceUrl
    ) {
      return yield* new BrowserPdfExportError({
        reason: "superseded",
        detail: "The live browser document changed. Refresh its source before exporting.",
      });
    }
    return tab;
  });
  const runDocumentEffect = async <A>(effect: Effect.Effect<A, BrowserPdfExportError>) =>
    Result.getOrThrow(await runPromise(effect.pipe(Effect.result)));
  const documentError = (cause: unknown) =>
    isBrowserPdfExportError(cause)
      ? cause
      : new BrowserPdfExportError({
          reason: "failed",
          detail: (cause instanceof Error ? cause.message : String(cause)).slice(0, 2048),
        });
  const waitForDocument = async (tab: ServerTab) => {
    if (tab.initialNavigation) await tab.initialNavigation;
    await tab.page.waitForLoadState("load", { timeout: NAVIGATION_TIMEOUT_MS });
    await tab.page.waitForFunction(
      `() => (!document.fonts || document.fonts.status === "loaded") && Array.from(document.images).every(image => image.complete)`,
      undefined,
      { timeout: NAVIGATION_TIMEOUT_MS },
    );
  };
  const exportDocumentPdf = Effect.fn("ServerBrowser.exportDocumentPdf")(function* (
    input: ServerBrowserPdfExportInput,
    generatedDocuments: GeneratedDocumentStore["Service"],
  ) {
    const tab = yield* documentLease(input);
    // SCIENT-FORK:START — HTML printing must never publish a PDF fallback placeholder.
    if (isPdfAssetUrl(input.expectedSourceUrl)) {
      return yield* new BrowserPdfExportError({
        reason: "failed",
        detail: "This tab displays an existing PDF. Open or save its original document instead.",
      });
    }
    // SCIENT-FORK:END
    return yield* Effect.tryPromise({
      try: () =>
        tab.control.system(() =>
          withCaptureLock(tab, async () => {
            await waitForDocument(tab);
            await runDocumentEffect(documentLease(input));
            await tab.page.emulateMedia({ media: "print" });
            try {
              const rawSignals: unknown = await tab.page.evaluate(`() => {
            const body = document.body;
            const images = Array.from(document.images);
            return { bodyTextLength: (body?.innerText || "").trim().length, imageCount: images.length,
              brokenImageCount: images.filter(image => image.complete && image.naturalWidth === 0).length,
              canvasCount: document.querySelectorAll("canvas").length, videoCount: document.querySelectorAll("video").length,
              iframeCount: document.querySelectorAll("iframe").length,
              scrollWidth: Math.max(document.documentElement?.scrollWidth || 0, body?.scrollWidth || 0),
              scrollHeight: Math.max(document.documentElement?.scrollHeight || 0, body?.scrollHeight || 0) };
          }`);
              const sourceSignals = await runDocumentEffect(
                decodeBrowserPdfExportSourceSignals(rawSignals).pipe(
                  Effect.mapError(documentError),
                ),
              );
              const title = ((await tab.page.title()) || "Document").slice(0, 512);
              const bytes = await tab.page.pdf({
                printBackground: true,
                displayHeaderFooter: false,
                preferCSSPageSize: true,
                tagged: true,
                outline: true,
                scale: 1,
                margin: {
                  top: "0.166667in",
                  bottom: "0.166667in",
                  left: "0.166667in",
                  right: "0.166667in",
                },
              });
              if (bytes.byteLength > BROWSER_PDF_EXPORT_MAX_BYTES)
                throw new BrowserPdfExportError({
                  reason: "too-large",
                  detail: "The generated PDF exceeds the current 64 MiB HTML export limit.",
                });
              // Chromium printing cannot be canceled safely. Discard output raced by
              // a navigation/closed page before handing it to the publication owner.
              if ((await runDocumentEffect(documentLease(input))) !== tab)
                throw new BrowserPdfExportError({
                  reason: "superseded",
                  detail: "The browser document was replaced while printing.",
                });
              return await runDocumentEffect(
                publishBrowserPdfExport(generatedDocuments, {
                  logicalDocumentKey: input.logicalDocumentKey,
                  operationId: input.operationId,
                  producerId: input.producerId,
                  sourceUrl: input.expectedSourceUrl,
                  title,
                  profile: "document-layout",
                  media: "print",
                  warnings: [
                    ...(sourceSignals.brokenImageCount > 0
                      ? ["Some images failed to load before printing."]
                      : []),
                    ...(sourceSignals.videoCount > 0
                      ? ["Video content is represented by its current printed frame."]
                      : []),
                  ],
                  sourceSignals,
                  bytesBase64: Base64Url.encode(bytes),
                }),
              );
            } finally {
              if (!tab.page.isClosed())
                await tab.page.emulateMedia({ media: null }).catch(Function.constVoid);
            }
          }),
        ),
      catch: documentError,
    });
  });
  const navigateDocument = Effect.fn("ServerBrowser.navigateDocument")(function* (
    input: ServerBrowserDocumentNavigateInput,
  ) {
    const tab = yield* documentLease(input);
    return yield* Effect.tryPromise({
      try: async () => {
        const viewerId = input.controllingViewerId;
        if ((viewerId === undefined) !== (input.expectedControlGeneration === undefined))
          throw new BrowserControlInterrupted({
            message: "The browser control lease is incomplete.",
          });
        const assertControl = () => {
          if (viewerId !== undefined) {
            if (
              !Array.from(tab.viewers).some(
                (viewer) => viewer.id === viewerId && viewer.canOperate,
              ) ||
              tab.control.controller !== viewerId ||
              input.expectedControlGeneration !== tab.control.generation
            ) {
              throw new BrowserControlInterrupted({
                message: "Browser control changed before the linked document update.",
              });
            }
          } else if (tab.control.agentId !== null || tab.control.controller !== null) {
            throw new BrowserControlInterrupted({
              message: "Release browser control before updating this linked document.",
            });
          }
        };
        assertControl();
        const update = async () => {
          await runDocumentEffect(documentLease(input));
          assertControl();
          const url = normalizePreviewUrl(input.authorizedUrl);
          await navigate(tab, url, "load", NAVIGATION_TIMEOUT_MS);
          await waitForDocument(tab);
          assertControl();
          const state = await runPromise(manager.list({ threadId: input.threadId }));
          if (
            state.serverEpoch !== input.expectedServerEpoch ||
            tabs.get(tabKey(input.threadId, input.tabId)) !== tab ||
            tab.closing ||
            tab.page.isClosed() ||
            tab.page.url() !== url
          )
            throw new BrowserPdfExportError({
              reason: "superseded",
              detail: "The linked document navigation changed before it became ready.",
            });
        };
        if (viewerId === undefined) await tab.control.system(update);
        else await tab.control.human(viewerId, update);
      },
      catch: documentError,
    });
  });

  // SCIENT-FORK:START — An invitation cannot expose a desktop window or an existing jar.
  const signInScope = yield* Effect.scope;
  const reservations = new Set<string>();
  const openIsolatedSignIn = Effect.fn("ServerBrowser.isolatedSignIn")(function* (url: string) {
    const site = signInSite(url);
    if (!site || !contexts.signInContext || reservations.size >= 3) return undefined;
    const threadId = ThreadId.make("sign-in-" + NodeCrypto.randomUUID());
    // Bound simultaneous launches as well as live sessions. Shutting down the server
    // also releases the proxy if the guest never returns to the invitation.
    reservations.add(threadId);
    const scope = yield* Scope.fork(signInScope);
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        reservations.delete(threadId);
        isolatedSignIns.delete(threadId);
      }),
    );
    let tab: ServerTab | undefined;
    const discard = () => {
      if (tab) dropTab(tab, true);
      isolatedSignIns.delete(threadId);
      runFork(Scope.close(scope, Exit.void));
    };
    const launch = contexts.signInContext.bind(contexts);
    const attempt = <T>(start: () => Promise<T>) =>
      Effect.tryPromise({ try: start, catch: (cause) => new ServerBrowserLaunchError({ cause }) });
    return yield* Effect.gen(function* () {
      const proxy = yield* publicProxy;
      const context = yield* Effect.acquireRelease(
        attempt(() => launch(proxy.port)),
        (ctx) => Effect.promise(() => ctx.close().catch(Function.constVoid)),
      );
      isolatedSignIns.set(threadId, context);
      yield* attempt(() =>
        context.route("**/*", (route) => {
          const target = URL.parse(route.request().url());
          return target?.protocol === "https:" && !target.port ? route.continue() : route.abort();
        }),
      );
      const opened = yield* openTab({
        threadId,
        runtime: "server",
        profileId: INCOGNITO_BROWSER_PROFILE_ID,
        headless: true,
        automationOwner: threadId,
        reveal: false,
      });
      tab = opened;
      yield* attempt(() => opened.page.goto(url, { waitUntil: "commit", timeout: 15_000 }));
      const active = () =>
        !opened.closing && !opened.page.isClosed() && isolatedSignIns.get(threadId) === context;
      return {
        threadId,
        tabId: opened.tabId,
        active,
        discard,
        save: (id: string) =>
          attempt(() => saveSiteCookies(opened.page, site, () => contexts.contextFor(id))).pipe(
            Effect.orElseSucceed(() => false),
          ),
      } satisfies IsolatedSignIn;
    }).pipe(
      Scope.provide(scope),
      Effect.onError(() => Effect.sync(discard)),
      Effect.orElseSucceed(() => undefined),
    );
  }, Effect.uninterruptible);

  // SCIENT-FORK:END

  return ServerBrowser.of({
    // SCIENT-FORK:START — Share only tabs that are already running on this server.
    openIsolatedSignIn,
    canShareSignIn: (threadId, tabId) => {
      const tab = tabs.get(tabKey(threadId, tabId));
      return (
        !!tab &&
        !tab.desktop &&
        !tab.closing &&
        !tab.page.isClosed() &&
        !isolatedSignIns.has(threadId)
      );
    },
    // SCIENT-FORK:END
    exportDocumentPdf,
    navigateDocument,
    attachViewer,
    clearProfile,
    // SCIENT-FORK:START — Scient Accounts: one profile's jar, its generations, close and purge.
    profileCookies,
    profileGenerations: Effect.fn("ServerBrowser.profileGenerations")(
      (generations: ReadonlyMap<string, number>) =>
        Effect.sync(() => contexts.setGenerations(generations)),
    ),
    closeProfile: Effect.fn("ServerBrowser.closeProfile")((profileId: string) =>
      Effect.tryPromise({
        try: () => reopenProfileTabs(profileId),
        catch: (cause) => new ProfileCookiesError({ profileId, cause }),
      }),
    ),
    purgeProfile: Effect.fn("ServerBrowser.purgeProfile")(
      (profileId: string, generation?: number) =>
        Effect.promise(() =>
          contexts.purgeProfile(profileId, generation).then(
            () => true,
            () => false,
          ),
        ),
    ),
    quarantinedProfiles: () => contexts.quarantinedProfiles(),
    // SCIENT-FORK:END
    profileReporter,
    openDownload,
    answerFileChooser,
  });
});

// SCIENT-FORK:START — The same memoized sign-in service is used by Accounts and the stream.
export const layer = Layer.effect(ServerBrowser, make).pipe(Layer.provide(SignInAttempts.layer));
// SCIENT-FORK:END
