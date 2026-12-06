import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { makePhononNarrator } from "./ScientAgentNarration.ts";
import { layer as executableGate } from "../omp/OmpExecutableGate.ts";

vi.mock("../../scient/extensions/ProviderPluginCommand.ts", () => ({
  prepareScientAgent: () =>
    Effect.succeed({ resolved: process.execPath, env: process.env, version: "0.2.0" }),
}));

// Node runs this synthetic worker in a private directory with the same stdin/stdout framing.
const fixture = `
const fs = require("node:fs");
fs.appendFileSync("starts", "1");
let pending = Buffer.alloc(0);
process.stdin.on("data", (data) => {
  pending = Buffer.concat([pending, data]);
  if (pending.length < 4 || pending.length < 4 + pending.readUInt32LE()) return;
  const request = JSON.parse(pending.subarray(5).toString());
  pending = Buffer.alloc(0);
  const header = Buffer.from(JSON.stringify({type:"audio", id:request.text==="bad" ? "wrong" : request.id,
    sampleRate:24000,$pcm:"pcm"}));
  const frame = Buffer.alloc(13 + header.length);
  frame.writeUInt32LE(frame.length - 4);
  frame[4] = 1;
  frame.writeUInt32LE(header.length, 5);
  header.copy(frame, 9);
  frame.writeFloatLE({maeve: 1, trevor: -1, harper: 0.5, hugh: -0.5}[request.voice], frame.length - 4);
  process.stdout.write(frame);
});
`;

it.live("reuses the worker across voices and replaces it after a mismatched response", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(path.join(cwd, "__omp_worker_tts"), fixture);
      const narrate = yield* makePhononNarrator(process.execPath, process.env, cwd);
      const first = yield* narrate("first", "first");
      const second = yield* narrate("second", "second");
      expect(Buffer.from(first).readInt16LE(44)).toBe(32767);
      expect(Buffer.from(second).readInt16LE(44)).toBe(-32767);
      const harper = yield* narrate("The first speaker chose Harper.", "first", "harper");
      const hugh = yield* narrate("The second speaker chose Hugh.", "second", "hugh");
      expect(Buffer.from(harper).readInt16LE(44)).toBe(16384);
      expect(Buffer.from(hugh).readInt16LE(44)).toBe(-16383);
      expect(yield* fs.readFileString(path.join(cwd, "starts"))).toBe("1");
      expect((yield* Effect.flip(narrate("bad", "first")))._tag).toBe("PodcastNarrationError");
      yield* narrate("retry", "second");
      expect(yield* fs.readFileString(path.join(cwd, "starts"))).toBe("11");
    }),
  ).pipe(Effect.provide(Layer.provideMerge(executableGate, NodeServices.layer))),
);
