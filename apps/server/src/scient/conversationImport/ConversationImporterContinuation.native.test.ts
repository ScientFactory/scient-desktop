// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import {
  NodeId,
  EventId,
  CommandId,
  MessageId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FileSystem from "effect/FileSystem";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import { reserveAttachment } from "../../orchestration-v2/AttachmentFileUse.ts";
import {
  ThreadFileRelease,
  layer as threadFileReleaseLayer,
} from "../../orchestration-v2/scient-fork/ThreadFileRelease.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { layerFromAdapters as makeLayer } from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import type { ProviderAdapterTurnInput } from "@t3tools/provider-core/server/ProviderAdapter";
import {
  IdAllocatorV2,
  layer as idAllocatorLayer,
} from "@t3tools/provider-core/server/IdAllocator";
import { AcpProviderCapabilities } from "@t3tools/provider-acp/server/adapter";
import {
  makeNativeSessionAdapterV2,
  offerNativePrompt,
  NativeSessionOperationError,
  type NativeSession,
} from "../../orchestration-v2/Adapters/NativeSessionAdapterV2.ts";
import * as Option from "effect/Option";
import * as Clock from "effect/Clock";
import * as SqlClient from "effect/sql/SqlClient";
import * as Deferred from "effect/Deferred";
import * as Scope from "effect/Scope";
import { layerFromMigratedPath as makeSqlitePersistenceLive } from "../../testUtils/migratedDatabaseFile.ts";

import { ServerConfig } from "../../config.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import { attachmentStoragePaths } from "../../attachmentPaths.ts";
import { createAttachmentId, resolveAttachmentPath } from "../../attachmentStore.ts";
import { ConversationImporter, type ConversationImportLease } from "./ConversationImporter.ts";
import { readConversationImportJournal } from "./ConversationImportJournal.ts";
import { buildConversationImportCommand } from "./conversationImportPlan.ts";
import {
  destination,
  IMPORT_ID,
  importFixture,
  principal,
  PROVIDER_ID,
  PROJECT_ID,
  testLease,
  type ImportFixture,
} from "./conversationImport.test-fixtures.ts";
import {
  createNativeProjects as createProjects,
  nativeImportRuntimeTestLayer,
} from "./conversationImport.native-test-harness.ts";
import { buildConversationSnapshot } from "@scientfactory/conversation";
import { conversationSnapshotProjection } from "../conversationExport/conversationSnapshotProjection.ts";
import {
  forkConversation,
  conversationForkOf,
  recordConversationFork,
} from "../../../testkit/ConversationForkCommand.ts";

const attemptDirectory = (name = "attempt") =>
  Effect.map(ServerConfig, (config) =>
    NodePath.join(config.stateDir, "conversation-imports", IMPORT_ID, name),
  );

const readThread = (threadId: ThreadId) =>
  Effect.flatMap(ProjectionStoreV2, (store) => store.getThreadProjection(threadId)).pipe(
    Effect.map((projection) => conversationSnapshotProjection(projection, "/tmp/import-project")),
  );

const importRequest = (overrides: Parameters<typeof destination>[0] = {}) => ({
  destination: destination(overrides),
  principal: principal(),
});

const leaseFor = (
  fixture: ImportFixture,
  options: {
    readonly name?: string;
    readonly beforeCopy?: Parameters<typeof testLease>[0]["beforeCopy"];
  } = {},
) =>
  Effect.map(attemptDirectory(options.name), (directory) =>
    testLease({
      fixture,
      attemptDirectory: directory,
      ...(options.beforeCopy === undefined ? {} : { beforeCopy: options.beforeCopy }),
    }),
  );

/**
 * Every test runs against a fresh engine, database, and state directory, on a
 * controlled wall clock after the fixtures' history. Worker polling uses the
 * runtime scheduler; assertions wait for authoritative completion events.
 */
class ImportPeer extends Context.Service<
  ImportPeer,
  {
    readonly prompts: string[];
    readonly sends: ProviderAdapterTurnInput[];
    readonly setTime: (time: number) => Effect.Effect<void>;
  }
>()("t3/scient/conversationImport/ConversationImporterContinuation.native.test/ImportPeer") {}

