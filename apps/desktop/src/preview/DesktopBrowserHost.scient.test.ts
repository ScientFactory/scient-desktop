import { describe, expect, it } from "@effect/vitest";
import { DesktopBrowserEvent } from "@t3tools/contracts/desktopBrowser";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as NodeEvents from "node:events";
import { vi } from "vite-plus/test";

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
        getURL: () => "https://accounts.example.test/consent",
        isDestroyed: () => false,
      }) as unknown as Electron.WebContents,
      debugger: Object.assign(new NodeEvents.EventEmitter(), {
        sendCommand: async () => ({}),
      }) as unknown as Electron.Debugger,
    },
    close: () => {
      closes += 1;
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

it.effect("isolated windows attach only after the blank load and cannot attach after close", () =>
  Effect.gen(function* () {
    for (const closeFirst of [true, false]) {
      const loaded = Promise.withResolvers<boolean>();
      const { debuggee } = makePopup();
      const attach = vi.fn();
      const window = Object.assign(new NodeEvents.EventEmitter(), {
        webContents: Object.assign(debuggee.webContents, {
          debugger: Object.assign(debuggee.debugger, { attach }),
        }),
        destroy: vi.fn(() => {
          window.emit("closed");
        }),
      });
      const host = yield* DesktopBrowserHost.make.pipe(
        Effect.provideService(DesktopBrowserHost.OperationWindow, () => ({
          host: window as unknown as Electron.BrowserWindow,
          ready: loaded.promise,
        })),
      );
      yield* host.handleCommandLine(encodeJson({ type: "operation", ...popupTab }));
      const close = host.handleCommandLine(encodeJson({ type: "close", ...popupTab }));
      expect(attach).not.toHaveBeenCalled();
      if (closeFirst) yield* close;
      loaded.resolve(true);
      yield* settle;
      expect(attach).toHaveBeenCalledTimes(closeFirst ? 0 : 1);
      yield* close;
      expect(window.destroy).toHaveBeenCalledTimes(1);
    }
  }),
);

describe("DesktopBrowserHost pop-ups", () => {
  it.effect("offers a page's pop-up, attaches it as the tab the server names, and closes it", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const popup = makePopup();
      const reader = yield* takeEvents(host, 2).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;

      host.offerPopup(opener, "https://accounts.example.test/consent", {
        adopt: (key) => host.attach(key, popup.debuggee),
        close: popup.close,
      });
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
      const withdraw = host.offerPopup(opener, "https://closed.example.test/", {
        adopt: (key) => {
          adopted.push(key.tabId);
        },
        close: () => {},
      });
      host.offerPopup(opener, "https://waiting.example.test/", {
        adopt: () => {},
        close: () => {},
      });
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

  // The server closes a tab whose setup failed after it named it; its window goes with it.
  it.effect("closes a named pop-up's window before it attaches, and offers it no more", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const popup = makePopup();
      host.offerPopup(opener, "https://accounts.example.test/consent", {
        adopt: () => {},
        close: popup.close,
      });
      yield* host.handleCommandLine(
        encodeJson({ type: "adoptPopup", ...popupTab, popupId: "popup-1" }),
      );
      yield* host.handleCommandLine(encodeJson({ type: "close", ...popupTab }));
      expect(popup.closes()).toBe(1);
      // A new backend is not offered a pop-up already named for a tab.
      yield* settle;
      const reader = yield* takeEvents(host, 1).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      host.offerPopup(opener, "https://next.example.test/", { adopt: () => {}, close: () => {} });
      expect(yield* Fiber.join(reader)).toEqual([
        { type: "popup", ...opener, popupId: "popup-2", url: "https://next.example.test/" },
      ]);
    }),
  );
});

const Reply = Schema.Struct({
  id: Schema.optional(Schema.Number),
  result: Schema.optional(Schema.Struct({ data: Schema.optional(Schema.String) })),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
});
const decodeReply = Schema.decodeUnknownSync(Schema.fromJsonString(Reply));
const key = { threadId: "thread-1", tabId: "tab-1" };
type Host = DesktopBrowserHost.DesktopBrowserHost["Service"];
type Capture = NonNullable<DesktopBrowserHost.DesktopBrowserTabDebugger["capture"]>;

