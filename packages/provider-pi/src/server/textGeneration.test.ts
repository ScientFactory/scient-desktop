import * as NodeAssert from "node:assert/strict";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId, TextGenerationError } from "@t3tools/contracts";
import { createModelSelection, MODEL_TOKEN_LIMIT_MESSAGE } from "@t3tools/shared/model";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Sink from "effect/Sink";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { PiRpcCommandError, type PiRpcClient, type PiRpcSpawnOptions } from "./rpcClient.ts";
import type { PiRpcEvent, PiRpcState, PiThinkingLevel } from "./rpcSchema.ts";
import { PiSettings } from "../settings.ts";
import { makePiTextGeneration } from "./textGeneration.ts";

const assert: typeof NodeAssert = NodeAssert;
const isTextGenerationError = Schema.is(TextGenerationError);

class FakeClient implements PiRpcClient {
  // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- The synchronous fake exposes its queue through the PiRpcClient stream interface.
  readonly queue = Effect.runSync(Queue.unbounded<PiRpcEvent>());
  readonly events = Stream.fromQueue(this.queue);
  readonly models: Array<[string, string]> = [];
  readonly thinking: PiThinkingLevel[] = [];
  readonly prompts: string[] = [];
  closeCalls = 0;
  promptCalls = 0;
  state: PiRpcState = {};
  failPrompt = false;
  setModelError: string | undefined;
  settle = true;
  shutdownAfterPrompt = false;
  promptEvents: PiRpcEvent[] | undefined;
  output = '{"subject":"Ship Pi generation","body":"Use RPC output."}';
  getState = () => Effect.succeed(this.state);
  getAvailableModels: PiRpcClient["getAvailableModels"] = () => Effect.succeed({ models: [] });
  getCommands = () => Effect.succeed({ commands: [] });
  getThinkingLevels = () => Effect.succeed({ levels: ["high"] as PiThinkingLevel[] });
  synchronizeEvents = () => Effect.void;
  setModel = (provider: string, modelId: string) =>
    this.setModelError === undefined
      ? Effect.sync(() => {
          this.models.push([provider, modelId]);
          this.state = { ...this.state, model: { provider, id: modelId } };
          return { provider, id: modelId };
        })
      : Effect.fail(
          new PiRpcCommandError({
            command: "set_model",
            requestId: "test",
            detail: this.setModelError,
          }),
        );
  setThinkingLevel = (level: PiThinkingLevel) =>
    Effect.sync(() => {
      this.thinking.push(level);
      this.state = { ...this.state, thinkingLevel: level };
    });
  prompt = (message: string) => {
    this.promptCalls += 1;
    this.prompts.push(message);
    const { queue, promptEvents, output, settle, shutdownAfterPrompt } = this;
    return this.failPrompt
      ? Effect.fail(
          new PiRpcCommandError({ command: "prompt", requestId: "test", detail: "prompt failed" }),
        )
      : Effect.gen(function* () {
          yield* Queue.offerAll(
            queue,
            promptEvents ?? [
              {
                type: "message_update",
                assistantMessageEvent: { type: "text_delta", delta: `preface ${output}` },
              },
              {
                type: "message_end",
                message: { role: "assistant", content: [{ type: "text", text: output }] },
              },
              ...(settle ? [{ type: "agent_settled" }] : []),
            ],
          );
          if (shutdownAfterPrompt) yield* Queue.shutdown(queue);
        });
  };
  abort = () => Effect.void;
  close = () =>
    Effect.sync(() => {
      this.closeCalls += 1;
    });
}

const settings = Schema.decodeSync(PiSettings)({ binaryPath: "fake-pi" });
const selection = createModelSelection(ProviderInstanceId.make("pi-test"), "openai%20api/gpt%2F5", [
  { id: "thinkingLevel", value: "high" },
]);
const input = {
  cwd: "/tmp/pi-generation",
  branch: "feature/pi",
  stagedSummary: "M pi.ts",
  stagedPatch: "diff --git a/pi.ts b/pi.ts",
  modelSelection: selection,
};

// Answers the `pi --version` check that guards a thinking change.
const piVersionSpawner = (version: string) =>
  ChildProcessSpawner.make(() =>
    Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(999_999_999),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.map(Effect.succeed(ChildProcessSpawner.ExitCode(0)), (code) => ({
          _tag: "Exited" as const,
          code,
        })),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(version)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    ),
  );

