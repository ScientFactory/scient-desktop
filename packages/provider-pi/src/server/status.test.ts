import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Queue from "effect/Queue";
import * as PlatformError from "effect/PlatformError";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Predicate from "effect/Predicate";

import { checkPiProviderStatus } from "./status.ts";
import { decodePiModelSlug, encodePiModelSlug } from "./model.ts";

/**
 * Deliberately outside the valid pid range: PiRpc's group kill must never land
 * on a real process when a fake session is torn down.
 */
const FAKE_PID = 999_999_999;

const encoder = new TextEncoder();
const decodeRpcRequest = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String, type: Schema.String })),
);
const encodeJsonLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const STARTUP_DIALOG = `${encodeJsonLine({
  type: "extension_ui_request",
  id: "ui-1",
  method: "select",
  title: "Allow project MCP server “github”?",
  options: ["Don't allow", "Allow"],
})}\n`;

/** Splits a byte stream into LF-delimited records, as Pi's RPC framing requires. */
function makeLineSplitter() {
  let buffer = "";
  const decoder = new TextDecoder();
  return (chunk: Uint8Array): ReadonlyArray<string> => {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    return lines.map((line) => line.replace(/\r$/u, "")).filter((line) => line.length > 0);
  };
}

function processHandle(input: {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
  /** Holds stdout and the exit back until it completes, like a CLI slow to answer. */
  readonly answered?: Effect.Effect<void>;
}) {
  const answered = input.answered ?? Effect.void;
  const bytes = (value: string | undefined) =>
    value === undefined || value.length === 0
      ? Stream.empty
      : Stream.succeed(encoder.encode(value));
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(FAKE_PID),
    exitCode: Effect.as(answered, ChildProcessSpawner.ExitCode(input.exitCode ?? 0)),
    exitStatus: Effect.as(answered, {
      _tag: "Exited",
      code: ChildProcessSpawner.ExitCode(input.exitCode ?? 0),
    }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.unwrap(Effect.as(answered, bytes(input.stdout))),
    stderr: bytes(input.stderr),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

/** One recorded `pi` launch: the command it ran with and the environment it saw. */
interface PiSpawn {
  readonly args: ReadonlyArray<string>;
  readonly env: NonNullable<ChildProcess.CommandOptions["env"]>;
}

/** The fake RPC session answers real transport requests so discovery exercises response routing. */
function makePiProbeSpawner(input: {
  readonly version: string;
  readonly rawVersion?: boolean;
  readonly answer?: (request: Record<string, unknown>) => unknown;
  /** When set, every spawn fails with this platform error (a missing binary). */
  readonly spawnFailure?: PlatformError.PlatformError;
  readonly onSpawn?: (spawn: PiSpawn) => void;
}) {
  return ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (input.spawnFailure !== undefined) {
        return yield* input.spawnFailure;
      }
      const standard = ChildProcess.isStandardCommand(command);
      const args = standard ? command.args : [];
      input.onSpawn?.({
        args: args.map(String),
        env: (standard ? command.options.env : undefined) ?? {},
      });
      if (args.includes("--version")) {
        return processHandle({ stdout: `${input.rawVersion ? "" : "pi "}${input.version}\n` });
      }

      const stdout = yield* Queue.unbounded<Uint8Array>();
      const split = makeLineSplitter();
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(FAKE_PID),
        exitCode: Effect.never,
        exitStatus: Effect.map(Effect.never, (code) => ({ _tag: "Exited" as const, code })),
        isRunning: Effect.succeed(true),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((chunk: Uint8Array) =>
          Effect.sync(() => {
            for (const line of split(chunk)) {
              const request = decodeJsonLine(line);
              if (!Predicate.isObject(request)) continue;
              const data = input.answer?.(request);
              if (data === undefined) continue;
              Queue.offerUnsafe(
                stdout,
                encoder.encode(
                  `${encodeJsonLine({ type: "response", id: request["id"], command: request["type"], success: true, data })}\n`,
                ),
              );
            }
          }),
        ),
        stdout: Stream.fromQueue(stdout),
        stderr: Stream.empty,
        all: Stream.empty,

        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
}

const decodeJsonLine = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));

