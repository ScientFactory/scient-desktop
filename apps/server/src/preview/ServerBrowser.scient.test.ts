import {
  ArtifactProducerId,
  ProducingOperationId,
  LogicalDocumentKey,
} from "@scientfactory/document-artifacts";
import { HUJI_TRIAL_THREAD } from "../scient/accounts/hujiTrial.ts";
import * as NodeEvents from "node:events";
import * as NodeVM from "node:vm";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Playwright download fakes write real files outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { AccountId } from "@t3tools/contracts/scient/accounts";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PreviewTabId, type PreviewEvent } from "@t3tools/contracts/preview";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  PreviewAutomationLoadError,
  PreviewAutomationOperation,
  PreviewAutomationSnapshot,
  PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { beforeEach, expect, vi } from "vite-plus/test";

import {
  makeGeneratedDocumentStore,
  minimalPdf,
} from "../scient/documentExport/DocumentExportTestUtils.ts";
import * as ServerConfig from "../config.ts";
// SCIENT-FORK:START — Scient Browser: a task's signed-in browsing stays in one persistent store.
import {
  PersistentBindingStore,
  persistentBindingRefused,
} from "../scient/browser/PersistentBrowserBinding.ts";
// SCIENT-FORK:END
import { AccountsService } from "../scient/accounts/AccountsService.ts";
import * as SignInAttempts from "../scient/accounts/agent/signInAttempts.ts";
import { ownerSignInLink } from "../scient/accounts/agent/ownerSignInLink.ts";
import { makeHarness } from "../scient/accounts/Accounts.testkit.ts";
import { findProfiles } from "../scient/accounts/agent/findProfiles.ts";
import { personRunSession } from "../scient/accounts/agent/browserOperations.ts";
import { signInDetectionScript } from "../scient/accounts/signIn/detection.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Broker from "../mcp/PreviewAutomationBroker.ts";
import { scientInvocationForMcp } from "../mcp/ScientMcpInvocation.ts";
import { AGENT_CLOSE_INPUT } from "../scient/browser/agentClose.ts";
import * as SavedTabs from "../scient/browser/SavedTabs.ts";
import type { BrowserActivity } from "../scient/browser/BrowserActivity.ts";
import * as DesktopChannel from "./DesktopBrowserChannel.ts";
import * as Manager from "./Manager.ts";
import * as PreviewAgentActivity from "./PreviewAgentActivity.ts";
import * as ServerBrowser from "./ServerBrowser.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";
import { SessionControl } from "./SessionControl.ts";

// SCIENT-FORK:START — Scient Accounts: the jar's quarantine, as the jar hands it over (round 6m).
const quarantined: string[] = [];
/** Each profile's own context, as the pool knows it (round 6o). */
const profileContexts = new WeakMap<object, string>();
let onContextMade: ((context: ReturnType<typeof makeContext>) => void) | null = null;
/** A close waiting for a copy's hold on the profile (round 6s). */
let closeWait: {
  readonly entered: PromiseWithResolvers<void>;
  readonly released: PromiseWithResolvers<void>;
} | null = null;
const jarQuarantine = vi.hoisted(() => ({ hold: undefined as (() => void) | undefined }));
vi.mock("../scient/accounts/profileCookieJar.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../scient/accounts/profileCookieJar.ts")>()),
  openProfileCookieJar: async (
    _context: unknown,
    _stopping: unknown,
    _deadline: unknown,
    quarantineProfile: () => void,
  ) => {
    jarQuarantine.hold = quarantineProfile;
    return { jar: { quarantined: () => false }, close: async () => undefined };
  },
}));
// SCIENT-FORK:END
vi.mock("./ServerBrowserContexts.ts", () => ({
  presentAsChrome: async () => {},
  grantPreviewPermissions: async () => {},
  pagePainting: async () => undefined,
  ServerBrowserContexts: class {
    private readonly onClose: ((context: BrowserContext) => void) | undefined;
    constructor(options: { onContextClose?: (context: BrowserContext) => void }) {
      this.onClose = options.onContextClose;
    }
    async contextFor(profileId: string, isolationKey?: string) {
      if (serverProfiles) {
        const context = serverProfiles.get(profileId);
        if (!context) throw new Error("Unexpected browser profile");
        return context;
      }
      if (realContextOverride) return realContextOverride;
      contextRequests.push({ profileId, isolated: isolationKey !== undefined });
      if (contextFailure) throw contextFailure;
      contextEntered?.resolve();
      await contextGate?.promise;
      const context = makeContext(this.onClose);
      if (isolationKey === undefined) profileContexts.set(context, profileId);
      onContextMade?.(context);
      const setupFailure = pageSetupFailure;
      if (setupFailure) {
        context.newCDPSession = async () => {
          throw setupFailure;
        };
      }
      contexts.push(context);
      return context as unknown as BrowserContext;
    }
    async signInContext() {
      if (!realContextOverride) throw new Error("Expected a new context");
      return realContextOverride;
    }
    async scratchPage() {
      return encoderPageOverride ?? (makeEncoderPage() as unknown as Page);
    }
    async connectDesktopPage(endpoint: string) {
      const context = makeContext(undefined, desktopPageUrl);
      context.page.viewportSize.mockReturnValue(null);
      const browser = { close: vi.fn(async () => {}) };
      desktopConnections.push({ endpoint, context, browser });
      desktopConnectionStarted?.resolve();
      await desktopConnectionGate?.promise;
      return { browser, page: context.page as unknown as Page };
    }
    async close() {
      for (const context of contexts) await context.close();
    }
    // SCIENT-FORK:START — Scient Accounts: a Clear closes a profile's context.
    /** Closes the profile's shared context, as a Clear does before its next page opens. */
    async closeProfile(profileId: string) {
      // A fenced profile's close is refused, as the pool refuses it (round 6q).
      if (quarantined.includes(profileId))
        throw new Error("This profile is unavailable until the server restarts.");
      // A copy's hold it waits for; fenced meanwhile, it is refused after the wait (6r, 6s).
      if (closeWait) {
        closeWait.entered.resolve();
        await closeWait.released.promise;
        if (quarantined.includes(profileId))
          throw new Error("This profile is unavailable until the server restarts.");
      }
      for (const [index, request] of contextRequests.entries())
        if (request.profileId === profileId && !request.isolated) await contexts[index]?.close();
    }
    /** A copy's hold on a profile's context (round 6m: what a quarantine starts from). */
    readonly leases = {
      lease: async (_profileId: string) => ({
        context: {} as BrowserContext,
        stopping: () => false,
        release: async () => undefined,
      }),
    };
    contextGeneration() {
      return 0;
    }
    // SCIENT-FORK:START — Scient Browser: each profile's server store, as the pool binds it.
    async bindingFor(profileId: string) {
      if (profileId === "incognito") throw persistentBindingRefused("unsupported");
      const store = serverStores.get(profileId) ?? { generation: 0, storeId: `store-${profileId}` };
      serverStores.set(profileId, store);
      return { engine: "server" as const, profileId, ...store };
    }
    async checkBinding(binding: { profileId: string; generation: number; storeId: string }) {
      const store = serverStores.get(binding.profileId);
      if (store?.generation !== binding.generation || store.storeId !== binding.storeId)
        throw persistentBindingRefused("cleared", binding.profileId);
    }
    async boundContext(binding: { profileId: string; generation: number; storeId: string }) {
      await this.checkBinding(binding);
      return this.contextFor(binding.profileId);
    }
    // SCIENT-FORK:END
    quarantineProfile(profileId: string) {
      quarantined.push(profileId);
    }
    isQuarantined(profileId: string) {
      return quarantined.includes(profileId);
    }
    profileOf(context: object) {
      return profileContexts.get(context);
    }
    // SCIENT-FORK:END
  },
}));

function makeFrame() {
  const frame = {
    copy: "",
    detached: false,
    isDetached: () => frame.detached,
    recording: Promise.withResolvers<void>(),
  };
  return frame;
}

const PNG_HEADER = (() => {
  const header = Buffer.alloc(24);
  header.write("IHDR", 12);
  header.writeUInt32BE(1280, 16);
  header.writeUInt32BE(800, 20);
  return header.toString("base64");
})();

function makeSession(
  frame: ReturnType<typeof makeFrame> | undefined,
  viewport: { width: number; height: number },
) {
  const events = new NodeEvents.EventEmitter();
  return {
    on: vi.fn((name: string, callback: (...args: unknown[]) => void) => events.on(name, callback)),
    off: (name: string, callback: (...args: unknown[]) => void) => events.off(name, callback),
    emit: (name: string, ...args: unknown[]) => events.emit(name, ...args),
    emitAsync: (name: string, ...args: unknown[]) =>
      Promise.all(events.listeners(name).map((listener) => listener(...args))),
    detach: vi.fn(async () => {}),
    send: vi.fn(async (method: string, input?: unknown): Promise<Record<string, unknown>> => {
      if (method === "Fetch.enable" && initialAuthChallenge) {
        events.emit("Fetch.authRequired", initialAuthChallenge);
      }
      if (method === "Page.getNavigationHistory") return { currentIndex: 0, entries: [{}] };
      if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { pageX: 0, pageY: 0 } };
      if (method === "Page.captureScreenshot") {
        if ((input as { format: string }).format === "jpeg" && heldStill) await heldStill();
        // A snapshot sizes its screenshot from the PNG header; viewers get JPEG frames as-is.
        return { data: (input as { format: string }).format === "png" ? PNG_HEADER : "ZnJhbWU=" };
      }
      // Snapshots shrink their screenshot in the page; the header stands in for the result.
      if (method === "Runtime.callFunctionOn") return { result: { value: PNG_HEADER } };
      if (method === "Network.getCookies") return { cookies: [] };
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
      if (method === "Page.createIsolatedWorld") {
        const worldContexts: Record<string, number> = {
          "t3-preview-viewport": 9,
          "t3-preview-title": 11,
          "t3-preview": 1,
        };
        return {
          executionContextId: worldContexts[(input as { worldName: string }).worldName] ?? 7,
        };
      }
      // A title watch settles only when the document's title changes.
      if (method === "Runtime.evaluate" && (input as { contextId?: number }).contextId === 11)
        return new Promise(() => {});
      if (method === "Runtime.evaluate" && (input as { contextId?: number }).contextId === 1) {
        return { result: { value: [] } };
      }
      if (method === "Page.addScriptToEvaluateOnNewDocument") frame?.recording.resolve();
      // The recorder drops its last copy on every copy or cut key it sees.
      if (
        method === "Input.dispatchKeyEvent" &&
        ["copy", "cut"].includes((input as { commands?: Array<string> }).commands?.[0] ?? "")
      ) {
        if (focusedFrame) focusedFrame.copy = keyCopy;
        else pageCopy = keyCopy;
      }
      if (method === "Runtime.evaluate" && (input as { contextId?: number }).contextId === 7) {
        if ((input as { expression?: string }).expression === signInDetectionScript)
          return { result: { value: { origin: "https://example.test", codeCue: true } } };
        const value = frame ? frame.copy : pageCopy;
        if (frame) frame.copy = "";
        else pageCopy = "";
        return { result: { value } };
      }
      if (method === "Runtime.evaluate" && (input as { contextId?: number }).contextId === 9)
        return desktopSizeAnswer?.() ?? { result: { value: { ...viewport } } };
      return { result: { value: "evaluated" } };
    }),
  };
}

function fileChooserElement(accept: string) {
  return {
    getAttribute: async () => accept,
    evaluate: (probe: (element: { ownerDocument: unknown }) => boolean) =>
      Promise.resolve(
        probe({
          ownerDocument: (globalThis as typeof globalThis & { document?: unknown }).document,
        }),
      ),
  };
}

function makeContext(onClose?: (context: BrowserContext) => void, initialUrl = "about:blank") {
  const events = new NodeEvents.EventEmitter();
  const nativeFileChooser = vi.fn();
  const setChooserFiles = vi.fn(async (_files: unknown) => {});
  const sessions: ReturnType<typeof makeSession>[] = [];
  let url = initialUrl;
  let viewport: ReturnType<Page["viewportSize"]> = { width: 1280, height: 800 };
  const cssViewport = { width: 1920, height: 1080 };
  let closed = false;
  let contextClosed = false;
  const page = {
    on: (name: string, callback: (...args: unknown[]) => void) => events.on(name, callback),
    once: (name: string, callback: (...args: unknown[]) => void) => events.once(name, callback),
    off: (name: string, callback: (...args: unknown[]) => void) => events.off(name, callback),
    emit: (name: string, ...args: unknown[]) => events.emit(name, ...args),
    nativeFileChooser,
    setChooserFiles,
    openFileChooser: () => {
      if (
        !events.emit("filechooser", {
          isMultiple: () => false,
          element: () => fileChooserElement(".csv"),
          setFiles: setChooserFiles,
        })
      ) {
        nativeFileChooser();
      }
    },
    emitAsync: (name: string, ...args: unknown[]) =>
      Promise.all(events.listeners(name).map((listener) => listener(...args))),
    setDefaultTimeout: vi.fn(),
    consoleMessages: vi.fn(async () => []),
    pageErrors: vi.fn(async () => []),
    setDefaultNavigationTimeout: vi.fn(),
    context: () => context,
    mainFrame: () => page,
    frames: () => [page],
    url: () => url,
    commit: (next: string) => {
      url = next;
    },
    title: vi.fn(async () => "test page"),
    viewportSize: vi.fn(() => viewport),
    setViewportSize: vi.fn(async (size: typeof viewport) => {
      viewport = size;
    }),
    goto: vi.fn(async (next: string, _options?: { timeout?: number; waitUntil?: string }) => {
      const pending = initialNavigation;
      initialNavigation = null;
      await pending?.();
      url = next;
      events.emit("load");
    }),
    goBack: vi.fn(async () => {}),
    goForward: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
    emulateMedia: vi.fn(async () => {}),
    waitForLoadState: vi.fn(async (_state?: string, _options?: { timeout?: number }) => {}),
    waitForURL: vi.fn(async () => {}),
    waitForFunction: vi.fn(async () => {}),
    pdf: vi.fn(async () => Buffer.from(minimalPdf("live-server-page"))),
    evaluate: vi.fn(async (script?: unknown): Promise<unknown> =>
      String(script).includes("getEntriesByType")
        ? []
        : { url, title: "test page", loading: false, visibleText: "delete" },
    ),
    ariaSnapshot: vi.fn(async () => '- button "delete" [ref=e1]'),
    locator: vi.fn((): unknown => {
      throw new Error("Unexpected locator action");
    }),
    isClosed: () => closed,
    // Models Playwright: unload handlers always run, but `beforeunload` only with
    // `runBeforeUnload`, and a guarding page stays open behind a `beforeunload` dialog.
    beforeUnload: "none" as "none" | "listen" | "guard",
    unloadEvents: [] as string[],
    beforeUnloadDialog: null as null | {
      accept: ReturnType<typeof vi.fn>;
      dismiss: ReturnType<typeof vi.fn>;
    },
    // Set to hold the page open after `beforeunload` until resolved, as Playwright's
    // `runBeforeUnload` close resolves before the page actually closes.
    unloadGate: null as PromiseWithResolvers<void> | null,
    removed: false,
    pagehideBinding: null as (() => void) | null,
    pagehideWatched: Promise.withResolvers<void>(),
    exposeFunction: vi.fn(async (_name: string, callback: () => void) => {
      page.pagehideBinding = callback;
      page.pagehideWatched.resolve();
    }),
    close: vi.fn(async (options?: { runBeforeUnload?: boolean }) => {
      if (closed) return;
      const finish = () => {
        if (closed || page.removed) return;
        page.unloadEvents.push("pagehide");
        page.pagehideBinding?.();
        page.unloadEvents.push("visibilitychange");
        closed = true;
        events.emit("close");
      };
      if (!options?.runBeforeUnload || page.beforeUnload === "none") return finish();
      page.unloadEvents.push("beforeunload");
      if (page.beforeUnload === "listen" && page.unloadGate) {
        void page.unloadGate.promise.then(finish);
        return;
      }
      if (page.beforeUnload === "listen") return finish();
      const dialog = {
        type: () => "beforeunload",
        message: () => "",
        defaultValue: () => "",
        accept: vi.fn(async () => finish()),
        dismiss: vi.fn(async () => {}),
      };
      page.beforeUnloadDialog = dialog;
      events.emit("dialog", dialog);
    }),
  };
  const context = {
    page,
    sessions,
    cssViewport,
    newPage: async () => page as unknown as Page,
    grantPermissions: vi.fn(async () => {}),
    newCDPSession: async (target: unknown) => {
      const session = makeSession(
        target === page ? undefined : (target as ReturnType<typeof makeFrame>),
        cssViewport,
      );
      sessions.push(session);
      return session;
    },
    closing: Promise.withResolvers<void>(),
    close: vi.fn(async () => {
      if (contextClosed) return;
      contextClosed = true;
      context.closing.resolve();
      await page.close();
      onClose?.(context as unknown as BrowserContext);
    }),
  };
  return context;
}

// Runs the real encoder script against fake canvas and MediaRecorder globals.
function makeEncoderPage() {
  let paintedFrame = "";
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage(bitmap: { pixels: string }) {
        paintedFrame = bitmap.pixels;
      },
      fillRect() {},
    }),
    captureStream: (frameRate?: number) => ({
      frameRate,
      getTracks: () => [],
      getVideoTracks: () => [{ requestFrame() {} }],
    }),
  };
  const video = {
    play: async () => {},
    pause() {},
    requestVideoFrameCallback: (callback: () => void) => queueMicrotask(callback),
  };
  class FakeMediaRecorder {
    static isTypeSupported = (type: string) => type === "video/webm";
    mimeType = "video/webm";
    state = "inactive";
    onstart: (() => void) | null = null;
    onstop: (() => void) | null = null;
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    readonly stream: { frameRate?: number };
    constructor(stream: { frameRate?: number }, options: { videoBitsPerSecond: number }) {
      this.stream = stream;
      encoderStreams.push({
        frameRate: stream.frameRate,
        bitsPerSecond: options.videoBitsPerSecond,
      });
    }
    start() {
      this.state = "recording";
      this.onstart?.();
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob([paintedFrame]) });
      this.onstop?.();
    }
  }
  const sandbox: Record<string, unknown> = {
    document: { createElement: (tag: string) => (tag === "video" ? video : canvas) },
    Path2D: function Path2D() {},
    MediaRecorder: FakeMediaRecorder,
    createImageBitmap: async (blob: Blob) => {
      await decodeGate?.promise;
      return { width: 1280, height: 800, pixels: await blob.text(), close() {} };
    },
    atob,
    btoa,
    Blob,
    performance,
    setInterval,
    clearInterval,
  };
  sandbox.window = sandbox;
  const context = NodeVM.createContext(sandbox);
  return {
    ...makeContext().page,
    evaluate: vi.fn(async (script: string | ((arg: unknown) => unknown), arg?: unknown) =>
      typeof script === "string"
        ? NodeVM.runInContext(script, context)
        : NodeVM.runInContext(`(${script.toString()})`, context)(arg),
    ),
  };
}

