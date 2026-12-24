import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { announceQuitTo } from "./announceQuit.ts";

const announce = (...pages: ReadonlyArray<(code: string) => Promise<unknown>>) =>
  Effect.forkChild(
    announceQuitTo(pages.map((executeJavaScript) => ({ webContents: { executeJavaScript } }))),
  );

describe("announceQuitTo", () => {
  it.effect("waits until every page has heard, but for one that fails or hangs", () =>
    Effect.gen(function* () {
      const heard: string[] = [];
      const answer = Promise.withResolvers<void>();
      const hears = (name: string, until?: Promise<unknown>) => async (code: string) => {
        const page = new EventTarget();
        page.addEventListener("scient:quit", () => heard.push(name));
        new Function("dispatchEvent", code)(page.dispatchEvent.bind(page));
        await until;
      };
      const announcing = yield* announce(
        () => Promise.reject(new Error("The page is gone.")),
        hears("first", answer.promise),
        hears("second"),
      );
      yield* Effect.yieldNow;
      assert.deepEqual(heard, ["first", "second"]);
      assert.isUndefined(announcing.pollUnsafe());
      answer.resolve();
      yield* Fiber.join(announcing);

      const stuck = yield* announce(() => new Promise(() => {}), hears("third"));
      yield* TestClock.adjust("500 millis");
      yield* Fiber.join(stuck);
      assert.deepEqual(heard, ["first", "second", "third"]);
    }),
  );
});