/** Spawner whose RPC session dies on startup, as an unlaunchable Pi would. */
function piRpcStartupFailureSpawner(version: string) {
  return ChildProcessSpawner.make((command) => {
    const args = ChildProcess.isStandardCommand(command) ? command.args : [];
    return Effect.succeed(
      args.includes("--version")
        ? processHandle({ stdout: `pi ${version}\n` })
        : processHandle({ stderr: "RPC startup failed", exitCode: 1 }),
    );
  });
}

const piRpcProcess = (
  inventory: unknown,
  onModelRequest: Effect.Effect<void> = Effect.void,
  state: unknown = {},
) =>
  Effect.gen(function* () {
    const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    let stdinBuffer = "";
    const stdin = Sink.forEach((chunk: Uint8Array) =>
      Effect.gen(function* () {
        stdinBuffer += new TextDecoder().decode(chunk);
        while (true) {
          const newline = stdinBuffer.indexOf("\n");
          if (newline === -1) return;
          const line = stdinBuffer.slice(0, newline);
          stdinBuffer = stdinBuffer.slice(newline + 1);
          if (line.length === 0) continue;
          const request = decodeRpcRequest(line);
          if (request.type === "get_available_models") {
            yield* onModelRequest;
            if (inventory === null) continue;
          }
          const data =
            request.type === "get_available_models"
              ? inventory
              : request.type === "get_commands"
                ? { commands: [] }
                : request.type === "get_state"
                  ? state
                  : {};
          yield* Queue.offer(
            stdout,
            encoder.encode(
              `${encodeJsonLine({ type: "response", id: request.id, command: request.type, success: true, data })}\n`,
            ),
          );
        }
      }),
    );
    return ChildProcessSpawner.makeHandle({
      ...processHandle({}),
      exitCode: Effect.never,
      exitStatus: Effect.never,
      isRunning: Effect.succeed(true),
      stdin,
      stdout: Stream.fromQueue(stdout),
    });
  });

/** Makes the extension-free launch exit before answering, like launch args naming an extension provider. */
const exitsWithoutExtensions = Symbol("exitsWithoutExtensions");

// Text generation lists models with --no-extensions, so its inventory can differ.
const piDiscoverySpawner = (
  inventory: unknown,
  extensionFreeInventory: unknown = inventory,
  onExtensionFreeModelRequest: Effect.Effect<void> = Effect.void,
  options: {
    readonly version?: string;
    readonly state?: unknown;
    readonly authCheck?: string | undefined;
    /** Without `--no-approve`, print a project-trust dialog and exit 0 as Pi 1.x does. */
    readonly startupDialog?: boolean;
    /** What `--no-approve` lists once project-local extensions are skipped. */
    readonly declinedProjectInventory?: unknown;
  } = {},
) =>
  Effect.succeed(
    ChildProcessSpawner.make((command) => {
      const args = ChildProcess.isStandardCommand(command) ? command.args : [];
      if (args.includes("--version")) {
        return Effect.succeed(processHandle({ stdout: `pi ${options.version ?? "0.84.3"}\n` }));
      }
      if (args[0] === "auth") {
        const expected = ["auth", "check", "--provider", "openai", "--json", "--no-refresh"];
        return options.authCheck === undefined || args.join(" ") !== expected.join(" ")
          ? Effect.die(`Unexpected pi ${args.join(" ")}`)
          : Effect.succeed(processHandle({ stdout: options.authCheck, exitCode: 1 }));
      }
      // SCIENT-FORK:START — Scient's discovery also passes --no-extensions, so only the
      // text-generation listing's --no-tools tells the two launches apart.
      const extensionFree = args.includes("--no-tools");
      // SCIENT-FORK:END
      if (
        options.startupDialog === true &&
        !args.includes("--no-extensions") &&
        !args.includes("--no-approve")
      ) {
        return Effect.succeed(processHandle({ stdout: STARTUP_DIALOG }));
      }
      if (extensionFree && extensionFreeInventory === exitsWithoutExtensions) {
        return Effect.succeed(
          processHandle({ stderr: 'Error: Unknown provider "demo".', exitCode: 1 }),
        );
      }
      return piRpcProcess(
        extensionFree
          ? extensionFreeInventory
          : args.includes("--no-approve") && options.declinedProjectInventory !== undefined
            ? options.declinedProjectInventory
            : inventory,
        extensionFree ? onExtensionFreeModelRequest : Effect.void,
        options.state,
      );
    }),
  );

