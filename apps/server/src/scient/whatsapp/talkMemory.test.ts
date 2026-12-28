import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RunId } from "@t3tools/contracts/baseSchemas";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ServerConfig from "../../config.ts";
import { TextGeneration } from "../../textGeneration/TextGeneration.ts";
import { consolidate, makeTalkMemory, memoryCommand, memoryKey } from "./talkMemory.ts";

const samples = [{ request: "I prefer short answers", at: 10, runId: RunId.make("r") }];
const result = '[{"index":0,"quote":"I prefer short answers","kind":"preference"}]';
it.effect("accepts only attributable excerpts and replays a completed batch idempotently", () =>
  Effect.gen(function* () {
    const notes = yield* consolidate([], samples, result);
    assert.lengthOf(notes, 1);
    assert.deepStrictEqual(yield* consolidate(notes, samples, result), notes);
    const rejected = yield* consolidate(
      [],
      samples,
      '[{"index":0,"quote":"Invented","kind":"preference"},{"index":1,"quote":"I","kind":"lesson"}]',
    );
    assert.deepStrictEqual(rejected, []);
    yield* Effect.flip(consolidate(notes, samples, "not JSON"));
    const changed = [{ request: "I prefer long answers", at: 11, runId: RunId.make("s") }];
    const correction = JSON.stringify([
      { index: 0, quote: changed[0]!.request, kind: "preference", replaces: notes[0]!.id },
    ]);
    const updated = yield* consolidate(notes, changed, correction);
    assert.deepStrictEqual(
      updated.map((n) => n.text),
      ["I prefer long answers"],
    );
    assert.lengthOf(yield* consolidate([{ ...notes[0]!, pinned: true }], changed, correction), 2);
  }),
);
it.effect(
  "persists notes per account, project, thread and audience and never falls back to another model provider",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "wa-notes-" });
      const layer = Layer.merge(
        ServerConfig.layerTest(root, root),
        Layer.mock(TextGeneration)({
          generateTranscriptionPostProcessing: (input) =>
            Effect.sync(() => {
              assert.strictEqual(input.allowFallback, false);
              assert.isUndefined(input.modelSelection.options);
              assert.include(input.prompt, "I prefer short answers");
              return { transcription: result };
            }),
        }),
      );
      yield* Effect.gen(function* () {
        const m = yield* makeTalkMemory;
        const id = memoryKey("a", "p", "t", "self");
        const review = yield* m.review(
          id,
          samples,
          {
            instanceId: ProviderInstanceId.make("provider"),
            model: "model",
            options: [{ id: "fastMode", value: true }],
          },
          root,
        );
        yield* m.write(id, review);
        const saved = yield* m.command(id, memoryCommand("/remember אני אוהב קפה")!, "msg", 1);
        assert.equal(saved.change, "saved");
        yield* m.command(id, memoryCommand("/lesson Check dates")!, "msg2", 2);
        yield* m.command(id, memoryCommand("/followup Call back")!, "msg3", 3);
        const again = yield* makeTalkMemory;
        const memory = yield* again.context(id);
        assert.include(memory, "short answers");
        assert.include(memory, "אני אוהב קפה");
        assert.include(memory, "Call back");
        for (const other of [
          memoryKey("b", "p", "t", "self"),
          memoryKey("a", "x", "t", "self"),
          memoryKey("a", "p", "u", "self"),
          memoryKey("a", "p", "t", "group"),
        ])
          assert.isUndefined(yield* again.context(other));
        const rejected = yield* again.command(
          id,
          memoryCommand("/remember password: 123456")!,
          "msg4",
          5,
        );
        assert.isUndefined(rejected.change);
        assert.isUndefined(
          (yield* again.command(id, memoryCommand("/forget missing")!, "bad-id", 5)).change,
        );
        yield* again.command(id, memoryCommand("/forget " + review[0]!.id)!, "forget", 6);
        const { message: list } = yield* again.command(id, memoryCommand("/memory")!, "show", 7);
        assert.notInclude(list, "123456");
        assert.notInclude(list, "short answers");
        assert.include(list, "Check dates");
        yield* m.write(id, [
          { ...review[0]!, pinned: true, text: "Always reply in Hebrew" },
          ...Array.from({ length: 13 }, (_, i) => ({
            ...review[0]!,
            id: String(i),
            text: "auto " + i,
          })),
        ]);
        const context = yield* again.context(id);
        assert.include(context, "Always reply in Hebrew");
        assert.include(context, "auto 12");
        assert.notInclude(context, "auto 0");
        yield* again.command(id, memoryCommand("/forget all")!, "forget2", 8);
        assert.isUndefined(yield* m.context(id));
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("accepts a fenced array with a nullable replacement but rejects unrelated prose", () =>
  Effect.gen(function* () {
    const json = result.replace("}", ', "replaces":null}');
    assert.deepStrictEqual(
      yield* consolidate([], samples, "```json\n" + json + "\n```"),
      yield* consolidate([], samples, result),
    );
    yield* Effect.flip(consolidate([], samples, "Here is the result " + result));
  }),
);