/** Commands the debugger answers at once; screenshots wait for `answerScreenshots`. */
const makeGuest = (capture?: Capture, options: { readonly deferFocus?: boolean } = {}) => {
  const received: Array<{ readonly method: string; readonly params: unknown }> = [];
  const screenshots: Array<() => void> = [];
  const focusChanges: Array<() => void> = [];
  let electronCaptures = 0;
  const debuggee = Object.assign(new NodeEvents.EventEmitter(), {
    sendCommand: (method: string, params?: Record<string, unknown>) => {
      const { promise, resolve } = Promise.withResolvers<unknown>();
      if (method === "Target.getTargetInfo") resolve({ targetInfo: { targetId: "GUEST" } });
      else if (method === "Emulation.setFocusEmulationEnabled") {
        if (options.deferFocus) focusChanges.push(() => resolve({}));
        else resolve({});
      } else {
        received.push({ method, params });
        if (method === "Page.captureScreenshot") screenshots.push(() => resolve({ data: "cdp" }));
        else resolve({});
      }
      return promise;
    },
  });
  const webContents = Object.assign(new NodeEvents.EventEmitter(), {
    capturePage: () => {
      electronCaptures += 1;
      return Promise.resolve({});
    },
    getURL: () => "http://localhost/",
    getTitle: () => "Page",
    getUserAgent: () => "Electron",
    isLoadingMainFrame: () => false,
    isDestroyed: () => false,
  }) as unknown as Electron.WebContents;
  return {
    tab: {
      webContents,
      debugger: debuggee as unknown as Electron.Debugger,
      ...(capture ? { capture } : {}),
    },
    webContents,
    methods: () => received.map((entry) => entry.method),
    received,
    answerScreenshots: () => screenshots.splice(0).forEach((answer) => answer()),
    /** Lets focus emulation changes the guest has not confirmed settle. */
    settleFocus: () => focusChanges.splice(0).forEach((settled) => settled()),
    /** Electron captures of the guest, prods included. */
    electronCaptures: () => electronCaptures,
  };
};

const makeHost = Effect.tap(DesktopBrowserHost.make, (host) =>
  Effect.sync(() => host.setCaptureDrawn(key, true)),
);

const send = (host: Host, id: number, method: string, params: Record<string, unknown> = {}) =>
  host.handleCommandLine(
    JSON.stringify({
      type: "cdp",
      ...key,
      message: JSON.stringify({ id, method, params, sessionId: "t3-preview-page" }),
    }),
  );

const turn = (host: Host, active: boolean) =>
  host.handleCommandLine(JSON.stringify({ type: "turn", threadId: key.threadId, active }));

/** The host's replies by id. Subscribe before sending: a new subscriber resets the relay. */
const watchReplies = (host: Host) =>
  Effect.gen(function* () {
    const replies = yield* Queue.unbounded<typeof Reply.Type>();
    yield* host.events.pipe(
      Stream.map((line) => decodeEvent(new TextDecoder().decode(line))),
      Stream.runForEach((event) => {
        if (event.type !== "cdp") return Effect.void;
        const reply = decodeReply(event.message);
        return reply.id === undefined ? Effect.void : Queue.offer(replies, reply);
      }),
      Effect.forkScoped,
    );
    yield* Effect.yieldNow;
    return replies;
  });

const watchPainting = (host: Host) =>
  Effect.gen(function* () {
    const painting: Array<boolean> = [];
    yield* host.painting.pipe(
      Stream.runForEach(({ active }) => Effect.sync(() => painting.push(active))),
      Effect.forkScoped,
    );
    yield* Effect.yieldNow;
    return painting;
  });

