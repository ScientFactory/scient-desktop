import * as AllocatorCrypto from "@effect/platform-node/NodeCrypto";
import {
  MessageId,
  NodeId,
  ProjectId,
  RunAttemptId,
  RunId,
  type ProviderTurnId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OmpSettings } from "@t3tools/contracts/settings";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ServerConfig from "../../config.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type {
  ProviderAdapter,
  ProviderAdapterEvent,
  ProviderAdapterTurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import {
  makeOmpAdapterV2,
  type OmpAdapterV2Options,
} from "../../orchestration-v2/Adapters/OmpAdapterV2.ts";
import type { EventNdjsonLogger } from "@t3tools/provider-core/server/ProviderEventLoggers";
import type { OmpTarget } from "../omp/OmpTarget.ts";

const decodeSettings = Schema.decodeEffect(OmpSettings);

/** Real native OMP conversation ownership for isolated transport and CLI fixtures. */
export const nativeOmpSession = Effect.fnUntraced(function* (input: {
  readonly root: string;
  readonly adapter?: ProviderAdapter["Service"];
  readonly eventQueueByteLimit?: number;
  readonly eventQueueItemLimit?: number;
  readonly cwd?: string;
  readonly stateDir: string;
  readonly attachmentsDir: string;
  readonly target: OmpTarget;
  readonly instanceId: ProviderInstanceId;
  readonly threadId: ThreadId;
  readonly binaryPath: string;
  readonly homePath?: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly modelSelection: ModelSelection;
  readonly resumeProviderThread?: OrchestrationV2ProviderThread;
  readonly nativeEventLogger?: EventNdjsonLogger;
  readonly continuations?: OmpAdapterV2Options["continuations"];
  readonly makeProcess: OmpAdapterV2Options["makeProcess"];
}) {
  const consumerScope = yield* Effect.scope;
  const scope = yield* Scope.make();
  yield* Effect.addFinalizer((exit) => Scope.close(scope, exit));
  return yield* Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const allocator = yield* IdAllocator.IdAllocatorV2;
    const adapter =
      input.adapter ??
      (yield* makeOmpAdapterV2({
        ...(input.eventQueueByteLimit === undefined
          ? {}
          : { eventQueueByteLimit: input.eventQueueByteLimit }),
        ...(input.eventQueueItemLimit === undefined
          ? {}
          : { eventQueueItemLimit: input.eventQueueItemLimit }),
        target: input.target,
        instanceId: input.instanceId,
        settings: yield* decodeSettings({
          binaryPath: input.binaryPath,
          ...(input.homePath ? { homePath: input.homePath } : {}),
        }),
        ...(input.homePath ? { homePath: input.homePath } : {}),
        environment: input.environment,
        fileSystem: yield* FileSystem.FileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
        idAllocator: allocator,
        serverConfig: {
          ...config,
          cwd: input.cwd ?? input.root,
          stateDir: input.stateDir,
          attachmentsDir: input.attachmentsDir,
        },
        makeProcess: input.makeProcess,
        ...(input.nativeEventLogger ? { nativeEventLogger: input.nativeEventLogger } : {}),
        continuations: input.continuations ?? { offer: () => Effect.void },
      }));
    const policy = {
      cwd: input.cwd ?? input.root,
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
    };
    const runtime = yield* adapter.openSession({
      threadId: input.threadId,
      providerSessionId: yield* allocator.allocate.providerSession({
        providerInstanceId: input.instanceId,
        threadId: input.threadId,
      }),
      modelSelection: input.modelSelection,
      runtimePolicy: policy,
    });
    let consumerStarted = false;
    if (runtime.eventConsumer) {
      const consumer = runtime.eventConsumer;
      yield* consumer.retain;
      yield* Scope.addFinalizer(
        consumerScope,
        Scope.close(scope, Exit.void).pipe(
          // A started stream owns its own EOF/cancel finalizer in its reader
          // scope; only an unpublished fixture reader needs this fallback.
          Effect.andThen(Effect.suspend(() => (consumerStarted ? Effect.void : consumer.dispose))),
        ),
      );
    }
    const providerThread = yield* input.resumeProviderThread
      ? runtime.resumeThread({
          threadId: input.threadId,
          providerThread: input.resumeProviderThread,
        })
      : runtime.ensureThread({
          threadId: input.threadId,
          modelSelection: input.modelSelection,
          runtimePolicy: policy,
        });
    const now = yield* DateTime.now;
    const appThread: OrchestrationV2AppThread = {
      id: input.threadId,
      projectId: ProjectId.make("native-omp-fixture"),
      title: "Native OMP fixture",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: input.instanceId,
      modelSelection: input.modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: input.threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };
    let ordinal = 0;
    let activeTurnId: ProviderTurnId | undefined;
    let latestProviderThread = providerThread;
    const events = Stream.unwrap(
      Effect.sync(() => {
        consumerStarted = true;
        return runtime.events;
      }),
    ).pipe(
      Stream.tap((event) =>
        Effect.sync(() => {
          if (event.type === "provider_thread.updated") latestProviderThread = event.providerThread;
          if (event.type === "provider_turn.updated" && event.providerTurn.status === "running")
            activeTurnId = event.providerTurn.id;
          if (event.type === "turn.terminal" && event.providerTurnId === activeTurnId)
            activeTurnId = undefined;
        }),
      ),
    );
    const start = (
      message: Partial<ProviderAdapterTurnInput["message"]> & { readonly text: string },
      modelSelection: ModelSelection = input.modelSelection,
    ) =>
      Effect.suspend(() => {
        ordinal++;
        return runtime.startTurn({
          appThread,
          threadId: input.threadId,
          providerThread,
          modelSelection,
          runtimePolicy: policy,
          runId: RunId.make(`${input.threadId}-run-${ordinal}`),
          attemptId: RunAttemptId.make(`${input.threadId}-attempt-${ordinal}`),
          runOrdinal: ordinal,
          providerTurnOrdinal: ordinal,
          rootNodeId: NodeId.make(`${input.threadId}-node-${ordinal}`),
          message: {
            messageId: MessageId.make(`${input.threadId}-message-${ordinal}`),
            attachments: [],
            createdBy: "user",
            creationSource: "web",
            ...message,
          },
        });
      });
    const interrupt = Effect.suspend(() =>
      activeTurnId === undefined
        ? Effect.void
        : runtime.interruptTurn({ providerThread, providerTurnId: activeTurnId }),
    );
    return {
      adapter,
      runtime,
      providerThread,
      latestProviderThread: () => latestProviderThread,
      events,
      start,
      interrupt,
      close: Scope.close(scope, Exit.void),
    };
  }).pipe(
    Effect.provideService(Scope.Scope, scope),
    Effect.provide(
      Layer.mergeAll(
        IdAllocator.layer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom)),
        ServerConfig.layerTest(input.root, input.root),
      ),
    ),
    Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
  );
});

