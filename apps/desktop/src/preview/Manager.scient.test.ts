import { it as effectIt } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeEvents from "node:events";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import type {
  DesktopPreviewAnnotationVoiceEvent,
  DesktopPreviewSignInBlockedEvent as PreviewManagerSignInBlocked,
} from "@t3tools/contracts/ipc";
import { describe, expect, vi } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import { PREVIEW_ANNOTATION_VOICE_EVENT_CHANNEL } from "../ipc/channels.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as BrowserDownloads from "../scient/browser/BrowserDownloads.ts";
import * as BrowserSession from "./BrowserSession.ts";
import * as DesktopBrowserHost from "./DesktopBrowserHost.ts";
import { ANNOTATION_VOICE_EVENT_CHANNEL, START_PICK_CHANNEL } from "./GuestProtocol.ts";
import * as PreviewManager from "./Manager.ts";
import * as PreviewPasskeys from "./Passkeys.ts";

const { browserWindowConstructor, fromId } = vi.hoisted(() => ({
  browserWindowConstructor: vi.fn(),
  fromId: vi.fn<(_id?: number) => Electron.WebContents | null>((_id?: number) => null),
}));

vi.mock("electron", () => ({
  BrowserWindow: browserWindowConstructor,
  session: { fromPartition: vi.fn() },
  webContents: { fromId, getFocusedWebContents: vi.fn(() => null) },
}));

const managerLayer = PreviewManager.layer.pipe(
  Layer.provideMerge(
    Layer.succeed(DesktopRendererHistory.DesktopRendererHistory, {
      register: () => Effect.void,
      recordMetrics: () => Effect.void,
      mainRendererGone: Stream.empty,
      shutdown: Effect.void,
    }),
  ),
  Layer.provideMerge(DesktopBrowserHost.layer),
  Layer.provideMerge(
    Layer.succeed(BrowserDownloads.BrowserDownloads, {
      follow: () => {},
    } as unknown as BrowserDownloads.BrowserDownloads["Service"]),
  ),
  Layer.provideMerge(
    Layer.succeed(
      BrowserSession.BrowserSession,
      BrowserSession.BrowserSession.of({
        getPartition: () => Effect.succeed("persist:scient-next-preview-test"),
        isPartition: (partition) => partition.startsWith("persist:scient-next-preview-"),
        getSession: () => Effect.succeed({ on: vi.fn() } as unknown as Electron.Session),
        clearCookies: () => Effect.void,
        cookiesCleared: () => Effect.void,
        clearCache: () => Effect.void,
      }),
    ),
  ),
  Layer.provideMerge(Layer.mock(ElectronDialog.ElectronDialog)({})),
  Layer.provideMerge(
    Layer.mock(PreviewPasskeys.PreviewPasskeys)({
      bridgeEnabled: false,
      installSessionHandlers: () => {},
      attachGuest: () => () => {},
    }),
  ),
  Layer.provideMerge(
    Layer.succeed(
      DesktopEnvironment.DesktopEnvironment,
      DesktopEnvironment.DesktopEnvironment.of({
        browserArtifactsDir: "/tmp/t3/dev/browser-artifacts",
        dirname: "/tmp/t3/desktop",
        path: { join: (...parts: ReadonlyArray<string>) => parts.join("/") },
      } as DesktopEnvironment.DesktopEnvironment["Service"]),
    ),
  ),
  Layer.provideMerge(FileSystem.layerNoop({})),
  Layer.provideMerge(Path.layer),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provideMerge(Layer.succeed(HostProcess.Platform, "darwin")),
);

const withManager = <A>(
  use: (
    manager: PreviewManager.PreviewManager["Service"],
  ) => Effect.Effect<A, PreviewManager.PreviewManagerError, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const manager = yield* PreviewManager.PreviewManager;
    return yield* use(manager);
  }).pipe(Effect.provide(managerLayer), Effect.scoped);

type DisplayMediaHandler = (
  request: { readonly frame: { readonly frameTreeNodeId: number } | null },
  callback: (streams: { video?: unknown }) => void,
) => void;

const makeHostWebContents = (id: number) => {
  let handler: DisplayMediaHandler | undefined;
  return {
    id,
    mainFrame: { frameTreeNodeId: id },
    executeJavaScript: vi.fn(async () => true),
    isDestroyed: () => false,
    send: vi.fn<(channel: string, ...args: unknown[]) => void>(),
    setBackgroundThrottling: vi.fn<(enabled: boolean) => void>(),
    session: {
      setDisplayMediaRequestHandler: vi.fn((next: DisplayMediaHandler) => {
        handler = next;
      }),
    },
    grantPendingRecording: () => handler?.({ frame: { frameTreeNodeId: id } }, () => {}),
  };
};

