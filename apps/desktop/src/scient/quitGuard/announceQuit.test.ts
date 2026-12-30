import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { announceQuit } from "./announceQuit.ts";

const announce = (...windows: ReadonlyArray<object>) =>
  announceQuit.pipe(
    // Only the app windows can be asked for: any other use of it fails.
    Effect.provideService(ElectronWindow, {
      appWindows: Effect.succeed(windows),
    } as unknown as ElectronWindow["Service"]),
    Effect.forkChild,
  );
const showing = (executeJavaScript: (code: string) => Promise<unknown>) => ({
  webContents: { executeJavaScript },
});
const destroyed = {
  get webContents(): never {
    throw new TypeError("Object has been destroyed");
  },
};

describe("announceQuit", () => {
  it.effect(
    "waits until every app window has heard, but for one that is gone, fails or hangs",
    () =>
      Effect.gen(function* () {
        const heard: string[] = [];
        const answer = Promise.withResolvers<void>();
        const hears = (name: string, until?: Promise<unknown>) =>
          showing(async (code) => {
            const page = new EventTarget();
            page.addEventListener("scient:quit", () => heard.push(name));
            new Function("dispatchEvent", code)(page.dispatchEvent.bind(page));
            await until;
          });
        const announcing = yield* announce(
          destroyed,
          showing(() => Promise.reject(new Error("The page is gone."))),
          hears("first", answer.promise),
          hears("second"),
        );
        yield* Effect.yieldNow;
        assert.deepEqual(heard, ["first", "second"]);
        assert.isUndefined(announcing.pollUnsafe());
        answer.resolve();
        yield* Fiber.join(announcing);

        const stuck = yield* announce(
          showing(() => new Promise(() => {})),
          hears("third"),
        );
        yield* TestClock.adjust("500 millis");
        yield* Fiber.join(stuck);
        assert.deepEqual(heard, ["first", "second", "third"]);
      }),
  );
});