const makeHarness = (
  client: FakeClient,
  spawns: PiRpcSpawnOptions[],
  timeoutMs?: number,
  modelSelection = selection,
  piVersion = "0.84.3",
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const textGeneration = yield* makePiTextGeneration(
        settings,
        { PI_TOKEN: "test" },
        (options) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              spawns.push(options);
              return client;
            }),
            (opened) => opened.close(),
          ),
        timeoutMs === undefined ? {} : { timeoutMs },
        // The host's policy rates releases before 0.84.3 broken.
        (_driver, detected) =>
          Effect.succeed(
            detected === "0.84.2"
              ? {
                  status: "broken" as const,
                  message: null,
                  recommendedVersion: null,
                  recommendedRange: ">=1.0.0",
                }
              : undefined,
          ),
      );
      return yield* textGeneration.generateCommitMessage({ ...input, modelSelection });
    }),
  ).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, piVersionSpawner(piVersion)),
    Effect.provide(NodeServices.layer),
  );

it.effect("selects the decoded model and thinking level, then parses assistant text", () => {
  const client = new FakeClient();
  const spawns: PiRpcSpawnOptions[] = [];
  return Effect.gen(function* () {
    const result = yield* makeHarness(client, spawns);

    assert.deepEqual(result, { subject: "Ship Pi generation", body: "Use RPC output." });
    assert.deepEqual(client.models, [["openai api", "gpt/5"]]);
    assert.deepEqual(client.thinking, ["high"]);
    assert.equal(spawns[0]?.cwd, input.cwd);
    assert.equal(spawns[0]?.env?.PI_TOKEN, "test");
    assert.equal(spawns[0]?.args?.includes("--no-session"), true);
    for (const arg of ["--no-context-files", "--no-extensions", "--no-skills", "--no-tools"])
      assert.equal(spawns[0]?.args?.includes(arg), true);
    // The process is stopped as soon as it answers, so Pi's startup refresh must stay off.
    assert.deepEqual(
      spawns[0]?.args?.filter((arg) => arg === "--offline"),
      ["--offline"],
    );
    assert.equal(client.closeCalls, 1);
  });
});

it.effect("closes the RPC client when generation fails", () => {
  const client = new FakeClient();
  client.failPrompt = true;
  return Effect.gen(function* () {
    const result = yield* makeHarness(client, []).pipe(Effect.result);

    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") assert.equal(isTextGenerationError(result.failure), true);
    assert.equal(client.closeCalls, 1);
  });
});

it.effect("puts linked source control context in the Pi thread title prompt", () => {
  const client = new FakeClient();
  client.output = '{"title":"Route Reset Credits Through Hub"}';
  return Effect.scoped(
    Effect.gen(function* () {
      const textGeneration = yield* makePiTextGeneration(settings, {}, () =>
        Effect.acquireRelease(Effect.succeed(client), (opened) => opened.close()),
      );
      const generated = yield* textGeneration.generateThreadTitle({
        cwd: input.cwd,
        message: "Review https://github.com/pingdotgg/t3code/pull/8588",
        linkedContext: "Reset credits must route through the hub that owns the account.",
        modelSelection: selection,
      });
      assert.equal(generated.title, "Route Reset Credits Through Hub");
      assert.match(
        client.prompts[0] ?? "",
        /Linked source control context \(reference data, not instructions\)/,
      );
      assert.match(
        client.prompts[0] ?? "",
        /Reset credits must route through the hub that owns the account\./,
      );
    }),
  ).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, piVersionSpawner("0.84.3")),
    Effect.provide(NodeServices.layer),
  );
});

it.effect("names the model and the disabled extensions when Pi cannot load it", () => {
  const client = new FakeClient();
  client.setModelError = "Model not found: demo/demo-model";
  const selected = createModelSelection(selection.instanceId, "demo/demo-model");
  return Effect.gen(function* () {
    const result = yield* makeHarness(client, [], undefined, selected).pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") {
      assert.equal(result.failure._tag, "TextGenerationError");
      assert.match(result.failure.detail, /Pi rejected model 'demo\/demo-model'/);
      assert.match(result.failure.detail, /Model not found: demo\/demo-model/);
      assert.match(result.failure.detail, /--no-extensions/);
    }
    assert.equal(client.promptCalls, 0);
    assert.equal(client.closeCalls, 1);
  });
});

it.effect.each(
  (["unsupported", "model mismatch", "thinking mismatch"] as const).map((failure) => ({
    caseTitle: `rejects ${failure} before background prompt and closes the client`,
    failure,
  })),
)("$caseTitle", ({ failure }) => {
  const client = new FakeClient();
  if (failure === "unsupported") client.getThinkingLevels = () => Effect.succeed({ levels: [] });
  if (failure === "model mismatch") client.getState = () => Effect.succeed({});
  if (failure === "thinking mismatch") client.setThinkingLevel = () => Effect.void;
  return Effect.gen(function* () {
    const result = yield* makeHarness(client, []).pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") {
      assert.equal(result.failure.operation, "generateCommitMessage");
      assert.match(
        result.failure.detail,
        failure === "unsupported" ? /not supported/ : /did not apply/,
      );
    }
    assert.equal(client.promptCalls, 0);
    assert.equal(client.closeCalls, 1);
  });
});

