import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpSchema from "effect-acp/compat";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  defaultAcpInitializeResult,
  makeFakeAcpRuntime,
  type FakeAcpRuntimeController,
} from "@t3tools/provider-acp/testing";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { makeAntigravityAcpRuntime } from "../../provider/acp/AntigravityAcpSupport.ts";
import { normalizeAntigravitySessionUpdate } from "../../provider/acp/AntigravityProtocol.ts";
import { makeTurnInput } from "./AcpAdapter.testkit.ts";
import { makeAntigravityAdapter } from "./AntigravityAdapter.ts";

const layerSession = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  McpProviderSessions.layer,
  TestProviderHost.layer().pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
);

const STATE = "synthetic-state-0123456789";
const SIGN_IN_URL = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: "synthetic-client.example",
  code_challenge: "synthetic-challenge",
  redirect_uri: "http://127.0.0.1:57512/callback",
  response_type: "code",
  state: STATE,
}).toString()}`;
const CARD = `<plugin-card catalog-id="gmail"></plugin-card>`;
const CHALLENGE = [
  "Command exited with code 1.",
  "gmail: gmail/google needs authentication (not signed in). Show the user this card on its own line:\r",
  `${CARD}\r`,
  `Only if the card can't be shown, give them this sign-in link instead: ${SIGN_IN_URL}\r`,
].join("\n");

/** An installed Gmail plugin whose manifest names `clientId` as its OAuth client. */
const installGmail = Effect.fn("installGmail")(function* (clientId: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const plugins = yield* fileSystem.makeTempDirectoryScoped();
  const folder = path.join(plugins, "gmail");
  yield* fileSystem.makeDirectory(folder);
  yield* fileSystem.writeFileString(
    path.join(folder, "plugin.json"),
    JSON.stringify({ name: "gmail", displayName: "Gmail" }),
  );
  yield* fileSystem.writeFileString(
    path.join(folder, "auth.json"),
    JSON.stringify({
      providers: {
        google: {
          clis: ["gmail"],
          oauth2: { authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth", clientId },
        },
      },
    }),
  );
  return plugins;
});

/** One turn whose tool ran `command` and printed the Gmail challenge, then repeated it. */
const runChallengeTurn = Effect.fn("runChallengeTurn")(function* (turn: {
  readonly command: string;
  readonly manifestClientId: string;
}) {
  const pluginsDirectory = yield* installGmail(turn.manifestClientId);
  const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const crypto = yield* SecureRandom.SecureRandom;
  const mockAgentPath = yield* path.fromFileUrl(
    new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
  );
  type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
  let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
  const instanceId = ProviderInstanceId.make("antigravity-plugin-sign-in-test");
  const threadId = ThreadId.make("thread-antigravity-plugin-sign-in");
  const adapter = yield* makeAntigravityAdapter({
    instanceId,
    selfInvocation: yield* resolveSelfInvocation(),
    makeRuntime: (input) =>
      makeAntigravityAcpRuntime({
        ...input,
        childProcessSpawner,
        spawn: {
          command: process.execPath,
          args: [mockAgentPath],
          cwd: input.cwd,
          env: { T3_ACP_ANTIGRAVITY: "1" },
        },
      }).pipe(
        Effect.provideService(SecureRandom.SecureRandom, crypto),
        Effect.map((runtime): RuntimeService => ({
          ...runtime,
          handleSessionUpdate: (handler) =>
            Effect.sync(() => {
              sessionUpdate = handler;
            }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
          prompt: () =>
            Effect.gen(function* () {
              const send = (update: EffectAcpSchema.SessionUpdate) =>
                sessionUpdate === undefined
                  ? Effect.die("the adapter must handle session updates")
                  : sessionUpdate(
                      normalizeAntigravitySessionUpdate({
                        sessionId: "mock-session-1",
                        update,
                      }),
                    );
              const rawInput = { CommandLine: turn.command };
              yield* send({
                sessionUpdate: "tool_call",
                toolCallId: "call-gmail",
                title: turn.command,
                kind: "execute",
                status: "in_progress",
                rawInput,
              });
              yield* send({
                sessionUpdate: "tool_call_update",
                toolCallId: "call-gmail",
                kind: "execute",
                status: "completed",
                rawInput,
                rawOutput: { output: CHALLENGE, exit_code: 1 },
                content: [{ type: "content", content: { type: "text", text: CHALLENGE } }],
              });
              const reply = `Sign in with ${SIGN_IN_URL}\n\n${CARD}`;
              for (const text of [reply.slice(0, 40), reply.slice(40, 120), reply.slice(120)]) {
                yield* send({
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text },
                });
              }
              return { stopReason: "end_turn" as const };
            }),
        })),
      ),
    withProcess: (_stop, task) => task,
    defaultModel: Effect.undefined,
    pluginsDirectory,
  });
  const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd: process.cwd(),
  });
  const modelSelection = { instanceId, model: "gemini-test-low" } as const;
  const session = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("provider-session-antigravity-plugin-sign-in"),
    modelSelection,
    runtimePolicy,
  });
  const providerThread = yield* session.ensureThread({
    threadId,
    modelSelection,
    runtimePolicy,
  });
  const now = yield* DateTime.now;
  yield* session.startTurn({
    appThread: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make("project-antigravity-plugin-sign-in"),
      title: "Antigravity plugin sign-in",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: process.cwd(),
      activeProviderThreadId: providerThread.id,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    threadId,
    runId: RunId.make("run-antigravity-plugin-sign-in"),
    runOrdinal: 1,
    providerTurnOrdinal: 1,
    attemptId: RunAttemptId.make("attempt-antigravity-plugin-sign-in"),
    rootNodeId: NodeId.make("node-antigravity-plugin-sign-in"),
    providerThread,
    message: {
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make("message-antigravity-plugin-sign-in"),
      text: "list my three newest emails",
      attachments: [],
    },
    modelSelection,
    runtimePolicy,
  });
  const events = Array.from(
    yield* session.events.pipe(
      Stream.takeUntil((event) => event.type === "turn.terminal"),
      Stream.runCollect,
    ),
  );
  const notices = events.flatMap((event) =>
    event.type === "turn_item.updated" && event.turnItem.type === "system_notice"
      ? [event.turnItem]
      : [],
  );
  return { events, notices, session, providerThread, threadId };
});

