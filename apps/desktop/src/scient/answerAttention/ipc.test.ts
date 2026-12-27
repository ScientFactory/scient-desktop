import * as Effect from "effect/Effect";
import { beforeEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";

const native = vi.hoisted(() => ({
  setBadgeCount: vi.fn(() => true),
  isSupported: vi.fn(() => true),
  createFromDataURL: vi.fn(),
  image: { isEmpty: vi.fn(() => false) },
  listeners: new Map<string, () => void>(),
  getFocusedWindow: vi.fn(() => null as object | null),
  window: {
    webContents: { id: 7, send: vi.fn(), isDestroyed: () => false },
    isDestroyed: vi.fn(() => false),
    setOverlayIcon: vi.fn(),
  },
}));
vi.mock("electron", () => ({
  app: {
    setBadgeCount: native.setBadgeCount,
    on: (event: string, listener: () => void) => native.listeners.set(event, listener),
    removeListener: (event: string) => native.listeners.delete(event),
  },
  BrowserWindow: {
    getAllWindows: () => [native.window],
    getFocusedWindow: native.getFocusedWindow,
  },
  Notification: { isSupported: native.isSupported },
  nativeImage: { createFromDataURL: native.createFromDataURL },
}));

import * as ElectronApp from "../../electron/ElectronApp.ts";
import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../../ipc/DesktopIpc.ts";
import { installUnreadAnswerBadge } from "./ipc.ts";

const window = native.window as unknown as Electron.BrowserWindow;

beforeEach(() => {
  vi.clearAllMocks();
  native.setBadgeCount.mockReturnValue(true);
  native.window.isDestroyed.mockReturnValue(false);
  native.getFocusedWindow.mockReturnValue(null);
  native.image.isEmpty.mockReturnValue(false);
  native.createFromDataURL.mockReturnValue(native.image);
  native.listeners.clear();
});

/** Runs `test` with the badge installed on macOS, then checks everything is removed. */
const installed = (
  test: (
    handler: (channel: string, payload: unknown, sender?: number) => Promise<unknown>,
  ) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* installUnreadAnswerBadge();
        yield* test((channel, payload, sender = 7) =>
          Promise.resolve(handlers.get(channel)!({ sender: { id: sender } }, payload)),
        );
      }),
    ).pipe(
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(ElectronWindow, {
        main: Effect.succeedSome(window),
        appWindows: Effect.succeed([window]),
      } as unknown as ElectronWindow["Service"]),
      Effect.provide([
        ElectronApp.layer,
        DesktopIpc.layerTest({
          handle: (channel, handler) => {
            handlers.set(channel, handler);
          },
          removeHandler: (channel) => {
            handlers.delete(channel);
          },
          on: vi.fn(),
          removeAllListeners: vi.fn(),
        }),
      ]),
    );
    expect(native.listeners.size).toBe(0);
    expect(handlers.size).toBe(0);
  });

it.effect("accepts only valid badges from the main renderer", () =>
  installed((invoke) =>
    Effect.gen(function* () {
      const set = (badge: unknown, sender?: number) =>
        Effect.promise(() => invoke("scient:answer-attention:set-badge", badge, sender));
      for (const invalid of [
        { count: -1, image: null },
        { count: 1.5, image: null },
        { count: Infinity, image: null },
        { count: "3", image: null },
        { count: 1_000_001, image: null },
        { count: 1, image: "https://example.com/icon.png" },
        { count: 1, image: `data:image/png;base64,${"a".repeat(16_384)}` },
      ]) {
        yield* Effect.promise(() =>
          expect(invoke("scient:answer-attention:set-badge", invalid)).rejects.toBeDefined(),
        );
      }
      expect(yield* set({ count: 5, image: null }, 99)).toBe(false);
      expect(native.setBadgeCount).not.toHaveBeenCalled();
      expect(yield* set({ count: 2, image: null })).toBe(true);
      expect(native.setBadgeCount).toHaveBeenLastCalledWith(2);
    }),
  ),
);
