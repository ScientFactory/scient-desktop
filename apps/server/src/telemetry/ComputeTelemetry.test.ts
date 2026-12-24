import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import { AnalyticsService } from "./AnalyticsService.ts";
import { makeComputeSessionAnalytics } from "./ComputeSessionAnalytics.ts";
import { computeStartFailure, computeToolFailure, markComputeFailure } from "./ComputeFailures.ts";
import {
  markSetupScriptFailed,
  notebookRunAttribution,
  packageInstallAttribution,
  workspacePreparationAttribution,
} from "./FailureAttribution.ts";
import {
  failedNotebookRun,
  markNotebookRunFailure,
  failedNotebookRunFrom,
  observeNotebookRun,
} from "./NotebookRunAnalytics.ts";
import { makeOperationAnalytics, type OperationObservation } from "./OperationAnalytics.ts";
import {
  installerStepFailure,
  markPackageInstallFailure,
  packageInstallFacts,
} from "./PackageInstallAnalytics.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";
import {
  scientToolOutcome,
  ToolFailureNote,
  noteToolFailure,
  withFailureClass,
} from "./ScientMcpAnalytics.ts";
import { makeWorkspacePreparationAnalytics } from "./WorkspacePreparationAnalytics.ts";

function recorder() {
  const events: { name: string; properties: Readonly<Record<string, unknown>> }[] = [];
  const service = AnalyticsService.of({
    ...makeTestAnalytics(),
    record: (name, properties) =>
      Effect.sync(() => {
        events.push({ name, properties: properties ?? {} });
        return true;
      }),
  });
  const provide = <A, E>(effect: Effect.Effect<A, E, AnalyticsService>) =>
    effect.pipe(
      Effect.provideService(AnalyticsService, service),
      Effect.provideService(ScientAnalyticsAvailability, { available: true }),
    );
  return { events, provide };
}

const PRIVATE = /private|patient|\/|\\|@/iu;
const values = (events: ReadonlyArray<{ properties: Readonly<Record<string, unknown>> }>) =>
  events.flatMap((event) => Object.values(event.properties).map(String));

/** A failure with no message of its own: only its mark may decide the owner. */
class NotebookSetupError extends Schema.TaggedError<NotebookSetupError>()(
  "NotebookSetupError",
  {},
) {}

