import { Quiescence } from "@t3tools/shared/Quiescence";
import {
  MessageId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  ThreadId,
  type NodeId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { withMessageSenderNote } from "@t3tools/contracts/orchestrationV2";
import type * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

// SCIENT-FORK:START — a steer's Scient skill scope follows current settings and native skills.
import { ProviderTurnAnalytics } from "../telemetry/ProviderUsageAnalytics.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  currentDisabledSkills,
  nativeSkillNamesFor,
  prepareScientV2SkillScopeForSteer,
  validateScientV2SteerInput,
} from "../scient/skills/ScientV2SkillTurn.ts";
// SCIENT-FORK:END
import { ScientSkillSessionPlanner } from "../scient/skills/ScientSkillSession.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { ServerConfig } from "../config.ts";
import {
  ImmediateStartInterrupts,
  makePendingStartInterruptResolver,
  type ResolvePendingStartInterrupt,
} from "./scient-fork/PendingStartInterrupt.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as EventSink from "./EventSink.ts";
import { isLaunchCompletion, withMessageReferences } from "./NotificationMailbox.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

const INTERRUPT_CONFIRMATION_TIMEOUT = "2 seconds";

export class ProviderTurnControlError extends Schema.TaggedError<ProviderTurnControlError>()(
  "ProviderTurnControlError",
  {
    threadId: ThreadId,
    operation: Schema.Literals(["interrupt", "restart", "steer"]),
    providerTurnId: ProviderTurnId,
    turnCompleted: Schema.optional(Schema.Boolean),
    steerDeclined: Schema.optional(Schema.Boolean),
    /** The provider never confirmed the stop; Force stop is the way out. */
    unresponsive: Schema.optional(Schema.Boolean),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isProviderTurnControlError = Schema.is(ProviderTurnControlError);

// SCIENT-FORK:START — pending-start interrupt lives in scient-fork.
export { ProviderRunInterruptError } from "./scient-fork/PendingStartInterrupt.ts";
// SCIENT-FORK:END

export interface ProviderTurnControlServiceV2Shape {
  // SCIENT-FORK:START — interrupt a run whose native start receipt is pending.
  readonly resolvePendingStartInterrupt: ResolvePendingStartInterrupt;
  // SCIENT-FORK:END
  readonly interrupt: (input: {
    readonly subagent?: {
      readonly id: NodeId;
      readonly nativeTaskId: string;
      readonly requestedAt?: DateTime.Utc;
    };
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly providerTurnId: ProviderTurnId;
  }) => Effect.Effect<
    // SCIENT-FORK: reports whether the adapter stopped the turn or its session was already gone.
    "adapter-stopped" | "session-absent" | void | ProviderAdapter.ProviderAdapterSubagentOutcome,
    ProviderTurnControlError
  >;
  readonly steer: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly providerTurnId: ProviderTurnId;
    readonly messageId: MessageId;
    readonly modelSelection?: ModelSelection;
  }) => Effect.Effect<void, ProviderTurnControlError>;
  /** Best effort: a turn that ended or moved sessions picks the selection up when it next starts. */
  readonly applyModelSelection: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<
    void,
    | ProjectionStore.ProjectionStoreV2Error
    | ProviderSessionManager.ProviderSessionManagerV2Error
    | ProviderAdapter.ProviderAdapterError
  >;
  /** Best effort: a provider thread that is no longer live picks the title up when its next turn starts. */
  readonly applyThreadTitle: (input: {
    readonly threadId: ThreadId;
    readonly title: string;
  }) => Effect.Effect<
    void,
    | ProjectionStore.ProjectionStoreV2Error
    | ProviderSessionManager.ProviderSessionManagerV2Error
    | ProviderAdapter.ProviderAdapterError
  >;
  readonly interruptAndAwaitTerminal: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly replacementProviderSessionId?: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly providerTurnId: ProviderTurnId;
    readonly interruptedAttemptId: RunAttemptId;
  }) => Effect.Effect<void, ProviderTurnControlError>;
}

export class ProviderTurnControlServiceV2 extends Context.Service<
  ProviderTurnControlServiceV2,
  ProviderTurnControlServiceV2Shape
>()("t3/orchestration-v2/ProviderTurnControlService/ProviderTurnControlServiceV2") {}

export const layer: Layer.Layer<
  ProviderTurnControlServiceV2,
  never,
  | EventSink.EventSinkV2
  | ServerConfig
  | FileSystem.FileSystem
  | McpAppModelContext.McpAppModelContext
  | ProjectionStore.ProjectionStoreV2
  | ProviderSessionManager.ProviderSessionManagerV2
  | McpProviderSessions.McpProviderSessions