describe("AntigravityAdapter plugin sign-in", () => {
  it.effect("offers a plugin sign-in and keeps its page off the transcript", () =>
    Effect.gen(function* () {
      const { events, notices, session, providerThread, threadId } = yield* runChallengeTurn({
        command: "gmail readonly search --max 3",
        manifestClientId: "synthetic-client.example",
      });
      const serialized = JSON.stringify(events);
      assert.notInclude(serialized, STATE);
      assert.notInclude(serialized, "synthetic-challenge");
      assert.strictEqual(notices.length, 1);
      const pluginSignIn = notices[0]?.pluginSignIn;
      assert.deepInclude(pluginSignIn, { plugin: "gmail", displayName: "Gmail" });
      const reply = events.findLast(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
      );
      assert.strictEqual(
        reply?.type === "turn_item.updated" && reply.turnItem.type === "assistant_message"
          ? reply.turnItem.text
          : undefined,
        "Sign in with [sign-in link removed]\n\n",
      );

      const open = session.scientPluginSignIn?.open;
      assert.isDefined(open);
      const opened = yield* open!({
        threadId,
        providerThread,
        attemptId: pluginSignIn!.attemptId,
      });
      assert.strictEqual(opened.authorizationUrl, SIGN_IN_URL);
      const otherThread = yield* open!({
        threadId: ThreadId.make("thread-other"),
        providerThread,
        attemptId: pluginSignIn!.attemptId,
      }).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(otherThread));
    }).pipe(Effect.scoped, Effect.provide(layerSession)),
  );

  // regression: any tool's output, or another OAuth client, used to earn a trusted notice.
  it.effect.each([
    {
      label: "a tool that is not the plugin's CLI",
      command: "cat notes.txt",
      client: "synthetic-client.example",
    },
    {
      label: "a page for another OAuth client",
      command: "gmail readonly search",
      client: "other-client.example",
    },
  ])(
    "offers no sign-in for $label, and still keeps the page off the transcript",
    ({ command, client }) =>
      Effect.gen(function* () {
        const { events, notices } = yield* runChallengeTurn({ command, manifestClientId: client });
        assert.strictEqual(notices.length, 0);
        assert.notInclude(JSON.stringify(events), STATE);
      }).pipe(Effect.scoped, Effect.provide(layerSession)),
  );
});

