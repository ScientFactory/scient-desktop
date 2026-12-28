import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { makePhononNarrator } from "./ScientAgentNarration.ts";
import { scientAgentTarget } from "./ScientAgentTarget.ts";
import {
  OmpExecutableGate,
  canonicalOmpExecutablePath,
  layer as executableGate,
} from "../omp/OmpExecutableGate.ts";

const agent = vi.hoisted(() => ({ version: "0.2.0" }));
// Leases the executable like the real preparation, so updates wait for the worker.
vi.mock("../../scient/extensions/ProviderPluginCommand.ts", () => ({
  prepareScientAgent: () =>
    Effect.gen(function* () {
      yield* (yield* OmpExecutableGate).acquireProcess(
        yield* canonicalOmpExecutablePath(process.execPath),
        { target: scientAgentTarget, kind: "one-shot" },
      );
      return { resolved: process.execPath, env: process.env, version: agent.version };
    }),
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
  if (request.text === "hang") return;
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

const services = Layer.provideMerge(executableGate, NodeServices.layer);

/** A private folder holding the synthetic worker. */
const workerFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* fs.makeTempDirectoryScoped();
  yield* fs.writeFileString(path.join(cwd, "__omp_worker_tts"), fixture);
  return cwd;
});

const starts = (cwd: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(cwd, "starts");
    return (yield* fs.exists(file)) ? yield* fs.readFileString(file) : "";
  });

it.live("reuses the worker across voices and replaces it after a mismatched response", () =>
  Effect.scoped(
    Effect.gen(function* () {
      agent.version = "0.2.4";
      const cwd = yield* workerFolder;
      const narrate = yield* makePhononNarrator(process.execPath, process.env, cwd);
      const first = yield* narrate("first", "first");
      const second = yield* narrate("second", "second");
      expect(Buffer.from(first).readInt16LE(44)).toBe(32767);
      expect(Buffer.from(second).readInt16LE(44)).toBe(-32767);
      const harper = yield* narrate("The first speaker chose Harper.", "first", "harper");
      const hugh = yield* narrate("The second speaker chose Hugh.", "second", "hugh");
      expect(Buffer.from(harper).readInt16LE(44)).toBe(16384);
      expect(Buffer.from(hugh).readInt16LE(44)).toBe(-16383);
      expect(yield* starts(cwd)).toBe("1");
      expect((yield* Effect.flip(narrate("bad", "first")))._tag).toBe("PodcastNarrationError");
      yield* narrate("retry", "second");
      expect(yield* starts(cwd)).toBe("11");
    }),
  ).pipe(Effect.provide(services)),
);

it.live("asks for Scient Agent 0.2.0 and never starts the worker on an older one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      agent.version = "0.1.13";
      const cwd = yield* workerFolder;
      const narrate = yield* makePhononNarrator(process.execPath, process.env, cwd);
      const error = yield* Effect.flip(narrate("Hello.", "first"));
      expect(error.detail).toBe("Phonon requires Scient Agent 0.2.0 or later.");
      expect(yield* starts(cwd)).toBe("");
    }),
  ).pipe(Effect.provide(services)),
);

it.effect("counts the wait for another passage toward a passage's time limit", () =>
  Effect.scoped(
    Effect.gen(function* () {
      agent.version = "0.2.0";
      const cwd = yield* workerFolder;
      const narrate = yield* makePhononNarrator(process.execPath, process.env, cwd);
      const running = yield* narrate("hang", "first").pipe(
        Effect.flip,
        Effect.forkChild({ startImmediately: true }),
      );
      const queued = yield* narrate("hang", "second").pipe(
        Effect.flip,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust("3 minutes");
      const timedOut = "Local Phonon narration took too long. Try again.";
      expect((yield* Fiber.join(running)).detail).toBe(timedOut);
      expect((yield* Fiber.join(queued)).detail).toBe(timedOut);
    }),
  ).pipe(Effect.provide(services)),
);

it.effect("lets an update take the executable between passages and resumes after it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      agent.version = "0.2.0";
      const cwd = yield* workerFolder;
      const gate = yield* OmpExecutableGate;
      const identity = yield* canonicalOmpExecutablePath(process.execPath);
      const narrate = yield* makePhononNarrator(process.execPath, process.env, cwd);
      yield* narrate("before", "first");

      // The clock stands still, so neither the idle worker's lifetime nor the drain limit ends.
      const update = yield* Scope.make();
      yield* gate
        .acquireActivation(identity, { target: scientAgentTarget })
        .pipe(Effect.provideService(Scope.Scope, update));
      const next = yield* narrate("after", "second").pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      expect(yield* starts(cwd)).toBe("1");
      yield* Scope.close(update, Exit.void);
      expect(Buffer.from(yield* Fiber.join(next)).readInt16LE(44)).toBe(-32767);
      expect(yield* starts(cwd)).toBe("11");
    }),
  ).pipe(Effect.provide(services)),
);
