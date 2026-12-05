import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { OmpSettings } from "@t3tools/contracts";

import { makeOmpRpcClient } from "effect-omp-rpc/client";
import {
  OmpRpcCommandError,
  OmpRpcFrameTooLargeError,
  OmpRpcProcessExitedError,
  type OmpRpcError,
} from "effect-omp-rpc/errors";
import type { OmpRpcResponse } from "effect-omp-rpc/schema";

import { makeOmpScriptedWire } from "./omp/OmpCaptureReplay.testFixtures.ts";
import { makeOmpExecutableGate, OmpExecutableGate } from "./omp/OmpExecutableGate.ts";
import { makeOmpRedaction, makeOmpRpcProcess, type OmpRpcProcess } from "./omp/OmpRpcProcess.ts";
import { checkOmpProviderStatus, type OmpProcessFactory } from "./OmpProvider.ts";
import { ompTarget } from "./omp/OmpTarget.ts";
import { scientAgentTarget } from "./scient/ScientAgentTarget.ts";

const response = (command: string, data: unknown = {}): OmpRpcResponse => ({
  id: "status-request",
  type: "response",
  command,
  success: true,
  data,
});

const settings = Schema.decodeSync(OmpSettings)({
  enabled: true,
  binaryPath: "omp",
  homePath: "",
  profile: "",
});

const process = (overrides: Partial<OmpRpcProcess> = {}): OmpRpcProcess => ({
  version: "18.2.8",
  runtimeVersion: "18.2.8",
  ready: Effect.succeed({
    type: "ready" as const,
    protocolVersion: 1,
    supportedProtocolVersions: [1, 2],
    maxFrameBytes: 1_048_576,
    maxReassembledFrameBytes: 67_108_864,
  }),
  events: Stream.empty,
  flushEvents: () => Effect.void,
  command: () => Effect.succeed(response("command")),
  prompt: () => Effect.succeed(response("prompt", { agentInvoked: true })),
  steer: () => Effect.succeed(response("steer")),
  followUp: () => Effect.succeed(response("follow_up")),
  abort: () => Effect.succeed(response("abort")),
  getState: () => Effect.succeed({ isStreaming: false, isCompacting: false }),
  getModels: () =>
    Effect.succeed({
      models: [
        {
          provider: "anthropic",
          id: "claude-test",
          name: "Claude Test",
          reasoning: true,
          thinkingLevels: ["high"],
          input: ["text", "image"],
        },
      ],
    }),
  getCommands: () =>
    Effect.succeed({
      commands: [
        { name: "help", description: "Help", source: "builtin" },
        { name: "compact", description: "Compact", source: "builtin" },
        { name: "new", description: "New", source: "builtin" },
        { name: "export", description: "Export", source: "builtin" },
      ],
    }),
  setModel: () => Effect.succeed(response("set_model")),
  setThinkingLevel: () => Effect.succeed(response("set_thinking_level")),
  compact: () => Effect.succeed(response("compact")),
  switchSession: () => Effect.succeed({ cancelled: false }),
  setSubagentSubscription: () => Effect.succeed(response("set_subagent_subscription")),
  setEventFilter: (events) => Effect.succeed({ events: events === null ? null : [...events] }),
  limits: Effect.succeed({ maxFrameBytes: 1_048_576, maxReassembledFrameBytes: 67_108_864 }),
  setHostTools: () => Effect.succeed(response("set_host_tools")),
  setHostUriSchemes: () => Effect.succeed(response("set_host_uri_schemes")),
  extensionUiResponse: () => Effect.void,
  hostToolUpdate: () => Effect.void,
  hostToolResult: () => Effect.void,
  hostUriResult: () => Effect.void,
  close: () => Effect.void,
  shutdown: Effect.succeed({ code: 0, forced: false, stderrTail: "" }),
  redaction: makeOmpRedaction(undefined, []),
  ...overrides,
});