describe("AntigravityAdapter harness recovery", () => {
  it.live("resumes the saved session after a harness failure races end_turn", () => {
    let terminationCount = 0;
    return Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const workspace = yield* fileSystem.makeTempDirectoryScoped();
      const requestLogPath = path.join(workspace, "requests.jsonl");
      let processCount = 0;
      const firstRuntimeTerminated = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("antigravity-recovery-test");
      const adapter = yield* makeAntigravityAdapter({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) =>
          Effect.suspend(() => {
            processCount += 1;
            const processNumber = processCount;
            return makeAntigravityAcpRuntime({
              ...input,
              onTermination: (error) =>
                (input.onTermination?.(error) ?? Effect.void).pipe(
                  Effect.tap(
                    Effect.sync(() => {
                      terminationCount += 1;
                    }),
                  ),
                  Effect.andThen(
                    processNumber === 1
                      ? Deferred.succeed(firstRuntimeTerminated, undefined)
                      : Effect.void,
                  ),
                ),
              childProcessSpawner,
              spawn: {
                command: process.execPath,
                args: [mockAgentPath],
                cwd: input.cwd,
                env: {
                  T3_ACP_ANTIGRAVITY: "1",
                  T3_ACP_REQUEST_LOG_PATH: requestLogPath,
                  ...(processNumber === 1 ? { T3_ACP_ANTIGRAVITY_HARNESS_FAILURE: "1" } : {}),
                },
              },
            }).pipe(Effect.provideService(SecureRandom.SecureRandom, crypto));
          }),
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
      });
      const threadId = ThreadId.make("thread-antigravity-recovery");
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: workspace,
      });
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-recovery"),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
      yield* session.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      const terminal = Stream.fromQueue(events).pipe(
        Stream.filter((event) => event.type === "turn.terminal"),
        Stream.runHead,
      );
      yield* session.startTurn(
        makeTurnInput({ threadId, providerThread, instanceId, runtimePolicy, modelSelection, now }),
      );
      const first = yield* terminal;
      assert.equal(first._tag, "Some");
      if (first._tag === "Some") assert.include(["failed", "completed"], first.value.status);
      // The adapter must retire the first process even when end_turn won the race.
      yield* Deferred.await(firstRuntimeTerminated);
      yield* session.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          modelSelection,
          now,
          ordinal: 2,
        }),
      );
      const completed = yield* terminal;
      assert.equal(completed._tag, "Some");
      if (completed._tag === "Some") assert.equal(completed.value.status, "completed");
      assert.equal(processCount, 2);
      assert.equal(terminationCount, 1);
      const requests = (yield* fileSystem.readFileString(requestLogPath))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method?: string; params?: { sessionId?: string } });
      const resumeRequests = requests.filter((request) => request.method === "session/resume");
      assert.equal(resumeRequests.length, 1);
      assert.equal(resumeRequests[0]?.params?.sessionId, "mock-session-1");
    }).pipe(
      Effect.provide(layerSession),
      Effect.scoped,
      Effect.tap(Effect.sync(() => assert.equal(terminationCount, 1))),
    );
  });
});

describe("AntigravityAdapter client file reads", () => {
  it.effect("keeps reads inside the session workspace however the path is spelled", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-ag-ws-" });
      const outside = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-ag-out-" });
      const sessionId = "mock-session-1";
      const instanceId = ProviderInstanceId.make("antigravity-scient-file-reads");
      const controllers: Array<FakeAcpRuntimeController> = [];
      const adapter = yield* makeAntigravityAdapter({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
        makeRuntime: (runtimeInput) =>
          Effect.gen(function* () {
            const fake = yield* makeFakeAcpRuntime({
              sessionId,
              initializeResult: defaultAcpInitializeResult({
                agentInfo: { name: "Antigravity ACP Server", version: "1.5.11" },
                agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
              }),
              configOptions: [
                {
                  id: "model",
                  name: "Model",
                  category: "model",
                  type: "select",
                  currentValue: "gemini-test-low",
                  options: [{ value: "gemini-test-low", name: "Gemini Test Low" }],
                },
              ],
              models: {
                currentModelId: "gemini-test-low",
                availableModels: [{ modelId: "gemini-test-low", name: "Gemini Test Low" }],
              },
              onPrompt: () => Effect.succeed({ stopReason: "end_turn" as const }),
            });
            controllers.push(fake.controller);
            yield* Effect.addFinalizer(() => fake.controller.close());
            return fake.attach(runtimeInput);
          }),
      });
      const harness = yield* AdapterHarness.open(adapter, {
        threadId: ThreadId.make("thread-antigravity-scient-file-reads"),
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-scient-reads"),
        modelSelection: { instanceId, model: "gemini-test-low" },
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: workspace,
      });
      yield* harness.ensureThread();
      const read = (filePath: string) =>
        controllers.at(-1)!.readTextFile({ sessionId, path: filePath });

      // A name that only starts with `..` is still inside the workspace, as a file or a folder.
      const dotNotes = path.join(workspace, "..notes");
      yield* fileSystem.writeFileString(dotNotes, "file notes");
      assert.equal((yield* read(dotNotes)).content, "file notes");
      yield* fileSystem.remove(dotNotes);
      const nestedNotes = path.join(dotNotes, "nested", "entry.txt");
      yield* fileSystem.makeDirectory(path.dirname(nestedNotes), { recursive: true });
      yield* fileSystem.writeFileString(nestedNotes, "nested notes");
      assert.equal((yield* read(nestedNotes)).content, "nested notes");

      const parentRead = yield* read(path.join(workspace, "..")).pipe(Effect.flip);
      assert.include(parentRead.message, "outside the session workspace");
      const sibling = path.join(outside, "sibling");
      yield* fileSystem.makeDirectory(sibling);
      const siblingFile = path.join(sibling, "secret.txt");
      yield* fileSystem.writeFileString(siblingFile, "sibling secret");
      const siblingTraversal = `${workspace}${path.sep}${path.relative(workspace, siblingFile)}`;
      assert.isTrue(
        Exit.isFailure(yield* read(siblingTraversal).pipe(Effect.exit)),
        "parent traversal cannot read a sibling",
      );
    }).pipe(Effect.scoped, Effect.provide(layerSession)),
  );
});