const contexts: ReturnType<typeof makeContext>[] = [];
let encoderPageOverride: Page | undefined;
let realContextOverride: BrowserContext | undefined;
let serverProfiles: Map<string, BrowserContext> | undefined;
// SCIENT-FORK:START — Scient Browser: each profile's server store (generation and stamp).
const serverStores = new Map<string, { generation: number; storeId: string }>();
// SCIENT-FORK:END
const encoderStreams: Array<{ frameRate: number | undefined; bitsPerSecond: number }> = [];
let decodeGate: PromiseWithResolvers<void> | null = null;
const contextRequests: Array<{ profileId: string; isolated: boolean }> = [];
let contextGate: PromiseWithResolvers<void> | null = null;
let contextEntered: PromiseWithResolvers<void> | null = null;
let heldStill: (() => Promise<void>) | null = null;
let pageCopy = "";
let keyCopy = "";
let focusedFrame: ReturnType<typeof makeFrame> | null = null;
let contextFailure: Error | null = null;
let pageSetupFailure: Error | null = null;
let initialNavigation: (() => Promise<void>) | null = null;
let initialAuthChallenge: Record<string, unknown> | null = null;
let nativeOperations = false;
let desktopRendersNext = false;
let desktopPageUrl = "about:blank";
let desktopConnectionGate: PromiseWithResolvers<void> | null = null;
let desktopConnectionStarted: PromiseWithResolvers<void> | null = null;
/** Replaces the answer to the desktop page's size reads. */
let desktopSizeAnswer: (() => Promise<Record<string, unknown>>) | null = null;
const desktopDetaches = new NodeEvents.EventEmitter();
let desktopDetachReady = Promise.withResolvers<void>();
let desktopReleased = Promise.withResolvers<void>();
const desktopTabs = new Set<string>();
/** Tabs the server waited for the desktop to take. */
const desktopAttachWaits: Array<string> = [];
const desktopRenders = (tabId: string) => {
  if (desktopRendersNext) {
    desktopRendersNext = false;
    desktopTabs.add(tabId);
  }
  return desktopTabs.has(tabId);
};
/** When set, a desktop that has not attached a tab waits for it the way the real channel does. */
const shownDesktopTabs = new (class extends Set<string> {
  override add(tabId: string) {
    super.add(tabId);
    desktopDetaches.emit("shown", tabId);
    return this;
  }
})();
const releasedDesktopTabs: Array<string> = [];
const desktopViewerSizes: Array<string | null> = [];
const desktopViewerSizeOffers = new NodeEvents.EventEmitter();
const desktopLoadFailures = new Map<string, PreviewAutomationLoadError>();
const desktopTurns = new NodeEvents.EventEmitter();
let desktopActivity: BrowserActivity | undefined;
const desktopConnections: Array<{
  endpoint: string;
  context: ReturnType<typeof makeContext>;
  browser: { close: ReturnType<typeof vi.fn> };
}> = [];
let managerEventsSubscribed = Promise.withResolvers<void>();
let automationHostReady = Promise.withResolvers<void>();
let desktopDetachSubscribed = Promise.withResolvers<void>();
let desktopAttachSubscribed = Promise.withResolvers<void>();
let onDesktopRelease: (tabId: string) => void = () => {};
let desktopPopupSubscribed = Promise.withResolvers<void>();
const adoptedPopups: Array<{ tabId: string; popupId: string }> = [];
const closedWindows: Array<string> = [];
/** Whether the desktop attaches a pop-up it was asked to adopt. */
let popupsAttach = true;
const browserHostReady = Effect.promise(() =>
  Promise.all([managerEventsSubscribed.promise, automationHostReady.promise]),
);
let onDesktopAttachHandled: () => void = () => {};
const testThread = {
  threadId: ThreadId.make("browser-test-thread"),
  providerSessionId: "agent-a",
  providerInstanceId: ProviderInstanceId.make("codex"),
};
const scope = {
  environmentId: EnvironmentId.make("browser-test-environment"),
  ...testThread,
  requestNamespace: "browser-test",
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};
const noManagerEventHook = (_event: PreviewEvent): Effect.Effect<void> => Effect.void;
let onManagerEventHandled: (event: PreviewEvent) => Effect.Effect<void> = noManagerEventHook;
const observedManager = Layer.effect(
  Manager.PreviewManager,
  Effect.gen(function* () {
    const manager = yield* Manager.PreviewManager;
    // The browser subscribes while it starts. An event counts as handled once the browser's
    // subscription is drained and waiting again, so its runForEach handler has returned.
    const handlerWatch = yield* manager.subscribeEvents;
    let browserSubscription: PubSub.Subscription<PreviewEvent> | undefined;
    const browserIdle = Effect.promise(() =>
      expect
        .poll(
          () =>
            browserSubscription !== undefined &&
            Option.getOrElse(PubSub.remainingUnsafe(browserSubscription), () => 0) === 0 &&
            browserSubscription.pollers.length > 0,
          { interval: 5 },
        )
        .toBe(true),
    );
    yield* Stream.fromSubscription(handlerWatch).pipe(
      Stream.runForEach((event) => {
        const handled = onManagerEventHandled;
        return handled === noManagerEventHook
          ? Effect.void
          : browserIdle.pipe(Effect.andThen(Effect.suspend(() => handled(event))));
      }),
      Effect.forkScoped,
    );
    return {
      ...manager,
      subscribeEvents: Effect.map(manager.subscribeEvents, (subscription) => {
        browserSubscription = subscription;
        managerEventsSubscribed.resolve();
        return subscription;
      }),
    };
  }),
).pipe(Layer.provide(Manager.layer));
const observedBroker = Layer.effect(
  Broker.PreviewAutomationBroker,
  Effect.gen(function* () {
    const broker = yield* Broker.PreviewAutomationBroker;
    return Broker.PreviewAutomationBroker.of({
      ...broker,
      connect: Effect.fn("ServerBrowserTest.connect")(
        (...args: Parameters<typeof broker.connect>) =>
          broker
            .connect(...args)
            .pipe(
              Effect.map((events) =>
                events.pipe(
                  Stream.flatMap((event) =>
                    Stream.concat(
                      Stream.succeed(event),
                      event.type === "connected"
                        ? Stream.fromEffectDrain(Effect.sync(() => automationHostReady.resolve()))
                        : Stream.empty,
                    ),
                  ),
                ),
              ),
            ),
      ),
    });
  }),
).pipe(Layer.provide(Broker.layer));
const dependencies = Layer.mergeAll(
  observedBroker,
  observedManager,
  Layer.succeed(ServerEnvironment.ServerEnvironment, {
    getEnvironmentId: Effect.succeed(scope.environmentId),
    getDescriptor: Effect.die("unused descriptor"),
  }),
  Layer.succeed(PreviewBrowser.PreviewBrowser, {
    executable: Effect.die("mock Chromium does not need an executable"),
    installed: Effect.die("mock Chromium does not need an executable"),
  }),
  Layer.succeed(DesktopChannel.DesktopBrowserChannel, {
    isRecording: () => false,
    get available() {
      return serverProfiles === undefined;
    },
    awaitAttached: (key) =>
      Effect.sync(() => {
        desktopAttachWaits.push(key.tabId);
        return desktopRenders(key.tabId);
      }),
    detached: Stream.callback<{ threadId: string; tabId: string }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const onDetach = (key: { threadId: string; tabId: string }) =>
            Queue.offerUnsafe(queue, key);
          desktopDetaches.on("detach", onDetach);
          desktopDetachSubscribed.resolve();
          desktopDetachReady.resolve();
          return onDetach;
        }),
        (onDetach) => Effect.sync(() => desktopDetaches.off("detach", onDetach)),
      ),
    ),
    attached: Stream.callback<{ threadId: string; tabId: string }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const onAttach = (key: { threadId: string; tabId: string }) =>
            Queue.offerUnsafe(queue, key);
          desktopDetaches.on("attach", onAttach);
          desktopAttachSubscribed.resolve();
          return onAttach;
        }),
        (onAttach) => Effect.sync(() => desktopDetaches.off("attach", onAttach)),
      ),
    ).pipe(
      Stream.flatMap((event) =>
        Stream.concat(
          Stream.succeed(event),
          Stream.fromEffectDrain(Effect.sync(() => onDesktopAttachHandled())),
        ),
      ),
    ),
    isAttached: (key) => Effect.sync(() => desktopRenders(key.tabId)),
    isShown: (key) => shownDesktopTabs.has(key.tabId),
    awaitShown: (key, timeout) =>
      shownDesktopTabs.has(key.tabId)
        ? Effect.succeed(true)
        : Effect.callback<boolean>((resume) => {
            const onShown = (tabId: string) => {
              if (tabId === key.tabId) resume(Effect.succeed(true));
            };
            desktopDetaches.on("shown", onShown);
            return Effect.sync(() => desktopDetaches.off("shown", onShown));
          }).pipe(Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.succeed(false) })),
    loadFailure: (key) => desktopLoadFailures.get(key.tabId),
    endpoint: (key, activity) =>
      Effect.acquireRelease(
        Effect.succeed(`ws://desktop/${key.tabId}`).pipe(
          Effect.tap(() => Effect.sync(() => (desktopActivity = activity))),
        ),
        () =>
          Effect.sync(() => {
            releasedDesktopTabs.push(key.tabId);
            onDesktopRelease(key.tabId);
            desktopDetaches.emit("release", key.tabId);
            desktopReleased.resolve();
          }),
      ),
    pointer: () => Effect.void,
    viewerSize: (_key, size) =>
      Effect.sync(() => {
        desktopViewerSizes.push(size && `${size.width}x${size.height}`);
        desktopViewerSizeOffers.emit("offer");
      }),
    turn: (threadId, active) => Effect.sync(() => desktopTurns.emit("turn", threadId, active)),
    popups: Stream.callback<DesktopChannel.DesktopPopup>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const onPopup = (popup: DesktopChannel.DesktopPopup) => Queue.offerUnsafe(queue, popup);
          desktopDetaches.on("popup", onPopup);
          desktopPopupSubscribed.resolve();
          return onPopup;
        }),
        (onPopup) => Effect.sync(() => desktopDetaches.off("popup", onPopup)),
      ),
    ),
    // The desktop attaches the waiting window as the named tab.
    get openOperation() {
      return nativeOperations
        ? (key: { tabId: string }) =>
            Effect.sync(() => {
              desktopTabs.add(key.tabId);
            })
        : undefined;
    },
    adoptPopup: (key, popupId) =>
      Effect.sync(() => {
        adoptedPopups.push({ tabId: key.tabId, popupId });
        if (popupsAttach) desktopTabs.add(key.tabId);
      }),
    closeWindow: (key) =>
      Effect.sync(() => {
        closedWindows.push(key.tabId);
      }),
  }),
  PreviewAgentActivity.layer,
).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-server-browser-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const layer = ServerBrowser.layer.pipe(Layer.provideMerge(dependencies));
const ready = Effect.gen(function* () {
  const browser = yield* ServerBrowser.ServerBrowser;
  const broker = yield* Broker.PreviewAutomationBroker;
  yield* browserHostReady;
  const opened = yield* broker.invoke<PreviewAutomationStatus>({
    scope,
    operation: "open",
    input: { reuseExistingTab: false, show: false },
  });
  const tabId = PreviewTabId.make(opened.tabId!);
  return { browser, broker, tabId };
});
const viewerInput = (tabId: string, canOperate: boolean) => ({
  threadId: scope.threadId,
  tabId,
  canOperate,
  maxWidth: 1280,
  maxHeight: 800,
  quality: 70,
});

beforeEach(() => {
  contexts.length = 0;
  quarantined.length = 0;
  serverStores.clear();
  onContextMade = null;
  closeWait = null;
  encoderPageOverride = undefined;
  realContextOverride = undefined;
  serverProfiles = undefined;
  encoderStreams.length = 0;
  decodeGate = null;
  contextRequests.length = 0;
  contextGate = null;
  contextEntered = null;
  heldStill = null;
  onManagerEventHandled = noManagerEventHook;
  contextFailure = null;
  pageSetupFailure = null;
  initialNavigation = null;
  initialAuthChallenge = null;
  pageCopy = "";
  keyCopy = "";
  focusedFrame = null;
  desktopTabs.clear();
  desktopAttachWaits.length = 0;
  shownDesktopTabs.clear();
  desktopLoadFailures.clear();
  desktopRendersNext = false;
  desktopPageUrl = "about:blank";
  desktopConnectionGate = null;
  desktopConnectionStarted = null;
  desktopSizeAnswer = null;
  desktopDetachReady = Promise.withResolvers<void>();
  desktopReleased = Promise.withResolvers<void>();
  releasedDesktopTabs.length = 0;
  desktopViewerSizes.length = 0;
  desktopConnections.length = 0;
  managerEventsSubscribed = Promise.withResolvers<void>();
  automationHostReady = Promise.withResolvers<void>();
  desktopDetachSubscribed = Promise.withResolvers<void>();
  desktopAttachSubscribed = Promise.withResolvers<void>();
  desktopPopupSubscribed = Promise.withResolvers<void>();
  adoptedPopups.length = 0;
  closedWindows.length = 0;
  popupsAttach = true;
  onDesktopRelease = () => {};
  onDesktopAttachHandled = () => {};
});

const pdfSourceSignals = {
  bodyTextLength: 73,
  imageCount: 2,
  brokenImageCount: 0,
  canvasCount: 1,
  videoCount: 0,
  iframeCount: 0,
  scrollWidth: 800,
  scrollHeight: 2400,
};
const documentTarget = (tabId: PreviewTabId) =>
  Effect.gen(function* () {
    const manager = yield* Manager.PreviewManager;
    const state = yield* manager.list({ threadId: scope.threadId });
    return {
      threadId: scope.threadId,
      tabId,
      expectedServerEpoch: state.serverEpoch,
      expectedSourceUrl: contexts[0]!.page.url(),
    };
  });
const pdfInput = {
  logicalDocumentKey: LogicalDocumentKey.make("browser-pdf:live"),
  operationId: ProducingOperationId.make("print-live"),
  producerId: ArtifactProducerId.make("scient.browser-pdf"),
};

/** One folder and the servers that run on it, one after another, each to its normal stop. */
const makeRestarts = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-browser-restart-" });
  const saved = SavedTabs.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
    Layer.provide(NodeServices.layer),
  );
  return <A, E>(
    run: Effect.Effect<
      A,
      E,
      | Broker.PreviewAutomationBroker
      | Manager.PreviewManager
      | ServerBrowser.ServerBrowser
      | Scope.Scope
    >,
  ) =>
    Effect.suspend(() => {
      contexts.length = 0;
      contextRequests.length = 0;
      managerEventsSubscribed = Promise.withResolvers<void>();
      automationHostReady = Promise.withResolvers<void>();
      return browserHostReady.pipe(
        Effect.andThen(run),
        Effect.scoped,
        Effect.provide(Layer.fresh(layer).pipe(Layer.provide(saved))),
      );
    });
}).pipe(Effect.provide(NodeServices.layer));
const pageLoaded = (news: PubSub.Subscription<PreviewEvent>, tabId: string) =>
  PubSub.take(news).pipe(
    Effect.repeat({
      until: (event) =>
        event.type === "navigated" &&
        event.tabId === tabId &&
        event.snapshot.navStatus._tag === "Success",
    }),
  );
/** Opens a tab as the person does, and waits for its page. */
const openPersonTab = Effect.fn(function* (url: string, profileId = "profile-work") {
  const manager = yield* Manager.PreviewManager;
  const news = yield* manager.subscribeEvents;
  const { tabId } = yield* manager.open({
    threadId: scope.threadId,
    url,
    runtime: "server",
    profileId,
  });
  yield* pageLoaded(news, tabId);
  return PreviewTabId.make(tabId);
});
const askBrowser = <A = PreviewAutomationStatus>(
  operation: PreviewAutomationOperation,
  tabId?: PreviewTabId,
  input: object = {},
  providerSessionId = scope.providerSessionId,
) =>
  Effect.gen(function* () {
    const broker = yield* Broker.PreviewAutomationBroker;
    return yield* broker.invoke<A>({
      scope: { ...scope, providerSessionId },
      operation,
      input,
      ...(tabId === undefined ? {} : { tabId }),
    });
  });
/** The desktop window that draws the tab closes. */
const windowCloses = (tabId: PreviewTabId) =>
  Effect.suspend(() => {
    desktopTabs.clear();
    const released = desktopReleased.promise;
    desktopDetaches.emit("detach", { threadId: scope.threadId, tabId });
    return Effect.promise(() => released);
  });
const tabIdsOf = Effect.gen(function* () {
  const manager = yield* Manager.PreviewManager;
  const { sessions } = yield* manager.list({ threadId: scope.threadId });
  return sessions.map(({ tabId }) => tabId);
});

