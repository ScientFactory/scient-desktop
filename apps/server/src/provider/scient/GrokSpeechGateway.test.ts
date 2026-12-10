import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { makeGrokNarrator } from "./ScientAgentNarration.ts";
import { layer as executableGate } from "../omp/OmpExecutableGate.ts";

const agent = vi.hoisted(() => ({ version: "0.2.0" }));
vi.mock("../../scient/extensions/ProviderPluginCommand.ts", () => ({
  prepareScientAgent: () =>
    Effect.succeed({ resolved: process.execPath, env: process.env, version: agent.version }),
}));

// Node runs this stand-in for `auth-gateway stdio`: it records each request and answers it with
// the voice and text as the "audio", or with a status the text names.
const fixture = `
const fs = require("node:fs");
fs.appendFileSync("starts", "1");
fs.writeFileSync("config-files", process.env.SCIENT_AGENT_CONFIG_FILES ?? "");
console.log(JSON.stringify({ ready: true, version: "test" }));
let pending = "";
process.stdin.on("data", (data) => {
  pending += data;
  let end;
  while ((end = pending.indexOf("\\n")) >= 0) {
    const line = pending.slice(0, end);
    pending = pending.slice(end + 1);
    fs.appendFileSync("requests", line + "\\n");
    const { id, body } = JSON.parse(line);
    if (body.input === "unreadable") {
      console.log(JSON.stringify({ id: null, status: 400, body: { error: { message: "bad" } } }));
      continue;
    }
    const status = { "signed out": 401, "too fast": 429 }[body.input] ?? 200;
    console.log(JSON.stringify({ id: id + 1000, status: 200, body: "", encoding: "base64" }));
    console.log(JSON.stringify(status === 200
      ? { id, status, body: Buffer.from(body.voice + ":" + body.input).toString("base64"), encoding: "base64" }
      : { id, status, body: { error: { message: "no" } } }));
  }
});
`;

const services = Layer.provideMerge(executableGate, NodeServices.layer);

/** A private folder holding the stand-in gateway. */
const gatewayFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* fs.makeTempDirectoryScoped();
  yield* fs.writeFileString(path.join(cwd, "auth-gateway"), fixture);
  return cwd;
});

it.live("speaks each passage with the Grok sign-in through one gateway", () =>
  Effect.scoped(
    Effect.gen(function* () {
      agent.version = "0.2.0";
      const cwd = yield* gatewayFolder;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const narrate = yield* makeGrokNarrator(process.execPath, process.env, cwd);
      const first = yield* narrate("Welcome to the episode.", "first");
      const second = yield* narrate("Thanks for having me.", "second");
      expect(Buffer.from(first).toString()).toBe("eve:Welcome to the episode.");
      expect(Buffer.from(second).toString()).toBe("rex:Thanks for having me.");
      const requests = (yield* fs.readFileString(path.join(cwd, "requests")))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(requests.map(({ path, body }) => ({ path, body }))).toEqual([
        {
          path: "/v1/audio/speech",
          body: {
            model: "xai-oauth/grok-tts",
            input: "Welcome to the episode.",
            voice: "eve",
            response_format: "mp3",
          },
        },
        {
          path: "/v1/audio/speech",
          body: {
            model: "xai-oauth/grok-tts",
            input: "Thanks for having me.",
            voice: "rex",
            response_format: "mp3",
          },
        },
      ]);
      expect(yield* fs.readFileString(path.join(cwd, "starts"))).toBe("1");
      // The gateway never falls back from the sign-in to another model, such as an xAI key's.
      const overlay = (yield* fs.readFileString(path.join(cwd, "config-files")))
        .split(path.sep === "\\" ? ";" : ":")
        .at(-1)!;
      expect(yield* fs.readFileString(overlay)).toContain("retry:\n  modelFallback: false\n");

      const signedOut = yield* Effect.flip(narrate("signed out", "first"));
      expect(signedOut.detail).toBe("Sign in to Grok in Scient Agent to narrate with Grok.");
      const limited = yield* Effect.flip(narrate("too fast", "first"));
      expect(limited.detail).toBe("Grok is limiting speech right now. Try again in a moment.");
      // A failed passage replaces the gateway, so the next one starts clean.
      yield* narrate("Back again.", "first");
      expect((yield* fs.readFileString(path.join(cwd, "starts"))).length).toBeGreaterThan(1);
    }),
  ).pipe(Effect.provide(services)),
);

it.effect("fails at once when the gateway cannot read the request", () =>
  Effect.scoped(
    Effect.gen(function* () {
      agent.version = "0.2.0";
      const cwd = yield* gatewayFolder;
      const narrate = yield* makeGrokNarrator(process.execPath, process.env, cwd);
      // The clock stands still, so only the answer itself can end this passage.
      const error = yield* Effect.flip(narrate("unreadable", "first"));
      expect(error.detail).toBe("Grok narration through Scient Agent is unavailable.");
    }),
  ).pipe(Effect.provide(services)),
);

it.live("asks for a newer Scient Agent and never starts the gateway on an older one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      agent.version = "0.1.13";
      const cwd = yield* gatewayFolder;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const narrate = yield* makeGrokNarrator(process.execPath, process.env, cwd);
      const error = yield* Effect.flip(narrate("Hello.", "first"));
      expect(error.detail).toBe("Grok narration requires Scient Agent 0.2.0 or later.");
      expect(yield* fs.exists(path.join(cwd, "starts"))).toBe(false);
    }),
  ).pipe(Effect.provide(services)),
);