describe("compute session analytics", () => {
  const session = {
    key: "project|session",
    language: "python",
    kind: "console" as const,
    actor: "user" as const,
    lifetime: "session" as const,
    createdAt: 1_000,
  };
  const runtime = {
    source: "project",
    languageVersion: "3.12.4",
    origin: "conda: private-patient-study",
    architecture: "x86_64",
  };

  it.effect("reports a start, its runtime when ready, and why the ready session ended", () => {
    const f = recorder();
    return f.provide(
      Effect.gen(function* () {
        const analytics = yield* makeComputeSessionAnalytics;
        yield* analytics.observe({ ...session, status: "starting", observedAt: 1_000 });
        yield* analytics.observe({ ...session, status: "starting", observedAt: 1_100 });
        yield* analytics.observe({
          ...session,
          status: "ready",
          observedAt: 3_000,
          runtime,
          privateKernel: true,
        });
        // A restart returns to ready without a second start.
        yield* analytics.observe({ ...session, status: "restarting", observedAt: 4_000, runtime });
        yield* analytics.observe({ ...session, status: "ready", observedAt: 5_000, runtime });
        yield* analytics.observe({
          ...session,
          status: "stopped",
          observedAt: 9_000,
          runtime,
          endReason: "reclaimed",
        });
        yield* analytics.observe({ ...session, status: "stopped", observedAt: 9_500, runtime });
        expect(f.events.map((event) => event.name)).toEqual([
          "scient.operation.started",
          "scient.operation.completed",
          "compute.session.ended",
        ]);
        expect(f.events[1]?.properties).toMatchObject({
          operationKind: "compute-session",
          sessionKind: "console",
          durationMs: 2_000,
          runtimeSource: "project",
          runtimeVersion: "3.12.4",
          runtimeOrigin: "conda",
          runtimeArchitecture: "x64",
          privateKernel: true,
        });
        expect(f.events[2]?.properties).toMatchObject({
          endReason: "reclaimed",
          durationMs: 8_000,
          runtimeOrigin: "conda",
        });
        expect(values(f.events).filter((value) => PRIVATE.test(value))).toEqual([]);
      }),
    );
  });

  it.effect("attributes a failed start from its typed reason and a refused one to capacity", () => {
    const f = recorder();
    return f.provide(
      Effect.gen(function* () {
        const analytics = yield* makeComputeSessionAnalytics;
        yield* analytics.observe({ ...session, status: "starting", observedAt: 1_000 });
        yield* analytics.observe({
          ...session,
          status: "failed",
          observedAt: 1_500,
          startFailure: {
            failureOwner: "environment",
            failureCategory: "runtime-missing",
            failureStep: "discovery",
          },
        });
        yield* analytics.refused({
          key: "project|agent",
          failure: { failureOwner: "scient", failureCategory: "capacity-reached" },
          waiting: false,
          language: "python",
          kind: "agent",
          actor: "agent",
          lifetime: "session",
        });
        expect(f.events.map((event) => event.name)).toEqual([
          "scient.operation.started",
          "scient.operation.failed",
          "scient.operation.started",
          "scient.operation.failed",
        ]);
        expect(f.events[1]?.properties).toMatchObject({
          failureOwner: "environment",
          failureCategory: "runtime-missing",
          runtimeSource: "unresolved",
        });
        expect(f.events[3]?.properties).toMatchObject({
          trigger: "agent",
          sessionKind: "agent",
          failureOwner: "scient",
          failureCategory: "capacity-reached",
        });
      }),
    );
  });

  it.effect(
    "reports a session lost to a server restart once, and nothing for other history",
    () => {
      const f = recorder();
      return f.provide(
        Effect.gen(function* () {
          const analytics = yield* makeComputeSessionAnalytics;
          yield* analytics.observe({
            ...session,
            key: "old",
            status: "stopped",
            observedAt: 2_000,
          });
          yield* analytics.observe({
            ...session,
            key: "old-ready",
            status: "ready",
            observedAt: 2_000,
          });
          const recovered = {
            ...session,
            key: "lost",
            status: "lost" as const,
            observedAt: 60_000,
            runtime,
            endReason: "server-restart" as const,
            recoveredFrom: "ready" as const,
          };
          yield* analytics.observe(recovered);
          yield* analytics.observe(recovered);
          expect(f.events.map((event) => event.name)).toEqual(["compute.session.ended"]);
          expect(f.events[0]?.properties).toMatchObject({
            endReason: "server-restart",
            recovered: true,
            failureOwner: "scient",
            failureCategory: "app-restart",
          });
        }),
      );
    },
  );
});

describe("sessions beyond the map's bound", () => {
  it.effect("keeps an open session's end when many finished ones came after it", () => {
    const f = recorder();
    return f.provide(
      Effect.gen(function* () {
        const analytics = yield* makeComputeSessionAnalytics;
        const open = {
          key: "open",
          language: "python",
          kind: "console" as const,
          actor: "user" as const,
          lifetime: "session" as const,
          createdAt: 0,
          observedAt: 1,
        };
        for (const status of ["starting", "ready"] as const)
          yield* analytics.observe({ ...open, status });
        for (let index = 0; index < 1_100; index += 1)
          for (const status of ["starting", "ready", "stopped"] as const)
            yield* analytics.observe({ ...open, key: `run-${String(index)}`, status });
        f.events.length = 0;
        yield* analytics.observe({ ...open, status: "stopped" });
        expect(f.events.map((event) => event.name)).toEqual(["compute.session.ended"]);
      }),
    );
  });
});

