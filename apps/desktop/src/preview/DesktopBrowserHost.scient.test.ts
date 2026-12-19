import { describe, expect, it } from "@effect/vitest";
import { DesktopBrowserEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as NodeEvents from "node:events";

import * as DesktopBrowserHost from "./DesktopBrowserHost.ts";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(DesktopBrowserEvent));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const takeEvents = (host: DesktopBrowserHost.DesktopBrowserHost["Service"], count: number) =>
  host.events.pipe(
    Stream.take(count),
    Stream.runCollect,
    Effect.map((lines) => lines.map((line) => decodeEvent(new TextDecoder().decode(line)))),
  );

/** A pop-up window's page, whose window counts its closes. */
const makePopup = () => {
  let closes = 0;
  return {
    debuggee: {
      webContents: Object.assign(new NodeEvents.EventEmitter(), {
        isLoadingMainFrame: () => false,
        isDestroyed: () => false,
      }) as unknown as Electron.WebContents,
      debugger: Object.assign(new NodeEvents.EventEmitter(), {
        sendCommand: async () => ({}),
      }) as unknown as Electron.Debugger,
      close: () => {
        closes += 1;
      },
    },
    closes: () => closes,
  };
};

/** Lets offers made before any backend listened finish publishing to nobody. */
const settle = Effect.promise(() => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setImmediate(resolve);
  return promise;
});

const opener = { threadId: "thread-1", tabId: "tab-1" };
const popupTab = { threadId: "thread-1", tabId: "tab-2" };

describe("DesktopBrowserHost pop-ups", () => {
  it.effect("offers a page's pop-up, attaches it as the tab the server names, and closes it", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const popup = makePopup();
      const reader = yield* takeEvents(host, 2).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;

      host.offerPopup(opener, "https://accounts.example.test/consent", (key) =>
        host.attach(key, popup.debuggee),
      );
      yield* host.handleCommandLine(
        encodeJson({ type: "adoptPopup", ...popupTab, popupId: "popup-1" }),
      );

      expect(yield* Fiber.join(reader)).toEqual([
        {
          type: "popup",
          ...opener,
          popupId: "popup-1",
          url: "https://accounts.example.test/consent",
        },
        { type: "attached", ...popupTab },
      ]);
      yield* host.handleCommandLine(encodeJson({ type: "close", ...popupTab }));
      expect(popup.closes()).toBe(1);
    }),
  );

  it.effect("offers a waiting pop-up again to a new backend, but not one that closed", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const adopted: Array<string> = [];
      const withdraw = host.offerPopup(opener, "https://closed.example.test/", (key) => {
        adopted.push(key.tabId);
      });
      host.offerPopup(opener, "https://waiting.example.test/", () => {});
      withdraw();

      yield* host.handleCommandLine(
        encodeJson({ type: "adoptPopup", ...popupTab, popupId: "popup-1" }),
      );
      expect(adopted).toEqual([]);
      yield* settle;
      expect(yield* takeEvents(host, 1)).toEqual([
        { type: "popup", ...opener, popupId: "popup-2", url: "https://waiting.example.test/" },
      ]);
    }),
  );
});
