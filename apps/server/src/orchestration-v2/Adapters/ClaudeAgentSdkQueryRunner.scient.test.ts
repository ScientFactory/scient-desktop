import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe } from "@effect/vitest";
import { ConnectorId, ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import { ProviderEventLoggers } from "@t3tools/provider-core/server/ProviderEventLoggers";
import type { McpConnectorRegistrationReporter } from "@t3tools/provider-core/server/mcpSession";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as ConnectorSessionDelivery from "../../scient/extensions/ConnectorSessionDelivery.ts";
import * as ExtensionDeliveryReceipts from "../../scient/extensions/ExtensionDeliveryReceipts.ts";
import type { ClaudeConnectors } from "../../scient/extensions/ClaudeConnectorRegistration.ts";
import { ExtensionDeliveryReceipts as ExtensionDeliveryReceiptsTag } from "../../scient/extensions/ExtensionsServices.ts";
import { ClaudeAgentSdkQueryRunner, layerQueryRunner } from "./ClaudeAdapter.ts";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";

import { makeClaudeDescendantPoll } from "./ClaudeAdapter.ts";

const processRow = (pid: number, ppid: number, startedSecond: number) => ({
  pid,
  ppid,
  pgid: pid,
  startTimeSeconds: Date.UTC(2026, 10, 15, 10, 0, startedSecond) / 1000,
});
type Table = ReadonlyArray<ReturnType<typeof processRow>>;

const UNREADABLE = "Claude processes may still be running: the process table was unreadable";

const exitCleanup = (tables: Array<Table>) => {
  const warnings: unknown[] = [];
  let reads = 0;
  const tracker = makeClaudeDescendantPoll(
    Effect.sync(() => {
      reads++;
      // A failed `ps` reads as no rows.
      return tables.shift() ?? [];
    }),
  ).track(1000);
  const leftovers = Effect.gen(function* () {
    yield* tracker.refresh;
    const fiber = yield* tracker.leftovers.pipe(Effect.forkChild);
    yield* TestClock.adjust("5 seconds");
    return yield* Fiber.join(fiber);
  }).pipe(
    Effect.provide(
      Logger.layer(
        [
          Logger.make(({ message, logLevel }) => {
            if (logLevel === "Warn") warnings.push(message);
          }),
        ],
        { mergeWithExisting: false },
      ),
    ),
  );
  return { leftovers, warnings, reads: () => reads };
};

const running: Table = [processRow(1000, 10, 0), processRow(1100, 1000, 1)];

it.effect(
  "retries a failed process table read at exit and still stops the job the CLI left",
  () => {
    const cleanup = exitCleanup([running, [], [processRow(1100, 1, 1)]]);
    return Effect.gen(function* () {
      const left = yield* cleanup.leftovers;
      assert.deepStrictEqual(
        left.tracked.map((row) => row.pid),
        [1100],
      );
      assert.strictEqual(cleanup.reads(), 3);
      assert.deepStrictEqual(cleanup.warnings, []);
    });
  },
);

it.effect("reports cleanup it could not verify when the process table stays unreadable", () => {
  const cleanup = exitCleanup([running]);
  return Effect.gen(function* () {
    const left = yield* cleanup.leftovers;
    assert.deepStrictEqual(left, { tracked: [], startedSince: [] });
    // One read while running, then the exit read and its two retries.
    assert.strictEqual(cleanup.reads(), 4);
    assert.strictEqual(cleanup.warnings.length, 1);
    assert.include(String(cleanup.warnings[0]), UNREADABLE);
  });
});

// A process that took the exited CLI's pid, with a child of its own.
const reusedCli = processRow(1000, 10, 5);
const reusedChild = processRow(1500, 1000, 6);

// The CLI exits while the first read of its tree waits, so no earlier read saw it as itself.
it.effect("a refresh waiting behind the CLI's exit records nothing from a reused pid", () => {
  const releaseRead = Deferred.makeUnsafe<Table>();
  const readStarted = Deferred.makeUnsafe<void>();
  let read: Effect.Effect<Table> = Deferred.succeed(readStarted, undefined).pipe(
    Effect.andThen(Deferred.await(releaseRead)),
  );
  const tracker = makeClaudeDescendantPoll(Effect.suspend(() => read)).track(1000);
  return Effect.gen(function* () {
    const pending = yield* tracker.refresh.pipe(Effect.forkChild);
    yield* Deferred.await(readStarted);
    const exit = yield* tracker.leftovers.pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.succeed(releaseRead, [reusedCli, reusedChild]);
    yield* Fiber.join(pending);
    read = Effect.succeed([reusedCli, reusedChild]);
    assert.deepStrictEqual(yield* Fiber.join(exit), { tracked: [], startedSince: [] });
  });
});

it.effect("follows the CLI's pid only while it is the process first seen there", () => {
  const tables: Array<Table> = [running, [reusedCli, reusedChild, processRow(1100, 1, 1)]];
  const tracker = makeClaudeDescendantPoll(Effect.sync(() => tables.shift() ?? [])).track(1000);
  return Effect.gen(function* () {
    yield* tracker.refresh;
    yield* tracker.refresh;
    assert.deepStrictEqual(
      [...tracker.tracked.values()].map((row) => row.pid),
      [1100],
    );
  });
});

vi.mock("@anthropic-ai/claude-agent-sdk", { spy: true });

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
      // A query whose registration times out is disposed before the runner reopens.
      [Symbol.asyncDispose]: async () => {},
    } as unknown as ClaudeSdk.Query);
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    return { setMcpServers, mcpServerStatus, query };
  });

  /**
   * The production receipt store and the per-credential tracker the session
   * manager puts on the MCP config, for a credential that delivered these.
   */
  const makeReceipt = Effect.fnUntraced(function* (names = ["github", "linear"]) {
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
      delivered: names.map(entry),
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
    lastNativeServerNames: ReadonlyArray<string> = ["github", "linear"],
    retryMcpInBackground?: (name: string) => boolean,
    connectors: Pick<ClaudeConnectors, "yielding" | "pluginServers"> = {
      yielding: ["github", "linear"],
      pluginServers: {},
    },
  ) =>
    Effect.gen(function* () {
      const runner = yield* ClaudeAgentSdkQueryRunner;
      return yield* runner.open({
        ...(retryMcpInBackground === undefined ? {} : { retryMcpInBackground }),
        threadId,
        providerSessionId: ProviderSessionId.make("session-native-collision"),
        options: {
          sessionId: "native-session-collision",
          model: "claude-sonnet-4-6",
          tools: [],
          permissionMode: "default",
          mcpServers,
        },
        ...(beginRegistration === undefined
          ? {}
          : {
              connectors: { ...connectors, lastNativeServerNames, beginRegistration },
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
      const receipt = yield* makeReceipt();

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

  it.effect(
    "never registers a connector at initialization, before the native servers are read",
    () =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        sdk.mcpServerStatus.mockResolvedValue(collision("github"));
        const receipt = yield* makeReceipt();

        // Every server timed out before, so each one could start in the background.
        yield* open(receipt.begin, undefined, () => true);

        const initialize = sdk.query.mock.calls[0]?.[0].options;
        assert.isUndefined(initialize?.mcpServersDelivery);
        assert.isUndefined(initialize?.mcpServers);
        assert.deepEqual(sdk.setMcpServers.mock.calls, [
          [{ scient: mcpServers.scient, linear: mcpServers.linear }],
        ]);
        assert.deepEqual(yield* receipt.current, {
          delivered: ["linear"],
          skipped: [["github", "name-collision"]],
        });
      }),
  );

  it.effect.each([
    [["github"], ["linear"]],
    [[], ["github", "linear"]],
  ] as const)(
    "when the CLI cannot list its servers, withholds only connectors it last listed as its own (%j)",
    ([lastNative, delivered]) =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        sdk.mcpServerStatus.mockRejectedValue(new Error("mcp_status failed"));
        const receipt = yield* makeReceipt();

        yield* open(receipt.begin, lastNative);

        // A native server named like a connector would be replaced by naming it.
        assert.deepEqual(sdk.setMcpServers.mock.calls, [
          [
            Object.fromEntries(
              Object.entries(mcpServers).filter(
                ([name]) => name === "scient" || delivered.includes(name as never),
              ),
            ),
          ],
        ]);
        assert.deepEqual(yield* receipt.current, {
          delivered: [...delivered],
          skipped: lastNative.map((name) => [name, "native-servers-unknown"]),
        });
      }),
  );

  it.effect("restores delivery once a later query lists the servers and registers them", () =>
    Effect.gen(function* () {
      const sdk = yield* stubSdk();
      sdk.mcpServerStatus.mockRejectedValueOnce(new Error("mcp_status failed"));
      const receipt = yield* makeReceipt();

      yield* open(receipt.begin);
      assert.deepEqual((yield* receipt.current).delivered, []);

      yield* open(receipt.begin);
      assert.deepEqual(sdk.setMcpServers.mock.calls, [
        [{ scient: mcpServers.scient }],
        [mcpServers],
      ]);
      assert.deepEqual(yield* receipt.current, { delivered: ["github", "linear"], skipped: [] });
    }),
  );

  it.effect("reports nothing as delivered until the registration settles", () =>
    Effect.gen(function* () {
      const sdk = yield* stubSdk();
      sdk.mcpServerStatus.mockRejectedValueOnce(new Error("mcp_status failed"));
      const receipt = yield* makeReceipt();
      yield* open(receipt.begin);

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
      const receipt = yield* makeReceipt();
      yield* open(receipt.begin);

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

  it.effect("reports connectors a fallback query dropped after two registration timeouts", () =>
    Effect.gen(function* () {
      const sdk = yield* stubSdk();
      const receipt = yield* makeReceipt();
      const first = gate<Registration>();
      const second = gate<Registration>();
      sdk.setMcpServers.mockImplementationOnce(first.wait).mockImplementationOnce(second.wait);

      const opening = yield* open(receipt.begin).pipe(Effect.forkChild({ startImmediately: true }));
      yield* first.reached;
      yield* TestClock.adjust("90 seconds");
      yield* second.reached;
      yield* TestClock.adjust("90 seconds");
      const session = yield* Fiber.join(opening);

      // The last reopen registers only Scient's own server.
      assert.deepEqual(sdk.setMcpServers.mock.calls.at(-1), [{ scient: mcpServers.scient }]);
      assert.deepEqual(session.unavailableMcpServers, ["github", "linear"]);
      assert.deepEqual(yield* receipt.current, {
        delivered: [],
        skipped: [
          ["github", "registration-failed"],
          ["linear", "registration-failed"],
        ],
      });
    }),
  );

  // The receipt entry `github_key` registers as `linear`, standing in for a plugin's own server.
  describe("a plugin's own server served with a saved key", () => {
    const failure = { added: [], removed: [], errors: { linear: "synthetic failure" } };
    const failed = { delivered: [], skipped: [["github_key", "registration-failed"]] };

    it.effect("reports one the CLI refused, without asking for the native servers", () =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        const receipt = yield* makeReceipt(["github_key"]);
        const connectors = { yielding: [], pluginServers: { github_key: "linear" } };

        sdk.setMcpServers.mockResolvedValueOnce(failure);
        yield* open(receipt.begin, [], undefined, connectors);
        assert.deepEqual(yield* receipt.current, failed);
        assert.strictEqual(sdk.mcpServerStatus.mock.calls.length, 0);

        // The next query registers it.
        yield* open(receipt.begin, [], undefined, connectors);
        assert.deepEqual(yield* receipt.current, { delivered: ["github_key"], skipped: [] });
      }),
    );

    it.effect("replaces the plugin's server while another connector gives way", () =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        const receipt = yield* makeReceipt(["github", "github_key"]);
        sdk.mcpServerStatus.mockResolvedValue([...collision("github"), ...collision("linear")]);
        sdk.setMcpServers.mockResolvedValueOnce(failure);

        yield* open(receipt.begin, [], undefined, {
          yielding: ["github"],
          pluginServers: { github_key: "linear" },
        });

        assert.deepEqual(sdk.setMcpServers.mock.calls, [
          [{ scient: mcpServers.scient, linear: mcpServers.linear }],
        ]);
        assert.deepEqual(yield* receipt.current, {
          delivered: [],
          skipped: [
            ["github", "name-collision"],
            ["github_key", "registration-failed"],
          ],
        });
      }),
    );

    it.effect("reports one a fallback query dropped after two registration timeouts", () =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        const receipt = yield* makeReceipt(["github_key"]);
        const first = gate<Registration>();
        const second = gate<Registration>();
        sdk.setMcpServers.mockImplementationOnce(first.wait).mockImplementationOnce(second.wait);

        const opening = yield* open(receipt.begin, [], undefined, {
          yielding: [],
          pluginServers: { github_key: "linear" },
        }).pipe(Effect.forkChild({ startImmediately: true }));
        yield* first.reached;
        yield* TestClock.adjust("90 seconds");
        yield* second.reached;
        yield* TestClock.adjust("90 seconds");
        yield* Fiber.join(opening);

        assert.deepEqual(sdk.setMcpServers.mock.calls.at(-1), [{ scient: mcpServers.scient }]);
        assert.deepEqual(yield* receipt.current, failed);
      }),
    );
  });

  it.effect.each(["collision", "no collision"] as const)(
    "keeps the newer query's outcome when an older query reports last (older sees %s)",
    (olderSees) =>
      Effect.gen(function* () {
        const sdk = yield* stubSdk();
        const receipt = yield* makeReceipt();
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