describe("compute failure attribution", () => {
  it.effect.each([
    ["runtime-missing", undefined, "environment", "runtime-missing"],
    ["runtime-unusable", { step: "verification", managed: true }, "scient", "runtime-unusable"],
    [
      "runtime-unusable",
      { step: "verification", managed: false },
      "environment",
      "runtime-unusable",
    ],
    ["runtime-unusable", { step: "launch", managed: false }, "unknown", "runtime-unusable"],
    [
      "capability-missing",
      { step: "handshake", managed: false },
      "environment",
      "missing-capability",
    ],
    ["transport-failed", { step: "connection", managed: true }, "scient", "runtime-start"],
    ["transport-failed", { step: "connection", managed: false }, "unknown", "runtime-start"],
    ["capacity-reached", undefined, "scient", "capacity-reached"],
    ["workspace-changed", undefined, "input", "workspace-changed"],
    ["operation-failed", undefined, "unknown", "unknown"],
  ] as const)(
    "a session start that failed for %s (%o) is the same everywhere",
    ([reason, mark, owner, category]) =>
      Effect.gen(function* () {
        const failed = markComputeFailure(
          { _tag: "ComputeOperationError", operation: "start", reason },
          mark ?? {},
        );
        const attribution = { failureOwner: owner, failureCategory: category };
        expect(computeStartFailure(failed)).toMatchObject(attribution);
        // The gateway wraps the error an agent's tool and a notebook run see.
        const wrapped = { _tag: "ComputeGatewayError", operation: "start", reason, cause: failed };
        expect(computeToolFailure(wrapped)?.failureOwner).toBe(owner);
        const outcome = failedNotebookRunFrom({ message: "private", ...wrapped });
        expect(outcome).toEqual({ _tag: "failed", message: "private" });
        const observed: OperationObservation[] = [];
        yield* observeNotebookRun(
          (input) => Effect.sync(() => void observed.push(input)),
          { trigger: "agent", mode: "sweep", parameterised: true },
          Effect.succeed(outcome),
          () => 1,
        );
        expect(observed[1]?.attribution).toEqual(attribution);
      }),
  );

  it("owns package install and notebook failures from their closed reasons", () => {
    expect(packageInstallAttribution("network")).toEqual({
      failureOwner: "external",
      failureCategory: "network",
    });
    expect(packageInstallAttribution("package-conflict").failureOwner).toBe("environment");
    expect(packageInstallAttribution("destination-refused").failureOwner).toBe("input");
    expect(packageInstallAttribution("runtime-changed", false).failureOwner).toBe("environment");
    expect(packageInstallAttribution("runtime-changed", true).failureOwner).toBe("scient");
    expect(packageInstallAttribution(undefined)).toEqual({
      failureOwner: "unknown",
      failureCategory: "unknown",
    });
    expect(notebookRunAttribution("output-copy-failed").failureOwner).toBe("scient");
    expect(notebookRunAttribution("parameters-too-large").failureOwner).toBe("input");
  });

  it("owns a link Windows refused every way, and its fallbacks, as the environment", () => {
    expect(
      workspacePreparationAttribution({
        _tag: "ThreadLaunchError",
        operation: "provision-worktree",
        cause: {
          _tag: "TaskFolderError",
          cause: { _tag: "ProjectFolderLinkError", entry: "private", detail: "private" },
        },
      }),
    ).toEqual({
      failureOwner: "environment",
      failureCategory: "permission",
      failureStep: "provision-worktree",
      platformMethod: "symlink",
      platformReason: "PermissionDenied",
    });
  });

  it("reads a worktree's refused symlink from its typed cause, never its message", () => {
    const platform = PlatformError.systemError({
      _tag: "PermissionDenied",
      module: "FileSystem",
      method: "symlink",
      pathOrDescriptor: "C:\\Users\\private\\project",
    });
    const error = {
      _tag: "ThreadLaunchError",
      operation: "provision-worktree",
      cause: { _tag: "TaskFolderError", operation: "create", cause: platform },
    };
    expect(workspacePreparationAttribution(error)).toEqual({
      failureOwner: "environment",
      failureCategory: "permission",
      failureStep: "provision-worktree",
      platformMethod: "symlink",
      platformReason: "PermissionDenied",
    });
    expect(
      workspacePreparationAttribution({
        _tag: "ThreadLaunchError",
        operation: "provision-worktree",
        cause: { _tag: "GitCommandError", detail: "private" },
      }),
    ).toEqual({
      failureOwner: "unknown",
      failureCategory: "git-failed",
      failureStep: "provision-worktree",
    });
    const setup = { _tag: "ThreadLaunchError", operation: "run-setup-script" };
    // Scient could not run it; whose doing that was is not known.
    expect(workspacePreparationAttribution(setup).failureOwner).toBe("unknown");
    expect(workspacePreparationAttribution(markSetupScriptFailed(setup))).toEqual({
      failureOwner: "code",
      failureCategory: "setup-script",
      failureStep: "run-setup-script",
    });
  });

  it("classifies installer failures by step, and a network failure by uv's fixed phrases", () => {
    expect(installerStepFailure("resolve", "No solution found when resolving")).toBe(
      "package-resolution",
    );
    expect(
      installerStepFailure("download", "error sending request for url: dns error: failed"),
    ).toBe("network");
    expect(installerStepFailure("inspect", "dns error")).toBe("runtime-changed");
    const error = markPackageInstallFailure(new Error("private"), "package-conflict", "resolve");
    expect(packageInstallFacts(error)).toEqual({ failure: "package-conflict", step: "resolve" });
    expect(packageInstallFacts({ cause: error })).toEqual({
      failure: "package-conflict",
      step: "resolve",
    });
    expect(packageInstallFacts(new Error("unmarked"))).toEqual({});
  });
});

