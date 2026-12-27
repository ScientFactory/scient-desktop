// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { OmpRpcClient, OmpRpcNotification } from "effect-omp-rpc/client";
import { isOmpLiveFrame, type OmpLiveVoice } from "./OmpLiveVoice.ts";
import { ompLoopRuns } from "./OmpLoop.ts";
import type { OmpAwaitedJob, OmpRpcEvent, OmpRpcState } from "effect-omp-rpc/schema";
import { isRecord } from "effect-omp-rpc/schema";
import { encodeOmpModelSlug } from "./OmpModel.ts";
import { makeOmpAssistantContent, type OmpAssistantContentUpdate } from "./OmpAssistantContent.ts";
import { parseScientSubagent, type ScientSubagentObservation } from "./OmpScientSubagent.ts";

import {
  compileOmpCommandCatalog,
  emptyOmpCommandCatalog,
  type OmpCatalogCommand,
  type OmpCommandCatalog,
} from "./OmpCommandPolicy.ts";
import {
  initialOmpTurnState,
  reduceOmpTurn,
  type OmpTurnOutcome,
  type OmpTurnSignal,
  type OmpTurnState,
} from "./OmpTurnMachine.ts";
import type { OmpTarget } from "./OmpTarget.ts";
import { type OmpAskQuestion, ompAskQuestions } from "./OmpAsk.ts";
import { classifyOmpTurnOutcome, clipOmpErrorMessage } from "./OmpTurnOutcome.ts";

const OMP_DRAIN_RETRY_LIMIT = 20;
/**
 * How long an idle user turn waits for its own prompt_result (OMP 18.3.1+)
 * before its outcome is reported as uncertain. OMP reports every accepted
 * prompt, so this bounds only a prompt that never reports.
 */
const OMP_PROMPT_RESULT_WAIT_MILLIS = 60_000;
const OMP_INBOX_CAPACITY = 256;
/** Prompt ids of settled turns, so their late prompt_result cannot touch a newer turn. */
const OMP_SETTLED_PROMPT_MEMORY = 16;
/** Prompt outcome frames held while the open turn waits for its prompt id. */
const OMP_PENDING_OUTCOME_MEMORY = 16;
/** Background jobs kept for their late frames, running or settled; the longest quiet go first. */
const OMP_JOB_MEMORY = 256;
/** Calls that ended with an error, kept across turns for their cleanup's late updates. */
const OMP_FAILED_CALL_MEMORY = 256;

const ompDrainRetry = (attempt: number, busy: boolean): "confirm" | "retry" | "give-up" => {
  if (!busy) return "confirm";
  if (attempt >= OMP_DRAIN_RETRY_LIMIT) return "give-up";
  return "retry";
};

export interface OmpPendingQuestion {
  readonly method: "select" | "confirm" | "input" | "editor" | "ask";
  readonly allowedValues?: ReadonlyArray<string>;
  /** `ask` only: every question of the call. */
  readonly questions?: ReadonlyArray<OmpAskQuestion>;
}

export interface OmpQuestionOption {
  readonly label: string;
  readonly description: string;
  readonly value: string;
}

export type OmpSessionUpdate =
  | OmpAssistantContentUpdate
  | { readonly type: "turn-started"; readonly turnId: string }
  | {
      readonly type: "turn-outcome";
      readonly outcome: OmpTurnOutcome;
      /** The failure text of a failed turn: non-empty, at most 512 characters. */
      readonly detail?: string;
      /** `"length"` on a truncated completion; `"error"` or `"abort"` on a model failure. */
      readonly stopReason?: "length" | "error" | "abort";
      /** A failure the user has to act on, such as a spending cap or a usage limit. */
      readonly failureClass?: "usage_limit";
      /** ISO time at which the provider said the usage limit resets. */
      readonly resetAt?: string;
      /** Why the turn failed or stayed unconfirmed, for analytics: a provider cause or a host one. */
      readonly failureCode?: string;
      /** The provider's HTTP status, when the failure came from a request. */
      readonly httpStatus?: number;
      readonly requestId?: string;
      /**
       * `command`: the prompt command itself was rejected, which the sender
       * already reports. `process`/`unconfirmed`: why the outcome is unknown.
       */
      readonly source?: "process" | "unconfirmed" | "command";
    }
  | { readonly type: "assistant-started"; readonly messageId: string }
  | {
      readonly type: "tool";
      readonly phase: "started" | "updated" | "completed";
      readonly toolCallId: string;
      readonly name: string;
      readonly status: "inProgress" | "completed" | "failed";
      readonly input?: unknown;
      readonly detail?: string;
      readonly data?: unknown;
    }
  | {
      readonly type: "subagent";
      readonly id: string;
      readonly title: string;
      readonly status: "inProgress" | "completed" | "failed" | "stopped";
      readonly detail?: string;
      readonly prompt?: string;
      readonly progress?: string;
      readonly result?: string;
      readonly model?: string;
      readonly presentation?: ScientSubagentObservation["presentation"];
      /** Where OMP saves this subagent's own conversation. */
      readonly sessionFile?: string;
    }
  | { readonly type: "command-output"; readonly delta: string }
  | {
      readonly type: "question";
      readonly id: string;
      readonly method: OmpPendingQuestion["method"];
      readonly title: string;
      readonly message: string;
      readonly options: ReadonlyArray<OmpQuestionOption>;
      readonly questions?: ReadonlyArray<OmpAskQuestion>;
      readonly allowCustomAnswer?: boolean;
      readonly initialAnswer?: string;
      readonly timeout?: number;
    }
  | { readonly type: "question-resolved"; readonly id: string }
  | { readonly type: "questions-cleared"; readonly ids: ReadonlyArray<string> }
  | {
      readonly type: "open-url";
      readonly url: string;
      readonly launchUrl?: string;
      readonly instructions?: string;
    }
  // SCIENT-FORK: preserve native observations for shared desktop items.
  | { readonly type: "observation"; readonly event: OmpRpcEvent }
  | { readonly type: "compaction-started" }
  /** A compaction that began ended without a result. */
  | { readonly type: "compaction-stopped"; readonly skippedReason?: string }
  | { readonly type: "compacted"; readonly result?: unknown }
  /**
   * OMP 18.3+: nothing live, queued or running in the background can wake the
   * session again, so no subagent it started is still running.
   */
  | { readonly type: "session-settled" }
  | {
      readonly type: "background-work";
      readonly pending: boolean;
      /** The jobs whose results start the next turn; absent from older Scient Agents and from prompt results. */
      readonly jobs?: ReadonlyArray<OmpAwaitedJob>;
    }
  /** OMP injected a finished background job's result into the open turn's run. */
  | { readonly type: "background-result"; readonly id: string; readonly detail?: string }
  | { readonly type: "model-changed"; readonly model?: string; readonly thinkingLevel?: string }
  | { readonly type: "warning"; readonly message: string }
  | { readonly type: "error"; readonly message: string }
  | {
      readonly type: "process-exited";
      /** Set when the client ended the process over a protocol violation. */
      readonly cause?: "protocol";
    }
  | { readonly type: "session-info"; readonly sessionFile?: string; readonly sessionId?: string };

interface InboxItem {
  readonly type:
    | "begin"
    | "accepted"
    | "withdraw"
    | "command-failed"
    | "retry-drain"
    | "process-exit"
    | "event";
  readonly turnId?: string;
  readonly done?: Deferred.Deferred<void>;
  readonly admission?: Deferred.Deferred<{ readonly turnId: string; readonly steering: boolean }>;
  // SCIENT-FORK: a begin that waits, opened its turn, or was cancelled before it could.
  progress?: "waiting" | "opened" | "cancelled";
  readonly withdrawn?: Deferred.Deferred<boolean>;
  readonly requestId?: string;
  readonly agentInvoked?: boolean;
  readonly mode?: "prompt" | "steer";
  readonly notification?: OmpRpcNotification;
}

export interface OmpSessionRuntime {
  readonly catalog: () => OmpCommandCatalog;
  readonly replaceCatalog: (commands: ReadonlyArray<OmpCatalogCommand>) => void;
  readonly lookupQuestion: (id: string) => OmpPendingQuestion | undefined;
  readonly removeQuestion: (id: string) => void;
  /**
   * Atomically joins a live continuation or starts a new user turn. Interrupting it leaves no
   * turn open.
   */
  readonly begin: (
    turnId: string,
  ) => Effect.Effect<{ readonly turnId: string; readonly steering: boolean }>;
  readonly accepted: (
    requestId: string,
    agentInvoked?: boolean,
    mode?: "prompt" | "steer",
    turnId?: string,
  ) => Effect.Effect<void>;
  /**
   * SCIENT-FORK: closes a turn whose prompt is never sent, without an outcome. False when
   * background work joined it: the turn then ends with that work.
   */
  readonly withdraw: (turnId: string) => Effect.Effect<boolean>;
  /** The open turn's prompt command was rejected before OMP accepted it. */
  readonly commandFailed: (turnId?: string) => Effect.Effect<void>;
  readonly requestProcessExit: () => Effect.Effect<void>;
  /** Fence autonomous wake-ups before abort; the returned receipt waits for this turn to settle. */
  readonly pause: Effect.Effect<{
    readonly betweenTurns: boolean;
    readonly settled: Effect.Effect<void>;
  }>;
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const rawText = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

const clip = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.length > 240 ? `${trimmed.slice(0, 240)}…` : trimmed;
};

