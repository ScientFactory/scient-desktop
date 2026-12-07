import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts";
import { ProviderEventLoggers } from "@t3tools/provider-core/server/ProviderEventLoggers";
import type { McpConnectorRegistrationReporter } from "@t3tools/provider-core/server/mcpSession";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as PortScanner from "../../preview/PortScanner.ts";
import {
  ClaudeAgentSdkQueryRunner,
  layerQueryRunner,
  makeClaudeDescendantPoll,
} from "./ClaudeAdapterV2.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", { spy: true });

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

it.effect(
  "withholds a native server the runner saw even when the adapter's cached snapshot omits it",
  () =>
    Effect.gen(function* () {
      const setMcpServers = vi.fn(async (_servers: Record<string, unknown>) => ({
        added: [],
        removed: [],
        errors: {},
      }));
      const mcpServerStatus = vi
        .fn<() => Promise<ReadonlyArray<ClaudeSdk.McpServerStatus>>>()
        .mockResolvedValueOnce([{ name: "github", status: "connected" }])
        .mockRejectedValueOnce(new Error("mcp_status failed"));
      const query = vi.spyOn(ClaudeSdk, "query").mockReturnValue({
        initializationResult: async () => ({}),
        setMcpServers,
        mcpServerStatus,
      } as unknown as ClaudeSdk.Query);
      yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
      const reports: Array<Parameters<McpConnectorRegistrationReporter>[0]> = [];
      const runner = yield* ClaudeAgentSdkQueryRunner;
      const open = (cachedNativeServerNames?: ReadonlyArray<string>) =>
        runner.open({
          threadId: ThreadId.make("thread-native-cache-merge"),
          providerSessionId: ProviderSessionId.make("session-native-cache-merge"),
          options: {
            sessionId: "native-session-cache-merge",
            model: "claude-sonnet-4-6",
            tools: [],
            permissionMode: "default",
            cwd: "/workspace/native-cache-merge",
            mcpServers: {
              scient: { type: "http", url: "http://127.0.0.1:1/mcp" },
              github: { type: "http", url: "http://127.0.0.1:1/mcp/connectors/con_github0001" },
            },
          },
          yieldToNativeServers: {
            serverNames: ["github"],
            cacheScopeKey: "claude-cache-merge:1",
            ...(cachedNativeServerNames === undefined ? {} : { cachedNativeServerNames }),
            beginRegistration: Effect.succeed((report) =>
              Effect.sync(() => void reports.push(report)),
            ),
          },
        });

      const first = yield* open();
      assert.deepStrictEqual([...(first.registeredMcpServerNames ?? [])], ["scient"]);
      // A less complete snapshot, such as one taken without `source`, must not erase "github".
      const second = yield* open([]);
      assert.deepStrictEqual([...(second.registeredMcpServerNames ?? [])], ["scient"]);
      assert.deepStrictEqual(
        setMcpServers.mock.calls.map(([servers]) => Object.keys(servers)),
        [["scient"], ["scient"]],
      );
      assert.deepStrictEqual(reports.at(-1), {
        withheld: [{ serverName: "github", reason: "native-servers-unknown" }],
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerQueryRunner.pipe(
          Layer.provide(PortScanner.layerTest),
          Layer.provide(
            Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined }),
          ),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);
