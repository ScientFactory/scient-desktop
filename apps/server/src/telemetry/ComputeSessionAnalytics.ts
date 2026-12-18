import { analyticsRuntimeOrigin } from "@scientfactory/analytics";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { AnalyticsService } from "./AnalyticsService.ts";
import { rememberBounded } from "./BoundedMap.ts";
import {
  computeSessionStartAttribution,
  type ComputeLossReason,
  type FailureAttribution,
} from "./FailureAttribution.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";

/** Why a ready session ended: a stop, Scient closing it, or a loss and its reason. */
export type ComputeSessionEndReason = "stopped" | "idle-timeout" | "reclaimed" | ComputeLossReason;

export type ComputeSessionKind =
  | "console"
  | "file"
  | "notebook"
  | "agent"
  | "run-once"
  | "notebook-run";

/** The runtime a session resolved; only closed categories of it leave this module. */
export interface ComputeSessionRuntimeFacts {
  readonly source: string;
  readonly languageVersion: string;
  readonly origin?: string | undefined;
  readonly architecture: string | null;
}

/**
 * One published state of a compute session. Keys are local correlation only; the runtime's
 * executable, origin label, working directory and owner path never become properties.
 */
export interface ComputeSessionObservation {
  readonly key: string;
  readonly status: "starting" | "ready" | "restarting" | "stopping" | "stopped" | "failed" | "lost";
  readonly language: string;
  readonly kind: ComputeSessionKind;
  readonly actor: "user" | "agent";
  readonly lifetime: "session" | "fresh";
  readonly createdAt: number;
  readonly observedAt: number;
  /** Absent until the session's runtime is chosen. */
  readonly runtime?: ComputeSessionRuntimeFacts | undefined;
  readonly privateKernel?: boolean | undefined;
  /** `ComputeOperationError.reason` of a start that failed. */
  readonly startFailure?: string | undefined;
  /** Why a session ended, when it ended. */
  readonly endReason?: ComputeSessionEndReason | undefined;
  /** A session a previous server process left running, settled by this one. */
  readonly recovered?: boolean | undefined;
  readonly executionCount?: number | undefined;
}

/** A start the host refused before any session existed. */
export interface ComputeSessionRefusal {
  readonly reason: string;
  readonly language: string;
  readonly kind: ComputeSessionKind;
  readonly actor: "user" | "agent";
  readonly lifetime: "session" | "fresh";
}

const LOSS_OWNERS: Readonly<Record<ComputeSessionEndReason, FailureAttribution | undefined>> = {
  stopped: undefined,
  "idle-timeout": undefined,
  reclaimed: undefined,
  "server-restart": { failureOwner: "scient", failureCategory: "app-restart" },
  "transport-failed": { failureOwner: "scient", failureCategory: "runtime-connection" },
  "admission-timeout": { failureOwner: "scient", failureCategory: "admission-timeout" },
  "persistence-failed": { failureOwner: "scient", failureCategory: "persistence-failed" },
  "protocol-error": { failureOwner: "scient", failureCategory: "protocol-error" },
  "missing-capability": { failureOwner: "scient", failureCategory: "missing-capability" },
  "kernel-exited": { failureOwner: "unknown", failureCategory: "kernel-exited" },
  "kernel-connection": { failureOwner: "unknown", failureCategory: "kernel-connection" },
  exited: { failureOwner: "unknown", failureCategory: "runtime-exited" },
};

export function runtimeArchitecture(label: string | null | undefined) {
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
    };
  const analytics = service.value;
  const availability = yield* ScientAnalyticsAvailability;
  const sessions = new Map<string, "starting" | "ready" | "done">();

  const common = (input: ComputeSessionRefusal | ComputeSessionObservation) => ({
    operationKind: "compute-session",
    trigger: input.actor,
    actor: input.actor,
    language: input.language,
    sessionKind: input.kind,
    lifetime: input.lifetime,
    failureClass: "unknown",
  });

  const ended = (input: ComputeSessionObservation) => {
    const loss = input.endReason === undefined ? undefined : LOSS_OWNERS[input.endReason];
    return {
      language: input.language,
      actor: input.actor,
      sessionKind: input.kind,
      lifetime: input.lifetime,
      ...runtimeDetails(input.runtime),
      ...(input.executionCount === undefined ? {} : { executionCount: input.executionCount }),
      ...loss,
    };
  };

  const observe = (input: ComputeSessionObservation) =>
    Effect.gen(function* () {
      if (!availability.available) {
        sessions.clear();
        return;
      }
      const state = sessions.get(input.key);
      if (state === "done") return;
      const terminal =
        input.status === "stopped" || input.status === "lost" || input.status === "failed";
      const durationMs = input.observedAt - input.createdAt;
      if (state === undefined) {
        if (input.status === "starting") {
          rememberBounded(sessions, input.key, "starting", 1_000);
          yield* analytics.record("scient.operation.started", common(input));
          return;
        }
        // Only a loss this process settled for its predecessor is evidence; other restored
        // states were reported, if at all, by the process that saw them.
        if (input.recovered === true && input.status === "lost") {
          rememberBounded(sessions, input.key, "done", 1_000);
          yield* analytics.record("compute.session.ended", {
            endReason: "server-restart",
            recovered: true,
            durationMs,
            ...ended(input),
          });
        }
        return;
      }
      if (state === "starting") {
        if (input.status === "ready") {
          rememberBounded(sessions, input.key, "ready", 1_000);
          yield* analytics.record("scient.operation.completed", {
            ...common(input),
            durationMs,
            ...runtimeDetails(input.runtime),
            ...(input.privateKernel === undefined ? {} : { privateKernel: input.privateKernel }),
          });
          return;
        }
        if (!terminal) return;
        rememberBounded(sessions, input.key, "done", 1_000);
        const managed = input.runtime?.source === "managed";
        // Stopped while starting is a cancelled start, unless the start itself failed first.
        if (input.status === "stopped" && input.startFailure === undefined) {
          yield* analytics.record("scient.operation.cancelled", {
            ...common(input),
            durationMs,
            ...runtimeDetails(input.runtime),
          });
          return;
        }
        const attribution =
          input.startFailure !== undefined
            ? computeSessionStartAttribution(input.startFailure, managed)
            : input.endReason !== undefined && LOSS_OWNERS[input.endReason] !== undefined
              ? (LOSS_OWNERS[input.endReason] as FailureAttribution)
              : { failureOwner: "unknown" as const, failureCategory: "unknown" as const };
        yield* analytics.record("scient.operation.failed", {
          ...common(input),
          durationMs,
          ...runtimeDetails(input.runtime),
          ...attribution,
        });
        return;
      }
      if (!terminal) return;
      rememberBounded(sessions, input.key, "done", 1_000);
      yield* analytics.record("compute.session.ended", {
        endReason: input.endReason ?? (input.status === "stopped" ? "stopped" : "exited"),
        durationMs,
        ...ended(input),
      });
    }).pipe(Effect.ignoreCause());

  /** A start refused before reservation (the host is full): its start and failure at once. */
  const refused = (input: ComputeSessionRefusal) =>
    Effect.gen(function* () {
      if (!availability.available) return;
      yield* analytics.record("scient.operation.started", common(input));
      yield* analytics.record("scient.operation.failed", {
        ...common(input),
        durationMs: 0,
        runtimeSource: "unresolved",
        ...computeSessionStartAttribution(input.reason, false),
      });
    }).pipe(Effect.ignoreCause());

  return { observe, refused };
});