describe("Oh My Pi provider status", () => {
  it.effect("does not probe a disabled provider", () =>
    Effect.gen(function* () {
      let probes = 0;
      const result = yield* checkOmpProviderStatus(
        ompTarget,
        { ...settings, enabled: false },
        {},
        () =>
          Effect.sync(() => {
            probes += 1;
            return process();
          }),
      );
      expect(probes).toBe(0);
      expect(result.status).toBe("disabled");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports models while hiding mutating and unsupported commands", () =>
    Effect.gen(function* () {
      const result = yield* checkOmpProviderStatus(ompTarget, settings, {}, () =>
        Effect.succeed(process()),
      );
      expect(result.reportsContextWindow).toBe(true);
      expect(result.status).toBe("ready");
      expect(result.auth).toEqual({ status: "unknown", required: false });
      expect(result.message).toBeUndefined();
      expect(result.models.map((model) => model.slug)).toEqual(["anthropic/claude-test"]);
      expect(result.slashCommands?.map((command) => command.name)).toEqual(["help", "compact"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each(
    ([null, "invalid"] as const).map((contextWindow) => ({
      caseTitle: `handles native context capacity ${String(contextWindow)} through the real RPC client`,
      contextWindow,
    })),
  )("$caseTitle", ({ contextWindow }) =>
    Effect.gen(function* () {
      const result = yield* checkOmpProviderStatus(ompTarget, settings, {}, () =>
        Effect.gen(function* () {
          const wire = yield* makeOmpScriptedWire((command) =>
            command.type === "get_available_models"
              ? {
                  type: "response",
                  id: command.id,
                  command: command.type,
                  success: true,
                  data: {
                    models: [
                      {
                        provider: "native",
                        id: "unknown",
                        contextWindow,
                        input: ["text", "image"],
                      },
                      {
                        provider: "native",
                        id: "known",
                        contextWindow: 128000,
                        input: ["text"],
                      },
                    ],
                  },
                }
              : undefined,
          );
          const client = yield* makeOmpRpcClient(wire.io);
          return {
            ...client,
            version: "18.2.8",
            runtimeVersion: "18.2.8",
            shutdown: Effect.succeed({ code: 0, forced: false, stderrTail: "" }),
            redaction: makeOmpRedaction(undefined, []),
          };
        }),
      );
      if (contextWindow === null) {
        expect(result.status).toBe("ready");
        expect(result.message).toBeUndefined();
        expect(result.models.map((model) => model.slug)).toEqual([
          "native/unknown",
          "native/known",
        ]);
      } else {
        expect(result.status).toBe("error");
        expect(result.message).toContain("Refresh the provider in Settings");
        expect(result.message).not.toContain("RPC");
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("labels custom-model providers with their connection name", () =>
    Effect.gen(function* () {
      const result = yield* checkOmpProviderStatus(ompTarget, settings, {}, () =>
        Effect.succeed(
          process({
            getModels: () =>
              Effect.succeed({
                models: [
                  { provider: "anthropic", id: "claude-test", name: "Claude Test" },
                  { provider: "scient_openrouter", id: "glm", name: "GLM" },
                ],
              }),
            modelProviderLabel: (provider) =>
              provider === "scient_openrouter" ? "OpenRouter" : undefined,
          }),
        ),
      );
      expect(result.models.map((model) => [model.slug, model.subProvider] as const)).toEqual([
        ["anthropic/claude-test", "anthropic"],
        ["scient_openrouter/glm", "OpenRouter"],
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves custom-model readiness reported by the process wrapper", () =>
    Effect.gen(function* () {
      const result = yield* checkOmpProviderStatus(ompTarget, settings, {}, () =>
        Effect.succeed(
          process({
            assessModelConnections: () => [
              {
                connectionId: "fixture",
                modelId: "model",
                configurationKey: "fixture-key",
                state: "available",
                contextWindow: 128000,
                maxOutputTokens: 4096,
                source: "manual",
              },
            ],
          }),
        ),
      );
      expect(result.modelConnections).toEqual([
        {
          connectionId: "fixture",
          modelId: "model",
          configurationKey: "fixture-key",
          state: "available",
          contextWindow: 128000,
          maxOutputTokens: 4096,
          source: "manual",
        },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("Oh My Pi provider discovery errors", () => {
  const failingModels = (error: OmpRpcError) => () =>
    Effect.succeed(process({ getModels: () => Effect.fail(error) }));

  it.effect("says how to add a model when the agent exits for lack of one", () =>
    Effect.gen(function* () {
      const exited = new OmpRpcProcessExitedError({ detail: "RPC stdout ended." });
      const result = yield* checkOmpProviderStatus(ompTarget, settings, {}, () =>
        Effect.succeed(
          process({
            getModels: () => Effect.fail(exited),
            getCommands: () => Effect.fail(exited),
            shutdown: Effect.succeed({
              code: 1,
              forced: false,
              stderrTail: "No models available. Use /login or set an API key environment variable.",
            }),
          }),
        ),
      );
      expect(result.status).toBe("warning");
      expect(result.installed).toBe(true);
      expect(result.version).toBe("18.2.8");
      expect(result.message).toBe(
        "Oh My Pi has no models yet. Add a custom model, or sign in to a model provider in Oh My Pi.",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps reporting any other exit as a failure", () =>
    Effect.gen(function* () {
      const exited = new OmpRpcProcessExitedError({ detail: "RPC stdout ended." });
      const result = yield* checkOmpProviderStatus(ompTarget, settings, {}, () =>
        Effect.succeed(
          process({
            getModels: () => Effect.fail(exited),
            getCommands: () => Effect.fail(exited),
            shutdown: Effect.succeed({
              code: 1,
              forced: false,
              stderrTail: "panic: out of memory",
            }),
          }),
        ),
      );
      expect(result.status).toBe("error");
      expect(result.message).toBe("Oh My Pi exited during the check: RPC stdout ended.");
      expect(result.checkFailure).toBe("exit");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("names a command that timed out", () =>
    Effect.gen(function* () {
      const result = yield* checkOmpProviderStatus(
        ompTarget,
        settings,
        {},
        failingModels(
          new OmpRpcCommandError({
            command: "get_available_models",
            requestId: "2",
            code: "timeout",
            detail: "RPC command get_available_models timed out after 30000 ms.",
          }),
        ),
      );
      expect(result.message).toBe("Oh My Pi did not answer get_available_models in time.");
      expect(result.installed).toBe(true);
      expect(result.checkFailure).toBe("command_timeout");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("names an outbound frame over the agent's limit", () =>
    Effect.gen(function* () {
      const result = yield* checkOmpProviderStatus(
        ompTarget,
        settings,
        {},
        failingModels(
          new OmpRpcFrameTooLargeError({
            frameType: "get_available_models",
            frameBytes: 2_000_000,
            limitBytes: 1_048_576,
          }),
        ),
      );
      expect(result.message).toContain("above the agent's 1048576 byte frame limit");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("names a protocol violation read through the real client", () =>
    Effect.gen(function* () {
      const result = yield* checkOmpProviderStatus(ompTarget, settings, {}, () =>
        Effect.gen(function* () {
          // A second ready frame in place of the model list is fatal.
          const wire = yield* makeOmpScriptedWire((command) =>
            command.type === "get_available_models"
              ? {
                  type: "ready",
                  protocolVersion: 1,
                  supportedProtocolVersions: [1, 2],
                  maxFrameBytes: 1_048_576,
                  maxReassembledFrameBytes: 67_108_864,
                }
              : undefined,
          );
          const client = yield* makeOmpRpcClient(wire.io);
          return {
            ...client,
            version: "18.3.1",
            runtimeVersion: "18.3.1",
            shutdown: Effect.succeed({ code: 0, forced: false, stderrTail: "" }),
            redaction: makeOmpRedaction(undefined, []),
          };
        }),
      );
      expect(result.message).toBe(
        "Oh My Pi sent output Scient could not read: RPC emitted a second ready frame.",
      );
      expect(result.checkFailure).toBe("parse");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("Oh My Pi provider executable checks", () => {
  /** The real process factory, so the version probe spawns through the given spawner. */
  const realProcess = Effect.map(
    makeOmpExecutableGate(),
    (gate): OmpProcessFactory =>
      (options) =>
        makeOmpRpcProcess(options).pipe(Effect.provideService(OmpExecutableGate, gate)),
  );

  /** A spawner whose version probe prints `stdout` and exits 0. */
  const versionProbe = (stdout: string) =>
    ChildProcessSpawner.make(() =>
      Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          exitStatus: Effect.map(Effect.succeed(ChildProcessSpawner.ExitCode(0)), (code) => ({
            _tag: "Exited" as const,
            code,
          })),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.make(new TextEncoder().encode(stdout)),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      ),
    );

  it.effect.each([
    { caseTitle: "Oh My Pi is not found on PATH", target: ompTarget, managed: false },
    {
      caseTitle: "Scient Agent's managed path is missing",
      target: scientAgentTarget,
      managed: true,
    },
  ])("says the agent is not installed when $caseTitle", ({ target, managed }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-omp-missing-" });
      const binaryPath = managed
        ? path.join(root, "provider-runtimes", target.stateNamespace, "versions", "0.1.0", "agent")
        : "omp";
      const result = yield* checkOmpProviderStatus(
        target,
        { enabled: true, binaryPath },
        { PATH: root },
        yield* realProcess,
      );
      expect(result.status).toBe("error");
      expect(result.installed).toBe(false);
      expect(result.message).toBe(
        `${target.name} is not installed or its executable could not be found.`,
      );
      expect(result.checkFailure).toBe("start_failed");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), TestClock.withLive),
  );

  it.effect(
    "reports a failed version check when the executable exists but what it runs is missing",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-omp-shim-" });
        // A launcher shim whose runtime is not installed: spawning it reports "not found".
        const shim = path.join(root, "omp.cmd");
        yield* fs.writeFileString(shim, "@node %~dp0omp.js %*\r\n");
        const result = yield* checkOmpProviderStatus(
          ompTarget,
          { enabled: true, binaryPath: shim },
          { PATH: root },
          yield* realProcess,
        ).pipe(
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.make(() =>
              Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "ChildProcess",
                  method: "spawn",
                  description: "ENOENT",
                }),
              ),
            ),
          ),
        );
        expect(result.status).toBe("error");
        expect(result.installed).toBe(true);
        expect(result.message).toBe("Oh My Pi version verification failed.");
        expect(result.checkFailure).toBe("version_failed");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), TestClock.withLive),
  );

  it.effect("still reports a failed version check for an executable that will not run", () =>
    Effect.gen(function* () {
      const result = yield* checkOmpProviderStatus(
        ompTarget,
        settings,
        { PATH: "/usr/bin" },
        yield* realProcess,
      ).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "ChildProcess",
                method: "spawn",
                description: "EACCES",
              }),
            ),
          ),
        ),
      );
      expect(result.status).toBe("error");
      expect(result.installed).toBe(true);
      expect(result.message).toBe("Oh My Pi version verification failed.");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("names a version probe that outlived its limit, as a cold start on Windows can", () =>
    Effect.gen(function* () {
      const spawned = yield* Deferred.make<void>();
      const hangingProbe = ChildProcessSpawner.make(() =>
        Deferred.succeed(spawned, undefined).pipe(
          Effect.as(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1),
              exitCode: Effect.never,
              exitStatus: Effect.map(Effect.never, (code) => ({ _tag: "Exited" as const, code })),
              isRunning: Effect.succeed(true),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.never,
              stderr: Stream.never,
              all: Stream.never,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          ),
        ),
      );
      const check = yield* checkOmpProviderStatus(
        ompTarget,
        settings,
        { PATH: "/usr/bin" },
        yield* realProcess,
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, hangingProbe),
        Effect.forkChild,
      );
      yield* Deferred.await(spawned);
      yield* TestClock.adjust("19 seconds");
      expect(check.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 second");
      const result = yield* Fiber.join(check);
      expect(result.status).toBe("error");
      expect(result.installed).toBe(true);
      expect(result.checkFailure).toBe("version_timeout");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("still names the supported releases for an executable of the wrong version", () =>
    Effect.gen(function* () {
      const result = yield* checkOmpProviderStatus(
        ompTarget,
        settings,
        { PATH: "/usr/bin" },
        yield* realProcess,
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, versionProbe("omp/1.0.0\n")),
      );
      expect(result.status).toBe("error");
      expect(result.installed).toBe(true);
      expect(result.message).toBe(ompTarget.unsupportedDetail);
      expect(result.requiresAppUpdate).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("asks for a newer Scient when a Scient Agent release speaks only newer protocols", () =>
    Effect.gen(function* () {
      const result = yield* checkOmpProviderStatus(
        scientAgentTarget,
        settings,
        { PATH: "/usr/bin" },
        yield* realProcess,
      ).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          versionProbe(
            `${JSON.stringify({
              product: "scient-agent",
              version: "3.0.0",
              upstream: { name: "oh-my-pi", version: "24.0.0" },
              rpcProtocolVersions: [3],
            })}\n`,
          ),
        ),
      );
      expect(result.status).toBe("error");
      expect(result.message).toBe(scientAgentTarget.newerAppDetail);
      expect(result.requiresAppUpdate).toBe(true);
      expect(result.checkFailure).toBe("version_failed");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
