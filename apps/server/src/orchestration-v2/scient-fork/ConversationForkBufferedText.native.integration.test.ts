import * as ServerSettings from "../../serverSettings.ts";
import { layerFromMigratedPath as makeSqlitePersistenceLive } from "../../testUtils/migratedDatabaseFile.ts";
import { migratedDatabase } from "../../testUtils/migratedSqliteTemplate.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as CodexClient from "effect-codex-app-server/client";
import * as CodexReplay from "effect-codex-app-server/replay";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import packageJson from "../../../package.json" with { type: "json" };
import * as ServerConfig from "../../config.ts";
import { layerMemory as sqliteLayerMemory } from "../../persistence/Sqlite.ts";
import { buildScientRuntimeInstructions } from "../../provider/ScientRuntimeInstructions.ts";
import { buildScientAwareness } from "../../provider/ScientAwareness.ts";
import * as CodexAdapter from "../Adapters/CodexAdapter.ts";
import * as CodexAdapterSupport from "../Adapters/CodexAdapterSupport.ts";
import { CodexOrchestratorReplayHarness } from "../Adapters/CodexAdapter.testkit.ts";
import { OrchestrationEffectWorkerV2 } from "../EffectWorker.ts";
import { EffectOutboxV2 } from "../EffectOutbox.ts";
import { CommandReceiptStoreV2 } from "../CommandReceiptStore.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { makeTurnItem, turnItemUpdatedEvent } from "../../../testkit/PersistenceFixtures.ts";
import { EventSinkV2 } from "../EventSink.ts";
import { EventStoreV2 } from "../EventStore.ts";
import { OrchestratorV2 } from "../Orchestrator.ts";
import type { ThreadManagementServiceShape } from "../ThreadManagementService.ts";
import { layer as allocatorLayer } from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { layerFromAdaptersEffect } from "../ProviderAdapterRegistry.ts";
import { DEFAULT_CODEX_SETTINGS } from "../Adapters/CodexAdapter.replay.testkit.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  ProviderAdapterOpenSessionError,
  type ProviderTextSnapshotOwner,
  type ProviderTextSnapshotBatch,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { ProviderSessionManagerV2 } from "../ProviderSessionManager.ts";
import { ProjectionStoreV2, layer as projectionStoreLayer } from "../ProjectionStore.ts";
import { checkpointRefForThreadTurn } from "./ForkCheckpointBaseline.ts";
import { observeCheckpointOwnership } from "./checkpointOwnershipCompletion.testkit.ts";
import {
  layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry,
  makeReplayServerConfig,
} from "../../../testkit/ProviderReplayHarness.ts";
import { makeProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as PortScanner from "../../preview/PortScanner.ts";
import { forkConversation, conversationForkOf } from "../../../testkit/ConversationForkCommand.ts";
import { materializeCodexThreadSetup } from "../../../testkit/CodexReplayThreadSetup.ts";

const isThreadPayload = Schema.is(Schema.Struct({ threadId: Schema.String }));
const projectionStoreMemory = projectionStoreLayer.pipe(Layer.provideMerge(sqliteLayerMemory));
const encodeForkEvidence = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

function makeCodexReplayTurn(input: {
  readonly id: string;
  readonly status: "inProgress" | "completed" | "interrupted" | "failed";
}): Record<string, unknown> {
  const terminal =
    input.status === "completed" || input.status === "interrupted" || input.status === "failed";
  return {
    id: input.id,
    items: [],
    itemsView: "notLoaded",
    status: input.status,
    error: null,
    startedAt: 1782622440,
    completedAt: terminal ? 1782622450 : null,
    durationMs: null,
  };
}
function codexReplayPreamble(input: {
  readonly nativeThreadId: string;
  readonly nativeTurnId: string;
  readonly prompt: string;
  /** Text the adapter should send, when it differs from what the user typed. */
  readonly sentPrompt?: string;
  readonly startRequestId?: number;
  readonly configRequestId?: number;
  readonly turnRequestId?: number;
  readonly cwd?: string;
}): Array<CodexReplay.CodexAppServerReplayEntry> {
  return [
    {
      type: "expect_outbound",
      label: "initialize",
      // Synthetic request expectation uses Scient's shared client identity;
      // native response/event frames retain their recorded protocol shapes.
      frame: {
        id: 1,
        method: "initialize",
        params: {
          clientInfo: {
            name: "t3code_desktop",
            title: "Scient Desktop",
            version: packageJson.version,
          },
          capabilities: {
            experimentalApi: true,
            extensions: {
              "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
            },
            optOutNotificationMethods: ["turn/diff/updated"],
          },
        },
      },
    },
    {
      type: "emit_inbound",
      label: "initialize",
      frame: {
        id: 1,
        result: {
          userAgent: "T3 Code/0.156.1",
          codexHome: "/tmp/codex-home",
          platformFamily: "unix",
          platformOs: "macos",
        },
      },
    },
    { type: "expect_outbound", label: "initialized", frame: { method: "initialized" } },
    {
      type: "expect_outbound",
      label: "thread/start",
      frame: {
        id: input.startRequestId ?? 2,
        method: "thread/start",
        params: {
          config: CodexAdapter.CODEX_THREAD_CONFIG,
          model: "gpt-5.4",
          ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
        },
      },
    },
    {
      type: "emit_inbound",
      label: "thread/start",
      frame: {
        id: input.startRequestId ?? 2,
        result: {
          thread: {
            id: input.nativeThreadId,
            sessionId: input.nativeThreadId,
            forkedFromId: null,
            preview: "",
            ephemeral: false,
            modelProvider: "openai",
            createdAt: 1782622440,
            updatedAt: 1782622440,
            status: { type: "idle" },
            path: `/tmp/${input.nativeThreadId}.jsonl`,
            cwd: input.cwd ?? "/workspace",
            cliVersion: "0.144.0",
            source: "vscode",
            threadSource: null,
            agentNickname: null,
            agentRole: null,
            gitInfo: null,
            name: null,
            turns: [],
          },
          model: "gpt-5.4",
          modelProvider: "openai",
          serviceTier: null,
          cwd: input.cwd ?? "/workspace",
          instructionSources: [],
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false },
          reasoningEffort: "medium",
        },
      },
    },
    // Codex reads its configured reasoning summary before every turn/start.
    {
      type: "expect_outbound",
      label: "config/read",
      frame: {
        id: input.configRequestId ?? 3,
        method: "config/read",
        params: { cwd: input.cwd ?? "/workspace", includeLayers: false },
      },
    },
    {
      type: "emit_inbound",
      label: "config/read",
      frame: { id: input.configRequestId ?? 3, result: { config: {}, origins: {} } },
    },
    {
      type: "expect_outbound",
      label: "turn/start",
      frame: {
        id: input.turnRequestId ?? 4,
        method: "turn/start",
        params: {
          threadId: input.nativeThreadId,
          input: [{ type: "text", text: input.sentPrompt ?? input.prompt }],
          cwd: input.cwd ?? "/workspace",
          model: "gpt-5.4",
          approvalPolicy: "never",
          approvalsReviewer: "user",
          sandboxPolicy: { type: "dangerFullAccess" },
          summary: "auto",
          collaborationMode: { mode: "default", settings: { model: "gpt-5.4" } },
          additionalContext: {
            t3_code_runtime: {
              kind: "application",
              value: buildScientRuntimeInstructions({
                harness: "Codex",
                pullRequestLinking: false,
                model: "gpt-5.4",
                reasoningEffort: "medium",
              }),
            },
            scient_awareness: { kind: "application", value: buildScientAwareness() },
          },
        },
      },
    },
    {
      type: "emit_inbound",
      label: "turn/start",
      frame: {
        id: input.turnRequestId ?? 4,
        result: { turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: "inProgress" }) },
      },
    },
    {
      type: "emit_inbound",
      label: "turn/started",
      frame: {
        method: "turn/started",
        params: {
          threadId: input.nativeThreadId,
          turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: "inProgress" }),
        },
      },
    },
  ];
}
function makeCodexReplayTranscript(input: {
  readonly scenario: string;
  readonly entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>;
}): CodexReplay.CodexAppServerReplayTranscript {
  return {
    provider: "codex",
    protocol: "codex.app-server",
    version: "0.144.0",
    scenario: input.scenario,
    entries: input.entries,
  };
}
// A provider turn's terminal event lands before the run's final write, which
// enqueues its checkpoint effect; drain only once the run has left `running`.
const providerTurnSettled =
  (status: "completed" | "interrupted") => (p: OrchestrationV2ThreadProjection) =>
    p.providerTurns.some((turn) => turn.status === status) && p.runs[0]?.status !== "running";
