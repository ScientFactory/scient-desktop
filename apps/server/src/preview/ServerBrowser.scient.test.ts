import {
  ArtifactProducerId,
  ProducingOperationId,
  LogicalDocumentKey,
} from "@scientfactory/document-artifacts";
import { HUJI_TRIAL_THREAD } from "../scient/accounts/hujiTrial.ts";
import * as NodeEvents from "node:events";
import * as NodeVM from "node:vm";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  EnvironmentId,
  PreviewTabId,
  ProviderInstanceId,
  ThreadId,
  type PreviewAutomationLoadError,
  type PreviewAutomationOperation,
  type PreviewAutomationSnapshot,
  type PreviewAutomationStatus,
  type PreviewEvent,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { beforeEach, expect, vi } from "vite-plus/test";

import {
  makeGeneratedDocumentStore,
  minimalPdf,
} from "../scient/documentExport/DocumentExportTestUtils.ts";
import * as ServerConfig from "../config.ts";
import { AccountsService } from "../scient/accounts/AccountsService.ts";
import { makeHarness } from "../scient/accounts/Accounts.testkit.ts";
import { findProfiles } from "../scient/accounts/agent/findProfiles.ts";
import { personRunSession } from "../scient/accounts/agent/browserOperations.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Broker from "../mcp/PreviewAutomationBroker.ts";
import * as DesktopChannel from "./DesktopBrowserChannel.ts";
import * as Manager from "./Manager.ts";
import * as PreviewAgentActivity from "./PreviewAgentActivity.ts";
import * as ServerBrowser from "./ServerBrowser.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";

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
    waitForFunction: vi.fn(async () => {}),
    pdf: vi.fn(async () => Buffer.from(minimalPdf("live-server-page"))),
    evaluate: vi.fn(async (_expression?: unknown): Promise<unknown> => ({
      url,
      title: "test page",
      loading: false,
      visibleText: "delete",
    })),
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
    get available() {
      return serverProfiles === undefined;
    },
    awaitAttached: (key) => Effect.sync(() => desktopRenders(key.tabId)),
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
    endpoint: (key) =>
      Effect.acquireRelease(Effect.succeed(`ws://desktop/${key.tabId}`), () =>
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
        const grant = context.grantPermissions;
        context.grantPermissions = vi.fn(async (...args: Parameters<typeof grant>) => {
          quarantined.push("profile-work");
          return grant(...args);
        });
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
it.live("the agent that owns a tab still reads it while a person drives", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.control).toMatchObject({ owner: "human", ownedByCaller: true });
      const snapshot = yield* broker.invoke<PreviewAutomationSnapshot>({
        scope,
        tabId,
        operation: "snapshot",
        input: {},
      });
      expect(snapshot.accessibilityTree).toBeDefined();
      const acted = yield* broker
        .invoke<void>({ scope, tabId, operation: "evaluate", input: { expression: "act()" } })
        .pipe(Effect.flip);
      expect(acted).toMatchObject({ reason: "humanControl" });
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
