import type { ScientLatexBuildFailureClass } from "@t3tools/contracts/scientLatex";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import { AnalyticsService } from "./AnalyticsService.ts";
import { rememberBounded } from "./BoundedMap.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";
import type { ComputeCaptureSummary } from "../scient/compute/ComputeCaptureStatus.ts";
import {
  captureRejectionAttribution,
  latexBuildAttribution,
  pdfExportAttribution,
  type FailureAttribution,
} from "./FailureAttribution.ts";

/**
 * Closed facts about a Compute session, notebook run, package install or workspace preparation.
 * The contract checks each against its own lists; a package name outside the public list is sent
 * only as unlisted.
 */
export interface OperationDetails {
  readonly lifetime?: "session" | "fresh";
  readonly sessionKind?: "console" | "file" | "notebook" | "agent" | "run-once" | "notebook-run";
  /** Language version as the runtime reported it; the contract keeps major.minor only. */
  readonly runtimeVersion?: string;
  readonly runtimeOrigin?: string;
  readonly runtimeArchitecture?: "arm64" | "x64" | "x86" | "other";
  /** Python launched with Scient's private ipykernel rather than its own. */
  readonly privateKernel?: boolean;
  readonly packageName?: string;
  readonly missingPackage?: string;
  readonly installer?: "uv" | "pip" | "conda";
  readonly installStep?: "validate" | "identify" | "inspect" | "resolve" | "download" | "publish";
  /** Where the package went: the project's own environment, or beside the session's Python. */
  readonly packageDestination?: "project" | "beside";
  readonly notebookMode?: "fresh" | "sweep";
  readonly parameterised?: boolean;
  readonly sweepSize?: number;
  readonly sweepFailed?: number;
  readonly failureStep?: string;
  readonly platformMethod?: string;
  readonly platformReason?: string;
}

export interface OperationObservation {
  /** Opaque local correlation only. Never part of the event payload. */
  readonly key: string;
  readonly operationKind:
    | "compute-run"
    | "compute-artifact"
    | "compute-session"
    | "compute-package-install"
    | "notebook-run"
    | "latex-build"
    | "worktree-provision";
  readonly status: "active" | "completed" | "failed" | "cancelled" | "skipped";
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly trigger?: "user" | "agent" | "automation" | "other";
  readonly failureClass?: "process-crash" | "unknown" | ScientLatexBuildFailureClass;
  /** The compute language, such as `python` or `r`; a closed runtime id, never a path. */
  readonly language?: string;
  readonly capture?: ComputeCaptureSummary;
  /** Who a failure belongs to; read only on failed outcomes. */
  readonly attribution?: FailureAttribution;
  readonly actor?: "user" | "agent";
  /** How the run entered Compute: the Console, a file, a selection, a notebook cell or Run. */
  readonly entry?: "console" | "file" | "selection" | "cell" | "run-file";
  readonly runtimeSource?: string;
  readonly details?: OperationDetails;
  /** A failed LaTeX build's first TeX error, as a closed class (`latexErrorClass`). */
  readonly texErrorClass?: string;
  /**
   * What the operation works on (a document), in local memory only: a success after failures of
   * the same subject is its recovery. Never part of the event payload.
   */
  readonly subject?: string;
}

/** A subject's failures since it last succeeded. */
interface Break {
  readonly since: number;
  failures: number;
}

const MAX_BROKEN_SUBJECTS = 1_000;

function failureAttribution(input: OperationObservation): FailureAttribution | undefined {
  if (input.status !== "failed") return undefined;
  if (input.attribution !== undefined) return input.attribution;
  if (input.operationKind === "latex-build")
    return latexBuildAttribution(
      input.failureClass === "process-crash" || input.failureClass === "unknown"
        ? undefined
        : input.failureClass,
    );
  if (input.operationKind === "compute-artifact") {
    const reason = input.capture?.captureReason;
    return captureRejectionAttribution(reason === "none" ? undefined : reason);
  }
  return { failureOwner: "unknown", failureCategory: "unknown" };
}