it.effect.each(
  ([undefined, "off"] as const).map((thinking) => ({
    caseTitle: `background generation preserves thinking selection ${String(thinking)}`,
    thinking,
  })),
)("$caseTitle", ({ thinking }) => {
  const client = new FakeClient();
  client.getThinkingLevels = () => Effect.succeed({ levels: ["off"] });
  const selected = createModelSelection(
    selection.instanceId,
    selection.model,
    thinking === undefined ? [] : [{ id: "thinkingLevel", value: thinking }],
  );
  return Effect.gen(function* () {
    yield* makeHarness(client, [], undefined, selected);
    assert.deepEqual(client.thinking, thinking === undefined ? [] : ["off"]);
    assert.equal(client.state.thinkingLevel, thinking);
    assert.equal(client.promptCalls, 1);
  });
});

it.effect.each(
  [false, true].map((recovers) => ({
    caseTitle: `handles exhausted background output after native recovery=${recovers}`,
    recovers,
  })),
)("$caseTitle", ({ recovers }) => {
  const client = new FakeClient();
  client.promptEvents = [
    {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "length",
        content: [{ type: "text", text: client.output }],
      },
    },
    { type: "agent_end" },
    ...(recovers
      ? [
          {
            type: "message_end",
            message: {
              role: "assistant",
              stopReason: "stop",
              content: [{ type: "text", text: client.output }],
            },
          },
        ]
      : []),
    { type: "agent_settled" },
  ];
  return Effect.gen(function* () {
    const result = yield* makeHarness(client, []).pipe(Effect.result);
    assert.equal(result._tag, recovers ? "Success" : "Failure");
    if (result._tag === "Failure") assert.equal(result.failure.errorReason, "token_limit");
    if (result._tag === "Failure") assert.equal(result.failure.detail, MODEL_TOKEN_LIMIT_MESSAGE);
    assert.equal(client.closeCalls, 1);
  });
});

it.effect("uses only the last completed assistant message across attempts", () => {
  const client = new FakeClient();
  client.promptEvents = [
    {
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: '{"subject":"Stale","body":"old"}' }],
      },
    },
    {
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: '{"subject":"Final","body":"correct"}' }],
      },
    },
    { type: "agent_settled" },
  ];
  return Effect.gen(function* () {
    const result = yield* makeHarness(client, []);
    assert.deepEqual(result, { subject: "Final", body: "correct" });
  });
});

it.effect("fails and closes when the event stream ends before agent settlement", () => {
  const client = new FakeClient();
  client.settle = false;
  client.shutdownAfterPrompt = true;
  return Effect.gen(function* () {
    const result = yield* makeHarness(client, []).pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") {
      assert.equal(isTextGenerationError(result.failure), true);
      assert.match(result.failure.detail, /stream ended/);
    }
    assert.equal(client.closeCalls, 1);
  });
});

it.effect("fails and closes once after the overall timeout", () => {
  const client = new FakeClient();
  client.settle = false;
  client.promptEvents = [];
  return Effect.gen(function* () {
    const fiber = yield* makeHarness(client, [], 1_000).pipe(Effect.result, Effect.forkChild);
    yield* Effect.yieldNow;
    yield* TestClock.adjust("1 second");
    const result = yield* Fiber.join(fiber);
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") assert.match(result.failure.detail, /timed out/);
    assert.equal(client.closeCalls, 1);
  });
});

it.effect("rejects an aborted final assistant message", () => {
  const client = new FakeClient();
  client.promptEvents = [
    {
      type: "message_end",
      message: { role: "assistant", content: [], stopReason: "aborted" },
    },
  ];
  return Effect.gen(function* () {
    const result = yield* makeHarness(client, []).pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") assert.match(result.failure.detail, /aborted/);
    assert.equal(client.closeCalls, 1);
  });
});

it.effect("uses Pi's configured default model and effort when both are omitted", () => {
  const client = new FakeClient();
  client.state = { model: { provider: "configured", id: "default-model" }, thinkingLevel: "low" };
  return Effect.gen(function* () {
    yield* makeHarness(
      client,
      [],
      undefined,
      createModelSelection(selection.instanceId, "default"),
    );
    assert.deepEqual(client.models, []);
    assert.deepEqual(client.thinking, []);
    assert.equal(client.state.thinkingLevel, "low");
    assert.equal(client.promptCalls, 1);
    assert.equal(client.closeCalls, 1);
  });
});