const detailText = (value: unknown): string | undefined => {
  if (typeof value === "string") return clip(value);
  if (!isRecord(value)) return undefined;
  const direct = text(value.text) ?? text(value.message) ?? text(value.output);
  if (direct) return clip(direct);
  if (typeof value.content === "string") return clip(value.content);
  if (Array.isArray(value.content)) {
    const content = value.content.flatMap((part) => {
      if (!isRecord(part) || typeof part.text !== "string") return [];
      return [part.text];
    });
    if (content.length > 0) return clip(content.join(""));
  }
  return undefined;
};

const messageText = (message: unknown): string | undefined => {
  if (!isRecord(message)) return undefined;
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return undefined;
  const parts = message.content.flatMap((part) => {
    if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string") return [];
    return [part.text];
  });
  return parts.length > 0 ? parts.join("") : undefined;
};

const messageRole = (message: unknown): string | undefined => {
  if (!isRecord(message)) return undefined;
  return text(message.role)?.toLowerCase();
};

const isAssistantMessage = (message: unknown): boolean => messageRole(message) === "assistant";

/** OMP's `customType` for a finished background job's result injected into a run. */
const OMP_ASYNC_RESULT_MESSAGE_TYPE = "async-result";

const isBackgroundResultMessage = (message: unknown): boolean =>
  isRecord(message) &&
  messageRole(message) === "custom" &&
  message.customType === OMP_ASYNC_RESULT_MESSAGE_TYPE;

const subagentPayload = (event: OmpRpcEvent): Record<string, unknown> | undefined =>
  isRecord(event.payload) ? event.payload : undefined;

const subagentStatus = (event: OmpRpcEvent): "inProgress" | "completed" | "failed" | "stopped" => {
  const payload = subagentPayload(event);
  const progress = payload && isRecord(payload.progress) ? payload.progress : undefined;
  const status = text(payload?.status ?? progress?.status ?? event.status)?.toLowerCase();
  const phase = text(payload?.phase ?? progress?.phase ?? event.phase)?.toLowerCase();
  if (status === "error" || status === "failed" || phase === "error" || phase === "failed") {
    return "failed";
  }
  if (
    status === "aborted" ||
    status === "cancelled" ||
    status === "canceled" ||
    phase === "aborted" ||
    phase === "cancelled" ||
    phase === "canceled"
  ) {
    return "stopped";
  }
  if (
    status === "completed" ||
    status === "done" ||
    phase === "end" ||
    phase === "completed" ||
    phase === "done"
  ) {
    return "completed";
  }
  return "inProgress";
};

const subagentId = (event: OmpRpcEvent): string | undefined => {
  const payload = subagentPayload(event);
  const progress = payload && isRecord(payload.progress) ? payload.progress : undefined;
  const id =
    rawText(payload?.id) ?? rawText(progress?.id) ?? rawText(event.subagentId) ?? rawText(event.id);
  // Persisted native refs trim values; reject IDs that would change identity.
  return id !== undefined && id.trim() === id ? id : undefined;
};

const subagentTitle = (event: OmpRpcEvent): string | undefined => {
  const payload = subagentPayload(event);
  const progress = payload && isRecord(payload.progress) ? payload.progress : undefined;
  return (
    text(payload?.description) ??
    text(payload?.task) ??
    text(progress?.description) ??
    text(event.title)
  );
};

const subagentDetail = (event: OmpRpcEvent): string | undefined => {
  const payload = subagentPayload(event);
  const progress = payload && isRecord(payload.progress) ? payload.progress : undefined;
  return text(payload?.message) ?? text(progress?.message) ?? text(event.message);
};

const matchesAssistantReference = (
  reference: { readonly responseId: string | undefined; readonly timestamp: number | undefined },
  message: Record<string, unknown>,
): boolean => {
  const responseId = text(message.responseId);
  return reference.responseId !== undefined && responseId !== undefined
    ? reference.responseId === responseId
    : reference.timestamp !== undefined && reference.timestamp === message.timestamp;
};

const eventTypeLabel = (type: string): string => {
  const trimmed = type.trim().slice(0, 64);
  return /^[A-Za-z0-9_.:-]{1,64}$/u.test(trimmed) ? trimmed : "unrecognized";
};

const toolFailed = (event: OmpRpcEvent): boolean =>
  event.isError === true || event.status === "error" || event.status === "failed";

/** The background job a tool result reports (`details.async`). */
const backgroundJob = (result: unknown): Record<string, unknown> | undefined =>
  isRecord(result) && isRecord(result.details) && isRecord(result.details.async)
    ? result.details.async
    : undefined;

/** The state of that job: running, completed, failed or cancelled. */
const backgroundJobState = (result: unknown): string | undefined =>
  text(backgroundJob(result)?.state);

const backgroundJobId = (result: unknown): string | undefined => text(backgroundJob(result)?.jobId);

/** A background job's last frame: it completed, failed or was cancelled. */
const settlesBackgroundJob = (result: unknown): boolean => {
  const state = backgroundJobState(result);
  return state === "completed" || state === "failed" || state === "cancelled";
};

/** Drops the oldest entries of an insertion-ordered set or map beyond `limit`. */
const dropOldest = (entries: Set<string> | Map<string, unknown>, limit: number) => {
  for (const key of entries.keys()) {
    if (entries.size <= limit) break;
    entries.delete(key);
  }
};

const commandRecords = (value: unknown): ReadonlyArray<OmpCatalogCommand> | undefined => {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.name !== "string") return [];
    return [
      {
        name: entry.name,
        ...(typeof entry.source === "string" ? { source: entry.source } : {}),
        ...(typeof entry.description === "string" ? { description: entry.description } : {}),
        ...(Array.isArray(entry.aliases)
          ? { aliases: entry.aliases.filter((alias): alias is string => typeof alias === "string") }
          : {}),
      },
    ];
  });
};

const turnIsOpen = (state: OmpTurnState): boolean =>
  state.phase === "accepted" || state.phase === "running" || state.phase === "draining";

const ignoredLifecycleEvents = new Set([
  "turn_start",
  "turn_end",
  "retry_fallback_applied",
  "retry_fallback_succeeded",
  "config_update",
  "config_warnings_changed",
  "advisor_cost_changed",
  "advisor_yielded",
  "ttsr_triggered",
  "todo_reminder",
  "todo_auto_clear",
  "notice",
  "goal_updated",
  // Sent outside the event filter since Oh My Pi 19.8.14: a dictation capture's levels. Scient
  // starts none.
  "dictation_levels",
]);

interface TurnEvidence {
  stopReason?: string | undefined;
  errorMessage?: string | undefined;
  /** An assistant message_end of this turn was seen; agent_end.messages is only a fallback. */
  assistantEnded?: boolean;
  promptStatus?: string | undefined;
  promptError?: string | undefined;
  promptErrorCode?: string | undefined;
  promptHttpStatus?: number | undefined;
  promptResetAt?: number | undefined;
  promptErrorKinds?: ReadonlyArray<string> | undefined;
  retryExhausted?: boolean;
  retryFinalError?: string | undefined;
}

const lastAssistantMessage = (messages: unknown): Record<string, unknown> | undefined => {
  if (!Array.isArray(messages)) return undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message: unknown = messages[index];
    if (isRecord(message) && isAssistantMessage(message)) return message;
  }
  return undefined;
};

/**
 * A failed model request fails its item. The adapter's Stop owner overrides
 * content status when the abort was requested by the user.
 */
const assistantItemStatus = (message: unknown): "completed" | "failed" => {
  if (!isRecord(message)) return "completed";
  const stopReason = text(message.stopReason);
  return stopReason === "error" || stopReason === "aborted" ? "failed" : "completed";
};