/** Subscribe before start; join the terminal consumer before watching the next native turn. */
export const watchNativeOmpTextTurn = Effect.fnUntraced(function* <E>(
  events: Stream.Stream<ProviderAdapterEvent, E>,
) {
  const terminal = yield* Deferred.make<string, Error>();
  const messages = new Map<string, string>();
  const fail = (detail: string) => Deferred.fail(terminal, new Error(detail));
  const consumer = yield* events.pipe(
    Stream.takeUntil(
      (event) =>
        event.type === "turn.terminal" ||
        (event.type === "provider_session.updated" &&
          (event.providerSession.status === "error" || event.providerSession.status === "stopped")),
    ),
    Stream.runForEach((event) => {
      if (event.type === "message.updated" && event.message.role === "assistant")
        messages.set(event.message.id, event.message.text);
      if (event.type === "turn.terminal")
        return event.status === "completed"
          ? Deferred.succeed(terminal, [...messages.values()].join(""))
          : fail(
              `Native turn ${event.status}: ${event.failure?.message ?? "no successful answer"}`,
            );
      if (
        event.type === "provider_session.updated" &&
        (event.providerSession.status === "error" || event.providerSession.status === "stopped")
      )
        return fail(`Native session ${event.providerSession.status}.`);
      return Effect.void;
    }),
    Effect.andThen(() => fail("Native stream ended before a successful turn.")),
    Effect.catchCause(() => fail("Native stream failed before a successful turn.")),
    Effect.forkScoped,
  );
  return Fiber.join(consumer).pipe(Effect.andThen(Deferred.await(terminal)));
});