// regression: a restart for an update ended a conversation's tabs, and its agent, asked to go on,
// was refused the one it had noted.
it.effect("after a restart, an agent goes on in the tab it noted, and the others wait asleep", () =>
  Effect.gen(function* () {
    const server = yield* makeRestarts;
    const url = (page: string) => `https://course.example/${page}`;
    const [enrolment, player] = yield* server(
      Effect.all([openPersonTab(url("enrolment")), openPersonTab(url("player"))]),
    );

    yield* server(
      Effect.gen(function* () {
        // A look answers from what is known. Whether the agent may use a tab's profile is decided
        // from it, so nothing loads there yet.
        const status = yield* askBrowser("status", enrolment);
        expect(status).toMatchObject({
          tabId: enrolment,
          url: url("enrolment"),
          title: "test page",
          visible: false,
        });
        const waiting = (tabId: PreviewTabId, page: string) => ({
          tabId,
          url: url(page),
          profileId: "profile-work",
          owner: "unclaimed",
          ownedByCaller: false,
          visible: false,
        });
        expect(status.tabs).toEqual([waiting(enrolment, "enrolment"), waiting(player, "player")]);
        // A task is refused a tab outside its own store, and that wakes nothing either.
        yield* reportWorkAndHome(yield* ServerBrowser.ServerBrowser);
        for (const [operation, input] of [
          ["snapshot", {}],
          ["close", AGENT_CLOSE_INPUT],
          ["open", { profileId: "profile-work" }],
        ] as const)
          expect(yield* refusalOf(askBrowser(operation, enrolment, keyed(input)))).toMatch(
            /isn't one this task opened/,
          );
        expect(contextRequests).toEqual([]);

        // A new tab leaves the others asleep.
        const opened = yield* askBrowser("open", undefined, { reuseExistingTab: false });
        expect(opened.tabs).toHaveLength(1);
        yield* askBrowser("close", PreviewTabId.make(opened.tabId!));
        contextRequests.length = 0;
        contexts.length = 0;

        // Its next step there loads that page, once, in the profile it was in.
        yield* askBrowser("snapshot", enrolment);
        expect(contextRequests).toEqual([{ profileId: "profile-work", isolated: false }]);
        expect(contexts[0]!.page.goto.mock.calls.map(([address]) => address)).toEqual([
          url("enrolment"),
        ]);
        const both = yield* askBrowser("status");
        expect(both.tabId).toBe(enrolment);
        expect(both.tabs?.map(({ tabId }) => tabId)).toEqual([enrolment, player]);
        yield* (yield* Manager.PreviewManager).close({
          threadId: scope.threadId,
          tabId: enrolment,
        });
      }),
    );

    // The tab still open is found. The one closed since is not.
    yield* server(
      Effect.gen(function* () {
        expect(yield* Effect.flip(askBrowser("snapshot", enrolment))).toMatchObject({
          _tag: "PreviewAutomationTabNotFoundError",
        });
        // An agent that names none is told what there is to name.
        expect(yield* askBrowser("status")).toMatchObject({
          tabId: null,
          tabs: [{ tabId: player, url: url("player"), owner: "unclaimed" }],
        });
        expect(contexts).toHaveLength(0);
        expect((yield* askBrowser("open", player)).url).toBe(url("player"));
        expect(contexts[0]!.page.goto).toHaveBeenCalledExactlyOnceWith(
          url("player"),
          expect.anything(),
        );
      }),
    );

    // An action never runs on the empty page, however long the address takes.
    yield* server(
      Effect.gen(function* () {
        const started = Promise.withResolvers<void>();
        const arrives = Promise.withResolvers<void>();
        initialNavigation = () => {
          started.resolve();
          return arrives.promise;
        };
        const act = askBrowser("evaluate", player, { expression: "act()" });
        const acted = () =>
          contexts[0]!.sessions[0]!.send.mock.calls.filter(([, input]) =>
            JSON.stringify(input ?? null).includes("act()"),
          ).length;
        const acting = yield* refusalOf(act).pipe(Effect.forkChild);
        yield* Effect.promise(() => started.promise);
        yield* TestClock.adjust("15 seconds");
        expect(yield* Fiber.join(acting)).toMatch(/still loading, so nothing was done/);
        // Nor on the page of a load that failed: each try loads it again.
        arrives.reject(new Error("net::ERR_NAME_NOT_RESOLVED"));
        yield* Effect.promise(() => arrives.promise.catch(() => {}));
        initialNavigation = () => Promise.reject(new Error("net::ERR_NAME_NOT_RESOLVED"));
        expect(yield* refusalOf(act)).toMatch(/ERR_NAME_NOT_RESOLVED/);
        expect(acted()).toBe(0);
        yield* act;
        expect(acted()).toBe(1);
        expect(contexts[0]!.page.goto).toHaveBeenCalledTimes(3);
      }),
    );

    // A person watching without a window gets its page too.
    yield* server(
      Effect.gen(function* () {
        yield* (yield* ServerBrowser.ServerBrowser).attachViewer(viewerInput(player, true));
        expect(contexts[0]!.page.goto).toHaveBeenCalledExactlyOnceWith(
          url("player"),
          expect.anything(),
        );
      }),
    );

    // A window that draws the tab loads its page itself, so the server doesn't load it again.
    desktopRendersNext = true;
    desktopPageUrl = url("player");
    yield* server(
      Effect.gen(function* () {
        const news = yield* (yield* Manager.PreviewManager).subscribeEvents;
        yield* askBrowser("snapshot", player);
        yield* pageLoaded(news, player);
        expect(desktopConnections).toHaveLength(1);
        expect(desktopConnections[0]!.context.page.goto).not.toHaveBeenCalled();
      }),
    );

    // The person went back to it in their window first: a look joins the page they see.
    yield* server(
      Effect.gen(function* () {
        yield* Effect.promise(() => desktopAttachSubscribed.promise);
        const attached = Promise.withResolvers<void>();
        onDesktopAttachHandled = attached.resolve;
        desktopTabs.add(player);
        desktopDetaches.emit("attach", { threadId: scope.threadId, tabId: player });
        yield* Effect.promise(() => attached.promise);
        expect((yield* askBrowser("status", player)).control).toBeDefined();
        expect(desktopConnections).toHaveLength(2);
        expect(contexts).toHaveLength(0);
        desktopTabs.clear();
      }),
    );

    // Closing it needs no page, nor a browser that can start.
    yield* server(
      Effect.gen(function* () {
        contextFailure = new Error("Chromium did not start");
        yield* askBrowser("close", player, AGENT_CLOSE_INPUT);
        expect(yield* tabIdsOf).toEqual([]);
      }),
    );
  }).pipe(Effect.scoped),
);

it.effect("a page a person used privately, or a task's own tab, ends with the server", () =>
  Effect.gen(function* () {
    const server = yield* makeRestarts;
    const ordinary = yield* server(
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const ordinary = yield* openPersonTab("https://course.example/");
        // Someone signs in on each from another device, through a link that has since ended. Then
        // the page stays, loses its window, reattaches to the desktop, or crashes.
        const shared = [];
        for (const end of ["stays", "reattach", "window", "crash"] as const) {
          const address = `https://signin.example/${end}?state=private`;
          if (end === "window" || end === "reattach") {
            desktopRendersNext = true;
            desktopPageUrl = address;
          }
          const tabId = yield* openPersonTab(address);
          shared.push(tabId);
          let invited = true;
          const permit = viewerPermit();
          const viewer = yield* browser.attachViewer({
            ...viewerInput(tabId, true),
            privateSignIn: () => invited,
            signal: permit.signal,
          });
          const { control } = yield* askBrowser("status", tabId);
          yield* viewer.input({
            type: "takeControl",
            temporary: true,
            generation: control!.generation,
          });
          yield* viewer.input({ type: "text", text: "synthetic-human-input" });
          invited = false;
          if (end === "window" || end === "reattach") yield* windowCloses(tabId);
          if (end === "reattach") {
            // Reconnecting to the same desktop document must not make its contents public.
            desktopTabs.add(tabId);
            expect(yield* refusalOf(askBrowser("snapshot", tabId))).toMatch(/from another device/);
            expect(desktopConnections).toHaveLength(2);
            desktopReleased = Promise.withResolvers<void>();
          }
          if (end === "crash") {
            yield* Effect.promise(() => contexts.at(-1)!.page.emitAsync("crash"));
            const reopened = yield* askBrowser<PreviewAutomationSnapshot>("snapshot", tabId);
            expect(reopened.loadError?.description).toBe("Page crashed");
          }
        }
        // A task's tab belongs to the store its key is bound to, which only this server knows.
        yield* reportWorkAndHome(browser);
        const task = yield* askBrowser(
          "open",
          undefined,
          keyed({
            reuseExistingTab: false,
            url: "https://task.example/",
            profileId: "profile-work",
          }),
        );
        expect(yield* tabIdsOf).toEqual([ordinary, ...shared, task.tabId]);
        return ordinary;
      }),
    );
    expect(yield* server(tabIdsOf)).toEqual([ordinary]);
  }).pipe(Effect.scoped),
);

it.effect("each HUJI trial attaches its own native window and closes it with the tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* browserHostReady;
      nativeOperations = true;
      try {
        expect((yield* SignInAttempts.SignInAttempts).trialHost.current?.()).toBe("desktop");
        const trial = { ...scope, threadId: HUJI_TRIAL_THREAD };
        for (let i = 0; i < 2; i++) {
          const opened = yield* broker.invoke<PreviewAutomationStatus>({
            scope: trial,
            operation: "open",
            input: { reuseExistingTab: false, open: false, profileId: "incognito" },
          });
          expect(desktopTabs.has(opened.tabId!)).toBe(true);
          yield* broker.invoke({
            scope: trial,
            operation: "close",
            tabId: PreviewTabId.make(opened.tabId!),
            input: {},
          });
        }
        expect(desktopConnections).toHaveLength(2);
        expect(contextRequests).toEqual([]);
        expect(new Set(closedWindows).size).toBe(2);
      } finally {
        nativeOperations = false;
      }
    }),
  ).pipe(Effect.provide(layer.pipe(Layer.provideMerge(SignInAttempts.layer)))),
);
it.effect("opens each HUJI trial in its own context even with a desktop attached", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* browserHostReady;
      const trial = { ...scope, threadId: HUJI_TRIAL_THREAD };
      desktopRendersNext = true;
      for (let i = 0; i < 2; i++) {
        const opened = yield* broker.invoke<PreviewAutomationStatus>({
          scope: trial,
          operation: "open",
          input: { reuseExistingTab: false, open: false, profileId: "incognito" },
        });
        const snapshot = yield* manager.list({ threadId: HUJI_TRIAL_THREAD });
        expect(snapshot.sessions).toContainEqual(
          expect.objectContaining({ tabId: opened.tabId, headless: true, profileId: "incognito" }),
        );
        expect(desktopRendersNext).toBe(true);
        yield* broker.invoke({
          scope: trial,
          operation: "close",
          tabId: PreviewTabId.make(opened.tabId!),
          input: {},
        });
      }
      expect(contextRequests).toEqual([
        { profileId: "incognito", isolated: true },
        { profileId: "incognito", isolated: true },
      ]);
    }),
  ).pipe(Effect.provide(layer)),
);
it.effect(
  "an agent's next tabs skip the wait once the desktop left two unclaimed, until it takes one",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const broker = yield* Broker.PreviewAutomationBroker;
        yield* browserHostReady;
        const open = broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, open: false },
        });
        yield* open;
        yield* open;
        expect(desktopAttachWaits).toHaveLength(2);

        // No window renders this conversation: the next tab falls back at once, and says why.
        const fast = yield* open;
        expect(desktopAttachWaits).toHaveLength(2);
        expect(fast.profileWarning).toContain(
          "The person's signed-in browser isn't available here",
        );

        // The desktop takes a tab of this conversation again: the next one waits for it.
        const attached = Promise.withResolvers<void>();
        onDesktopAttachHandled = attached.resolve;
        yield* Effect.promise(() => desktopDetachReady.promise);
        yield* Effect.promise(() => desktopAttachSubscribed.promise);
        desktopDetaches.emit("attach", { threadId: scope.threadId, tabId: "person-tab" });
        yield* Effect.promise(() => attached.promise);
        desktopRendersNext = true;
        const desktop = yield* open;
        expect(desktopAttachWaits).toHaveLength(3);
        expect(desktop.profileWarning).toBeUndefined();
      }),
    ).pipe(Effect.provide(layer)),
);
it.effect("reopens a tab still being set up when a Clear rolls the profile over (round 6d)", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* browserHostReady;
      const reportProfiles = yield* browser.profileReporter;
      yield* reportProfiles({
        profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
        defaultProfileId: "profile-work",
      });
      // The tab's page is still being made when the Clear comes.
      contextGate = Promise.withResolvers<void>();
      contextEntered = Promise.withResolvers<void>();
      const opening = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, show: false, profileId: "profile-work" },
        })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => contextEntered!.promise);
      const clearing = yield* browser.closeProfile!("profile-work").pipe(Effect.forkChild);
      // The Clear goes as far as it can before the page is made.
      for (let turn = 0; turn < 20; turn++) {
        yield* Effect.yieldNow;
        yield* Effect.promise(() => Promise.resolve());
      }
      contextGate.resolve();
      const opened = yield* Fiber.join(opening);
      yield* Fiber.join(clearing);
      // regression: the rollover missed it, and it stayed on the profile's old data.
      expect(contextRequests).toHaveLength(2);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId: PreviewTabId.make(opened.tabId!),
        operation: "status",
        input: {},
      });
      expect(status.tabId).toBe(opened.tabId);
    }),
  ).pipe(Effect.provide(layer)),
);
it.effect("drops a quarantined profile's tabs, so nothing of Scient writes there again", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* browserHostReady;
      const reportProfiles = yield* browser.profileReporter;
      yield* reportProfiles({
        profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
        defaultProfileId: "profile-work",
      });
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false, profileId: "profile-work" },
      });
      yield* Effect.scoped(browser.profileCookies!("profile-work"));
      jarQuarantine.hold!();
      expect(quarantined).toContain("profile-work");
      // regression: its old tab stayed Scient's, and could still write to the held profile.
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId: PreviewTabId.make(opened.tabId!),
        operation: "status",
        input: {},
      });
      expect([status.available, status.tabId]).toEqual([true, null]);
      const navigated = yield* broker
        .invoke({
          scope,
          tabId: PreviewTabId.make(opened.tabId!),
          operation: "navigate",
          input: { url: "https://held.example/write", timeoutMs: 4_000 },
        })
        .pipe(Effect.exit);
      expect(Exit.isFailure(navigated)).toBe(true);
      expect(contexts[0]!.page.goto.mock.calls.map(([url]) => url)).not.toContain(
        "https://held.example/write",
      );
    }),
  ).pipe(Effect.provide(layer)),
);
it.effect("never publishes a tab whose profile was held while its page was being made", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* browserHostReady;
      const reportProfiles = yield* browser.profileReporter;
      yield* reportProfiles({
        profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
        defaultProfileId: "profile-work",
      });
      // The tab is admitted, and its context is still being made, when the profile is held.
      contextGate = Promise.withResolvers<void>();
      contextEntered = Promise.withResolvers<void>();
      const opening = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, show: false, profileId: "profile-work" },
        })
        .pipe(Effect.exit, Effect.forkChild);
      yield* Effect.promise(() => contextEntered!.promise);
      quarantined.push("profile-work");
      contextGate.resolve();
      const opened = yield* Fiber.join(opening);
      // regression: it was published on the held profile's old context, after the tab sweep.
      expect(opened._tag).toBe("Failure");
      // Refused before its page was made (round 6o).
      expect(contexts[0]!.page.close).not.toHaveBeenCalled();
    }),
  ).pipe(Effect.provide(layer)),
);
it.effect("closes a popup its held profile's old page opens, instead of adopting it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* browserHostReady;
      const reportProfiles = yield* browser.profileReporter;
      yield* reportProfiles({
        profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
        defaultProfileId: "profile-work",
      });
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false, profileId: "profile-work" },
      });
      const outcome = Promise.withResolvers<string>();
      onManagerEventHandled = (event) =>
        Effect.sync(() => {
          if (event.type === "opened" && event.tabId !== opened.tabId) outcome.resolve("adopted");
        });
      const popup = makeContext();
      // A popup opens in its opener's context.
      popup.page.context = () => contexts[0]!;
      const close = popup.page.close.getMockImplementation()!;
      popup.page.close.mockImplementation(async (...args) => {
        outcome.resolve("closed");
        return close(...args);
      });
      // The profile is held; its hung browser's page still opens a popup.
      quarantined.push("profile-work");
      contexts[0]!.page.emit("popup", popup.page);
      // regression: the popup was published as a tab on the held profile's context.
      expect(yield* Effect.promise(() => outcome.promise)).toBe("closed");
    }),
  ).pipe(Effect.provide(layer)),
);
it.effect("makes no page in a profile held while its context was being prepared", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* browserHostReady;
      const reportProfiles = yield* browser.profileReporter;
      yield* reportProfiles({
        profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
        defaultProfileId: "profile-work",
      });
      const newPage = vi.fn();
      // The hold lands while the context is being prepared for the tab.
      onContextMade = (context) => {
        quarantined.push("profile-work");
        const made = context.newPage;
        context.newPage = async () => {
          newPage();
          return made();
        };
      };
      const opened = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, show: false, profileId: "profile-work" },
        })
        .pipe(Effect.exit);
      expect(opened._tag).toBe("Failure");
      // regression: a page was made, and could load and write, before the publication check.
      expect(newPage).not.toHaveBeenCalled();
    }),
  ).pipe(Effect.provide(layer)),
);
it.effect("fails a Clear fenced while it waited, and handles every tab it was reopening", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* browserHostReady;
      const reportProfiles = yield* browser.profileReporter;
      yield* reportProfiles({
        profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
        defaultProfileId: "profile-work",
      });
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false, profileId: "profile-work" },
      });
      // The Clear's close waits for a copy's hold; its tab is queued to reopen after it.
      closeWait = { entered: Promise.withResolvers(), released: Promise.withResolvers() };
      const clearing = yield* browser.closeProfile!("profile-work").pipe(
        Effect.exit,
        Effect.forkChild,
      );
      yield* Effect.promise(() => closeWait!.entered.promise);
      // The copy's write stalls and fences the profile, then its hold ends.
      quarantined.push("profile-work");
      closeWait.released.resolve();
      const closed = yield* Fiber.join(clearing);
      // The typed failure Accounts records as failed.
      expect(Exit.isFailure(closed)).toBe(true);
      expect(JSON.stringify(closed)).toContain("ProfileCookiesError");
      // regression: the queued reopen was refused with no handler, and the backend exited.
      // The tab can't open again in the fenced profile: asked for, it is refused, not crashed.
      const status = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          tabId: PreviewTabId.make(opened.tabId!),
          operation: "status",
          input: {},
        })
        .pipe(Effect.exit);
      expect(Exit.isFailure(status)).toBe(true);
    }),
  ).pipe(Effect.provide(layer)),
);
it.effect("fails a fenced profile's close, so Accounts records it failed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      yield* browserHostReady;
      quarantined.push("profile-work");
      const closed = yield* browser.closeProfile!("profile-work").pipe(Effect.exit);
      // regression: the refusal was swallowed, and the close reported success.
      expect(Exit.isFailure(closed)).toBe(true);
      expect(yield* browser.closeProfile!("profile-home").pipe(Effect.exit)).toEqual(Exit.void);
    }),
  ).pipe(Effect.provide(layer)),
);
it.live("prints and publishes the current live browser page without opening another context", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const target = yield* documentTarget(tabId);
      const publication = makeGeneratedDocumentStore();
      page.evaluate.mockImplementation(async () => pdfSourceSignals);
      page.goto.mockClear();
      const result = yield* browser.exportDocumentPdf(
        { ...target, ...pdfInput },
        publication.store,
      );
      expect(contexts).toHaveLength(1);
      expect(page.goto).not.toHaveBeenCalled();
      expect(page.pdf).toHaveBeenCalledWith(
        expect.objectContaining({ printBackground: true, preferCSSPageSize: true, tagged: true }),
      );
      expect(page.emulateMedia.mock.calls).toEqual([[{ media: "print" }], [{ media: null }]]);
      expect(publication.publishPdf).toHaveBeenCalledOnce();
      expect(result.receipt).toMatchObject({
        sourceUrl: target.expectedSourceUrl,
        media: "print",
        profile: "document-layout",
        sourceSignals: pdfSourceSignals,
      });
    }),
  ).pipe(Effect.provide(layer)),
);
it.live(
  "the agent that owns a tab still reads it while a person drives, and acts once they pause",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        let now = 0;
        using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        yield* viewer.input({ type: "takeControl" });
        const status = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        expect(status.control).toMatchObject({ owner: "human", ownedByCaller: true });
        expect(status.control?.intervention).toBe("waiting");
        expect(yield* askBrowser("networkList", tabId)).toEqual([]);
        expect(
          yield* askBrowser("networkRequest", tabId, { requestId: "missing" }),
        ).toBeUndefined();
        expect((yield* askBrowser("status", tabId)).control).toEqual(status.control);
        const snapshot = yield* broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
        expect(snapshot.accessibilityTree).toBeDefined();
        const acted = yield* waitsForPerson(
          broker.invoke<unknown>({
            scope,
            tabId,
            operation: "evaluate",
            input: { expression: "act()" },
          }),
          () => {
            now += 3_000;
          },
        );
        expect(acted).toBe("evaluated");
      }),
    ).pipe(Effect.provide(layer)),
);
it.live(
  "reserves an agent tab for the first streamed press and hands it back at the owner's next step",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        const status = broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        const snapshot = (caller = scope) =>
          broker.invoke<PreviewAutomationSnapshot>({
            scope: caller,
            tabId,
            operation: "snapshot",
            input: {},
          });
        const write = broker.invoke<void>({
          scope,
          tabId,
          operation: "evaluate",
          input: { expression: "act()" },
        });
        using clock = vi.spyOn(performance, "now").mockReturnValue(0);
        const generation = (yield* status).control!.generation;
        yield* viewer.input({ type: "takeControl", temporary: true, generation: generation + 1 });
        expect((yield* status).control?.owner).toBe("agent");
        yield* viewer.input({ type: "takeControl", temporary: true, generation });
        yield* viewer.input({
          type: "mouse",
          action: "down",
          button: "left",
          x: 22,
          y: 21,
          buttons: 1,
        });
        yield* viewer.input({
          type: "mouse",
          action: "up",
          button: "left",
          x: 22,
          y: 21,
          buttons: 0,
        });
        const delivered = contexts[0]!.sessions
          .at(-1)!
          .send.mock.calls.filter(([method]) => method === "Input.dispatchMouseEvent")
          .map(([, params]) => (params as { type: string }).type);
        expect(delivered).toEqual(["mousePressed", "mouseReleased"]);
        // The owner's write waits for the person's pause, then takes the tab back itself.
        yield* waitsForPerson(write, () => clock.mockReturnValue(1_000));
        expect((yield* status).control?.owner).toBe("agent");
        yield* viewer.input({
          type: "takeControl",
          temporary: true,
          generation: (yield* status).control!.generation,
        });
        yield* viewer.input({ type: "composition", active: true });
        clock.mockReturnValue(6_000);
        yield* snapshot();
        expect((yield* status).control?.owner).toBe("human");
        yield* viewer.input({ type: "composition", active: false });
        clock.mockReturnValue(6_999);
        yield* snapshot();
        expect((yield* status).control?.owner).toBe("human");
        clock.mockReturnValue(7_000);
        yield* snapshot({ ...scope, providerSessionId: "other" });
        expect((yield* status).control?.owner).toBe("human");
        yield* snapshot();
        expect((yield* status).control?.owner).toBe("agent");
        yield* write;
        yield* viewer.input({
          type: "takeControl",
          temporary: true,
          generation: (yield* status).control!.generation,
        });
        // A person who takes the tab and leaves without a long use asks no look of the agent.
        yield* viewer.setPaused(true);
        yield* write;
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect.each([false, true])(
  "an implicit stop follows its own reopening tab with another recording and a visible idle tab: %s",
  (showIdle) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const other = { ...scope, providerSessionId: "agent-b" };
        const open = (caller: typeof scope) =>
          broker
            .invoke<PreviewAutomationStatus>({
              scope: caller,
              operation: "open",
              input: { reuseExistingTab: false, show: false },
            })
            .pipe(Effect.map((opened) => PreviewTabId.make(opened.tabId!)));
        // Closing the current tab clears the broker's assignment without closing our first tab.
        yield* broker.invoke({ scope, tabId: yield* open(scope), operation: "close", input: {} });
        const theirs = { scope: other, tabId: yield* open(other), input: {} };
        yield* broker.invoke({ ...theirs, operation: "recordingStart" });
        if (showIdle) yield* browser.attachViewer(viewerInput(yield* open(other), false));

        contextGate = Promise.withResolvers<void>();
        contextEntered = Promise.withResolvers<void>();
        contexts[0]!.page.emit("crash");
        yield* Effect.promise(() => contextEntered!.promise);
        const start = yield* broker
          .invoke({ scope, tabId, operation: "recordingStart", input: {} })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        const stop = yield* broker
          .invoke({ scope, operation: "recordingStop", input: {} })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        // The observer answers after both requests arrive, without waiting for our tab.
        yield* broker.invoke({
          scope: { ...scope, providerSessionId: "observer" },
          operation: "status",
          input: {},
        });
        contextGate.resolve();
        yield* Fiber.join(start);
        yield* Fiber.join(stop);
        expect(
          yield* refusalOf(broker.invoke({ scope, tabId, operation: "recordingStop", input: {} })),
        ).toContain("No recording is active");
        yield* broker.invoke({ ...theirs, operation: "recordingStop" });
      }),
    ).pipe(Effect.provide(layer)),
);

