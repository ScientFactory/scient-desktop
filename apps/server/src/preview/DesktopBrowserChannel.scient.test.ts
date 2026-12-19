import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type { CDPSession, Page } from "playwright-core";

import { BrowserActivity, PERSON_SESSION_METHOD } from "../scient/browser/BrowserActivity.ts";
import { HumanControl } from "../scient/browser/HumanControl.ts";
import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";
import { SessionControl } from "./SessionControl.ts";

const key = { threadId: "thread-1", tabId: "tab-1" };

/** A relay connection as Playwright opens one: frames out, replies back, in order. */
const connect = (url: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const socket = new WebSocket(url);
      const replies: string[] = [];
      socket.addEventListener("message", (event) => replies.push(String(event.data)));
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      socket.addEventListener("open", () => resolve());
      socket.addEventListener("error", () => reject(new Error("The relay refused the socket.")));
      await promise;
      return { socket, replies };
    }),
    ({ socket }) => Effect.sync(() => socket.close()),
  );

it.live("a person's streamed click goes through the desktop relay while they hold the button", () =>
  Effect.gen(function* () {
    const input = yield* Queue.unbounded<Uint8Array>();
    const written = yield* Queue.unbounded<string>();
    const channel = yield* DesktopBrowserChannel.makeFromInput(Stream.fromQueue(input), (line) =>
      Queue.offer(written, line).pipe(Effect.asVoid),
    );
    yield* Queue.offer(
      input,
      new TextEncoder().encode(`${JSON.stringify({ type: "attached", ...key })}\n`),
    );
    yield* channel.awaitAttached(key, "5 seconds");

    const human = new HumanControl(new SessionControl("owner"));
    const activity = new BrowserActivity();
    const signal = yield* Effect.abortSignal;
    const cdp = { on: () => ({ off: () => {} }), send: async () => undefined };
    const page = { frames: () => [], on: () => {}, off: () => {} };
    yield* Effect.promise(() =>
      activity.watch(page as unknown as Page, cdp as unknown as CDPSession, human, signal),
    );
    const { socket, replies } = yield* connect(yield* channel.endpoint(key, activity));

    // The viewer's own session says so first; the relay answers it without the desktop.
    socket.send(JSON.stringify({ id: 1, sessionId: "viewer", method: PERSON_SESSION_METHOD }));
    // Their press marks them busy before it is dispatched, and holds until their release.
    human.input({ pressed: true });
    const mouse = (id: number, type: string) =>
      socket.send(
        JSON.stringify({
          id,
          sessionId: "viewer",
          method: "Input.dispatchMouseEvent",
          params: { type, x: 5, y: 5, button: "left", clickCount: 1 },
        }),
      );
    mouse(2, "mousePressed");
    mouse(3, "mouseReleased");

    const sent = [yield* Queue.take(written), yield* Queue.take(written)].map(
      (line) => JSON.parse(JSON.parse(line).message) as { id: number; params: { type: string } },
    );
    expect(sent.map(({ id, params }) => [id, params.type])).toEqual([
      [2, "mousePressed"],
      [3, "mouseReleased"],
    ]);
    expect(JSON.parse(replies[0]!)).toEqual({ id: 1, sessionId: "viewer", result: {} });
  }).pipe(Effect.scoped, Effect.timeout("5 seconds")),
);