describe("DesktopBrowserHost in Scient", () => {
  it.effect("answers a screenshot of a tab nobody looks at from Electron's capture", () =>
    Effect.gen(function* () {
      const asked: Array<Record<string, unknown>> = [];
      let electron: { data: string } | null = { data: "electron" };
      const guest = makeGuest(async (params) => {
        asked.push(params);
        return electron;
      });
      const host = yield* makeHost;
      let windowShowing = true;
      host.attach(key, { ...guest.tab, windowShowing: () => windowShowing });
      const replies = yield* watchReplies(host);
      const painting = yield* watchPainting(host);
      const params = { format: "jpeg", quality: 50, clip: { x: 0, y: 0, width: 9, height: 9 } };

      yield* send(host, 1, "Page.captureScreenshot", params);
      expect((yield* Queue.take(replies)).result?.data).toBe("electron");
      expect(asked).toEqual([params]);
      expect(guest.methods()).not.toContain("Page.captureScreenshot");
      // The client drew the guest inside the window while it was captured.
      expect(painting).toEqual([true, false]);

      // A tab on screen paints at full rate, so CDP answers it.
      host.setShown(key, true);
      yield* send(host, 2, "Page.captureScreenshot");
      yield* settle;
      guest.answerScreenshots();
      expect((yield* Queue.take(replies)).result?.data).toBe("cdp");
      expect(asked).toHaveLength(1);

      // The panel shows it, but in a window that is hidden or minimized, which draws nothing.
      windowShowing = false;
      yield* send(host, 4, "Page.captureScreenshot");
      expect((yield* Queue.take(replies)).result?.data).toBe("electron");
      expect(asked).toHaveLength(2);
      windowShowing = true;

      // Without a frame from Electron, CDP takes over, and the guest stays drawn throughout.
      host.setShown(key, false);
      electron = null;
      painting.length = 0;
      yield* send(host, 3, "Page.captureScreenshot");
      yield* settle;
      expect(guest.methods().filter((method) => method === "Page.captureScreenshot")).toHaveLength(
        2,
      );
      guest.answerScreenshots();
      expect((yield* Queue.take(replies)).result?.data).toBe("cdp");
      expect(painting).toEqual([true, false]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a tab the agent uses drawn until its turn ends", () =>
    Effect.gen(function* () {
      const guest = makeGuest();
      const host = yield* makeHost;
      host.attach(key, guest.tab);
      const replies = yield* watchReplies(host);
      const painting = yield* watchPainting(host);

      // A turn's start can reach the desktop after its first command.
      yield* send(host, 1, "Runtime.evaluate", { expression: "1" });
      yield* Queue.take(replies);
      expect(painting).toEqual([]);
      yield* turn(host, true);
      expect(painting).toEqual([true]);

      // The model thinks between steps; the tab stays ready for the next screenshot or click.
      yield* TestClock.adjust("1 minute");
      yield* send(host, 2, "Page.captureScreenshot");
      yield* settle;
      guest.answerScreenshots();
      yield* Queue.take(replies);
      yield* TestClock.adjust("1 minute");
      expect(painting).toEqual([true]);

      yield* turn(host, false);
      expect(painting).toEqual([true, false]);
    }).pipe(Effect.scoped),
  );

  it.effect("holds the agent's input while the person uses the tab and sends it after", () =>
    Effect.gen(function* () {
      const guest = makeGuest();
      const host = yield* makeHost;
      host.attach(key, guest.tab);
      const replies = yield* watchReplies(host);
      const press = { type: "mousePressed", x: 5, y: 5, button: "left", clickCount: 1 };

      host.personInput(guest.webContents);
      yield* send(host, 1, "Input.dispatchMouseEvent", press);
      yield* settle;
      yield* TestClock.adjust("500 millis");
      // Each key or press of theirs keeps the tab theirs a little longer.
      host.personInput(guest.webContents);
      yield* TestClock.adjust("700 millis");
      yield* settle;
      expect(guest.methods()).not.toContain("Input.dispatchMouseEvent");

      yield* TestClock.adjust("100 millis");
      const reply = yield* Queue.take(replies);
      expect(reply).toMatchObject({ id: 1 });
      expect(reply.error).toBeUndefined();
      expect(guest.received.at(-1)).toEqual({ method: "Input.dispatchMouseEvent", params: press });

      // The guest reports the agent's own press too; that one is not the person's.
      host.personInput(guest.webContents);
      yield* send(host, 2, "Input.dispatchMouseEvent", press);
      expect(yield* Queue.take(replies)).toMatchObject({ id: 2 });

      // A release finishes a press already sent, so it is never held apart from it.
      yield* TestClock.adjust("1 second");
      host.personInput(guest.webContents);
      yield* send(host, 3, "Input.dispatchMouseEvent", { ...press, type: "mouseReleased" });
      expect(yield* Queue.take(replies)).toMatchObject({ id: 3 });
    }).pipe(Effect.scoped),
  );

  it.effect("drops input held through ten seconds of the person's use and says why", () =>
    Effect.gen(function* () {
      const guest = makeGuest();
      const host = yield* makeHost;
      host.attach(key, guest.tab);
      const replies = yield* watchReplies(host);

      host.personInput(guest.webContents);
      yield* send(host, 1, "Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 });
      yield* settle;
      for (let typed = 0; typed < 21; typed++) {
        yield* TestClock.adjust("500 millis");
        host.personInput(guest.webContents);
      }
      const reply = yield* Queue.take(replies);
      expect(reply.error?.message).toContain("The person used this tab for 10 seconds");
      expect(reply.error?.message).toContain("preview_snapshot");
      // Never sent late into a page the person may have changed.
      yield* TestClock.adjust("10 seconds");
      expect(guest.methods()).not.toContain("Input.dispatchMouseEvent");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "never sends held input after its action's deadline, the turn's end or a new page",
    () =>
      Effect.gen(function* () {
        const guest = makeGuest();
        const host = yield* makeHost;
        host.attach(key, guest.tab);
        const replies = yield* watchReplies(host);
        const drag = { type: "dragEnter", x: 1, y: 1, data: { items: [], dragOperationsMask: 1 } };
        const dragged = () =>
          guest.received.filter((entry) => entry.method === "Input.dispatchDragEvent");

        // The server's deadline: the action gives up at 2 s, while the person still types.
        yield* turn(host, true);
        host.personInput(guest.webContents);
        yield* send(host, 1, "Input.dispatchDragEvent", { ...drag, scientDeadline: 2_000 });
        yield* settle;
        for (let typed = 0; typed < 4; typed++) {
          yield* TestClock.adjust("500 millis");
          host.personInput(guest.webContents);
        }
        expect((yield* Queue.take(replies)).error?.message).toContain("ran out of time");

        // Stop, or the turn's end, drops what was held for the person.
        yield* send(host, 2, "Input.dispatchDragEvent", drag);
        yield* settle;
        yield* turn(host, false);
        yield* TestClock.adjust("1 second");
        expect((yield* Queue.take(replies)).error?.message).toContain("turn ended");

        // Input aimed at a page the person navigated away from never reaches the new one.
        yield* turn(host, true);
        host.personInput(guest.webContents);
        yield* send(host, 3, "Input.dispatchDragEvent", drag);
        yield* settle;
        (guest.webContents as unknown as NodeEvents.EventEmitter).emit("did-navigate");
        yield* TestClock.adjust("1 second");
        expect((yield* Queue.take(replies)).error?.message).toContain("preview changed");
        yield* TestClock.adjust("10 seconds");
        expect(dragged()).toEqual([]);

        // Delivered input never carries the deadline to Chromium, nor a script its acting mark.
        yield* send(host, 4, "Input.dispatchDragEvent", { ...drag, scientDeadline: 1e15 });
        expect(yield* Queue.take(replies)).toMatchObject({ id: 4 });
        expect(dragged()).toEqual([{ method: "Input.dispatchDragEvent", params: drag }]);
        yield* send(host, 5, "Runtime.evaluate", { expression: "1", scientActs: true });
        expect(yield* Queue.take(replies)).toMatchObject({ id: 5 });
        expect(guest.received.at(-1)).toEqual({
          method: "Runtime.evaluate",
          params: { expression: "1" },
        });
      }).pipe(Effect.scoped),
  );

  it.effect("refuses input that waited on focus past its turn's end or its action's deadline", () =>
    Effect.gen(function* () {
      const press = { type: "mousePressed", x: 1, y: 1, button: "left", clickCount: 1 };
      // Each tab's guest has not confirmed focus yet when the agent's first press arrives.
      const fresh = Effect.gen(function* () {
        const guest = makeGuest(undefined, { deferFocus: true });
        const host = yield* makeHost;
        host.attach(key, guest.tab);
        const replies = yield* watchReplies(host);
        yield* turn(host, true);
        return { guest, host, replies };
      });
      const pressed = (guest: ReturnType<typeof makeGuest>) =>
        guest.received.filter((entry) => entry.method === "Input.dispatchMouseEvent");

      // Nobody holds the tab, but the turn ends while the press waits on focus.
      const ended = yield* fresh;
      yield* send(ended.host, 1, "Input.dispatchMouseEvent", press);
      yield* settle;
      yield* turn(ended.host, false);
      ended.guest.settleFocus();
      expect((yield* Queue.take(ended.replies)).error?.message).toContain("turn ended");
      expect(pressed(ended.guest)).toEqual([]);

      // The same wait outlasting the action's deadline.
      const late = yield* fresh;
      yield* send(late.host, 2, "Input.dispatchMouseEvent", { ...press, scientDeadline: 100 });
      yield* settle;
      yield* TestClock.adjust("200 millis");
      late.guest.settleFocus();
      expect((yield* Queue.take(late.replies)).error?.message).toContain("ran out of time");

      // An action that already gave up when its input arrives sends nothing, held or not.
      yield* send(late.host, 3, "Input.dispatchMouseEvent", { ...press, scientDeadline: 100 });
      expect((yield* Queue.take(late.replies)).error?.message).toContain("ran out of time");
      expect(pressed(late.guest)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "retries Electron's capture of a cold guest and never strands the next one on CDP",
    () =>
      Effect.gen(function* () {
        // A guest that just started or changed process rejects, or has no frame, for a moment.
        let failures = 2;
        let stalls = false;
        const guest = makeGuest(async () => {
          if (stalls) return new Promise<never>(() => {});
          if (failures-- > 0) throw new Error("UnknownVizError");
          return { data: "electron" };
        });
        const host = yield* makeHost;
        host.attach(key, guest.tab);
        const replies = yield* watchReplies(host);

        yield* send(host, 1, "Page.captureScreenshot");
        yield* settle;
        yield* TestClock.adjust("1 second");
        expect((yield* Queue.take(replies)).result?.data).toBe("electron");

        // One that never yields a frame fails quickly instead of waiting on CDP, which a guest that
        // draws nothing never answers, so the next screenshot still gets its turn.
        stalls = true;
        yield* send(host, 2, "Page.captureScreenshot");
        yield* settle;
        yield* TestClock.adjust("5 seconds");
        expect((yield* Queue.take(replies)).error?.message).toContain(
          "not producing screenshot frames",
        );
        expect(guest.methods()).not.toContain("Page.captureScreenshot");
        stalls = false;
        yield* send(host, 3, "Page.captureScreenshot");
        expect((yield* Queue.take(replies)).result?.data).toBe("electron");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a cold guest's capture answers within the server's screenshot wait, draw included",
    () =>
      Effect.gen(function* () {
        // Nothing draws the guest and every Electron capture stalls.
        const guest = makeGuest(() => new Promise<never>(() => {}));
        const host = yield* makeHost;
        host.setCaptureDrawn(key, false);
        host.attach(key, guest.tab);
        const replies = yield* watchReplies(host);
        yield* send(host, 1, "Page.captureScreenshot");
        yield* settle;
        // The server gives a screenshot 3 s; the answer comes before then, with time to arrive.
        for (let waited = 0; waited < 2_600; waited += 100) {
          yield* TestClock.adjust("100 millis");
          yield* settle;
        }
        const reply = yield* Queue.poll(replies);
        expect(Option.getOrUndefined(reply)?.error?.message).toContain(
          "not producing screenshot frames",
        );
      }).pipe(Effect.scoped),
  );

  it.effect("a screenshot the agent's ended turn left queued is dropped, not drawn for", () =>
    Effect.gen(function* () {
      const guest = makeGuest(async () => null);
      const host = yield* makeHost;
      host.attach(key, guest.tab);
      const replies = yield* watchReplies(host);
      const painting = yield* watchPainting(host);
      yield* turn(host, true);
      yield* send(host, 1, "Page.captureScreenshot");
      yield* settle;
      yield* send(host, 2, "Page.captureScreenshot");
      yield* settle;
      yield* turn(host, false);
      expect(painting).toEqual([true, false]);

      // The first one's answer lets the queued one go, but nobody waits for it now.
      guest.answerScreenshots();
      expect((yield* Queue.take(replies)).id).toBe(1);
      expect((yield* Queue.take(replies)).error?.message).toContain("turn ended");
      expect(painting).toEqual([true, false]);
      expect(guest.methods().filter((method) => method === "Page.captureScreenshot")).toHaveLength(
        1,
      );

      // A screenshot asked for now draws while it is taken, and stops once it is answered.
      yield* send(host, 3, "Page.captureScreenshot");
      yield* settle;
      expect(painting).toEqual([true, false, true]);
      guest.answerScreenshots();
      expect((yield* Queue.take(replies)).id).toBe(3);
      expect(painting).toEqual([true, false, true, false]);
    }).pipe(Effect.scoped),
  );

  it.effect("stops drawing and prodding a tab whose turn ended on an unanswered capture", () =>
    Effect.gen(function* () {
      // Electron has no frame, so CDP takes over, and Chromium never answers it.
      const guest = makeGuest(async () => null);
      const host = yield* makeHost;
      host.attach(key, guest.tab);
      yield* watchReplies(host);
      const painting = yield* watchPainting(host);
      yield* turn(host, true);
      yield* send(host, 1, "Page.captureScreenshot");
      yield* settle;
      // A second one queues behind it.
      yield* send(host, 2, "Page.captureScreenshot");
      yield* settle;
      expect(painting).toEqual([true]);

      yield* turn(host, false);
      expect(painting).toEqual([true, false]);
      const prods = guest.electronCaptures();
      yield* TestClock.adjust("1 minute");
      expect(guest.electronCaptures()).toBe(prods);
      expect(painting).toEqual([true, false]);
    }).pipe(Effect.scoped),
  );
});
