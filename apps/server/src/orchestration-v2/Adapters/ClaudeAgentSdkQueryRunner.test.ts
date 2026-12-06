// @effect-diagnostics nodeBuiltinImport:off -- the fake CLI and its leftover child are real processes.
import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
// SCIENT-FORK:START — Scient Extensions connectors.
import { ConnectorId, ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
// SCIENT-FORK:END
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
// SCIENT-FORK:START — Scient Extensions connectors.
import * as Option from "effect/Option";
// SCIENT-FORK:END
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { AgentScope } from "@t3tools/shared/AgentScope";
import { ProviderEventLoggers } from "@t3tools/provider-core/server/ProviderEventLoggers";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { signalProcessGroup } from "@t3tools/provider-core/server/processGroup";
import * as PortScanner from "../../preview/PortScanner.ts";
import {
  // SCIENT-FORK:START — Scient Extensions connectors.
  CLAUDE_NATIVE_MCP_DISCOVERY_TIMEOUT,
  // SCIENT-FORK:END
  ClaudeAgentSdkQueryRunner,
  type ClaudeAgentSdkQueryOpenInput,
  layerQueryRunner,
  makeClaudeDescendantPoll,
  spawnClaudeProcessGroup,
} from "./ClaudeAdapterV2.ts";
// SCIENT-FORK:START — Scient Extensions connectors.
import * as ExtensionDeliveryReceipts from "../../scient/extensions/ExtensionDeliveryReceipts.ts";
import * as ConnectorSessionDelivery from "../../scient/extensions/ConnectorSessionDelivery.ts";
import { ExtensionDeliveryReceipts as ExtensionDeliveryReceiptsTag } from "../../scient/extensions/ExtensionsServices.ts";
import type { McpConnectorRegistrationReporter } from "@t3tools/provider-core/server/mcpSession";
// SCIENT-FORK:END

vi.mock("@anthropic-ai/claude-agent-sdk", { spy: true });

const FORK_SESSION_ID = "11111111-1111-4111-8111-111111111111";

const sessionEntry = (uuid: string, parentUuid: string | null, message: unknown) => ({
  type: parentUuid === null ? "user" : "assistant",
  uuid,
  parentUuid,
  sessionId: FORK_SESSION_ID,
  cwd: "/repo",
  isSidechain: false,
  timestamp: "2026-10-01T00:00:00.000Z",
  message,
});

const writeClaudeSession = Effect.fnUntraced(function* (
  configDir: string,
  entries: ReadonlyArray<unknown> = [
    sessionEntry("aaaaaaaa-0000-4000-8000-000000000001", null, { role: "user", content: "hello" }),
    sessionEntry("aaaaaaaa-0000-4000-8000-000000000002", "aaaaaaaa-0000-4000-8000-000000000001", {
      role: "assistant",
      content: [{ type: "text", text: "hi" }],
    }),
  ],
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectDir = path.join(configDir, "projects", "-repo");
  yield* fileSystem.makeDirectory(projectDir, { recursive: true });
  yield* fileSystem.writeFileString(
    path.join(projectDir, `${FORK_SESSION_ID}.jsonl`),
    entries.map((line) => JSON.stringify(line)).join("\n"),
  );
  return projectDir;
});

const forkRunnerLayer = layerQueryRunner.pipe(
  Layer.provide(PortScanner.layerTest),
  Layer.provide(Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined })),
);

it.effect("forks a session stored under the instance's own CLAUDE_CONFIG_DIR", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-fork-config-",
      });
      const projectDir = yield* writeClaudeSession(configDir);
      const hostConfigDir = (yield* HostProcess.Environment).CLAUDE_CONFIG_DIR;
      const inProcessFork = vi.spyOn(ClaudeSdk, "forkSession");
      yield* Effect.addFinalizer(() => Effect.sync(() => inProcessFork.mockRestore()));

      const runner = yield* ClaudeAgentSdkQueryRunner;
      const forked = yield* runner.forkSession({
        sessionId: FORK_SESSION_ID,
        options: { dir: "/repo" },
        environment: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
        threadId: ThreadId.make("thread-fork-config-dir"),
        providerSessionId: ProviderSessionId.make("session-fork-config-dir"),
      });

      assert.notEqual(forked.sessionId, FORK_SESSION_ID);
      const transcript = yield* fileSystem.readFileString(
        path.join(projectDir, `${forked.sessionId}.jsonl`),
      );
      assert.include(transcript, '"content":"hello"');
      assert.include(transcript, '"text":"hi"');
      const inheritedHead = transcript
        .trim()
        .split("\n")
        .findLast((line) => line.includes('"type":"assistant"'))
        ?.match(/"uuid"\s*:\s*"([^"]+)"/)?.[1];
      assert.isString(inheritedHead);
      assert.equal(forked.headMessageId, inheritedHead);
      assert.equal((yield* HostProcess.Environment).CLAUDE_CONFIG_DIR, hostConfigDir);
      assert.equal(inProcessFork.mock.calls.length, 0);
    }).pipe(Effect.provide(forkRunnerLayer)),
  ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