/** Observe durable outcomes, not RPC acceptance or polling. No raw inputs/results. */
export const makeOperationAnalytics = Effect.gen(function* () {
  const service = yield* Effect.serviceOption(AnalyticsService);
  if (Option.isNone(service)) return (_input: OperationObservation) => Effect.void;
  const analytics = service.value;
  const availability = yield* ScientAnalyticsAvailability;
  const operations = new Map<string, boolean>();
  const broken = new Map<string, Break>();
  /** A failure opens (or extends) the subject's break; a success ends it and reports it. */
  const recovery = (input: OperationObservation) => {
    if (input.subject === undefined) return {};
    const current = broken.get(input.subject);
    if (input.status === "failed") {
      if (current === undefined)
        rememberBounded(
          broken,
          input.subject,
          { since: input.finishedAt ?? input.startedAt, failures: 1 },
          MAX_BROKEN_SUBJECTS,
        );
      else current.failures += 1;
      return {};
    }
    if (input.status !== "completed" || current === undefined) return {};
    broken.delete(input.subject);
    return {
      recovered: true,
      sinceBrokeMs: Math.max(0, (input.finishedAt ?? input.startedAt) - current.since),
      failedAttempts: current.failures,
    };
  };
  return (input: OperationObservation) =>
    Effect.gen(function* () {
      if (!availability.available) {
        operations.clear();
        broken.clear();
        return;
      }
      const previous = operations.get(input.key);
      if (previous === true || (previous === false && input.status === "active")) return;
      rememberBounded(operations, input.key, input.status !== "active", 1_000);
      // Restored terminal state is not evidence of a new measured operation.
      if (previous === undefined && input.status !== "active") return;
      yield* analytics.record(
        `scient.operation.${input.status === "active" ? "started" : input.status}`,
        {
          operationKind: input.operationKind,
          trigger: input.trigger ?? "other",
          durationMs:
            input.finishedAt === undefined ? undefined : input.finishedAt - input.startedAt,
          failureClass: input.failureClass ?? "unknown",
          ...(input.language === undefined ? {} : { language: input.language }),
          ...failureAttribution(input),
          ...(input.actor === undefined ? {} : { actor: input.actor }),
          ...(input.entry === undefined ? {} : { entry: input.entry }),
          ...(input.runtimeSource === undefined ? {} : { runtimeSource: input.runtimeSource }),
          ...input.details,
          ...(input.texErrorClass === undefined ? {} : { texErrorClass: input.texErrorClass }),
          ...(input.operationKind === "compute-artifact"
            ? { captureSchemaVersion: 2, captureSource: "run-file" }
            : {}),
          ...input.capture,
          ...recovery(input),
        },
      );
    }).pipe(Effect.ignoreCause());
});

/** For operations whose Effect completion really is the product outcome. */
export const observeAnalyticsEffect = Effect.fn("OperationAnalytics.observeAnalyticsEffect")(
  function* <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    measurement:
      | { readonly kind: "pdf-export"; readonly trigger: "agent" }
      | { readonly kind: "server-startup" }
      | { readonly kind: "provider-sign-out"; readonly provider: string; readonly source: string },
  ): Effect.fn.Return<A, E, R> {
    const service = yield* Effect.serviceOption(AnalyticsService);
    if (Option.isNone(service)) return yield* effect;
    const analytics = service.value;
    if (!(yield* ScientAnalyticsAvailability).available) return yield* effect;
    const startedAt = yield* Clock.currentTimeMillis;
    const record = Effect.fn("OperationAnalytics.record")(
      function* (
        outcome: "started" | "completed" | "failed" | "cancelled",
        durationMs?: number,
        attribution?: FailureAttribution,
      ) {
        if (measurement.kind === "server-startup") {
          yield* analytics.record("app.health", {
            component: "server",
            operation: "startup",
            outcome: outcome === "cancelled" ? "abnormal" : outcome,
            durationMs,
          });
        } else if (measurement.kind === "provider-sign-out") {
          yield* analytics.record(`provider.lifecycle.${outcome}`, {
            provider: measurement.provider,
            source: measurement.source,
            action: "sign-out",
            durationMs,
          });
        } else {
          yield* analytics.record(`scient.operation.${outcome}`, {
            operationKind: measurement.kind,
            trigger: measurement.trigger,
            durationMs,
            reviewRequired: true,
            ...attribution,
          });
        }
      },
      (effect) => effect.pipe(Effect.ignoreCause()),
    );
    yield* record("started");
    return yield* effect.pipe(
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          const finishedAt = yield* Clock.currentTimeMillis;
          const outcome = Exit.isSuccess(exit)
            ? "completed"
            : Cause.hasInterruptsOnly(exit.cause)
              ? "cancelled"
              : "failed";
          // A failed export says why from its typed error code; never its message.
          const error =
            outcome === "failed" && Exit.isFailure(exit)
              ? Option.getOrUndefined(Cause.findErrorOption(exit.cause))
              : undefined;
          yield* record(
            outcome,
            finishedAt - startedAt,
            measurement.kind === "pdf-export" && typeof error === "object" && error !== null
              ? (pdfExportAttribution((error as { readonly code?: unknown }).code) ?? {
                  failureOwner: "unknown",
                  failureCategory: "unknown",
                })
              : undefined,
          );
        }).pipe(Effect.ignoreCause()),
      ),
    );
  },
);