const withImporter = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options: {
    readonly initialTime?: number;
    readonly projectScope?: Scope.Scope;
    readonly runtimeOptions?: Parameters<typeof nativeImportRuntimeTestLayer>[1];
    readonly nativeIdFactory?: () => string;
    readonly beforeFresh?: () => Effect.Effect<void, NativeSessionOperationError>;
    readonly beforeSend?: () => Effect.Effect<void, NativeSessionOperationError>;
    readonly onResume?: (nativeId: string) => Effect.Effect<void, NativeSessionOperationError>;
  } = {},
) =>
  Effect.gen(function* () {
    const prompts: string[] = [];
    const sends: ProviderAdapterTurnInput[] = [];
    let time = options.initialTime ?? Date.parse("2026-09-28T09:30:00.000Z");
    const liveClock = yield* Clock.Clock;
    const clock: Clock.Clock = {
      currentTimeMillisUnsafe: () => time,
      currentTimeMillis: Effect.sync(() => time),
      currentTimeNanosUnsafe: () => BigInt(time) * 1_000_000n,
      currentTimeNanos: Effect.sync(() => BigInt(time) * 1_000_000n),
      monotonicTimeNanosUnsafe: () => liveClock.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: liveClock.monotonicTimeNanos,
      sleep: (duration) => liveClock.sleep(duration),
    };
    const allocator = yield* IdAllocatorV2;
    const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "scient-native-import-peer-",
    });
    const capabilities = {
      ...AcpProviderCapabilities,
      threads: { ...AcpProviderCapabilities.threads, canRollbackThread: true },
      turns: {
        ...AcpProviderCapabilities.turns,
        supportsActiveSteering: false,
      },
      checkpointing: {
        ...AcpProviderCapabilities.checkpointing,
        providerCanRollbackConversation: true,
        providerRollbackReturnsSnapshot: true,
      },
    };
    const adapters = [PROVIDER_ID, ProviderInstanceId.make("claude")].map((instanceId) => {
      const adapter = makeNativeSessionAdapterV2({
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        capabilities,
        idAllocator: allocator,
        defaultCwd: cwd,
        continuations: { offer: () => Effect.die("Unexpected native continuation wake") },
        open: (input, publish) =>
          Effect.void.pipe(
            Effect.andThen(
              Effect.sync(() => {
                let nativeId =
                  options.nativeIdFactory?.() ?? `import-peer:${input.providerSessionId}`;
                return {
                  get nativeId() {
                    return nativeId;
                  },
                  nativeThreadKnown: true,
                  resume: (id) => options.onResume?.(id) ?? Effect.void,
                  ...(options.nativeIdFactory === undefined
                    ? {}
                    : {
                        ensureFresh: () =>
                          Effect.gen(function* () {
                            yield* options.beforeFresh?.() ?? Effect.void;
                            nativeId = options.nativeIdFactory!();
                            yield* publish({ type: "native-thread", id: nativeId });
                          }),
                      }),
                  respond: () => Effect.die("Imported answers cannot be executable requests"),
                  interrupt: publish({ type: "terminal", status: "cancelled" }),
                  send: (turn) =>
                    Effect.gen(function* () {
                      yield* offerNativePrompt(turn);
                      prompts.push(turn.message.text);
                      sends.push(turn);
                      yield* options.beforeSend?.() ?? Effect.void;
                      if (
                        turn.message.text.trimEnd().endsWith("Continue") ||
                        turn.message.text.trimEnd().endsWith("Temporary follow-up")
                      ) {
                        yield* publish({
                          type: "text",
                          id: "continued-answer",
                          delta: turn.message.text.trimEnd().endsWith("Continue")
                            ? "Continued"
                            : "Temporary answer",
                        });
                        yield* publish({ type: "text-completed", id: "continued-answer" });
                      }
                      yield* publish({ type: "terminal", status: "completed" });
                    }),
                } satisfies NativeSession;
              }),
            ),
          ),
      });
      return {
        ...adapter,
        openSession: (input: Parameters<typeof adapter.openSession>[0]) =>
          adapter.openSession(input).pipe(
            Effect.map((session) => ({
              ...session,
              rollbackThread: (request: Parameters<typeof session.rollbackThread>[0]) =>
                Effect.succeed({
                  providerThread: request.providerThread,
                  providerTurns: [],
                  messages: [],
                  runtimeRequests: [],
                }),
            })),
          ),
      };
    });
    const projectCreation =
      options.projectScope === undefined
        ? createProjects
        : createProjects.pipe(Effect.provideService(Scope.Scope, options.projectScope));
    return yield* projectCreation.pipe(
      Effect.andThen(effect),
      Effect.provideService(ImportPeer, {
        prompts,
        sends,
        setTime: (value) =>
          Effect.sync(() => {
            time = value;
          }),
      }),
      Effect.provide(nativeImportRuntimeTestLayer(makeLayer(adapters), options.runtimeOptions)),
      Effect.provideService(Clock.Clock, clock),
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        idAllocatorLayer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        NodeServices.layer,
        NodeCrypto.layer,
      ),
    ),
    Effect.scoped,
  );

