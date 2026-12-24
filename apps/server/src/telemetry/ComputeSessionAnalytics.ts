import { analyticsRuntimeOrigin } from "@scientfactory/analytics";
import type { ComputeSessionRecord } from "@t3tools/contracts/scient-compute";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { AnalyticsService } from "./AnalyticsService.ts";
import { rememberBounded } from "./BoundedMap.ts";
import type { ComputeStartFailure } from "./ComputeFailures.ts";
import { computeLossAttribution, type ComputeLossReason } from "./FailureAttribution.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";

/** Why a ready session ended: its run finished, a stop, Scient closing it, or a loss. */
export type ComputeSessionEndReason =
  | "completed"
  | "stopped"
  | "reclaimed"
  | "app-quit"
  | ComputeLossReason;

export type ComputeSessionKind =
  | "console"
  | "file"
  | "notebook"
  | "agent"
  | "run-once"
  | "notebook-run";

/** What a session is for: who holds it, or the one run it exists for. */
export function computeSessionKind({
  owner,
  lifetime,
  runOnceExecutionId,
}: {
  readonly owner?: ComputeSessionRecord["owner"] | undefined;
  readonly lifetime?: ComputeSessionRecord["lifetime"] | undefined;
  readonly runOnceExecutionId?: string | undefined;
}): ComputeSessionKind {
  const notebook = owner?._tag === "file" && owner.path.toLowerCase().endsWith(".ipynb");
  if (lifetime === "fresh")
    return notebook || runOnceExecutionId === undefined ? "notebook-run" : "run-once";
  if (owner?._tag === "agent") return "agent";
  if (owner?._tag === "file") return notebook ? "notebook" : "file";
  return "console";
}

/** The runtime a session resolved; only closed categories of it leave this module. */
export interface ComputeSessionRuntimeFacts {
  readonly source: string;
  readonly languageVersion: string;
  readonly origin?: string | undefined;
  readonly architecture: string | null;
}

interface ComputeSessionDimensions {
  /** Local correlation only, never a property. */
  readonly key: string;
  readonly language: string;
  readonly kind: ComputeSessionKind;
  readonly actor: "user" | "agent";
  readonly lifetime: "session" | "fresh";
}

/**
 * One published state of a compute session. The runtime's executable, origin label, working
 * directory and owner path never become properties.
 */
export interface ComputeSessionObservation extends ComputeSessionDimensions {
  readonly status: ComputeSessionRecord["status"];
  readonly createdAt: number;
  readonly observedAt: number;
  /** Absent until the session's runtime is chosen. */
  readonly runtime?: ComputeSessionRuntimeFacts | undefined;
  readonly privateKernel?: boolean | undefined;
  /** Whose failure it was that the session never became ready. */
  readonly startFailure?: ComputeStartFailure | undefined;
  /** Why a session ended, when it ended. */
  readonly endReason?: ComputeSessionEndReason | undefined;
  /** How long a session closed to make room had been idle. */
  readonly idleMs?: number | undefined;
  /**
   * The chat and language an agent session serves, in local memory only: a later session of the
   * same chat replaces one closed to make room. Never part of the event payload.
   */
  readonly chat?: string | undefined;
  /** Set when a previous server process left the session in this state and this one settled it. */
  readonly recoveredFrom?: ComputeSessionRecord["status"] | undefined;
}

/** A start refused before any session existed. */
export interface ComputeSessionRefusal extends ComputeSessionDimensions {
  readonly failure: ComputeStartFailure;
  /** The caller asks again when there is room, so this refusal is not the start's outcome. */
  readonly waiting: boolean;
}

const MAX_SESSIONS = 1_000;
type SessionState = "waiting" | "starting" | "ready" | "done";

function runtimeArchitecture(label: string | null | undefined) {
  if (label === null || label === undefined) return undefined;
  const lower = label.toLowerCase();
  if (/arm64|aarch64/u.test(lower)) return "arm64" as const;
  if (/x86_64|amd64|x64/u.test(lower)) return "x64" as const;
  if (/^(i[3-6]86|x86|win32)$/u.test(lower)) return "x86" as const;
  return "other" as const;
}

function runtimeDetails(runtime: ComputeSessionRuntimeFacts | undefined) {
  if (runtime === undefined) return { runtimeSource: "unresolved" };
  const architecture = runtimeArchitecture(runtime.architecture);
  return {
    runtimeSource: runtime.source,
    runtimeVersion: runtime.languageVersion,
    runtimeOrigin: analyticsRuntimeOrigin(runtime.origin),
    ...(architecture === undefined ? {} : { runtimeArchitecture: architecture }),
  };
}

/**
 * Compute session lifecycle: one `compute-session` operation from reservation to ready (or a
 * failed or stopped start), then one `compute.session.ended` when a ready session ends. Restarts
 * and repeated publications of the same state record nothing.
 */
