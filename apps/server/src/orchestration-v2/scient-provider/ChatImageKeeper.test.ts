import { assert, it } from "@effect/vitest";
import type { ProviderAdapterV2InternalEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

import { makeChatImageCapture } from "./ChatImageKeeper.ts";

const event = (turnItem: object) =>
  ({
    type: "turn_item.updated",
    turnItem: { id: "item", threadId: "child-thread", ...turnItem },
  }) as unknown as ProviderAdapterV2InternalEvent;

const setup = () => {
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
