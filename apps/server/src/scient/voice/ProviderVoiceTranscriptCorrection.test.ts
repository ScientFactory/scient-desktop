// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { AntigravitySettings } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelSelection } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { expect } from "vite-plus/test";

import { makeAntigravityVoiceTranscriptCorrection } from "./AntigravityVoiceTranscriptCorrection.ts";

const decodeAntigravitySettings = Schema.decodeSync(AntigravitySettings);
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const agyMockPath = NodePath.join(__dirname, "../../../scripts/agy-stream-mock.ts");

function makeExecutable(name: string, source: string) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-voice-provider-"));
  const binaryPath = NodePath.join(directory, name);
  NodeFS.writeFileSync(binaryPath, source, "utf8");
  NodeFS.chmodSync(binaryPath, 0o755);
  return { directory, binaryPath };
}

function removeExecutable(directory: string) {
  return Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true }));
}

it.layer(NodeServices.layer)("provider voice transcript correction", (it) => {
  it.effect("runs Antigravity through its sandboxed stream protocol", () =>
    Effect.gen(function* () {
      const mock = makeExecutable(
        "agy",
        `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(agyMockPath)} "$@"\n`,
      );
      yield* Effect.addFinalizer(() => removeExecutable(mock.directory));
      const service = yield* makeAntigravityVoiceTranscriptCorrection(
        decodeAntigravitySettings({ binaryPath: mock.binaryPath }),
        {
          ...process.env,
          AGY_MOCK_STRUCTURED_OUTPUT: encodeUnknownJson({ text: "Hello, Antigravity." }),
        },
      );

      const result = yield* service.correct({
        transcript: "helo antigravity",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("antigravity"),
          "gemini-3.7-flash",
        ),
      });

      expect(result).toEqual({ text: "Hello, Antigravity." });

      const toolAttempt = yield* service
        .correct({
          transcript: "TOOL",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("antigravity"),
            "gemini-3.7-flash",
          ),
        })
        .pipe(Effect.result);
      expect(Result.isFailure(toolAttempt)).toBe(true);
      if (Result.isFailure(toolAttempt)) expect(toolAttempt.failure.kind).toBe("provider-error");
    }).pipe(Effect.scoped),
  );
});
