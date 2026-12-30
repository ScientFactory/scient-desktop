import { ActivationWindow } from "../../scient/multiWindow/appWindows.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import { assert, describe, it } from "@effect/vitest";
import * as NodeEvents from "node:events";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";
import type * as Electron from "electron";

const { focusedWebContents, ownerWindow } = vi.hoisted(() => ({
  focusedWebContents: vi.fn(),
  ownerWindow: vi.fn(),
}));
vi.mock("electron", () => ({
  webContents: { getFocusedWebContents: focusedWebContents },
  BrowserWindow: { fromWebContents: ownerWindow },
}));

import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { pasteAsText, reloadMainWindow, revealWindow } from "./window.ts";

describe("reloadMainWindow", () => {
  it.effect("reloads only the requesting main renderer, with the selected cache policy", () => {
    const reload = vi.fn();
    const reloadIgnoringCache = vi.fn();
    const contents = Object.assign(new NodeEvents.EventEmitter(), {
      id: 42,
      isDestroyed: () => false,
      reload,
      reloadIgnoringCache,
      send: vi.fn(),
    });
    const window = {
      webContents: contents,
      isDestroyed: () => false,
    } as unknown as Electron.BrowserWindow;
    return Effect.gen(function* () {
      assert.isFalse(yield* reloadMainWindow.handler(true, { sender: { id: 99 } }));
      assert.equal(reload.mock.calls.length, 0);
      assert.equal(reloadIgnoringCache.mock.calls.length, 0);

      assert.isTrue(yield* reloadMainWindow.handler(false, { sender: { id: 42 } }));
      assert.equal(reload.mock.calls.length, 1);
      contents.emit("did-finish-load");
      assert.equal(contents.listenerCount("will-prevent-unload"), 0);
      assert.isTrue(yield* reloadMainWindow.handler(true, { sender: { id: 42 } }));
      assert.equal(reloadIgnoringCache.mock.calls.length, 1);
      contents.emit("did-start-navigation");
      contents.emit("will-prevent-unload");
      assert.deepEqual(contents.send.mock.calls, [["desktop:reload-blocked"]]);
      assert.equal(contents.listenerCount("will-prevent-unload"), 0);
    }).pipe(
      Effect.provide(
        Layer.mock(ElectronWindow.ElectronWindow)({
          main: Effect.succeedSome(window),
          appWindows: Effect.succeed([window]),
        }),
      ),
    );
  });
});

// regression: bb86c24139 fix(desktop): raise the window when a thread notification is clicked (#12567)
describe("revealWindow", () => {
  it.effect("activates only the app window that asked, even after focus moves", () => {
    const window = {
      webContents: { id: 42, isDestroyed: () => false },
    } as unknown as Electron.BrowserWindow;
    const other = {
      webContents: { id: 43, isDestroyed: () => false },
    } as unknown as Electron.BrowserWindow;
    const reveal = vi.fn();
    return Effect.gen(function* () {
      yield* revealWindow.handler(undefined, { sender: { id: 99 } });
      assert.equal(reveal.mock.calls.length, 0);
      yield* revealWindow.handler(undefined, { sender: { id: 42 } });
      assert.deepEqual(reveal.mock.calls, [[window]]);
    }).pipe(
      Effect.provide([
        Layer.mock(ElectronWindow.ElectronWindow)({
          main: Effect.succeedSome(other),
          appWindows: Effect.succeed([other, window]),
        }),
        Layer.mock(DesktopWindow.DesktopWindow)({
          activate: Effect.gen(function* () {
            reveal(yield* ActivationWindow);
          }),
        }),
      ]),
    );
  });
});

describe("pasteAsText", () => {
  // regression: 68c2277f50 feat(composer): fold large pastes into text attachments (#11442)
  it.effect(
    "pastes into the focused guest only after the main renderer acknowledges the menu action",
    () => {
      const paste = vi.fn();
      const mainPaste = vi.fn();
      const window = {
        webContents: { id: 42, paste: mainPaste, isDestroyed: () => false },
        isDestroyed: () => false,
      } as unknown as Electron.BrowserWindow;
      focusedWebContents.mockReturnValue({ paste, isDestroyed: () => false });
      ownerWindow.mockReturnValue(window);

      return Effect.gen(function* () {
        yield* pasteAsText.handler(undefined, { sender: { id: 42 } });
        assert.equal(paste.mock.calls.length, 1);
        assert.equal(mainPaste.mock.calls.length, 0);

        yield* pasteAsText.handler(undefined, { sender: { id: 99 } });
        assert.equal(paste.mock.calls.length, 1);
        ownerWindow.mockReturnValue({}); // A focused PiP/other BrowserWindow.
        yield* pasteAsText.handler(undefined, { sender: { id: 42 } });
        assert.equal(paste.mock.calls.length, 1);
        ownerWindow.mockReturnValue(null); // Detached contents.
        yield* pasteAsText.handler(undefined, { sender: { id: 42 } });
        assert.equal(paste.mock.calls.length, 1);
        ownerWindow.mockReturnValue(window);
        focusedWebContents.mockReturnValue({ paste, isDestroyed: () => true });
        yield* pasteAsText.handler(undefined, { sender: { id: 42 } });
        assert.equal(paste.mock.calls.length, 1);
        focusedWebContents.mockReturnValue(null);
        yield* pasteAsText.handler(undefined, { sender: { id: 42 } });
        assert.equal(paste.mock.calls.length, 1);
      }).pipe(
        Effect.provide(
          Layer.merge(
            Layer.mock(DesktopWindow.DesktopWindow)({
              threadPopout: () => Effect.die("unexpected popout"),
            }),
            Layer.mock(ElectronWindow.ElectronWindow)({
              main: Effect.succeedSome(window),
              appWindows: Effect.succeed([window]),
            }),
          ),
        ),
      );
    },
  );
});
