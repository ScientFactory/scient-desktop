import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { DroidSettings } from "@t3tools/contracts/settings";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as EffectAcpErrors from "effect-acp/errors";
import {
  applyDroidModelAndEffort,
  droidReplacedDefaultNotice,
  droidRequestFailureDetail,
  confirmDroidAutonomy,
  findSelectDroidConfigOption,
  makeDroidCredentialRedactor,
  resolveDroidAutonomyModeId,
  resolveDroidCliBinaryPath,
  validateDroidReasoningState,
  type DroidAcpRuntime,
  type DroidAcpRuntimeFactory,
} from "../../provider/acp/DroidAcpSupport.ts";
import {
  droidSubagentActivity,
  makeDroidSubagentTracker,
  observeDroidSubagentToolCall,
} from "../../provider/droid/DroidSubagents.ts";
import type { DroidControlClientFactory } from "../../provider/droid/DroidControl.ts";
import { rewindDroidSession } from "../../provider/droid/DroidRewind.ts";
import { droidTurnEndReason, droidTurnFailure } from "../../provider/droid/DroidTurnFailure.ts";
import { makeDroidToolPresentation } from "./DroidToolPresentation.ts";
import {
  DroidSteerDeferred,
  makeAcpDroidSteerSupervision,
  makeDroidSteerSafety,
} from "./DroidSteerSafety.ts";

import { scientAcpApplicationBridge } from "./ScientAcpApplicationBridge.ts";
import { acpPermissionDisposition } from "@t3tools/provider-acp/server/clientPolicy";
import { isDroidAuthenticationRequiredError } from "../../provider/DroidProvider.ts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { buildScientAwareness } from "../../provider/ScientAwareness.ts";
import {
  AcpProviderCapabilities,
  makeAcpAdapter,
  type AcpAdapterFlavor,
  type AcpAdapterOptions,
} from "@t3tools/provider-acp/server/adapter";

export interface DroidAdapterV2Options extends Omit<AcpAdapterOptions, "flavor"> {
  readonly settings: DroidSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly sensitiveEnvironmentValues: ReadonlyArray<string>;
  readonly makeRuntime: DroidAcpRuntimeFactory;
  readonly childProcessSpawner: Parameters<DroidAcpRuntimeFactory>[0]["childProcessSpawner"];
  readonly onAuthenticationRejected: (message: string) => Effect.Effect<void>;
  readonly makeControlClient?: DroidControlClientFactory;
}
const DEFAULT_IDLE_MILLIS = 600_000;
const TASK_IDLE_MILLIS = 3_600_000;
const ANNOUNCED_WAIT_MARGIN_MILLIS = 60_000;

interface DroidPromptWatch {
  readonly tasks: ReturnType<typeof makeDroidSubagentTracker>;
  deadline: number;
  decisions: number;
}
function idleCap(watch: DroidPromptWatch, idleMillis: number): number {
  const activity = droidSubagentActivity(watch.tasks);
  const cap =
    activity.open > 0 || activity.announcedWaitMillis === "unbounded"
      ? TASK_IDLE_MILLIS
      : idleMillis;
  return typeof activity.announcedWaitMillis === "number"
    ? Math.max(cap, activity.announcedWaitMillis + ANNOUNCED_WAIT_MARGIN_MILLIS)
    : cap;
}
function idleMessage(watch: DroidPromptWatch, idleMillis: number): string {
  const millis = idleCap(watch, idleMillis);
  const window =
    millis % 60_000 === 0
      ? `${millis / 60_000}m`
      : millis % 1_000 === 0
        ? `${millis / 1_000}s`
        : `${millis}ms`;
  const activity = droidSubagentActivity(watch.tasks);
  const suffix =
    activity.open > 0
      ? ` while executing ${activity.open} subagent task(s)`
      : activity.announcedWaitMillis !== undefined
        ? " while waiting for a sub-agent"
        : "";
  return `Droid turn exceeded the idle timeout (${window})${suffix}.`;
}
const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);
const isAcpProcessExitedError = Schema.is(EffectAcpErrors.AcpProcessExitedError);
const droidAutonomyModeFor = (policy: ProviderAdapterRuntimePolicy) =>
  policy.interactionMode === "plan"
    ? "spec"
    : resolveDroidAutonomyModeId(
        policy.approvalPolicy === undefined && policy.sandboxPolicy === undefined
          ? policy.runtimeMode
          : "approval-required",
      );