it.live.each([false, true])(
  "stopping the current recording skips a start waiting for a person (same browser owner: %s)",
  (sharedOwner) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
        const other = {
          ...scope,
          providerSessionId: sharedOwner ? personRunSession(scope.threadId) : "agent-b",
        };
        const opened = yield* broker.invoke<PreviewAutomationStatus>({
          scope: other,
          operation: "open",
          // Leave the other session unassigned so its implicit start resolves in the browser.
          updateCurrentTab: false,
          input: { reuseExistingTab: false, show: false },
        });
        const target = { scope: other, tabId: PreviewTabId.make(opened.tabId!), input: {} };
        const viewer = yield* browser.attachViewer(viewerInput(target.tabId, true));
        yield* viewer.input({ type: "takeControl" });
        yield* viewer.input({ type: "composition", active: true });
        // MCP calls from different providers share one browser owner. A start on a
        // person's tab does not replace the current tab until that start returns.
        const start = sharedOwner
          ? {
              scope: {
                ...scope,
                providerSessionId: "agent-b",
                browserOwner: scope.providerSessionId,
              },
              tabId: target.tabId,
            }
          : { scope: other };
        const pending = yield* broker
          .invoke({ ...start, operation: "recordingStart", input: {} })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        // Status answers outside the queue once the earlier request has arrived.
        const status = yield* broker.invoke<PreviewAutomationStatus>({
          ...target,
          operation: "status",
        });
        expect(status.control?.intervention).toBe("waiting");
        yield* broker.invoke({ scope, operation: "recordingStop", input: {} });
        expect(pending.pollUnsafe()).toBeUndefined();

        // A stop that names the second tab must still wait for its start.
        const stop = yield* broker
          .invoke({ scope, tabId: target.tabId, operation: "recordingStop", input: {} })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* broker.invoke({ ...target, operation: "status" });
        yield* viewer.input({ type: "releaseControl" });
        yield* Fiber.join(pending);
        yield* Fiber.join(stop);
      }),
    ).pipe(Effect.provide(layer)),
);

it.live(
  "an owner waiting for a person sees them leave immediately, however they took the tab",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        const status = (waitForQuiet = false) =>
          broker.invoke<PreviewAutomationStatus>({
            scope,
            tabId,
            operation: "status",
            input: { waitForQuiet },
          });
        const resume = broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: { resumeAfterGesture: true },
        });
        const look = broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
        const take = Effect.gen(function* () {
          yield* viewer.input({
            type: "takeControl",
            temporary: true,
            generation: (yield* status()).control!.generation,
          });
          yield* viewer.input({ type: "composition", active: true });
        });
        yield* take;
        expect((yield* status()).control?.intervention).toBe("waiting");
        const waiting = yield* status(true).pipe(Effect.forkChild);
        yield* viewer.setPaused(true);
        // A short use the person left asks no look: the owner goes on at once.
        expect((yield* Fiber.join(waiting)).control).toMatchObject({ owner: "agent" });
        yield* viewer.setPaused(false);
        yield* take;
        // regression: the Take over button kept the agent out until someone chose Hand back.
        yield* viewer.input({ type: "takeControl" });
        yield* viewer.setPaused(true);
        expect((yield* status(true)).control).toMatchObject({ owner: "agent" });
        yield* viewer.setPaused(false);
        using clock = vi.spyOn(performance, "now").mockReturnValue(0);
        yield* viewer.input({ type: "takeControl" });
        clock.mockReturnValue(2_999);
        yield* resume.pipe(Effect.flip);
        expect((yield* status()).control?.owner).toBe("human");
        clock.mockReturnValue(3_000);
        // A short use needs no fresh look, so the owner's plain snapshot hands the tab back.
        yield* look;
        expect((yield* status()).control?.owner).toBe("agent");
        // Hand back only skips the wait.
        yield* viewer.input({ type: "takeControl" });
        yield* viewer.input({ type: "releaseControl" });
        yield* look;
        expect((yield* status()).control?.owner).toBe("agent");
      }),
    ).pipe(Effect.provide(layer)),
);

it.live(
  "native typing blocks navigation and close until the owner sees the page after leaving",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        desktopRendersNext = true;
        const { broker, tabId } = yield* ready;
        const context = desktopConnections[0]!.context;
        const gesture = (kind: string) =>
          context.sessions[0]!.emit("Runtime.bindingCalled", {
            name: "__scientBrowserActivity",
            payload: JSON.stringify([kind, 1, true, false]),
          });
        const snapshot = broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
        const navigate = broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "navigate",
          input: { url: "https://example.test/done" },
        });
        gesture("keydown");
        context.sessions[0]!.emit("Page.frameNavigated", { frame: { id: "main" } });
        yield* snapshot;
        expect(yield* navigate.pipe(Effect.flip)).toMatchObject({ reason: "humanControl" });
        expect(
          yield* broker
            .invoke<void>({ scope, tabId, operation: "close", input: {} })
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "humanControl" });
        gesture("leave");
        expect(yield* navigate.pipe(Effect.flip)).toMatchObject({ reason: "humanControl" });
        expect(context.page.goto).not.toHaveBeenCalled();
        yield* snapshot;
        yield* navigate;
        expect(context.page.url()).toBe("https://example.test/done");
      }),
    ).pipe(Effect.provide(layer)),
);