describe("compute tool failures", () => {
  it("keeps a compute error's typed reason as an owned failure class", () => {
    expect(
      computeToolFailure({ _tag: "ComputeOperationError", reason: "capacity-reached" }),
    ).toEqual({ failureClass: "compute_capacity_reached", failureOwner: "scient" });
    expect(
      computeToolFailure({ _tag: "ComputeGatewayError", reason: "runtime-not-found" }),
    ).toEqual({ failureClass: "compute_runtime_not_found", failureOwner: "environment" });
    expect(computeToolFailure({ _tag: "Other", reason: "capacity-reached" })).toBeUndefined();
    expect(
      computeToolFailure({ _tag: "ComputeOperationError", reason: "private text" }),
    ).toBeUndefined();
  });

  it("owns a failed package add as its own event does", () => {
    const cause = markPackageInstallFailure(new Error("private"), "network", "download");
    expect(
      computeToolFailure({
        _tag: "ComputeOperationError",
        operation: "manage",
        reason: "operation-failed",
        cause,
      }),
    ).toEqual({ failureClass: "compute_operation_failed", failureOwner: "external" });
  });

  it.effect("reports a compute tool failure with its class and owner", () =>
    Effect.gen(function* () {
      const facts = {};
      const error = withFailureClass(
        { _tag: "ScientComputeToolError", code: "compute-failed", message: "private" },
        "compute_capacity_reached",
        "scient",
      );
      yield* noteToolFailure(error).pipe(Effect.provideService(ToolFailureNote, facts));
      expect(
        scientToolOutcome({ content: [{ type: "text", text: "private" }], isError: true }, facts),
      ).toMatchObject({
        outcome: "error",
        errorCode: "compute_failed",
        failureClass: "compute_capacity_reached",
        failureOwner: "scient",
      });
    }),
  );
});