export const makeOmpSessionRuntime = Effect.fn("makeOmpSessionRuntime")(function* (input: {
  readonly target: OmpTarget;
  readonly client: OmpRpcClient;
  /** Unique to this runtime, including after a session restart. */
  readonly continuationIdPrefix: string;
  readonly scope: Scope.Scope;
  readonly onUpdate: (update: OmpSessionUpdate) => Effect.Effect<void, never, never>;
  /**
   * Observes every raw Oh My Pi notification before it is interpreted. Used by
   * the shared native provider event log; failures must never affect the turn.
   */
  readonly onNativeNotification?: (notification: OmpRpcNotification) => Effect.Effect<void>;
  /** Takes the agent's `live_*` frames before the inbox, so a call never waits behind a turn. */
  readonly liveVoice?: Pick<OmpLiveVoice, "onFrame" | "onProcessEnded">;
}): Effect.fn.Return<OmpSessionRuntime, never, Scope.Scope> {
  const inbox = yield* Queue.bounded<InboxItem>(OMP_INBOX_CAPACITY);
  /** Local commands waiting for the event queue, each with the drain marker that ends its wait. */
  const localAcceptances: Array<{ readonly item: InboxItem; readonly drain: number }> = [];
  let drainsRequested = 0;
  let drainsSeen = 0;
  let catalog = emptyOmpCommandCatalog();
  let turn = initialOmpTurnState;
  let activeTurnId: string | undefined;
  let paused = false;
  let pauseSettled: Deferred.Deferred<void> | undefined;
  let continuationSequence = 0;
  let autonomousTurn = false;
  let assistantMessageSequence = 0;
  let activeAssistantContent: ReturnType<typeof makeOmpAssistantContent> | undefined;
  let activeAssistantNativeId: string | undefined;
  let activeAssistantResponseId: string | undefined;
  let activeAssistantTimestamp: number | undefined;
  let latestCompletedAssistantReference:
    | {
        readonly responseId: string | undefined;
        readonly timestamp: number | undefined;
      }
    | undefined;
  const completedAssistantIds = new Set<string>();
  /** Tool calls the open turn reported, in a published frame or argument stream, by their tool. */
  const turnToolCalls = new Map<string, string>();
  /**
   * Attribute background frames by job/owning turn; reused call IDs without job IDs are ambiguous
   * while older jobs run. Settlement clears ambiguity, not late cancelled frames; age by recent
   * reports even if unsettled. Foreground failure cleanup can also arrive late without a job ID.
   */
  const backgroundJobs = new Map<
    string,
    { readonly toolCallId: string; readonly turnId: string | undefined; running: boolean }
  >();
  /** Jobs whose last frame came before their call returned, so its end does not revive them. */
  const settledJobIds = new Set<string>();
  /**
   * Show failed-call cleanup only under the same call/tool; different tools can reuse IDs.
   * Same-tool reuse is indistinguishable, so allow it. Settlement cannot clear this guard because
   * cleanup has no terminal signal.
   */
  const failedToolCallIds = new Set<string>();
  const rememberFailedCall = (toolCallId: string) => {
    failedToolCallIds.delete(toolCallId);
    failedToolCallIds.add(toolCallId);
    dropOldest(failedToolCallIds, OMP_FAILED_CALL_MEMORY);
  };
  /**
   * A settled session runs nothing: no job is running and no call awaits its
   * end. Its jobs are kept for their stray frames.
   */
  const sessionSettled = () => {
    for (const job of backgroundJobs.values()) job.running = false;
    settledJobIds.clear();
  };
  let assistantMessageSeen = false;
  let failureDetail: string | undefined;
  /** The prompt command itself failed; its sender reports that error. */
  let commandRejected = false;
  /** Evidence for the open turn's outcome; reset when a turn begins. */
  let evidence: TurnEvidence = {};
  /**
   * A later run of the open turn started after its prompt's own run ended, for example when a
   * background result woke the agent before the turn settled. prompt_result reports only the
   * prompt's own run: when the later run ends normally, the turn recovered and completes.
   */
  let promptSuperseded = false;
  const settledPromptIds: Array<string> = [];
  /**
   * prompt_result and AsyncCommandFailure frames that arrived while the open
   * turn did not yet know its prompt id (the prompt acknowledgement reaches
   * the runtime after OMP's first frames). Replayed once the id is known.
   */
  let pendingOutcomes: Array<OmpRpcNotification> = [];
  let drainRetries = 0;
  let drainRetryPending = false;
  let pendingDrainState: OmpRpcState | undefined;
  // SCIENT-FORK: the agent's loop is running, so an idle moment is the gap before its next repeat.
  let loopRunning = false;
  /**
   * OMP 18.3.1+ closes every accepted prompt with its own prompt_result, and
   * marks yields and settlement. Learned from the first such frame.
   */
  let reportsPromptResults = false;
  /** The open user turn's own prompt_result arrived, or none is owed. */
  let promptReported = false;
  /** When the idle turn began waiting for its prompt_result. */
  let promptWaitStartedAt: number | undefined;
  let eventSequence = 0;
  /** Agent runs are numbered at agent_start; OMP events carry no run id. */
  let runSequence = 0;
  let openRunId: number | undefined;
  // SCIENT-FORK: since OMP 18.21 a run paused on background work later ends with no loop of its own.
  let pausedRunId: number | undefined;
  /** A run still open when its turn settled; nothing it sends belongs to a turn. */
  let abandonedRunId: number | undefined;
  let protocolFailed = false;
  let retryObserved = false;
  const seenUnknownEvents = new Set<string>();
  const questions = new Map<string, OmpPendingQuestion>();
  const subagentStatuses = new Map<string, "inProgress" | "completed" | "failed" | "stopped">();
  const scientSubagents = new Map<string, ScientSubagentObservation>();
  const cancelledHostTools = new Set<string>();
  const cancelledHostUris = new Set<string>();
  // Late diagnostics must not offer a continuation after Stop settled the turn.
  // Their text is unredacted here, so only the fact is logged.
  const publish = (update: OmpSessionUpdate) =>
    update.type === "warning" && paused && !turnIsOpen(turn)
      ? Effect.logDebug("Dropped an agent warning that arrived after Stop")
      : input.onUpdate(update);
  /**
   * Events of an aborted run may still arrive after its turn settled, and
   * after the next turn began.
   */
  const staleRunOpen = () =>
    openRunId !== undefined && (openRunId === turn.staleRunId || openRunId === abandonedRunId);

  const clearQuestions = Effect.fn("OmpSessionRuntime.clearQuestions")(function* () {
    const ids = [...questions.keys()];
    questions.clear();
    if (ids.length > 0) yield* publish({ type: "questions-cleared", ids });
  });

  const publishContent = (updates: ReadonlyArray<OmpAssistantContentUpdate>) =>
    Effect.forEach(updates, publish, { discard: true });

  const finishAssistant = Effect.fn("OmpSessionRuntime.finishAssistant")(function* (
    status: "completed" | "failed" = "completed",
    message?: unknown,
  ) {
    if (!activeAssistantContent) return;
    yield* publishContent(activeAssistantContent.finish(status, message));
    if (activeAssistantNativeId) {
      completedAssistantIds.add(activeAssistantNativeId);
    }
    latestCompletedAssistantReference = {
      responseId: activeAssistantResponseId,
      timestamp: activeAssistantTimestamp,
    };
    activeAssistantContent = undefined;
    activeAssistantNativeId = undefined;
    activeAssistantResponseId = undefined;
    activeAssistantTimestamp = undefined;
  });

  const rememberSettledPrompt = (requestId: string | undefined) => {
    if (!requestId || settledPromptIds.includes(requestId)) return;
    settledPromptIds.push(requestId);
    if (settledPromptIds.length > OMP_SETTLED_PROMPT_MEMORY) settledPromptIds.shift();
  };

  /**
   * Who owns a prompt outcome frame. Only the id OMP returned for the open
   * turn's prompt decides that turn; an id-less frame belongs to the open
   * turn. While the turn's id is unknown the frame waits for it.
   */
  const routePromptOutcome = (id: string | undefined): "current" | "hold" | "drop" => {
    if (id !== undefined && settledPromptIds.includes(id)) return "drop";
    if (!turnIsOpen(turn) || autonomousTurn) return "drop";
    if (turn.requestId === undefined) return "hold";
    return id === undefined || id === turn.requestId ? "current" : "drop";
  };

  const holdPromptOutcome = (notification: OmpRpcNotification) => {
    pendingOutcomes.push(notification);
    if (pendingOutcomes.length > OMP_PENDING_OUTCOME_MEMORY) pendingOutcomes.shift();
  };

  /** The reported outcome: the machine decides when, the evidence decides what. */
  const turnOutcome = (
    outcome: OmpTurnOutcome,
    signal: OmpTurnSignal,
  ): Omit<Extract<OmpSessionUpdate, { type: "turn-outcome" }>, "type" | "requestId"> => {
    if (outcome === "local") return { outcome };
    if (outcome === "failed") {
      return {
        outcome,
        detail: clipOmpErrorMessage(input.target, failureDetail),
        ...(commandRejected
          ? { source: "command" as const, failureCode: "command_rejected" }
          : { failureCode: "prompt_command_failed" }),
      };
    }
    // After a later run, prompt_result describes only the prompt's own run, so the latest run's
    // ending decides. Only a later run that failed after a failed prompt keeps the prompt's
    // structured cause (a usage limit's reset time, for example).
    const laterRunFailed =
      evidence.stopReason === "error" ||
      evidence.stopReason === "aborted" ||
      evidence.retryExhausted === true;
    const runOnly = promptSuperseded && !(laterRunFailed && evidence.promptStatus === "error");
    const verdict = classifyOmpTurnOutcome(input.target, {
      settlement: outcome === "unknown" ? "unconfirmed" : "terminal",
      ...(runOnly
        ? {
            stopReason: evidence.stopReason,
            errorMessage: evidence.errorMessage,
            retryExhausted: evidence.retryExhausted,
            retryFinalError: evidence.retryFinalError,
          }
        : evidence),
    });
    if (verdict.outcome === "unknown") {
      return {
        outcome: "unknown",
        ...(signal.type === "process-exit"
          ? { source: "process" as const, failureCode: "process_exit" }
          : {
              source: "unconfirmed" as const,
              failureCode:
                signal.type === "unconfirmed" ? (signal.reason ?? "unconfirmed") : "unconfirmed",
            }),
      };
    }
    if (verdict.outcome === "failed") {
      return {
        outcome: "failed",
        detail: verdict.errorMessage,
        stopReason: verdict.stopReason,
        ...(verdict.failureClass ? { failureClass: verdict.failureClass } : {}),
        ...(verdict.resetAt ? { resetAt: verdict.resetAt } : {}),
        ...(verdict.failureCode ? { failureCode: verdict.failureCode } : {}),
        ...(verdict.httpStatus ? { httpStatus: verdict.httpStatus } : {}),
      };
    }
    if (verdict.outcome === "completed" && verdict.stopReason) {
      return { outcome: "completed", stopReason: verdict.stopReason };
    }
    return { outcome: verdict.outcome };
  };

  const settleTurn = Effect.fn("OmpSessionRuntime.settleTurn")(function* (
    outcome: OmpTurnOutcome,
    signal: OmpTurnSignal,
  ) {
    yield* finishAssistant(outcome === "failed" ? "failed" : "completed");
    yield* clearQuestions();
    const requestId = turn.requestId;
    rememberSettledPrompt(requestId);
    pendingOutcomes = [];
    abandonedRunId = openRunId;
    // Stop owns the terminal receipt until its RPC reply (including withdrawn input) is handled.
    if (!pauseSettled)
      yield* publish({
        type: "turn-outcome",
        ...turnOutcome(outcome, signal),
        ...(requestId ? { requestId } : {}),
      });
    activeTurnId = undefined;
    if (pauseSettled && outcome !== "unknown") yield* Deferred.succeed(pauseSettled, undefined);
  });

  const applySignal = Effect.fn("OmpSessionRuntime.applySignal")(function* (signal: OmpTurnSignal) {
    const transition = reduceOmpTurn(turn, signal);
    turn = transition.state;
    if (transition.outcome) yield* settleTurn(transition.outcome, signal);
  });

  const startTurn = Effect.fn("OmpSessionRuntime.startTurn")(function* (
    turnId: string,
    autonomous: boolean,
  ) {
    pauseSettled = undefined;
    activeTurnId = turnId;
    autonomousTurn = autonomous;
    assistantMessageSequence = 0;
    activeAssistantContent = undefined;
    activeAssistantNativeId = undefined;
    activeAssistantResponseId = undefined;
    activeAssistantTimestamp = undefined;
    latestCompletedAssistantReference = undefined;
    completedAssistantIds.clear();
    turnToolCalls.clear();
    assistantMessageSeen = false;
    drainRetries = 0;
    // A retry already scheduled stays the only one: it rechecks whichever
    // turn is draining when it fires.
    pendingDrainState = undefined;
    failureDetail = undefined;
    commandRejected = false;
    promptReported = false;
    promptWaitStartedAt = undefined;
    evidence = {};
    promptSuperseded = false;
    pendingOutcomes = [];
    // SCIENT-FORK: a paused run is unfinished too, so its final agent_end is stale here.
    const staleRunId = openRunId ?? pausedRunId;
    yield* applySignal({
      type: "begin",
      ...(staleRunId === undefined ? {} : { staleRunId }),
    });
    yield* publish({ type: "turn-started", turnId });
  });

  const sessionInfo = (sessionFile: string | undefined, sessionId: string | undefined) =>
    sessionFile || sessionId
      ? publish({
          type: "session-info",
          ...(sessionFile ? { sessionFile } : {}),
          ...(sessionId ? { sessionId } : {}),
        })
      : Effect.void;

  /**
   * OMP events have no run ID: background wakeups can race a new prompt. The prompt's own result
   * decides its turn; older versions without prompt_result can only wait for acknowledgement, never
   * infer completion from idle alone.
   */
  const awaitingOwnPrompt = () =>
    !autonomousTurn && (turn.requestId === undefined || (reportsPromptResults && !promptReported));

  const scheduleDrainRetry = Effect.gen(function* () {
    if (drainRetryPending) return;
    drainRetryPending = true;
    yield* Effect.sleep("250 millis").pipe(
      Effect.andThen(Queue.offer(inbox, { type: "retry-drain" })),
      Effect.forkIn(input.scope),
    );
  });

  const waitForPrompt = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    promptWaitStartedAt ??= now;
    if (now - promptWaitStartedAt >= OMP_PROMPT_RESULT_WAIT_MILLIS) {
      yield* publish({
        type: "warning",
        message: `${input.target.name} did not report the result of this message.`,
      });
      yield* applySignal({ type: "unconfirmed", reason: "prompt_result_timeout" });
      return;
    }
    yield* scheduleDrainRetry;
  });

  const finishIdleState = Effect.fn("OmpSessionRuntime.finishIdleState")(function* (
    state: OmpRpcState,
  ) {
    yield* sessionInfo(state.sessionFile, state.sessionId);
    if (state.isSettled !== undefined) reportsPromptResults = true;
    if (state.isSettled === true) sessionSettled();
    const pending = state.isSettled === undefined ? state.hasPendingAsyncWork : !state.isSettled;
    if (pending !== undefined)
      yield* publish({
        type: "background-work",
        pending,
        ...(state.awaitedJobs ? { jobs: state.awaitedJobs } : {}),
      });
    // An acknowledged prompt may never emit agent_start. Only count time
    // when OMP is idle and no extension is waiting for the user's answer.
    if (turn.phase === "accepted") {
      if (state.isStreaming === true || state.isCompacting === true || questions.size > 0) {
        promptWaitStartedAt = undefined;
        yield* scheduleDrainRetry;
      } else {
        yield* waitForPrompt;
      }
      return;
    }
    // SCIENT-FORK:START - a running loop sends its prompt again after this idle moment, once its stop
    // command has run. The turn stays open: that turn, or the loop's end, arrives as an event.
    if (loopRunning && state.isSettled === false) {
      drainRetries = 0;
      return;
    }
    // SCIENT-FORK:END
    const decision = ompDrainRetry(
      drainRetries,
      state.isStreaming === true || state.isCompacting === true,
    );
    if (decision === "confirm") {
      drainRetries = 0;
      if (awaitingOwnPrompt()) {
        yield* waitForPrompt;
        return;
      }
      yield* applySignal({ type: "drain-idle" });
      return;
    }
    if (decision === "give-up") {
      yield* publish({
        type: "warning",
        message: `${input.target.name} stayed busy after the turn ended.`,
      });
      yield* applySignal({ type: "unconfirmed", reason: "drain_busy" });
      return;
    }
    if (drainRetryPending) return;
    drainRetries += 1;
    yield* scheduleDrainRetry;
  });

  const confirmIdle = Effect.gen(function* () {
    if (turn.phase !== "draining" && !(turn.phase === "accepted" && turn.requestId !== undefined)) {
      pendingDrainState = undefined;
      return;
    }
    if (pendingDrainState !== undefined) {
      const state = pendingDrainState;
      pendingDrainState = undefined;
      yield* finishIdleState(state);
      return;
    }
    if ((yield* Queue.size(inbox)) !== 0) return;
    const state = yield* input.client.getState().pipe(Effect.exit);
    if (state._tag === "Failure") {
      yield* publish({
        type: "warning",
        message: `${input.target.name} did not confirm the session was idle.`,
      });
      yield* applySignal({ type: "unconfirmed", reason: "idle_confirmation_failed" });
      return;
    }
    if ((yield* Queue.size(inbox)) !== 0) return;
    pendingDrainState = state.value;
    drainsRequested += 1;
    yield* input.client.flushEvents();
  });

  const ensureAssistant = Effect.fn("OmpSessionRuntime.ensureAssistant")(function* (
    nativeId?: string,
    message?: unknown,
  ) {
    if (activeAssistantContent) {
      activeAssistantNativeId ??= nativeId;
      if (isRecord(message)) {
        activeAssistantResponseId ??= text(message.responseId);
        if (typeof message.timestamp === "number") activeAssistantTimestamp ??= message.timestamp;
      }
      return activeAssistantContent;
    }
    const nextId = nativeId ?? `message-${++assistantMessageSequence}`;
    activeAssistantContent = makeOmpAssistantContent(nextId, message);
    activeAssistantNativeId = nativeId;
    activeAssistantResponseId = isRecord(message) ? text(message.responseId) : undefined;
    activeAssistantTimestamp =
      isRecord(message) && typeof message.timestamp === "number" ? message.timestamp : undefined;
    assistantMessageSeen = true;
    yield* publish({ type: "assistant-started", messageId: nextId });
    return activeAssistantContent;
  });

  const rejectHostTool = (id: string) =>
    cancelledHostTools.has(id)
      ? Effect.void
      : input.client
          .hostToolResult({
            id,
            isError: true,
            result: {
              content: [
                {
                  type: "text",
                  text: `Scient has not registered host tools for this ${input.target.name} session.`,
                },
              ],
            },
          })
          .pipe(Effect.ignore);

  const rejectHostUri = (id: string) =>
    cancelledHostUris.has(id)
      ? Effect.void
      : input.client
          .hostUriResult({
            id,
            isError: true,
            error: `Scient has not registered host URI schemes for this ${input.target.name} session.`,
          })
          .pipe(Effect.ignore);

  /**
   * A dialog opened by an aborted run has no turn to ask in. OMP's extension
   * waits for an answer, so it is cancelled (OMP resolves a cancelled dialog
   * to its default) rather than left pending or shown under the next turn.
   * Presentation-only requests from that run are dropped.
   */
  const cancelStaleQuestion = (event: OmpRpcEvent) => {
    const id = text(event.id);
    const method = text(event.method);
    const interactive =
      method === "select" || method === "confirm" || method === "input" || method === "editor";
    return id && interactive
      ? input.client.extensionUiResponse({ id, cancelled: true }).pipe(Effect.ignore)
      : Effect.void;
  };

  const publishQuestion = Effect.fn("OmpSessionRuntime.publishQuestion")(function* (
    event: OmpRpcEvent,
  ) {
    const id = text(event.id);
    const method = text(event.method);
    if (method === "cancel") {
      const target = text(event.targetId) ?? id;
      if (target && questions.delete(target))
        yield* publish({ type: "question-resolved", id: target });
      return;
    }
    if (method === "open_url") {
      const url = text(event.url);
      if (url) {
        const launchUrl = text(event.launchUrl);
        const instructions = text(event.instructions);
        yield* publish({
          type: "open-url",
          url,
          ...(launchUrl ? { launchUrl } : {}),
          ...(instructions ? { instructions } : {}),
        });
      }
      return;
    }
    if (method === "notify") {
      yield* publish({ type: "observation", event });
      return;
    }
    if (
      !id ||
      (method !== "select" &&
        method !== "confirm" &&
        method !== "input" &&
        method !== "editor" &&
        method !== "ask")
    ) {
      // Notification-style extension UI methods do not expect a response.
      // In particular, do not acknowledge setWidget/setTitle/open_url as if
      // they were interactive questions.
      return;
    }
    // After Stop no continuation will show an unowned question, so release the
    // extension's waiting promise. Otherwise the adapter buffers it as before.
    if (paused && !turnIsOpen(turn)) {
      yield* cancelStaleQuestion(event);
      return;
    }
    if (method === "ask") {
      const questionSet = ompAskQuestions(event.questions);
      // A malformed request must not leave the agent's tool waiting forever.
      if (questionSet.length === 0) {
        yield* input.client.extensionUiResponse({ id, cancelled: true });
        return;
      }
      questions.set(id, { method, questions: questionSet });
      yield* publish({
        type: "question",
        id,
        method,
        title: input.target.name,
        message: questionSet[0]!.question,
        options: [],
        questions: questionSet,
        ...(event.timeout === undefined ? {} : { timeout: event.timeout }),
      });
      return;
    }
    const options = Array.isArray(event.options)
      ? event.options.filter(
          (option): option is string => typeof option === "string" && option.length > 0,
        )
      : [];
    const details = Array.isArray(event.optionDetails) ? event.optionDetails : [];
    const questionOptions =
      method === "confirm"
        ? [
            { label: "Yes", description: "", value: "true" },
            { label: "No", description: "", value: "false" },
          ]
        : options.map((option, index) => ({
            label: option,
            description:
              isRecord(details[index]) && typeof details[index]?.description === "string"
                ? details[index].description
                : "",
            value: option,
          }));
    questions.set(id, {
      method,
      ...(method === "select" || method === "confirm"
        ? { allowedValues: questionOptions.map((option) => option.value) }
        : {}),
    });
    yield* publish({
      type: "question",
      id,
      method,
      title: text(event.title) ?? input.target.name,
      message: text(event.message) ?? text(event.placeholder) ?? "Choose a response.",
      options: questionOptions,
      allowCustomAnswer: method !== "select" && method !== "confirm",
      ...(method === "editor" && event.prefill !== undefined
        ? { initialAnswer: event.prefill }
        : {}),
      ...(event.timeout === undefined ? {} : { timeout: event.timeout }),
    });
  });

  const applyEvent = Effect.fnUntraced(function* (event: OmpRpcEvent) {
    eventSequence += 1;
    const sequence = eventSequence;
    if (event.type === "agent_start") {
      pendingDrainState = undefined;
      // A new run ends any wait for this turn's prompt_result; the next
      // drain starts its own bound.
      promptWaitStartedAt = undefined;
      // Only a fresh native run can wake a settled turn. Late message/tool
      // frames never manufacture turns. A turn whose outcome was uncertain
      // still leaves a live process whose background work can wake it; a
      // protocol failure ends the process instead.
      if (
        !turnIsOpen(turn) &&
        !paused &&
        !protocolFailed &&
        (turn.phase === "terminal" || turn.phase === "failed" || turn.phase === "unknown")
      ) {
        yield* startTurn(`${input.continuationIdPrefix}:${++continuationSequence}`, true);
      }
      const followUpRun = turnIsOpen(turn) && turn.phase === "draining";
      openRunId = ++runSequence;
      // SCIENT-FORK: a paused run that resumes starts a loop of its own.
      pausedRunId = undefined;
      yield* applySignal({ type: "agent-start", runId: openRunId });
      if (followUpRun && turn.runId === openRunId) {
        // Only this run's ending says whether the earlier run's failure was recovered from.
        promptSuperseded = true;
        evidence = {
          ...evidence,
          stopReason: undefined,
          errorMessage: undefined,
          assistantEnded: false,
          retryExhausted: false,
          retryFinalError: undefined,
        };
      }
      return;
    }
    if (event.type === "agent_end") {
      // SCIENT-FORK: the final agent_end of a paused run closes that run, not the next turn's.
      const runId = openRunId ?? pausedRunId;
      openRunId = undefined;
      // SCIENT-FORK: a non-terminal end leaves its run paused.
      pausedRunId = event.isTerminal === false ? runId : undefined;
      // The tail of an aborted run carries no output for the current turn.
      const stale = runId !== undefined && runId === turn.staleRunId;
      // Yield ends the visible response even when a background result can
      // wake another run. Older OMP versions only report isTerminal.
      if (event.yielded !== undefined) reportsPromptResults = true;
      const terminal = event.yielded ?? event.isTerminal !== false;
      const fallbackMessage =
        !stale && turnIsOpen(turn) ? lastAssistantMessage(event.messages) : undefined;
      // A run-end snapshot can repair its open envelope or recover a new
      // envelope after this turn's observed one in the ordered native transcript.
      // Identity and position establish ownership; wall-clock order does not.
      if (fallbackMessage) {
        const activeReference = {
          responseId: activeAssistantResponseId,
          timestamp: activeAssistantTimestamp,
        };
        const ownsSnapshot =
          activeAssistantContent && matchesAssistantReference(activeReference, fallbackMessage);
        const reference = activeAssistantContent
          ? activeReference
          : latestCompletedAssistantReference;
        const anchorIndex =
          reference && Array.isArray(event.messages)
            ? event.messages.findLastIndex(
                (message) =>
                  isAssistantMessage(message) &&
                  isRecord(message) &&
                  matchesAssistantReference(reference, message),
              )
            : -1;
        const newerSnapshot =
          anchorIndex >= 0 &&
          Array.isArray(event.messages) &&
          event.messages.lastIndexOf(fallbackMessage) > anchorIndex;
        if (ownsSnapshot || !assistantMessageSeen || newerSnapshot) {
          if (!ownsSnapshot && activeAssistantContent) yield* finishAssistant();
          yield* ensureAssistant(undefined, fallbackMessage);
          evidence.assistantEnded = true;
          evidence.stopReason = text(fallbackMessage.stopReason);
          evidence.errorMessage = text(fallbackMessage.errorMessage);
          yield* finishAssistant(assistantItemStatus(fallbackMessage), fallbackMessage);
        }
      }
      yield* applySignal({
        type: "agent-end",
        terminal,
        ...(runId === undefined ? {} : { runId }),
      });
      return;
    }
    if (event.type === "prompt_result") {
      const promptId = event.id;
      // A settled or abandoned prompt's late result (for example after an
      // acknowledged abort) must not be attributed to the next turn.
      const route = routePromptOutcome(promptId);
      if (route === "hold") holdPromptOutcome({ _tag: "Event", event });
      if (route !== "current") return;
      if (event.status !== undefined) {
        reportsPromptResults = true;
        promptReported = true;
      }
      if (event.sessionSettled !== undefined) {
        if (event.sessionSettled) sessionSettled();
        yield* publish({ type: "background-work", pending: !event.sessionSettled });
      }
      evidence.promptStatus = event.status;
      evidence.promptError = event.promptError?.message;
      evidence.promptErrorCode = event.promptError?.code;
      evidence.promptHttpStatus = event.promptError?.httpStatus;
      evidence.promptResetAt = event.promptError?.resetAt;
      evidence.promptErrorKinds = event.promptError?.kinds;
      if (typeof event.agentInvoked === "boolean") {
        yield* applySignal({
          type: "prompt-result",
          ...(promptId ? { requestId: promptId } : {}),
          agentInvoked: event.agentInvoked,
          ...(event.status !== undefined ? { reported: true } : {}),
        });
      }
      return;
    }
    if (
      event.type === "notice" ||
      event.type === "retry_fallback_applied" ||
      event.type === "cache_warming_end"
    ) {
      yield* publish({ type: "observation", event });
      return;
    }
    // SCIENT-FORK:START — Scient Agent's warming stopped: its confirmed cache times idle compaction.
    if (event.type === "cache_warming_stopped") {
      yield* publish({ type: "observation", event });
      return;
    }
    // SCIENT-FORK:END
    if (event.type === "auto_retry_start") {
      if (!turnIsOpen(turn) || staleRunOpen()) return;
      evidence.retryExhausted = false;
      evidence.retryFinalError = undefined;
      retryObserved = true;
      yield* publish({ type: "observation", event });
      return;
    }
    if (event.type === "auto_retry_end") {
      // A recovered retry reports success after the turn settled; nothing is
      // left to decide then.
      if (staleRunOpen() || (!retryObserved && !turnIsOpen(turn))) return;
      retryObserved = false;
      yield* publish({ type: "observation", event });
      if (event.success !== false || !turnIsOpen(turn)) return;
      evidence.retryExhausted = true;
      evidence.retryFinalError = text(event.finalError);
      return;
    }
    if (event.type === "model_changed" || event.type === "thinking_level_changed") {
      const state = yield* input.client.getState().pipe(Effect.exit);
      if (state._tag === "Failure") {
        yield* publish({
          type: "warning",
          message: `${input.target.name} changed model state but did not report a readable state.`,
        });
        return;
      }
      const model = state.value.model
        ? encodeOmpModelSlug(state.value.model.provider, state.value.model.id)
        : undefined;
      yield* publish({
        type: "model-changed",
        ...(model ? { model } : {}),
        ...(state.value.thinkingLevel ? { thinkingLevel: state.value.thinkingLevel } : {}),
      });
      return;
    }
    if (event.type === "auto_compaction_start" || event.type === "manual_compaction_start") {
      yield* publish({ type: "compaction-started" });
      return;
    }
    if (event.type === "manual_compaction_end") {
      // The compact command reports a failure; this closes the progress row and
      // says when "failed" only means there was nothing to do.
      if (event.result === undefined)
        yield* publish({
          type: "compaction-stopped",
          ...(event.skipped === true
            ? { skippedReason: clip(event.errorMessage) ?? "Nothing to compact." }
            : {}),
        });
      return;
    }
    if (event.type === "auto_compaction_end" || event.type === "compaction_end") {
      // A failed compaction reports errorMessage and must not read as
      // success; a skipped one changed nothing and reports nothing.
      const failure = clip(event.errorMessage);
      if (failure || event.aborted === true || event.skipped === true || event.willRetry === true)
        yield* publish({ type: "compaction-stopped" });
      if (failure) {
        yield* publish({
          type: "warning",
          message: `${input.target.name} compaction failed${event.willRetry === true ? " and will retry" : ""}: ${failure}`,
        });
      } else if (event.aborted === true) {
        yield* publish({
          type: "warning",
          message: `${input.target.name} compaction was aborted.`,
        });
      } else if (event.skipped === true) {
        return;
      } else if (event.willRetry === true) {
        yield* publish({
          type: "warning",
          message: `${input.target.name} compaction will retry.`,
        });
      } else {
        yield* publish({ type: "compacted", result: event.result });
      }
      return;
    }
    // Message frames outside an open turn (or from an aborted run) have no
    // owner; they are dropped without a warning.
    if (event.type === "message_start") {
      if (!turnIsOpen(turn) || staleRunOpen()) return;
      if (isAssistantMessage(event.message)) {
        const nativeId = text(event.messageId);
        if (nativeId && completedAssistantIds.has(nativeId)) return;
        if (nativeId && nativeId === activeAssistantNativeId) return;
        if (activeAssistantContent) yield* finishAssistant();
        yield* ensureAssistant(nativeId, event.message);
      }
      return;
    }
    if (event.type === "message_end") {
      if (!turnIsOpen(turn) || staleRunOpen()) return;
      if (isBackgroundResultMessage(event.message)) {
        // Marks where OMP resumed with a background job's result, since
        // that run can also carry the answer to a newer message.
        const detail = messageText(event.message);
        if (!detail) return;
        // Native deliveries include their job IDs in the content. Hash the complete
        // receipt before redaction: repeated frames reuse an item without merging jobs.
        const id = `background-result:${NodeCrypto.createHash("sha256").update(detail).digest("hex")}`;
        yield* publish({ type: "background-result", id, detail });
        return;
      }
      if (!isAssistantMessage(event.message)) return;
      const nativeId = text(event.messageId);
      if (
        nativeId &&
        (completedAssistantIds.has(nativeId) ||
          (activeAssistantNativeId !== undefined && nativeId !== activeAssistantNativeId))
      )
        return;
      const message = isRecord(event.message) ? event.message : {};
      evidence.assistantEnded = true;
      evidence.stopReason = text(message.stopReason);
      evidence.errorMessage = text(message.errorMessage);
      if (message.usage !== undefined) yield* publish({ type: "observation", event });
      yield* ensureAssistant(nativeId, message);
      yield* finishAssistant(assistantItemStatus(message), message);
      return;
    }
    if (event.type === "message_update") {
      if (
        !isAssistantMessage(event.message) ||
        !isRecord(event.assistantMessageEvent) ||
        !turnIsOpen(turn) ||
        staleRunOpen()
      )
        return;
      const update = event.assistantMessageEvent;
      const kind =
        update.type === "text_delta" || update.type === "text_end"
          ? "text"
          : update.type === "thinking_delta" || update.type === "thinking_end"
            ? "reasoning"
            : undefined;
      if (!kind) return;
      const nativeId = text(event.messageId);
      if (
        nativeId &&
        (completedAssistantIds.has(nativeId) ||
          (activeAssistantNativeId !== undefined && nativeId !== activeAssistantNativeId))
      )
        return;
      const content = yield* ensureAssistant(nativeId, event.message);
      const index =
        typeof update.contentIndex === "number" &&
        Number.isInteger(update.contentIndex) &&
        update.contentIndex >= 0
          ? update.contentIndex
          : 0;
      const updates =
        update.type === "text_delta" || update.type === "thinking_delta"
          ? content.delta(index, kind, typeof update.delta === "string" ? update.delta : "")
          : content.end(
              index,
              kind,
              typeof update.content === "string" ? update.content : undefined,
            );
      yield* publishContent(updates);
      return;
    }
    // A fresh agent_start gives autonomous runs a turn. Unowned frames
    // and the tail of an aborted run still cannot leak into another turn.
    if (event.type === "todo_auto_clear") {
      if (staleRunOpen()) return;
      yield* publish({ type: "observation", event });
      return;
    }
    if (event.type === "tool_stream_update") {
      if (!turnIsOpen(turn) || staleRunOpen()) return;
      const toolCallId = text(event.toolCallId);
      if (toolCallId) {
        const name = text(event.toolName) ?? "tool";
        // An argument stream is the open run's, and may come before the call's start.
        turnToolCalls.set(toolCallId, name);
        yield* publish({
          type: "tool",
          phase: "updated",
          toolCallId,
          name,
          status: "inProgress",
          data: event.update,
        });
      }
      return;
    }
    if (
      event.type === "tool_execution_start" ||
      event.type === "tool_execution_update" ||
      event.type === "tool_execution_end"
    ) {
      const name = text(event.toolName) ?? text(event.name) ?? "tool";
      const toolCallId = text(event.toolCallId) ?? text(event.id) ?? name;
      const published = turnIsOpen(turn) && !staleRunOpen();
      // Background jobs are tracked from every frame, published or not.
      if (event.type === "tool_execution_update") {
        const jobId = backgroundJobId(event.partialResult);
        const job = jobId === undefined ? undefined : backgroundJobs.get(jobId);
        if (jobId !== undefined && settlesBackgroundJob(event.partialResult)) {
          if (job) backgroundJobs.delete(jobId);
          else {
            settledJobIds.add(jobId);
            dropOldest(settledJobIds, OMP_JOB_MEMORY);
          }
        } else if (jobId !== undefined && job) {
          // A job that reports is still alive, so it outlasts the quiet ones.
          backgroundJobs.delete(jobId);
          backgroundJobs.set(jobId, job);
        }
        const ownCall = job
          ? job.turnId === activeTurnId
          : jobId !== undefined
            ? turnToolCalls.has(toolCallId)
            : (!failedToolCallIds.has(toolCallId) || turnToolCalls.get(toolCallId) === name) &&
              ![...backgroundJobs.values()].some(
                (other) =>
                  other.running && other.toolCallId === toolCallId && other.turnId !== activeTurnId,
              );
        if (!ownCall) return;
      } else if (event.type === "tool_execution_end") {
        if (toolFailed(event)) rememberFailedCall(toolCallId);
        const jobId = backgroundJobId(event.result);
        // The end consumes its job's early last frame, whatever state it reports.
        const settledEarly = jobId !== undefined && settledJobIds.delete(jobId);
        if (
          jobId !== undefined &&
          !settledEarly &&
          backgroundJobState(event.result) === "running"
        ) {
          backgroundJobs.delete(jobId);
          backgroundJobs.set(jobId, {
            toolCallId,
            turnId: published ? activeTurnId : undefined,
            running: true,
          });
          dropOldest(backgroundJobs, OMP_JOB_MEMORY);
        }
      }
      if (!published) return;
      turnToolCalls.set(toolCallId, name);
      const detail =
        detailText(event.partialResult) ?? detailText(event.result) ?? detailText(event.output);
      const failed = toolFailed(event);
      yield* publish({
        type: "tool",
        phase:
          event.type === "tool_execution_start"
            ? "started"
            : event.type === "tool_execution_update"
              ? "updated"
              : "completed",
        toolCallId,
        name,
        ...(event.args !== undefined || event.arguments !== undefined
          ? { input: event.args ?? event.arguments }
          : {}),
        status:
          event.type === "tool_execution_end" ? (failed ? "failed" : "completed") : "inProgress",
        ...(detail ? { detail } : {}),
        ...(event.result !== undefined || event.partialResult !== undefined
          ? { data: event.result ?? event.partialResult }
          : {}),
      });
      return;
    }
    // OMP task subagents can outlive their run and survive abort. Attribute late frames and
    // lifecycle closure to the spawning turn, including frames after turn settlement until
    // session_settled.
    if (event.type === "subagent_lifecycle" || event.type === "subagent_progress") {
      const id = subagentId(event);
      if (id === undefined) return;
      const status = subagentStatus(event);
      const previous = subagentStatuses.get(id);
      const terminal = previous !== undefined && previous !== "inProgress";
      if (terminal && (input.target.driverKind !== "scient" || status !== previous)) return;
      if (status !== previous) subagentStatuses.set(id, status);
      const sessionFile = rawText(subagentPayload(event)?.sessionFile);
      if (input.target.driverKind === "scient") {
        const observed = parseScientSubagent(event, status !== "inProgress");
        const prior = scientSubagents.get(id);
        const title = prior?.title ?? observed.title;
        const prompt = observed.prompt ?? prior?.prompt;
        const observation = {
          ...prior,
          ...observed,
          presentation:
            prior === undefined
              ? observed.presentation
              : {
                  ...prior.presentation,
                  ...observed.presentation,
                  ...(observed.presentation.usage === undefined
                    ? {}
                    : {
                        usage: {
                          ...prior.presentation.usage,
                          ...observed.presentation.usage,
                        },
                      }),
                },
          ...(title === undefined ? {} : { title }),
          ...(prompt === undefined ? {} : { prompt }),
        };
        // Terminal progress precedes lifecycle artifacts; unchanged repeats are still ignored.
        if (terminal && Equal.equals(prior, observation)) return;
        scientSubagents.set(id, observation);
        yield* publish({
          ...observation,
          type: "subagent",
          id,
          title: title ?? "Subagent",
          status,
          ...(sessionFile === undefined ? {} : { sessionFile }),
        });
      } else {
        const detail = subagentDetail(event);
        yield* publish({
          type: "subagent",
          id,
          title: subagentTitle(event) ?? "Subagent",
          status,
          ...(detail ? { detail } : {}),
          ...(sessionFile === undefined ? {} : { sessionFile }),
        });
      }
      return;
    }
    if (event.type === "subagent_event") return;
    if (event.type === "command_output") {
      if (!turnIsOpen(turn) || staleRunOpen()) return;
      const output = rawText(event.output) ?? rawText(event.text) ?? rawText(event.delta);
      if (output) yield* publish({ type: "command-output", delta: output });
      return;
    }
    if (event.type === "extension_ui_request") {
      // A cancel may still close a dialog that was already shown. Dialogs
      // outside any run (login flows, session start) are still shown.
      if (staleRunOpen() && text(event.method) !== "cancel") {
        yield* cancelStaleQuestion(event);
        return;
      }
      yield* publishQuestion(event);
      return;
    }
    if (event.type === "extension_error") {
      const error = clip(event.error);
      yield* publish({
        type: "warning",
        // A tool added after startup fails with its bare cause, such as a timeout.
        message:
          text(event.event) === "tool_registration"
            ? `${input.target.name} could not add a tool${error ? `: ${error}` : "."}`
            : (error ?? `${input.target.name} reported an extension error.`),
      });
      return;
    }
    if (event.type === "available_commands_update") {
      const commands = commandRecords(event.commands);
      if (commands) catalog = compileOmpCommandCatalog(commands);
      return;
    }
    if (event.type === "session_info_update") {
      yield* sessionInfo(text(event.sessionFile), text(event.sessionId));
      return;
    }
    if (event.type === "host_tool_cancel") {
      const target = text(event.targetId);
      if (target) cancelledHostTools.add(target);
      return;
    }
    if (event.type === "host_uri_cancel") {
      const target = text(event.targetId);
      if (target) cancelledHostUris.add(target);
      return;
    }
    if (event.type === "host_tool_call") {
      const id = text(event.id);
      if (id) yield* rejectHostTool(id);
      yield* publish({
        type: "warning",
        message: `Ignored ${input.target.nameWithArticle} host-tool call. Scient tools are not registered.`,
      });
      return;
    }
    if (event.type === "host_uri_request") {
      const id = text(event.id);
      if (id) yield* rejectHostUri(id);
      yield* publish({
        type: "warning",
        message: `Ignored ${input.target.nameWithArticle} host URI request. No host URI schemes are registered.`,
      });
      return;
    }
    if (event.type === "session_settled") {
      // This event is newer than any state buffered before the event drain.
      pendingDrainState = undefined;
      sessionSettled();
      yield* publish({ type: "session-settled" });
      return;
    }
    // SCIENT-FORK: the goal row, plan card and loop chip follow the agent's goal, proposed plan
    // and loop.
    if (
      event.type === "goal_updated" ||
      event.type === "plan_proposed" ||
      event.type === "plan_updated" ||
      event.type === "loop_updated"
    ) {
      if (event.type === "loop_updated") loopRunning = ompLoopRuns(event);
      yield* publish({ type: "observation", event });
      return;
    }
    if (ignoredLifecycleEvents.has(event.type)) return;
    if (seenUnknownEvents.has(event.type)) return;
    seenUnknownEvents.add(event.type);
    yield* publish({
      type: "warning",
      message: `Unrecognized ${input.target.name} event "${eventTypeLabel(event.type)}" at sequence ${sequence}.`,
    });
  });

  const applyNotification = Effect.fnUntraced(function* (notification: OmpRpcNotification) {
    const onNativeNotification = input.onNativeNotification;
    if (onNativeNotification) {
      yield* onNativeNotification(notification).pipe(Effect.ignore);
    }
    yield* interpretNotification(notification);
  });

  const interpretNotification = Effect.fnUntraced(function* (notification: OmpRpcNotification) {
    if (notification._tag === "ProtocolFailure") {
      protocolFailed = true;
      yield* publish({ type: "error", message: notification.detail });
      if (turnIsOpen(turn) || turn.phase === "accepted") {
        yield* applySignal({ type: "process-exit" });
      }
      return;
    }
    if (notification._tag === "AsyncCommandFailure") {
      const route = routePromptOutcome(notification.id);
      if (route === "hold") holdPromptOutcome(notification);
      if (route !== "current") return;
      failureDetail = clipOmpErrorMessage(input.target, notification.error);
      yield* applySignal({ type: "prompt-failed", requestId: notification.id });
      return;
    }
    if (notification._tag === "Drain") return;
    if (notification._tag === "UndecodableEvent") {
      // Stay observable without ending a conversation over a field change in
      // an informational event.
      yield* publish({ type: "warning", message: notification.detail });
      return;
    }
    if (notification._tag === "CommandParseFailure") {
      // OMP reports an unparseable frame without a request id, so no turn owns it.
      yield* publish({ type: "warning", message: notification.error.slice(0, 512) });
      return;
    }
    yield* applyEvent(notification.event);
  });

  const applyAcceptance = Effect.fn("OmpSessionRuntime.applyAcceptance")(function* (
    item: InboxItem,
  ) {
    const requestId = item.requestId;
    if (requestId === undefined) return;
    if (item.turnId !== undefined && item.turnId !== activeTurnId) {
      rememberSettledPrompt(requestId);
      return;
    }
    if (item.mode === "steer") {
      yield* applySignal({ type: "steer-accepted" });
    } else if (!turnIsOpen(turn)) {
      // The turn settled (for example by an acknowledged abort) before
      // OMP acknowledged its prompt: that prompt's frames have no owner.
      rememberSettledPrompt(requestId);
    } else {
      yield* applySignal({
        type: "prompt-accepted",
        requestId,
        ...(item.agentInvoked === undefined ? {} : { agentInvoked: item.agentInvoked }),
      });
      // A prompt OMP handled locally is never reported. If this turn took
      // in a racing background run, the idle session decides it.
      if (item.agentInvoked === false) promptReported = true;
      const held = pendingOutcomes;
      pendingOutcomes = [];
      for (const notification of held) yield* interpretNotification(notification);
    }
    yield* confirmIdle;
  });

  // SCIENT-FORK:START — a Stop keeps the prompt of an open turn unsent.
  const applyWithdrawal = Effect.fn("OmpSessionRuntime.applyWithdrawal")(function* (
    item: InboxItem,
  ) {
    const joined = turnIsOpen(turn) && item.turnId === activeTurnId && turn.sawAgent;
    if (item.withdrawn) yield* Deferred.succeed(item.withdrawn, !joined);
    if (joined) {
      yield* applyAcceptance({
        type: "accepted",
        requestId: activeTurnId!,
        agentInvoked: false,
      });
    } else if (turnIsOpen(turn) && item.turnId === activeTurnId) {
      commandRejected = true;
      yield* applySignal({ type: "command-failed" });
    }
  });
  // SCIENT-FORK:END

  // These run once per OMP frame; the turn-level steps above carry the spans.
  const consume = Effect.fnUntraced(function* (item: InboxItem) {
    if (item.type === "begin" && item.turnId && item.admission) {
      if (item.progress === "cancelled") return;
      item.progress = "opened";
      paused = false;
      pauseSettled = undefined;
      if (turnIsOpen(turn) && activeTurnId) {
        yield* Deferred.succeed(item.admission, { turnId: activeTurnId, steering: true });
      } else {
        yield* startTurn(item.turnId, false);
        yield* Deferred.succeed(item.admission, { turnId: item.turnId, steering: false });
      }
      return;
    }
    if ((item.type === "accepted" && item.requestId) || item.type === "withdraw") {
      // A local command's output precedes this reply on the wire, but runs through
      // the event queue. Settling first would drop it, so settle after that queue.
      // SCIENT-FORK: likewise the start of background work that joined a withdrawn turn.
      if (item.agentInvoked === false || item.type === "withdraw") {
        drainsRequested += 1;
        localAcceptances.push({ item, drain: drainsRequested });
        // Forked: this fiber drains the queues, so it must not wait on their space.
        yield* input.client.flushEvents().pipe(Effect.forkIn(input.scope));
        return;
      }
      yield* applyAcceptance(item);
      return;
    }
    if (item.type === "command-failed") {
      if (item.turnId !== undefined && item.turnId !== activeTurnId) return;
      commandRejected = true;
      yield* applySignal({ type: "command-failed" });
      return;
    }
    if (item.type === "retry-drain") {
      drainRetryPending = false;
      yield* confirmIdle;
      return;
    }
    if (item.type === "process-exit") {
      yield* applySignal({ type: "process-exit" });
      yield* publish({
        type: "process-exited",
        ...(protocolFailed ? { cause: "protocol" as const } : {}),
      });
      if (item.done) yield* Deferred.succeed(item.done, undefined);
      return;
    }
    if (item.type === "event" && item.notification) {
      if (item.notification._tag === "Drain") {
        drainsSeen += 1;
        while (localAcceptances[0] !== undefined && localAcceptances[0].drain <= drainsSeen) {
          const { item: settled } = localAcceptances.shift()!;
          yield* settled.type === "withdraw" ? applyWithdrawal(settled) : applyAcceptance(settled);
        }
        yield* confirmIdle;
        return;
      }
      yield* applyNotification(item.notification);
      if (pendingDrainState === undefined) yield* confirmIdle;
    }
  });

  const liveVoice = input.liveVoice;
  yield* input.client.events.pipe(
    Stream.runForEach((notification) =>
      liveVoice !== undefined &&
      notification._tag === "Event" &&
      isOmpLiveFrame(notification.event.type)
        ? liveVoice.onFrame(notification.event.raw)
        : Queue.offer(inbox, { type: "event", notification }).pipe(Effect.asVoid),
    ),
    Effect.ensuring(liveVoice?.onProcessEnded ?? Effect.void),
    Effect.andThen(Queue.offer(inbox, { type: "process-exit" })),
    Effect.forkIn(input.scope),
  );
  yield* Effect.forever(Queue.take(inbox).pipe(Effect.flatMap((item) => consume(item)))).pipe(
    Effect.forkIn(input.scope),
  );

  const offer = (item: InboxItem) => Queue.offer(inbox, item).pipe(Effect.asVoid);

  return {
    catalog: () => catalog,
    replaceCatalog: (commands) => {
      catalog = compileOmpCommandCatalog(commands);
    },
    lookupQuestion: (id) => questions.get(id),
    removeQuestion: (id) => {
      questions.delete(id);
    },
    begin: Effect.fn("OmpSessionRuntime.begin")(function* (turnId) {
      const admission = yield* Deferred.make<{
        readonly turnId: string;
        readonly steering: boolean;
      }>();
      const item: InboxItem = { type: "begin", turnId, admission, progress: "waiting" };
      yield* offer(item);
      return yield* Deferred.await(admission).pipe(
        Effect.onInterrupt(() =>
          Effect.suspend(() => {
            if (item.progress === "opened") return offer({ type: "withdraw", turnId });
            item.progress = "cancelled";
            return Effect.void;
          }),
        ),
      );
    }),
    withdraw: Effect.fn("OmpSessionRuntime.withdraw")(function* (turnId) {
      const withdrawn = yield* Deferred.make<boolean>();
      yield* offer({ type: "withdraw", turnId, withdrawn });
      return yield* Deferred.await(withdrawn);
    }),
    accepted: (requestId, agentInvoked, mode = "prompt", turnId) =>
      offer({
        type: "accepted",
        requestId,
        mode,
        ...(turnId === undefined ? {} : { turnId }),
        ...(agentInvoked === undefined ? {} : { agentInvoked }),
      }),
    commandFailed: (turnId) =>
      offer({ type: "command-failed", ...(turnId === undefined ? {} : { turnId }) }),
    pause: Effect.gen(function* () {
      const settled = yield* Deferred.make<void>();
      // Do not queue Stop behind an actor waiting for an RPC state reply. Fence
      // publication now; only the actor settles the open turn and its receipt.
      paused = true;
      pauseSettled = settled;
      const betweenTurns = !turnIsOpen(turn);
      if (betweenTurns) yield* Deferred.succeed(settled, undefined);
      return {
        betweenTurns,
        settled: Deferred.await(settled),
      };
    }),
    requestProcessExit: Effect.fn("OmpSessionRuntime.requestProcessExit")(function* () {
      const done = yield* Deferred.make<void>();
      yield* offer({ type: "process-exit", done });
      yield* Deferred.await(done);
    }),
  };
});
