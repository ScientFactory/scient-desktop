import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  TextGenerationError,
  type ModelSelection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { TextGeneration } from "../../textGeneration/TextGeneration.ts";
import {
  deliveryParts,
  formatReply,
  makeFollowUp,
  makeOutbox,
  quickSelection,
  signature,
} from "./talkDelivery.ts";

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
it("reads file and document markers on their own lines", () => {
  expect(
    deliveryParts(
      "Here.\n[[file:outbox/a.png]]\n[[document:outbox/b.png]]\n[[photo:outbox/c.png]]",
    ),
  ).toEqual({
    ask: false,
    body: "Here.\n\n\n[[photo:outbox/c.png]]",
    files: [
      { path: "outbox/a.png", document: false },
      { path: "outbox/b.png", document: true },
    ],
  });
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
    for (const name of ["paper.tex", "analysis.ipynb", "figure.svg", "clip.mov", "data.tar.gz"]) {
      yield* fs.writeFileString(path.join(root, "outbox", name), "test");
      expect(yield* outbox(root, `outbox/${name}`, 0)).toMatchObject({
        path: yield* fs.realPath(path.join(root, "outbox", name)),
      });
    }
    yield* fs.writeFileString(path.join(root, "outbox", ".env"), "test");
    expect(yield* outbox(root, "outbox/.env", 0)).toBeUndefined();
    yield* fs.writeFileString(path.join(root, "secret.txt"), "test");
    expect(yield* outbox(root, "outbox/../secret.txt", 0)).toBeUndefined();
    yield* fs.link(path.join(root, "secret.txt"), path.join(root, "outbox", "alias.txt"));
    expect(yield* outbox(root, "outbox/alias.txt", 0)).toBeUndefined();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const selection = {
  instanceId: "codex",
  model: "gpt",
  options: [
    { id: "reasoningEffort", value: "high" },
    { id: "fastMode", value: true },
  ],
} as unknown as ModelSelection;

it("asks the follow-up question at the provider's default effort and keeps other options", () => {
  expect(quickSelection(selection).options).toEqual([{ id: "fastMode", value: true }]);
  const plain = { instanceId: "codex", model: "gpt" } as unknown as ModelSelection;
  expect(quickSelection(plain)).toBe(plain);
});

const followUpWith = (answers: ReadonlyArray<"slow" | "fail" | string>) => {
  const asked: Array<{
    prompt: string;
    modelSelection: ModelSelection;
    allowFallback?: boolean;
  }> = [];
  const service = {
    generateTranscriptionPostProcessing: (input: (typeof asked)[number]) =>
      Effect.suspend(() => {
        asked.push(input);
        const answer = answers[asked.length - 1];
        if (answer === "slow") return Effect.never;
        if (answer === "fail" || answer === undefined)
          return Effect.fail(new TextGenerationError({ operation: "test", detail: "unavailable" }));
        return Effect.succeed({ transcription: answer });
      }),
  } as unknown as TextGeneration["Service"];
  return {
    asked,
    check: (text: string, place?: "self" | "shared") =>
      Effect.gen(function* () {
        const isFollowUp = yield* makeFollowUp;
        return yield* isFollowUp(
          { modelSelection: selection } as unknown as OrchestrationV2ThreadShell,
          "/tmp",
          { request: "Restaurants?", answer: "Try Luna." },
          text,
          place,
        );
      }).pipe(Effect.provideService(TextGeneration, service)),
  };
};

it.effect("asks once more after a slow answer, then accepts YES", () =>
  Effect.gen(function* () {
    const f = followUpWith(["slow", "YES"]);
    const fiber = yield* Effect.forkChild(f.check("Cheaper?", "self"));
    yield* TestClock.adjust("16 seconds");
    expect(yield* Fiber.join(fiber)).toBe(true);
    expect(f.asked).toHaveLength(2);
    expect(f.asked[0]?.prompt).toContain("Message Yourself");
    expect(f.asked.map((a) => a.allowFallback)).toEqual([false, false]);
    // The first try leaves effort to the provider; the second keeps the thread's own.
    expect(f.asked.map((a) => a.modelSelection.options?.[0])).toEqual([
      { id: "fastMode", value: true },
      { id: "reasoningEffort", value: "high" },
    ]);
  }),
);

it.effect("stays quiet after two failures and on NO", () =>
  Effect.gen(function* () {
    const failing = followUpWith(["fail", "fail", "YES"]);
    expect(yield* failing.check("Cheaper?")).toBe(false);
    expect(failing.asked).toHaveLength(2);
    expect(failing.asked[0]?.prompt).toContain("shared WhatsApp conversation");
    const no = followUpWith(["NO"]);
    expect(yield* no.check("See you, Dave")).toBe(false);
    expect(no.asked).toHaveLength(1);
  }),
);