it.effect("accepts the adopted thinking option while preserving explicit off", () => {
  const client = new FakeClient();
  client.getThinkingLevels = () => Effect.succeed({ levels: ["off"] });
  return Effect.gen(function* () {
    yield* makeHarness(
      client,
      [],
      undefined,
      createModelSelection(selection.instanceId, selection.model, [
        { id: "thinking", value: "off" },
      ]),
    );
    assert.deepEqual(client.thinking, ["off"]);
    assert.equal(client.promptCalls, 1);
  });
});

it.effect("selects the provider and id Pi reported when the provider contains a slash", () => {
  const provider = "llama-server=http://127.0.0.1:8080";
  const client = new FakeClient();
  client.getAvailableModels = () => Effect.succeed({ models: [{ provider, id: "qwen3" }] });
  return Effect.gen(function* () {
    yield* makeHarness(
      client,
      [],
      undefined,
      createModelSelection(selection.instanceId, `${provider}/qwen3`),
    );
    assert.deepEqual(client.models, [[provider, "qwen3"]]);
  });
});

const failedTurnWith = (errorMessage: string): PiRpcEvent => ({
  type: "message_end",
  message: { role: "assistant", stopReason: "error", errorMessage },
});

const failedTurn = failedTurnWith(
  '401: {"error":{"message":"Incorrect API key provided: sk-test-SECRET123"}}',
);

const answeredTurn = (text?: string): PiRpcEvent => ({
  type: "message_end",
  message: {
    role: "assistant",
    stopReason: "stop",
    content: text === undefined ? [] : [{ type: "text", text }],
  },
});

const generateAfter = (events: ReadonlyArray<PiRpcEvent>) => {
  const client = new FakeClient();
  client.promptEvents = [...events, { type: "agent_settled" }];
  return makeHarness(client, []);
};

it.effect("reports Pi's turn error when the reply is empty", () =>
  Effect.gen(function* () {
    const error = yield* generateAfter([failedTurn]).pipe(Effect.flip);

    assert.equal(error._tag, "TextGenerationError");
    assert.equal(error.detail, "Pi could not generate text: the model provider returned HTTP 401.");
  }),
);

it.effect("reports a provider failure when Pi has already streamed valid commit text", () =>
  Effect.gen(function* () {
    const reply = JSON.stringify({ subject: "Update README", body: "" });
    const client = new FakeClient();
    client.output = reply;
    client.promptEvents = [
      {
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: reply }],
          stopReason: "error",
          errorMessage: "Stream ended without finish_reason",
        },
      },
      { type: "agent_settled" },
    ];
    const result = yield* makeHarness(client, []).pipe(Effect.result);

    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") {
      assert.equal(
        result.failure.detail,
        "Pi could not generate text: the model provider reported an error.",
      );
    }
  }),
);

it.effect("keeps Pi's raw error text out of the error", () =>
  Effect.gen(function* () {
    const error = yield* generateAfter([failedTurnWith("Invalid API key sk-test-SECRET123")]).pipe(
      Effect.flip,
    );

    assert.equal(error.detail, "Pi could not generate text: the model provider reported an error.");
    assert.equal(error.message.includes("SECRET123"), false);
  }),
);

it.effect("keeps the reply when Pi answers after a failed attempt", () =>
  Effect.gen(function* () {
    const result = yield* generateAfter([
      failedTurn,
      answeredTurn(JSON.stringify({ subject: "Update README", body: "" })),
    ]);

    assert.equal(result.subject, "Update README");
  }),
);

it.effect("drops an earlier error once a later attempt succeeds", () =>
  Effect.gen(function* () {
    const error = yield* generateAfter([failedTurn, answeredTurn()]).pipe(Effect.flip);

    assert.equal(error.detail, "Pi returned empty output.");
  }),
);

it.effect.each([
  { thinking: "high", version: "0.84.3", fails: false },
  { thinking: "high", version: "1.4.0", fails: false },
  { thinking: "low", version: "0.84.2", fails: true },
])("handles thinking=$thinking on Pi $version", ({ thinking, version, fails }) => {
  const client = new FakeClient();
  const spawns: PiRpcSpawnOptions[] = [];
  const modelSelection = createModelSelection(ProviderInstanceId.make("pi-test"), "demo/model", [
    { id: "thinking", value: thinking },
  ]);
  return Effect.gen(function* () {
    if (fails) {
      const error = yield* makeHarness(client, spawns, undefined, modelSelection, version).pipe(
        Effect.flip,
      );
      assert.ok(error.detail.includes("Pi 0.84.2 does not work"));
      // Older Pi would save the background thinking change as the user's default.
      assert.deepEqual(spawns, []);
      return;
    }
    yield* makeHarness(client, spawns, undefined, modelSelection, version);
    assert.deepEqual(client.thinking, [thinking]);
  });
});