it.live("a person whose press meets the agent's key in the window holds it until they pause", () =>
  Effect.scoped(
    Effect.gen(function* () {
      desktopRendersNext = true;
      const { broker, tabId } = yield* ready;
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const context = desktopConnections[0]!.context;
      const frames: string[] = [];
      const press = vi.fn(async () => {
        context.sessions[0]!.emit("Runtime.bindingCalled", {
          name: "__scientBrowserActivity",
          payload: JSON.stringify(["pointerdown", 1, true, false]),
        });
        // As the desktop's transport forwards Playwright's frames, in order.
        const forwarded = desktopActivity!
          .forward(
            JSON.stringify({
              id: 1,
              method: "Input.dispatchKeyEvent",
              params: { type: "keyDown", key: "Enter" },
            }),
          )
          .then((sent) => {
            frames.push("rejected" in sent ? "rejected" : "sent");
            return sent;
          });
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests, effecttsgo/global-timers -- a short window that shows the step still waits for the person; nothing marks waiting
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(frames).toEqual([]);
        context.sessions[0]!.emit("Runtime.bindingCalled", {
          name: "__scientBrowserActivity",
          payload: JSON.stringify(["released", 2, true, false]),
        });
        now += 3_000;
        if ("rejected" in (await forwarded))
          throw new Error("Protocol error (Input.dispatchKeyEvent)");
      });
      Object.assign(context.page, { keyboard: { press } });
      yield* broker.invoke<void>({ scope, tabId, operation: "press", input: { key: "Enter" } });
      expect(press).toHaveBeenCalledTimes(1);
      expect(frames).toEqual(["sent"]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("only the agent's own page script claims a download, never Scient's inspection", () =>
  Effect.scoped(
    Effect.gen(function* () {
      desktopRendersNext = true;
      const { broker, tabId } = yield* ready;
      const session = desktopConnections[0]!.context.sessions[0]!;
      const send = session.send.getMockImplementation()!;
      const marked: Array<boolean> = [];
      session.send.mockImplementation(async (method, input) => {
        if (method === "Runtime.evaluate" && (input as { expression?: string }).expression) {
          // As the desktop's transport forwards Playwright's frame.
          const sent = await desktopActivity!.forward(
            JSON.stringify({ id: 1, sessionId: "page", method, params: input }),
          );
          marked.push("message" in sent && JSON.parse(sent.message).params.scientActs === true);
        }
        return send(method, input);
      });
      // Scient's own profile inspection runs in the agent's turn, yet only reads the page.
      yield* broker.invoke({
        scope,
        tabId,
        operation: "evaluate",
        input: { expression: "document.title" },
      });
      yield* broker.invoke({
        scope,
        tabId,
        operation: "evaluate",
        input: { expression: "document.title" },
        agentScript: true,
      });
      expect(marked).toEqual([false, true]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a user-initiated paper or account check waits for the person's edits to pause", () =>
  Effect.scoped(
    Effect.gen(function* () {
      desktopRendersNext = true;
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* browserHostReady;
      const owner = { ...scope, providerSessionId: personRunSession(scope.threadId) };
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope: owner,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
        guardedSignIn: true,
      });
      const tabId = PreviewTabId.make(opened.tabId!);
      const context = desktopConnections[0]!.context;
      context.sessions[0]!.emit("Runtime.bindingCalled", {
        name: "__scientBrowserActivity",
        payload: JSON.stringify(["keydown", 1, true, false]),
      });
      const fill = broker.invoke<void>({
        scope: owner,
        tabId,
        operation: "accountType",
        input: { text: "synthetic" },
        guardedSignIn: true,
      });
      const filled = yield* waitsForPerson(fill.pipe(Effect.flip), () => {
        now += 3_000;
      });
      // It reached the page, which this fake cannot type into, instead of being refused.
      expect(filled).toMatchObject({ _tag: "PreviewAutomationExecutionError" });
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("helps the person in their own tab at once, while an agent there waits for them", () =>
  Effect.scoped(
    Effect.gen(function* () {
      desktopRendersNext = true;
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* browserHostReady;
      const tabId = PreviewTabId.make(
        (yield* manager.open({ threadId: scope.threadId, runtime: "server" })).tabId,
      );
      const call =
        (caller: typeof scope, guardedSignIn?: true) =>
        (operation: Broker.PreviewAutomationInvokeInput["operation"], input: object = {}) =>
          broker.invoke<PreviewAutomationStatus>({
            scope: caller,
            tabId,
            operation,
            ...(guardedSignIn ? { guardedSignIn } : {}),
            input,
          });
      const own = { ...scope, providerSessionId: personRunSession(scope.threadId) };
      const browsing = call(own);
      const codeFill = call(own, true);
      const agent = call(scope);
      yield* browsing("status");
      const { page, sessions } = desktopConnections[0]!.context;
      page.commit("https://example.test/article");
      sessions[0]!.emit("Runtime.bindingCalled", {
        name: "__scientBrowserActivity",
        payload: JSON.stringify(["keydown", 1, true, false]),
      });
      const act = { expression: "act()" };
      // regression: their own press refused the code fill and the reload through their university.
      expect((yield* codeFill("open", { reuseExistingTab: true, open: false })).tabId).toBe(tabId);
      yield* codeFill("evaluate", act);
      yield* browsing("evaluate", act);
      expect((yield* browsing("navigate", { url: "https://example.test/through" })).url).toBe(
        "https://example.test/through",
      );
      expect(
        yield* waitsForPerson(agent("evaluate", act), () => {
          now += 3_000;
        }),
      ).toBe("evaluated");
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a sign-in joins an agent's tab a person is using, and types only once they pause", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const { page } = contexts[0]!;
      page.commit("https://example.test/verify");
      const step = (
        operation: Broker.PreviewAutomationInvokeInput["operation"],
        input: object = {},
      ) =>
        broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation,
          guardedSignIn: true,
          input,
        });
      const join = step("open", { reuseExistingTab: true, open: false });
      const type = step("evaluate", { expression: "act()" });
      const using = yield* Scope.make();
      const viewer = yield* browser
        .attachViewer(viewerInput(tabId, true))
        .pipe(Scope.provide(using));
      yield* viewer.input({
        type: "takeControl",
        temporary: true,
        generation: (yield* step("status")).control!.generation,
      });
      yield* viewer.input({ type: "text", text: "synthetic-human-input" });
      // regression: joining was refused as if it typed, so the sign-in ended before its first look.
      expect((yield* join).tabId).toBe(tabId);
      yield* waitsForPerson(type, () => {
        now += 3_000;
      });
      // A person who left after a short use asks nothing of the sign-in.
      yield* viewer.input({
        type: "takeControl",
        temporary: true,
        generation: (yield* step("status")).control!.generation,
      });
      yield* viewer.input({ type: "text", text: "synthetic-human-input" });
      yield* Scope.close(using, Exit.void);
      const elsewhere = step("open", { reuseExistingTab: true, url: "https://example.test/" });
      expect((yield* elsewhere).url).toBe("https://example.test/");
      yield* type;
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a sign-in joins a tab whose person is still at its view, and types once they pause", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      contexts[0]!.page.commit("https://example.test/verify");
      const step = (
        operation: Broker.PreviewAutomationInvokeInput["operation"],
        input: object = {},
      ) =>
        broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation,
          guardedSignIn: true,
          input,
        });
      const join = step("open", { reuseExistingTab: true, open: false });
      const look = step("evaluate", { world: "accounts", expression: signInDetectionScript });
      const type = step("evaluate", { expression: "act()" });
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({
        type: "takeControl",
        temporary: true,
        generation: (yield* step("status")).control!.generation,
      });
      yield* viewer.input({ type: "text", text: "synthetic-human-input" });
      // regression: with their view still open, joining queued as the agent's own work and was
      // refused, so the sign-in ended before it could look.
      expect((yield* join).tabId).toBe(tabId);
      // Their pause hands the page back at the sign-in's next step.
      yield* waitsForPerson(type, () => {
        now += 3_000;
      });
      // Taking over with the button ends by itself too: the sign-in joins and waits for them.
      yield* viewer.input({
        type: "takeControl",
        generation: (yield* step("status")).control!.generation,
      });
      expect((yield* join).tabId).toBe(tabId);
      yield* waitsForPerson(look.pipe(Effect.andThen(type)), () => {
        now += 3_000;
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a page dialog the person left open is the agent's to answer, once it has read it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const call = (operation: Broker.PreviewAutomationInvokeInput["operation"], input: object) =>
        broker.invoke<PreviewAutomationStatus>({ scope, tabId, operation, input });
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({
        type: "takeControl",
        temporary: true,
        generation: (yield* call("status", {})).control!.generation,
      });
      yield* viewer.input({ type: "text", text: "synthetic-human-input" });
      const accept = vi.fn(async () => undefined);
      contexts[0]!.page.emit("dialog", {
        type: () => "prompt",
        message: () => "Leave this page?",
        defaultValue: () => "",
        accept,
        dismiss: async () => undefined,
      });
      const answer = call("dialog", { accept: true });
      const act = call("evaluate", { expression: "act()" });
      const inUse = { reason: "humanControl" };
      const waiting = yield* refusalOf(answer).pipe(Effect.forkChild);
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a short window that shows the step still waits for the person; nothing marks waiting
      yield* Effect.sleep("300 millis");
      expect(waiting.pollUnsafe()).toBeUndefined();
      // regression: typing the answer in the viewer showed the page nothing, so it counted as quiet.
      for (let edited = 0; edited < 12_000; edited += 2_000) {
        now += 2_000;
        yield* viewer.input({ type: "dialogEdit" });
      }
      // Ten seconds of their use hands the call back rather than keep it waiting.
      expect(yield* Fiber.join(waiting)).toContain("A human controls");
      now += 3_000;
      // regression: the answer waited for a look, and the look for the answer, for good.
      expect(yield* refusalOf(answer)).toContain("Leave this page?");
      expect(accept).not.toHaveBeenCalled();
      expect((yield* answer).dialog).toBeNull();
      expect(accept).toHaveBeenCalledTimes(1);
      // Anything else still looks at what the person did first.
      expect(yield* Effect.flip(act)).toMatchObject(inUse);
      yield* call("snapshot", {});
      yield* act;
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("protects the page as soon as the job begins sign-in, even before a phone connects", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      contexts[0]!.page.commit("https://example.test/private");
      const { privateSignIns } = yield* SignInAttempts.SignInAttempts;
      const job = {
        threadId: scope.threadId,
        runId: RunId.make("run"),
        self: "owner",
        storeId: "store",
      };
      privateSignIns.jobs([job]);
      const status = broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      const snapshot = broker.invoke<PreviewAutomationSnapshot>({
        scope,
        tabId,
        operation: "snapshot",
        input: {},
      });
      expect((yield* status).url).toBe("https://example.test/private");
      const encoder = makeEncoderPage();
      encoderPageOverride = encoder as unknown as Page;
      yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
      const signIn = privateSignIns.protect({
        job,
        threadId: scope.threadId,
        tabId,
        profileName: "Work",
        permitted: Effect.succeed(true),
      });
      expect((yield* status).url).toBeNull();
      expect(yield* snapshot.pipe(Effect.flip)).toBeDefined();
      expect(
        yield* broker
          .invoke<PreviewAutomationStatus>({
            scope,
            tabId,
            operation: "navigate",
            input: { url: "https://example.test/overwrite" },
          })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "humanControl" });
      expect(contexts[0]!.page.goto).not.toHaveBeenCalled();
      signIn.finish();
      expect(encoder.close).toHaveBeenCalled();
      expect(
        yield* refusalOf(broker.invoke({ scope, tabId, operation: "recordingStop", input: {} })),
      ).toContain("No recording is active");
      expect((yield* status).url).toBe("https://example.test/private");
    }),
  ).pipe(Effect.provide(layer.pipe(Layer.provideMerge(SignInAttempts.layer)))),
);

it.live.each(["box", "prompt"])(
  "what another device types in a %s on a shared sign-in never reaches the agent",
  (place) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const context = contexts[0]!;
        const { page } = context;
        const { privateSignIns } = yield* SignInAttempts.SignInAttempts;
        privateSignIns.configure(Effect.succeed("host.example.org"), "Lab Mac");
        const request = (path: string, from?: object) => ({
          url: () => `https://example.test/${path}`,
          method: () => "POST",
          postData: () => `code=${path}`,
          headers: () => ({}),
          allHeaders: async () => ({}),
          resourceType: () => "fetch",
          isNavigationRequest: () => false,
          redirectedFrom: () => from ?? null,
          frame: () => page,
          failure: () => ({ errorText: "net::ERR_FAILED" }),
        });
        const respond = (sent: ReturnType<typeof request>) =>
          page.emit("response", {
            url: sent.url,
            status: () => 200,
            request: () => sent,
            frame: () => page,
            headers: () => ({}),
            allHeaders: async () => ({}),
            finished: async () => null,
          });
        const log = (text: string) =>
          page.emit("console", {
            type: () => "log",
            text: () => text,
            timestamp: () => 1_800_000_000_000,
            args: () => [],
          });
        const snapshot = broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });

        const card = {
          handoffId: "shared",
          threadId: scope.threadId,
          tabId,
          accountId: AccountId.make("acc_example_test"),
          accountName: "Work",
          site: "example.test",
          kind: "code" as const,
          startedAt: "2026-12-17T00:00:00.000Z",
          expiresAt: "2099-01-01T00:00:00.000Z",
        };
        yield* privateSignIns.shareCard(card, tabId, "Work", Effect.succeed(true));
        const link = yield* privateSignIns.status(card.handoffId);
        if (link.state !== "ready") throw new Error("Expected a link");
        const locator = new URL(link.url).hash.slice(1);
        const guest = (action: "claim") =>
          privateSignIns.guest({ action, locator, browserKey: "b".repeat(43) });
        const asked = yield* guest("claim");
        if (asked.state !== "approval") throw new Error("Expected an approval");
        yield* privateSignIns.approveCard(card.handoffId, asked.code);
        expect(yield* guest("claim")).toMatchObject({ state: "claimed" });

        const typed = request("111222");
        page.emit("request", typed);
        page.emit("request", request("333444", typed));
        page.emit("requestfailed", request("ignored"));
        log("code 111222");
        const popup = makeContext();
        popup.page.context = () => context;
        page.emit("popup", popup.page);
        yield* Effect.promise(() => vi.waitFor(() => expect(popup.page.close).toHaveBeenCalled()));
        const cancel = vi.fn(async () => undefined);
        page.emit("download", { cancel, suggestedFilename: () => "paper.pdf" });
        expect(cancel).toHaveBeenCalled();

        yield* Effect.scoped(
          Effect.gen(function* () {
            const viewer = yield* browser.attachViewer({
              ...viewerInput(tabId, true),
              privateSignIn: () => privateSignIns.protected(tabId),
            });
            yield* viewer.input({ type: "takeControl" });
            if (place === "box") {
              yield* viewer.input({ type: "text", text: "777888" });
              yield* viewer.input({ type: "key", action: "up", key: "8", code: "Digit8" });
              return;
            }
            const accept = vi.fn(async () => undefined);
            page.emit("dialog", {
              type: () => "prompt",
              message: () => "Code",
              defaultValue: () => "",
              accept,
              dismiss: async () => undefined,
            });
            yield* viewer.input({ type: "dialog", accept: true, promptText: "777888" });
            expect(accept).toHaveBeenCalled();
          }),
        );
        privateSignIns.endCard(card.handoffId);
        for (const operation of ["networkList", "networkRequest"] as const) {
          const denied = yield* Effect.flip(askBrowser(operation, tabId, { requestId: "missing" }));
          expect(denied.message).toContain("another device");
        }
        // Answered, and followed by its redirect, only after the sign-in is over.
        respond(typed);
        page.emit("request", request("555666", typed));
        // The visitor left the code on the page, and it is sent on the original computer.
        const sentLater = request("777888");
        page.emit("request", sentLater);
        respond(sentLater);
        log("code 777888");
        page.emit("pageerror", new Error("private input"));
        const navigated = (frame: object) =>
          context.sessions[0]!.emit("Page.frameNavigated", { frame });
        navigated({ id: "ad", parentId: "main" });
        page.emit("request", request("777888"));
        navigated({ id: "main" });
        const later = request("later");
        page.emit("request", later);
        respond(later);
        log("ready");
        const seen = yield* snapshot;
        const listed = yield* broker.invoke<ReadonlyArray<{ url: string }>>({
          scope,
          tabId,
          operation: "networkList",
          input: {},
        });
        expect(listed.map(({ url }) => url)).toEqual(["https://example.test/later"]);
        expect(seen.consoleEntries.map(({ text }) => text)).toEqual(["ready"]);
        expect(JSON.stringify(seen.networkEntries)).not.toMatch(/111222|333444|555666|777888/);
        // A popup the page opens afterwards is an ordinary tab again.
        const ordinary = makeContext();
        page.emit("popup", ordinary.page);
        expect(ordinary.page.close).not.toHaveBeenCalled();
      }),
    ).pipe(Effect.provide(layer.pipe(Layer.provideMerge(SignInAttempts.layer)))),
);

it.live("a click still waiting to land keeps the tab from the agent, hidden or not", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const snapshot = broker.invoke<PreviewAutomationSnapshot>({
        scope,
        tabId,
        operation: "snapshot",
        input: {},
      });
      const owner = broker
        .invoke<PreviewAutomationStatus>({ scope, tabId, operation: "status", input: {} })
        .pipe(Effect.map(({ control }) => control?.owner));
      for (const hidden of [true, false]) {
        yield* Effect.scoped(
          Effect.gen(function* () {
            using clock = vi.spyOn(performance, "now").mockReturnValue(0);
            const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
            const { send } = contexts[0]!.sessions.at(-1)!;
            const original = send.getMockImplementation()!;
            const stalled = Promise.withResolvers<void>();
            const resumed = Promise.withResolvers<void>();
            yield* Effect.addFinalizer(() => Effect.sync(() => resumed.resolve()));
            yield* viewer.input({ type: "takeControl" });
            send.mockImplementation(async (method, input) => {
              if ((input as { type?: string } | undefined)?.type === "mouseMoved") {
                stalled.resolve();
                await resumed.promise;
              }
              return original(method, input);
            });
            const fork = (message: object) =>
              viewer.input(message).pipe(Effect.forkScoped({ startImmediately: true }));
            const point = { x: 40, y: 50 };
            const sent = [
              yield* fork({ type: "mouse", action: "move", button: "none", buttons: 0, ...point }),
            ];
            yield* Effect.promise(() => stalled.promise);
            for (const [action, buttons] of [
              ["down", 1],
              ["up", 0],
            ] as const)
              sent.push(yield* fork({ type: "mouse", action, button: "left", buttons, ...point }));
            if (hidden)
              sent.push(
                yield* viewer.setPaused(true).pipe(Effect.forkScoped({ startImmediately: true })),
              );
            // Long past the quiet period, the owner looks at the page before the click lands.
            clock.mockReturnValue(60_000);
            yield* snapshot;
            expect(yield* owner).toBe("human");
            resumed.resolve();
            yield* Effect.forEach(sent, Fiber.join);
            // regression: the snapshot took the tab back and the waiting click was dropped.
            expect(
              send.mock.calls
                .map(([, input]) => (input as { type?: string } | undefined)?.type)
                .filter((type) => type === "mousePressed" || type === "mouseReleased"),
            ).toEqual(["mousePressed", "mouseReleased"]);
            yield* snapshot;
            expect(yield* owner).toBe("agent");
          }),
        );
      }
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a tab a person used and left is kept for a while, then closes like any idle tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      using date = vi.spyOn(Date, "now").mockReturnValue(0);
      using clock = vi.spyOn(performance, "now").mockReturnValue(0);
      const { browser, tabId } = yield* ready;
      const using = yield* Scope.make();
      const viewer = yield* browser
        .attachViewer(viewerInput(tabId, true))
        .pipe(Scope.provide(using));
      const minutes = Effect.fnUntraced(function* (at: number) {
        date.mockReturnValue(at * 60_000);
        clock.mockReturnValue(at * 60_000);
        yield* TestClock.adjust("2 minutes");
      });
      yield* minutes(25);
      yield* viewer.input({ type: "takeControl" });
      yield* viewer.input({ type: "text", text: "half an answer" });
      yield* Scope.close(using, Exit.void);
      const attached = browser.attachViewer(viewerInput(tabId, false)).pipe(Effect.scoped);
      yield* minutes(54);
      yield* attached;
      yield* minutes(56);
      expect(yield* attached.pipe(Effect.flip)).toMatchObject({
        _tag: "ServerBrowserTabNotFoundError",
      });
    }),
  ).pipe(Effect.provide(layer)),
);

// The real stream's permit is revoked by Accounts independently of the viewer's fiber.
const viewerPermit = () => {
  const controller = new AbortController();
  return { signal: controller.signal, revoke: () => controller.abort() };
};

it.live("a private viewer permits only the engine's look; agents never see what it typed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const context = contexts[0]!;
      context.page.commit("https://example.test/private");
      let protectedPage = true;
      const permit = viewerPermit();
      const viewer = yield* browser.attachViewer({
        ...viewerInput(tabId, true),
        privateSignIn: () => protectedPage,
        signal: permit.signal,
      });
      const status = broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      const snapshot = broker.invoke<PreviewAutomationSnapshot>({
        scope,
        tabId,
        operation: "snapshot",
        input: {},
      });
      const inspect = (trusted: boolean) =>
        broker.invoke<{ origin: string }>({
          scope,
          tabId,
          operation: "evaluate",
          ...(trusted ? { guardedSignIn: true } : {}),
          input: { world: "accounts", expression: signInDetectionScript, scientSignIn: true },
        });
      const write = (trusted: boolean) =>
        broker.invoke<void>({
          scope,
          tabId,
          operation: "evaluate",
          ...(trusted ? { guardedSignIn: true } : {}),
          input: { expression: "act()" },
        });
      const step = (operation: Broker.PreviewAutomationInvokeInput["operation"], input: object) =>
        broker.invoke<PreviewAutomationStatus>({ scope, tabId, operation, input });
      using clock = vi.spyOn(performance, "now").mockReturnValue(0);
      yield* viewer.input({
        type: "takeControl",
        temporary: true,
        generation: (yield* status).control!.generation,
      });
      yield* viewer.input({ type: "text", text: "synthetic-human-input" });
      yield* viewer.input({ type: "key", action: "down", key: "c", code: "KeyC", modifiers: 2 });
      const commands = context.sessions.at(-1)!.send.mock.calls;
      expect(commands.some(([method]) => method === "Input.insertText")).toBe(true);
      expect(commands.some(([method]) => method === "Input.dispatchKeyEvent")).toBe(false);
      expect((yield* status).url).toBeNull();
      expect(yield* snapshot.pipe(Effect.flip)).toBeDefined();
      expect(yield* inspect(false).pipe(Effect.flip)).toBeDefined();
      yield* broker.invoke<void>({
        scope,
        tabId,
        operation: "accountWaitForLoad",
        input: {},
        guardedSignIn: true,
      });
      expect((yield* inspect(true)).origin).toBe("https://example.test");
      // The sign-in's typing waits for the person's pause.
      yield* waitsForPerson(write(true), () => clock.mockReturnValue(5_000));
      expect(yield* snapshot.pipe(Effect.flip)).toBeDefined();
      yield* inspect(true);
      yield* write(true);
      expect(yield* write(false).pipe(Effect.flip)).toMatchObject({ reason: "humanControl" });
      expect(yield* snapshot.pipe(Effect.flip)).toBeDefined();
      protectedPage = false;
      permit.revoke();
      // regression: a sign-in cancelled on the page left what the visitor typed there for agents.
      const away = /from another device/;
      expect(yield* refusalOf(snapshot)).toMatch(away);
      expect(yield* refusalOf(write(false))).not.toBe("it succeeded");
      // regression: its status still showed what the page could echo, its title and dialogs.
      expect((yield* status).url).toBeNull();
      // Leaving needs no look first; once left, Back never returns to that page.
      yield* step("navigate", { target: { kind: "url", url: "https://example.test/next" } });
      context.sessions[0]!.emit("Page.frameNavigated", { frame: { id: "main" } });
      expect((yield* status).url).toBe("https://example.test/next");
      const resets = () =>
        context.sessions[0]!.send.mock.calls.filter(
          ([method]) => method === "Page.resetNavigationHistory",
        ).length;
      yield* Effect.promise(() => vi.waitFor(() => expect(resets()).toBe(1)));
      expect((yield* snapshot).accessibilityTree).toBeDefined();
      yield* write(false);
      expect(resets()).toBe(1);
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("Scient's own work waits while the person uses a tab and goes on once they are done", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker } = yield* ready;
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const own = { ...scope, providerSessionId: personRunSession(scope.threadId) };
      for (const run of ["late sign-out", "late sign-out, inspected", "paper"] as const)
        for (const leaves of [true, false]) {
          const caller = run === "paper" ? own : scope;
          const opened = yield* broker.invoke<PreviewAutomationStatus>({
            scope: caller,
            operation: "open",
            input: { reuseExistingTab: false, show: false },
          });
          const tabId = PreviewTabId.make(opened.tabId!);
          const { page } = contexts.at(-1)!;
          page.commit("https://example.test/account");
          const step = (
            operation: Broker.PreviewAutomationInvokeInput["operation"],
            input: object = {},
            trusted = run !== "paper",
          ) =>
            broker.invoke<PreviewAutomationStatus>({
              scope: caller,
              tabId,
              operation,
              ...(trusted ? { guardedSignIn: true } : {}),
              input,
            });
          const work =
            run === "paper"
              ? step("evaluate", { expression: "document.title" })
              : step("accountClearCookies", { urls: ["https://example.test/"] });
          const using = yield* Scope.make();
          const viewer = yield* browser
            .attachViewer(viewerInput(tabId, true))
            .pipe(Scope.provide(using));
          yield* viewer.input({
            type: "takeControl",
            temporary: true,
            generation: opened.control!.generation,
          });
          yield* viewer.input({ type: "text", text: "synthetic-human-input" });
          // While they use it, the tab is theirs: Scient's own work waits for them too.
          const working = yield* work.pipe(Effect.forkChild);
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a short window that shows the step still waits for the person; nothing marks waiting
          yield* Effect.sleep("300 millis");
          expect(working.pollUnsafe()).toBeUndefined();
          // They leave, or stop and keep watching.
          if (leaves) yield* Scope.close(using, Exit.void);
          else now += 3_000;
          // regression: only an agent's look ended the pause, so this was refused for good.
          yield* Fiber.join(working);
          if (run === "late sign-out, inspected")
            yield* step("evaluate", { world: "accounts", expression: signInDetectionScript });
          yield* step("close");
          expect(page.isClosed()).toBe(true);
          if (!leaves) yield* Scope.close(using, Exit.void);
        }
    }),
  ).pipe(Effect.provide(layer)),
);

it.live(
  "revoking a viewer during a mouse target lookup prevents the press and any later text",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, tabId } = yield* ready;
        const permit = viewerPermit();
        const viewer = yield* browser.attachViewer({
          ...viewerInput(tabId, true),
          signal: permit.signal,
        });
        yield* viewer.input({ type: "takeControl" });
        const session = contexts[0]!.sessions.at(-1)!;
        const found = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<void>();
        session.send.mockImplementationOnce(async () => {
          found.resolve();
          await finish.promise;
          return { result: {} };
        });
        const pending = yield* viewer
          .input({ type: "mouse", action: "down", button: "left", x: 1, y: 1 })
          .pipe(Effect.forkChild);
        yield* Effect.promise(() => found.promise);
        permit.revoke();
        finish.resolve();
        yield* Fiber.join(pending);
        yield* viewer.input({ type: "text", text: "late" });
        expect(session.send.mock.calls.some(([method]) => method.startsWith("Input."))).toBe(false);
      }),
    ).pipe(Effect.provide(layer)),
);

it.live("rejects a stale browser epoch before printing or publication", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const target = yield* documentTarget(tabId);
      const publication = makeGeneratedDocumentStore();
      const error = yield* browser
        .exportDocumentPdf(
          { ...target, ...pdfInput, expectedServerEpoch: `${target.expectedServerEpoch}-retired` },
          publication.store,
        )
        .pipe(Effect.flip);
      expect(error.reason).toBe("superseded");
      expect(contexts[0]!.page.pdf).not.toHaveBeenCalled();
      expect(publication.beginProduction).not.toHaveBeenCalled();
      expect(contexts).toHaveLength(1);
    }),
  ).pipe(Effect.provide(layer)),
);
it.live("navigates a linked document only with its current controlling viewer generation", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const target = yield* documentTarget(tabId);
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const outputs = yield* Queue.takeAll(viewer.output);
      const control = outputs.findLast(
        (event) => event._tag === "control" && event.controller === "you",
      );
      if (!control || control._tag !== "control" || !control.controllingViewerId)
        throw new Error("Missing private controlling viewer receipt");
      const input = {
        ...target,
        authorizedUrl: "https://example.test/linked",
        controllingViewerId: control.controllingViewerId,
        expectedControlGeneration: control.generation,
      };
      yield* browser.navigateDocument(input);
      expect(contexts[0]!.page.url()).toBe(input.authorizedUrl);
      expect(contexts[0]!.page.waitForFunction).toHaveBeenCalled();
      yield* viewer.input({ type: "releaseControl" });
      const error = yield* browser
        .navigateDocument({
          ...input,
          expectedSourceUrl: input.authorizedUrl,
          authorizedUrl: "https://example.test/stale-control",
        })
        .pipe(Effect.flip);
      expect(error.reason).toBe("failed");
      expect(contexts[0]!.page.url()).toBe(input.authorizedUrl);
      expect(contexts).toHaveLength(1);
    }),
  ).pipe(Effect.provide(layer)),
);