const continueImport = Effect.fn("test.nativeImport.continue")(function* (
  threadId: ThreadId,
  messageId: MessageId,
  text: string,
  modelSelection?: import("@t3tools/contracts/modelSelection").ModelSelection,
) {
  const orchestrator = yield* OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`continue:${messageId}`),
    threadId,
    messageId,
    text,
    ...(modelSelection === undefined ? {} : { modelSelection }),
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const cursor = yield* orchestrator.getThreadEventSequence(threadId);
  const pull = yield* Stream.toPull(
    orchestrator.streamStoredEventsFrom({ threadId, afterSequence: cursor }),
  );
  const first = yield* orchestrator.getThreadProjection(threadId);
  const complete = yield* Stream.concat(
    Stream.succeed(first),
    Stream.fromPull(Effect.succeed(pull)).pipe(
      Stream.mapEffect(() => orchestrator.getThreadProjection(threadId)),
    ),
  ).pipe(
    Stream.filter((projection) => {
      const run = projection.runs.at(-1);
      // A run completes before its turn-end checkpoint capture commits.
      if (run?.status === "completed") return run.checkpointId !== null;
      return ["failed", "cancelled", "interrupted"].includes(run?.status ?? "");
    }),
    Stream.runHead,
    Effect.timeout("15 seconds"),
  );
  assert.isTrue(Option.isSome(complete));
  assert.strictEqual(Option.getOrThrow(complete).runs.at(-1)?.status, "completed");
});

const importOnce = (lease: ConversationImportLease, request = importRequest()) =>
  Effect.flatMap(ConversationImporter, (importer) => importer.importConversation(lease, request));

const journalOf = (directory: string) =>
  readConversationImportJournal(directory).pipe(Effect.map(Option.getOrThrow));

