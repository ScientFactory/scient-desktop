import { assert, it } from "@effect/vitest";
import type { ProviderAdapterV2InternalEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import { makeChatImageCapture } from "./ChatImageKeeper.ts";

const event = (turnItem: object) =>
  ({
    type: "turn_item.updated",
    turnItem: { id: "item", threadId: "child-thread", startedAt: null, ...turnItem },
  }) as unknown as ProviderAdapterV2InternalEvent;

const setup = (owns: Parameters<typeof makeChatImageCapture>[2] = () => true) => {
  const kept: Array<{ threadId: string; path: string; returned?: unknown }> = [];
  const capture = makeChatImageCapture(
    {
      keep: ({ threadId, path, returned }) =>
        Effect.sync(() => {
          kept.push({ threadId, path, ...(returned ? { returned } : {}) });
          return path.includes("missing") ? undefined : `copy-${kept.length}`;
        }),
    },
    "/repo",
    owns,
  );
  return { kept, capture };
};
const chatImageIdOf = (stored: ProviderAdapterV2InternalEvent) =>
  stored.type === "turn_item.updated" && stored.turnItem.type === "dynamic_tool"
    ? stored.turnItem.chatImageId
    : undefined;

it.effect("copies an opened image once it is read, and keeps that first copy", () =>
  Effect.gen(function* () {
    const { kept, capture } = setup();
    const read = (status: string, extra: object = {}) =>
      event({ type: "dynamic_tool", viewedImagePath: "shots/a.png", status, ...extra });
    assert.isUndefined(chatImageIdOf(yield* capture(read("running"))));
    assert.lengthOf(kept, 0);
    const output = [{ type: "image", mimeType: "image/png", data: "iVBORw==" }];
    assert.equal(chatImageIdOf(yield* capture(read("completed", { output }))), "copy-1");
    assert.equal(chatImageIdOf(yield* capture(read("completed"))), "copy-1");
    assert.deepEqual(kept, [
      {
        threadId: "child-thread",
        path: "/repo/shots/a.png",
        returned: { bytes: Buffer.from("iVBORw==", "base64"), extension: ".png" },
      },
    ]);
  }),
);

it.effect("leaves the item as it was when there is nothing to copy", () =>
  Effect.gen(function* () {
    const { capture } = setup();
    for (const item of [
      { type: "dynamic_tool", viewedImagePath: "missing.png", status: "completed" },
      { type: "dynamic_tool", viewedImagePath: "a.png", status: "failed" },
      { type: "dynamic_tool", status: "completed" },
    ]) {
      const sent = event(item);
      assert.strictEqual(yield* capture(sent), sent);
    }
  }),
);

it.effect("copies a finished reply's local images, each once", () =>
  Effect.gen(function* () {
    const { kept, capture } = setup();
    const text =
      "![a](/tmp/a.png) ![b](figs/b.svg) ![a](/tmp/a.png) ![w](https://x.test/w.png) ![v](v.mp4)";
    const reply = (streaming: boolean) => event({ type: "assistant_message", text, streaming });
    yield* capture(reply(true));
    assert.lengthOf(kept, 0);
    const finished = reply(false);
    assert.strictEqual(yield* capture(finished), finished);
    assert.deepEqual(
      kept.map(({ path }) => path),
      ["/tmp/a.png", "/repo/figs/b.svg"],
    );
  }),
);

it.effect("copies nothing for an event another run stores, and shows it every event", () =>
  Effect.gen(function* () {
    const seen: string[] = [];
    const { kept, capture } = setup((sent) => {
      seen.push(sent.type);
      return false;
    });
    const look = event({ type: "dynamic_tool", viewedImagePath: "a.png", status: "completed" });
    assert.strictEqual(yield* capture(look), look);
    yield* capture({ type: "turn.terminal" } as unknown as ProviderAdapterV2InternalEvent);
    assert.lengthOf(kept, 0);
    assert.deepEqual(seen, ["turn_item.updated", "turn.terminal"]);
  }),
);

it.effect("holds a reply for two seconds at most, however many of its images are stuck", () =>
  Effect.gen(function* () {
    const capture = makeChatImageCapture({ keep: () => Effect.never }, "/repo", () => true);
    const text = Array.from({ length: 12 }, (_, index) => `![p](p${index}.png)`).join(" ");
    const reply = event({ type: "assistant_message", text, streaming: false });
    const captured = yield* Effect.forkChild(
      // The Markdown parser loads on first use, outside the test clock.
      Effect.promise(() => import("@t3tools/shared/markdownPipeline")).pipe(
        Effect.andThen(capture(reply)),
      ),
    );
    yield* Effect.promise(() => import("@t3tools/shared/markdownPipeline"));
    yield* Effect.yieldNow;
    yield* TestClock.adjust("2 seconds");
    assert.strictEqual(yield* Fiber.join(captured), reply);
  }),
);
