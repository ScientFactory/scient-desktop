import type {
  OrchestrationV2ConversationMessage as Message,
  OrchestrationV2DomainEvent as DomainEvent,
  OrchestrationV2Run as Run,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { analyticsRunRef } from "./AnalyticsRunRef.ts";
import { rememberBounded } from "./BoundedMap.ts";

type Observation = { name: "work.observed"; properties: Record<string, unknown> };
type Origin = ReturnType<typeof classify>;
function classify(m: Message) {
  if (m.scheduledTaskId) return "scheduled";
  if (m.delegatedCompletion || m.notification?.source.kind === "delegated_task") return "delivery";
  if (m.notification?.source.kind === "monitor") return "monitor";
  if (m.notification) return "notification";
  if (m.id.startsWith("async-answer:")) return "answer";
  if (m.id.startsWith("scient-fork:")) return "fork";
  if (m.createdBy === "agent" || m.senderThreadId) return "agent";
  if (m.createdBy === "system") return "system";
  if (m.createdBy === "user" && (m.creationSource === "web" || m.creationSource === "mobile"))
    return "direct";
  return "unknown";
}
function continuation(r: Run) {
  if (r.restartContinuationOfRunId) return "restart";
  if (r.manualContinuationOfRunId) return "manual";
  if (r.usageLimitContinuationOfRunId) return "limit";
  if (r.delegatedTaskId) return "delegated";
  return undefined;
}

type Trace = {
  thread: string;
  message: string;
  driver?: string;
  previous?: string;
  origin?: Origin | NonNullable<ReturnType<typeof continuation>>;
  parent?: string;
  start?: number;
  first?: number;
  last?: number;
  gap: number;
  overlap?: number;
  queued: boolean;
  steer: boolean;
  ended?: number;
  children: Map<string, string>;
  truncated: boolean;
};

function counts(state: Trace) {
  let pending = 0;
  let unsuccessful = 0;
  for (const status of state.children.values()) {
    if (!["completed", "failed", "interrupted", "cancelled"].includes(status)) pending++;
    else if (status !== "completed") unsuccessful++;
  }
  return { children: state.children.size, pending, unsuccessful };
}

const millis = DateTime.toEpochMillis;
function progress(state: Trace | undefined, at: number) {
  if (!state || state.ended !== undefined || state.start === undefined) return;
  if (at < (state.last ?? state.start)) return;
  state.first ??= at;
  state.gap = Math.max(state.gap, at - (state.last ?? state.start));
  state.last = at;
}

/**
 * Committed live events only. Keep ids local, drop text immediately and never synthesize
 * settlement across restart, eviction or lost consent. Measure only first observed closure
 * of the direct app-owned child cohort known when a parent ended.
 */
export function createWorkObserver() {
  const traces = new Map<string, Trace>();
  const messages = new Map<string, { origin: Origin; parent?: string }>();
  const previous = new Map<string, string>();
  const ended = new Map<string, true>();
  const stopped = new Map<string, number>();
  const cancelled = new Map<string, { run: string; end: number }>();
  function clear() {
    for (const map of [traces, messages, previous, ended, stopped, cancelled]) map.clear();
  }

  function event(e: DomainEvent, fallback?: string): Observation[] {
    const now = millis(e.occurredAt);
    if (e.type === "message.updated") {
      const m = e.payload;
      if (m.role === "assistant" && m.runId && (m.text.length || m.attachments.length))
        progress(traces.get(m.runId), now);
      if (m.role !== "user") return [];
      const info: { origin: Origin; parent?: string } = {
        origin: classify(m),
        ...(m.delegatedCompletion ? { parent: m.delegatedCompletion.parentRunId } : {}),
      };
      rememberBounded(messages, m.id, info, 4096);
      const state = m.runId && traces.get(m.runId);
      if (state && state.message === m.id) Object.assign(state, info);
      const prior = cancelled.get(m.id);
      if (prior && m.runId && m.runId !== prior.run) {
        cancelled.delete(m.id);
        if (now >= prior.end && now - prior.end <= 600_000)
          return [
            {
              name: "work.observed",
              properties: {
                signal: "redirect",
                runRef: analyticsRunRef(prior.run),
                elapsedMs: now - prior.end,
              },
            },
          ];
      }
      return [];
    }
    if (e.type === "turn-item.updated") {
      const item = e.payload;
      if (
        item.runId &&
        item.type === "user_message" &&
        (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
      ) {
        const state = traces.get(item.runId);
        if (state) state.steer = true;
      }
      if (
        item.runId &&
        [
          "command_execution",
          "dynamic_tool",
          "file_change",
          "file_search",
          "web_search",
          "subagent",
        ].includes(item.type)
      )
        progress(traces.get(item.runId), now);
      return [];
    }
    if (e.type === "subagent.updated") {
      const child = e.payload;
      if (!child.runId || child.origin !== "app_owned") return [];
      const state = traces.get(child.runId);
      if (!state) return [];
      if (!state.children.has(child.id)) {
        if (state.ended !== undefined) return [];
        if (state.children.size >= 256) {
          state.truncated = true;
          return [];
        }
      }
      state.children.set(child.id, child.status);
      if (state.ended === undefined) return [];
      const summary = counts(state);
      if (summary.pending > 0) return [];
      traces.delete(child.runId);
      return [
        {
          name: "work.observed",
          properties: {
            signal: "drained",
            runRef: analyticsRunRef(child.runId),
            ...summary,
            workOrigin: state.origin ?? "unknown",
            provider: state.driver,
            elapsedMs: now - state.ended,
          },
        },
      ];
    }
    if (e.type !== "run.created" && e.type !== "run.updated") return [];
    const r = e.payload;
    if (ended.has(r.id)) return [];
    // A late update cannot establish that tracking was enabled at admission.
    if (e.type === "run.updated" && !traces.has(r.id)) return [];
    let state = traces.get(r.id);
    if (state === undefined) {
      state = {
        thread: r.threadId,
        message: r.userMessageId,
        gap: 0,
        queued: false,
        steer: false,
        children: new Map(),
        truncated: false,
        ...messages.get(r.userMessageId),
      };
      rememberBounded(traces, r.id, state, 2048);
    }
    state.queued ||=
      r.status === "queued" || r.explicitQueue === true || r.legacyQueue !== undefined;
    state.steer ||= r.steerWhenReadyRunId !== undefined || r.heldDroidSteer !== undefined;
    const driver = e.driver ?? fallback;
    if (driver) state.driver = driver;
    if (r.startedAt !== null && state.start === undefined) {
      state.start = millis(r.startedAt);
      const other = new Set<string>();
      for (const live of traces.values())
        if (live.start !== undefined && live.ended === undefined && live.thread !== state.thread)
          other.add(live.thread);
      state.overlap = other.size;
      const prior = previous.get(r.threadId);
      if (prior && state.driver && prior !== state.driver) state.previous = prior;
      if (state.driver) rememberBounded(previous, r.threadId, state.driver, 2048);
    }
    if (["preparing", "queued", "starting", "running", "waiting"].includes(r.status)) return [];
    rememberBounded(ended, r.id, true, 8192);
    const end = r.completedAt === null ? now : millis(r.completedAt);
    const origin =
      continuation(r) ?? state.origin ?? messages.get(r.userMessageId)?.origin ?? "unknown";
    const parent =
      r.restartContinuationOfRunId ??
      r.manualContinuationOfRunId ??
      r.usageLimitContinuationOfRunId ??
      state.parent ??
      messages.get(r.userMessageId)?.parent;
    const stats = counts(state);
    const stopAt = stopped.get(r.threadId);
    const requested = millis(r.requestedAt);
    const direct = origin === "direct";
    if (direct && stopAt !== undefined && requested >= stopAt) stopped.delete(r.threadId);
    if (direct && r.status === "cancelled" && state.start === undefined)
      rememberBounded(cancelled, state.message, { run: r.id, end }, 2048);
    if (direct && r.status === "interrupted" && state.start !== undefined)
      rememberBounded(stopped, r.threadId, end, 2048);
    if (!state.truncated && stats.pending > 0) {
      state.ended = end;
      state.origin = origin;
    } else traces.delete(r.id);
    return [
      {
        name: "work.observed",
        properties: {
          signal: "terminal",
          result: r.status,
          provider: state.driver,
          runRef: analyticsRunRef(r.id),
          workOrigin: origin,
          started: state.start !== undefined,
          ...(parent ? { parentRef: analyticsRunRef(parent) } : {}),

          queued: state.queued,
          steer: state.steer,
          overlap: state.overlap,
          previousProvider: state.previous,
          truncated: state.truncated,
          ...(state.truncated ? {} : stats),
          ...(direct && stopAt !== undefined && requested >= stopAt && requested - stopAt <= 120000
            ? { afterInterruption: true }
            : {}),
          ...(state.start === undefined
            ? {}
            : {
                queueMs: state.start - requested,
                elapsedMs: end - state.start,
                ...(state.first === undefined
                  ? {}
                  : { firstProgressMs: state.first - state.start }),
                longestGapMs: Math.max(state.gap, end - (state.last ?? state.start)),
              }),
        },
      },
    ];
  }
  return { clear, event };
}