// SCIENT accounts: every agent path on a tab goes through one boundary while a code Scient typed may
// show there; the person's own runs in Scient go ahead.
it.live(
  "an agent gets nothing from a tab on a page a code Scient typed may show, on any path",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        // The recording's encoder decodes with Node 26's `Uint8Array.fromBase64`; older Nodes get one.
        const encoder = makeEncoderPage();
        yield* Effect.promise(() =>
          encoder.evaluate(
            `Uint8Array.fromBase64 ??= (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))`,
          ),
        );
        encoderPageOverride = encoder as unknown as Page;
        const launched = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch({ headless: true })),
          (opened) => Effect.promise(() => opened.close()),
        );
        const context = yield* Effect.promise(() => launched.newContext());
        yield* Effect.promise(() =>
          context.route("https://**/*", (route) =>
            route.fulfill({
              contentType: "text/html; charset=utf-8",
              body: route.request().url().endsWith("/home")
                ? "<title>Home</title><h1>Welcome back</h1>"
                : "<title>Verify</title><input id='code' value='482913'>",
            }),
          ),
        );
        realContextOverride = context;
        const { broker, tabId: owned } = yield* ready;
        // The person's own tab: no agent owns it.
        const manager = yield* Manager.PreviewManager;
        const theirs = PreviewTabId.make(
          (yield* manager.open({ threadId: scope.threadId, runtime: "server" })).tabId,
        );
        const call =
          (caller: typeof scope) =>
          (tabId: PreviewTabId, operation: PreviewAutomationOperation, input: unknown = {}) =>
            broker.invoke<unknown>({ scope: caller, tabId, operation, input }).pipe(
              Effect.match({
                onFailure: (error): { answer?: unknown; refused?: string } => ({
                  refused: error.message,
                }),
                onSuccess: (answer): { answer?: unknown; refused?: string } => ({ answer }),
              }),
            );
        const agent = call(scope);
        const person = call({ ...scope, providerSessionId: personRunSession(scope.threadId) });
        const refused = {
          refused: expect.stringContaining(
            "The user is signing in on this tab. Wait for scient_account_sign_in.",
          ),
        };
        /** As the end of a code run marks it: the tab's entry and document now stay off-limits. */
        const mark = (tabId: PreviewTabId) =>
          Effect.gen(function* () {
            const { answer } = (yield* agent(tabId, "accountHistory")) as {
              answer: { entry: number; document: string };
            };
            yield* agent(tabId, "accountHistory", {
              mark: { entries: [answer.entry], documents: [answer.document] },
            });
            return answer;
          });
        for (const tabId of [owned, theirs])
          expect(
            yield* agent(tabId, "navigate", { url: "https://example.com/verify" }),
          ).toMatchObject({ answer: { url: "https://example.com/verify" } });
        expect(yield* agent(theirs, "recordingStart")).toMatchObject({
          answer: { recording: true },
        });
        const marked = yield* mark(theirs);
        yield* mark(owned);
        const [ownedPage, page] = context.pages();
        expect(yield* agent(theirs, "networkList")).toEqual(refused);
        expect(yield* agent(owned, "networkRequest", { requestId: "missing" })).toEqual(refused);

        // A read, an existing tab's open (with or without an address) and a recording's stop are refused.
        expect(
          yield* agent(theirs, "evaluate", { expression: "document.getElementById('code').value" }),
        ).toEqual(refused);
        expect(yield* agent(theirs, "open", { tabId: theirs, reuseExistingTab: true })).toEqual(
          refused,
        );
        expect(
          yield* agent(theirs, "open", { tabId: theirs, url: "https://example.com/home" }),
        ).toEqual(refused);
        expect(page!.url()).toBe("https://example.com/verify");
        expect(yield* agent(theirs, "recordingStop")).toEqual(refused);
        // Closing the tab too.
        expect(yield* agent(owned, "close")).toEqual(refused);
        expect((yield* manager.list({ threadId: scope.threadId })).sessions).toContainEqual(
          expect.objectContaining({ tabId: owned }),
        );
        // Scient's hand-off still brings the person's tab to them.
        expect(
          yield* person(theirs, "open", { tabId: theirs, reuseExistingTab: true, open: true }),
        ).toMatchObject({ answer: { tabId: theirs, url: null } });
        /** The page asks for the code in a dialog; the status an agent reads once it waits. */
        const prompted = Effect.gen(function* () {
          void page!.evaluate(`setTimeout(() => prompt("Your code is 482913", "482913"))`);
          let status: PreviewAutomationStatus | undefined;
          while (!status?.dialog)
            status = (yield* agent(theirs, "status")).answer as PreviewAutomationStatus | undefined;
          return status;
        });
        // regression: the status withheld the address and title, not what the dialog says.
        const status = yield* prompted;
        expect(status).toMatchObject({
          url: null,
          title: null,
          dialog: { type: "prompt", message: "", defaultValue: "" },
        });
        expect(JSON.stringify(status)).not.toContain("482913");
        // An agent's answer to it is refused, and the dialog still waits; the person's goes ahead.
        expect(yield* agent(theirs, "dialog", { accept: true, promptText: "x" })).toEqual(refused);
        expect((yield* agent(theirs, "status")).answer).toMatchObject({
          dialog: { type: "prompt" },
        });
        expect(yield* person(theirs, "dialog", { accept: false })).toMatchObject({
          answer: { url: null, dialog: null },
        });

        // Shown clear there, the page goes back to agents: the dialog, the read, the stop, the close.
        yield* agent(theirs, "accountHistory", {
          clean: { entry: marked.entry, document: marked.document },
        });
        expect(yield* prompted).toMatchObject({
          url: "https://example.com/verify",
          dialog: { message: "Your code is 482913", defaultValue: "482913" },
        });
        expect(yield* agent(theirs, "dialog", { accept: false })).toMatchObject({
          answer: { url: "https://example.com/verify", dialog: null },
        });
        expect(
          yield* agent(theirs, "evaluate", { expression: "document.getElementById('code').value" }),
        ).toEqual({ answer: "482913" });
        expect(yield* agent(theirs, "recordingStop")).not.toEqual(refused);
        yield* Effect.promise(() => ownedPage!.goto("https://example.com/home"));
        expect(yield* agent(owned, "close")).toEqual({ answer: {} });
      }),
    ).pipe(Effect.provide(layer)),
);

it.live(
  "keeps a new sign-in isolated until Finish and saves only the chosen site's cookies with access off",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const launched = yield* Effect.acquireRelease(
          Effect.promise(() =>
            chromium.launch({ headless: true, args: ["--host-resolver-rules=MAP * ~NOTFOUND"] }),
          ),
          (browser) => Effect.promise(() => browser.close()),
        );
        const source = yield* Effect.promise(() => launched.newContext());
        const target = yield* Effect.promise(() => launched.newContext());
        realContextOverride = source;
        const url = "https://journal.example.org/login";
        source.on(
          "page",
          (page) =>
            void page.route("**/*", (route) =>
              route.request().url() === url
                ? route.fulfill({ contentType: "text/html", body: "<input type=password>" })
                : route.abort(),
            ),
        );
        const browser = yield* ServerBrowser.ServerBrowser;
        yield* browserHostReady;
        const { service } = yield* makeHarness();
        const { privateSignIns } = yield* service.signInAttempts;
        const start = (url: string) =>
          ownerSignInLink(service, browser, { action: "new", url }, Effect.succeed(true));
        expect(yield* start(url)).toEqual({ state: "offline" });
        privateSignIns.configure(Effect.succeed("lab.example.org"), "Lab");
        for (const bad of [
          "https://localhost",
          "http://example.org",
          "https://name@example.org",
          "https://127.0.0.1/",
        ]) {
          expect(yield* start(bad)).toEqual({ state: "unavailable" });
        }
        const invitation = yield* start(url);
        if (invitation.state !== "ready") throw new Error("Expected invitation");
        const input = {
          locator: new URL(invitation.url).hash.slice(1),
          browserKey: "a".repeat(43),
        };
        const claim = yield* privateSignIns.guest({ ...input, action: "claim" });
        if (claim.state !== "claimed") throw new Error("Expected claim");
        expect(source.pages()[0]?.url()).toBe(url);
        expect(desktopConnections).toHaveLength(0);
        yield* Effect.promise(() =>
          source.addCookies([
            { name: "session", value: "ok", url, httpOnly: true },
            { name: "identity", value: "other", url: "https://login.example.net" },
          ]),
        );
        expect(yield* Effect.promise(() => target.cookies())).toHaveLength(0);
        realContextOverride = target;
        expect(yield* privateSignIns.guest({ ...input, action: "finish" })).toEqual({
          state: "finished",
        });
        const result = yield* ownerSignInLink(
          service,
          browser,
          { action: "status", handoffId: invitation.handoffId },
          Effect.succeed(true),
        );
        if (result.state !== "saved") throw new Error("Expected a saved profile");
        expect((yield* service.snapshot).profiles).toContainEqual(
          expect.objectContaining({ profileId: result.profileId, access: "off" }),
        );
        expect(yield* Effect.promise(() => target.cookies())).toEqual([
          expect.objectContaining({ name: "session", value: "ok", httpOnly: true }),
        ]);
        expect(privateSignIns.protected(claim.tabId)).toBe(false);
        expect(yield* privateSignIns.guest({ ...input, action: "finish" })).toEqual({
          state: "unavailable",
        });
      }),
    ).pipe(Effect.provide(layer)),
);

it.live("checks the same URL in isolated server profiles and keeps the original tab current", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (browser) => Effect.promise(() => browser.close()),
      );
      const url = "https://journal.example/article";
      const visits: string[] = [];
      const home = yield* Effect.promise(() => launched.newContext());
      const lab = yield* Effect.promise(() => launched.newContext());
      serverProfiles = new Map([
        ["home", home],
        ["lab", lab],
      ]);
      for (const [id, context] of serverProfiles) {
        yield* Effect.promise(() =>
          context.route("**/*", (route) => {
            if (route.request().url() !== url) return route.abort();
            visits.push(id);
            return route.fulfill({
              contentType: "text/html",
              body: id === "home" ? '<input type="password">' : "<h1>Article</h1>",
            });
          }),
        );
      }
      const browser = yield* ServerBrowser.ServerBrowser;
      yield* browserHostReady;
      const report = yield* browser.profileReporter;
      yield* report({
        profiles: [
          { id: "lab", name: "Lab", kind: "persistent" },
          { id: "home", name: "Home", kind: "persistent" },
        ],
        defaultProfileId: "lab",
      });
      const broker = yield* Broker.PreviewAutomationBroker;
      const original = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { profileId: "lab", reuseExistingTab: false, open: false },
      });
      expect(original.tabId).toBeTruthy();
      const originalPage = lab.pages()[0]!;
      const { service } = yield* makeHarness();
      const checked = yield* findProfiles(
        { threadId: scope.threadId, projectId: undefined, unattended: true },
        scope,
        url,
        { profileIds: ["home", "lab"] },
      ).pipe(Effect.provideService(AccountsService, service));
      expect(checked.profiles.map(({ profileId, result }) => [profileId, result])).toEqual([
        ["home", "sign-in"],
        ["lab", "opens"],
      ]);
      expect(checked.best).toBe("lab");
      expect(visits).toEqual(["home", "lab"]);
      const current = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
      });
      expect(current.tabId).toBe(original.tabId);
      expect(current.tabs?.map((tab) => tab.tabId)).toEqual([original.tabId]);
      // The server removes tabs synchronously and lets Chromium finish unloading them.
      yield* Effect.promise(async () => {
        await expect.poll(() => [home.pages().length, lab.pages().length]).toEqual([0, 1]);
      });
      expect(lab.pages()[0]).toBe(originalPage);
      expect(originalPage.url()).toBe("about:blank");
      yield* broker.invoke({ scope, operation: "close", tabId: original.tabId!, input: {} });
    }),
  ).pipe(Effect.provide(layer)),
);

// SCIENT-FORK:START — Scient Browser: a task's signed-in browsing stays in one persistent store.
const WORK_KEY = "papers:browser-test-environment:profile-work";
const keyed = (input: Record<string, unknown>, key = WORK_KEY) => ({
  ...input,
  scientPersistentKey: key,
});
/** Runs `work`, checks that it still waits for the person, then lets them pause. */
const waitsForPerson = <A, E>(work: Effect.Effect<A, E>, pause: () => void) =>
  Effect.gen(function* () {
    const fiber = yield* work.pipe(Effect.forkChild);
    yield* Effect.sleep("300 millis");
    expect(fiber.pollUnsafe()).toBeUndefined();
    pause();
    return yield* Fiber.join(fiber);
  });
const refusalOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.match({
      onSuccess: () => "it succeeded",
      onFailure: (error) => (error instanceof Error ? error.message : String(error)),
    }),
  );
const reportWorkAndHome = (browser: ServerBrowser.ServerBrowser["Service"]) =>
  Effect.gen(function* () {
    const report = yield* browser.profileReporter;
    yield* report({
      profiles: [
        { id: "profile-work", name: "Work", kind: "persistent" },
        { id: "profile-home", name: "Home", kind: "persistent" },
      ],
      defaultProfileId: "profile-work",
    });
  });

it.effect("draws a keyed task in the open desktop window, and keeps its tab without one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* browserHostReady;
      yield* reportWorkAndHome(browser);
      const open = (input: Record<string, unknown>) =>
        broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, show: false, profileId: "profile-work", ...input },
        });
      desktopRendersNext = true;
      const interactive = yield* open({});
      // regression: a keyed task opened a background browser the person had never signed in to.
      desktopRendersNext = true;
      const drawn = yield* open(keyed({}));
      expect(desktopConnections).toHaveLength(2);
      expect(contextRequests).toEqual([]);
      // Nobody at a window: the server's own browser takes it.
      desktopRendersNext = false;
      const background = yield* open(keyed({}));
      expect(desktopConnections).toHaveLength(2);
      expect(contextRequests).toEqual([{ profileId: "profile-work", isolated: false }]);
      // The key acts only in the tabs it opened, wherever they are drawn.
      const other = PreviewTabId.make(interactive.tabId!);
      for (const operation of ["status", "snapshot", "open"] as const)
        expect(
          yield* refusalOf(
            broker.invoke({
              scope,
              tabId: other,
              operation,
              input: keyed(operation === "open" ? { profileId: "profile-work" } : {}),
            }),
          ),
        ).toContain("isn't one this task opened");
      for (const { tabId } of [drawn, background]) {
        const target = { scope, tabId: PreviewTabId.make(tabId!) };
        const reused = yield* broker.invoke<PreviewAutomationStatus>({
          ...target,
          operation: "open",
          input: keyed({ profileId: "profile-work", show: false }),
        });
        expect(reused.tabId).toBe(tabId);
        expect(
          yield* broker.invoke<PreviewAutomationSnapshot>({
            ...target,
            operation: "snapshot",
            input: keyed({}),
          }),
        ).toBeTruthy();
      }
      expect(contextRequests).toHaveLength(1);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "refuses a keyed open whose store changed, or a profile or private tab it can't honor",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const broker = yield* Broker.PreviewAutomationBroker;
        const manager = yield* Manager.PreviewManager;
        yield* browserHostReady;
        yield* reportWorkAndHome(browser);
        const bound = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: keyed({ reuseExistingTab: false, show: false, profileId: "profile-work" }),
        });
        // The key's profile, asked for by another name for the store, is refused, never switched.
        expect(
          yield* refusalOf(
            broker.invoke({
              scope,
              operation: "open",
              input: keyed({ reuseExistingTab: false, show: false, profileId: "profile-home" }),
            }),
          ),
        ).toContain('already uses browser profile "profile-work"');
        expect(
          yield* refusalOf(
            broker.invoke({
              scope,
              operation: "open",
              input: keyed(
                { reuseExistingTab: false, show: false, profileId: "incognito" },
                "papers:private",
              ),
            }),
          ),
        ).toContain("private or unprofiled");
        const target = { scope, tabId: PreviewTabId.make(bound.tabId!), input: keyed({}) };
        yield* broker.invoke({ ...target, operation: "recordingStart" });
        const stop = broker.invoke({ ...target, operation: "recordingStop" });
        // A different run cannot discard this run's recording.
        expect(
          yield* refusalOf(
            broker.invoke({
              ...target,
              operation: "recordingStop",
              input: keyed({}, "papers:other"),
            }),
          ),
        ).toContain("Omit tabId");
        // The profile's data was replaced (a Clear in another run or another way).
        serverStores.set("profile-work", { generation: 1, storeId: "store-after-clear" });
        expect(yield* refusalOf(stop)).toContain("changed since this task first used it");
        expect(yield* refusalOf(stop)).toContain("No recording is active");
        const before = (yield* manager.list({ threadId: scope.threadId })).sessions.length;
        expect(
          yield* refusalOf(
            broker.invoke({
              scope,
              operation: "open",
              input: keyed({ reuseExistingTab: false, show: false, profileId: "profile-work" }),
            }),
          ),
        ).toContain("changed since this task first used it");
        expect(
          yield* refusalOf(
            broker.invoke({
              scope,
              tabId: PreviewTabId.make(bound.tabId!),
              operation: "snapshot",
              input: keyed({}),
            }),
          ),
        ).toContain("changed since this task first used it");
        // Nothing was opened for it, in either store.
        expect((yield* manager.list({ threadId: scope.threadId })).sessions).toHaveLength(before);
        expect(contextRequests).toHaveLength(1);
        expect(desktopConnections).toHaveLength(0);
        // An ordinary open still goes where it always did.
        yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, show: false, profileId: "profile-home" },
        });
        expect(contextRequests.at(-1)).toEqual({ profileId: "profile-home", isolated: false });
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("honors a binding an earlier server run recorded, and records its own for the next", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      const config = yield* ServerConfig.ServerConfig;
      yield* browserHostReady;
      yield* reportWorkAndHome(browser);
      const file = `${config.stateDir}/server-browser/persistent-bindings.json`;
      // As the previous server process left it: one key on the current store, one on lost data.
      serverStores.set("profile-work", { generation: 2, storeId: "store-kept" });
      const earlier = new PersistentBindingStore(file);
      const work = { engine: "server" as const, profileId: "profile-work", generation: 2 };
      yield* Effect.promise(() =>
        earlier.bind("job:kept", async () => ({ ...work, storeId: "store-kept" })),
      );
      yield* Effect.promise(() =>
        earlier.bind("job:lost", async () => ({ ...work, generation: 1, storeId: "old" })),
      );
      const kept = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: keyed(
          { reuseExistingTab: false, show: false, profileId: "profile-work" },
          "job:kept",
        ),
      });
      expect(kept.tabId).toBeTruthy();
      expect(desktopConnections).toHaveLength(0);
      expect(contextRequests).toEqual([{ profileId: "profile-work", isolated: false }]);
      expect(
        yield* refusalOf(
          broker.invoke({
            scope,
            operation: "open",
            input: keyed(
              { reuseExistingTab: false, show: false, profileId: "profile-work" },
              "job:lost",
            ),
          }),
        ),
      ).toContain("changed since this task first used it");
      // A first use here is recorded before its tab opens, for the next server run to check.
      yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: keyed({ reuseExistingTab: false, show: false, profileId: "profile-home" }, "new"),
      });
      const create = vi.fn(async () => ({ ...work, storeId: "never" }));
      const next = yield* Effect.promise(() =>
        new PersistentBindingStore(file).bind("new", create),
      );
      expect(next).toEqual({
        engine: "server",
        profileId: "profile-home",
        generation: 0,
        storeId: "store-profile-home",
      });
      expect(create).not.toHaveBeenCalled();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("reloads the complete long address after a profile clear", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* browserHostReady;
      yield* reportWorkAndHome(browser);
      const url = "https://example.test/report?key=" + "a".repeat(3000) + "&end=1";
      yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { url, reuseExistingTab: false, show: false, profileId: "profile-work" },
      });
      yield* browser.closeProfile!("profile-work");
      expect(contexts.at(-1)!.page.goto.mock.calls[0]?.[0]).toBe(url);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("closes a keyed tab on a Clear instead of reopening it in the new data", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* browserHostReady;
      yield* reportWorkAndHome(browser);
      const ordinary = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false, profileId: "profile-work" },
      });
      const bound = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: keyed({ reuseExistingTab: false, show: false, profileId: "profile-work" }),
      });
      serverStores.set("profile-work", { generation: 2, storeId: "after-clearing" });
      yield* browser.closeProfile!("profile-work");
      const tabIds = (yield* manager.list({ threadId: scope.threadId })).sessions.map(
        (session) => session.tabId,
      );
      expect(tabIds).toContain(ordinary.tabId);
      expect(tabIds).not.toContain(bound.tabId);
      expect(
        yield* refusalOf(
          broker.invoke({
            scope,
            operation: "open",
            input: keyed({ reuseExistingTab: false, show: false, profileId: "profile-work" }),
          }),
        ),
      ).toContain("changed since this task first used it");
    }),
  ).pipe(Effect.provide(layer)),
);
// SCIENT-FORK:END