> = Layer.effect(
  ProviderTurnControlServiceV2,
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const skillPlanner = yield* ScientSkillSessionPlanner;
    // SCIENT-FORK:START — settings and native skill inventory for a steer's skill scope.
    const turnAnalytics = yield* ProviderTurnAnalytics;
    const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
    const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    // SCIENT-FORK:END
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const serverConfig = yield* ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const mcpAppModelContext = yield* McpAppModelContext.McpAppModelContext;

    /** The turn is over for a steer: it completed, or Stop interrupted it. */
    const steerMissedTurn = Effect.fn("ProviderTurnControlService.steerMissedTurn")(function* (
      threadId: ThreadId,
      { run, providerTurn }: ProjectionStore.ProjectionProviderControlContext,
    ) {
      if (providerTurn?.status === "completed") return true;
      if (providerTurn?.status !== "interrupted" || run === undefined) return false;
      return yield* projections.hasRunInterruptRequest(threadId, run.id);
    });

    const load = Effect.fn("ProviderTurnControlService.load")(function* (input: {
      readonly threadId: ThreadId;
      readonly providerSessionId: ProviderSessionId;
      readonly replacementProviderSessionId?: ProviderSessionId;
      readonly providerThreadId: ProviderThreadId;
      readonly providerTurnId: ProviderTurnId;
      readonly operation: "interrupt" | "restart" | "steer";
      readonly messageId?: MessageId;
    }) {
      const context = yield* projections.getProviderControlContext(input.threadId, input);
      const { providerThread, providerTurn } = context;
      const targetsRecordedSession = providerThread?.providerSessionId === input.providerSessionId;
      const targetsCommittedReplacement =
        input.operation === "restart" &&
        input.replacementProviderSessionId !== undefined &&
        providerThread?.providerSessionId === input.replacementProviderSessionId;
      if (
        providerThread === undefined ||
        providerTurn === undefined ||
        (!targetsRecordedSession && !targetsCommittedReplacement) ||
        providerTurn.providerThreadId !== providerThread.id
      ) {
        return yield* new ProviderTurnControlError({
          threadId: input.threadId,
          operation: input.operation,
          providerTurnId: input.providerTurnId,
          cause: "The recorded provider execution target is no longer valid.",
        });
      }
      // A restart-session command commits the replacement binding before its
      // process-bound effect runs. The old live runtime must still receive
      // the interrupt, but only when the projection matches the exact
      // replacement captured by that same durable effect.
      const interruptProviderThread = targetsRecordedSession
        ? providerThread
        : { ...providerThread, providerSessionId: input.providerSessionId };
      const continuingRun =
        input.operation === "steer" &&
        context.run?.status === "running" &&
        context.run.activeAttemptId === providerTurn.runAttemptId;
      if (providerTurn.status !== "running" && !continuingRun) {
        if (input.operation === "steer") {
          return yield* new ProviderTurnControlError({
            threadId: input.threadId,
            operation: "steer",
            providerTurnId: input.providerTurnId,
            turnCompleted: yield* steerMissedTurn(input.threadId, context),
            cause: "The provider turn ended before the steering message was delivered.",
          });
        }
        return {
          context,
          providerThread: interruptProviderThread,
          providerTurn,
          session: Option.none(),
        };
      }
      const session = yield* sessions.get(input.providerSessionId);
      if (Option.isNone(session)) {
        // Interrupt/restart against a already-released session must not fail
        // the durable effect (and retry 5x). The turn may still look running
        // in projection until recovery/finalization; there is no live adapter
        // to interrupt.
        if (input.operation === "interrupt" || input.operation === "restart") {
          yield* Effect.logWarning(
            "Provider interrupt/restart found no live session; treating as already stopped",
            {
              threadId: input.threadId,
              operation: input.operation,
              providerSessionId: input.providerSessionId,
              providerTurnId: input.providerTurnId,
              providerTurnStatus: providerTurn.status,
            },
          );
          return {
            context,
            providerThread: interruptProviderThread,
            providerTurn,
            session: Option.none(),
          };
        }
        return yield* new ProviderTurnControlError({
          threadId: input.threadId,
          operation: input.operation,
          providerTurnId: input.providerTurnId,
          cause: `Provider session ${input.providerSessionId} is not active.`,
        });
      }
      return { context, providerThread: interruptProviderThread, providerTurn, session };
    });

    const quiescence = yield* Quiescence;

    const awaitSettled = Effect.fn("ProviderTurnControlService.awaitSettled")(function* (
      threadId: ThreadId,
      target: ProjectionStore.ProjectionProviderControlTarget,
    ) {
      const isSettled = projections
        .getProviderControlContext(threadId, target)
        .pipe(
          Effect.map(
            ({ providerTurn, attempt }) =>
              providerTurn?.status !== "running" && attempt?.status !== "running",
          ),
        );
      const afterSequence = yield* eventSink.latestSequence({ threadId });
      if (yield* isSettled) return;
      yield* quiescence.waiting(
        eventSink.stream({ threadId, afterSequence }).pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "provider-turn.updated" || event.type === "run-attempt.updated",
          ),
          Stream.mapEffect(() => isSettled),
          Stream.takeUntil((settled) => settled),
          Stream.runDrain,
        ),
      );
    });

    const interrupt: ProviderTurnControlServiceV2Shape["interrupt"] = Effect.fn(
      "ProviderTurnControlService.interrupt",
    )(
      function* (input) {
        const loaded = yield* load({ ...input, operation: "interrupt" });
        const session = Option.isSome(loaded.session)
          ? loaded.session
          : yield* sessions.get(input.providerSessionId);
        if (Option.isNone(session)) return "session-absent" as const;
        if (input.subagent !== undefined) {
          if (session.value.stopSubagent === undefined) {
            return yield* new ProviderTurnControlError({
              threadId: input.threadId,
              operation: "interrupt",
              providerTurnId: input.providerTurnId,
              cause: "The provider does not support stopping a native subagent.",
            });
          }
          return yield* session.value.stopSubagent({
            providerThread: loaded.providerThread,
            nativeTaskId: input.subagent.nativeTaskId,
            ...(input.subagent.requestedAt === undefined
              ? {}
              : { requestedAt: input.subagent.requestedAt }),
          });
        }
        // Settled turns still reach adapters, which alone know whether background work remains.
        // The orchestrator settles background work still shown by the projection afterward.
        yield* session.value
          .interruptTurn({
            providerThread: loaded.providerThread,
            providerTurnId: loaded.providerTurn.id,
            requestRuntimeRestart: true,
          })
          .pipe(
            Effect.catchTags({
              ProviderAdapterInterruptTimeoutError: (cause) =>
                Effect.fail(
                  new ProviderTurnControlError({
                    threadId: input.threadId,
                    operation: "interrupt",
                    providerTurnId: input.providerTurnId,
                    unresponsive: true,
                    cause,
                  }),
                ),
            }),
          );
        if (loaded.providerTurn.status === "running") {
          // Let native terminal ingestion finalize the attempt before the Stop follow-up repairs it.
          const { runAttemptId } = loaded.providerTurn;
          yield* awaitSettled(input.threadId, {
            providerThreadId: input.providerThreadId,
            providerTurnId: input.providerTurnId,
            ...(runAttemptId === null ? {} : { attemptId: runAttemptId }),
          }).pipe(Effect.timeoutOption("2 seconds"));
        }
        return "adapter-stopped" as const;
      },
      (effect, input) =>
        effect.pipe(
          Effect.mapError((cause) =>
            isProviderTurnControlError(cause)
              ? cause
              : new ProviderTurnControlError({
                  threadId: input.threadId,
                  operation: "interrupt",
                  providerTurnId: input.providerTurnId,
                  cause,
                }),
          ),
        ),
    );

    return ProviderTurnControlServiceV2.of({
      applyModelSelection: Effect.fn("ProviderTurnControlService.applyModelSelection")(
        function* (input) {
          const { providerThread, providerTurn } = yield* projections.getRunningTurnContext(
            input.threadId,
          );
          if (
            providerThread?.id !== input.providerThreadId ||
            providerThread.providerSessionId !== input.providerSessionId ||
            providerTurn === undefined
          ) {
            return;
          }
          const session = yield* sessions.get(input.providerSessionId);
          if (Option.isNone(session) || session.value.applyModelSelection === undefined) return;
          yield* session.value.applyModelSelection({
            providerThread,
            modelSelection: input.modelSelection,
          });
        },
      ),
      applyThreadTitle: Effect.fn("ProviderTurnControlService.applyThreadTitle")(function* (input) {
        const { thread, providerThreads } = yield* projections.getThreadRecords(input.threadId, [
          "providerThreads",
        ]);
        const providerThread = providerThreads.find(
          (candidate) => candidate.id === thread.activeProviderThreadId,
        );
        if (!providerThread?.providerSessionId) return;
        const session = yield* sessions.get(providerThread.providerSessionId);
        if (Option.isNone(session) || session.value.applyThreadTitle === undefined) return;
        yield* session.value.applyThreadTitle({ providerThread, title: input.title });
      }),
      interrupt,
      // SCIENT-FORK:START — interrupt a run whose native start receipt is pending.
      resolvePendingStartInterrupt: makePendingStartInterruptResolver({
        projections,
        immediate: yield* ImmediateStartInterrupts,
        awaitConfirmation: (threadId, target, response) =>
          awaitSettled(threadId, target).pipe(
            Effect.andThen(quiescence.waiting(response)),
            Effect.timeoutOption(INTERRUPT_CONFIRMATION_TIMEOUT),
          ),
      }),
      // SCIENT-FORK:END
      interruptAndAwaitTerminal: Effect.fn("ProviderTurnControlService.interruptAndAwaitTerminal")(
        function* (input) {
          const loaded = yield* load({ ...input, operation: "restart" });
          if (Option.isNone(loaded.session)) {
            // Without a live adapter, no terminal event can arrive; proceed to detach/start without polling.
            if (loaded.providerTurn.status === "running") {
              yield* Effect.logWarning(
                "Provider restart interrupt skipped; no live session for a still-projected running turn",
                {
                  threadId: input.threadId,
                  providerSessionId: input.providerSessionId,
                  providerTurnId: input.providerTurnId,
                },
              );
            }
            return;
          }

          yield* loaded.session.value.interruptTurn({
            providerThread: loaded.providerThread,
            providerTurnId: loaded.providerTurn.id,
          });

          const settled = yield* awaitSettled(input.threadId, {
            providerThreadId: input.providerThreadId,
            providerTurnId: input.providerTurnId,
            attemptId: input.interruptedAttemptId,
          }).pipe(Effect.timeoutOption(INTERRUPT_CONFIRMATION_TIMEOUT));
          if (Option.isSome(settled)) return;
          return yield* new ProviderTurnControlError({
            threadId: input.threadId,
            operation: "restart",
            providerTurnId: input.providerTurnId,
            cause: `Provider turn ${input.providerTurnId} did not terminalize before restart.`,
          });
        },
        (effect, input) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isProviderTurnControlError(cause)
                ? cause
                : new ProviderTurnControlError({
                    threadId: input.threadId,
                    operation: "restart",
                    providerTurnId: input.providerTurnId,
                    cause,
                  }),
            ),
          ),
      ),
      steer: Effect.fn("ProviderTurnControlService.steer")(
        function* (input) {
          const context = yield* projections.getProviderControlContext(input.threadId, input);
          const ownership = context.message?.delegatedCompletion;
          if (ownership !== undefined) {
            const projection = yield* projections.getThreadRecords(input.threadId, ["runs"], {
              runIds: [ownership.parentRunId],
            });
            const cohort = projection.runs.find(
              (run) => run.id === ownership.parentRunId,
            )?.delegatedCompletion;
            if (
              cohort?.disposition !== "open" ||
              cohort.delivery?.messageId !== input.messageId ||
              cohort.delivery.generation !== ownership.generation ||
              cohort.delivery.taskIds.length === 0
            )
              return;
          }
          const loaded = yield* load({ ...input, operation: "steer" });
          if (Option.isNone(loaded.session)) return;
          const { message: storedMessage, run } = loaded.context;
          if (storedMessage === undefined || run === undefined) {
            return yield* new ProviderTurnControlError({
              threadId: input.threadId,
              operation: "steer",
              providerTurnId: input.providerTurnId,
              cause: "The persisted steering message or target run is missing.",
            });
          }
          const message = withMessageReferences(storedMessage, loaded.session.value, false);
          // SCIENT-FORK:START — skill scope and current-input check before the recheck.
          const prepared = yield* prepareScientV2SkillScopeForSteer({
            threadId: input.threadId,
            session: loaded.session.value,
            message,
            disabledSkills: yield* currentDisabledSkills(
              serverSettings,
              projections.getThread(input.threadId),
            ),
            nativeSkillNames: yield* nativeSkillNamesFor(
              providerRegistry,
              run.providerInstanceId,
              loaded.session.value.providerSession.cwd,
            ),
            skillPlanner,
          }).pipe(Effect.provideService(McpProviderSessions.McpProviderSessions, mcpSessions));
          let text = prepared.text;
          let catalogDropped = false;
          yield* validateScientV2SteerInput({
            prepared,
            attachments: message.attachments,
            attachmentsDir: serverConfig.attachmentsDir,
            useFallback: (fallback) => {
              text = fallback;
              catalogDropped = true;
            },
          }).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
          // SCIENT-FORK:END
          const appContext = yield* McpAppModelContext.forProvider(
            mcpAppModelContext,
            input.threadId,
          );
          const current = yield* load({ ...input, operation: "steer" });
          if (
            Option.isNone(current.session) ||
            current.session.value !== loaded.session.value ||
            current.context.run?.id !== run.id ||
            current.context.run.activeAttemptId !== run.activeAttemptId ||
            current.providerTurn.runAttemptId !== loaded.providerTurn.runAttemptId ||
            current.context.attempt?.id !== loaded.context.attempt?.id
          )
            return yield* new ProviderTurnControlError({
              threadId: input.threadId,
              operation: "steer",
              providerTurnId: input.providerTurnId,
              cause: "The recorded steering execution changed during input preparation.",
            });
          if (ownership !== undefined) {
            const projection = yield* projections.getThreadRecords(input.threadId, ["runs"], {
              runIds: [ownership.parentRunId],
            });
            const cohort = projection.runs.find(
              (candidate) => candidate.id === ownership.parentRunId,
            )?.delegatedCompletion;
            if (
              cohort?.disposition !== "open" ||
              cohort.delivery?.messageId !== input.messageId ||
              cohort.delivery.generation !== ownership.generation ||
              cohort.delivery.taskIds.length === 0
            )
              return;
          }
          yield* prepared.publish;
          // SCIENT-FORK: a declined steer can leave this credential in use by the current run.
          if (prepared.discovery)
            turnAnalytics.observeSkills?.(run.id, prepared.discovery, "published");
          yield* current.session.value
            .steerTurn({
              threadId: input.threadId,
              runId: run.id,
              providerThread: loaded.providerThread,
              providerTurnId: loaded.providerTurn.id,
              ...(input.modelSelection === undefined
                ? {}
                : { modelSelection: input.modelSelection }),
              ...(appContext.length === 0 ? {} : { appContext }),
              ...(isLaunchCompletion(storedMessage) ? { requeuedIfUnread: true } : {}),
              message: {
                messageId: message.id,
                text: withMessageSenderNote(message, text),
                attachments: message.attachments,
                createdBy: message.createdBy,
                creationSource: message.creationSource,
                ...(message.delegatedCompletion === undefined
                  ? {}
                  : { delegatedCompletion: message.delegatedCompletion }),
                ...(message.scheduledTaskId === undefined
                  ? {}
                  : { scheduledTaskId: message.scheduledTaskId }),
                ...(message.senderThreadId === undefined
                  ? {}
                  : { senderThreadId: message.senderThreadId }),
              },
            })
            .pipe(
              Effect.catchTags({
                ProviderAdapterSteerDeclinedError: (cause) =>
                  Effect.fail(
                    new ProviderTurnControlError({
                      threadId: input.threadId,
                      operation: "steer",
                      providerTurnId: input.providerTurnId,
                      steerDeclined: true,
                      cause,
                    }),
                  ),
              }),
              Effect.catch((cause) =>
                Effect.gen(function* () {
                  if (isProviderTurnControlError(cause)) return yield* cause;
                  const current = yield* projections.getProviderControlContext(
                    input.threadId,
                    input,
                  );
                  return yield* new ProviderTurnControlError({
                    threadId: input.threadId,
                    operation: "steer",
                    providerTurnId: input.providerTurnId,
                    turnCompleted: yield* steerMissedTurn(input.threadId, current),
                    cause,
                  });
                }),
              ),
            );
          // SCIENT-FORK:START — only accepted steers count toward discovery.
          if (!catalogDropped) yield* prepared.recordCatalogDelivered;
          if (prepared.discovery)
            turnAnalytics.observeSkills?.(
              run.id,
              prepared.discovery,
              catalogDropped ? "dropped" : "delivered",
            );
          // SCIENT-FORK:END
        },
        (effect, input) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isProviderTurnControlError(cause)
                ? cause
                : new ProviderTurnControlError({
                    threadId: input.threadId,
                    operation: "steer",
                    providerTurnId: input.providerTurnId,
                    cause,
                  }),
            ),
          ),
      ),
    });
  }),
).pipe(Layer.provide(ImmediateStartInterrupts.layer)); // SCIENT-FORK