export const makeComputeSessionAnalytics = Effect.gen(function* () {
  const service = yield* Effect.serviceOption(AnalyticsService);
  if (Option.isNone(service))
    return {
      observe: (_input: ComputeSessionObservation) => Effect.void,
      refused: (_input: ComputeSessionRefusal) => Effect.void,
      closedForRoom: (_chat: string) => Effect.void,
    };
  const analytics = service.value;
  const availability = yield* ScientAnalyticsAvailability;
  const sessions = new Map<string, SessionState>();
  /** Chats whose session was closed to make room, and how long it had been idle, if known. */
  const closedChats = new Map<string, number | null>();

  /** Forgets finished sessions before open ones, whose end is still to be reported. */
  const enter = (key: string, state: SessionState) => {
    if (!sessions.has(key) && sessions.size >= MAX_SESSIONS)
      for (const [other, otherState] of sessions)
        if (otherState === "done") {
          sessions.delete(other);
          break;
        }
    rememberBounded(sessions, key, state, MAX_SESSIONS);
  };

  const available = () => {
    if (availability.available) return true;
    sessions.clear();
    closedChats.clear();
    return false;
  };

  const common = (input: ComputeSessionDimensions, state?: SessionState) => ({
    operationKind: "compute-session",
    trigger: input.actor,
    actor: input.actor,
    language: input.language,
    sessionKind: input.kind,
    lifetime: input.lifetime,
    failureClass: "unknown",
    ...(state === "waiting" ? { waitedForRoom: true } : {}),
  });

  const recordEnd = (input: ComputeSessionObservation, endReason: ComputeSessionEndReason) => {
    const reclaimed = endReason === "reclaimed";
    if (reclaimed && input.chat !== undefined)
      rememberBounded(closedChats, input.chat, input.idleMs ?? null, MAX_SESSIONS);
    return analytics.record("compute.session.ended", {
      endReason,
      durationMs: input.observedAt - input.createdAt,
      language: input.language,
      actor: input.actor,
      sessionKind: input.kind,
      lifetime: input.lifetime,
      ...runtimeDetails(input.runtime),
      ...computeLossAttribution(endReason),
      ...(reclaimed && input.idleMs !== undefined ? { idleMs: input.idleMs } : {}),
      ...(input.recoveredFrom === undefined ? {} : { recovered: true }),
    });
  };

  const recordFailedStart = (input: ComputeSessionObservation) => {
    const loss =
      input.endReason === undefined ? undefined : computeLossAttribution(input.endReason);
    return analytics.record("scient.operation.failed", {
      ...common(input),
      durationMs: input.observedAt - input.createdAt,
      ...runtimeDetails(input.runtime),
      ...(input.startFailure ??
        loss ?? { failureOwner: "unknown" as const, failureCategory: "unknown" as const }),
    });
  };

  /** What a session that became ready replaces, if its chat lost the last one to make room. */
  const replacement = (input: ComputeSessionObservation) => {
    const idleMs = input.chat === undefined ? undefined : closedChats.get(input.chat);
    if (input.chat === undefined || idleMs === undefined) return {};
    closedChats.delete(input.chat);
    return { replacesReclaimed: true, ...(idleMs === null ? {} : { idleMs }) };
  };

  const observe = Effect.fn("ComputeSessionAnalytics.observe")(function* (
    input: ComputeSessionObservation,
  ) {
    if (!available()) return;
    const state = sessions.get(input.key);
    if (state === "done") return;
    const terminal =
      input.status === "stopped" || input.status === "lost" || input.status === "failed";
    if (state === undefined || state === "waiting") {
      if (input.status === "starting") {
        enter(input.key, "starting");
        yield* analytics.record("scient.operation.started", common(input, state));
        return;
      }
      // Only a loss this process settled for its predecessor is evidence; other restored
      // states were reported, if at all, by the process that saw them.
      if (input.recoveredFrom === undefined || input.status !== "lost") return;
      enter(input.key, "done");
      yield* input.recoveredFrom === "starting"
        ? recordFailedStart(input)
        : recordEnd(input, "server-restart");
      return;
    }
    if (state === "starting") {
      if (input.status === "ready") {
        enter(input.key, "ready");
        yield* analytics.record("scient.operation.completed", {
          ...common(input),
          durationMs: input.observedAt - input.createdAt,
          ...runtimeDetails(input.runtime),
          ...(input.privateKernel === undefined ? {} : { privateKernel: input.privateKernel }),
          ...replacement(input),
        });
        return;
      }
      if (!terminal) return;
      enter(input.key, "done");
      if (input.status !== "stopped" || input.startFailure !== undefined) {
        yield* recordFailedStart(input);
        return;
      }
      // Stopped while starting is a cancelled start.
      yield* analytics.record("scient.operation.cancelled", {
        ...common(input),
        durationMs: input.observedAt - input.createdAt,
        ...runtimeDetails(input.runtime),
      });
      return;
    }
    if (!terminal) return;
    enter(input.key, "done");
    yield* recordEnd(input, input.endReason ?? (input.status === "stopped" ? "stopped" : "exited"));
  }, Effect.ignoreCause());

  /** A start refused before reservation: its start and failure at once, unless it still waits. */
  const refused = Effect.fn("ComputeSessionAnalytics.refused")(function* (
    input: ComputeSessionRefusal,
  ) {
    if (!available()) return;
    const state = sessions.get(input.key);
    if (input.waiting) {
      if (state === undefined) enter(input.key, "waiting");
      return;
    }
    sessions.delete(input.key);
    yield* analytics.record("scient.operation.started", common(input, state));
    yield* analytics.record("scient.operation.failed", {
      ...common(input, state),
      durationMs: 0,
      runtimeSource: "unresolved",
      ...input.failure,
    });
  }, Effect.ignoreCause());

  /** A chat whose latest session a previous server process closed to make room. */
  const closedForRoom = (chat: string) =>
    Effect.sync(() => {
      if (available()) rememberBounded(closedChats, chat, null, MAX_SESSIONS);
    });

  return { observe, refused, closedForRoom };
});