describe("notebook run analytics", () => {
  const dimensions = { trigger: "agent", mode: "fresh", parameterised: false } as const;

  it.effect("reports a run's start and outcome, with a cell's attribution when one failed", () => {
    const observed: OperationObservation[] = [];
    const observe = (input: OperationObservation) => Effect.sync(() => void observed.push(input));
    return Effect.gen(function* () {
      yield* observeNotebookRun(
        observe,
        dimensions,
        Effect.succeed({ _tag: "completed" as const, notebookSaved: true }),
        () => undefined,
      );
      yield* observeNotebookRun(
        observe,
        { ...dimensions, mode: "sweep", parameterised: true, sweepSize: 3 },
        Effect.succeed(
          failedNotebookRun(
            { failureOwner: "environment", failureCategory: "missing-dependency" },
            "A notebook cell failed.",
          ),
        ),
        () => 3,
      );
      yield* observeNotebookRun(
        observe,
        dimensions,
        Effect.fail(markNotebookRunFailure(new NotebookSetupError(), "setup-failed")),
        () => undefined,
      ).pipe(Effect.ignore);
      yield* observeNotebookRun(
        observe,
        dimensions,
        Effect.fail({
          _tag: "ComputeOperationError",
          operation: "start",
          reason: "capacity-reached",
        }),
        () => undefined,
      ).pipe(Effect.ignore);
      yield* observeNotebookRun(
        observe,
        dimensions,
        Effect.succeed(failedNotebookRun("stopped", "The notebook run was stopped.")),
        () => undefined,
      );
      // Its cells finished, but what they made was not saved.
      yield* observeNotebookRun(
        observe,
        dimensions,
        Effect.succeed(
          markNotebookRunFailure(
            { _tag: "completed" as const, notebookSaved: true, message: "private" },
            "publication-failed",
          ),
        ),
        () => undefined,
      );
      expect(observed.map((entry) => entry.status)).toEqual([
        "active",
        "completed",
        "active",
        "failed",
        "active",
        "failed",
        "active",
        "failed",
        "active",
        "cancelled",
        "active",
        "failed",
      ]);
      expect(observed[11]?.attribution).toEqual({
        failureOwner: "scient",
        failureCategory: "publication-failed",
      });
      expect(observed[3]).toMatchObject({
        operationKind: "notebook-run",
        trigger: "agent",
        attribution: { failureOwner: "environment", failureCategory: "missing-dependency" },
        details: { notebookMode: "sweep", sweepSize: 3, sweepFailed: 3 },
      });
      expect(observed[5]?.attribution).toEqual({
        failureOwner: "input",
        failureCategory: "setup-failed",
      });
      expect(observed[7]?.attribution).toEqual({
        failureOwner: "scient",
        failureCategory: "capacity-reached",
      });
    });
  });
});

describe("worktree provisioning analytics", () => {
  it.effect("reports a provisioning failure with its step and typed cause only", () => {
    const f = recorder();
    return f.provide(
      Effect.gen(function* () {
        const analytics = yield* makeWorkspacePreparationAnalytics;
        yield* analytics.start("thread-1", "agent");
        yield* analytics.finish("thread-1", {
          _tag: "failed",
          error: {
            _tag: "ThreadLaunchError",
            operation: "provision-worktree",
            cause: PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "symlink",
              pathOrDescriptor: "/Users/private/project",
            }),
          },
        });
        // No start, no outcome: a finish for a preparation this process never began.
        yield* analytics.finish("thread-2", { _tag: "completed" });
        expect(f.events.map((event) => event.name)).toEqual([
          "scient.operation.started",
          "scient.operation.failed",
        ]);
        expect(f.events[1]?.properties).toMatchObject({
          operationKind: "worktree-provision",
          trigger: "agent",
          failureOwner: "environment",
          failureCategory: "permission",
          failureStep: "provision-worktree",
          platformMethod: "symlink",
          platformReason: "PermissionDenied",
        });
        expect(values(f.events).filter((value) => PRIVATE.test(value))).toEqual([]);
      }),
    );
  });

  it.effect("passes package and runtime details through the operation observer", () => {
    const f = recorder();
    return f.provide(
      Effect.gen(function* () {
        const observe = yield* makeOperationAnalytics;
        const base = {
          key: "install",
          operationKind: "compute-package-install" as const,
          startedAt: 0,
          trigger: "user" as const,
        };
        yield* observe({ ...base, status: "active", details: { packageName: "pandas" } });
        yield* observe({
          ...base,
          status: "failed",
          finishedAt: 10,
          attribution: { failureOwner: "external", failureCategory: "network" },
          details: { packageName: "pandas", installer: "uv", installStep: "download" },
        });
        expect(f.events[1]?.properties).toMatchObject({
          operationKind: "compute-package-install",
          packageName: "pandas",
          installer: "uv",
          installStep: "download",
          failureOwner: "external",
          failureCategory: "network",
        });
      }),
    );
  });
});