describe("native import continuation and forks", () => {
  it.live("keeps history dated after this server's clock as an inherited prefix, with a note", () =>
    withImporter(
      Effect.gen(function* () {
        yield* (yield* ImportPeer).setTime(Date.parse("2026-09-28T10:00:00.000Z"));
        // The sender's clock ran a day and a little ahead of this server's.
        const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
        const ahead = (iso: string) => isoAt(Date.parse(iso) + 2 * 24 * 60 * 60_000);
        const fixture = importFixture({ turns: 3, reasoning: true, workLog: true });
        const source = fixture.input.snapshot;
        const input: typeof fixture.input = {
          ...fixture.input,
          snapshot: {
            ...source,
            messages: source.messages.map((message) => ({
              ...message,
              createdAt: ahead(message.createdAt),
              updatedAt: ahead(message.updatedAt),
            })),
            reasoning: source.reasoning.map((reasoning) => ({
              ...reasoning,
              createdAt: ahead(reasoning.createdAt),
              updatedAt: ahead(reasoning.updatedAt),
            })),
            workLog: source.workLog.map((entry) => ({
              ...entry,
              createdAt: ahead(entry.createdAt),
            })),
            proposedPlans: source.proposedPlans.map((plan) => ({
              ...plan,
              createdAt: ahead(plan.createdAt),
              updatedAt: ahead(plan.updatedAt),
            })),
          },
        };
        const { lease } = yield* leaseFor({ ...fixture, input });
        const { result } = yield* importOnce(lease);
        const imported = (yield* readThread(result.threadId))!;
        // Moved back together by how far the latest time was ahead: no
        // imported time is later than the import, and spacing is kept.
        const latest = "2026-09-29T10:00:36.000Z";
        const shift = Date.parse(latest) - Date.parse("2026-09-28T10:00:00.000Z");
        assert.strictEqual(imported.conversationImport?.timesShiftedMs, shift);
        assert.deepStrictEqual(
          imported.messages.map((message) => message.createdAt).toSorted(),
          [...input.snapshot.messages, ...input.snapshot.reasoning]
            .map((record) => isoAt(Date.parse(record.createdAt) - shift))
            .toSorted(),
        );
        for (const time of [
          ...imported.messages.flatMap((message) => [message.createdAt, message.updatedAt]),
          ...imported.activities.map((activity) => activity.createdAt),
          ...imported.proposedPlans.flatMap((plan) => [plan.createdAt, plan.updatedAt]),
        ]) {
          assert.isAtMost(Date.parse(time), Date.parse(imported.conversationImport!.importedAt));
        }

        // A message sent after the import shows after all of it, and the
        // agent receives all of it.
        const messageId = MessageId.make("after-skewed-import");
        yield* continueImport(result.threadId, messageId, "Carry on");
        const thread = yield* readThread(result.threadId);
        assert.strictEqual(thread.messages.at(-1)?.id, messageId);
        const contextPreamble = (yield* ImportPeer).prompts[0]!;
        const projection = yield* (yield* ProjectionStoreV2).getThreadProjection(result.threadId);
        assert.isTrue(
          projection.contextHandoffs.every(
            (handoff) => (handoff.history?.omittedItemIds?.length ?? 0) === 0,
          ),
        );
        for (const text of ["Question 1", "Answer 3", "Thinking about 3", "ok 3", "Ship it"]) {
          assert.include(contextPreamble, text);
        }

        // Exporting again keeps the note; a later import adds its own move.
        const exported = buildConversationSnapshot({
          thread,
          snapshotSequence: 1,
          threadSequence: 1,
          capturedAt: "2026-09-28T10:06:00.000Z",
          selection: { workLog: true, reasoning: true, throughMessageId: null },
          isAttachmentAvailable: () => false,
        });
        assert.strictEqual(
          exported.provenance._tag === "import" ? exported.provenance.timesShiftedMs : null,
          shift,
        );
        const { ids } = yield* journalOf(lease.attemptDirectory);
        const reimport = (importedAt: string) =>
          buildConversationImportCommand({
            validated: {
              ...input,
              snapshot: { ...input.snapshot, provenance: exported.provenance },
            },
            ids,
            destination: destination(),
            importedAt,
          }).origin.timesShiftedMs;
        assert.strictEqual(reimport("2027-01-01T00:00:00.000Z"), shift);
        assert.strictEqual(reimport("2026-09-29T10:00:00.000Z"), shift + 36_000);
      }),
    ),
  );

  it.live("delivers retained history to continuation and re-delivers after a provider switch", () =>
    withImporter(
      Effect.gen(function* () {
        const fixture = importFixture({ turns: 3, reasoning: true, workLog: true });
        const { lease } = yield* leaseFor(fixture);
        const { result } = yield* importOnce(lease);
        const store = yield* ProjectionStoreV2;
        const before = yield* store.getThreadProjection(result.threadId);
        assert.deepStrictEqual(before.providerSessions, []);
        assert.deepStrictEqual(before.providerThreads, []);
        assert.isNull(before.thread.activeProviderThreadId);
        yield* continueImport(
          result.threadId,
          MessageId.make("import-continuation-user"),
          "Continue the design",
        );
        const peer = yield* ImportPeer;
        const initial = peer.prompts[0]!;
        const initialContext = initial.slice(0, initial.lastIndexOf("User message:"));
        for (const text of ["Question 1", "Answer 1", "Question 3", "Answer 3"])
          assert.include(initialContext, text);
        assert.notInclude(initialContext, "Continue the design");
        assert.notInclude(initialContext, "thread-on-another-machine");
        const first = yield* store.getThreadProjection(result.threadId);
        assert.isTrue(
          first.contextHandoffs.every((handoff) => (handoff.history?.omittedItems ?? 0) === 0),
        );
        // The continued run checkpoints the imported project's own repository.
        const project = Option.getOrThrow(
          yield* Effect.flatMap(ProjectStoreV2, (projects) => projects.get(PROJECT_ID)),
        );
        const run = first.runs.at(-1);
        const scope = first.checkpointScopes.find((candidate) => candidate.runId === run?.id);
        assert.strictEqual(scope?.cwd, project.workspaceRoot);
        const checkpoint = first.checkpoints.find(
          (candidate) => candidate.id === run?.checkpointId,
        );
        assert.strictEqual(checkpoint?.status, "ready");
        assert.strictEqual(
          NodeChildProcess.spawnSync("git", ["rev-parse", "--verify", "--quiet", checkpoint!.ref], {
            cwd: project.workspaceRoot,
          }).status,
          0,
        );
        const firstProvider = first.providerThreads.find(
          (thread) => thread.id === first.thread.activeProviderThreadId,
        )!;
        assert.isString(firstProvider.nativeThreadRef?.nativeId);
        // The handoff's receipt names the native thread it reached and omits nothing.
        const firstDelivery = first.contextHandoffs.at(-1)?.delivery;
        assert.strictEqual(firstDelivery?.status, "inline");
        assert.strictEqual(firstDelivery?.nativeThreadId, firstProvider.nativeThreadRef?.nativeId);
        assert.deepStrictEqual(firstDelivery?.omittedItemIds, []);
        yield* continueImport(
          result.threadId,
          MessageId.make("same-import-session"),
          "Same session request",
        );
        assert.notInclude(peer.prompts[1]!, "Question 1");
        assert.strictEqual(
          (yield* store.getThread(result.threadId)).activeProviderThreadId,
          firstProvider.id,
        );
        yield* continueImport(
          result.threadId,
          MessageId.make("switched-import-session"),
          "Fresh provider request",
          { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet" },
        );
        const switched = yield* store.getThreadProjection(result.threadId);
        const fresh = switched.providerThreads.find(
          (thread) => thread.id === switched.thread.activeProviderThreadId,
        )!;
        assert.notStrictEqual(fresh.id, firstProvider.id);
        assert.notStrictEqual(
          fresh.nativeThreadRef?.nativeId,
          firstProvider.nativeThreadRef?.nativeId,
        );
        assert.include(peer.prompts[2]!, "Question 1");
        assert.include(peer.prompts[2]!, "Answer 3");
        assert.notInclude(peer.prompts[2]!, String(firstProvider.nativeThreadRef!.nativeId));
        assert.strictEqual(
          switched.thread.conversationImport?.sourceThreadId,
          "thread-on-another-machine",
        );
      }),
    ),
  );
});

it.live(
  "native interrupted replacement recovery retains pending history across SQLite reopen",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({
          prefix: "native-pending-handoff-restart-",
        });
        const database = makeSqlitePersistenceLive(NodePath.join(directory, "history.sqlite")).pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const config = yield* ServerConfig;
        const runtimeOptions = {
          databaseLayer: database,
          layerServerConfig: Layer.succeed(ServerConfig, config),
        };
        const replacing = yield* Deferred.make<void>();
        let pauseReplacement = false;
        let failSend = true;
        let generation = 0;
        const resumed: string[] = [];
        const options = {
          runtimeOptions,
          // The persisted project folder must outlive both runtime connections.
          projectScope: yield* Scope.Scope,
          nativeIdFactory: () => `uncertain-native-${generation++}`,
          beforeFresh: () =>
            pauseReplacement
              ? Deferred.succeed(replacing, undefined).pipe(Effect.andThen(Effect.never))
              : Effect.void,
          beforeSend: () => {
            if (!failSend) return Effect.void;
            failSend = false;
            return Effect.fail(
              new NativeSessionOperationError({
                detail: "Transport dropped after receiving inline history",
              }),
            );
          },
          onResume: (nativeId: string) =>
            Effect.sync(() => {
              resumed.push(nativeId);
            }),
        };
        const uncertain = yield* withImporter(
          Effect.gen(function* () {
            const { lease } = yield* leaseFor(importFixture({ turns: 2 }));
            const threadId = (yield* importOnce(lease)).result.threadId;
            assert.equal(
              (yield* Effect.exit(
                continueImport(threadId, MessageId.make("uncertain-original"), "Continue"),
              ))._tag,
              "Failure",
            );
            const store = yield* ProjectionStoreV2;
            const failed = yield* store.getThreadProjection(threadId);
            const pending = failed.contextHandoffs.find(
              (handoff) => handoff.delivery?.status === "pending",
            )!;
            assert.ok(pending);
            assert.equal(failed.runs.at(-1)?.status, "failed");
            pauseReplacement = true;
            yield* (yield* OrchestratorV2).dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("prepare-uncertain-replacement"),
              threadId,
              messageId: MessageId.make("uncertain-replacement-request"),
              text: "Continue",
              dispatchMode: { type: "start_immediately" },
              attachments: [],
              createdBy: "user",
              creationSource: "web",
            });
            yield* Deferred.await(replacing).pipe(Effect.timeout("10 seconds"));
            const interrupted = yield* store.getThreadProjection(threadId);
            assert.isTrue(
              interrupted.contextHandoffs.some(
                (handoff) =>
                  handoff.id === pending.id &&
                  handoff.delivery?.status === "pending" &&
                  handoff.delivery.nativeThreadId === pending.delivery?.nativeThreadId,
              ),
            );
            assert.equal(
              interrupted.providerThreads.find(
                (thread) => thread.id === interrupted.thread.activeProviderThreadId,
              )?.nativeThreadRef?.nativeId,
              pending.delivery?.nativeThreadId,
            );
            assert.deepEqual(resumed, []);
            return { threadId, nativeId: pending.delivery!.nativeThreadId, handoffId: pending.id };
          }),
          options,
        );
        // Closing the runtime interrupts the provider call before replacement ownership commits.
        pauseReplacement = false;
        yield* withImporter(
          Effect.gen(function* () {
            const store = yield* ProjectionStoreV2;
            const before = yield* store.getThreadProjection(uncertain.threadId);
            assert.isTrue(
              before.contextHandoffs.some(
                (handoff) =>
                  handoff.id === uncertain.handoffId && handoff.delivery?.status === "pending",
              ),
            );
            yield* continueImport(
              uncertain.threadId,
              MessageId.make("retry-after-replacement-crash"),
              "Continue",
            );
            const recovered = yield* store.getThreadProjection(uncertain.threadId);
            const fresh = recovered.providerThreads.find(
              (thread) => thread.id === recovered.thread.activeProviderThreadId,
            )!;
            assert.notEqual(fresh.nativeThreadRef?.nativeId, uncertain.nativeId);
            const prompt = (yield* ImportPeer).prompts.at(-1)!;
            assert.equal(prompt.split("Question 1").length - 1, 1);
            assert.equal(prompt.split("Answer 2").length - 1, 1);
            assert.notInclude(resumed, uncertain.nativeId);
            assert.isTrue(
              recovered.contextHandoffs.some(
                (handoff) =>
                  handoff.delivery?.nativeThreadId === fresh.nativeThreadRef?.nativeId &&
                  handoff.delivery?.status === "inline",
              ),
            );
            yield* continueImport(
              uncertain.threadId,
              MessageId.make("after-recovered-delivery"),
              "Continue",
            );
            assert.notInclude((yield* ImportPeer).prompts.at(-1)!, "Question 1");
          }),
          {
            ...options,
            runtimeOptions: { ...runtimeOptions, recoverOnStartup: true },
            initialTime: Date.parse("2026-09-28T09:32:00.000Z"),
          },
        );
      }).pipe(
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "native-handoff-review-" }).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
        Effect.timeout("40 seconds"),
      ),
    ),
);