const settings = {
  enabled: true,
  binaryPath: "pi",
  launchArgs: "",
  customModels: [],
} as const;

const DISCOVERED_COMMANDS = {
  commands: [
    {
      name: "subagents",
      description: "List subagents",
      source: "extension",
      sourceInfo: {
        path: "/home/test/.pi/extensions/subagents.ts",
        source: "auto",
        scope: "user",
        origin: "top-level",
      },
    },
    {
      name: "skill:review",
      description: "Review changes",
      source: "skill",
      sourceInfo: {
        path: "/home/test/.pi/skills/review/SKILL.md",
        source: "auto",
        scope: "user",
        origin: "top-level",
      },
    },
  ],
};

const BROKEN_ADVISORY = {
  status: "broken",
  message: null,
  recommendedVersion: null,
  recommendedRange: ">=1.0.0",
} as const;

describe("PiProvider", () => {
  it.effect("reports a version the policy rates broken as an error", () =>
    Effect.gen(function* () {
      // SCIENT-FORK: Scient's discovery-client parameter precedes the compatibility lookup.
      const snapshot = yield* checkPiProviderStatus(settings, undefined, undefined, undefined, () =>
        Effect.succeed(BROKEN_ADVISORY),
      ).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          piRpcStartupFailureSpawner("0.84.2"),
        ),
      );
      assert.equal(snapshot.status, "error");
      assert.equal(snapshot.version, "0.84.2");
      assert.include(snapshot.message ?? "", "Pi 0.84.2 does not work");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps compatible Pi selectable when optional discovery fails", () =>
    Effect.gen(function* () {
      const snapshot = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          piRpcStartupFailureSpawner("0.84.3"),
        ),
      );
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "unknown");
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["default"],
      );
      assert.include(snapshot.message ?? "", "could not refresh its models and commands");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a missing binary as not installed", () =>
    Effect.gen(function* () {
      const snapshot = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          makePiProbeSpawner({
            version: "0.84.3",
            spawnFailure: PlatformError.systemError({
              _tag: "NotFound",
              module: "ChildProcess",
              method: "spawn",
            }),
          }),
        ),
      );

      assert.equal(snapshot.installed, false);
      assert.equal(snapshot.status, "error");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("maps Pi RPC inventory into selectable models, commands, and skills", () =>
    Effect.gen(function* () {
      const spawns: Array<PiSpawn> = [];
      const snapshot = yield* checkPiProviderStatus(
        { ...settings, binaryPath: "fake-pi" },
        { PI_TOKEN: "test" },
      ).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          makePiProbeSpawner({
            version: "0.84.3",
            onSpawn: (spawn) => spawns.push(spawn),
            answer: (request) => {
              switch (request["type"]) {
                case "get_state":
                  return {
                    model: { provider: "anthropic", id: "claude", reasoning: true },
                    thinkingLevel: "medium",
                  };
                case "get_available_models":
                  return {
                    models: [
                      {
                        provider: "anthropic",
                        id: "claude",
                        name: "Claude",
                        reasoning: true,
                      },
                      {
                        provider: "team/provider %",
                        id: "org/model with space%2F",
                        name: "Private canonical model",
                        reasoning: false,
                      },
                    ],
                  };
                case "get_commands":
                  return DISCOVERED_COMMANDS;
                default:
                  return undefined;
              }
            },
          }),
        ),
      );

      // The discovery session is an ephemeral, offline `--mode rpc` launch of the
      // configured binary, carrying the caller's environment.
      const rpcSpawn = spawns.find((spawn) => spawn.args.includes("--mode"));
      assert.deepEqual(rpcSpawn?.args, [
        "--mode",
        "rpc",
        "--no-session",
        "--offline",
        "--no-extensions",
      ]);
      assert.equal(rpcSpawn?.env.PI_TOKEN, "test");

      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "authenticated");
      assert.equal(snapshot.auth.type, "pi");
      assert.deepEqual(snapshot.supportedRuntimeModes, [
        "approval-required",
        "auto-accept-edits",
        "full-access",
      ]);
      // Pi's presentation no longer advertises rollback at all, so clients
      // fall back to their default rather than being told "unsupported".
      assert.equal(snapshot.supportsConversationRollback, undefined);
      assert.equal(snapshot.reportsContextWindow, true);

      const model = snapshot.models.find((entry) => entry.slug !== "default");
      assert.equal(model?.slug, "anthropic/claude");
      assert.equal(model?.name, "Claude");
      // A model discovered without a Pi-side default is not pre-selected; the
      // snapshot defers to the user's own settings.json default.
      assert.equal(model?.isDefault, undefined);
      assert.equal(model?.capabilities?.optionDescriptors?.[0]?.id, "thinking");
      // Discovery's session preference is not an existing conversation's applied state.
      assert.equal(model?.capabilities?.optionDescriptors?.[0]?.currentValue, undefined);
      const privateModel = snapshot.models.find(
        (entry) => entry.name === "Private canonical model",
      );
      assert.equal(
        privateModel?.slug,
        encodePiModelSlug("team/provider %", "org/model with space%2F"),
      );
      assert.deepEqual(decodePiModelSlug(privateModel?.slug ?? ""), {
        provider: "team/provider %",
        modelId: "org/model with space%2F",
      });

      assert.deepEqual(
        snapshot.slashCommands?.map((command) => [command.name, command.description]),
        [
          ["compact", "Summarize the conversation and reduce context usage"],
          ["subagents", "List subagents"],
        ],
      );
      assert.deepEqual(snapshot.skills, [
        {
          name: "review",
          description: "Review changes",
          path: "/home/test/.pi/skills/review/SKILL.md",
          scope: "user",
          enabled: true,
        },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("does not spawn Pi at all while disabled", () =>
    Effect.gen(function* () {
      const spawns: Array<PiSpawn> = [];
      const snapshot = yield* checkPiProviderStatus({ ...settings, enabled: false }, {}).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          makePiProbeSpawner({
            version: "0.84.3",
            onSpawn: (spawn) => spawns.push(spawn),
            answer: () => ({ models: [] }),
          }),
        ),
      );

      assert.equal(snapshot.enabled, false);
      assert.equal(snapshot.status, "disabled");
      assert.include(snapshot.message ?? "", "disabled");
      assert.deepEqual(spawns, []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    {
      label: "answers after 6 s",
      versionDelay: "6 seconds",
      status: "ready",
      version: "0.84.3",
      message: "could not refresh its models and commands",
      probesAfterVersion: true,
    },
    {
      label: "never answers",
      versionDelay: "Infinity",
      status: "error",
      version: null,
      message: "Pi CLI is installed but timed out while running `pi --version`.",
      probesAfterVersion: false,
    },
  ] as const)("gives `pi --version` 10 s when it $label", (row) =>
    Effect.gen(function* () {
      const spawned: Array<string> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        const args = ChildProcess.isStandardCommand(command) ? command.args : [];
        spawned.push(args.join(" "));
        return Effect.succeed(
          args.includes("--version")
            ? processHandle({ stdout: "pi 0.84.3\n", answered: Effect.sleep(row.versionDelay) })
            : processHandle({ stderr: "RPC startup failed", exitCode: 1 }),
        );
      });
      const fiber = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.forkChild,
      );
      yield* TestClock.adjust("10 seconds");
      const snapshot = yield* Fiber.join(fiber);
      assert.equal(snapshot.status, row.status);
      assert.equal(snapshot.version, row.version);
      assert.include(snapshot.message ?? "", row.message);
      assert.equal(spawned.length > 1, row.probesAfterVersion);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a known unauthenticated inventory when Pi returns no usable models", () =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner({ models: [] });
      const snapshot = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      assert.equal(snapshot.status, "warning");
      assert.equal(snapshot.auth.status, "unauthenticated");
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["default"],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    {
      label: "a pinned model without credentials",
      version: "1.4.0",
      activeModel: { provider: "openai", id: "gpt-5" },
      authCheck: '{"status":"not_ready","provider":"openai","reason":"credentials_not_configured"}',
      message: "Pi default (openai/gpt-5) has no credentials configured for openai.",
    },
    {
      label: "a pinned model with a runtime --api-key",
      version: "1.4.0",
      launchArgs: "--provider openai --model gpt-5 --api-key fake-key",
      activeModel: { provider: "openai", id: "gpt-5" },
      authCheck: undefined,
      message: "Pi default (openai/gpt-5) uses openai, which has no available models in Pi.",
    },
    {
      label: "a pinned model whose provider auth check cannot find",
      version: "1.4.0",
      activeModel: { provider: "openai", id: "gpt-5" },
      authCheck: '{"status":"not_ready","provider":"openai","reason":"provider_not_found"}',
      message: "Pi default (openai/gpt-5) uses openai, which has no available models in Pi.",
    },
    {
      label: "an uncatalogued model id of a provider with credentials",
      version: "1.4.0",
      activeModel: { provider: "anthropic", id: "claude-next" },
      authCheck: undefined,
      message: undefined,
    },
    {
      label: "an extension model Pi lists as available",
      version: "1.4.0",
      activeModel: { provider: "router", id: "auto" },
      authCheck: undefined,
      message: undefined,
    },
  ])("diagnoses Pi's active model readiness for $label", (row) =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner(
        {
          models: [
            { provider: "anthropic", id: "claude-sonnet-4" },
            { provider: "router", id: "auto" },
          ],
        },
        undefined,
        Effect.void,
        { version: row.version, state: { model: row.activeModel }, authCheck: row.authCheck },
      );
      const snapshot = yield* checkPiProviderStatus({
        ...settings,
        launchArgs: row.launchArgs ?? "",
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "authenticated");
      if (row.message === undefined) assert.isUndefined(snapshot.message);
      else assert.include(snapshot.message ?? "", row.message);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("marks models that only load with Pi extensions as unusable for text generation", () =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner(
        {
          models: [
            { provider: "anthropic", id: "claude-sonnet-4" },
            { provider: "demo", id: "demo-model" },
          ],
        },
        { models: [{ provider: "anthropic", id: "claude-sonnet-4" }] },
      );
      const snapshot = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      assert.deepEqual(
        snapshot.models.map((model) => [model.slug, model.supportsTextGeneration]),
        [
          ["default", undefined],
          ["anthropic/claude-sonnet-4", undefined],
          ["demo/demo-model", false],
        ],
      );
      assert.equal(snapshot.supportsTextGeneration, undefined);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { label: "exits before answering", extensionFreeInventory: exitsWithoutExtensions },
    { label: "lists no models", extensionFreeInventory: { models: [] } },
  ])("makes Pi unusable for text generation when Pi without extensions $label", (row) =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner(
        { models: [{ provider: "demo", id: "extension-model" }] },
        row.extensionFreeInventory,
      );
      const snapshot = yield* checkPiProviderStatus({
        ...settings,
        launchArgs: "--provider demo --model extension-model",
        customModels: ["local/custom-alias"],
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "authenticated");
      // Pi default and custom models still run in chat, so the picker keeps them.
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["default", "demo/extension-model", "local/custom-alias"],
      );
      assert.equal(snapshot.supportsTextGeneration, false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves normal discovery when the extension-free model listing times out", () =>
    Effect.gen(function* () {
      const modelRequested = yield* Deferred.make<void>();
      const spawner = yield* piDiscoverySpawner(
        { models: [{ provider: "demo", id: "demo-model" }] },
        null,
        Deferred.succeed(modelRequested, undefined).pipe(Effect.asVoid),
      );
      const fiber = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.forkChild,
      );
      yield* Deferred.await(modelRequested);
      yield* TestClock.adjust("5 seconds");
      const snapshot = yield* Fiber.join(fiber);
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "authenticated");
      assert.deepEqual(
        snapshot.models.map((model) => [model.slug, model.supportsTextGeneration]),
        [
          ["default", undefined],
          ["demo/demo-model", undefined],
        ],
      );
      assert.equal(snapshot.supportsTextGeneration, undefined);
      assert.include(
        snapshot.slashCommands.map((command) => command.name),
        "compact",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("advertises a model's service tiers beside its thinking levels", () =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner({
        models: [
          {
            provider: "columbia-codex",
            id: "gpt-6.1-sol",
            reasoning: true,
            serviceTiers: [
              { id: "priority", name: "Fast", description: "2x speed, increased usage" },
              { id: "ultrafast", name: "Ultrafast" },
            ],
          },
          { provider: "anthropic", id: "claude-sonnet-4", reasoning: true },
        ],
      });
      const snapshot = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const descriptors = (slug: string) =>
        snapshot.models.find((model) => model.slug === slug)?.capabilities?.optionDescriptors ?? [];
      assert.deepEqual(
        descriptors("columbia-codex/gpt-6.1-sol").map((descriptor) => descriptor.id),
        ["thinking", "serviceTier"],
      );
      assert.deepEqual(descriptors("columbia-codex/gpt-6.1-sol")[1], {
        id: "serviceTier",
        label: "Service Tier",
        type: "select",
        options: [
          { id: "default", label: "Standard", isDefault: true },
          { id: "priority", label: "Fast", description: "2x speed, increased usage" },
          { id: "ultrafast", label: "Ultrafast" },
        ],
        currentValue: "default",
      });
      assert.deepEqual(
        descriptors("anthropic/claude-sonnet-4").map((descriptor) => descriptor.id),
        ["thinking"],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  // SCIENT-FORK:START — Scient's discovery runs without extensions, so no project-trust dialog
  // can block it and project models stay listed.
  it.effect.each([
    {
      launchArgs: "",
      startupDialog: true,
      models: ["default", "anthropic/claude-opus", "project/local-model"],
    },
    {
      launchArgs: "--approve",
      startupDialog: true,
      models: ["default", "anthropic/claude-opus", "project/local-model"],
    },
    {
      launchArgs: "",
      startupDialog: false,
      models: ["default", "anthropic/claude-opus", "project/local-model"],
    },
  ])(
    "keeps project trust unless a startup dialog blocks discovery (dialog: $startupDialog, launch args '$launchArgs')",
    (row) =>
      Effect.gen(function* () {
        const spawner = yield* piDiscoverySpawner(
          {
            models: [
              { provider: "anthropic", id: "claude-opus" },
              { provider: "project", id: "local-model" },
            ],
          },
          undefined,
          undefined,
          {
            startupDialog: row.startupDialog,
            declinedProjectInventory: { models: [{ provider: "anthropic", id: "claude-opus" }] },
          },
        );
        const snapshot = yield* checkPiProviderStatus({
          ...settings,
          launchArgs: row.launchArgs,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        assert.deepEqual(
          snapshot.models.map((model) => model.slug),
          row.models,
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  // SCIENT-FORK:END

  // regression: #18498 a malformed model inventory must not restore stale Pi models
  it.effect.each([
    ["missing models", {}],
    ["missing model id", { models: [{ provider: "anthropic" }] }],
    [
      "mixed valid and invalid models",
      { models: [{ provider: "anthropic", id: "claude-sonnet-4" }, { provider: "openrouter" }] },
    ],
  ] as const)("reports unknown authentication when Pi discovery returns %s", (_label, inventory) =>
    Effect.gen(function* () {
      const spawner = yield* piDiscoverySpawner(inventory);
      const snapshot = yield* checkPiProviderStatus(settings).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "unknown");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