const waitFor = Effect.fnUntraced(function* (
  threadId: ThreadId,
  predicate: (projection: OrchestrationV2ThreadProjection) => boolean,
) {
  const orchestrator = yield* OrchestratorV2;
  const cursor = yield* orchestrator.getThreadEventSequence(threadId);
  const pull = yield* Stream.toPull(
    orchestrator.streamStoredEventsFrom({ threadId, afterSequence: cursor }),
  );
  const found = yield* Stream.concat(
    Stream.fromEffect(orchestrator.getThreadProjection(threadId)),
    Stream.fromPull(Effect.succeed(pull)).pipe(
      Stream.mapEffect(() => orchestrator.getThreadProjection(threadId)),
    ),
  ).pipe(Stream.filter(predicate), Stream.runHead, Effect.timeout("15 seconds"));
  assert.ok(Option.isSome(found));
  return found.value;
});
it.live.each(
  (
    [
      {
        mode: "empty",
        streaming: "turn",
        clean: false,
        control: "none",
        title: "acknowledges a genuinely empty native buffer only through the guarded SQL owner",
      },
      {
        mode: "buffer",
        streaming: "turn",
        clean: false,
        control: "none",
        title: "freezes received coalescer-held Codex text without finalizing the running source",
      },
      {
        mode: "block",
        streaming: "paragraph",
        clean: false,
        control: "none",
        title: "captures full incomplete Markdown through the native paragraph filter",
      },
      {
        mode: "clean",
        streaming: "paragraph",
        clean: true,
        control: "none",
        title: "captures clean retained native text after normal filtering truncated it",
      },
      {
        mode: "sql-retry",
        streaming: "turn",
        clean: false,
        control: "sql",
        title: "rolls back a real raw-item SQL failure and forks the saved history",
      },
      {
        mode: "cancel-retry",
        streaming: "turn",
        clean: false,
        control: "cancel",
        title:
          "cancels the capture waiter before SQL finishes without hanging or publishing a child",
      },
      {
        mode: "timeout-retry",
        streaming: "turn",
        clean: false,
        control: "timeout",
        title:
          "expires a stalled real text consumer without stopping the source and forks the saved history",
      },
      {
        mode: "cancel-ordinary",
        streaming: "paragraph",
        clean: false,
        control: "cancel-ordinary",
        title:
          "delivers the original ordinary prefix without recapture after cancel before carrier consumption",
      },
      {
        mode: "sql-ordinary",
        streaming: "paragraph",
        clean: false,
        control: "sql-ordinary",
        title: "delivers the original ordinary prefix without recapture after raw SQL failure",
      },
      {
        mode: "pooled",
        streaming: "turn",
        clean: false,
        control: "pooled",
        title:
          "captures simultaneous native roots through one pooled SDK owner without crossing consumers",
      },
      {
        mode: "before-ack-delta",
        streaming: "turn",
        clean: false,
        control: "pre-delta",
        title:
          "forks saved history, not newer received native text, before the owning SQL acknowledgement",
      },
      {
        mode: "replaced-generation",
        streaming: "turn",
        clean: false,
        control: "close",
        title:
          "forks saved history when a generation retires during planning after reopening the same session ID",
      },
      {
        mode: "eof-after-ack",
        streaming: "turn",
        clean: false,
        control: "eof-final",
        title:
          "forks saved history on actual SDK termination during slow planning after raw SQL acknowledgement",
      },
      {
        mode: "detached-owner",
        streaming: "turn",
        clean: false,
        control: "detach",
        title: "settles a pending capture when the real manager detaches its native owner",
      },
      {
        mode: "eof-waiter",
        streaming: "turn",
        clean: false,
        control: "eof",
        title:
          "settles a pending native capture on actual SDK transport failure and forks the saved history",
      },
      {
        mode: "stop-before-sql",
        streaming: "turn",
        clean: false,
        control: "stop",
        title: "forks saved history when a durable Stop is admitted before raw SQL capture",
      },
      {
        mode: "replacement",
        streaming: "paragraph",
        clean: false,
        control: "replacement",
        title:
          "protects captured raw text from shortened filtering and accepts genuine final replacement once",
      },
      {
        mode: "healthy-suffix",
        streaming: "paragraph",
        clean: false,
        control: "healthy",
        title:
          "accepts a frozen prefix while healthy native suffix reaches SQL during slow planning",
      },
      {
        mode: "workspace-control",
        streaming: "turn",
        clean: false,
        control: "workspace",
        title:
          "forks saved history when the captured workspace branch changes during slow planning",
      },
      {
        mode: "workspace-new-worktree",
        streaming: "turn",
        clean: false,
        control: "workspace",
        title: "releases a discarded new-worktree attempt's snapshot before forking saved history",
      },
      {
        mode: "workspace-resource",
        streaming: "turn",
        clean: false,
        control: "resource",
        title: "refuses an unavailable captured workspace during slow planning",
      },
      {
        mode: "completed-cutoff",
        streaming: "turn",
        clean: false,
        control: "complete",
        title: "forks saved history when the native turn completes during fork planning",
      },
      {
        mode: "sql-cutoff",
        streaming: "turn",
        clean: false,
        control: "metadata",
        title: "forks saved history after a rollback control change follows native capture",
      },
      {
        mode: "foreign-owner",
        streaming: "turn",
        clean: false,
        control: "foreign",
        title: "rejects foreign native identities and preserves actual receipt replay",
      },
    ] as const
  ).map((scenario) => {
    const mode = scenario.mode;

    return { caseTitle: scenario.title, scenario, mode };
  }),
)("$caseTitle", ({ scenario, mode }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* checkpointWorkspace(`native-fork-${mode}`);
      const privateRoot = yield* fs.makeTempDirectoryScoped({
        prefix: `scient-native-fork-${mode}-`,
      });
      const home = path.join(privateRoot, "home");
      yield* fs.makeDirectory(home);
      const config = yield* makeReplayServerConfig(`native-fork-${mode}`);
      yield* Effect.addFinalizer(() =>
        fs.remove(config.baseDir, { recursive: true }).pipe(Effect.orDie),
      );
      const database = path.join(privateRoot, "state.sqlite");
      const nativeThreadId = `native-fork-${mode}`;
      const nativeTurnId = `native-turn-${mode}`;
      const nativeItemId = "buffered-answer";
      const peerNativeThreadId = `${nativeThreadId}-peer`;
      const peerNativeTurnId = `${nativeTurnId}-peer`;
      const peerId = ThreadId.make(`${mode}-peer`);
      const peerForkId = ThreadId.make(`${mode}-peer-child`);
      const peerPrefix = "Independent peer prefix. ";
      const peerSuffix = "Peer finished.";
      const peerPrompt = "Write an independent peer answer";
      const prefix =
        mode === "empty"
          ? ""
          : ["cancel-ordinary", "sql-ordinary"].includes(scenario.control)
            ? "Ready paragraph.\n\n"
            : scenario.streaming === "paragraph"
              ? "Ready paragraph.\n\n```ts\nheld"
              : "Held in memory so far. ";
      const suffix =
        scenario.control === "healthy" ? "\n```\n\nThen the rest.\n\n" : "Then the rest.";
      const threadId = ThreadId.make(`native-fork-${mode}-source`);
      const forkId = ThreadId.make(`native-fork-${mode}-child`);
      // The child a failed capture forks from saved history, if any.
      let savedHistoryChild: unknown = undefined;
      const projectId = ProjectId.make(`native-fork-${mode}-project`);
      const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
      const prompt = "Write a partial answer";
      const nativePlan: CodexReplay.CodexAppServerReplayEntry = {
        type: "emit_inbound",
        label: "after-normal-frame",
        frame: {
          method: "turn/plan/updated",
          params: {
            threadId: nativeThreadId,
            turnId: nativeTurnId,
            explanation: "Native output continues",
            plan: [{ step: "Finish answer", status: "inProgress" }],
          },
        },
      };
      const finalText =
        scenario.control === "replacement"
          ? "A genuinely replaced native final answer."
          : prefix + suffix;
      const nativeDelta = (
        delta: string,
      ): Extract<CodexReplay.CodexAppServerReplayEntry, { readonly type: "emit_inbound" }> => ({
        type: "emit_inbound",
        label: "assistant delta",
        frame: {
          method: "item/agentMessage/delta",
          params: {
            threadId: nativeThreadId,
            turnId: nativeTurnId,
            itemId: nativeItemId,
            delta,
          },
        },
      });
      const endEntries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry> = [
        nativeDelta(suffix),
        {
          type: "emit_inbound",
          label: "turn completion",
          frame: {
            method: "turn/completed",
            params: {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
            },
          },
        },
      ];
      const peerDelta = (
        delta: string,
      ): Extract<CodexReplay.CodexAppServerReplayEntry, { readonly type: "emit_inbound" }> => ({
        type: "emit_inbound",
        frame: {
          method: "item/agentMessage/delta",
          params: {
            threadId: peerNativeThreadId,
            turnId: peerNativeTurnId,
            itemId: "peer-buffered-answer",
            delta,
          },
        },
      });
      const detachEntries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry> = [
        { ...nativePlan, label: "after-running-fork" },
        {
          type: "expect_outbound",
          frame: {
            id: 5,
            method: "turn/interrupt",
            params: { threadId: nativeThreadId, turnId: nativeTurnId },
          },
        },
        { type: "emit_inbound", frame: { id: 5, result: {} } },
        {
          type: "emit_inbound",
          frame: {
            method: "turn/completed",
            params: {
              threadId: nativeThreadId,
              turn: makeCodexReplayTurn({ id: nativeTurnId, status: "interrupted" }),
            },
          },
        },
        {
          type: "expect_outbound",
          frame: { id: 6, method: "thread/unsubscribe", params: { threadId: nativeThreadId } },
        },
        { type: "emit_inbound", frame: { id: 6, result: { status: "unsubscribed" } } },
        {
          type: "emit_inbound",
          frame: { method: "thread/closed", params: { threadId: nativeThreadId } },
        },
      ];
      const transcript = yield* CodexOrchestratorReplayHarness.decodeTranscript(
        makeCodexReplayTranscript({
          scenario: `running-fork-${mode}`,
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt, cwd }),
            ...(mode === "empty" ? [] : [nativeDelta(prefix)]),
            ...(["eof", "eof-final"].includes(scenario.control)
              ? [
                  { ...nativePlan, label: "after-running-fork" },
                  {
                    type: "runtime_exit" as const,
                    status: "error" as const,
                    error: "Controlled synthetic native EOF",
                  },
                ]
              : scenario.control === "detach"
                ? detachEntries
                : scenario.control === "pooled"
                  ? [
                      { ...nativePlan, label: "after-running-fork" },
                      ...codexReplayPreamble({
                        nativeThreadId: peerNativeThreadId,
                        nativeTurnId: peerNativeTurnId,
                        prompt: peerPrompt,
                        cwd,
                        startRequestId: 5,
                        configRequestId: 6,
                        turnRequestId: 7,
                      }).slice(3),
                      peerDelta(peerPrefix),
                      {
                        ...nativePlan,
                        label: "peer-held",
                        frame: {
                          method: "turn/plan/updated",
                          params: {
                            threadId: peerNativeThreadId,
                            turnId: peerNativeTurnId,
                            explanation: "Peer continues",
                            plan: [{ step: "Finish peer", status: "inProgress" }],
                          },
                        },
                      },
                      ...endEntries,
                      peerDelta(peerSuffix),
                      {
                        type: "emit_inbound" as const,
                        frame: {
                          method: "turn/completed",
                          params: {
                            threadId: peerNativeThreadId,
                            turn: makeCodexReplayTurn({
                              id: peerNativeTurnId,
                              status: "completed",
                            }),
                          },
                        },
                      },
                    ]
                  : [
                      { ...nativeDelta(suffix), label: "after-running-fork" },
                      nativePlan,
                      ...(scenario.control === "replacement"
                        ? [
                            {
                              type: "emit_inbound" as const,
                              label: "before-completion",
                              frame: {
                                method: "item/completed",
                                params: {
                                  threadId: nativeThreadId,
                                  turnId: nativeTurnId,
                                  item: {
                                    type: "agentMessage",
                                    id: nativeItemId,
                                    text: finalText,
                                  },
                                },
                              },
                            },
                          ]
                        : []),
                      ...endEntries
                        .slice(1)
                        .map((entry) =>
                          entry.type === "emit_inbound"
                            ? { ...entry, label: "before-completion" }
                            : entry,
                        ),
                    ]),
          ],
        }),
      );
      const gate = makeProviderReplayGate([
        "after-running-fork",
        "after-normal-frame",
        "before-completion",
        "peer-held",
      ]);
      yield* Effect.addFinalizer(() => Effect.sync(() => gate.releaseAll()));
      const received = yield* Deferred.make<void>();
      const carrierHeld = yield* Deferred.make<void>();
      const releaseCarrier = yield* Deferred.make<void>();
      const snapshotBatches: ProviderTextSnapshotBatch[] = [];
      const retiredTokens: symbol[] = [];
      const normalFrame = yield* Deferred.make<void>();
      const planCommitted = yield* Deferred.make<void>();
      yield* Effect.addFinalizer(() => Deferred.succeed(releaseCarrier, undefined));
      const peerReceived = yield* Deferred.make<void>();
      const nativeEnded = yield* Deferred.make<void>();
      const laterReceived = yield* Deferred.make<void>();
      const planQueued = yield* Deferred.make<void>();
      const replacementOpened = yield* Deferred.make<void>();
      const releasePlan = yield* Deferred.make<void>();
      const cutoffRace = [
        "healthy",
        "complete",
        "metadata",
        "workspace",
        "resource",
        "close",
        "eof-final",
      ].includes(scenario.control);
      let planHeld = false;
      yield* Effect.addFinalizer(() => Deferred.succeed(releasePlan, undefined));
      const emissionHeld = yield* Deferred.make<void>();
      const releaseEmission = yield* Deferred.make<void>();
      const captureQueued = yield* Deferred.make<void>();
      const releaseCapture = yield* Deferred.make<void>();
      const expireCapture = yield* Deferred.make<void>();
      const captureCommitted = yield* Deferred.make<void>();
      const filteredItemCommitted = yield* Deferred.make<void>();
      let rawCaptureCount = 0;
      let rawCaptureFailure = "";
      let fixtureOrchestrator: OrchestratorV2["Service"] | undefined;
      const delegatedStops: Array<
        Parameters<ThreadManagementServiceShape["stopDelegatedTasks"]>[0]
      > = [];
      yield* Effect.addFinalizer(() => Deferred.succeed(releaseCapture, undefined));
      yield* Effect.addFinalizer(() => Deferred.succeed(releaseEmission, undefined));
      const realClock = yield* Clock.Clock;
      const heldClock: Clock.Clock = {
        ...realClock,
        currentTimeMillisUnsafe: () => realClock.currentTimeMillisUnsafe(),
        currentTimeNanosUnsafe: () => realClock.currentTimeNanosUnsafe(),
        monotonicTimeNanosUnsafe: () => realClock.monotonicTimeNanosUnsafe(),
        sleep: (duration) =>
          Duration.toMillis(duration) === 50
            ? Deferred.succeed(emissionHeld, undefined).pipe(
                Effect.andThen(Deferred.await(releaseEmission)),
              )
            : realClock.sleep(duration),
      };
      const receipts: Array<{
        method: string;
        payload: unknown;
      }> = [];
      const requests: Array<{
        method: string;
        params: unknown;
      }> = [];
      // SCIENT-FORK: upstream's per-thread config read and thread name precede the first turn.
      const replayed = materializeCodexThreadSetup(transcript, (native) =>
        native === peerNativeThreadId ? "Independent peer" : "Native running fork",
      );
      const driver = yield* CodexReplay.makeReplayDriver(replayed, {
        beforeEmitInbound: (entry) =>
          Effect.promise((signal) => gate.beforeEmit(entry.label, signal)),
      });
      let clientOpens = 0;
      const factoryLayer = Layer.succeed(CodexAdapterSupport.CodexAppServerClientFactory, {
        open: (input) =>
          Effect.gen(function* () {
            clientOpens++;
            const selectedDriver =
              scenario.control === "close" && clientOpens > 1
                ? yield* CodexReplay.makeReplayDriver(
                    makeCodexReplayTranscript({
                      scenario: "replacement-empty-runtime",
                      entries: [],
                    }),
                  )
                : driver;
            const context = yield* Layer.build(
              CodexReplay.layerReplayWithDriver(selectedDriver, {
                onTermination: (cause) =>
                  (input.onTermination?.(cause) ?? Effect.void).pipe(
                    Effect.andThen(Deferred.succeed(nativeEnded, undefined)),
                    Effect.asVoid,
                  ),
              }),
            ).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapterOpenSessionError({
                    driver: CodexAdapterSupport.CODEX_DRIVER_KIND,
                    providerSessionId: input.providerSessionId,
                    cause,
                  }),
              ),
            );
            const client = yield* Effect.service(CodexClient.CodexAppServerClient).pipe(
              Effect.provide(context),
            );
            return {
              ...client,
              request: (method, params) =>
                Effect.sync(() => requests.push({ method, params })).pipe(
                  Effect.andThen(client.request(method, params)),
                ),
              handleServerNotification: (method, handler) =>
                client.handleServerNotification(method, (payload) =>
                  handler(payload).pipe(
                    Effect.provideService(
                      Clock.Clock,
                      method === "item/agentMessage/delta" ? heldClock : realClock,
                    ),
                    Effect.tap(() => Effect.sync(() => receipts.push({ method, payload }))),
                    Effect.tap(() =>
                      method === "item/agentMessage/delta"
                        ? Deferred.succeed(
                            isThreadPayload(payload) && payload.threadId === peerNativeThreadId
                              ? peerReceived
                              : receipts.filter((r) => r.method === "item/agentMessage/delta")
                                    .length === 1
                                ? received
                                : laterReceived,
                            undefined,
                          )
                        : Effect.void,
                    ),
                  ),
                ),
            } satisfies CodexClient.CodexAppServerClient["Service"];
          }),
      });
      const registry = layerFromAdaptersEffect(
        CodexAdapter.createCodexAdapter({
          instanceId: modelSelection.instanceId,
          displayName: undefined,
          environment: [
            { name: "HOME", value: home, sensitive: false },
            { name: "CODEX_HOME", value: home, sensitive: false },
          ],
          enabled: true,
          config: { ...DEFAULT_CODEX_SETTINGS, homePath: home },
        }).pipe(
          Effect.map((adapter): ReadonlyArray<ProviderAdapter.ProviderAdapter["Service"]> => [
            {
              ...adapter,
              openSession: (input) =>
                adapter.openSession(input).pipe(
                  // SCIENT-FORK: the manager publishes a replacement right after this returns.
                  Effect.tap(() =>
                    clientOpens > 1 ? Deferred.succeed(replacementOpened, undefined) : Effect.void,
                  ),
                  Effect.map((runtime) => ({
                    ...runtime,
                    ...(runtime.textSnapshots === undefined
                      ? {}
                      : {
                          textSnapshots: {
                            ...runtime.textSnapshots,
                            release: (token) =>
                              runtime
                                .textSnapshots!.release(token)
                                .pipe(
                                  Effect.tap(() => Effect.sync(() => retiredTokens.push(token))),
                                ),
                            events: runtime.textSnapshots.events.pipe(
                              Stream.tap((event) => {
                                if (
                                  event.type === "internal.text_snapshot" &&
                                  ["cancel-ordinary", "sql-ordinary"].includes(scenario.control)
                                )
                                  return Effect.sync(() => snapshotBatches.push(event)).pipe(
                                    Effect.andThen(
                                      scenario.control === "cancel-ordinary"
                                        ? Deferred.succeed(carrierHeld, undefined).pipe(
                                            Effect.andThen(Deferred.await(releaseCarrier)),
                                          )
                                        : Effect.void,
                                    ),
                                  );
                                if (
                                  event.type === "internal.text_snapshot" &&
                                  ["eof", "pre-delta", "detach"].includes(scenario.control)
                                )
                                  return Deferred.succeed(carrierHeld, undefined).pipe(
                                    Effect.andThen(Deferred.await(releaseCarrier)),
                                  );
                                if (
                                  event.type === "turn_item.updated" &&
                                  event.turnItem.type === "assistant_message" &&
                                  event.turnItem.streaming &&
                                  event.turnItem.text === prefix + suffix
                                )
                                  return Deferred.succeed(normalFrame, undefined).pipe(
                                    Effect.asVoid,
                                  );
                                return Effect.void;
                              }),
                            ),
                          },
                        }),
                  })),
                ),
            },
          ]),
        ),
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            PortScanner.layerTest,
            factoryLayer,
            Layer.succeed(ServerConfig.ServerConfig, config),
            allocatorLayer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
            ServerSettings.layerTest().pipe(Layer.orDie),
            McpProviderSessions.layer,
            NodeServices.layer,
            NodeCrypto.layer,
          ),
        ),
      );
      yield* fs.copyFile(yield* migratedDatabase(config), database);
      const persistence = makeSqlitePersistenceLive(database).pipe(
        Layer.provide(NodeServices.layer),
      );
      const ownership = yield* observeCheckpointOwnership();
      const runtime = () =>
        Layer.merge(
          persistence,
          makeOrchestratorV2ReplayLayerWithRegistry(
            {
              name: `native-fork-${mode}`,
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: { type: "dangerFullAccess" },
              },
            },
            registry,
            {
              configureMcp: false,
              runEffectWorker: false,
              responseStreamingMode: scenario.streaming,
              ...(scenario.control === "stop"
                ? {
                    threads: {
                      stopDelegatedTasks: (input) =>
                        Effect.gen(function* () {
                          assert.ok(fixtureOrchestrator);
                          const { subagents } = yield* fixtureOrchestrator!.getThreadRecords(
                            input.threadId,
                            ["subagents"],
                          );
                          // The real method recursively stops app-owned child threads.
                          // This native root has no such targets; pin that empty branch.
                          assert.isFalse(
                            subagents.some(
                              (task) => task.origin === "app_owned" && task.childThreadId !== null,
                            ),
                          );
                          delegatedStops.push(input);
                        }),
                    },
                  }
                : {}),
              // The fork checks its workspace right after planning: hold it there.
              decorateForkCheckpointBaseline: (baseline) => ({
                ...baseline,
                workspaceExists: (path) =>
                  (cutoffRace && !planHeld
                    ? Effect.sync(() => (planHeld = true)).pipe(
                        Effect.andThen(Deferred.succeed(planQueued, undefined)),
                        Effect.andThen(Deferred.await(releasePlan)),
                      )
                    : Effect.void
                  ).pipe(Effect.andThen(baseline.workspaceExists(path))),
              }),
              decorateEventSink: (sink) => ({
                ...sink,
                write: (input) =>
                  sink
                    .write(input)
                    .pipe(
                      Effect.tap(() =>
                        input.events.some(
                          (event) =>
                            event.threadId === threadId &&
                            event.type === "turn-item.updated" &&
                            event.payload.type === "assistant_message",
                        )
                          ? Deferred.succeed(filteredItemCommitted, undefined)
                          : input.events.some(
                                (event) =>
                                  event.threadId === threadId && event.type === "plan.updated",
                              )
                            ? Deferred.succeed(planCommitted, undefined)
                            : Effect.void,
                      ),
                    ),
                captureRunningForkText: Effect.fnUntraced(function* (input) {
                  {
                    rawCaptureCount++;
                    yield* Deferred.succeed(captureQueued, undefined);
                    yield* Deferred.await(releaseCapture);
                  }
                  const result = yield* sink.captureRunningForkText!(input).pipe(
                    Effect.tapCause((cause) =>
                      Effect.sync(() => {
                        rawCaptureFailure = Cause.pretty(cause);
                      }),
                    ),
                  );
                  yield* Deferred.succeed(captureCommitted, undefined);
                  return result;
                }),
              }),
              layerServerConfig: Layer.succeed(ServerConfig.ServerConfig, config),
              databaseLayer: persistence,
            },
          ),
        ).pipe(Layer.provideMerge(ownership.layer));
      const evidence: Record<string, unknown> = {
        mode,
        transcript,
        receipts,
        requests,
        privateHome: home,
      };
      const evidenceDirectory = (yield* HostProcess.Environment).SCIENT_NATIVE_FORK_EVIDENCE_DIR;
      const capture = Effect.fnUntraced(function* (phase: string, value: unknown) {
        evidence[phase] = value;
        if (evidenceDirectory !== undefined) {
          yield* fs.makeDirectory(evidenceDirectory, { recursive: true });
          yield* fs.writeFileString(
            path.join(evidenceDirectory, `${mode}.json`),
            yield* encodeForkEvidence(evidence),
          );
        }
      });
      const main = Effect.scoped(
        Effect.gen(function* () {
          const orchestrator = yield* OrchestratorV2;
          fixtureOrchestrator = orchestrator;
          const worker = yield* OrchestrationEffectWorkerV2;
          const sink = yield* EventSinkV2;
          const now = yield* DateTime.now;
          yield* sink.commitProjectCommand({
            commandId: CommandId.make(`${mode}-project`),
            projectId,
            commandType: "project.created",
            acceptedAt: now,
            event: {
              eventId: EventId.make(`${mode}-project`),
              aggregateKind: "project",
              aggregateId: projectId,
              occurredAt: DateTime.formatIso(now),
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              type: "project.created",
              payload: {
                projectId,
                title: "Native running fork",
                workspaceRoot: cwd,
                defaultModelSelection: null,
                scripts: [],
                createdAt: DateTime.formatIso(now),
                updatedAt: DateTime.formatIso(now),
              },
            },
          });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`${mode}-create`),
            threadId,
            projectId,
            title: "Native running fork",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`${mode}-send`),
            threadId,
            messageId: MessageId.make(`${mode}-prompt`),
            text: prompt,
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          const starting = yield* worker.drain(12).pipe(Effect.forkScoped);
          assert.isTrue(
            yield* Effect.promise(() => gate.waitForReached("after-running-fork")).pipe(
              Effect.timeout("15 seconds"),
            ),
          );
          if (mode !== "empty") {
            yield* Deferred.await(received).pipe(Effect.timeout("15 seconds"));
            yield* Deferred.await(emissionHeld).pipe(Effect.timeout("15 seconds"));
          }
          if (scenario.clean) {
            yield* Deferred.succeed(releaseEmission, undefined);
            yield* Deferred.await(filteredItemCommitted).pipe(Effect.timeout("15 seconds"));
          }
          // A write inside a provider batch returns before the batch commits, and the writer
          // commits off the event loop, so wait for the filtered item's publication.
          const source = yield* waitFor(
            threadId,
            (p) =>
              p.runs[0]?.status === "running" &&
              p.providerTurns.some((turn) => turn.nativeAcceptance === "accepted") &&
              (!scenario.clean ||
                p.turnItems.some(
                  (item) =>
                    item.type === "assistant_message" &&
                    item.nativeItemRef?.nativeId === nativeItemId,
                )),
          );
          const sourceItem = source.turnItems.find(
            (item) =>
              item.type === "assistant_message" && item.nativeItemRef?.nativeId === nativeItemId,
          );
          {
            if (scenario.clean) {
              assert.ok(sourceItem?.type === "assistant_message");
              assert.equal(sourceItem.text, "Ready paragraph.\n\n");
            } else assert.isUndefined(sourceItem);
            assert.isFalse(source.messages.some((message) => message.text === prefix));
          }
          yield* capture("receivedRunning", source);
          const forkCommandId = CommandId.make(`${mode}-running-fork`);
          const forkEvents = yield* Stream.toPull(
            orchestrator.streamStoredEventsFrom({ threadId: forkId, afterSequence: 0 }),
          );
          const command = {
            type: "thread.fork",
            commandId: forkCommandId,
            originThreadId: threadId,
            newThreadId: forkId,
            sourceRunningTurnId: TurnId.make(source.runs[0]!.id),
            workspaceMode:
              mode === "workspace-new-worktree" ? ("new-worktree" as const) : ("local" as const),
          } as const;
          const sql = yield* SqlClient.SqlClient;
          const manager = yield* ProviderSessionManagerV2;
          // A capture that cannot finish forks the saved history instead of
          // refusing. The child shows the captured text only once SQL saved it.
          const expectSavedHistoryFork = Effect.fnUntraced(function* (
            exit: Exit.Exit<unknown, unknown>,
            prefixSaved: boolean,
          ) {
            assert.equal(exit._tag, "Success");
            const child = yield* orchestrator.getThreadProjection(forkId);
            assert.equal((yield* conversationForkOf(child.thread.id))?.status, "ready");
            assert.equal(child.thread.lineage.parentThreadId, threadId);
            assert.isEmpty(child.runs);
            assert.isTrue(
              Option.isSome(yield* (yield* CommandReceiptStoreV2).getByCommandId(forkCommandId)),
            );
            // The saved prompt is kept, in the timeline and as a message.
            assert.isTrue(
              child.visibleTurnItems.some(
                ({ item }) => item.type === "user_message" && item.text === prompt,
              ),
            );
            assert.isTrue(child.messages.some((message) => message.text === prompt));
            const answers = child.visibleTurnItems.flatMap(({ item }) =>
              item.type === "assistant_message" ? [item.text] : [],
            );
            if (prefixSaved) assert.isTrue(answers.some((text) => text.startsWith(prefix)));
            else {
              // Nothing the source had not saved: no answer at all, in either form.
              assert.isEmpty(answers);
              assert.isFalse(child.messages.some((message) => message.text.includes(prefix)));
            }
            savedHistoryChild = child;
            return child;
          });
          if (scenario.control === "foreign") {
            const owner: ProviderTextSnapshotOwner = {
              threadId,
              runId: source.runs[0]!.id,
              activeAttemptId: source.attempts[0]!.id,
              rootNodeId: source.runs[0]!.rootNodeId!,
              runOrdinal: source.runs[0]!.ordinal,
              providerThreadId: source.providerThreads[0]!.id,
              nativeThreadId,
              providerTurnId: source.providerTurns[0]!.id,
              nativeTurnId,
              providerSessionId: source.providerThreads[0]!.providerSessionId!,
              providerInstanceId: modelSelection.instanceId,
              driver: source.providerThreads[0]!.driver,
            };
            for (const foreign of [
              { ...owner, nativeThreadId: "foreign-thread" },
              { ...owner, nativeTurnId: "foreign-turn" },
            ]) {
              const rejected = yield* manager.captureRunningForkText!(foreign).pipe(Effect.exit);
              assert.equal(rejected._tag, "Failure");
            }
            assert.deepEqual(
              (yield* orchestrator.getThreadProjection(threadId)).messages,
              source.messages,
            );
            // The source retried under the same run id. Its old Stop no longer owns the turn.
            yield* sink.write({
              events: [
                turnItemUpdatedEvent(
                  "retired-stop",
                  makeTurnItem(threadId, TurnItemId.make("retired-stop"), now, {
                    type: "run_interrupt_request",
                    message: "Stopped by user",
                    status: "cancelled",
                    runId: owner.runId,
                    nodeId: owner.rootNodeId,
                    providerThreadId: owner.providerThreadId,
                  }),
                ),
              ],
            });
          }
          if (["sql", "sql-ordinary"].includes(scenario.control))
            yield* sql.unsafe(`CREATE TRIGGER reject_buffer_item BEFORE INSERT ON orchestration_events
              WHEN NEW.event_type = 'turn-item.updated' AND json_extract(NEW.payload_json, '$.type') = 'assistant_message'
              BEGIN SELECT RAISE(ABORT, 'controlled raw-item SQL failure'); END`);
          const timeoutClock: Clock.Clock = {
            ...realClock,
            currentTimeMillisUnsafe: () => realClock.currentTimeMillisUnsafe(),
            currentTimeNanosUnsafe: () => realClock.currentTimeNanosUnsafe(),
            monotonicTimeNanosUnsafe: () => realClock.monotonicTimeNanosUnsafe(),
            sleep: (duration) =>
              Duration.toMillis(duration) === 12_000
                ? Deferred.await(expireCapture)
                : realClock.sleep(duration),
          };
          let forking = yield* forkConversation(command).pipe(
            Effect.provideService(
              Clock.Clock,
              scenario.control === "timeout" ? timeoutClock : realClock,
            ),
            Effect.forkScoped,
          );
          yield* Effect.raceFirst(
            Deferred.await(
              ["eof", "pre-delta", "detach", "cancel-ordinary"].includes(scenario.control)
                ? carrierHeld
                : captureQueued,
            ),
            Fiber.join(forking).pipe(
              Effect.andThen(Effect.die("Fork finished without the owning SQL capture signal")),
            ),
          ).pipe(Effect.timeout("15 seconds"));
          const missingChild = yield* (yield* ProjectionStoreV2)
            .getThread(forkId)
            .pipe(Effect.exit);
          assert.equal(missingChild._tag, "Failure");
          assert.isTrue(
            Option.isNone(yield* (yield* CommandReceiptStoreV2).getByCommandId(forkCommandId)),
          );
          assert.isEmpty(yield* (yield* EffectOutboxV2).listByCommandId(forkCommandId));
          const beforeSql = yield* orchestrator.getThreadProjection(threadId);
          assert.isFalse(beforeSql.messages.some((message) => message.text === prefix));
          assert.equal(beforeSql.runs[0]?.status, "running");
          if (["cancel-ordinary", "sql-ordinary"].includes(scenario.control)) {
            assert.lengthOf(snapshotBatches, 1);
            const batch = snapshotBatches[0]!;
            assert.equal(batch.owner.threadId, threadId);
            assert.equal(batch.owner.runId, source.runs[0]!.id);
            assert.equal(batch.owner.activeAttemptId, source.attempts[0]!.id);
            assert.equal(batch.owner.rootNodeId, source.runs[0]!.rootNodeId);
            assert.equal(batch.owner.runOrdinal, source.runs[0]!.ordinal);
            assert.equal(
              batch.owner.providerSessionId,
              source.providerThreads[0]!.providerSessionId,
            );
            assert.equal(batch.owner.providerInstanceId, modelSelection.instanceId);
            assert.equal(batch.owner.driver, CodexAdapterSupport.CODEX_DRIVER_KIND);
            assert.equal(batch.owner.nativeThreadId, nativeThreadId);
            assert.equal(batch.owner.nativeTurnId, nativeTurnId);
            const capturedItem = batch.events.find((event) => event.type === "turn_item.updated");
            const capturedMessage = batch.events.find((event) => event.type === "message.updated");
            assert.ok(capturedItem?.type === "turn_item.updated");
            assert.ok(capturedItem.turnItem.type === "assistant_message");
            assert.ok(capturedMessage?.type === "message.updated");
            assert.equal(capturedItem.turnItem.text, prefix);
            assert.equal(capturedMessage.message.text, prefix);
            if (scenario.control === "cancel-ordinary") {
              yield* Fiber.interrupt(forking).pipe(Effect.timeout("15 seconds"));
              assert.include(retiredTokens, batch.token);
              assert.equal(rawCaptureCount, 0);
              yield* Deferred.succeed(releaseCarrier, undefined);
            } else {
              yield* Deferred.succeed(releaseCapture, undefined);
              yield* expectSavedHistoryFork(
                yield* Fiber.join(forking).pipe(Effect.exit, Effect.timeout("15 seconds")),
                false,
              );
              assert.equal(rawCaptureCount, 1);
              assert.include(rawCaptureFailure, "controlled raw-item SQL failure");
              yield* capture("rawSqlRefused", { rawCaptureFailure });
              const rolledBack = yield* orchestrator.getThreadProjection(threadId);
              assert.deepEqual(rolledBack.messages, source.messages);
              assert.deepEqual(rolledBack.turnItems, source.turnItems);
              yield* sql.unsafe("DROP TRIGGER reject_buffer_item");
            }
            assert.isFalse(yield* Deferred.isDone(captureCommitted));
            // Only the original scheduled flush may deliver this prefix. Native suffix,
            // terminal frames and a second snapshot remain excluded until SQL proves it.
            yield* Deferred.succeed(releaseEmission, undefined);
            const ordinary = yield* waitFor(threadId, (p) =>
              p.turnItems.some(
                (item) =>
                  item.id === capturedItem.turnItem.id &&
                  item.type === "assistant_message" &&
                  item.text === prefix,
              ),
            ).pipe(
              Effect.onExit((exit) =>
                capture("ordinaryWaitExit", {
                  tag: exit._tag,
                  rawCaptureCount,
                  retired: retiredTokens.includes(batch.token),
                  snapshotCount: snapshotBatches.length,
                }).pipe(
                  Effect.andThen(
                    Effect.gen(function* () {
                      yield* capture(
                        "ordinaryWaitState",
                        yield* orchestrator.getThreadProjection(threadId),
                      );
                      yield* capture(
                        "ordinaryWaitEvents",
                        yield* (yield* EventStoreV2).read({}).pipe(Stream.runCollect),
                      );
                      yield* capture("ordinaryWaitReceipts", [...receipts]);
                    }),
                  ),
                ),
              ),
            );
            const item = ordinary.turnItems.find((item) => item.id === capturedItem.turnItem.id);
            const message = ordinary.messages.find(
              (message) => message.id === capturedMessage.message.id,
            );
            assert.ok(item?.type === "assistant_message");
            assert.isUndefined(message);
            assert.equal(item.messageId, capturedMessage.message.id);
            assert.equal(item.nodeId, capturedItem.turnItem.nodeId);
            assert.equal(item.status, "running");
            assert.isTrue(item.streaming);
            assert.equal(item.text, prefix);
            assert.deepEqual(ordinary.runs, source.runs);
            assert.deepEqual(ordinary.attempts, source.attempts);
            assert.deepEqual(ordinary.providerThreads, source.providerThreads);
            assert.deepEqual(ordinary.providerTurns, source.providerTurns);
            assert.equal(item.runId, batch.owner.runId);
            assert.equal(item.providerThreadId, batch.owner.providerThreadId);
            assert.equal(item.providerTurnId, batch.owner.providerTurnId);
            assert.deepEqual(item.nativeItemRef, capturedItem.turnItem.nativeItemRef);
            assert.lengthOf(
              ordinary.messages.filter((m) => m.id === capturedMessage.message.id),
              0,
            );
            assert.lengthOf(
              ordinary.turnItems.filter((i) => i.id === item.id),
              1,
            );
            assert.equal(rawCaptureCount, scenario.control === "cancel-ordinary" ? 0 : 1);
            assert.lengthOf(snapshotBatches, 1);
            assert.isFalse(yield* Deferred.isDone(captureCommitted));
            assert.equal(receipts.filter((r) => r.method === "item/agentMessage/delta").length, 1);
            assert.isFalse(
              receipts.some((r) => r.method === "item/completed" || r.method === "turn/completed"),
            );
            // A cancelled fork leaves nothing; a failed capture forked saved history.
            assert.equal(
              (yield* (yield* ProjectionStoreV2).getThread(forkId).pipe(Effect.exit))._tag,
              scenario.control === "cancel-ordinary" ? "Failure" : "Success",
            );
            assert.equal(
              Option.isNone(yield* (yield* CommandReceiptStoreV2).getByCommandId(forkCommandId)),
              scenario.control === "cancel-ordinary",
            );
            assert.isEmpty(yield* (yield* EffectOutboxV2).listByCommandId(forkCommandId));
            yield* capture("ordinaryWithoutRecapture", ordinary);
            gate.releaseAll();
            yield* Fiber.join(starting);
            yield* waitFor(threadId, providerTurnSettled("completed"));
            yield* worker.drain(12);
            const completed = yield* waitFor(threadId, (p) => p.runs[0]?.status === "completed");
            const finalItem = completed.turnItems.find((i) => i.id === item.id);
            assert.ok(finalItem?.type === "assistant_message");
            assert.equal(finalItem.text, finalText);
            assert.equal(finalItem.status, "completed");
            assert.isFalse(finalItem.streaming);
            assert.equal(completed.messages.find((m) => m.id === item.messageId)?.text, finalText);
            assert.lengthOf(
              completed.messages.filter((m) => m.id === item.messageId),
              1,
            );
            assert.lengthOf(
              completed.turnItems.filter((i) => i.id === item.id),
              1,
            );
            const stored = yield* (yield* EventStoreV2).read({}).pipe(Stream.runCollect);
            assert.lengthOf(
              stored.filter(
                ({ event }) =>
                  event.threadId === threadId &&
                  event.type === "turn-item.updated" &&
                  event.payload.id === item.id &&
                  event.payload.type === "assistant_message" &&
                  !event.payload.streaming,
              ),
              1,
            );
            yield* capture("completedSource", completed);
            yield* capture("storedEvents", stored);
            assert.isFalse(yield* Deferred.isDone(captureCommitted));
            assert.equal(rawCaptureCount, scenario.control === "cancel-ordinary" ? 0 : 1);
            assert.lengthOf(snapshotBatches, 1);
            yield* manager.closeInstance(modelSelection.instanceId);
            return { frozen: null, completed: yield* orchestrator.getThreadProjection(threadId) };
          }
          if (scenario.control === "pre-delta") {
            gate.release("after-running-fork");
            yield* Deferred.await(laterReceived).pipe(Effect.timeout("15 seconds"));
            yield* Deferred.succeed(releaseCarrier, undefined);
            yield* expectSavedHistoryFork(
              yield* Fiber.join(forking).pipe(Effect.exit, Effect.timeout("15 seconds")),
              false,
            );
            assert.equal(rawCaptureCount, 0);
            assert.deepEqual(
              (yield* orchestrator.getThreadProjection(threadId)).messages,
              source.messages,
            );
            assert.isEmpty(yield* (yield* EffectOutboxV2).listByCommandId(forkCommandId));
            yield* Deferred.succeed(releaseEmission, undefined);
            gate.releaseAll();
            yield* Fiber.join(starting);
            yield* waitFor(threadId, providerTurnSettled("completed"));
            yield* worker.drain(12);
            const completed = yield* waitFor(threadId, (p) => p.runs[0]?.status === "completed");
            assert.isTrue(completed.messages.some((message) => message.text === prefix + suffix));
            yield* capture("preAckRefusal", completed);
            yield* manager.closeInstance(modelSelection.instanceId);
            return { frozen: null, completed: yield* orchestrator.getThreadProjection(threadId) };
          }
          if (scenario.control === "detach") {
            gate.releaseAll();
            yield* manager
              .detach({
                providerSessionId: source.providerThreads[0]!.providerSessionId!,
                threadId,
              })
              .pipe(Effect.timeout("15 seconds"));
            yield* expectSavedHistoryFork(
              yield* Fiber.join(forking).pipe(Effect.exit, Effect.timeout("15 seconds")),
              false,
            );
            assert.equal(rawCaptureCount, 0);
            assert.equal(clientOpens, 1);
            assert.equal(
              requests.filter((request) => request.method === "turn/interrupt").length,
              1,
            );
            assert.equal(
              requests.filter((request) => request.method === "thread/unsubscribe").length,
              1,
            );
            assert.isEmpty(yield* (yield* EffectOutboxV2).listByCommandId(forkCommandId));
            yield* capture("detachedOwner", {
              source: yield* orchestrator.getThreadProjection(threadId),
              replay: yield* Ref.get(driver.state),
            });
            yield* Deferred.succeed(releaseCarrier, undefined);
            yield* Deferred.succeed(releaseEmission, undefined);
            yield* Fiber.join(starting);
            yield* waitFor(threadId, providerTurnSettled("interrupted"));
            yield* worker.drain(12);
            yield* manager.closeInstance(modelSelection.instanceId);
            return { frozen: null, completed: yield* orchestrator.getThreadProjection(threadId) };
          }
          if (scenario.control === "eof") {
            gate.releaseAll();
            const forked = yield* Fiber.join(forking).pipe(
              Effect.exit,
              Effect.timeout("15 seconds"),
              Effect.onExit((exit) =>
                Effect.gen(function* () {
                  yield* capture("eofWaitExit", {
                    waitExit: exit._tag,
                    rawCaptureCount,
                    receipts: [...receipts],
                  });
                  yield* capture("eofWaitState", {
                    replay: yield* Ref.get(driver.state),
                    source: yield* orchestrator.getThreadProjection(threadId),
                    childLookup: (yield* (yield* ProjectionStoreV2)
                      .getThread(forkId)
                      .pipe(Effect.exit))._tag,
                    receipt: yield* (yield* CommandReceiptStoreV2).getByCommandId(forkCommandId),
                    outbox: yield* (yield* EffectOutboxV2).listByCommandId(forkCommandId),
                  });
                }),
              ),
            );
            yield* expectSavedHistoryFork(forked, false);
            assert.equal(rawCaptureCount, 0);
            yield* Deferred.succeed(releaseCarrier, undefined);
            assert.isEmpty(yield* (yield* EffectOutboxV2).listByCommandId(forkCommandId));
            yield* capture("nativeEof", {
              source: yield* orchestrator.getThreadProjection(threadId),
              replay: yield* Ref.get(driver.state),
            });
            yield* manager.closeInstance(modelSelection.instanceId);
            // The source's transport ended without a terminal event; closing its
            // instance fails the run rather than leaving it running.
            return {
              frozen: null,
              completed: yield* waitFor(threadId, (p) => p.runs[0]?.status === "failed"),
            };
          }
          if (scenario.control === "stop") {
            yield* orchestrator.dispatch({
              type: "run.interrupt",
              threadId,
              runId: source.runs[0]!.id,
              holdQueue: true,
              commandId: CommandId.make(`${mode}-stop`),
            });
            assert.isTrue(
              (yield* orchestrator.getThreadProjection(threadId)).turnItems.some(
                (item) =>
                  item.runId === source.runs[0]!.id && item.type === "run_interrupt_request",
              ),
            );
          }
          if (scenario.control === "cancel" || scenario.control === "timeout") {
            yield* capture("beforeCancel", { rawCaptureCount });
            if (scenario.control === "cancel")
              yield* Fiber.interrupt(forking).pipe(Effect.timeout("15 seconds"));
            else {
              yield* Deferred.succeed(expireCapture, undefined);
              yield* expectSavedHistoryFork(
                yield* Fiber.join(forking).pipe(Effect.exit, Effect.timeout("15 seconds")),
                false,
              );
              assert.equal(
                (yield* orchestrator.getThreadProjection(threadId)).runs[0]?.status,
                "running",
              );
              yield* capture("afterTimeout", { rawCaptureCount });
              yield* Deferred.succeed(releaseCapture, undefined);
              yield* Deferred.succeed(releaseEmission, undefined);
              gate.releaseAll();
              yield* Fiber.join(starting);
              yield* waitFor(threadId, providerTurnSettled("completed"));
              yield* worker.drain(12);
              yield* waitFor(threadId, (p) => p.runs[0]?.status === "completed");
              yield* manager.closeInstance(modelSelection.instanceId);
              return { frozen: null, completed: yield* orchestrator.getThreadProjection(threadId) };
            }
            yield* capture("afterCancel", { rawCaptureCount });
            assert.isTrue(
              Option.isNone(yield* (yield* CommandReceiptStoreV2).getByCommandId(forkCommandId)),
            );
          }
          yield* Deferred.succeed(releaseCapture, undefined);
          if (scenario.control === "stop") {
            yield* expectSavedHistoryFork(
              yield* Fiber.join(forking).pipe(Effect.exit, Effect.timeout("15 seconds")),
              false,
            );
            const stopped = yield* orchestrator.getThreadProjection(threadId);
            assert.deepEqual(stopped.messages, source.messages);
            assert.isFalse(
              stopped.turnItems.some(
                (item) => item.type === "assistant_message" && item.text === prefix,
              ),
            );
            assert.isEmpty(yield* (yield* EffectOutboxV2).listByCommandId(forkCommandId));
            yield* Deferred.succeed(releaseEmission, undefined);
            gate.releaseAll();
            yield* Fiber.join(starting);
            yield* waitFor(threadId, providerTurnSettled("completed"));
            yield* worker.drain(12);
            assert.lengthOf(delegatedStops, 1);
            assert.equal(delegatedStops[0]!.threadId, threadId);
            assert.equal(delegatedStops[0]!.commandId, CommandId.make(`${mode}-stop`));
            // The accepted Stop ends the run as interrupted though its provider turn completed.
            const ended = yield* waitFor(threadId, (p) => p.runs[0]?.status === "interrupted");
            yield* capture("durableStopRefusal", ended);
            yield* manager.closeInstance(modelSelection.instanceId);
            return { frozen: null, completed: yield* orchestrator.getThreadProjection(threadId) };
          }
          if (scenario.control === "sql") {
            yield* expectSavedHistoryFork(yield* Fiber.join(forking).pipe(Effect.exit), false);
            const rolledBack = yield* orchestrator.getThreadProjection(threadId);
            assert.deepEqual(rolledBack.messages, source.messages);
            assert.deepEqual(rolledBack.turnItems, source.turnItems);
            assert.deepEqual(rolledBack.nodes, source.nodes);
            assert.isEmpty(yield* (yield* EffectOutboxV2).listByCommandId(forkCommandId));
            yield* sql.unsafe("DROP TRIGGER reject_buffer_item");
            yield* Deferred.succeed(releaseEmission, undefined);
            gate.releaseAll();
            yield* Fiber.join(starting);
            yield* waitFor(threadId, providerTurnSettled("completed"));
            yield* worker.drain(12);
            yield* waitFor(threadId, (p) => p.runs[0]?.status === "completed");
            yield* manager.closeInstance(modelSelection.instanceId);
            return { frozen: null, completed: yield* orchestrator.getThreadProjection(threadId) };
          }
          if (scenario.control === "cancel") {
            yield* Deferred.await(captureCommitted).pipe(Effect.timeout("15 seconds"));
            assert.equal(
              (yield* (yield* ProjectionStoreV2).getThread(forkId).pipe(Effect.exit))._tag,
              "Failure",
            );
            forking = yield* forkConversation(command).pipe(Effect.forkScoped);
          }
          yield* Deferred.await(captureCommitted).pipe(Effect.timeout("15 seconds"));
          if (cutoffRace) {
            // Slow planning owns command locks, but no native/manager/coalescer fence.
            yield* Effect.raceFirst(
              Deferred.await(planQueued),
              Fiber.join(forking).pipe(
                Effect.andThen(Effect.die("Fork finished before the controlled plan race")),
              ),
            ).pipe(Effect.timeout("15 seconds"));
            const captured = yield* orchestrator.getThreadProjection(threadId);
            assert.isTrue(captured.messages.some((message) => message.text === prefix));
            const cutoff = yield* sink.latestSequence({ threadId });
            let reopened:
              | {
                  readonly old: ProviderAdapter.ProviderAdapterSessionRuntime;
                  readonly fiber: Fiber.Fiber<
                    ProviderAdapter.ProviderAdapterSessionRuntime,
                    Effect.Error<ReturnType<ProviderSessionManagerV2["Service"]["open"]>>
                  >;
                }
              | undefined;
            if (scenario.control === "metadata") {
              const timestamp = yield* DateTime.now;
              yield* sink.write({
                events: [
                  {
                    id: EventId.make(`${mode}-title`),
                    type: "thread.metadata-updated",
                    threadId,
                    occurredAt: timestamp,
                    payload: {
                      ...captured.thread,
                      rollbackRequestId: CommandId.make(`${mode}-rollback`),
                      updatedAt: timestamp,
                    },
                  },
                ],
              });
              assert.isAbove(yield* sink.latestSequence({ threadId }), cutoff);
            } else if (scenario.control === "workspace") {
              const timestamp = yield* DateTime.now;
              yield* sink.write({
                events: [
                  {
                    id: EventId.make(`${mode}-workspace`),
                    type: "thread.metadata-updated",
                    threadId,
                    occurredAt: timestamp,
                    payload: {
                      ...captured.thread,
                      branch: "changed-captured-workspace",
                      updatedAt: timestamp,
                    },
                  },
                ],
              });
              assert.equal(
                (yield* orchestrator.getThreadProjection(threadId)).thread.branch,
                "changed-captured-workspace",
              );
            } else if (scenario.control === "close") {
              const providerSessionId = source.providerThreads[0]!.providerSessionId!;
              const old = yield* manager.get(providerSessionId);
              assert.ok(Option.isSome(old));
              yield* manager.closeInstance(modelSelection.instanceId);
              // SCIENT-FORK: the replacement publishes its generation at once, but records
              // its attachment under the source's command lock, which the held plan owns.
              const reopening = yield* manager
                .open({
                  threadId,
                  providerSessionId,
                  modelSelection,
                  runtimePolicy: {
                    cwd,
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    approvalPolicy: "never",
                    sandboxPolicy: { type: "dangerFullAccess" },
                  },
                })
                .pipe(Effect.forkScoped);
              // Publishing it takes only in-memory steps; the fork's next step reads the disk.
              yield* Deferred.await(replacementOpened).pipe(Effect.timeout("15 seconds"));
              reopened = { old: old.value, fiber: reopening };
            } else if (scenario.control === "eof-final") {
              gate.release("after-running-fork");
              yield* Deferred.await(nativeEnded).pipe(Effect.timeout("15 seconds"));
              const sdkState = yield* Ref.get(driver.state);
              assert.instanceOf(sdkState.failure, CodexReplay.CodexAppServerReplayRuntimeExitError);
              yield* capture("terminatedAfterAck", sdkState);
            } else if (scenario.control === "resource") {
              yield* fs.rename(cwd, cwd + "-retired");
            } else {
              gate.release("after-running-fork");
              yield* Deferred.await(laterReceived).pipe(Effect.timeout("15 seconds"));
              if (scenario.control === "complete") {
                yield* Deferred.succeed(releaseEmission, undefined);
                gate.release("after-normal-frame");
                gate.release("before-completion");
                yield* waitFor(threadId, providerTurnSettled("completed"));
              } else {
                yield* Deferred.succeed(releaseEmission, undefined);
                yield* Deferred.await(normalFrame).pipe(Effect.timeout("15 seconds"));
                gate.release("after-normal-frame");
                yield* Deferred.await(planCommitted).pipe(Effect.timeout("15 seconds"));
                // The plan's write returns inside its provider batch, before the batch commits.
                yield* waitFor(threadId, (p) =>
                  p.turnItems.some(
                    (item) =>
                      item.type === "assistant_message" &&
                      item.nativeItemRef?.nativeId === nativeItemId &&
                      item.text === prefix + suffix &&
                      item.streaming,
                  ),
                );
                assert.isAbove(yield* sink.latestSequence({ threadId }), cutoff);
              }
            }
            yield* Deferred.succeed(releasePlan, undefined);
            // SCIENT-FORK:START — the replacement attaches once the plan lets go of the lock.
            if (reopened !== undefined) {
              const replacement = yield* Fiber.join(reopened.fiber).pipe(
                Effect.timeout("15 seconds"),
              );
              assert.equal(replacement.providerSessionId, reopened.old.providerSessionId);
              assert.notStrictEqual(replacement, reopened.old);
              assert.equal(clientOpens, 2);
            }
            // SCIENT-FORK:END
            if (mode === "workspace-new-worktree") {
              // The discarded attempt releases its reservation and ref when it fails,
              // not when the fork finishes: only the accepted snapshot remains.
              const pending =
                (yield* Stream.fromPull(Effect.succeed(forkEvents)).pipe(
                  Stream.filter((event) => event.event.type === "thread.created"),
                  Stream.runHead,
                  Effect.timeout("15 seconds"),
                ),
                yield* orchestrator.getThreadProjection(forkId));
              const accepted = (yield* conversationForkOf(pending.thread.id))?.checkpointRef;
              assert.equal((yield* conversationForkOf(pending.thread.id))?.status, "pending");
              assert.ok(accepted);
              const snapshots = () =>
                VcsProcess.VcsProcess.use((vcs) =>
                  vcs.run({
                    operation: "NativeForkBufferedText.test",
                    command: "git",
                    cwd,
                    args: [
                      "for-each-ref",
                      "--format=%(refname)",
                      `${checkpointRefForThreadTurn(forkId, 0)}*`,
                    ],
                  }),
                ).pipe(
                  Effect.map((result) => result.stdout.trim().split("\n").filter(Boolean)),
                  Effect.provide(VcsProcess.layer.pipe(Layer.provide(NodeServices.layer))),
                );
              let released = false;
              while (!released) {
                const reservations = yield* sql`SELECT * FROM scient_fork_checkpoint_ownership`;
                released =
                  reservations.length === 0 &&
                  JSON.stringify(yield* snapshots()) === JSON.stringify([accepted]);
                if (!released) yield* ownership.reconciled;
              }
              assert.isTrue(released, "only the accepted snapshot may remain");
              yield* Fiber.interrupt(forking);
              assert.isTrue(
                Option.isSome(yield* (yield* CommandReceiptStoreV2).getByCommandId(forkCommandId)),
              );
            }
            if (scenario.control !== "healthy") {
              const forked =
                mode === "workspace-new-worktree"
                  ? null
                  : yield* Fiber.join(forking).pipe(Effect.exit);
              if (scenario.control === "resource") {
                // A missing workspace is a real reason: the saved-history retry refuses too.
                assert.equal(forked?._tag, "Failure");
                yield* fs.rename(cwd + "-retired", cwd);
                assert.equal(
                  (yield* (yield* ProjectionStoreV2).getThread(forkId).pipe(Effect.exit))._tag,
                  "Failure",
                );
                assert.isTrue(
                  Option.isNone(
                    yield* (yield* CommandReceiptStoreV2).getByCommandId(forkCommandId),
                  ),
                );
              }
              // The source moved on after the capture: the fork keeps the history
              // saved now, which already holds the captured prefix.
              else if (forked !== null) yield* expectSavedHistoryFork(forked, true);
              // A new worktree still has its setup queued.
              assert.lengthOf(
                yield* (yield* EffectOutboxV2).listByCommandId(forkCommandId),
                forked === null ? 1 : 0,
              );
              if (["close", "eof-final"].includes(scenario.control)) {
                assert.isTrue(
                  (yield* orchestrator.getThreadProjection(threadId)).messages.some(
                    (message) => message.text === prefix,
                  ),
                );
                yield* capture(
                  "generationRefusal",
                  yield* orchestrator.getThreadProjection(threadId),
                );
                yield* manager.closeInstance(modelSelection.instanceId);
                return {
                  frozen: null,
                  completed:
                    scenario.control === "eof-final"
                      ? yield* waitFor(threadId, (p) => p.runs[0]?.status === "failed")
                      : yield* orchestrator.getThreadProjection(threadId),
                };
              }
              yield* Deferred.succeed(releaseEmission, undefined);
              gate.releaseAll();
              yield* Fiber.join(starting);
              yield* waitFor(threadId, providerTurnSettled("completed"));
              yield* worker.drain(12);
              const completed = yield* waitFor(threadId, (p) => p.runs[0]?.status === "completed");
              const answer = completed.turnItems.find(
                (item) =>
                  item.type === "assistant_message" &&
                  item.nativeItemRef?.nativeId === nativeItemId,
              );
              assert.ok(answer?.type === "assistant_message");
              assert.equal(answer.text, finalText);
              assert.equal(answer.status, "completed");
              assert.isFalse(answer.streaming);
              assert.lengthOf(completed.runs, 1);
              assert.lengthOf(completed.providerTurns, 1);
              assert.lengthOf(
                completed.messages.filter((message) => message.id === answer.messageId),
                1,
              );
              const stored = yield* (yield* EventStoreV2).read({}).pipe(Stream.runCollect);
              const rebuilt = yield* Effect.gen(function* () {
                const store = yield* ProjectionStoreV2;
                for (const row of stored) yield* store.apply(row.event);
                assert.equal(
                  (yield* store.getThread(forkId).pipe(Effect.exit))._tag,
                  scenario.control === "resource" ? "Failure" : "Success",
                );
                return yield* store.getThreadProjection(threadId);
              }).pipe(Effect.provide(projectionStoreMemory));
              assert.deepEqual(rebuilt.messages, completed.messages);
              assert.deepEqual(rebuilt.turnItems, completed.turnItems);
              // The new-worktree child as its queued setup left it.
              if (forked === null)
                savedHistoryChild = yield* orchestrator.getThreadProjection(forkId);
              yield* capture("refusedAfterCapture", { completed, stored });
              yield* manager.closeInstance(modelSelection.instanceId);
              return {
                frozen: null,
                completed: yield* orchestrator.getThreadProjection(threadId),
              };
            }
          }
          yield* Stream.fromPull(Effect.succeed(forkEvents)).pipe(
            Stream.filter((event) => event.event.type === "thread.created"),
            Stream.runHead,
            Effect.timeout("15 seconds"),
          );
          yield* Fiber.join(forking);
          const frozen = yield* orchestrator.getThreadProjection(forkId);
          assert.equal((yield* conversationForkOf(frozen.thread.id))?.status, "ready");
          const capturesBeforeReplay = rawCaptureCount;
          const accepted = yield* forkConversation(command);
          const acceptedReceipt = yield* (yield* CommandReceiptStoreV2).getByCommandId(
            forkCommandId,
          );
          assert.ok(Option.isSome(acceptedReceipt));
          assert.equal(accepted.sequence, acceptedReceipt.value.resultSequence);
          assert.equal(rawCaptureCount, capturesBeforeReplay);
          assert.deepEqual(yield* orchestrator.getThreadProjection(forkId), frozen);
          assert.isEmpty(frozen.runs);
          assert.isEmpty(frozen.providerTurns);
          assert.isEmpty(frozen.providerThreads);
          assert.equal(frozen.thread.lineage.parentThreadId, threadId);
          const stillRunning = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(stillRunning.runs[0]?.status, "running");
          assert.equal(stillRunning.runs[0]?.id, source.runs[0]!.id);
          assert.deepEqual(
            stillRunning.providerThreads[0]?.nativeThreadRef,
            source.providerThreads[0]?.nativeThreadRef,
          );
          yield* capture("frozenChild", frozen);
          yield* capture("sourceAfterFork", stillRunning);
          if (mode !== "empty") {
            const capturedItem = stillRunning.turnItems.find(
              (item) =>
                item.type === "assistant_message" && item.nativeItemRef?.nativeId === nativeItemId,
            );
            assert.ok(capturedItem?.type === "assistant_message");
            assert.equal(
              capturedItem.text,
              scenario.control === "healthy" ? prefix + suffix : prefix,
            );
            assert.isTrue(capturedItem.streaming);
            assert.equal(capturedItem.status, "running");
            assert.equal(capturedItem.providerTurnId, source.providerTurns[0]!.id);
            assert.equal(
              stillRunning.messages.find((message) => message.id === capturedItem.messageId)?.text,
              prefix,
            );
            assert.equal(
              frozen.turnItems.filter(
                (item) => item.type === "assistant_message" && item.text === prefix,
              ).length,
              1,
            );
          } else {
            assert.isFalse(
              stillRunning.turnItems.some((item) => item.type === "assistant_message"),
            );
            assert.isFalse(frozen.turnItems.some((item) => item.type === "assistant_message"));
            assert.deepEqual(
              frozen.messages.map((message) => message.text),
              [prompt],
            );
          }
          if (scenario.control === "pooled") {
            gate.release("after-running-fork");
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make(`${mode}-peer-create`),
              threadId: peerId,
              projectId,
              title: "Independent peer",
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`${mode}-peer-send`),
              threadId: peerId,
              messageId: MessageId.make(`${mode}-peer-prompt`),
              text: peerPrompt,
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            const peerStarting = yield* worker.drain(12).pipe(Effect.forkScoped);
            assert.isTrue(
              yield* Effect.promise(() => gate.waitForReached("peer-held")).pipe(
                Effect.timeout("15 seconds"),
              ),
            );
            yield* Deferred.await(peerReceived).pipe(Effect.timeout("15 seconds"));
            const peer = yield* waitFor(
              peerId,
              (p) =>
                p.runs[0]?.status === "running" &&
                p.providerTurns.some((turn) => turn.nativeAcceptance === "accepted"),
            );
            assert.equal(
              peer.providerThreads[0]?.providerSessionId,
              source.providerThreads[0]?.providerSessionId,
            );
            assert.notEqual(peer.providerThreads[0]?.nativeThreadRef?.nativeId, nativeThreadId);
            assert.equal(clientOpens, 1);
            const beforePeerCapture = yield* orchestrator.getThreadProjection(threadId);
            const peerCommand = {
              type: "thread.fork",
              commandId: CommandId.make(`${mode}-peer-fork`),
              originThreadId: peerId,
              newThreadId: peerForkId,
              sourceRunningRunId: peer.runs[0]!.id,
              workspaceMode: "local",
            } as const;
            const peerEvents = yield* Stream.toPull(
              orchestrator.streamStoredEventsFrom({ threadId: peerForkId, afterSequence: 0 }),
            );
            const peerForking = yield* forkConversation(peerCommand).pipe(Effect.forkScoped);
            yield* Stream.fromPull(Effect.succeed(peerEvents)).pipe(
              Stream.filter((event) => event.event.type === "thread.created"),
              Stream.runHead,
              Effect.timeout("15 seconds"),
            );
            const sourceAfterPeer = yield* orchestrator.getThreadProjection(threadId);
            assert.deepEqual(sourceAfterPeer.messages, beforePeerCapture.messages);
            assert.deepEqual(sourceAfterPeer.turnItems, beforePeerCapture.turnItems);
            const peerAfterCapture = yield* orchestrator.getThreadProjection(peerId);
            assert.isTrue(peerAfterCapture.messages.some((message) => message.text === peerPrefix));
            assert.isFalse(peerAfterCapture.messages.some((message) => message.text === prefix));
            yield* worker.drain(12);
            yield* Fiber.join(peerForking);
            const peerChild = yield* orchestrator.getThreadProjection(peerForkId);
            assert.isTrue(peerChild.messages.some((message) => message.text === peerPrefix));
            assert.isFalse(peerChild.messages.some((message) => message.text === prefix));
            assert.isFalse(frozen.messages.some((message) => message.text === peerPrefix));
            assert.deepEqual(yield* orchestrator.getThreadProjection(forkId), frozen);
            yield* capture("pooledCapture", {
              source: sourceAfterPeer,
              peer: peerAfterCapture,
              peerChild,
            });
            // Keep this root alive until both snapshots are acknowledged.
            gate.release("peer-held");
            yield* Fiber.join(peerStarting);
          }
          {
            yield* Deferred.succeed(releaseEmission, undefined);
            // Real later turn/completed, rather than a supplied final-text replacement,
            // must finish the received prefix plus subsequent native delta exactly once.
          }
          if (scenario.mode === "block" || scenario.control === "replacement") {
            const capturedItem = stillRunning.turnItems.find(
              (item) =>
                item.type === "assistant_message" && item.nativeItemRef?.nativeId === nativeItemId,
            );
            assert.ok(capturedItem?.type === "assistant_message");
            gate.release("after-running-fork");
            yield* Deferred.await(laterReceived).pipe(Effect.timeout("15 seconds"));
            yield* Deferred.await(normalFrame).pipe(Effect.timeout("15 seconds"));
            // The next native plan is a FIFO consumer/SQL barrier after the ordinary
            // coalescer frame. It cannot acknowledge raw snapshot ingestion.
            gate.release("after-normal-frame");
            yield* Deferred.await(planCommitted).pipe(Effect.timeout("15 seconds"));
            // Codex sends plan.updated before the row that flushes the pending paragraph.
            const beforeFinal = yield* waitFor(threadId, (p) =>
              p.turnItems.some((item) => item.type === "todo_list"),
            );
            assert.equal(
              beforeFinal.turnItems.find((item) => item.id === capturedItem.id)?.type,
              "assistant_message",
            );
            const heldItem = beforeFinal.turnItems.find((item) => item.id === capturedItem.id);
            assert.ok(heldItem?.type === "assistant_message");
            // T3 flushes the remaining paragraph before the first plan row. The earlier
            // snapshot must be extended exactly once, even when the code fence is open.
            assert.equal(heldItem.text, prefix + suffix);
            // The stored message still owns the captured prefix until final delivery.
            assert.equal(
              beforeFinal.messages.find((message) => message.id === capturedItem.messageId)?.text,
              prefix,
            );
          }
          gate.releaseAll();
          yield* waitFor(threadId, providerTurnSettled("completed"));
          yield* Fiber.join(starting);
          yield* worker.drain(12);
          const completed = yield* waitFor(threadId, (p) => p.runs[0]?.status === "completed");
          assert.lengthOf(completed.runs, 1);
          assert.lengthOf(completed.providerTurns, 1);
          assert.equal(completed.runs[0]?.id, source.runs[0]!.id);
          assert.deepEqual(
            completed.providerTurns[0]?.nativeTurnRef,
            source.providerTurns[0]?.nativeTurnRef,
          );
          assert.deepEqual(
            completed.providerThreads[0]?.nativeThreadRef,
            source.providerThreads[0]?.nativeThreadRef,
          );
          const answer = completed.turnItems.find(
            (item) =>
              item.type === "assistant_message" && item.nativeItemRef?.nativeId === nativeItemId,
          );
          assert.ok(answer?.type === "assistant_message");
          assert.equal(answer.status, "completed");
          assert.isFalse(answer.streaming);
          assert.equal(answer.runId, source.runs[0]!.id);
          assert.lengthOf(
            completed.messages.filter((message) => message.id === answer.messageId),
            1,
          );
          {
            assert.equal(answer.text, finalText);
            assert.lengthOf(
              completed.turnItems.filter(
                (item) =>
                  item.type === "assistant_message" &&
                  item.nativeItemRef?.nativeId === nativeItemId,
              ),
              1,
            );
          }
          if (scenario.control === "pooled") {
            const peerCompleted = yield* waitFor(peerId, (p) => p.runs[0]?.status === "completed");
            assert.lengthOf(peerCompleted.runs, 1);
            assert.lengthOf(peerCompleted.providerTurns, 1);
            assert.lengthOf(
              peerCompleted.messages.filter((message) => message.text === peerPrefix + peerSuffix),
              1,
            );
            assert.equal(
              (yield* orchestrator.getThreadProjection(peerForkId)).messages.filter(
                (message) => message.text === peerPrefix,
              ).length,
              1,
            );
            yield* capture("pooledCompletion", peerCompleted);
          }
          assert.deepEqual(yield* orchestrator.getThreadProjection(forkId), frozen);
          yield* capture("completedSource", completed);
          yield* capture("replayDriver", yield* Ref.get(driver.state));
          const stored = yield* (yield* EventStoreV2).read({}).pipe(Stream.runCollect);
          yield* capture("storedEvents", stored);
          const rebuilt = yield* Effect.gen(function* () {
            const store = yield* ProjectionStoreV2;
            for (const row of stored) yield* store.apply(row.event);
            if (scenario.control === "pooled") {
              assert.equal(
                (yield* store.getThreadProjection(peerForkId)).messages.filter(
                  (message) => message.text === peerPrefix,
                ).length,
                1,
              );
              assert.equal(
                (yield* store.getThreadProjection(peerId)).messages.filter(
                  (message) => message.text === peerPrefix + peerSuffix,
                ).length,
                1,
              );
            }
            return {
              source: yield* store.getThreadProjection(threadId),
              child: yield* store.getThreadProjection(forkId),
            };
          }).pipe(Effect.provide(projectionStoreMemory));
          assert.deepEqual(rebuilt.source.messages, completed.messages);
          assert.deepEqual(rebuilt.source.turnItems, completed.turnItems);
          // The in-memory store replays only the fork's own records; any shared
          // history is read from SQL.
          const shared = new Set(
            frozen.visibleTurnItems.flatMap(({ sourceThreadId, item }) =>
              sourceThreadId !== forkId && "messageId" in item ? [item.messageId] : [],
            ),
          );
          assert.deepEqual(
            rebuilt.child.messages,
            frozen.messages.filter((message) => !shared.has(message.id)),
          );
          assert.deepEqual(rebuilt.child.turnItems, frozen.turnItems);
          yield* capture("rebuilt", rebuilt);
          yield* (yield* ProviderSessionManagerV2).closeInstance(modelSelection.instanceId);
          const closed = yield* orchestrator.getThreadProjection(threadId);
          yield* capture("closedSource", closed);
          return { frozen, completed: closed };
        }),
      ).pipe(Effect.provide(runtime()));
      const finished = yield* main.pipe(Effect.exit);
      if (finished._tag === "Success") {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const store = yield* ProjectionStoreV2;
            const source = yield* store.getThreadProjection(threadId);
            assert.deepEqual(source, finished.value.completed);
            if (scenario.control === "pooled") {
              assert.equal(
                (yield* store.getThreadProjection(peerForkId)).messages.filter(
                  (message) => message.text === peerPrefix,
                ).length,
                1,
              );
              assert.equal(
                (yield* store.getThreadProjection(peerId)).messages.filter(
                  (message) => message.text === peerPrefix + peerSuffix,
                ).length,
                1,
              );
            }
            if (finished.value.frozen !== null) {
              const child = yield* store.getThreadProjection(forkId);
              assert.deepEqual(child, finished.value.frozen);
              yield* capture("reopenedSql", { source, child });
            } else if (savedHistoryChild !== undefined) {
              const child = yield* store.getThreadProjection(forkId);
              assert.deepEqual(child, savedHistoryChild);
              yield* capture("reopenedSql", { source, child });
            } else {
              assert.equal((yield* store.getThread(forkId).pipe(Effect.exit))._tag, "Failure");
              yield* capture("reopenedSql", { source, child: null });
            }
          }),
        ).pipe(Effect.provide(runtime()));
      }
      yield* capture("testExit", { tag: finished._tag });
      if (evidenceDirectory !== undefined && (yield* fs.exists(database))) {
        yield* fs.copy(database, path.join(evidenceDirectory, `${mode}.sqlite`));
      }
      if (finished._tag === "Failure") return yield* Effect.failCause(finished.cause);
      if (finished.value.frozen !== null && mode !== "empty") {
        const copied = finished.value.frozen.turnItems.find(
          (item) => item.type === "assistant_message" && item.text === prefix,
        );
        assert.ok(
          copied?.type === "assistant_message",
          "Public running fork must freeze the already-received coalescer-held prefix",
        );
        assert.equal(copied.inheritedFrom?.runId, finished.value.completed.runs[0]!.id);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