it.live("file release ignores name case and subagent conversations' copied fork metadata", () =>
  withImporter(
    Effect.gen(function* () {
      const { lease } = yield* leaseFor(importFixture({ turns: 2, attachments: true }));
      const sourceId = (yield* importOnce(lease)).result.threadId;
      const store = yield* ProjectionStoreV2;
      const orchestrator = yield* OrchestratorV2;
      const source = yield* store.getThreadProjection(sourceId);
      const forkId = ThreadId.make("release-rules-fork");
      yield* forkConversation({
        type: "thread.fork",
        commandId: CommandId.make("release-rules-fork"),
        originThreadId: sourceId,
        newThreadId: forkId,
        sourceAssistantMessageId: source.messages.findLast(
          (message) => message.role === "assistant",
        )!.id,
        workspaceMode: "local",
      });
      const fork = yield* store.getThreadProjection(forkId);
      const file = (yield* conversationForkOf(fork.thread.id))!.attachmentCopies[0]!.source;
      const now = yield* DateTime.now;
      const prompt = fork.messages.find((message) => message.role === "user")!;
      // The fork names the shared file under an uppercase alias.
      yield* (yield* EventSinkV2).write({
        events: [
          {
            id: EventId.make("release-rules-alias"),
            threadId: forkId,
            type: "message.updated",
            occurredAt: now,
            payload: {
              ...prompt,
              id: MessageId.make("release-rules-alias"),
              threadId: forkId,
              attachments: [{ ...file, id: ChatAttachmentId.make(file.id.toUpperCase()) }],
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("release-rules-delete-fork"),
        threadId: forkId,
      });
      // The source still shows the file, in any case.
      assert.isFalse(
        (yield* store.getReleasableFiles(forkId)).some(
          (id) => id.toLowerCase() === file.id.toLowerCase(),
        ),
      );
      // A subagent conversation of a fork carries its fork metadata but shows none of it.
      const otherForkId = ThreadId.make("release-rules-other-fork");
      yield* forkConversation({
        type: "thread.fork",
        commandId: CommandId.make("release-rules-other-fork"),
        originThreadId: sourceId,
        newThreadId: otherForkId,
        sourceAssistantMessageId: source.messages.findLast(
          (message) => message.role === "assistant",
        )!.id,
        workspaceMode: "local",
      });
      const otherFork = yield* store.getThreadProjection(otherForkId);
      yield* (yield* EventSinkV2).write({
        events: [
          {
            id: EventId.make("release-rules-subagent"),
            threadId: ThreadId.make("release-rules-subagent"),
            type: "thread.created",
            occurredAt: now,
            payload: {
              ...otherFork.thread,
              id: ThreadId.make("release-rules-subagent"),
              lineage: {
                parentThreadId: otherForkId,
                rootThreadId: otherFork.thread.lineage.rootThreadId,
                relationshipToParent: "subagent",
              },
              forkedFrom: { type: "node", nodeId: NodeId.make("release-rules-node") },
              historyOrigin: undefined,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      for (const threadId of [sourceId, otherForkId])
        yield* orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make(`release-rules-delete-${threadId}`),
          threadId,
        });
      assert.include(yield* store.getReleasableFiles(otherForkId), file.id);
    }),
  ),
);

it.live(
  "fork file release keeps files other conversations name and waits for admissions holding them",
  () =>
    withImporter(
      Effect.gen(function* () {
        const { lease } = yield* leaseFor(importFixture({ turns: 2, attachments: true }));
        const sourceId = (yield* importOnce(lease)).result.threadId;
        const store = yield* ProjectionStoreV2;
        const orchestrator = yield* OrchestratorV2;
        const fs = yield* FileSystem.FileSystem;
        const config = yield* ServerConfig;
        const source = yield* store.getThreadProjection(sourceId);
        const forkId = ThreadId.make("guarded-release-fork");
        yield* forkConversation({
          type: "thread.fork",
          commandId: CommandId.make("guarded-release-fork"),
          originThreadId: sourceId,
          newThreadId: forkId,
          sourceAssistantMessageId: source.messages.findLast(
            (message) => message.role === "assistant",
          )!.id,
          workspaceMode: "local",
        });
        const files = (yield* conversationForkOf(forkId))!.attachmentCopies.map(
          (copy) => copy.source,
        );
        assert.isAtLeast(files.length, 2);
        const [sent, held] = [files[0]!, files[1]!];
        // An unrelated conversation was sent one of the files.
        const otherId = ThreadId.make("guarded-release-other");
        const now = yield* DateTime.now;
        const prompt = source.messages.find((message) => message.role === "user")!;
        yield* (yield* EventSinkV2).write({
          events: [
            {
              id: EventId.make("guarded-release-other-created"),
              threadId: otherId,
              type: "thread.created",
              occurredAt: now,
              payload: {
                ...source.thread,
                id: otherId,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: otherId,
                },
                createdAt: now,
                updatedAt: now,
              },
            },
            {
              id: EventId.make("guarded-release-other-message"),
              threadId: otherId,
              type: "message.updated",
              occurredAt: now,
              payload: {
                ...prompt,
                id: MessageId.make("guarded-release-other-message"),
                threadId: otherId,
                attachments: [sent],
              },
            },
          ],
        });
        // An admission holds the other file while the lineage is deleted.
        const pin = yield* reserveAttachment(held);
        for (const threadId of [sourceId, forkId])
          yield* orchestrator.dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`guarded-release-delete-${threadId}`),
            threadId,
          });
        const release = yield* ThreadFileRelease.pipe(Effect.provide(threadFileReleaseLayer));
        const path = (attachment: (typeof files)[number]) =>
          resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment })!;
        const deferred = yield* Effect.flip(release.release(forkId));
        assert.equal(deferred._tag, "ThreadFileReleaseDeferred");
        assert.isTrue(yield* fs.exists(path(held)));
        assert.isTrue(yield* fs.exists(path(sent)));
        yield* pin.release;
        yield* release.release(forkId);
        assert.isFalse(yield* fs.exists(path(held)));
        assert.isTrue(yield* fs.exists(path(sent)));
      }),
    ),
);