export const makeDroidAdapterV2 = Effect.fn("makeDroidAdapterV2")(function (
  options: DroidAdapterV2Options,
) {
  const runtimes = new WeakMap<object, DroidAcpRuntime>();
  const reportedRetirements = new WeakSet<object>();
  const effortNotices = new WeakMap<
    object,
    {
      pending?: string | undefined;
      notified?: string | undefined;
      emit: (notice: { id: string; message: string }) => Effect.Effect<void>;
    }
  >();
  const redact = makeDroidCredentialRedactor({
    environment: options.environment,
    sensitiveValues: options.sensitiveEnvironmentValues,
  });
  const flavor: AcpAdapterFlavor = {
    driver: ProviderDriverKind.make("droid"),
    runtimeHarness: "Droid",
    capabilities: {
      ...AcpProviderCapabilities,
      sessions: {
        ...AcpProviderCapabilities.sessions,
        supportsModelSwitchInSession: true,
        supportsRuntimeModeSwitchInSession: true,
      },
      tools: { ...AcpProviderCapabilities.tools, supportsMcpTools: true },
      subagents: {
        ...AcpProviderCapabilities.subagents,
        supportsSubagents: true,
        emitsSubagentLifecycle: true,
      },
    },
    normalizeSessionUpdate: (notification) => {
      const update = notification.update;
      if (
        (update.sessionUpdate === "agent_message_chunk" ||
          update.sessionUpdate === "agent_thought_chunk") &&
        update.content.type === "text"
      )
        return {
          ...notification,
          update: { ...update, content: { ...update.content, text: redact(update.content.text) } },
        };
      return notification;
    },
    createToolPresentation: (turnInput) => makeDroidToolPresentation(turnInput),
    // Droid keeps working after a background sub-agent ends past its turn, and marks no end
    // to that work. Quiet spans inside it reached 12 s while the model thought or wrote a call.
    enablePostSettleContinuation: true,
    continuationSilence: (lastOutput) =>
      lastOutput?.sessionUpdate === "agent_message_chunk" ? "20 seconds" : "40 seconds",
    allowOnceForSessionApproval: true,
    supportsImagePrompts: true,
    modelSupportsImages: (runtime, selection) =>
      runtimes.get(runtime)?.getImageSupport?.(selection.model),
    modelContextWindow: (runtime, selection) =>
      runtimes.get(runtime)?.getContextWindow?.(selection.model),
    supportsCompaction: true,
    // Droid 1.2.0 advertises session/fork; forks stay on the qualified portable path.
    nativeSessionFork: false,
    rewindSession: (input) =>
      rewindDroidSession(
        {
          binaryPath: resolveDroidCliBinaryPath(options.settings.binaryPath),
          environment: options.environment,
        },
        input,
        options.makeControlClient,
      ),
    beforeRuntimeReuse: Effect.fn("DroidAdapterV2.beforeRuntimeReuse")(function* (runtime) {
      const droid = runtimes.get(runtime);
      if (droid?.checkConfiguration)
        yield* droid
          .checkConfiguration()
          .pipe(
            Effect.catch((error) =>
              droid.isConfigurationRetired?.() ? Effect.void : Effect.fail(error),
            ),
          );
      if (droid?.isConfigurationRetired?.() && !reportedRetirements.has(droid)) {
        reportedRetirements.add(droid);
        return yield* new EffectAcpErrors.AcpRequestError({
          code: -32602,
          errorMessage:
            "Custom models changed, so Droid restarted this conversation and your message was not sent. Send it again.",
        });
      }
    }),
    isRuntimeCurrent: (runtime) => {
      const droid = runtimes.get(runtime);
      return (
        (droid?.isConfigurationCurrent?.() ?? true) && droid?.requestLimitBreach?.() === undefined
      );
    },
    outputTruncationMessage: (runtime) => runtimes.get(runtime)?.requestLimitBreach?.()?.message,
    application: {
      ...scientAcpApplicationBridge,
      droidSteering: {
        enabled: true,
        makeSafety: makeDroidSteerSafety,
        makeSupervision: makeAcpDroidSteerSupervision,
        deferredError: () => new DroidSteerDeferred(),
      },
    },
    // SCIENT-FORK:START — settled interrupt carryover preserves native subagents.
    preserveRuntimeOnSettledInterrupt: true,
    // SCIENT-FORK:END
    terminalizeRunOwnedItemsOnFailure: true,
    terminateRuntimeProcessGroupOnInterrupt: true,
    applyRuntimePolicy: (runtime, policy) =>
      confirmDroidAutonomy(runtime, droidAutonomyModeFor(policy)),
    permissionDisposition: (policy, request) =>
      request.toolCall.title?.trim() === "Approve Spec" ||
      (typeof request.toolCall.rawInput === "object" &&
        request.toolCall.rawInput !== null &&
        "plan" in request.toolCall.rawInput &&
        typeof request.toolCall.rawInput.plan === "string" &&
        request.toolCall.kind === "other")
        ? "ask"
        : acpPermissionDisposition(policy, request),
    makeRuntime: Effect.fn("DroidAdapterV2.makeRuntime")(function* (input) {
      const platform = yield* HostProcess.Platform;
      const runtime = yield* options.makeRuntime({
        ...input,
        droidSettings: options.settings,
        systemPrompt: input.scientAwareness ?? buildScientAwareness(),
        environment: { ...options.environment, ...input.processEnvironment },
        childProcessSpawner: options.childProcessSpawner,
        ownDetachedProcessGroup: true,
        ownDescendantProcessGroups: platform === "linux",
        processGroupPlatform: platform,
      });
      const configuredIdle = Number(options.environment.SCIENT_DROID_TURN_IDLE_TIMEOUT_MS);
      const idleMillis =
        Number.isFinite(configuredIdle) && configuredIdle > 0
          ? configuredIdle
          : DEFAULT_IDLE_MILLIS;
      const tickMillis = Math.min(15_000, Math.max(25, Math.floor(idleMillis / 4)));
      // The token belongs to this runtime's exact prompt, never a global session timer.
      let currentWatch: DroidPromptWatch | undefined;
      let nativeSessionId: string | undefined;
      const activity = Effect.gen(function* () {
        const watch = currentWatch;
        if (watch === undefined) return;
        const now = yield* Clock.currentTimeMillis;
        if (currentWatch === watch) watch.deadline = now + idleCap(watch, idleMillis);
      });
      const duringDecision = <A, E, R>(
        sessionId: string | undefined,
        effect: Effect.Effect<A, E, R>,
      ) =>
        Effect.suspend(() => {
          const watch =
            sessionId !== undefined && sessionId === nativeSessionId ? currentWatch : undefined;
          if (watch === undefined) return effect;
          watch.decisions += 1;
          return effect.pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                watch.decisions -= 1;
                if (currentWatch === watch) yield* activity;
              }),
            ),
          );
        });
      const wrapped: DroidAcpRuntime = {
        ...runtime,
        getEvents: () =>
          runtime.getEvents().pipe(
            Stream.tap((event) =>
              Effect.gen(function* () {
                if (event._tag === "EventStreamBarrier" || event._tag === "ConnectionTerminated")
                  return;
                const watch = currentWatch;
                if (watch === undefined) return;
                if (event._tag === "ToolCallUpdated")
                  observeDroidSubagentToolCall(watch.tasks, event.toolCall, undefined);
                yield* activity;
              }),
            ),
          ),
        handleRequestPermission: (handler) =>
          runtime.handleRequestPermission((request, context) =>
            duringDecision(
              request.sessionId,
              Effect.suspend(() => handler(request, context)),
            ),
          ),
        handleElicitation: (handler) =>
          runtime.handleElicitation((request, context) =>
            duringDecision(
              nativeSessionId,
              Effect.suspend(() => handler(request, context)),
            ),
          ),
        start: () =>
          runtime.start().pipe(
            Effect.tap((started) =>
              Effect.sync(() => {
                nativeSessionId = started.sessionId;
              }),
            ),
            Effect.tapError((error) =>
              isDroidAuthenticationRequiredError(error)
                ? options.onAuthenticationRejected("Droid reported that authentication is required")
                : Effect.void,
            ),
          ),
        prompt: (request, dispatch) => {
          let executingModel: string | undefined;
          return Effect.gen(function* () {
            if (runtime.checkConfiguration) yield* runtime.checkConfiguration();
            yield* validateDroidReasoningState(runtime);
            const model = findSelectDroidConfigOption(yield* runtime.getConfigOptions, {
              category: "model",
              id: "model",
            })?.currentValue;
            executingModel = typeof model === "string" ? model : undefined;
            if (
              typeof model === "string" &&
              runtime.getImageSupport?.(model) === false &&
              request.prompt.some((block) => block.type === "image")
            )
              return yield* new EffectAcpErrors.AcpRequestError({
                code: -32602,
                errorMessage: "The selected Droid model does not support image prompts.",
              });
            const watch: DroidPromptWatch = {
              tasks: makeDroidSubagentTracker(),
              decisions: 0,
              deadline: (yield* Clock.currentTimeMillis) + idleMillis,
            };
            currentWatch = watch;
            const result = yield* Effect.scoped(
              Effect.gen(function* () {
                if (runtime.upstreamRetrying)
                  yield* runtime.upstreamRetrying.pipe(
                    Effect.flatMap(
                      (status) =>
                        input.onProviderNotice?.({
                          id: "droid-upstream-retry",
                          message: `The model endpoint answered HTTP ${status}${status === 429 ? " (rate limited)" : ""}. Droid is retrying it, which can take a few minutes.`,
                        }) ?? Effect.void,
                    ),
                    Effect.forkScoped,
                  );
                const outcome = yield* Effect.raceFirst(
                  runtime
                    .prompt(request, {
                      ...dispatch,
                      onSend: (dispatch?.onSend ?? Effect.void).pipe(
                        Effect.andThen(
                          Effect.suspend(() => {
                            const notice = effortNotices.get(wrapped);
                            const message = notice?.pending;
                            if (
                              notice === undefined ||
                              message === undefined ||
                              message === notice.notified
                            )
                              return Effect.void;
                            notice.pending = undefined;
                            notice.notified = message;
                            return notice.emit({ id: "droid-effort", message });
                          }),
                        ),
                      ),
                    })
                    .pipe(
                      Effect.map((response) => ({
                        _tag: "Completed" as const,
                        response,
                      })),
                    ),
                  Effect.gen(function* () {
                    while (true) {
                      yield* Effect.sleep(tickMillis);
                      if (currentWatch !== watch) return yield* Effect.never;
                      const now = yield* Clock.currentTimeMillis;
                      if (watch.decisions > 0) {
                        watch.deadline = now + idleCap(watch, idleMillis);
                        continue;
                      }
                      if (now >= watch.deadline)
                        return { _tag: "Idle" as const, message: idleMessage(watch, idleMillis) };
                    }
                  }),
                );
                if (outcome._tag === "Completed") return outcome.response;
                // The race retires the exact prompt first. Flush cancellation, then
                // terminate its owned native process group; sibling instances are untouched.
                return yield* Effect.uninterruptible(
                  Effect.gen(function* () {
                    yield* runtime.cancelAndAwaitPrompt("2 seconds");
                    if (runtime.terminateProcessGroup)
                      yield* runtime.terminateProcessGroup.pipe(Effect.ignoreCause({ log: true }));
                    return yield* new EffectAcpErrors.AcpRequestError({
                      code: -32603,
                      errorMessage: outcome.message,
                    });
                  }),
                );
              }),
            ).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  if (currentWatch === watch) {
                    currentWatch = undefined;
                  }
                }),
              ),
            );
            if (result.stopReason === "refusal")
              return yield* new EffectAcpErrors.AcpRequestError({
                code: -32603,
                errorMessage: "Droid ended the turn because its agent reported an error.",
              });
            if (runtime.isConfigurationRetired?.()) {
              reportedRetirements.add(runtime);
              yield* (
                input.onProviderNotice?.({
                  id: "droid-configuration-retired",
                  message:
                    "Stopped because a custom model's key was replaced or a model was removed or changed in Custom models. Send a message to continue.",
                }) ?? Effect.void
              );
              return { stopReason: "cancelled" as const };
            }
            if (runtime.requestLimitBreach?.() !== undefined && runtime.terminateProcessGroup)
              yield* runtime.terminateProcessGroup.pipe(Effect.ignoreCause({ log: true }));
            return result;
          }).pipe(
            Effect.catchCause((cause) => {
              if (runtime.isConfigurationRetired?.() && !isAcpRequestError(Cause.squash(cause))) {
                reportedRetirements.add(runtime);
                return (
                  input.onProviderNotice?.({
                    id: "droid-configuration-retired",
                    message:
                      "Stopped because a custom model's key was replaced or a model was removed or changed in Custom models. Send a message to continue.",
                  }) ?? Effect.void
                ).pipe(Effect.as({ stopReason: "cancelled" as const }));
              }
              return Effect.failCause(cause);
            }),
            Effect.mapError((error) => {
              if (isAcpRequestError(error)) {
                const reason = droidTurnEndReason(error.data);
                return new EffectAcpErrors.AcpRequestError({
                  ...error,
                  errorMessage: redact(error.errorMessage),
                  data:
                    typeof error.data === "string"
                      ? redact(error.data)
                      : reason === undefined
                        ? undefined
                        : { reason },
                  cause: undefined,
                });
              }
              if (isAcpProcessExitedError(error))
                return new EffectAcpErrors.AcpProcessExitedError({
                  ...error,
                  ...(error.stderr === undefined ? {} : { stderr: redact(error.stderr) }),
                  cause: undefined,
                });
              return error;
            }),
            Effect.tapError((error) =>
              Effect.gen(function* () {
                const model = executingModel;
                const detail = isAcpRequestError(error)
                  ? droidRequestFailureDetail(error)
                  : error.message;
                if (
                  typeof model === "string" &&
                  model.trim() &&
                  !model.startsWith("custom:") &&
                  (/^401\b/.test(detail) || /\bauthentication required\b/i.test(detail))
                )
                  yield* options.onAuthenticationRejected(redact(detail));
              }),
            ),
          );
        },
      };
      runtimes.set(wrapped, runtime);
      effortNotices.set(wrapped, { emit: input.onProviderNotice ?? (() => Effect.void) });
      return wrapped;
    }),
    beforeTurnStart: Effect.fn("DroidAdapterV2.beforeTurnStart")(
      function* (runtime, policy, turnInput) {
        // SCIENT-FORK:START — Stop can win while native settings are preparing.
        if (turnInput.shouldStartProviderTurn && !(yield* turnInput.shouldStartProviderTurn())) {
          return yield* new EffectAcpErrors.AcpRequestError({
            code: -32602,
            errorMessage: "The owning Scient attempt no longer admits this Droid turn.",
          });
        }
        // SCIENT-FORK:END
        const droid = runtimes.get(runtime);
        if (droid?.checkConfiguration) yield* droid.checkConfiguration();
        yield* confirmDroidAutonomy(runtime, droidAutonomyModeFor(policy));
        if (droid?.beginRunBudget) yield* droid.beginRunBudget(turnInput.threadId, turnInput.runId);
        else if (droid?.beginTurn) yield* droid.beginTurn;
      },
    ),
    applyModelSelection: Effect.fn("DroidAdapterV2.applyModelSelection")(function* ({
      runtime,
      modelSelection,
    }) {
      const droid = runtimes.get(runtime) ?? runtime;
      const requestedModel = modelSelection.model === "default" ? undefined : modelSelection.model;
      const requestedEffort = getModelSelectionStringOptionValue(modelSelection, "reasoningEffort");
      const currentModel = findSelectDroidConfigOption(yield* runtime.getConfigOptions, {
        category: "model",
        id: "model",
      })?.currentValue;
      if (
        requestedEffort === undefined &&
        (requestedModel === undefined || requestedModel === currentModel)
      ) {
        // An omitted choice on the same model preserves the conversation's
        // native effort; only a new model gets its saved default.
        yield* validateDroidReasoningState(droid);
      } else {
        const replaced = yield* applyDroidModelAndEffort({
          runtime: droid,
          requestedModel,
          requestedEffort,
        });
        const notice = effortNotices.get(runtime);
        if (notice) notice.pending = replaced && droidReplacedDefaultNotice(replaced);
      }
      const model = findSelectDroidConfigOption(yield* runtime.getConfigOptions, {
        category: "model",
        id: "model",
      })?.currentValue;
      return typeof model === "string" ? model : undefined;
    }),
    promptFailure: (cause) =>
      isAcpRequestError(cause)
        ? droidTurnFailure({
            reason: droidTurnEndReason(cause.data),
            detail: redact(droidRequestFailureDetail(cause) || cause.message),
            now: DateTime.nowUnsafe(),
          })
        : makeProviderFailure({ cause, message: redact(String(cause)), class: "provider_error" }),
  };
  return makeAcpAdapter({ ...options, flavor });
});