const realQueryRunner = layerQueryRunner.pipe(
  Layer.provide(PortScanner.layerTest),
  Layer.provide(
    Layer.succeed(ProviderEventLoggers, {
      native: undefined,
      canonical: undefined,
    }),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const resumedMcpQueryInput = {
  threadId: ThreadId.make("thread-restart-registration"),
  providerSessionId: ProviderSessionId.make("session-restart-registration"),
  options: {
    resume: FORK_SESSION_ID,
    model: "claude-sonnet-4-6",
    tools: [],
    permissionMode: "default",
    mcpServers: {
      "t3-code": {
        type: "http",
        url: "http://localhost:3773/mcp",
        headers: { Authorization: "Bearer test-mcp-credential" },
      },
    },
  },
} satisfies ClaudeAgentSdkQueryOpenInput;

it.effect("resumes a session whose history exceeds the status-probe output limit", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const configDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-claude-large-history-",
    });
    yield* writeClaudeSession(configDir, [
      sessionEntry("aaaaaaaa-0000-4000-8000-000000000001", null, {
        role: "user",
        content: "x".repeat(9 * 1024 * 1024),
      }),
    ]);
    const querySpy = vi
      .spyOn(ClaudeSdk, "query")
      .mockImplementation(() => ({ close: vi.fn() }) as unknown as ClaudeSdk.Query);
    yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
    const runner = yield* ClaudeAgentSdkQueryRunner;
    const { mcpServers: _mcpServers, ...options } = resumedMcpQueryInput.options;
    const session = yield* runner.open({
      ...resumedMcpQueryInput,
      resume: true,
      options: { ...options, cwd: "/repo", env: { ...process.env, CLAUDE_CONFIG_DIR: configDir } },
    });
    yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
    assert.equal(querySpy.mock.calls.length, 1);
    assert.equal(querySpy.mock.calls[0]?.[0].options?.resume, FORK_SESSION_ID);
  }).pipe(Effect.provide(Layer.merge(realQueryRunner, NodeServices.layer))),
);

it.effect("reopens a stalled MCP registration before delivering the resumed prompt", () =>
  Effect.gen(function* () {
    const registrationStarted = Promise.withResolvers<void>();
    const disposalStarted = Promise.withResolvers<void>();
    const finishDisposal = Promise.withResolvers<void>();
    const prompts: AsyncIterable<ClaudeSdk.SDKUserMessage>[] = [];
    const firstClose = vi.fn();
    const secondClose = vi.fn();
    const firstRegistration = vi.fn(() => {
      registrationStarted.resolve();
      return new Promise<ClaudeSdk.McpSetServersResult>(() => {});
    });
    const secondRegistration = vi.fn(async () => ({
      added: ["t3-code"],
      removed: [],
      errors: {},
    }));
    const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(({ prompt }) => {
      assert.notTypeOf(prompt, "string");
      if (typeof prompt === "string") throw new Error("Expected streaming input");
      prompts.push(prompt);
      return {
        initializationResult: async () => ({}),
        setMcpServers: prompts.length === 1 ? firstRegistration : secondRegistration,
        close: prompts.length === 1 ? firstClose : secondClose,
        [Symbol.asyncDispose]: async () => {
          firstClose();
          disposalStarted.resolve();
          await finishDisposal.promise;
        },
      } as unknown as ClaudeSdk.Query;
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
    const runner = yield* ClaudeAgentSdkQueryRunner;
    const opening = yield* runner.open(resumedMcpQueryInput).pipe(Effect.forkChild);
    yield* Effect.promise(() => registrationStarted.promise);
    yield* TestClock.adjust("90 seconds");
    yield* Effect.promise(() => disposalStarted.promise);
    assert.equal(querySpy.mock.calls.length, 1);
    finishDisposal.resolve();
    const session = yield* Fiber.join(opening);
    yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));

    assert.equal(firstClose.mock.calls.length, 1);
    assert.equal(secondClose.mock.calls.length, 0);
    assert.equal(querySpy.mock.calls.length, 2);
    for (const [call] of querySpy.mock.calls) {
      assert.equal(call.options?.resume, FORK_SESSION_ID);
      assert.isUndefined(call.options?.mcpServers);
    }
    assert.deepEqual(secondRegistration.mock.calls, [[resumedMcpQueryInput.options.mcpServers]]);
    const message = {
      type: "user",
      message: { role: "user", content: "Continue where you left off." },
      parent_tool_use_id: null,
      session_id: FORK_SESSION_ID,
    } satisfies ClaudeSdk.SDKUserMessage;
    yield* session.offer(message);
    assert.isTrue((yield* Effect.promise(() => prompts[0]![Symbol.asyncIterator]().next())).done);
    const delivered = yield* Effect.promise(() => prompts[1]![Symbol.asyncIterator]().next());
    assert.deepEqual(delivered.value, message);
    assert.isFalse(delivered.done);
  }).pipe(Effect.provide(realQueryRunner)),
);