it.live(
  "file release keeps a file any live conversation or fork shows, and frees it once none does",
  () =>
    withImporter(
      Effect.gen(function* () {
        const { lease } = yield* leaseFor(importFixture({ turns: 2, attachments: true }));
        const sourceId = (yield* importOnce(lease)).result.threadId;
        const store = yield* ProjectionStoreV2;
        const orchestrator = yield* OrchestratorV2;
        const sink = yield* EventSinkV2;
        const sql = yield* SqlClient.SqlClient;
        const source = yield* store.getThreadProjection(sourceId);
        const forkId = ThreadId.make("reuse-release-fork");
        yield* forkConversation({
          type: "thread.fork",
          commandId: CommandId.make("reuse-release-fork"),
          originThreadId: sourceId,
          newThreadId: forkId,
          sourceAssistantMessageId: source.messages.findLast(
            (message) => message.role === "assistant",
          )!.id,
          workspaceMode: "local",
        });
        const fork = yield* store.getThreadProjection(forkId);
        const file = (yield* conversationForkOf(fork.thread.id))!.attachmentCopies[0]!.source;
        const now = yield* DateTime.now;
        const prompt = source.messages.find((message) => message.role === "user")!;
        // An unrelated conversation that was sent `files`.
        const conversation = (threadId: ThreadId, files: ReadonlyArray<typeof file>) =>
          sink.write({
            events: [
              {
                id: EventId.make(`${threadId}-created`),
                threadId,
                type: "thread.created",
                occurredAt: now,
                payload: {
                  ...source.thread,
                  id: threadId,
                  lineage: {
                    parentThreadId: null,
                    relationshipToParent: null,
                    rootThreadId: threadId,
                  },
                  conversationImport: null,
                  createdAt: now,
                  updatedAt: now,
                },
              },
              {
                id: EventId.make(`${threadId}-message`),
                threadId,
                type: "message.updated",
                occurredAt: now,
                payload: {
                  ...prompt,
                  id: MessageId.make(`${threadId}-message`),
                  threadId,
                  attachments: files,
                },
              },
            ],
          });
        const remove = (threadId: ThreadId) =>
          orchestrator.dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`reuse-release-delete-${threadId}`),
            threadId,
          });
        const released = (threadId: ThreadId) =>
          store
            .getReleasableFiles(threadId)
            .pipe(Effect.map((ids) => ids.map((id) => id.toLowerCase())));

        // Deleting a conversation outside any fork lineage that reused the file
        // keeps it for the source and fork, and frees the conversation's own file.
        const otherId = ThreadId.make("reuse-release-other");
        const own = { ...file, id: ChatAttachmentId.make(createAttachmentId(otherId, "png")!) };
        const notes = {
          type: "file",
          id: ChatAttachmentId.make(createAttachmentId(otherId, "rtf")!),
          name: "notes.rtf",
          mimeType: "application/rtf",
          sizeBytes: 5,
        } as const;
        const { attachmentsDir } = yield* ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const paths = attachmentStoragePaths(
          resolveAttachmentPath({ attachmentsDir, attachment: notes })!,
        );
        for (const path of paths) yield* fileSystem.writeFileString(path, "notes");
        yield* conversation(otherId, [file, own, notes]);
        yield* remove(otherId);
        assert.sameMembers(yield* released(otherId), [
          own.id.toLowerCase(),
          notes.id.toLowerCase(),
        ]);
        yield* (yield* ThreadFileRelease.pipe(Effect.provide(threadFileReleaseLayer))).release(
          otherId,
        );
        for (const path of paths) assert.isFalse(yield* fileSystem.exists(path), path);

        // A conversation that reused the file forks; deleting it leaves its fork
        // showing the file through history only.
        const reuserId = ThreadId.make("reuse-release-reuser");
        const reuserForkId = ThreadId.make("reuse-release-reuser-fork");
        yield* conversation(reuserId, [file]);
        yield* sink.write({
          events: [
            {
              id: EventId.make("reuse-release-reuser-fork-created"),
              threadId: reuserForkId,
              type: "thread.created",
              occurredAt: now,
              payload: {
                ...fork.thread,
                id: reuserForkId,
                lineage: {
                  parentThreadId: reuserId,
                  relationshipToParent: "fork",
                  rootThreadId: reuserId,
                },
                createdAt: now,
                updatedAt: now,
              },
            },
          ],
        });
        yield* recordConversationFork(reuserForkId, (yield* conversationForkOf(fork.thread.id))!);
        yield* sql`
          INSERT INTO scient_fork_history
            (thread_id, position, source_thread_id, source_item_id, item_type, message_id,
             turn_start, user_turn)
          VALUES (${reuserForkId}, 0, ${reuserId}, 'reuse-release-item', 'user_message',
            ${`${reuserId}-message`}, 1, 1)
        `;
        yield* remove(reuserId);
        assert.notInclude(yield* released(reuserId), file.id.toLowerCase());

        // The original lineage goes: the reuser's live fork still shows the file.
        yield* remove(sourceId);
        yield* remove(forkId);
        assert.notInclude(yield* released(forkId), file.id.toLowerCase());
        assert.notInclude(yield* released(sourceId), file.id.toLowerCase());

        // The last conversation showing it goes: the file is freed, though
        // another lineage minted it.
        yield* remove(reuserForkId);
        assert.include(yield* released(reuserForkId), file.id.toLowerCase());

        // A tool's output can name any file: deleting its conversation frees
        // only pages minted there, never another conversation's page.
        const toolPage = (threadId: ThreadId, page: string) => ({
          id: EventId.make(`${threadId}-tool`),
          threadId,
          type: "turn-item.updated" as const,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`${threadId}-tool`),
            type: "dynamic_tool" as const,
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed" as const,
            title: "Weather",
            toolName: "weather.get_weather",
            input: {},
            output: {
              t3McpApp: {
                attachmentId: page,
                server: "weather",
                tool: "get_weather",
                resourceUri: "ui://weather/dashboard",
              },
            },
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        });
        const pageOwnerId = ThreadId.make("reuse-release-page-owner");
        const firstToolId = ThreadId.make("reuse-release-first-tool");
        const lastToolId = ThreadId.make("reuse-release-last-tool");
        const ownersPage = createAttachmentId(pageOwnerId, "html")!;
        const lastToolsPage = createAttachmentId(lastToolId, "html")!;
        for (const threadId of [pageOwnerId, firstToolId, lastToolId])
          yield* conversation(threadId, []);
        yield* sink.write({
          events: [
            toolPage(pageOwnerId, ownersPage),
            toolPage(firstToolId, ownersPage),
            toolPage(lastToolId, lastToolsPage),
          ],
        });
        yield* sink.write({
          events: [
            {
              ...toolPage(lastToolId, ownersPage),
              id: EventId.make("reuse-release-last-tool-foreign"),
              payload: {
                ...toolPage(lastToolId, ownersPage).payload,
                id: TurnItemId.make("reuse-release-last-tool-foreign"),
                ordinal: 2,
              },
            },
          ],
        });
        const fs = yield* FileSystem.FileSystem;
        const config = yield* ServerConfig;
        // Pages are stored as `<id>.html`.
        const pagePath = (id: string) => NodePath.join(config.attachmentsDir, `${id}.html`);
        for (const page of [ownersPage, lastToolsPage]) {
          yield* fs.makeDirectory(NodePath.dirname(pagePath(page)), { recursive: true });
          yield* fs.writeFileString(pagePath(page), "<p>page</p>");
        }
        // A conversation whose tool output names a live conversation's page
        // never frees it.
        yield* remove(firstToolId);
        assert.deepEqual(yield* released(firstToolId), []);
        // The page's owner goes: the page stays while a live tool output shows it.
        yield* remove(pageOwnerId);
        assert.deepEqual(yield* released(pageOwnerId), []);
        // The last conversation showing it goes: its release frees the orphaned
        // page with its own.
        yield* remove(lastToolId);
        assert.sameMembers(yield* released(lastToolId), [
          ownersPage.toLowerCase(),
          lastToolsPage.toLowerCase(),
        ]);
        yield* (yield* ThreadFileRelease.pipe(Effect.provide(threadFileReleaseLayer))).release(
          lastToolId,
        );
        assert.isFalse(yield* fs.exists(pagePath(ownersPage)));
        assert.isFalse(yield* fs.exists(pagePath(lastToolsPage)));
      }),
    ),
);
