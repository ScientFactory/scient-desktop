import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  McpServerName,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import { T3_CODE_BROWSER_TOOL_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";

import { makeMuseAdapterV2 } from "./adapter.ts";
import {
  ENABLED_MUSE_SETTINGS,
  MUSE_TEST_LAYER,
  makeFakeMuse,
  openMuseHarness,
  type FakeMuse,
} from "./fakeMuseHost.ts";

const INSTANCE_ID = ProviderInstanceId.make("muse_work");
const THREAD_ID = ThreadId.make("thread-muse-test");
const MODEL = "muse-spark-1.3-contributor";
const MODEL_SELECTION = {
  instanceId: INSTANCE_ID,
  model: MODEL,
  options: [{ id: "reasoningEffort", value: "max" }],
};
const SESSION = {
  environmentId: EnvironmentId.make("test-environment"),
  threadId: THREAD_ID,
  providerSessionId: "test-session",
  providerInstanceId: INSTANCE_ID,
  endpoint: "http://127.0.0.1:43210/mcp",
  authorizationHeader: "Bearer thread-scoped-test-token",
  connectors: [],
} satisfies Omit<McpProviderSessionConfig, "capabilities">;
const remote = (url: string, headers: Record<string, string>) => ({
  transport: "streamableHttp",
  mode: "optional",
  url,
  headers,
});
const scientServer = remote("http://127.0.0.1:43210/mcp", {
  Authorization: "Bearer thread-scoped-test-token",
});

const makeMuse = () => makeFakeMuse({ defaultModelId: MODEL });

const openMuse = (
  fake: FakeMuse,
  options: Omit<Parameters<typeof openMuseHarness>[1], "modelSelection"> = {},
) => openMuseHarness(fake, { modelSelection: MODEL_SELECTION, ...options });

/** Opens with host options the T3 fake's overrides do not name. */
const openAwareMuse = Effect.fn("MuseScientTest.openAware")(function* (
  fake: FakeMuse,
  scientAwareness: (capabilities: ReadonlySet<string>) => string,
) {
  const adapter = yield* makeMuseAdapterV2({
    instanceId: INSTANCE_ID,
    settings: ENABLED_MUSE_SETTINGS,
    environment: { PATH: "/fake/bin" },
    createHost: async () => fake.host,
    scientAwareness,
  });
  const harness = yield* AdapterHarness.open(adapter, {
    threadId: THREAD_ID,
    providerSessionId: ProviderSessionId.make(`session-${INSTANCE_ID}`),
    modelSelection: MODEL_SELECTION,
    runtimeMode: "full-access",
  });
  const thread = yield* harness.ensureThread({ threadId: THREAD_ID });
  return { harness, thread };
});

describe("MuseAdapterV2 Scient", () => {
  it.effect("sends only runtime info and the user's text when the native MCP channel is on", () =>
    Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      yield* Effect.addFinalizer(() => sessions.clear(THREAD_ID));
      for (const nativeId of [undefined, "saved-native-session"]) {
        const browser = nativeId === undefined;
        yield* sessions.set({ ...SESSION, capabilities: new Set(browser ? ["preview"] : []) });
        const fake = yield* makeMuse();
        fake.host.initializeResult.grantedCapabilities.push("sessionMcp");
        const { harness, thread } = yield* openMuse(fake, { initialNativeThreadId: nativeId });
        assert.isTrue(harness.adapter.mcpSessionInjection);
        yield* fake.takeCall(nativeId ? "session/resume" : "session/start");
        // Native tool configuration does not imply a private system prompt seam.
        // Retain MSP's existing runtime-info and authored user-input channel only.
        const turn = yield* thread.startTurn("Hello Muse");
        const call = yield* fake.takeCall("turn/start");
        assert.deepStrictEqual(call.params.input, [
          {
            type: "text",
            text:
              buildRuntimeInstructions({
                harness: "Muse Code",
                model: MODEL,
                reasoningEffort: "max",
                runtimePolicy: turn.input.runtimePolicy,
              }) + (browser ? `\n${T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim()}\n` : ""),
          },
          { type: "text", text: "Hello Muse" },
        ]);
        yield* fake.emit("turn/completed", { turnId: call.commandId, terminal: "completed" });
        yield* turn.awaitTerminal();
      }
    }).pipe(Effect.scoped, Effect.provide(MUSE_TEST_LAYER)),
  );

  it.effect("connects each connector beside Scient's server with the thread's credential", () =>
    Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      yield* Effect.addFinalizer(() => sessions.clear(THREAD_ID));
      yield* sessions.set({
        ...SESSION,
        capabilities: new Set(["preview"]),
        connectors: [
          {
            connectorId: "connector-github",
            serverName: "github",
            displayName: "GitHub",
            url: "http://127.0.0.1:43210/mcp/connectors/connector-github",
          },
          {
            connectorId: "connector-linear",
            serverName: "linear",
            displayName: "Linear",
            url: "http://127.0.0.1:43210/mcp/connectors/connector-linear",
          },
        ],
      });
      for (const nativeId of [undefined, "saved-native-session"]) {
        const fake = yield* makeMuse();
        fake.host.initializeResult.grantedCapabilities.push("sessionMcp");
        yield* openMuse(fake, { initialNativeThreadId: nativeId });
        const call = yield* fake.takeCall(nativeId ? "session/resume" : "session/start");
        const headers = { Authorization: "Bearer thread-scoped-test-token" };
        assert.deepStrictEqual(call.params.config, {
          mcpServers: {
            scient: scientServer,
            github: remote("http://127.0.0.1:43210/mcp/connectors/connector-github", headers),
            linear: remote("http://127.0.0.1:43210/mcp/connectors/connector-linear", headers),
          },
        });
      }
    }).pipe(Effect.scoped, Effect.provide(MUSE_TEST_LAYER)),
  );

  it.effect(
    "connects a settings URL server with its own headers, never the thread's credential",
    () =>
      Effect.gen(function* () {
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        yield* Effect.addFinalizer(() => sessions.clear(THREAD_ID));
        yield* sessions.set({
          ...SESSION,
          capabilities: new Set(["preview"]),
          tools: {
            servers: [
              {
                name: McpServerName.make("lab"),
                transport: {
                  type: "http",
                  url: "http://10.0.4.20:8000/mcp",
                  headers: [{ name: "X-Lab-Key", value: "lab-secret", sensitive: true }],
                },
              },
              // Muse cannot sign in, and Scient does not hand it a command.
              {
                name: McpServerName.make("mail"),
                transport: {
                  type: "http",
                  url: "https://mail.example/mcp",
                  headers: [],
                  oauth: { clientId: "mail-client" },
                },
              },
              {
                name: McpServerName.make("papers"),
                transport: { type: "stdio", command: "/usr/local/bin/papers", args: [], env: [] },
              },
            ],
            disabledSkills: [],
            fingerprint: "fixture",
          },
        });
        const fake = yield* makeMuse();
        fake.host.initializeResult.grantedCapabilities.push("sessionMcp");
        yield* openMuse(fake);
        const call = yield* fake.takeCall("session/start");
        assert.deepStrictEqual(call.params.config, {
          mcpServers: {
            scient: scientServer,
            lab: remote("http://10.0.4.20:8000/mcp", { "X-Lab-Key": "lab-secret" }),
          },
        });
      }).pipe(Effect.scoped, Effect.provide(MUSE_TEST_LAYER)),
  );

  it.effect("sends host awareness with the first turn and again only when the grants change", () =>
    Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      yield* Effect.addFinalizer(() => sessions.clear(THREAD_ID));
      const grant = (capabilities: ReadonlyArray<string>) =>
        sessions.set({ ...SESSION, capabilities: new Set(capabilities) });
      yield* grant(["accounts"]);
      const fake = yield* makeMuse();
      fake.host.initializeResult.grantedCapabilities.push("sessionMcp");
      const { thread } = yield* openAwareMuse(
        fake,
        (capabilities) => `aware:${[...capabilities].sort().join(",")}`,
      );
      const turnTexts = Effect.fn("MuseScientTest.turnTexts")(function* () {
        const turn = yield* thread.startTurn("Hello Muse");
        const call = yield* fake.takeCall("turn/start");
        yield* fake.emit("turn/completed", { turnId: call.commandId, terminal: "completed" });
        yield* turn.awaitTerminal();
        const input = call.params.input as ReadonlyArray<{ readonly text?: string }>;
        return input.flatMap((part) => (part.text === undefined ? [] : [part.text]));
      });

      const first = yield* turnTexts();
      assert.strictEqual(first[0], "<scient_instructions>\naware:accounts\n</scient_instructions>");
      assert.include(first[1], "<runtime_info>");
      const second = yield* turnTexts();
      assert.isFalse(second.some((text) => text.includes("<scient_instructions>")));
      yield* grant(["accounts", "compute"]);
      const widened = yield* turnTexts();
      assert.strictEqual(
        widened[0],
        "<scient_instructions>\naware:accounts,compute\n</scient_instructions>",
      );
      const unchanged = yield* turnTexts();
      assert.isFalse(unchanged.some((text) => text.includes("<scient_instructions>")));
    }).pipe(Effect.scoped, Effect.provide(MUSE_TEST_LAYER)),
  );

  it.effect("sends host awareness again after a completed manual or automatic compaction", () =>
    Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      yield* Effect.addFinalizer(() => sessions.clear(THREAD_ID));
      yield* sessions.set({ ...SESSION, capabilities: new Set(["accounts"]) });
      const fake = yield* makeMuse();
      fake.host.initializeResult.grantedCapabilities.push("sessionMcp");
      const { thread } = yield* openAwareMuse(fake, () => "aware");
      const compaction = (turnId: string, status: string, revision: number) =>
        fake.emit("item/completed", {
          turnId,
          item: {
            itemId: `compaction-${turnId}`,
            turnId,
            kind: "compaction",
            revision,
            status,
            ...(status === "completed" ? { outcome: "compacted" } : {}),
          },
        });
      const carriesAwareness = Effect.fn("MuseScientTest.carriesAwareness")(function* (
        during: (turnId: string) => Effect.Effect<void> = () => Effect.void,
      ) {
        const turn = yield* thread.startTurn("Hello Muse");
        const call = yield* fake.takeCall("turn/start");
        yield* during(call.commandId!);
        yield* fake.emit("turn/completed", { turnId: call.commandId, terminal: "completed" });
        yield* turn.awaitTerminal();
        const input = call.params.input as ReadonlyArray<{ readonly text?: string }>;
        return input.some((part) => part.text?.includes("<scient_instructions>") === true);
      });

      assert.isTrue(yield* carriesAwareness());
      // Manual compaction.
      const compactTurn = yield* thread.compact();
      const compact = yield* fake.takeCall("session/compact");
      yield* compaction(compact.commandId!, "completed", 1);
      yield* compactTurn.awaitTerminal();
      assert.isTrue(yield* carriesAwareness());
      assert.isFalse(yield* carriesAwareness());
      // An automatic compaction still in progress keeps the delivered awareness.
      assert.isFalse(yield* carriesAwareness((turnId) => compaction(turnId, "inProgress", 1)));
      assert.isFalse(yield* carriesAwareness());
      // A completed automatic compaction sends it again on the next turn.
      assert.isFalse(yield* carriesAwareness((turnId) => compaction(turnId, "completed", 1)));
      assert.isTrue(yield* carriesAwareness());
      assert.isFalse(yield* carriesAwareness());
    }).pipe(Effect.scoped, Effect.provide(MUSE_TEST_LAYER)),
  );

  // With native MCP off, Muse gets neither the thread's credential nor its device authority.
  it.effect("does not inject an existing credential when native MCP is explicitly disabled", () =>
    Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      yield* Effect.addFinalizer(() => sessions.clear(THREAD_ID));
      yield* sessions.set({
        ...SESSION,
        capabilities: new Set(["skills:read"]),
        agentDeviceEnvironment: { PATH: "/fake/device-shim", SCIENT_DEVICE_MARKER: "enabled" },
      });
      for (const nativeId of [undefined, "saved-native-session"]) {
        const fake = yield* makeMuse();
        // This host has no sessionMcp grant: opting out must not attach a credential
        // or require a native capability that this session never requested.
        const adapter = yield* makeMuseAdapterV2({
          instanceId: INSTANCE_ID,
          settings: ENABLED_MUSE_SETTINGS,
          environment: { PATH: "/fake/bin" },
          createHost: async (options) => {
            // The opt-out withholds device and MCP authority, not T3's thread id.
            assert.deepStrictEqual(options.environment, {
              PATH: "/fake/bin",
              T3CODE_THREAD_ID: THREAD_ID,
            });
            return fake.host;
          },
        });
        const runtimePolicy = {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: null,
        } as const;
        // The shared harness does not pass `configureMcp`, so this opens the session itself.
        const session = yield* adapter.openSession({
          threadId: THREAD_ID,
          providerSessionId: ProviderSessionId.make(`session-${INSTANCE_ID}`),
          modelSelection: MODEL_SELECTION,
          runtimePolicy,
          configureMcp: false,
          ...(nativeId ? { initialNativeThreadId: nativeId } : {}),
        });
        yield* session.ensureThread({
          threadId: THREAD_ID,
          modelSelection: MODEL_SELECTION,
          runtimePolicy,
        });
        const call = yield* fake.takeCall(nativeId ? "session/resume" : "session/start");
        assert.isUndefined(call.params.config);
      }
    }).pipe(Effect.scoped, Effect.provide(MUSE_TEST_LAYER)),
  );
});
