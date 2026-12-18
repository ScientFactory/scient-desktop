import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { deliveryParts, formatReply, makeOutbox, signature } from "./talkDelivery.ts";

it("splits long replies without splitting surrogate pairs or repeating the title", () => {
  const body = "a".repeat(3999) + "🌊" + "b".repeat(3000);
  const parts = formatReply(signature + body);
  expect(parts).toHaveLength(2);
  expect(parts.every((p) => p.startsWith(signature) && p.length < 4096 && p.isWellFormed())).toBe(
    true,
  );
  expect(parts.map((p) => p.slice(signature.length)).join("")).toBe(body);
  expect(deliveryParts("Example [[file:outbox/a.pdf]]").files).toEqual([]);
});
it.effect("only sends fresh regular outbox exports in the current workspace", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "wa-test-" });
    const outbox = yield* makeOutbox;
    yield* fs.makeDirectory(path.join(root, "outbox"));
    const file = path.join(root, "outbox", "report.pdf");
    yield* fs.writeFileString(file, "test");
    expect(yield* outbox(root, "outbox/report.pdf", 0)).toEqual({
      path: yield* fs.realPath(file),
      sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    });
    expect(yield* outbox(root, "outbox/report.pdf", 4102444800000)).toBeUndefined();
    yield* fs.writeFileString(path.join(root, "secret.txt"), "test");
    expect(yield* outbox(root, "outbox/../secret.txt", 0)).toBeUndefined();
    yield* fs.link(path.join(root, "secret.txt"), path.join(root, "outbox", "alias.txt"));
    expect(yield* outbox(root, "outbox/alias.txt", 0)).toBeUndefined();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