it.effect.each([
  { case: "a readable rule list", errors: undefined, readable: true },
  { case: "a settings file Claude skipped", errors: [{ file: "settings.json" }], readable: false },
])("reads Claude's permission rules only when no settings file was skipped: $case", (testCase) =>
  Effect.gen(function* () {
    const rules = [{ behavior: "deny" as const, rule: "mcp__probe__redeploy" }];
    const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(
      () =>
        ({
          close: vi.fn(),
          request: async () => ({
            response:
              "response" in testCase
                ? testCase.response
                : { state: { rules, errors: testCase.errors } },
          }),
        }) as unknown as ClaudeSdk.Query,
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
    const runner = yield* ClaudeAgentSdkQueryRunner;
    const { mcpServers: _mcpServers, ...options } = resumedMcpQueryInput.options;
    const session = yield* runner.open({ ...resumedMcpQueryInput, options });
    yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
    const exit = yield* Effect.exit(session.listPermissionRules);
    if (testCase.readable) assert.deepEqual(exit, Exit.succeed(rules));
    else assert.isTrue(Exit.isFailure(exit));
  }).pipe(Effect.provide(realQueryRunner)),
);

// SCIENT-FORK:START — Scient Extensions connectors.
describe("Scient connectors and provider-native MCP servers", () => {
  const http = (url: string) => ({
    type: "http" as const,
    url,
    headers: { Authorization: "Bearer session-token" },
  });
  const mcpServers = {
    scient: http("http://127.0.0.1:1/mcp"),
    github: http("http://127.0.0.1:1/mcp/connectors/con_github0001"),
    linear: http("http://127.0.0.1:1/mcp/connectors/con_linear0001"),
  };
  const threadId = ThreadId.make("thread-native-collision");
  type Status = ReadonlyArray<{ name: string; status: "connected"; source: string }>;
  type Registration = { added: string[]; removed: string[]; errors: Record<string, string> };
  const registeredOk = async (): Promise<Registration> => ({ added: [], removed: [], errors: {} });
  const collision = (name: string): Status => [{ name, status: "connected", source: "project" }];

  /** Replaces only the SDK boundary; every open goes through the production runner. */
  const stubSdk = Effect.fnUntraced(function* () {
    const setMcpServers =
      vi.fn<(servers: Record<string, unknown>) => Promise<Registration>>(registeredOk);
    const mcpServerStatus = vi.fn<() => Promise<Status>>(async () => []);
    const query = vi.spyOn(ClaudeSdk, "query").mockReturnValue({
      initializationResult: async () => ({}),
      setMcpServers,
      mcpServerStatus,
    } as unknown as ClaudeSdk.Query);
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    return { setMcpServers, mcpServerStatus };
  });

  /**
   * The production receipt store and the per-credential tracker the session
   * manager puts on the MCP config, for a credential that delivered both.
   */
  const makeReceipt = Effect.gen(function* () {
    const receipts = yield* ExtensionDeliveryReceipts.make;
    const delivery = yield* ConnectorSessionDelivery.make.pipe(
      Effect.provideService(ExtensionDeliveryReceiptsTag, receipts),
    );
    const entry = (serverName: string) => ({
      kind: "connector" as const,
      connectorId: ConnectorId.make(`con_${serverName}0001`),
      serverName,
      displayName: serverName,
    });
    yield* receipts.record({
      threadId,
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      providerSessionId: "credential-1",
      issuedAt: "2026-10-21T00:00:00.000Z",
      delivered: [entry("github"), entry("linear")],
      skipped: [],
    });
    return {
      begin: delivery.registrationTrackerFor({ threadId, providerSessionId: "credential-1" }),
      current: Effect.map(receipts.get(threadId), (receipt) => {
        const value = Option.getOrUndefined(receipt);
        return {
          delivered: value?.delivered.map((delivered) => delivered.serverName),
          skipped: value?.skipped.map(({ entry: skipped, reason }) => [skipped.serverName, reason]),
        };
      }),
    };
  });

  const open = (
    beginRegistration?: Effect.Effect<McpConnectorRegistrationReporter>,
    extra?: {
      readonly cwd?: string;
      readonly settingsServerNames?: ReadonlyArray<string>;
      readonly cachedNativeServerNames?: ReadonlyArray<string>;
    },
  ) =>
    Effect.gen(function* () {
      const runner = yield* ClaudeAgentSdkQueryRunner;
      return yield* runner.open({
        threadId,
        providerSessionId: ProviderSessionId.make("session-native-collision"),
        options: {
          sessionId: "native-session-collision",
          model: "claude-sonnet-4-6",
          tools: [],
          permissionMode: "default",
          mcpServers,
          ...(extra?.cwd === undefined ? {} : { cwd: extra.cwd }),
        },
        ...(beginRegistration === undefined
          ? {}
          : {
              yieldToNativeServers: {
                serverNames: ["github", "linear"],
                ...(extra?.settingsServerNames === undefined
                  ? {}
                  : { settingsServerNames: extra.settingsServerNames }),
                ...(extra?.cachedNativeServerNames === undefined
                  ? {}
                  : { cachedNativeServerNames: extra.cachedNativeServerNames }),
                beginRegistration,
              },
            }),
      });
    }).pipe(Effect.provide(realQueryRunner));

  /** A promise the test settles, plus a signal that the runner is waiting on it. */
  const gate = <A>() => {
    let settle!: (value: A) => void;
    const promise = new Promise<A>((resolve) => (settle = resolve));
    let entered!: () => void;
    const reached = new Promise<void>((resolve) => (entered = resolve));
    return {
      wait: () => (entered(), promise),
      reached: Effect.promise(() => reached),
      settle: (value: A) => Effect.sync(() => settle(value)),
    };
  };

  it.effect("leaves a connector unregistered when the workspace configures that name", () =>
    Effect.gen(function* () {
      const sdk = yield* stubSdk();
      // Cold start: nothing is known about this workspace until the CLI reports it.
      sdk.mcpServerStatus.mockResolvedValue([
        ...collision("github"),
        { name: "notes", status: "connected", source: "user" },
      ]);
      const receipt = yield* makeReceipt;

      yield* open(receipt.begin);

      assert.deepEqual(sdk.setMcpServers.mock.calls, [
        [{ scient: mcpServers.scient, linear: mcpServers.linear }],
      ]);
      assert.deepEqual(yield* receipt.current, {
        delivered: ["linear"],
        skipped: [["github", "name-collision"]],
      });
    }),
  );

  it.effect("registers every server unchanged when no connector can yield", () =>
    Effect.gen(function* () {
      const sdk = yield* stubSdk();

      yield* open();

      assert.equal(sdk.mcpServerStatus.mock.calls.length, 0);
      assert.deepEqual(sdk.setMcpServers.mock.calls, [[mcpServers]]);
    }),
  );

  it.effect(
    "withholds only colliding cached/settings names when mcpServerStatus fails and registers the rest",
    () =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        sdk.mcpServerStatus.mockRejectedValue(new Error("mcp_status failed"));
        const receipt = yield* makeReceipt;

        yield* open(receipt.begin, {
          cwd: "/workspace/fallback-error",
          settingsServerNames: ["github"],
        });

        assert.deepEqual(sdk.setMcpServers.mock.calls, [
          [{ scient: mcpServers.scient, linear: mcpServers.linear }],
        ]);
        assert.deepEqual(yield* receipt.current, {
          delivered: ["linear"],
          skipped: [["github", "native-servers-unknown"]],
        });
      }),
  );

  it.effect(
    "withholds only colliding cached native names when mcpServerStatus times out and registers the rest",
    () =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        sdk.mcpServerStatus.mockImplementation(() => new Promise<never>(() => {}));
        const receipt = yield* makeReceipt;

        const opening = yield* open(receipt.begin, {
          cwd: "/workspace/fallback-timeout",
          cachedNativeServerNames: ["github"],
        }).pipe(Effect.forkChild({ startImmediately: true }));
        yield* TestClock.adjust(
          Duration.subtract(
            Duration.fromInputUnsafe(CLAUDE_NATIVE_MCP_DISCOVERY_TIMEOUT),
            Duration.millis(1),
          ),
        );
        assert.equal(sdk.setMcpServers.mock.calls.length, 0);
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(opening);

        assert.deepEqual(sdk.setMcpServers.mock.calls, [
          [{ scient: mcpServers.scient, linear: mcpServers.linear }],
        ]);
        assert.deepEqual(yield* receipt.current, {
          delivered: ["linear"],
          skipped: [["github", "native-servers-unknown"]],
        });
      }),
  );

  it.effect(
    "remembers native .mcp.json servers from an earlier query so a later failed status probe never overwrites them",
    () =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        sdk.mcpServerStatus
          .mockResolvedValueOnce(collision("github"))
          .mockRejectedValueOnce(new Error("mcp_status failed"));
        const receipt = yield* makeReceipt;

        const runner = yield* ClaudeAgentSdkQueryRunner;
        const openOnce = runner.open({
          threadId,
          providerSessionId: ProviderSessionId.make("session-native-collision"),
          options: {
            sessionId: "native-session-collision",
            model: "claude-sonnet-4-6",
            tools: [],
            permissionMode: "default",
            cwd: "/workspace/cached-dot-mcp",
            mcpServers,
          },
          yieldToNativeServers: {
            serverNames: ["github", "linear"],
            beginRegistration: receipt.begin,
          },
        });

        // First query succeeds and learns native server "github" for this cwd.
        yield* openOnce;
        assert.deepEqual(yield* receipt.current, {
          delivered: ["linear"],
          skipped: [["github", "name-collision"]],
        });

        // Second query fails mcpServerStatus; cached snapshot still withholds "github" and registers "linear".
        yield* openOnce;
        assert.deepEqual(sdk.setMcpServers.mock.calls, [
          [{ scient: mcpServers.scient, linear: mcpServers.linear }],
          [{ scient: mcpServers.scient, linear: mcpServers.linear }],
        ]);
        assert.deepEqual(yield* receipt.current, {
          delivered: ["linear"],
          skipped: [["github", "native-servers-unknown"]],
        });
      }).pipe(Effect.provide(realQueryRunner)),
  );

  it.effect(
    "isolates fallback native-server cache across distinct provider instances sharing the same cwd",
    () =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        sdk.mcpServerStatus
          .mockResolvedValueOnce(collision("github"))
          .mockRejectedValueOnce(new Error("instance B probe failed"))
          .mockRejectedValueOnce(new Error("instance A probe failed"));
        const receiptA = yield* makeReceipt;
        const receiptB = yield* makeReceipt;
        const runner = yield* ClaudeAgentSdkQueryRunner;
        const sharedCwd = "/workspace/shared-by-two-instances";

        const openForInstance = (cacheScopeKey: string, beginRegistration: typeof receiptA.begin) =>
          runner.open({
            threadId,
            providerSessionId: ProviderSessionId.make(`session-${cacheScopeKey}`),
            options: {
              sessionId: `native-session-${cacheScopeKey}`,
              model: "claude-sonnet-4-6",
              tools: [],
              permissionMode: "default",
              cwd: sharedCwd,
              mcpServers,
            },
            yieldToNativeServers: {
              serverNames: ["github", "linear"],
              cacheScopeKey,
              beginRegistration,
            },
          });

        // Instance A succeeds and records native "github" for sharedCwd.
        yield* openForInstance("claude-a:1", receiptA.begin);
        assert.deepEqual(yield* receiptA.current, {
          delivered: ["linear"],
          skipped: [["github", "name-collision"]],
        });

        // Instance B in the same cwd has no cached snapshot and its first probe fails:
        // A's cached "github" must NOT suppress B's deliverable "github" connector.
        yield* openForInstance("claude-b:2", receiptB.begin);
        assert.deepEqual(yield* receiptB.current, {
          delivered: ["github", "linear"],
          skipped: [],
        });

        // Instance A's own later failed probe STILL withholds A's cached "github".
        yield* openForInstance("claude-a:1", receiptA.begin);
        assert.deepEqual(yield* receiptA.current, {
          delivered: ["linear"],
          skipped: [["github", "native-servers-unknown"]],
        });
        assert.deepEqual(sdk.setMcpServers.mock.calls, [
          [{ scient: mcpServers.scient, linear: mcpServers.linear }],
          [mcpServers],
          [{ scient: mcpServers.scient, linear: mcpServers.linear }],
        ]);
      }).pipe(Effect.provide(realQueryRunner)),
  );

  it.effect(
    "records registration-failed beside native-servers-unknown when one non-colliding connector fails setMcpServers",
    () =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        sdk.mcpServerStatus.mockRejectedValue(new Error("mcp_status failed"));
        sdk.setMcpServers.mockResolvedValue({
          added: [],
          removed: [],
          errors: { linear: "connection refused" },
        });
        const receipt = yield* makeReceipt;

        yield* open(receipt.begin, {
          cwd: "/workspace/fallback-one-failed",
          cachedNativeServerNames: ["github"],
        });

        assert.deepEqual(sdk.setMcpServers.mock.calls, [
          [{ scient: mcpServers.scient, linear: mcpServers.linear }],
        ]);
        assert.deepEqual(yield* receipt.current, {
          delivered: [],
          skipped: [
            ["github", "native-servers-unknown"],
            ["linear", "registration-failed"],
          ],
        });
      }),
  );

  it.effect("restores delivery once a later query lists the servers and registers them", () =>
    Effect.gen(function* () {
      const sdk = yield* stubSdk();
      sdk.mcpServerStatus.mockRejectedValueOnce(new Error("mcp_status failed"));
      const receipt = yield* makeReceipt;

      yield* open(receipt.begin, {
        cwd: "/workspace/restore-after-fail",
        cachedNativeServerNames: ["github"],
      });
      assert.deepEqual((yield* receipt.current).delivered, ["linear"]);

      yield* open(receipt.begin, {
        cwd: "/workspace/restore-after-fail",
        cachedNativeServerNames: ["github"],
      });
      assert.deepEqual(sdk.setMcpServers.mock.calls, [
        [{ scient: mcpServers.scient, linear: mcpServers.linear }],
        [mcpServers],
      ]);
      assert.deepEqual(yield* receipt.current, { delivered: ["github", "linear"], skipped: [] });
    }),
  );

  it.effect("reports nothing as delivered until the registration settles", () =>
    Effect.gen(function* () {
      const sdk = yield* stubSdk();
      sdk.mcpServerStatus.mockRejectedValueOnce(new Error("mcp_status failed"));
      const receipt = yield* makeReceipt;
      yield* open(receipt.begin, { cachedNativeServerNames: ["github", "linear"] });

      const registration = gate<Registration>();
      sdk.setMcpServers.mockImplementationOnce(registration.wait);
      const opening = yield* open(receipt.begin).pipe(Effect.forkChild({ startImmediately: true }));
      yield* registration.reached;
      // Discovery found no clash, but the CLI has not registered anything yet.
      assert.deepEqual((yield* receipt.current).delivered, []);

      yield* registration.settle({ added: ["github", "linear"], removed: [], errors: {} });
      yield* Fiber.join(opening);
      assert.deepEqual(yield* receipt.current, { delivered: ["github", "linear"], skipped: [] });
    }),
  );

  it.effect("reports connectors the CLI failed to register", () =>
    Effect.gen(function* () {
      const sdk = yield* stubSdk();
      sdk.mcpServerStatus.mockRejectedValueOnce(new Error("mcp_status failed"));
      const receipt = yield* makeReceipt;
      yield* open(receipt.begin, { cachedNativeServerNames: ["github", "linear"] });

      // Recovery whose registration lists an error for one connector.
      sdk.setMcpServers.mockResolvedValueOnce({
        added: ["github"],
        removed: [],
        errors: { linear: "synthetic registration failure" },
      });
      yield* open(receipt.begin);
      assert.deepEqual(yield* receipt.current, {
        delivered: ["github"],
        skipped: [["linear", "registration-failed"]],
      });

      // Registration that rejects outright delivered nothing.
      sdk.setMcpServers.mockRejectedValueOnce(new Error("mcp_set_servers failed"));
      yield* open(receipt.begin);
      assert.deepEqual(yield* receipt.current, {
        delivered: [],
        skipped: [
          ["github", "registration-failed"],
          ["linear", "registration-failed"],
        ],
      });
    }),
  );

  it.effect.each(["collision", "no collision"] as const)(
    "keeps the newer query's outcome when an older query reports last (older sees %s)",
    (olderSees) =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        const receipt = yield* makeReceipt;
        const older = gate<Status>();
        sdk.mcpServerStatus
          .mockImplementationOnce(older.wait)
          .mockResolvedValueOnce(olderSees === "collision" ? [] : collision("linear"));

        // A starts and waits on discovery; B starts later and settles first.
        const a = yield* open(receipt.begin).pipe(Effect.forkChild({ startImmediately: true }));
        yield* older.reached;
        yield* open(receipt.begin);
        const newer = yield* receipt.current;

        yield* older.settle(olderSees === "collision" ? collision("linear") : []);
        yield* Fiber.join(a);
        assert.deepEqual(yield* receipt.current, newer);
        assert.deepEqual(
          newer,
          olderSees === "collision"
            ? { delivered: ["github", "linear"], skipped: [] }
            : { delivered: ["github"], skipped: [["linear", "name-collision"]] },
        );
      }),
  );
});
// SCIENT-FORK:END
it.effect.each([["times out a CLI that never boots", "5 minutes", false]] as const)(
  "%s",
  ([, bootWait, boots]) =>
    Effect.gen(function* () {
      const attempts = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const booted = Promise.withResolvers<void>();
      const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(() => {
        const waiting = attempts[querySpy.mock.calls.length - 1]!;
        return {
          initializationResult: () => {
            waiting.resolve();
            return booted.promise;
          },
          // The CLI answers control requests only after it has booted.
          setMcpServers: async () => {
            waiting.resolve();
            await booted.promise;
            return { added: ["t3-code"], removed: [], errors: {} };
          },
          close: vi.fn(),
          [Symbol.asyncDispose]: async () => {},
        } as unknown as ClaudeSdk.Query;
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
      const runner = yield* ClaudeAgentSdkQueryRunner;
      const { resume, ...options } = resumedMcpQueryInput.options;
      const opening = yield* runner
        .open({ ...resumedMcpQueryInput, options: { ...options, sessionId: resume } })
        .pipe(Effect.result, Effect.forkChild);
      yield* Effect.promise(() => attempts[0]!.promise);
      yield* TestClock.adjust(bootWait);
      if (boots) booted.resolve();
      else {
        yield* Effect.promise(() => attempts[1]!.promise);
        yield* TestClock.adjust(bootWait);
      }
      const result = yield* Fiber.join(opening);

      assert.equal(result._tag, boots ? "Success" : "Failure");
      assert.equal(querySpy.mock.calls.length, boots ? 1 : 2);
      if (result._tag === "Success") yield* result.success.close;
      else
        assert.equal(
          makeProviderFailure({
            cause: { _tag: "ProviderAdapterTurnStartError", cause: result.failure },
          }).message,
          "Claude timed out while starting up. Retry the turn; if it keeps failing, check Claude and the server logs.",
        );
    }).pipe(Effect.provide(realQueryRunner)),
);

function fakeClaudeCli(script: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-claude-cli-"));
  const cli = NodePath.join(dir, "claude");
  NodeFS.writeFileSync(cli, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return cli;
}

const openFakeCli = (cli: string) =>
  Effect.gen(function* () {
    const runner = yield* ClaudeAgentSdkQueryRunner;
    return yield* runner.open({
      threadId: ThreadId.make("thread-fake-cli"),
      providerSessionId: ProviderSessionId.make("session-fake-cli"),
      options: {
        sessionId: "native-session-fake-cli",
        model: "claude-sonnet-4-6",
        tools: [],
        permissionMode: "default",
        pathToClaudeCodeExecutable: cli,
      },
    });
  });

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("Claude CLI process", () => {
  // The leftover child holds a FIFO open; its death produces EOF without polling.
  it.effect("stops what the CLI left running when the session closes", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(
        [
          'dir=$(dirname "$0")',
          'sleep 600 > "$dir/alive" &',
          'echo $! > "$dir/leftover.pid"',
          "cat > /dev/null",
        ].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            process.kill(Number(NodeFS.readFileSync(NodePath.join(dir, "leftover.pid"), "utf8")));
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
      const leftoverStarted = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const leftoverStopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();

      const stopped = yield* Deferred.make<string>();
      const session = yield* openFakeCli(cli).pipe(
        Effect.provide(
          realQueryRunner.pipe(
            Layer.provide(
              Layer.succeed(AgentScope, {
                ...AgentScope.defaultValue(),
                wrap: ({ command, args }) =>
                  Effect.succeed({ command, args, unit: "t3code-claude-test.scope" }),
                stop: (unit) => Deferred.succeed(stopped, unit).pipe(Effect.asVoid),
              }),
            ),
          ),
        ),
      );
      yield* Effect.promise(() => leftoverStarted);
      yield* session.close;
      yield* Effect.promise(() => leftoverStopped);
      assert.strictEqual(yield* Deferred.await(stopped), "t3code-claude-test.scope");
    }),
  );

  // The default AgentScope is what macOS gets: no systemd scope to catch a job outside the CLI's group.
  it.effect("stops a job the CLI started in its own process group when the session closes", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(
        [
          'dir=$(dirname "$0")',
          `perl -e 'setpgrp(0, 0); exec @ARGV' sleep 600 > "$dir/alive" &`,
          'echo $! > "$dir/leftover.pid"',
          "cat > /dev/null",
        ].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            process.kill(Number(NodeFS.readFileSync(NodePath.join(dir, "leftover.pid"), "utf8")));
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
      const leftoverStarted = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const leftoverStopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();

      const session = yield* openFakeCli(cli).pipe(Effect.provide(realQueryRunner));
      yield* Effect.promise(() => leftoverStarted);
      yield* session.close;
      yield* Effect.promise(() => leftoverStopped);
    }),
  );

  // A Bash call's shell leads its own group and exits at once, so its `nohup … &` job is
  // re-parented, in the dead shell's group, before a poll records it.
  it.effect("stops a job the CLI detached before a poll saw it when the session closes", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(
        [
          'dir=$(dirname "$0")',
          `perl -e 'setpgrp(0, 0); exec @ARGV' sh -c 'sleep 600 > "$1/alive" & echo $! > "$1/leftover.pid"' sh "$dir"`,
          "cat > /dev/null",
        ].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            process.kill(Number(NodeFS.readFileSync(NodePath.join(dir, "leftover.pid"), "utf8")));
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
      const leftoverStarted = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const leftoverStopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();

      const session = yield* openFakeCli(cli).pipe(Effect.provide(realQueryRunner));
      yield* Effect.promise(() => leftoverStarted);
      yield* session.close;
      yield* Effect.promise(() => leftoverStopped);
    }),
  );

  const processRow = (pid: number, ppid: number, startedSecond: number) => ({
    pid,
    ppid,
    pgid: pid,
    startTimeSeconds: startedSecond,
  });

  it.effect(
    "stops at exit only what the CLI left running, never a process that took a job's pid",
    () => {
      const orphan = processRow(1300, 1, 1);
      // Unrelated processes take both finished jobs' pids, one in the second its job started.
      const unrelated = [processRow(1100, 1, 2), processRow(1200, 1, 1)];
      const tables = [
        [
          processRow(1000, 10, 0),
          processRow(1001, 1000, 0),
          processRow(1100, 1001, 1),
          processRow(1200, 1001, 1),
          processRow(1300, 1001, 1),
        ],
        [processRow(1000, 10, 0), orphan],
        [processRow(1000, 10, 0), ...unrelated, orphan],
        [...unrelated, orphan],
      ];
      const tracker = makeClaudeDescendantPoll(Effect.sync(() => tables.shift() ?? [])).track(1000);
      return Effect.gen(function* () {
        yield* tracker.refresh;
        yield* tracker.refresh;
        yield* tracker.refresh;
        assert.deepStrictEqual(
          (yield* tracker.leftovers).tracked.map((row) => row.pid),
          [1300],
        );
      });
    },
  );

  it.effect("reads the process table once per poll for every working CLI", () => {
    let reads = 0;
    const descendantPoll = makeClaudeDescendantPoll(
      Effect.sync(() => {
        reads++;
        return [
          processRow(1000, 10, 0),
          processRow(1100, 1000, 1),
          processRow(2000, 10, 0),
          processRow(2100, 2000, 1),
        ];
      }),
    );
    const first = descendantPoll.track(1000);
    const second = descendantPoll.track(2000);
    return Effect.gen(function* () {
      first.work();
      second.work();
      yield* descendantPoll.poll;
      assert.strictEqual(reads, 1);
      assert.deepStrictEqual(
        [...first.tracked.values()].map((row) => row.pid),
        [1100],
      );
      assert.deepStrictEqual(
        [...second.tracked.values()].map((row) => row.pid),
        [2100],
      );
      yield* first.leftovers;
      assert.isTrue(descendantPoll.hasLive());
      // A settled turn reads the table once more, then idles out of polls.
      yield* second.settle;
      assert.strictEqual(reads, 3);
      assert.isFalse(descendantPoll.hasLive());
      yield* descendantPoll.poll;
      assert.strictEqual(reads, 3);
    });
  });

  const rootRefusal =
    "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons";

  const startupFailureMessage = (stderr: string) =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(`printf '%s\\n' '${stderr}' >&2\nexit 1`);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(NodePath.dirname(cli), { recursive: true, force: true })),
      );
      const session = yield* openFakeCli(cli);
      const exit = yield* Stream.runDrain(session.messages).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      return Exit.isFailure(exit)
        ? makeProviderFailure({ cause: exit.cause, class: "transport_error" }).message
        : "";
    });

  // Startup stderr can carry paths, tokens, or settings, so only the known
  // refusal reaches the failure the client shows.
  it.effect("keeps other startup stderr out of the turn failure", () =>
    Effect.gen(function* () {
      const surrounded = yield* startupFailureMessage(
        `token=sk-private-123\n${rootRefusal}\nat /home/private/settings.json`,
      );
      assert.include(surrounded, rootRefusal);
      assert.notInclude(surrounded, "sk-private-123");
      assert.notInclude(surrounded, "/home/private");

      const unknown = yield* startupFailureMessage("token=sk-private-123");
      assert.notInclude(unknown, "sk-private-123");
      // The exit status carries no private text and tells the user the CLI itself died.
      assert.include(unknown, "Claude Code process exited with code 1");

      const missingConversation = yield* startupFailureMessage(
        "No conversation found with session ID: sk-private-123",
      );
      assert.include(missingConversation, "could not find this conversation");
      assert.notInclude(missingConversation, "sk-private-123");
    }).pipe(Effect.provide(realQueryRunner)),
  );

  // What Claude Code writes when the session store behind --resume is gone.
  it.effect("names a resumed conversation Claude Code cannot find", () =>
    Effect.gen(function* () {
      const missing = "No conversation found with session ID: native-session-fake-cli";
      const result = JSON.stringify({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        num_turns: 0,
        duration_ms: 0,
        duration_api_ms: 0,
        total_cost_usd: 0,
        usage: {},
        modelUsage: {},
        permission_denials: [],
        errors: [missing],
        session_id: "native-session-fake-cli",
        uuid: "00000000-0000-4000-8000-000000000000",
      });
      const cli = fakeClaudeCli(
        `printf '%s\\n' '${result}'\nprintf '%s\\n' '${missing}' >&2\nexit 1`,
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(NodePath.dirname(cli), { recursive: true, force: true })),
      );
      const session = yield* openFakeCli(cli);
      const exit = yield* Stream.runDrain(session.messages).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit)) {
        assert.include(
          makeProviderFailure({ cause: exit.cause, class: "transport_error" }).message,
          "could not find this conversation",
        );
      }
    }).pipe(Effect.provide(realQueryRunner)),
  );

  // The CLI keeps running its turn after its pipes close, so a server that
  // crashed would leave it working next to the session it resumes.
  it.effect("stops the CLI when the server that started it goes away", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(['dir=$(dirname "$0")', 'sleep 600 > "$dir/alive"'].join("\n"));
      const dir = NodePath.dirname(cli);
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
      const child = spawnClaudeProcessGroup({
        command: cli,
        args: [],
        cwd: dir,
        env: process.env,
        // @effect-diagnostics-next-line abortControllerInEffect:off - This crash fixture closes pipes itself; aborting on test teardown raises an unrelated process error.
        signal: new AbortController().signal,
      }) as NodeChildProcess.ChildProcess;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            signalProcessGroup(child.pid ?? 0, "SIGKILL");
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
      const turnStarted = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const turnStopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();
      yield* Effect.promise(() => turnStarted);

      // A dying server's descriptors close; the kernel would do this for it.
      for (const pipe of child.stdio) pipe?.destroy();
      yield* Effect.promise(() => turnStopped);
    }),
  );

  // A native cwd makes libuv wait for chdir, which a hung mount stalls with the whole server.
  it.effect("enters the cwd in the child, so a missing one fails the CLI and not the spawn", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli('pwd -P > "$(dirname "$0")/cwd"');
      const dir = NodePath.dirname(cli);
      const workspace = NodePath.join(dir, "work space");
      NodeFS.mkdirSync(workspace);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
      );
      const exitCode = (cwd: string) =>
        Effect.promise(
          () =>
            new Promise<number | null>((resolve) =>
              spawnClaudeProcessGroup({
                command: cli,
                args: [],
                cwd,
                env: process.env,
                signal: new AbortController().signal,
              }).once("exit", resolve),
            ),
        );
      assert.equal(yield* exitCode(workspace), 0);
      assert.equal(
        NodeFS.readFileSync(NodePath.join(dir, "cwd"), "utf8"),
        `${NodeFS.realpathSync(workspace)}\n`,
      );
      assert.equal(yield* exitCode(NodePath.join(dir, "missing")), 125);
    }),
  );

  it.effect("marks the CLI's jobs with its thread and counts it as an agent until it exits", () => {
    let runningAgents = 0;
    let releaseAgent!: () => void;
    const agentReleased = new Promise<void>((resolve) => (releaseAgent = resolve));
    const runner = layerQueryRunner.pipe(
      Layer.provide(
        Layer.mock(PortScanner.PortDiscovery)({
          trackAgent: () => {
            runningAgents += 1;
            return () => {
              runningAgents -= 1;
              releaseAgent();
            };
          },
        }),
      ),
      Layer.provide(
        Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined }),
      ),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    return Effect.gen(function* () {
      const cli = fakeClaudeCli(
        [
          'dir=$(dirname "$0")',
          `printf '%s %s' "$${PortScanner.AGENT_THREAD_ENV}" "$CLAUDE_CODE_TASK_LIST_ID" > "$dir/thread"`,
          "cat > /dev/null",
        ].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "thread")]);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
      );
      const threadRead = new Promise<string>((resolve) => {
        let thread = "";
        NodeFS.createReadStream(NodePath.join(dir, "thread"), "utf8")
          .on("data", (chunk) => (thread += chunk))
          .once("end", () => resolve(thread));
      });

      const session = yield* openFakeCli(cli);
      assert.equal(yield* Effect.promise(() => threadRead), "thread-fake-cli thread-fake-cli");
      assert.equal(runningAgents, 1);
      yield* session.close;
      yield* Effect.promise(() => agentReleased);
      assert.equal(runningAgents, 0);
    }).pipe(Effect.provide(runner));
  });
});