const makeAppWindow = (id: number) => {
  const webContents = makeHostWebContents(id);
  let destroyed = false;
  let closedListener: (() => void) | undefined;
  const window = {
    isDestroyed: () => destroyed,
    once: (event: string, listener: () => void) => {
      if (event === "closed") closedListener = listener;
    },
    webContents,
  };
  return {
    webContents,
    window: window as unknown as Electron.BrowserWindow,
    close: () => {
      destroyed = true;
      closedListener?.();
    },
  };
};

const makeGuest = (id: number, hostWebContents: unknown) => {
  let markRestored!: () => void;
  const restored = new Promise<void>((resolve) => {
    markRestored = resolve;
  });
  const guest = {
    id,
    mainFrame: { routingId: id },
    hostWebContents,
    executeJavaScript: vi.fn(async () => ({ width: 1280, height: 720 })),
    isDestroyed: () => false,
    getType: () => "webview",
    getURL: () => "https://example.com",
    getTitle: () => "Example",
    isLoadingMainFrame: () => false,
    getZoomFactor: () => 1,
    setZoomFactor: vi.fn(),
    setAudioMuted: vi.fn(),
    setBackgroundThrottling: vi.fn((enabled: boolean) => {
      if (enabled) markRestored();
    }),
    isCurrentlyAudible: () => false,
    on: vi.fn(),
    off: vi.fn(),
    ipc: { on: vi.fn(), off: vi.fn() },
    send: vi.fn(),
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    setIgnoreMenuShortcuts: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    debugger: {
      isAttached: () => false,
      attach: vi.fn(),
      sendCommand: vi.fn(async () => undefined),
      on: vi.fn(),
      off: vi.fn(),
    },
    capturePage: vi.fn(async () => ({
      toJPEG: () => Buffer.from("frame"),
      getSize: () => ({ width: 1280, height: 720 }),
    })),
  };
  return { guest: guest as unknown as Electron.WebContents, restored };
};

describe("PreviewManager with several app windows", () => {
  effectIt.effect("accepts guests hosted by any registered app window", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        const first = makeAppWindow(7);
        const second = makeAppWindow(8);
        const guests = new Map([
          [41, makeGuest(41, first.webContents).guest],
          [42, makeGuest(42, second.webContents).guest],
          [43, makeGuest(43, makeHostWebContents(9)).guest],
        ]);
        fromId.mockImplementation((id) => (id === undefined ? null : (guests.get(id) ?? null)));
        yield* manager.setMainWindow(first.window);
        yield* manager.setMainWindow(second.window);
        yield* manager.setMainWindow(first.window);

        yield* manager.createTab("tab_first");
        yield* manager.createTab("tab_second");
        yield* manager.createTab("tab_foreign");
        yield* manager.registerWebview("tab_first", 41);
        yield* manager.registerWebview("tab_second", 42);
        const foreign = yield* Effect.exit(manager.registerWebview("tab_foreign", 43));
        expect(Exit.isFailure(foreign)).toBe(true);
        if (Exit.isFailure(foreign)) {
          expect(Option.getOrThrow(Cause.findErrorOption(foreign.cause))).toMatchObject({
            _tag: "PreviewWebContentsNotFoundError",
            tabId: "tab_foreign",
          });
        }
      }),
    ),
  );

  effectIt.effect(
    "sends an annotation's voice events to the window that shows it, though another window opened since",
    () =>
      withManager((manager) =>
        Effect.gen(function* () {
          const first = makeAppWindow(7);
          const second = makeAppWindow(8);
          const ipc = new NodeEvents.EventEmitter();
          const started = yield* Deferred.make<void>();
          const guest = Object.assign(makeGuest(41, first.webContents).guest, {
            ipc,
            once: vi.fn(),
            isFocused: () => true,
            send: (channel: string) => {
              if (channel === START_PICK_CHANNEL) Deferred.doneUnsafe(started, Effect.void);
            },
          });
          fromId.mockImplementation((id) => (id === 41 ? guest : null));
          yield* manager.setMainWindow(first.window);
          yield* manager.createTab("tab_1");
          yield* manager.registerWebview("tab_1", 41);
          yield* manager
            .pickElement("tab_1", { sessionId: "voice_1", shortcuts: [] })
            .pipe(Effect.forkChild);
          yield* Deferred.await(started);
          // Window B opens while window A's annotation is listening.
          yield* manager.setMainWindow(second.window);

          const stop: DesktopPreviewAnnotationVoiceEvent = {
            sessionId: "voice_1",
            text: "",
            cursor: 0,
            action: "stop",
          };
          ipc.emit(ANNOTATION_VOICE_EVENT_CHANNEL, {}, stop);
          yield* Effect.yieldNow;
          expect(first.webContents.send).toHaveBeenCalledWith(
            PREVIEW_ANNOTATION_VOICE_EVENT_CHANNEL,
            "tab_1",
            stop,
          );
          expect(second.webContents.send).not.toHaveBeenCalled();

          // Closing window B leaves window A's annotation working.
          second.close();
          first.webContents.send.mockClear();
          const cancel = { ...stop, action: "cancel" as const };
          ipc.emit(ANNOTATION_VOICE_EVENT_CHANNEL, {}, cancel);
          yield* Effect.yieldNow;
          expect(first.webContents.send).toHaveBeenCalledWith(
            PREVIEW_ANNOTATION_VOICE_EVENT_CHANNEL,
            "tab_1",
            cancel,
          );
          expect(second.webContents.send).not.toHaveBeenCalled();
        }),
      ),
  );
});