// A thread's agent credential is reissued on restarts, settings changes and provider switches.
const threadCredential = (providerSessionId: string, providerInstanceId: string) =>
  scientInvocationForMcp({
    environmentId: scope.environmentId,
    requestNamespace: providerSessionId,
    thread: {
      threadId: scope.threadId,
      providerSessionId,
      providerInstanceId: ProviderInstanceId.make(providerInstanceId),
    },
    client: undefined,
    capabilities: new Set(["preview"] as const),
    issuedAt: 1,
  } as Parameters<typeof scientInvocationForMcp>[0]);

it.live("a thread's agent keeps acting in its tabs after its credential is reissued", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope: threadCredential("credential-1", "claudeAgent"),
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      expect(
        yield* broker.invoke({
          scope: threadCredential("credential-2", "codex"),
          tabId: PreviewTabId.make(opened.tabId!),
          operation: "evaluate",
          input: { expression: "owned()" },
        }),
      ).toBe("evaluated");
    }),
  ).pipe(Effect.provide(layer)),
);

// Closing reads nothing and the person can do it with one click, so the agent may when asked.
it.live(
  "an agent asked to close takes another session's tab or the person's, cleanup doesn't",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { broker, tabId } = yield* ready;
        const other = { ...scope, providerSessionId: "agent-b" };
        expect(
          yield* broker
            .invoke<void>({ scope: other, tabId, operation: "close", input: {} })
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "agentMismatch" });
        yield* broker.invoke<void>({
          scope: other,
          tabId,
          operation: "close",
          input: AGENT_CLOSE_INPUT,
        });
        const manager = yield* Manager.PreviewManager;
        const persons = yield* manager.open({ threadId: scope.threadId, runtime: "server" });
        yield* broker.invoke<void>({
          scope: other,
          tabId: PreviewTabId.make(persons.tabId),
          operation: "close",
          input: AGENT_CLOSE_INPUT,
        });
        const open = (yield* manager.list({ threadId: scope.threadId })).sessions.map(
          (session) => session.tabId,
        );
        expect(open).not.toContain(tabId);
        expect(open).not.toContain(persons.tabId);
      }),
    ).pipe(Effect.provide(layer)),
);

it.live("an agent asked to close waits while a person holds the tab, and needs no look after", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      const close = broker.invoke<void>({
        scope: { ...scope, providerSessionId: "agent-b" },
        tabId,
        operation: "close",
        input: AGENT_CLOSE_INPUT,
      });
      yield* viewer.input({ type: "takeControl" });
      yield* viewer.input({ type: "text", text: "half an answer" });
      const closing = yield* close.pipe(Effect.forkChild);
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a short window that shows the step still waits for the person; nothing marks waiting
      yield* Effect.sleep("300 millis");
      expect(closing.pollUnsafe()).toBeUndefined();
      yield* viewer.input({ type: "releaseControl" });
      yield* Fiber.join(closing);
      const manager = yield* Manager.PreviewManager;
      expect(
        (yield* manager.list({ threadId: scope.threadId })).sessions.map(
          (session) => session.tabId,
        ),
      ).not.toContain(tabId);
    }),
  ).pipe(Effect.provide(layer)),
);

// An agent reaches any of its thread's tabs, as the person can; a person using one makes it wait.
it.live("another agent of the thread acts in an agent's tab and in the person's own tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const other = { ...scope, providerSessionId: "agent-b" };
      yield* broker.invoke({
        scope: other,
        tabId,
        operation: "navigate",
        input: { url: "https://example.test/next" },
      });
      expect(contexts[0]!.page.url()).toBe("https://example.test/next");
      expect(
        yield* broker.invoke({
          scope: other,
          tabId,
          operation: "evaluate",
          input: { expression: "read()" },
        }),
      ).toBe("evaluated");
      // Acting takes nothing over: the tab stays its opener's, for cleanup and limits.
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope: other,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.control).toMatchObject({ owner: "agent", ownedByCaller: false });

      const manager = yield* Manager.PreviewManager;
      const persons = yield* manager.open({ threadId: scope.threadId, runtime: "server" });
      expect(
        yield* broker.invoke({
          scope: other,
          tabId: PreviewTabId.make(persons.tabId),
          operation: "evaluate",
          input: { expression: "read()" },
        }),
      ).toBe("evaluated");

      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      // The person holds it while they use it; the other agent waits, then takes it back.
      expect(
        yield* waitsForPerson(
          broker.invoke<unknown>({
            scope: other,
            tabId,
            operation: "evaluate",
            input: { expression: "read()" },
          }),
          () => {
            now += 3_000;
          },
        ),
      ).toBe("evaluated");
    }),
  ).pipe(Effect.provide(layer)),
);

// The broker stops waiting at the call's own limit; a script's limit is what is left of it.
it.live("a script started after the person's pause answers with its job inside the call", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      for (const session of contexts[0]!.sessions) {
        const send = session.send.getMockImplementation()!;
        session.send.mockImplementation((method, input) =>
          method === "Runtime.evaluate" &&
          (input as { expression?: string }).expression === "slow()"
            ? new Promise(() => {})
            : send(method, input),
        );
      }
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });

      const error = yield* waitsForPerson(
        broker
          .invoke<void>({
            scope,
            tabId,
            operation: "evaluate",
            input: { expression: "slow()" },
            timeoutMs: 4_500,
          })
          .pipe(Effect.flip),
        () => {
          now += 3_000;
        },
      );

      expect(error).toMatchObject({ _tag: "PreviewAutomationTimeoutError" });
      // The broker reports the limit the browser used, when shorter than the call's.
      const limit = /timed out after (\d+)ms/.exec(error.message)?.[1];
      expect(error.message).toMatch(/jobId: "[^"]+"/);
      // 1500 ms were left after the person's 3000; the answer leaves the broker a margin.
      expect(Number(limit)).toBeLessThan(1_500);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("an account load after queueing only spends the time remaining", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      using clock = vi.spyOn(performance, "now").mockReturnValue(0);
      const agent = SessionControl.prototype.agent;
      using _admission = vi
        .spyOn(SessionControl.prototype, "agent")
        .mockImplementationOnce(function (this: SessionControl, ...args) {
          clock.mockReturnValue(3_000);
          return agent.apply(this, args);
        });
      yield* broker.invoke<void>({
        scope,
        tabId,
        operation: "accountWaitForLoad",
        input: {},
        timeoutMs: 4_500,
      });
      expect(contexts[0]!.page.waitForLoadState).toHaveBeenLastCalledWith("load", {
        timeout: 1500,
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("calls on a tab answer inside their own time, whatever ran before them", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (browser) => Effect.promise(() => browser.close()),
      );
      const context = yield* Effect.promise(() => launched.newContext());
      realContextOverride = context;
      const { broker, tabId } = yield* ready;
      const page = context.pages()[0]!;
      const marks: Array<string> = [];
      page.on("console", (message) => marks.push(message.text()));
      using queue = vi.spyOn(SessionControl.prototype, "agent");
      const until = (reached: () => boolean) =>
        Effect.promise(() => expect.poll(reached, { interval: 5 }).toBe(true));
      const call = (operation: "evaluate" | "waitFor", input: object, timeoutMs = 10_000) =>
        broker.invoke<string>({ scope, tabId, operation, input, timeoutMs });
      const script = (expression: string, timeoutMs?: number) =>
        call("evaluate", { expression }, timeoutMs);
      /** Starts `work`, and waits until it logs `mark` from the page. */
      const started = Effect.fn(function* (mark: string, work: ReturnType<typeof call>) {
        const fiber = yield* work.pipe(Effect.forkScoped);
        yield* until(() => marks.includes(mark));
        return fiber;
      });

      // Queued behind a script that outlasts it, a call answers at its own limit and never runs.
      const ahead = yield* started(
        "ahead",
        script("console.log('ahead'); new Promise((done) => { window.finish = done; })", 600_000),
      );
      const expired = yield* script("window.ran = 'ran'", 300).pipe(Effect.flip);
      // The browser's answer, not the broker giving up on it.
      expect(expired).toMatchObject({
        remoteTag: "PreviewAutomationTimeoutError",
        cause: { detail: { waitStage: "queue" } },
      });
      expect(expired.message).toContain("expired in the queue before it could start");
      yield* Effect.promise(() => page.evaluate("window.finish('kept')"));
      expect(yield* Fiber.join(ahead)).toBe("kept");
      expect(yield* script("window.ran ?? 'never ran'")).toBe("never ran");

      // A cancelled call frees the tab, and one cancelled while queued never runs.
      yield* Effect.promise(() =>
        page.evaluate(`Object.defineProperty(document.body, "innerText", {
          get() { console.log("waits for text"); return ""; },
        })`),
      );
      for (const [mark, work] of [
        ["waits", script("console.log('waits'); new Promise(() => {})", 600_000)],
        ["busy", script("console.log('busy'); for (;;) {}", 600_000)],
        ["waits for text", call("waitFor", { text: "never shown" }, 60_000)],
      ] as const) {
        const running = yield* started(mark, work);
        const calls = queue.mock.calls.length;
        const queued = yield* script("window.ran = 'ran'").pipe(Effect.forkScoped);
        yield* until(() => queue.mock.calls.length > calls);
        yield* Fiber.interrupt(queued);
        yield* Fiber.interrupt(running);
        expect(yield* script("window.ran ?? 'never ran'"), mark).toBe("never ran");
      }
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a call that waits for the person's control back answers inside its own time", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const began = Promise.withResolvers<void>();
      const sent: Array<string> = [];
      for (const session of contexts[0]!.sessions) {
        const send = session.send.getMockImplementation()!;
        session.send.mockImplementation((method, input) => {
          const { expression } = (input ?? {}) as { readonly expression?: string };
          if (method !== "Runtime.evaluate" || !expression?.endsWith("()"))
            return send(method, input);
          sent.push(expression);
          began.resolve();
          return new Promise(() => {});
        });
      }
      const evaluate = (expression: string, timeoutMs: number) =>
        broker.invoke<string>({
          scope,
          tabId,
          operation: "evaluate",
          input: { expression },
          timeoutMs,
        });
      yield* evaluate("ahead()", 600_000).pipe(Effect.forkScoped);
      yield* Effect.promise(() => began.promise);
      let skipped = 0;
      const now = performance.now.bind(performance);
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now() + skipped);
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      // Taking control waits for the script too.
      using take = vi.spyOn(SessionControl.prototype, "take");
      yield* viewer.input({ type: "takeControl" }).pipe(Effect.forkScoped);
      yield* Effect.promise(() => expect.poll(() => take.mock.calls.length).toBe(1));

      const error = yield* waitsForPerson(evaluate("behind()", 4_500).pipe(Effect.flip), () => {
        skipped = 3_200;
      });

      expect(error).toMatchObject({
        _tag: "PreviewAutomationTimeoutError",
        remoteTag: "PreviewAutomationTimeoutError",
        cause: { detail: { waitStage: "handback" } },
      });
      expect(sent).toEqual(["ahead()"]);
    }),
  ).pipe(Effect.provide(layer)),
);

/** The first event of the tabs' events that `pick` answers. */
const nextManagerEvent = <A>(
  events: PubSub.Subscription<PreviewEvent>,
  pick: (event: PreviewEvent) => A | undefined,
) =>
  Stream.fromSubscription(events).pipe(
    Stream.map(pick),
    Stream.filter((picked) => picked !== undefined),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
const openedPopupOf = (events: PubSub.Subscription<PreviewEvent>, openerTabId: string) =>
  nextManagerEvent(events, (event) =>
    event.type === "opened" && event.snapshot.openerTabId === openerTabId
      ? event.snapshot
      : undefined,
  );

it.live("a desktop page's pop-up window becomes a tab the agent that caused it drives", () =>
  Effect.scoped(
    Effect.gen(function* () {
      desktopRendersNext = true;
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      yield* Effect.promise(() => desktopPopupSubscribed.promise);
      desktopDetaches.emit("popup", {
        opener: { threadId: scope.threadId, tabId },
        popupId: "popup-1",
        url: "https://accounts.example.test/consent",
      });
      const popup = yield* openedPopupOf(events, tabId);
      const opener = (yield* manager.list({ threadId: scope.threadId })).sessions.find(
        (session) => session.tabId === tabId,
      );
      // Its own window draws it, so clients stream it; it stays behind the page that opened it.
      expect(popup).toMatchObject({
        headless: true,
        reveal: false,
        automationOwner: opener?.automationOwner,
      });
      const popupTabId = PreviewTabId.make(popup.tabId);
      expect(
        yield* broker.invoke({
          scope,
          tabId: popupTabId,
          operation: "evaluate",
          input: { expression: "allow()" },
        }),
      ).toBe("evaluated");
      // The desktop attached the waiting window itself, not a new page.
      expect(adoptedPopups).toEqual([{ tabId: popup.tabId, popupId: "popup-1" }]);
      expect(desktopConnections.map(({ endpoint }) => endpoint)).toContain(
        `ws://desktop/${popup.tabId}`,
      );
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.tabs).toContainEqual(
        expect.objectContaining({
          tabId: popup.tabId,
          openerTabId: tabId,
          owner: "agent",
          ownedByCaller: true,
        }),
      );
      // Closing the tab closes its window.
      yield* broker.invoke<void>({ scope, tabId: popupTabId, operation: "close", input: {} });
      yield* Effect.promise(() => expect.poll(() => closedWindows).toEqual([popup.tabId]));
    }),
  ).pipe(Effect.provide(layer)),
);

