import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { AnalyticsService } from "./AnalyticsService.ts";
import { makeComputeSessionAnalytics } from "./ComputeSessionAnalytics.ts";
import { computeToolFailureClass } from "./ComputeToolFailures.ts";
import {
  computeSessionStartAttribution,
  notebookRunAttribution,
  packageInstallAttribution,
  workspacePreparationAttribution,
} from "./FailureAttribution.ts";
import {
  failedNotebookRun,
  markNotebookRunError,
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
    recordOwners: () => Effect.void,
    record: (name, properties) =>
      Effect.sync(() => {
        events.push({ name, properties: properties ?? {} });
        return true;
      }),
    flush: Effect.void,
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
          startFailure: "runtime-missing",
        });
        yield* analytics.refused({
          reason: "capacity-reached",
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
            recovered: true,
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

describe("compute failure attribution", () => {
  it.each([
    ["runtime-missing", false, "environment", "runtime-missing"],
    ["runtime-unusable", true, "scient", "runtime-unusable"],
    ["runtime-unusable", false, "environment", "runtime-unusable"],
    ["capability-missing", false, "environment", "missing-capability"],
    ["capacity-reached", false, "scient", "capacity-reached"],
    ["workspace-changed", false, "input", "workspace-changed"],
    ["operation-failed", false, "unknown", "unknown"],
  ] as const)(
    "a session start that failed for %s (managed %s)",
    (reason, managed, owner, category) => {
      expect(computeSessionStartAttribution(reason, managed)).toEqual({
        failureOwner: owner,
        failureCategory: category,
      });
    },
  );

  it("owns package install and notebook failures from their closed reasons", () => {
    expect(packageInstallAttribution("network")).toEqual({
      failureOwner: "external",
      failureCategory: "network",
    });
    expect(packageInstallAttribution("package-conflict").failureOwner).toBe("environment");
    expect(packageInstallAttribution(undefined)).toEqual({
      failureOwner: "unknown",
      failureCategory: "unknown",
    });
    expect(notebookRunAttribution("output-copy-failed").failureOwner).toBe("scient");
    expect(notebookRunAttribution("parameters-too-large").failureOwner).toBe("input");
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
      failureOwner: "scient",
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
    expect(
      workspacePreparationAttribution({ _tag: "ThreadLaunchError", operation: "run-setup-script" }),
    ).toEqual({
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
      computeToolFailureClass({ _tag: "ComputeOperationError", reason: "capacity-reached" }),
    ).toBe("compute_capacity_reached");
    expect(
      computeToolFailureClass({ _tag: "ComputeGatewayError", reason: "runtime-not-found" }),
    ).toBe("compute_runtime_not_found");
    expect(computeToolFailureClass({ _tag: "Other", reason: "capacity-reached" })).toBeUndefined();
    expect(computeToolFailureClass({ _tag: "ComputeOperationError", reason: "private text" })).toBe(
      undefined,
    );
  });

  it.effect("reports a compute tool failure with its class and owner", () =>
    Effect.gen(function* () {
      const facts = {};
      const error = withFailureClass(
        { _tag: "ScientComputeToolError", code: "compute-failed", message: "private" },
        "compute_capacity_reached",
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
        Effect.fail(markNotebookRunError(new NotebookSetupError(), "setup-failed")),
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
      ]);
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
          failureOwner: "scient",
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