/** A guest whose listeners the test can fire, showing `page` with `history` before it. */
const makeListeningGuest = (
  id: number,
  hostWebContents: unknown,
  history: ReadonlyArray<string>,
) => {
  const listeners = new Map<string, Array<(...args: never[]) => void>>();
  const { guest } = makeGuest(id, hostWebContents);
  Object.assign(guest, {
    on: (event: string, listener: (...args: never[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    getURL: () => history.at(-1),
    navigationHistory: {
      canGoBack: () => false,
      canGoForward: () => false,
      getAllEntries: () => history.map((url) => ({ url })),
      getActiveIndex: () => history.length - 1,
    },
  });
  const emit = (event: string, ...args: unknown[]) => {
    for (const listener of listeners.get(event) ?? [])
      (listener as (...a: unknown[]) => void)(...args);
  };
  return { guest, emit };
};

describe("PreviewManager and Google's sign-in", () => {
  const SITE = "https://www.overleaf.com/login?next=/project";
  const OAUTH = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=secret";
  const IDENTIFIER = "https://accounts.google.com/v3/signin/identifier";
  const REJECTED = "https://accounts.google.com/v3/signin/rejected";

  effectIt.effect(
    "lets Google's sign-in load, then explains its refusal and restarts at the site",
    () =>
      withManager((manager) =>
        Effect.gen(function* () {
          const window = makeAppWindow(7);
          const { guest, emit } = makeListeningGuest(41, window.webContents, [SITE]);
          fromId.mockImplementation((id) => (id === 41 ? guest : null));
          const blocked = yield* Queue.unbounded<PreviewManagerSignInBlocked>();
          const failures = yield* Queue.unbounded<string>();
          yield* manager.subscribeSignInBlocked((event) => Queue.offer(blocked, event));
          yield* manager.subscribeStateChanges((_tabId, state) =>
            state.navStatus.kind === "LoadFailed"
              ? Queue.offer(failures, state.navStatus.description)
              : Effect.void,
          );
          yield* manager.setMainWindow(window.window);
          yield* manager.createTab("tab_1");
          yield* manager.registerWebview("tab_1", 41);

          // The site's OAuth page goes on to Google's sign-in, which loads for Google to decide.
          emit("did-start-navigation", { url: OAUTH, isMainFrame: true, isSameDocument: false });
          emit("did-redirect-navigation", { url: IDENTIFIER, isMainFrame: true });
          emit("did-navigate", {}, IDENTIFIER, 200, "OK");
          emit("did-frame-navigate", {}, IDENTIFIER, 200, "OK", false, 1, 2);
          expect(yield* Queue.size(blocked)).toBe(0);

          // Google refuses: explained, restarting at the site the sign-in came from.
          emit("did-start-navigation", { url: REJECTED, isMainFrame: true, isSameDocument: false });
          emit("did-navigate", {}, REJECTED, 200, "OK");
          expect(yield* Queue.take(blocked)).toEqual({
            tabId: "tab_1",
            page: "rejected",
            context: "tab",
            restartUrl: "https://www.overleaf.com/",
            pageUrl: REJECTED,
          });

          // A failed load keeps Chromium's own description and reports nothing.
          emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", OAUTH, true);
          expect(yield* Queue.take(failures)).toBe("ERR_NAME_NOT_RESOLVED");
          expect(yield* Queue.size(blocked)).toBe(0);

          // A frame Google refused is explained over the page holding it.
          emit("did-frame-navigate", {}, REJECTED, 200, "OK", false, 1, 2);
          expect(yield* Queue.take(blocked)).toEqual(
            expect.objectContaining({ page: "rejected", context: "frame", pageUrl: SITE }),
          );
        }),
      ),
  );
});