// A pop-up's window is its tab's once the server takes it on, so a setup that fails closes it.
it.live.each([
  {
    failure: "never attaches",
    fail: () => {
      popupsAttach = false;
    },
  },
  {
    failure: "fails after attaching",
    fail: () => {
      desktopConnectionGate = Promise.withResolvers<void>();
      desktopConnectionGate.reject(new Error("The connection dropped."));
      desktopConnectionGate.promise.catch(() => {});
    },
  },
])("a desktop pop-up whose tab $failure leaves no window behind", ({ fail }) =>
  Effect.scoped(
    Effect.gen(function* () {
      desktopRendersNext = true;
      const { tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      yield* Effect.promise(() => desktopPopupSubscribed.promise);
      fail();
      desktopDetaches.emit("popup", {
        opener: { threadId: scope.threadId, tabId },
        popupId: "popup-1",
        url: "https://accounts.example.test/consent",
      });
      const popup = yield* openedPopupOf(events, tabId);
      yield* nextManagerEvent(events, (event) =>
        event.type === "closed" && event.tabId === popup.tabId ? event : undefined,
      );
      expect(closedWindows).toEqual([popup.tabId]);
    }),
  ).pipe(Effect.provide(layer)),
);

// Scient Browser: an action that starts a download returns the file in the same answer.
/** A Playwright download whose file is complete once `finished` settles. */
const fakeDownload = (
  url: string,
  fileName: string,
  body: string,
  finished: Promise<void> = Promise.resolve(),
) => ({
  failure: async () => {
    await finished;
    return null;
  },
  delete: async () => {},
  saveAs: (path: string) => NodeFSP.writeFile(path, body),
  suggestedFilename: () => fileName,
  url: () => url,
});
const navigationResponse = (
  page: ReturnType<typeof makeContext>["page"],
  url: string,
  contentType: string,
) =>
  page.emit("response", {
    url: () => url,
    status: () => 200,
    request: () => ({ isNavigationRequest: () => true, method: () => "GET" }),
    headers: () => ({ "content-type": contentType }),
  });

it.effect(
  "an agent's new desktop tab whose first page is a download loads it from the server and returns the file",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { broker } = yield* ready;
        desktopRendersNext = true;
        const url = "https://docs.example.test/spreadsheets/d/1/export?format=csv";
        initialNavigation = async () => {
          const page = desktopConnections[0]!.context.page;
          navigationResponse(page, url, "text/csv; charset=utf-8");
          page.emit("download", fakeDownload(url, "Budget.csv", "a,b\n1,2\n"));
          throw new Error("page.goto: Download is starting");
        };

        const opened = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { url, reuseExistingTab: false, open: false },
        });

        // regression: the desktop loaded the export itself, before the server could take it.
        expect(desktopConnections[0]!.context.page.goto).toHaveBeenCalledWith(
          url,
          expect.anything(),
        );
        expect(opened.download).toEqual({
          state: "saved",
          note: "Temporary file. Copy it to the workspace before closing this tab or restarting the server.",
          fileName: "Budget.csv",
          url,
          path: opened.downloads?.[0]?.path,
          sizeBytes: 8,
          mimeType: "text/csv",
        });
        expect(yield* Effect.promise(() => NodeFSP.readFile(opened.download!.path!, "utf8"))).toBe(
          "a,b\n1,2\n",
        );
        expect(opened.downloads).toEqual([
          expect.objectContaining({ fileName: "Budget.csv", sizeBytes: 8, mimeType: "text/csv" }),
        ]);
        const tabId = PreviewTabId.make(opened.tabId!);
        yield* windowCloses(tabId);
        desktopTabs.add(tabId);
        const after = yield* askBrowser("status", tabId);
        expect(after.downloads).toEqual(opened.downloads);
        const saved = opened.download!.path!;
        expect(yield* Effect.promise(() => NodeFSP.readFile(saved, "utf8"))).toBe("a,b\n1,2\n");
        desktopReleased = Promise.withResolvers<void>();
        yield* windowCloses(tabId);
        yield* (yield* Manager.PreviewManager).close({ threadId: scope.threadId, tabId });
        yield* Effect.promise(() =>
          vi.waitFor(() => expect(NodeFSP.stat(saved)).rejects.toMatchObject({ code: "ENOENT" })),
        );
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("a desktop download already copying can finish across a reconnect", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      desktopRendersNext = true;
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const tabId = PreviewTabId.make(opened.tabId!);
      const copying = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const finished = Promise.withResolvers<void>();
      const file = fakeDownload("https://example.test/data.csv", "data.csv", "abc");
      desktopConnections[0]!.context.page.emit("download", {
        ...file,
        saveAs: async (path: string) => {
          await file.saveAs(path);
          copying.resolve();
          await resume.promise;
        },
        delete: async () => finished.resolve(),
      });
      yield* Effect.promise(() => copying.promise);
      yield* windowCloses(tabId);
      desktopTabs.add(tabId);
      expect((yield* askBrowser("status", tabId)).downloadsPending).toBe(true);
      resume.resolve();
      yield* Effect.promise(() => finished.promise);
      const status = yield* askBrowser("status", tabId);
      expect(status.downloadsPending).toBe(false);
      expect(status.downloads).toMatchObject([{ fileName: "data.csv", sizeBytes: 3 }]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("navigating a tab to a file returns the saved file instead of an error", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const url = "https://example.test/archive/main.zip";
      initialNavigation = async () => {
        page.emit("download", fakeDownload(url, "main.zip", "PK"));
        throw new Error("page.goto: Download is starting");
      };

      const navigated = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "navigate",
        input: { url },
      });

      expect(navigated.download).toMatchObject({
        state: "saved",
        fileName: "main.zip",
        sizeBytes: 2,
        mimeType: "application/zip",
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("the person's pop-up becomes a tab too, and leaves when its window closes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      desktopRendersNext = true;
      const persons = yield* manager.open({ threadId: scope.threadId, runtime: "server" });
      const personsTab = PreviewTabId.make(persons.tabId);
      yield* broker.invoke({ scope, tabId: personsTab, operation: "status", input: {} });
      const events = yield* manager.subscribeEvents;
      yield* Effect.promise(() => desktopPopupSubscribed.promise);
      desktopDetaches.emit("popup", {
        opener: { threadId: scope.threadId, tabId: persons.tabId },
        popupId: "popup-2",
        url: "https://accounts.example.test/sign-in",
      });
      const popup = yield* openedPopupOf(events, persons.tabId);
      expect(popup.automationOwner).toBeUndefined();
      expect(
        yield* broker.invoke({
          scope,
          tabId: PreviewTabId.make(popup.tabId),
          operation: "evaluate",
          input: { expression: "fill()" },
        }),
      ).toBe("evaluated");
      // The page closed its own window once the flow reported back.
      yield* Effect.promise(() => desktopDetachReady.promise);
      desktopDetaches.emit("detach", { threadId: scope.threadId, tabId: popup.tabId });
      // Its session closes, so clients go back to the page that opened it.
      yield* nextManagerEvent(events, (event) =>
        event.type === "closed" && event.tabId === popup.tabId ? event : undefined,
      );
      // Its window is already gone.
      expect(closedWindows).toEqual([]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a click whose navigation becomes a download waits for the file and returns it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const url = "https://example.test/report.pdf";
      const saved = Promise.withResolvers<void>();
      const navigation = {
        url: () => url,
        method: () => "GET",
        isNavigationRequest: () => true,
        frame: () => page,
        redirectedFrom: () => null,
        headers: () => ({}),
        allHeaders: async () => ({}),
        resourceType: () => "document",
        failure: () => ({ errorText: "net::ERR_ABORTED" }),
      };
      Object.assign(page, {
        mouse: {
          // As Playwright reports it: the click's navigation is aborted when it becomes a
          // download, and the file is saved afterwards.
          click: async () => {
            page.emit("request", navigation);
            page.emit("requestfailed", navigation);
            // The file arrives after the click returns.
            setImmediate(() => {
              page.emit("download", fakeDownload(url, "report.pdf", "%PDF", saved.promise));
              setImmediate(() => saved.resolve());
            });
          },
        },
      });

      const clicked = yield* broker.invoke<{ download?: unknown }>({
        scope,
        tabId,
        operation: "click",
        input: { x: 10, y: 10 },
      });

      expect(clicked?.download).toMatchObject({
        state: "saved",
        fileName: "report.pdf",
        sizeBytes: 4,
        mimeType: "application/pdf",
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a click on a download link waits for its file, which no navigation announces", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      Object.assign(page, {
        locator: () => ({
          waitFor: async () => {},
          evaluate: async (inspect: (node: unknown, arg: unknown) => unknown, arg: unknown) => {
            const link = { closest: (css: string) => (css.includes("a[download]") ? {} : null) };
            return inspect({ ...link, isConnected: false }, arg);
          },
          scrollIntoViewIfNeeded: async () => {},
          boundingBox: async () => null,
          elementHandle: async () => ({
            click: async () => {
              setImmediate(() =>
                page.emit("download", fakeDownload("https://example.test/b.csv", "b.csv", "a,b\n")),
              );
            },
            waitForElementState: async () => {},
            dispose: async () => {},
          }),
        }),
      });
      const clicked = yield* broker.invoke<{ download?: unknown }>({
        scope,
        tabId,
        operation: "click",
        input: { selector: "a" },
      });
      expect(clicked?.download).toMatchObject({ state: "saved", fileName: "b.csv", sizeBytes: 4 });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a click that opens a dialog returns it, so nothing reads the blocked page", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const dialog = {
        type: () => "confirm",
        message: () => "Delete it?",
        defaultValue: () => "",
        accept: async () => {},
        dismiss: async () => {},
      };
      const click = async () => void page.emit("dialog", dialog);
      Object.assign(page, { mouse: { move: async () => {}, click } });
      expect(
        yield* broker.invoke({ scope, tabId, operation: "click", input: { x: 5, y: 5 } }),
      ).toEqual({
        dialog: {
          dialogId: expect.stringMatching(/.+/),
          type: "confirm",
          message: "Delete it?",
          defaultValue: "",
        },
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.live(
  "does not press Enter or paste at a Docs selection the person moved, even after a short pause",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        desktopRendersNext = true;
        const { broker, tabId } = yield* ready;
        let now = 100;
        using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
        const context = desktopConnections[0]!.context;
        const press = vi.fn(async () => {});
        Object.assign(context.page, { keyboard: { press } });
        const scientSelectionSince = now;
        now += 10;
        for (const kind of ["pointerdown", "released"])
          context.sessions[0]!.emit("Runtime.bindingCalled", {
            name: "__scientBrowserActivity",
            payload: JSON.stringify([kind, now++, false, false]),
          });
        now += 3000;
        for (const operation of ["press", "evaluate"] as const) {
          const result = yield* Effect.exit(
            broker.invoke<void>({
              scope,
              tabId,
              operation,
              input:
                operation === "press"
                  ? { key: "Enter", scientSelectionSince }
                  : { expression: "1", scientSelectionSince },
            }),
          );
          expect(result._tag).toBe("Failure");
        }
        expect(press).not.toHaveBeenCalled();
        yield* broker.invoke<void>({
          scope,
          tabId,
          operation: "press",
          input: { key: "Enter", scientSelectionSince: now },
        });
        expect(press).toHaveBeenCalledOnce();
      }),
    ).pipe(Effect.provide(layer)),
);

it.live.each(["open", "navigate"] as const)(
  "%s reaches its page when the page it leaves was already moving on",
  (operation) =>
    Effect.scoped(
      Effect.gen(function* () {
        const launched = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch({ headless: true })),
          (browser) => Effect.promise(() => browser.close()),
        );
        const context = yield* Effect.promise(() => launched.newContext());
        const wanted = "https://article.example/wanted";
        yield* Effect.promise(() =>
          context.route("https://article.example/**", (route) =>
            route.fulfill({ contentType: "text/html", body: `<h1>${route.request().url()}</h1>` }),
          ),
        );
        realContextOverride = context;
        const { broker, tabId } = yield* ready;
        const page = context.pages()[0]!;
        yield* Effect.promise(() => page.goto("https://article.example/start"));
        // What Playwright answers when a redirect of the old page commits first; the navigation
        // it was asked for goes on.
        const goto = page.goto.bind(page);
        page.goto = async (url, options) => {
          const requested = page.waitForRequest(url);
          void goto(url, options).catch(() => {});
          await requested;
          throw new Error(
            `page.goto: Navigation to "${url}" is interrupted by another navigation to "https://article.example/start?redirected"`,
          );
        };
        const status = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation,
          input: operation === "open" ? { url: wanted, show: false } : { url: wanted },
        });
        expect(status).toMatchObject({ tabId, url: wanted, loading: false });
      }),
    ).pipe(Effect.provide(layer)),
);

it.live("a navigation the page really replaced, or whose site fails, is still a failure", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (browser) => Effect.promise(() => browser.close()),
      );
      const context = yield* Effect.promise(() => launched.newContext());
      yield* Effect.promise(() =>
        context.route("https://article.example/**", (route) => {
          const { pathname } = new URL(route.request().url());
          if (pathname === "/refused") return route.abort("connectionrefused");
          // Never answered, so the next navigation replaces it.
          if (pathname === "/replaced") return undefined;
          return route.fulfill({ contentType: "text/html", body: "<h1>Here</h1>" });
        }),
      );
      realContextOverride = context;
      const { broker, tabId } = yield* ready;
      const page = context.pages()[0]!;
      const goto = page.goto.bind(page);
      for (const [path, message] of [
        ["refused", /ERR_CONNECTION_REFUSED/],
        ["replaced", /interrupted by another navigation/],
      ] as const) {
        page.goto = async (url, options) => {
          const requested = page.waitForRequest(url);
          void goto(url, options).catch(() => {});
          await requested;
          if (path === "replaced") void goto("https://article.example/other").catch(() => {});
          throw new Error(
            `page.goto: Navigation to "${url}" is interrupted by another navigation to "https://article.example/start"`,
          );
        };
        const error = yield* broker
          .invoke<PreviewAutomationStatus>({
            scope,
            tabId,
            operation: "navigate",
            input: { url: `https://article.example/${path}` },
          })
          .pipe(Effect.flip);
        expect(error._tag).toBe("PreviewAutomationExecutionError");
        expect(error.message).toMatch(message);
      }
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("says why a tab could not start, instead of calling it missing, and keeps it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      contextFailure = new Error("Chromium did not start");
      const { tabId } = yield* manager.open({ threadId: scope.threadId, runtime: "server" });
      const error = yield* broker
        .invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: { pixelsRequired: false },
        })
        .pipe(Effect.flip);
      expect(error._tag).toBe("PreviewAutomationExecutionError");
      expect(error.message).toContain("Chromium did not start");

      // A tab that is really gone is still called missing.
      const missing = yield* broker
        .invoke<PreviewAutomationSnapshot>({
          scope,
          tabId: PreviewTabId.make("no-such-tab"),
          operation: "snapshot",
          input: { pixelsRequired: false },
        })
        .pipe(Effect.flip);
      expect(missing._tag).toBe("PreviewAutomationTabNotFoundError");

      contextFailure = null;
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.tabId).toBe(tabId);
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("opens a signed link longer than a tab's record keeps", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (browser) => Effect.promise(() => browser.close()),
      );
      const context = yield* Effect.promise(() => launched.newContext());
      yield* Effect.promise(() =>
        context.route("https://pdf.publisher.example/**", (route) =>
          route.fulfill({ contentType: "text/html", body: "<h1>Article</h1>" }),
        ),
      );
      realContextOverride = context;
      yield* browserHostReady;
      const broker = yield* Broker.PreviewAutomationBroker;
      const url = `https://pdf.publisher.example/main?X-Amz-Security-Token=${"a".repeat(3_000)}`;
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { url, reuseExistingTab: false, show: false },
      });
      expect(opened).toMatchObject({ url, title: null, loading: false });
      const snapshot = yield* broker.invoke<PreviewAutomationSnapshot>({
        scope,
        tabId: PreviewTabId.make(opened.tabId!),
        operation: "snapshot",
        input: { pixelsRequired: false },
      });
      expect(snapshot.visibleText).toBe("Article");
    }),
  ).pipe(Effect.provide(layer)),
);

// regression: preview_open skipped the wait every other step gives the person, so it loaded another
// page under their typing, or was refused for good once they had touched a streamed view.
it.live("preview_open waits for the person in the tab it reuses, then loads the page once", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const call = (operation: PreviewAutomationOperation, input: object) =>
        broker.invoke<PreviewAutomationStatus>({ scope, tabId, operation, input });
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({
        type: "takeControl",
        temporary: true,
        generation: (yield* call("status", {})).control!.generation,
      });
      yield* viewer.input({ type: "text", text: "synthetic-human-input" });
      const { goto } = contexts[0]!.page;
      const opened = yield* waitsForPerson(
        call("open", { url: "https://example.test/next", reuseExistingTab: true }),
        () => {
          expect(goto).not.toHaveBeenCalled();
          now += 3_000;
        },
      );
      expect(opened).toMatchObject({ tabId, url: "https://example.test/next" });
      expect(goto).toHaveBeenCalledTimes(1);
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("preview_open never leaves a page the person is still typing in", () =>
  Effect.scoped(
    Effect.gen(function* () {
      desktopRendersNext = true;
      const { broker, tabId } = yield* ready;
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const { page, sessions } = desktopConnections[0]!.context;
      const typing = () =>
        sessions[0]!.emit("Runtime.bindingCalled", {
          name: "__scientBrowserActivity",
          payload: JSON.stringify(["keydown", 1, true, false]),
        });
      const open = broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "open",
        input: { url: "https://example.test/next", reuseExistingTab: true },
      });
      typing();
      const refused = yield* waitsForPerson(Effect.flip(open), () => {
        for (let typed = 0; typed < 12_000; typed += 2_000) {
          now += 2_000;
          typing();
        }
      });
      expect(refused).toMatchObject({ reason: "humanControl", tabId });
      // regression: it said to wait until they release control, which nobody does, so agents stopped.
      expect(refused.message).toContain("Call preview_snapshot");
      expect(page.goto).not.toHaveBeenCalled();
      // It was told to look first, and after that look the same open goes through.
      now += 3_000;
      yield* broker.invoke({ scope, tabId, operation: "snapshot", input: {} });
      expect((yield* open).url).toBe("https://example.test/next");
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("Stop during setup prevents a new tab's first navigation", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      contextGate = Promise.withResolvers<void>();
      contextEntered = Promise.withResolvers<void>();
      const opening = yield* broker
        .invoke({
          scope,
          operation: "open",
          input: { url: "https://example.test/stopped", reuseExistingTab: false },
        })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => contextEntered!.promise);
      yield* Fiber.interrupt(opening);
      contextGate.resolve();
      yield* Effect.promise(() =>
        vi.waitFor(() => {
          expect(contexts[1]).toBeDefined();
          expect(
            contexts[1]!.page.goto.mock.calls.length || contexts[1]!.page.close.mock.calls.length,
          ).toBeGreaterThan(0);
        }),
      );
      expect(contexts[1]!.page.goto).not.toHaveBeenCalled();
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a failed first load keeps a tab a person just touched", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      desktopRendersNext = true;
      initialNavigation = async () => {
        desktopConnections[0]!.context.sessions[0]!.emit("Runtime.bindingCalled", {
          name: "__scientBrowserActivity",
          payload: JSON.stringify(["keydown", 1, true, false]),
        });
        throw new Error("net::ERR_NAME_NOT_RESOLVED");
      };
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { url: "https://example.test/unavailable", reuseExistingTab: false },
      });
      expect(opened.tabId).toBeTruthy();
      expect(desktopConnections[0]!.context.page.close).not.toHaveBeenCalled();
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a tab the person starts using as it first loads is still returned, not lost", () =>
  Effect.scoped(
    Effect.gen(function* () {
      desktopRendersNext = true;
      const { broker, tabId: earlier } = yield* ready;
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      desktopRendersNext = true;
      initialNavigation = async () => {
        const session = desktopConnections[1]!.context.sessions[0]!;
        session.emit("Runtime.bindingCalled", {
          name: "__scientBrowserActivity",
          payload: JSON.stringify(["keydown", 1, true, false]),
        });
        // A sign-in redirect moves the page under them, which asks the agent for a fresh look.
        session.emit("Page.frameNavigated", { frame: { id: "main" } });
        now += 5_000;
      };
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { url: "https://example.test/sign-in", reuseExistingTab: false },
      });
      expect(opened.tabId).not.toBe(earlier);
      expect(opened).toMatchObject({
        url: "https://example.test/sign-in",
        control: { intervention: "ready" },
      });
      const tabId = PreviewTabId.make(opened.tabId!);
      // Opening it gave the agent no leave to act before it looks.
      const act = broker.invoke<string>({
        scope,
        tabId,
        operation: "evaluate",
        input: { expression: "act()" },
      });
      expect(yield* Effect.flip(act)).toMatchObject({ reason: "humanControl", tabId });
      yield* broker.invoke({ scope, tabId, operation: "snapshot", input: {} });
      expect(yield* act).toBe("evaluated");
    }),
  ).pipe(Effect.provide(layer)),
);

// regression: Stop ended the call but not its wait, so the key went to the page once the person
// paused, and a page the agent had asked for still replaced theirs.
it.live("a step still waiting for the person is never sent after Stop", () =>
  Effect.scoped(
    Effect.gen(function* () {
      desktopRendersNext = true;
      const { broker, tabId } = yield* ready;
      let now = 0;
      using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      const { page, sessions } = desktopConnections[0]!.context;
      const press = vi.fn(async () => {});
      Object.assign(page, { keyboard: { press } });
      const call = (operation: PreviewAutomationOperation, input: object) =>
        broker.invoke<PreviewAutomationStatus>({ scope, tabId, operation, input });
      const enter = call("press", { key: "Enter" });
      const steps = [
        enter,
        call("navigate", { url: "https://example.test/next" }),
        call("open", { url: "https://example.test/next", reuseExistingTab: true }),
        call("close", AGENT_CLOSE_INPUT),
      ];
      for (const step of steps) {
        sessions[0]!.emit("Runtime.bindingCalled", {
          name: "__scientBrowserActivity",
          payload: JSON.stringify(["keydown", 1, true, false]),
        });
        const stopped = yield* step.pipe(Effect.forkChild);
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a short window that shows the step still waits for the person; nothing marks waiting
        yield* Effect.sleep("150 millis");
        expect(stopped.pollUnsafe()).toBeUndefined();
        yield* Fiber.interrupt(stopped);
        now += 3_000;
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a stopped step sends nothing, so nothing marks that its wait is over
        yield* Effect.sleep("300 millis");
        // The next step queues behind whatever the stopped one would still do.
        yield* call("evaluate", { expression: "read()" });
      }
      expect(press).not.toHaveBeenCalled();
      expect(page.goto).not.toHaveBeenCalled();
      // Stop ends that step alone.
      yield* enter;
      expect(press).toHaveBeenCalledTimes(1);

      // A dialog is answered outside the queue, and waits for the person just the same.
      const accept = vi.fn(async () => undefined);
      page.emit("dialog", {
        type: () => "confirm",
        message: () => "Delete this record?",
        defaultValue: () => "",
        accept,
        dismiss: async () => undefined,
      });
      sessions[0]!.emit("Runtime.bindingCalled", {
        name: "__scientBrowserActivity",
        payload: JSON.stringify(["keydown", 1, true, false]),
      });
      const answer = call("dialog", { accept: true });
      const unanswered = yield* answer.pipe(Effect.forkChild);
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a short window that shows the step still waits for the person; nothing marks waiting
      yield* Effect.sleep("150 millis");
      expect(unanswered.pollUnsafe()).toBeUndefined();
      yield* Fiber.interrupt(unanswered);
      now += 3_000;
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a stopped step sends nothing, so nothing marks that its wait is over
      yield* Effect.sleep("300 millis");
      expect(accept).not.toHaveBeenCalled();
      yield* answer;
      expect(accept).toHaveBeenCalledTimes(1);
    }),
  ).pipe(Effect.provide(layer)),
);
