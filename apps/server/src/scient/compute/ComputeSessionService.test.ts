import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  ComputeExecutionId,
  ComputeLanguageId,
  ComputeOperationError,
  ComputeRuntimeError,
  ComputeProjectId,
  ComputeSessionId,
  ComputeTransportError,
  ComputeTransportKind,
  INITIAL_COMPUTE_SESSION_GENERATION,
  computeOutputByteLength,
  createSimulatedComputeTransport,
  type ComputeCapability,
  type ComputeChannel,
  type ComputeExecutionStatus,
  type ComputeLanguageAdapter,
  type ComputeExecutionSource,
  type ComputeOutput,
  type ComputeRuntimeIdentity,
  type ComputeRuntimeProfile,
  type ComputeRuntimeReadiness,
  type ComputeSessionRecord,
  type ComputeSessionStatus,
  type ComputeSessionStreamEvent,
  type ComputeStartSessionInput,
  type ComputeTransport,
  type SimulatedComputeExecution,
} from "@scientfactory/compute";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import { AnalyticsService } from "../../telemetry/AnalyticsService.ts";
import { failedStartOf, markComputeFailure } from "../../telemetry/ComputeFailures.ts";
import { markPackageInstallFailure } from "../../telemetry/PackageInstallAnalytics.ts";
import { ScientAnalyticsAvailability } from "../../telemetry/ScientAnalytics.ts";
import {
  ComputeSessionService,
  DEFAULT_COMPUTE_SESSION_SERVICE_OPTIONS,
  type ComputeRuntimeBinding,
  layerWithRuntimeBindings,
  type ComputeSessionServiceOptions,
} from "./ComputeSessionService.ts";
import * as LocalComputeStore from "./LocalComputeStore.ts";
import {
  ComputeWorkspaceAdmission,
  type ComputeWorkspaceReceipt,
} from "./ComputeWorkspaceAdmission.ts";
import { workspaceScopeForTest } from "../projectScope/WorkspaceBindingTestUtils.ts";
import { withoutComputeWorkspaceOwners } from "./ComputeWorkspaceLifetime.ts";
import { PRIVATE_KERNEL_STARTER } from "./KernelSpecs.ts";
import type { PythonLibraries } from "./PythonLibraries.ts";
import { makeTestAnalytics } from "../../../testkit/AnalyticsFixtures.ts";
const OBSERVED_AT = "2026-08-20T09:00:00.000Z";
const encodeUnknownJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const PROJECT_ID = ComputeProjectId.make("project-1");
const OTHER_PROJECT_ID = ComputeProjectId.make("project-2");
const SESSION_ID = ComputeSessionId.make("session-1");
const PYTHON = ComputeLanguageId.make("python");
const MATLAB = ComputeLanguageId.make("matlab");
const BRIDGE = ComputeTransportKind.make("jupyter-bridge");

const FULL_CAPABILITIES: ReadonlyArray<ComputeCapability> = [
  "execute",
  "interrupt",
  "restart",
  "shutdown",
  "variables",
];

const PROFILE: ComputeRuntimeProfile = {
  languageId: PYTHON,
  source: "path",
  executable: "/usr/bin/python3",
  languageVersion: "3.12.0",
  architecture: "arm64",
  displayName: "Python 3.12.0",
};

const IDENTITY: ComputeRuntimeIdentity = {
  languageId: PYTHON,
  transportKind: BRIDGE,
  protocolVersion: 1,
  languageVersion: "3.12.0",
  platform: "darwin-arm64",
  transportProcessId: 4242,
  runtimeProcessId: 4243,
};

const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);

const sha256 = async (bytes: Uint8Array): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"));
  return `sha256:${hex.join("")}`;
};

const PNG_HASH = await sha256(PNG_BYTES);

const streamOutput = (sequence: number, text: string): ComputeOutput => ({
  _tag: "stream",
  sequence,
  observedAt: OBSERVED_AT,
  stream: "stdout",
  text,
});

const imageOutput: ComputeOutput = {
  _tag: "image",
  sequence: 0,
  observedAt: OBSERVED_AT,
  mediaType: "image/png",
  contentHash: PNG_HASH,
  byteLength: PNG_BYTES.byteLength,
  width: 4,
  height: 3,
};

const richImageOutput: ComputeOutput = {
  _tag: "display-data",
  sequence: 0,
  observedAt: OBSERVED_AT,
  bundle: {
    representations: [
      { mediaType: "text/plain", data: { _tag: "text", text: "fallback" } },
      {
        mediaType: "image/png",
        data: { _tag: "resource", contentHash: PNG_HASH, byteLength: PNG_BYTES.byteLength },
      },
    ],
    metadataJson: null,
  },
  displayId: "display-1",
};

const chartOutput = {
  _tag: "display-data",
  sequence: 0,
  observedAt: OBSERVED_AT,
  bundle: {
    representations: [
      {
        mediaType: "application/vnd.plotly.v1+json",
        data: { _tag: "json", json: '{"data":[],"layout":{"title":"private-chart"}}' },
      },
    ],
    metadataJson: null,
  },
  displayId: "private-chart-id",
} satisfies ComputeOutput;

/**
 * The scripted runtime every test drives.
 *
 * Code is a keyword rather than a program: the coordinator never looks at what
 * it forwards, so a test that had to write real Python would only be testing
 * the adapter underneath it.
 */
const script = (code: string): SimulatedComputeExecution => {
  switch (code) {
    case "chart-then-missing":
      return {
        _tag: "completes",
        outputs: [chartOutput, { ...imageOutput, sequence: 1 }],
        outcome: "succeeded",
      };
    case "hold":
      return { _tag: "runs-until-interrupted", outputs: [streamOutput(0, "working\n")] };
    case "quiet-hold":
      return { _tag: "runs-until-interrupted", outputs: [] };
    case "boom":
      return {
        _tag: "completes",
        outputs: [],
        outcome: "failed",
        runtimeError: {
          sequence: 7,
          observedAt: OBSERVED_AT,
          report: {
            name: "ZeroDivisionError",
            value: "division by zero",
            traceback: ["Traceback (most recent call last):", "ZeroDivisionError"],
          },
        },
      };
    case "figure":
      return {
        _tag: "completes",
        outputs: [imageOutput],
        outcome: "succeeded",
        imageBytes: new Map([[0, PNG_BYTES]]),
      };
    case "rich-figure":
      return {
        _tag: "completes",
        outputs: [richImageOutput],
        outcome: "succeeded",
        resourceBytes: new Map([
          [
            0,
            [
              {
                mediaType: "image/png",
                contentHash: PNG_HASH,
                bytes: PNG_BYTES,
              },
            ],
          ],
        ]),
      };
    case "die":
      return { _tag: "loses-runtime", reason: "The kernel exited." };
    case "import-private":
    case "import-sklearn":
      return {
        _tag: "completes",
        outputs: [],
        outcome: "failed",
        runtimeError: {
          sequence: 1,
          observedAt: OBSERVED_AT,
          report: {
            name: "ModuleNotFoundError",
            value:
              code === "import-sklearn"
                ? "No module named 'sklearn'"
                : "No module named 'private_patient_study'",
            traceback: ["Traceback (most recent call last):", "ModuleNotFoundError"],
          },
        },
      };
    default:
      return { _tag: "completes", outputs: [streamOutput(0, "1\n")], outcome: "succeeded" };
  }
};

const adapterFor = (
  readiness: ComputeRuntimeReadiness,
  profiles: ReadonlyArray<ComputeRuntimeProfile> = [PROFILE],
): ComputeLanguageAdapter => ({
  languageId: PYTHON,
  transportKind: BRIDGE,
  discover: () => Effect.succeed(profiles),
  verify: (request) =>
    Effect.succeed({
      profile: request.profile,
      readiness,
      missingRequirements: readiness === "ready" ? [] : ["ipykernel"],
      message: readiness === "ready" ? null : "Install ipykernel to use this interpreter.",
      packages: [],
    }),
  prepareLaunch: (request) =>
    Effect.succeed({
      executable: request.profile.executable,
      args: ["-m", "scient_bridge"],
      cwd: request.cwd,
      environment: request.environment,
    }),
  normalizeDiagnostic: (report) => [
    {
      errorName: report.name,
      message: report.value,
      traceback: report.traceback,
      frames: [],
    },
  ],
  fingerprintEnvironment: () =>
    Effect.succeed({ hash: "sha256:environment", contributors: ["executable"] }),
});

interface HarnessOptions {
  readonly capacity?: number;
  readonly onClosed?: (sessionId: ComputeSessionId) => Effect.Effect<void>;
  readonly transformChannel?: (channel: ComputeChannel) => ComputeChannel;
  /** Fails every open once this completes, as a runtime that never answers does. */
  readonly openFails?: Effect.Effect<unknown>;
  readonly transformStore?: (
    store: LocalComputeStore.LocalComputeStore["Service"],
  ) => LocalComputeStore.LocalComputeStore["Service"];
  readonly adapter?: Partial<ComputeLanguageAdapter>;
  readonly analytics?: AnalyticsService["Service"];
  readonly runtimeProfiles?: ReadonlyArray<ComputeRuntimeProfile>;
  readonly runtimeIdentity?: ComputeRuntimeIdentity;
  readonly service?: Partial<ComputeSessionServiceOptions>;
  readonly managedRuntime?: ComputeRuntimeBinding["managedRuntime"];
  readonly libraries?: ComputeRuntimeBinding["libraries"];
}

/**
 * Rebuild the whole service over the same throwaway directory to prove recovery from disk alone,
 * with no live registry surviving the previous server run.
 */
/** Launches with a folder for added packages, as a Python session does. */
const packagesAdapter: NonNullable<HarnessOptions["adapter"]> = {
  prepareLaunch: (request) =>
    Effect.succeed({
      executable: "/bridge/python",
      args: [],
      cwd: request.cwd,
      environment: { ...request.environment, SCIENT_PYTHON_LIBRARIES: "/compute/added" },
      kernel: {
        argv: [request.profile.executable, "-c", PRIVATE_KERNEL_STARTER, "/compute/kernel"],
        language: "python",
        interruptMode: "signal",
        variablesExpression: null,
        pythonFeatures: true,
      },
    }),
};

const harness = (options: HarnessOptions = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-compute-session-" });
    const submitted: Array<string> = [];
    const opened: Array<ComputeSessionId> = [];
    const closed: Array<ComputeSessionId> = [];
    const simulated = createSimulatedComputeTransport({
      runtime: options.runtimeIdentity ?? IDENTITY,
      capabilities: FULL_CAPABILITIES,
      resolveExecution: (code) => {
        submitted.push(code);
        return script(code);
      },
    });
    const transport: ComputeTransport = {
      open: (request) => {
        opened.push(request.sessionId);
        return Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              closed.push(request.sessionId);
            }).pipe(Effect.andThen(options.onClosed?.(request.sessionId) ?? Effect.void)),
          );
          if (options.openFails !== undefined) {
            yield* options.openFails;
            return yield* new ComputeTransportError({
              operation: "handshake",
              message: "The kernel at /private/python did not answer.",
            });
          }
          const channel = yield* simulated.open(request);
          return options.transformChannel?.(channel) ?? channel;
        });
      },
    };
    // Both it.live and it.effect use this harness. Only the latter installs a TestClock.
    const withDiskClock = Effect.provideService(Clock.Clock, Clock.Clock.defaultValue());
    const serviceLayer = layerWithRuntimeBindings(
      Effect.succeed([
        {
          adapter: { ...adapterFor("ready", options.runtimeProfiles), ...options.adapter },
          transport,
          managedRuntime: options.managedRuntime,
          ...(options.libraries === undefined ? {} : { libraries: options.libraries }),
        },
      ]),
      { ...DEFAULT_COMPUTE_SESSION_SERVICE_OPTIONS, ...options.service },
      undefined,
    ).pipe(
      Layer.provide(
        Layer.succeed(HostProcess.Environment, {
          ...process.env,
          SCIENT_COMPUTE_MAX_LIVE_SESSIONS: String(options.capacity ?? 32),
        }),
      ),
      // A real Windows file lock can make an atomic rename retry while the test
      // awaits the write. Only disk writes use real time, so session age stays controlled.
      Layer.updateService(LocalComputeStore.LocalComputeStore, (store) => ({
        ...store,
        writeSession: (record) => withDiskClock(store.writeSession(record)),
        writeExecutionRequest: (...args) => withDiskClock(store.writeExecutionRequest(...args)),
        writeExecutionResult: (...args) => withDiskClock(store.writeExecutionResult(...args)),
      })),
      // Merged rather than provided, so a test can read the disk the
      // coordinator wrote to and check that the two agree.
      Layer.provideMerge(
        options.transformStore === undefined
          ? LocalComputeStore.layer
          : Layer.effect(
              LocalComputeStore.LocalComputeStore,
              Effect.map(LocalComputeStore.LocalComputeStore, options.transformStore),
            ).pipe(Layer.provide(LocalComputeStore.layer)),
      ),
      Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
      Layer.provideMerge(NodeServices.layer),
      Layer.provide(
        options.analytics
          ? Layer.mergeAll(
              Layer.succeed(AnalyticsService, options.analytics),
              Layer.succeed(ScientAnalyticsAvailability, { available: true }),
            )
          : Layer.empty,
      ),
    );
    const use = <A, E>(
      body: Effect.Effect<
        A,
        E,
        | ComputeSessionService
        | LocalComputeStore.LocalComputeStore
        | FileSystem.FileSystem
        | Scope.Scope
      >,
    ) => Effect.scoped(body.pipe(Effect.provide(serviceLayer)));
    return {
      submitted: () => [...submitted],
      opened: () => [...opened],
      closed: () => [...closed],
      use,
    };
  });

const startInput = (
  overrides: Partial<ComputeStartSessionInput> = {},
): ComputeStartSessionInput => ({
  projectId: PROJECT_ID,
  sessionId: SESSION_ID,
  languageId: PYTHON,
  label: "Analysis",
  workingDirectory: process.cwd(),
  configuredExecutable: null,
  ...overrides,
});

const waitForComputeEvent = Effect.fn("test.ComputeSessionService.waitForComputeEvent")(function* <
  A,
  E,
  R,
>(
  current: Effect.Effect<A | null, E, R>,
  match: (event: ComputeSessionStreamEvent) => A | null,
  projectId = PROJECT_ID,
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const service = yield* ComputeSessionService;
      // Subscribe before the single read; later progress comes only from the matching event.
      const events = yield* service.subscribeSessions({ projectId });
      const existing = yield* current;
      if (existing !== null) return existing;
      const completed = yield* events.pipe(
        Stream.map(match),
        Stream.filter((value) => value !== null),
        Stream.runHead,
      );
      if (Option.isNone(completed)) {
        return yield* Effect.die(
          new Error("The compute session subscription ended before the expected event."),
        );
      }
      return completed.value;
    }),
  );
});

interface SessionAddress {
  readonly projectId?: ComputeProjectId;
  readonly sessionId?: ComputeSessionId;
}

const waitForSession = Effect.fn("test.ComputeSessionService.waitForSession")(function* (
  status: ComputeSessionStatus,
  input: SessionAddress & { readonly activity?: ComputeSessionRecord["activity"] } = {},
) {
  const service = yield* ComputeSessionService;
  const projectId = input.projectId ?? PROJECT_ID;
  const sessionId = input.sessionId ?? SESSION_ID;
  const matchingSession = (session: ComputeSessionRecord | null) => {
    if (
      session === null ||
      session.projectId !== projectId ||
      session.sessionId !== sessionId ||
      session.status !== status ||
      (input.activity !== undefined && session.activity !== input.activity)
    ) {
      return null;
    }
    return session;
  };
  return yield* waitForComputeEvent(
    service.getSession({ projectId, sessionId }).pipe(Effect.map(matchingSession)),
    (event) =>
      event._tag === "session-updated" || event._tag === "session-snapshot"
        ? matchingSession(event.session)
        : null,
    projectId,
  );
});

const waitForExecution = Effect.fn("test.ComputeSessionService.waitForExecution")(function* (
  executionId: ComputeExecutionId,
  status: ComputeExecutionStatus,
  input: SessionAddress = {},
) {
  const service = yield* ComputeSessionService;
  const projectId = input.projectId ?? PROJECT_ID;
  const sessionId = input.sessionId ?? SESSION_ID;
  return yield* waitForComputeEvent(
    service
      .listExecutions({ projectId, sessionId })
      .pipe(
        Effect.map(
          (executions) =>
            executions.find(
              (execution) =>
                execution.request.executionId === executionId &&
                execution.result?.status === status,
            ) ?? null,
        ),
      ),
    (event) =>
      event._tag === "execution-updated" &&
      event.projectId === projectId &&
      event.sessionId === sessionId &&
      event.execution.request.executionId === executionId &&
      event.execution.result?.status === status
        ? event.execution
        : null,
    projectId,
  );
});

const executionAt = (executionId: ComputeExecutionId, status: string) =>
  Effect.gen(function* () {
    const service = yield* ComputeSessionService;
    const executions = yield* service.listExecutions({
      projectId: PROJECT_ID,
      sessionId: SESSION_ID,
    });
    const execution = executions.find((entry) => entry.request.executionId === executionId);
    return execution?.result?.status === status ? execution : null;
  });

const submit = (
  code: string,
  id: string,
  generation = INITIAL_COMPUTE_SESSION_GENERATION,
  source: ComputeExecutionSource = { _tag: "console" },
) =>
  Effect.gen(function* () {
    const service = yield* ComputeSessionService;
    return yield* service.submitExecution({
      projectId: PROJECT_ID,
      sessionId: SESSION_ID,
      executionId: ComputeExecutionId.make(id),
      expectedGeneration: generation,
      code,
      source,
    });
  });

const journalEvents = Effect.gen(function* () {
  const service = yield* ComputeSessionService;
  const journal = yield* service.listJournal({ projectId: PROJECT_ID, sessionId: SESSION_ID });
  return journal.map((entry) => entry.event);
});

const outputsOf = (executionId: ComputeExecutionId | null) =>
  Effect.gen(function* () {
    const service = yield* ComputeSessionService;
    return yield* service.listOutputs({
      projectId: PROJECT_ID,
      sessionId: SESSION_ID,
      executionId,
    });
  });

const start = Effect.gen(function* () {
  const service = yield* ComputeSessionService;
  return yield* service.startSession(startInput());
});

describe("compute workspace ownership", () => {
  const receipt = (id = "workspace-a", root = process.cwd()): ComputeWorkspaceReceipt => ({
    scope: workspaceScopeForTest(id, root),
    assertCurrent: Effect.void,
  });

  it.effect("isolates every session operation between roots sharing a logical project UUID", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      const owner = receipt();
      const path = yield* Path.Path;
      const other = receipt("workspace-b", path.join(process.cwd(), "other"));
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start.pipe(Effect.provideService(ComputeWorkspaceAdmission, owner));
          const command = {
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          };
          const denied: Array<
            Effect.Effect<unknown, ComputeOperationError, ComputeSessionService>
          > = [
            service.getSession(command),
            service.listExecutions(command),
            service.listOutputs({ ...command, executionId: null }),
            service.listJournal(command),
            submit("must not run", "cross-root"),
            service.cancelExecution({
              ...command,
              executionId: ComputeExecutionId.make("cross-root"),
            }),
            service.interruptSession(command),
            service.inspectVariables(command),
            service.restartSession(command),
            service.stopSession(command),
            service.startSession(startInput({ workingDirectory: other.scope.workspaceRoot })),
          ];
          for (const operation of denied) {
            const error = yield* operation.pipe(
              Effect.asVoid,
              Effect.provideService(ComputeWorkspaceAdmission, other),
              Effect.flip,
            );
            expect(error.reason).toBe("workspace-changed");
          }
          expect(
            yield* service
              .listSessions({ projectId: PROJECT_ID })
              .pipe(Effect.provideService(ComputeWorkspaceAdmission, other)),
          ).toEqual([]);
          expect(yield* service.listSessions({ projectId: PROJECT_ID })).toEqual([]);
          const otherSession = ComputeSessionId.make("other-session");
          yield* service
            .startSession(
              startInput({ sessionId: otherSession, workingDirectory: other.scope.workspaceRoot }),
            )
            .pipe(Effect.provideService(ComputeWorkspaceAdmission, other));
          for (const [authority, sessionId] of [
            [owner, SESSION_ID],
            [other, otherSession],
          ] as const) {
            const sessions = yield* service
              .listSessions({ projectId: PROJECT_ID })
              .pipe(Effect.provideService(ComputeWorkspaceAdmission, authority));
            expect(sessions.map((session) => session.sessionId)).toEqual([sessionId]);
            let checks = 0;
            const events = yield* service.subscribeSessions({ projectId: PROJECT_ID }).pipe(
              Effect.provideService(ComputeWorkspaceAdmission, {
                ...authority,
                assertCurrent: Effect.sync(() => {
                  checks++;
                }),
              }),
            );
            checks = 0;
            const initial = yield* Stream.runCollect(Stream.take(events, 1));
            expect(initial.length).toBe(1);
            expect(initial[0]).toMatchObject({ session: { sessionId } });
            // Only this root's snapshot needs an authority check at delivery.
            expect(checks).toBe(1);
          }
          expect(test.submitted()).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("never dispatches queued code after the captured workspace authority changes", () =>
    Effect.gen(function* () {
      let valid = true;
      const owner = receipt();
      const captured = {
        ...owner,
        assertCurrent: Effect.suspend(() =>
          valid
            ? Effect.void
            : Effect.fail(
                new ComputeOperationError({
                  operation: "submit",
                  reason: "workspace-changed",
                  message: "Workspace replaced",
                }),
              ),
        ),
      };
      const closed = yield* Deferred.make<void>();
      const test = yield* harness({
        onClosed: () => Deferred.succeed(closed, undefined).pipe(Effect.asVoid),
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const store = yield* LocalComputeStore.LocalComputeStore;
          yield* start.pipe(Effect.provideService(ComputeWorkspaceAdmission, captured));
          yield* submit("hold", "active").pipe(
            Effect.provideService(ComputeWorkspaceAdmission, owner),
          );
          yield* waitForExecution(ComputeExecutionId.make("active"), "running").pipe(
            Effect.provideService(ComputeWorkspaceAdmission, owner),
          );
          yield* submit("must not run", "queued").pipe(
            Effect.provideService(ComputeWorkspaceAdmission, owner),
          );
          valid = false;
          yield* service
            .interruptSession({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            })
            .pipe(Effect.provideService(ComputeWorkspaceAdmission, owner));
          yield* Deferred.await(closed);
          expect((yield* store.loadSession(PROJECT_ID, SESSION_ID))?.status).toBe("lost");
          expect(test.submitted()).toEqual(["hold"]);
          expect(test.closed()).toEqual([SESSION_ID]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps cleanup blocked until physical runtime shutdown finishes", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const test = yield* harness({
        transformChannel: (channel) => ({
          ...channel,
          shutdown: (input) =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(finish)),
              Effect.andThen(channel.shutdown(input)),
            ),
        }),
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          let removed = 0;
          const cleanup = withoutComputeWorkspaceOwners(
            process.cwd(),
            Effect.sync(() => {
              removed++;
            }),
          );
          yield* start;
          yield* cleanup;
          expect(removed).toBe(0);
          const stopping = yield* service
            .stopSession({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          yield* cleanup;
          expect(removed).toBe(0);
          yield* Deferred.succeed(finish, undefined);
          yield* Fiber.join(stopping);
          expect(test.closed()).toEqual([SESSION_ID]);
          yield* cleanup;
          expect(removed).toBe(1);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("compute runtime inspection", () => {
  it.effect("Automatic inspection and start use the ready runtime, not the first one found", () =>
    Effect.gen(function* () {
      const unready: ComputeRuntimeProfile = { ...PROFILE, executable: "/usr/local/bin/python3" };
      const managed: ComputeRuntimeProfile = {
        ...PROFILE,
        source: "managed",
        executable: "/scient/managed/python",
      };
      const discoveries: Array<boolean | undefined> = [];
      const check = (profile: ComputeRuntimeProfile) =>
        Effect.succeed({
          profile,
          readiness:
            profile.executable === unready.executable
              ? ("missing-requirement" as const)
              : ("ready" as const),
          missingRequirements: [],
          message: null,
          packages: [],
        });
      const test = yield* harness({
        runtimeProfiles: [unready, managed],
        adapter: {
          discover: (request) =>
            Effect.sync(() => discoveries.push(request.refresh)).pipe(
              Effect.as([unready, managed]),
            ),
          assess: check,
          verify: (request) => check(request.profile),
        },
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const inspect = (refresh: boolean | "snapshot") =>
            service.inspectRuntimes({
              projectRoot: null,
              workingDirectory: process.cwd(),
              configuredExecutables: {},
              refresh,
              languageIds: new Set([PYTHON]),
            });
          const [python] = yield* inspect(true);
          expect(python?.selection).toEqual({
            mode: "automatic",
            executable: managed.executable,
            problem: null,
          });
          expect(python?.runtimes.map((runtime) => runtime.profile.executable)).toEqual([
            managed.executable,
            unready.executable,
          ]);
          // Reopening is served from the last inspection without discovering again.
          yield* inspect(false);
          expect(discoveries).toEqual([true]);
          // Agent lookups need fresh files without clearing the host-wide verification cache.
          yield* inspect("snapshot");
          expect(discoveries).toEqual([true, false]);
          const session = yield* service.startSession(startInput());
          expect(session.runtime?.executable).toBe(managed.executable);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a failed check as a failure, never as nothing installed", () =>
    Effect.gen(function* () {
      const test = yield* harness({
        adapter: {
          discover: () =>
            Effect.fail(
              new ComputeRuntimeError({ operation: "discover", message: "Probe host crashed." }),
            ),
        },
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const [python] = yield* service.inspectRuntimes({
            projectRoot: null,
            workingDirectory: process.cwd(),
            configuredExecutables: {},
            refresh: true,
          });
          expect(python).toMatchObject({ runtimes: [], failure: "Probe host crashed." });
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("does not remove a managed runtime while a live session uses its language", () =>
    Effect.gen(function* () {
      let removals = 0;
      const managedStatus = {
        installed: true,
        selection: "managed" as const,
        updateAvailable: false,
        runtimeVersion: "Python 3.12.13",
        toolkitRevision: "test",
        operation: null,
        failureMessage: null,
      };
      const test = yield* harness({
        managedRuntime: {
          isRemoving: () => false,
          status: () => Effect.succeed(managedStatus),
          manage: (action) =>
            Effect.sync(() => {
              if (action === "remove") removals += 1;
              return managedStatus;
            }),
          cancel: () => Effect.succeed(managedStatus),
        },
      });

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          const blocked = yield* Effect.flip(service.manageRuntime(PYTHON, "remove"));
          expect(blocked.reason).toBe("operation-failed");
          expect(blocked.message).toContain("Stop live python sessions");
          expect(removals).toBe(0);

          yield* service.stopSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });
          yield* service.manageRuntime(PYTHON, "remove");
          expect(removals).toBe(1);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

/** A session a previous server left open. */
const leftoverSession: ComputeSessionRecord = {
  sessionId: SESSION_ID,
  projectId: OTHER_PROJECT_ID,
  label: "Analysis",
  owner: { _tag: "agent", threadId: "a" as never },
  languageId: PYTHON,
  transportKind: BRIDGE,
  workingDirectory: process.cwd(),
  runtime: PROFILE,
  identity: IDENTITY,
  environmentFingerprint: null,
  generation: INITIAL_COMPUTE_SESSION_GENERATION,
  status: "ready",
  activity: "idle",
  activeExecutionId: null,
  pendingCount: 0,
  storage: { status: "retained", outputBytes: 0, imageBytes: 0, totalBytes: 0, removedAt: null },
  createdAt: OBSERVED_AT,
  lastActivityAt: OBSERVED_AT,
  closedAt: null,
  lostReason: null,
};

const analyticsFixture = () => {
  const events: { name: string; properties: Readonly<Record<string, unknown>> | undefined }[] = [];
  const service = AnalyticsService.of({
    ...makeTestAnalytics(),
    record: (name, properties) =>
      Effect.sync(() => {
        events.push({ name, properties });
        return true;
      }),
    flush: Effect.void,
  });
  return { events, service };
};

describe("interactive capture analytics", () => {
  it.effect.each(
    ([["chart-then-missing", "succeeded", "failed", 1, 1, "missing-resource"]] as const).map(
      ([code, outcome, expected, retained, rejected, reason]) => ({
        caseTitle: `captures ${code} as ${expected} independently of ${outcome} execution`,
        code,
        outcome,
        expected,
        retained,
        rejected,
        reason,
      }),
    ),
  )("$caseTitle", ({ code, outcome, expected, retained, rejected, reason }) =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({ analytics: f.service });
      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit(code, "private-output-execution");
          yield* waitForExecution(ComputeExecutionId.make("private-output-execution"), outcome);
        }),
      );
      const captures = f.events.filter(
        (event) => event.properties?.operationKind === "compute-artifact",
      );
      expect(captures.map((event) => event.name)).toEqual([
        "scient.operation.started",
        `scient.operation.${expected}`,
      ]);
      expect(captures[1]?.properties).toEqual({
        operationKind: "compute-artifact",
        trigger: "other",
        durationMs: expect.any(Number),
        failureClass: "unknown",
        captureSchemaVersion: 2,
        captureSource: "interactive",
        captureOutcome:
          rejected > 0
            ? retained > 0
              ? "partial"
              : "failed"
            : retained > 0
              ? "retained"
              : "unobserved",
        captureCoverage: "unavailable",
        captureReason: reason,
        retainedOutputCount: retained,
        rejectedOutputCount: rejected,
        // Missing and mismatched resources are Scient's own capture failures.
        ...(expected === "failed" ? { failureOwner: "scient", failureCategory: reason } : {}),
      });
      expect(yield* encodeUnknownJson(f.events)).not.toMatch(
        /private-|project-1|session-1|sha256:|display-1|print\(1\)/u,
      );
      expect(test.submitted()).toEqual([code]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute session analytics", () => {
  const named = (events: ReturnType<typeof analyticsFixture>["events"], kind: string) =>
    events.filter(
      (event) =>
        event.properties?.operationKind === kind ||
        (kind === "ended" && event.name === "compute.session.ended"),
    );

  it.effect("reports a session's start, its runtime, its runs and why it ended", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({ analytics: f.service });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          yield* submit("import-sklearn", "missing-public");
          yield* waitForExecution(ComputeExecutionId.make("missing-public"), "failed");
          yield* submit("import-private", "missing-private");
          yield* waitForExecution(ComputeExecutionId.make("missing-private"), "failed");
          yield* service.stopSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: session.generation,
          });
        }),
      );
      const sessions = named(f.events, "compute-session");
      expect(sessions.map((event) => event.name)).toEqual([
        "scient.operation.started",
        "scient.operation.completed",
      ]);
      expect(sessions[1]?.properties).toMatchObject({
        trigger: "user",
        actor: "user",
        language: "python",
        sessionKind: "console",
        lifetime: "session",
        runtimeSource: "path",
        runtimeVersion: "3.12.0",
        runtimeOrigin: "none",
        runtimeArchitecture: "arm64",
      });
      const runs = named(f.events, "compute-run").filter(
        (event) => event.name === "scient.operation.failed",
      );
      expect(runs.map((event) => event.properties)).toEqual([
        expect.objectContaining({
          lifetime: "session",
          runtimeVersion: "3.12.0",
          failureOwner: "environment",
          failureCategory: "missing-dependency",
          missingPackage: "scikit-learn",
        }),
        expect.objectContaining({ missingPackage: "unlisted" }),
      ]);
      expect(named(f.events, "ended").map((event) => event.properties)).toEqual([
        expect.objectContaining({ endReason: "stopped", sessionKind: "console" }),
      ]);
      expect(yield* encodeUnknownJson(f.events)).not.toMatch(
        /private_patient|\/usr\/bin|Analysis|project-1|session-1/u,
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("settles a notebook after a refused dispatch and runs the queued console command", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const sending = yield* Deferred.make<void>();
      const refuse = yield* Deferred.make<void>();
      const test = yield* harness({
        analytics: f.service,
        transformChannel: (channel) => ({
          ...channel,
          execute: (request) =>
            request.code === "x = 1"
              ? Deferred.succeed(sending, undefined).pipe(
                  Effect.andThen(Deferred.await(refuse)),
                  Effect.andThen(
                    Effect.fail(
                      new ComputeTransportError({ operation: "execute", message: "Refused" }),
                    ),
                  ),
                )
              : channel.execute(request),
        }),
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          const address = { projectId: PROJECT_ID, sessionId: SESSION_ID };
          const id = ComputeExecutionId.make("first");
          const batch = yield* service
            .submitExecutions({
              ...address,
              submissions: ["x = 1", "print(x)"].map((code, index) => ({
                ...address,
                expectedGeneration: session.generation,
                executionId: index === 0 ? id : ComputeExecutionId.make("last"),
                code,
                source: {
                  _tag: "document",
                  origin: "cell",
                  path: "study.ipynb",
                  cell: String(index),
                  bufferState: "saved",
                  revision: null,
                  range: null,
                  notebookBatch: { id, mode: "all", index, count: 2 },
                },
              })),
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(sending);
          yield* submit("print(1)", "console");
          yield* Deferred.succeed(refuse, undefined);
          yield* Fiber.join(batch);
          expect((yield* service.getSession(address))?.lastNotebookBatch).toMatchObject({
            status: "failed",
            failedCell: 1,
            notRun: 1,
          });
          yield* waitForExecution(ComputeExecutionId.make("console"), "succeeded");
        }),
      );
      expect(test.submitted()).toEqual(["print(1)"]);
      expect(
        named(f.events, "compute-run").filter((event) => event.name !== "scient.operation.started"),
      ).toMatchObject([
        {
          name: "scient.operation.failed",
          properties: { failureOwner: "scient", failureCategory: "dispatch" },
        },
        { name: "scient.operation.cancelled" },
        { name: "scient.operation.completed" },
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("reports a reclaimed session and a start refused by a full host", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({ analytics: f.service, capacity: 1 });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* service.startSession(
            startInput({
              sessionId: ComputeSessionId.make("script"),
              owner: { _tag: "file", path: "private/a.py" },
            }),
          );
          yield* TestClock.adjust("1 minute");
          // The idle script tab makes room for the Console.
          yield* service.startSession(startInput({ sessionId: ComputeSessionId.make("console") }));
          // Nothing idle is left to reclaim for an agent's session.
          const refused = yield* service
            .startSession(
              startInput({
                sessionId: ComputeSessionId.make("agent"),
                owner: { _tag: "agent", threadId: "thread-private" as never },
                requester: "agent",
              }),
            )
            .pipe(Effect.flip);
          expect(refused.reason).toBe("capacity-reached");
        }),
      );
      // The Console is still running when the service closes, as when Scient quits.
      expect(named(f.events, "ended").map((event) => event.properties)).toEqual([
        expect.objectContaining({ endReason: "reclaimed", sessionKind: "file", idleMs: 60_000 }),
        expect.objectContaining({ endReason: "app-quit", sessionKind: "console" }),
      ]);
      const failed = named(f.events, "compute-session").filter(
        (event) => event.name === "scient.operation.failed",
      );
      expect(failed.map((event) => event.properties)).toEqual([
        expect.objectContaining({
          trigger: "agent",
          sessionKind: "agent",
          failureOwner: "scient",
          failureCategory: "capacity-reached",
          failureStep: "admission",
          capacityLimit: 1,
          capacityIdle: 0,
          capacityKept: 1,
        }),
      ]);
      expect(yield* encodeUnknownJson(f.events)).not.toMatch(/private|thread-/u);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  const chat = (threadId: string, sessionId: string) =>
    startInput({
      sessionId: ComputeSessionId.make(sessionId),
      owner: { _tag: "agent", threadId: threadId as never },
      requester: "agent",
    });
  const completedStarts = (events: ReturnType<typeof analyticsFixture>["events"]) =>
    named(events, "compute-session")
      .filter((event) => event.name === "scient.operation.completed")
      .map((event) => event.properties);

  it.effect(
    "counts an agent session closed for room, and the chat's next one that replaces it",
    () =>
      Effect.gen(function* () {
        const f = analyticsFixture();
        const test = yield* harness({ analytics: f.service, capacity: 1 });
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            yield* service.startSession(chat("private-a", "first"));
            yield* TestClock.adjust("2 hours");
            yield* service.startSession(chat("private-b", "other"));
            yield* TestClock.adjust("20 minutes");
            yield* service.startSession(chat("private-a", "second"));
            yield* TestClock.adjust("20 minutes");
            const third = yield* service.startSession(chat("private-c", "third"));
            yield* service.stopSession({
              projectId: PROJECT_ID,
              sessionId: third.sessionId,
              expectedGeneration: third.generation,
            });
          }),
        );
        expect(completedStarts(f.events)).toEqual([
          expect.not.objectContaining({ replacesReclaimed: true }),
          expect.not.objectContaining({ replacesReclaimed: true }),
          expect.objectContaining({ replacesReclaimed: true, idleMs: 7_200_000 }),
          expect.not.objectContaining({ replacesReclaimed: true }),
        ]);
        expect(named(f.events, "ended").map((event) => event.properties)).toEqual([
          expect.objectContaining({
            endReason: "reclaimed",
            sessionKind: "agent",
            idleMs: 7_200_000,
          }),
          expect.objectContaining({ endReason: "reclaimed", idleMs: 1_200_000 }),
          expect.objectContaining({ endReason: "reclaimed", idleMs: 1_200_000 }),
          expect.objectContaining({ endReason: "stopped", sessionKind: "agent" }),
        ]);
        expect(yield* encodeUnknownJson(f.events)).not.toMatch(/private|"(?:first|second)"/u);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("still counts the replacement when Scient restarted in between", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({ analytics: f.service, capacity: 1 });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* service.startSession(chat("private-a", "first"));
          yield* TestClock.adjust("2 hours");
          yield* service.startSession(startInput({ sessionId: ComputeSessionId.make("console") }));
        }),
      );
      f.events.length = 0;
      yield* test.use(
        Effect.gen(function* () {
          yield* (yield* ComputeSessionService).startSession(chat("private-a", "second"));
        }),
      );
      const [replacement] = completedStarts(f.events);
      expect(replacement).toMatchObject({ replacesReclaimed: true });
      expect(replacement).not.toHaveProperty("idleMs");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  // regression: the record names its runtime only once it opens, so Scient's own Python failing to
  // open was reported as the person's environment, with no runtime at all.
  it.effect.each([
    { source: "managed" as const, owner: "scient" },
    { source: "path" as const, owner: "unknown" },
  ])("owns a $source runtime that will not open as $owner, for the session and its run", (entry) =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const submitted = yield* Deferred.make<void>();
      const test = yield* harness({
        analytics: f.service,
        openFails: Deferred.await(submitted),
        runtimeProfiles: [{ ...PROFILE, source: entry.source }],
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const starting = yield* service
            .startSession(startInput({ requester: "agent" }))
            .pipe(Effect.flip, Effect.forkScoped);
          yield* waitForSession("starting");
          yield* submit("print(1)", "waiting");
          yield* Deferred.succeed(submitted, undefined);
          yield* Fiber.join(starting);
          yield* waitForExecution(ComputeExecutionId.make("waiting"), "cancelled");
        }),
      );
      // What the agent's own call reports, though the session's record never got its runtime.
      expect(failedStartOf(SESSION_ID)?.facts).toMatchObject({
        failureStep: "connection",
        runtimeSource: entry.source,
        runtimeVersion: "3.12.0",
      });
      const failure = {
        runtimeSource: entry.source,
        runtimeVersion: "3.12.0",
        failureOwner: entry.owner,
        failureCategory: "runtime-start",
        failureStep: "connection",
      };
      const sessions = named(f.events, "compute-session");
      expect(sessions.map((event) => event.name)).toEqual([
        "scient.operation.started",
        "scient.operation.failed",
      ]);
      expect(sessions[1]?.properties).toMatchObject({ ...failure, actor: "agent" });
      expect(named(f.events, "compute-run").at(-1)).toMatchObject({
        name: "scient.operation.failed",
        properties: failure,
      });
      expect(named(f.events, "ended")).toEqual([]);
      expect(yield* encodeUnknownJson(f.events)).not.toMatch(/private/u);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("names the step a start failed at when a person's Python cannot be launched", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({
        analytics: f.service,
        adapter: {
          prepareLaunch: () =>
            Effect.fail(
              markComputeFailure(
                new ComputeRuntimeError({ operation: "prepare", message: "dns error" }),
                { attribution: { failureOwner: "external", failureCategory: "network" } },
              ),
            ),
        },
      });
      yield* test.use(Effect.flip(start));
      expect(named(f.events, "compute-session").at(-1)).toMatchObject({
        name: "scient.operation.failed",
        properties: {
          runtimeSource: "path",
          failureStep: "launch",
          failureOwner: "external",
          failureCategory: "network",
        },
      });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "says which runtime a check refused and how it was chosen, or that none was found",
    () =>
      Effect.gen(function* () {
        const f = analyticsFixture();
        const refused = yield* harness({
          analytics: f.service,
          adapter: { verify: adapterFor("missing-requirement").verify },
        });
        yield* refused.use(Effect.flip(start));
        expect(named(f.events, "compute-session").at(-1)?.properties).toMatchObject({
          failureStep: "verification",
          failureCategory: "runtime-unusable",
          runtimeProblem: "missing-requirement",
          runtimeChoice: "automatic",
          runtimesFound: 1,
          runtimeSource: "path",
          runtimeVersion: "3.12.0",
        });
        const none = yield* harness({ analytics: f.service, runtimeProfiles: [] });
        yield* none.use(Effect.flip(start));
        expect(named(f.events, "compute-session").at(-1)?.properties).toMatchObject({
          failureStep: "discovery",
          failureCategory: "runtime-missing",
          runtimeProblem: "none-found",
          runtimesFound: 0,
          runtimeSource: "unresolved",
        });
        // What the agent's tool reads to say how to add a Python.
        expect(failedStartOf(SESSION_ID)).toMatchObject({
          languageId: "python",
          managedFound: false,
          facts: { failureStep: "discovery", runtimeChoice: "automatic" },
        });
        // Scient's own Python is there and broken, though another one was tried first.
        const broken = yield* harness({
          analytics: f.service,
          runtimeProfiles: [
            PROFILE,
            { ...PROFILE, source: "managed", executable: "/managed/python" },
          ],
          adapter: { verify: adapterFor("missing-requirement").verify },
        });
        yield* broken.use(Effect.flip(start));
        expect(failedStartOf(SESSION_ID)).toMatchObject({ managedFound: true });
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  // The real store may wait before retrying a locked file on Windows.
  it.live(
    "reports an agent's notebook session as the agent's, and a finished run as completed",
    () =>
      Effect.gen(function* () {
        const f = analyticsFixture();
        const test = yield* harness({ analytics: f.service });
        const notebook = ComputeSessionId.make("notebook");
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            yield* service.startSession(
              startInput({
                runOnce: {
                  executionId: ComputeExecutionId.make("only"),
                  code: "print(1)",
                  source: { _tag: "console" },
                },
              }),
            );
            yield* waitForSession("stopped");
            const session = yield* service.startSession(
              startInput({
                sessionId: notebook,
                owner: { _tag: "file", path: "private/study.ipynb" },
                requester: "agent",
              }),
            );
            yield* service.stopSession({
              projectId: PROJECT_ID,
              sessionId: notebook,
              expectedGeneration: session.generation,
            });
          }),
        );
        expect(named(f.events, "ended").map((event) => event.properties)).toEqual([
          expect.objectContaining({
            endReason: "completed",
            sessionKind: "run-once",
            actor: "user",
          }),
          expect.objectContaining({
            endReason: "stopped",
            sessionKind: "notebook",
            actor: "agent",
          }),
        ]);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("reports one start for a run that waits for room, however often it was refused", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({ analytics: f.service, capacity: 1 });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const agent = (threadId: string, sessionId: ComputeSessionId) =>
            startInput({
              sessionId,
              requester: "agent",
              owner: { _tag: "agent", threadId: threadId as never },
            });
          const waitsForRoomMs = 30 * 60_000;
          const held = yield* service.startSession(agent("a", SESSION_ID));
          const waiting = agent("b", ComputeSessionId.make("next"));
          const refused = Effect.flip(service.startSession({ ...waiting, waitsForRoomMs }));
          // Two refusals while it waits, then room.
          yield* refused;
          yield* refused;
          expect(named(f.events, "compute-session")).toHaveLength(2);
          yield* service.stopSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: held.generation,
          });
          yield* service.startSession({ ...waiting, waitsForRoomMs });
          // One that gives up is refused once.
          const late = agent("c", ComputeSessionId.make("late"));
          yield* Effect.flip(service.startSession({ ...late, waitsForRoomMs }));
          yield* Effect.flip(service.startSession({ ...late, waitsForRoomMs: 0 }));
          // One whose wait is shorter than the time until room never waited.
          const hopeless = agent("d", ComputeSessionId.make("hopeless"));
          yield* Effect.flip(service.startSession({ ...hopeless, waitsForRoomMs: 60_000 }));
        }),
      );
      expect(
        named(f.events, "compute-session")
          .slice(2)
          .map((event) => [event.name, event.properties?.waitedForRoom]),
      ).toEqual([
        ["scient.operation.started", true],
        ["scient.operation.completed", undefined],
        ["scient.operation.started", true],
        ["scient.operation.failed", true],
        ["scient.operation.started", undefined],
        ["scient.operation.failed", undefined],
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("sends a start's outcome even when it cannot be saved", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({
        analytics: f.service,
        openFails: Effect.void,
        transformStore: (store) => ({
          ...store,
          writeSession: (record) =>
            record.status === "starting"
              ? store.writeSession(record)
              : store.writeSession({ ...record, sessionId: "\u0000" as never }),
        }),
      });
      yield* test.use(Effect.flip(start));
      expect(named(f.events, "compute-session").map((event) => event.name)).toEqual([
        "scient.operation.started",
        "scient.operation.failed",
      ]);
      expect(named(f.events, "compute-session")[1]?.properties).toMatchObject({
        failureCategory: "runtime-start",
        failureStep: "connection",
      });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("settles a crash while starting as a failed start, without the days in between", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({ analytics: f.service });
      yield* TestClock.setTime(Date.parse(OBSERVED_AT) + 3 * 86_400_000);
      yield* test.use(
        Effect.gen(function* () {
          const store = yield* LocalComputeStore.LocalComputeStore;
          for (const status of ["starting", "ready"] as const)
            yield* store.writeSession({
              ...leftoverSession,
              sessionId: ComputeSessionId.make(status),
              status,
              lastActivityAt: "2026-08-20T09:00:30.000Z",
            });
          yield* (yield* ComputeSessionService).listSessions({ projectId: OTHER_PROJECT_ID });
        }),
      );
      expect(
        f.events
          .filter((event) => event.properties?.failureCategory === "app-restart")
          .map((event) => [event.name, event.properties?.durationMs, event.properties?.recovered])
          .toSorted(),
      ).toEqual([
        ["compute.session.ended", 30_000, true],
        ["scient.operation.failed", 30_000, undefined],
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("reports where a package went, and a failed add with its step and owner", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({
        analytics: f.service,
        adapter: packagesAdapter,
        runtimeProfiles: [{ ...PROFILE, source: "managed" }],
        libraries: {
          folder: () => Effect.succeed("/compute/added"),
          add: (target: Parameters<PythonLibraries["add"]>[0]) =>
            target.distribution === "docx"
              ? Effect.fail(
                  markPackageInstallFailure(
                    new ComputeRuntimeError({ operation: "prepare", message: "private" }),
                    "runtime-changed",
                    "identify",
                  ),
                )
              : Effect.succeed({ into: "environment" as const }),
        } as unknown as PythonLibraries,
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          const add = (distribution: string) =>
            service.addPythonLibrary({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              distribution,
            });
          yield* add("scikit-learn");
          yield* Effect.flip(add("docx"));
        }),
      );
      const installs = named(f.events, "compute-package-install");
      expect(installs[1]).toMatchObject({
        name: "scient.operation.completed",
        properties: { packageName: "scikit-learn", packageDestination: "project" },
      });
      expect(installs[3]).toMatchObject({
        name: "scient.operation.failed",
        properties: {
          // `docx` on the index is not the package that provides the module `docx`.
          packageName: "unlisted",
          installer: "uv",
          installStep: "identify",
          failureCategory: "runtime-changed",
          failureOwner: "scient",
        },
      });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("reports a package added to a session that is not running as the caller's", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({ analytics: f.service });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* service
            .addPythonLibrary({
              projectId: PROJECT_ID,
              sessionId: ComputeSessionId.make("missing"),
              distribution: "private-lab-utils",
            })
            .pipe(Effect.flip);
          yield* service
            .addPythonLibrary({
              projectId: PROJECT_ID,
              sessionId: ComputeSessionId.make("missing"),
              distribution: "pandas",
            })
            .pipe(Effect.flip);
        }),
      );
      expect(
        named(f.events, "compute-package-install").map((event) => [
          event.name,
          event.properties?.packageName,
          event.properties?.failureCategory,
        ]),
      ).toEqual([
        ["scient.operation.started", "unlisted", undefined],
        ["scient.operation.failed", "unlisted", "session-not-running"],
        ["scient.operation.started", "pandas", undefined],
        ["scient.operation.failed", "pandas", "session-not-running"],
      ]);
      expect(yield* encodeUnknownJson(f.events)).not.toMatch(/private-lab/u);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute session startup", () => {
  it.effect(
    "adds a package for the session's Python with the folders its kernel reads, for that project's session only",
    () =>
      Effect.gen(function* () {
        const adds: Array<Parameters<PythonLibraries["add"]>[0]> = [];
        const test = yield* harness({
          adapter: packagesAdapter,
          libraries: {
            folder: () => Effect.succeed("/compute/added"),
            add: (target: Parameters<PythonLibraries["add"]>[0]) =>
              Effect.sync(() => {
                adds.push(target);
                return {
                  package: target.distribution,
                  python: target.executable,
                  pythonVersion: "3.13.1",
                  into: "scient" as const,
                  installed: [],
                  recorded: null,
                  note: "",
                };
              }),
          } as unknown as PythonLibraries,
        });
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            yield* service.startSession(startInput());
            yield* waitForSession("ready");
            const add = (projectId: ComputeProjectId) =>
              service.addPythonLibrary({
                projectId,
                sessionId: SESSION_ID,
                distribution: "pandas",
              });
            expect((yield* Effect.flip(add(OTHER_PROJECT_ID))).reason).toBe("session-not-found");
            yield* add(PROJECT_ID);
            yield* service.addPythonLibrary({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              distribution: "pyyaml",
              into: "auto",
            });
            const launched = {
              executable: PROFILE.executable,
              projectRoot: process.cwd(),
              launched: { folder: "/compute/added", privateFolder: "/compute/kernel" },
            };
            expect(adds).toEqual([
              { ...launched, distribution: "pandas", into: "scient" },
              { ...launched, distribution: "pyyaml", into: "auto" },
            ]);

            // A fresh file run's session, or an idle one Scient stopped, still names its Python.
            yield* service.stopSession({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            });
            yield* waitForSession("stopped");
            const added = yield* service.addPythonLibrary({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              distribution: "pymupdf",
              into: "auto",
            });
            expect(added.python).toBe(PROFILE.executable);
            expect(adds.at(-1)).toEqual({
              executable: PROFILE.executable,
              projectRoot: process.cwd(),
              distribution: "pymupdf",
              into: "auto",
            });
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
  it.effect(
    "fresh runs retain output, close their runtime, and leave an interactive session untouched",
    () =>
      Effect.gen(function* () {
        const test = yield* harness();
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            const persistentId = ComputeSessionId.make("persistent");
            yield* service.startSession(startInput({ sessionId: persistentId }));
            const executionId = ComputeExecutionId.make("fresh-output");
            const admitted = yield* service.startSession(
              startInput({
                runOnce: { executionId, code: "figure", source: { _tag: "console" } },
              }),
            );
            expect(admitted.lifetime).toBe("fresh");
            // Readable while the runtime starts, before any execution record exists.
            expect(admitted.runOnceExecutionId).toBe(executionId);
            yield* waitForSession("stopped");
            expect(test.closed()).toEqual([SESSION_ID]);
            expect(
              (yield* service.getSession({ projectId: PROJECT_ID, sessionId: persistentId }))
                ?.status,
            ).toBe("ready");
            const executions = yield* service.listExecutions({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
            });
            expect(executions).toHaveLength(1);
            expect(executions[0]?.result?.status).toBe("succeeded");
            const outputs = yield* service.listOutputs({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              executionId,
            });
            expect(outputs.outputs.length).toBeGreaterThan(0);
            expect(test.submitted()).toEqual(["figure"]);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("records and runs an agent session owned by a delegated task", () =>
    Effect.gen(function* () {
      // A delegate_task call without clientRequestId: two UUIDs, encoded twice, as on 2026-11.
      const commandId = CommandId.make(
        "command:mcp:cfa2a2a9-0676-4514-8bcc-e48299b33d35:delegate-task:166310fb-5d83-4e12-b995-b8ae95ab4d13",
      );
      const threadId = IdAllocator.derive.delegatedTaskThread({ commandId });
      // Host thread ids are unbounded; this one is past the 128 characters an entity id allows.
      expect(threadId.length).toBeGreaterThan(128);
      const test = yield* harness();
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const started = yield* service.startSession(
            startInput({ owner: { _tag: "agent", threadId } }),
          );
          expect(started.owner).toEqual({ _tag: "agent", threadId });
          yield* waitForSession("ready");
          yield* service.submitExecution({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            executionId: ComputeExecutionId.make("delegated-run"),
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            code: "print(1)",
            source: { _tag: "console" },
            actor: { _tag: "agent", threadId },
          });
          const finished = yield* waitForExecution(
            ComputeExecutionId.make("delegated-run"),
            "succeeded",
          );
          expect(finished.request.actor).toEqual({ _tag: "agent", threadId });
          const store = yield* LocalComputeStore.LocalComputeStore;
          expect((yield* store.loadSession(PROJECT_ID, SESSION_ID))?.owner).toEqual({
            _tag: "agent",
            threadId,
          });
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("a full host ends the session idle longest instead of refusing the next run", () =>
    Effect.gen(function* () {
      const test = yield* harness({ capacity: 2 });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const oldest = ComputeSessionId.make("oldest");
          const newer = ComputeSessionId.make("newer");
          const owner = { _tag: "file" as const, path: "a.py" };
          yield* service.startSession(startInput({ sessionId: oldest, owner }));
          yield* TestClock.adjust("1 minute");
          yield* service.startSession(startInput({ sessionId: newer, owner }));
          yield* TestClock.adjust("1 minute");
          const third = yield* service.startSession(
            startInput({ sessionId: ComputeSessionId.make("third") }),
          );
          expect(third.status).toBe("ready");
          const sessions = yield* service.listSessions({ projectId: PROJECT_ID });
          const status = (sessionId: ComputeSessionId) =>
            sessions.find((session) => session.sessionId === sessionId)?.status;
          expect(status(oldest)).toBe("stopped");
          expect(status(newer)).toBe("ready");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("a full host leaves Consoles and notebooks alone", () =>
    Effect.gen(function* () {
      const test = yield* harness({ capacity: 2 });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const held = [
            startInput({ sessionId: ComputeSessionId.make("console") }),
            startInput({
              sessionId: ComputeSessionId.make("notebook"),
              owner: { _tag: "file", path: "study.ipynb" },
            }),
          ];
          yield* Effect.forEach(held, service.startSession);
          expect(
            (yield* Effect.flip(
              service.startSession(startInput({ sessionId: ComputeSessionId.make("next") })),
            )).reason,
          ).toBe("capacity-reached");
          const sessions = yield* service.listSessions({ projectId: PROJECT_ID });
          expect(sessions.every((session) => session.status === "ready")).toBe(true);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  // regression: two idle agent chats on an 8 GB machine made a person's own Run fail.
  it.effect("a person's run takes the slot of an idle agent session, even a recent one", () =>
    Effect.gen(function* () {
      const test = yield* harness({ capacity: 3 });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const agent = ComputeSessionId.make("agent");
          yield* Effect.forEach(
            [
              startInput({ sessionId: ComputeSessionId.make("console") }),
              startInput({
                sessionId: ComputeSessionId.make("notebook"),
                owner: { _tag: "file", path: "study.ipynb" },
              }),
              startInput({ sessionId: agent, owner: { _tag: "agent", threadId: "a" as never } }),
            ],
            service.startSession,
          );
          yield* TestClock.adjust("1 minute");
          const next = yield* service.startSession(
            startInput({
              sessionId: ComputeSessionId.make("next"),
              owner: { _tag: "file", path: "analysis.py" },
            }),
          );
          expect(next.status).toBe("ready");
          const sessions = yield* service.listSessions({ projectId: PROJECT_ID });
          const byId = new Map(sessions.map((session) => [session.sessionId, session] as const));
          expect(byId.get(agent)).toMatchObject({
            status: "stopped",
            lostReason: "Closed to make room for another session.",
          });
          expect(byId.get(ComputeSessionId.make("console"))?.status).toBe("ready");
          expect(byId.get(ComputeSessionId.make("notebook"))?.status).toBe("ready");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("an agent leaves another chat's session alone while that chat is using it", () =>
    Effect.gen(function* () {
      const test = yield* harness({ capacity: 1 });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const first = ComputeSessionId.make("agent-a");
          yield* service.startSession(
            startInput({ sessionId: first, owner: { _tag: "agent", threadId: "a" as never } }),
          );
          yield* TestClock.adjust("2 minutes");
          const second = startInput({
            sessionId: ComputeSessionId.make("agent-b"),
            requester: "agent",
            owner: { _tag: "agent", threadId: "b" as never },
          });
          // Without the guard the two chats would close each other's session on every call.
          const refused = yield* Effect.flip(service.startSession(second));
          expect(refused.reason).toBe("capacity-reached");
          expect(refused.message).toContain(
            "Stop a session you no longer need, or try again in 8 minutes.",
          );
          expect(
            (yield* service.getSession({ projectId: PROJECT_ID, sessionId: first }))?.status,
          ).toBe("ready");
          yield* TestClock.adjust("10 minutes");
          expect((yield* service.startSession(second)).status).toBe("ready");
          expect(
            (yield* service.getSession({ projectId: PROJECT_ID, sessionId: first }))?.status,
          ).toBe("stopped");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("an idle agent session stays open for as long as nothing needs its slot", () =>
    Effect.gen(function* () {
      const test = yield* harness({ capacity: 1 });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* service.startSession(
            startInput({ owner: { _tag: "agent", threadId: "a" as never }, requester: "agent" }),
          );
          yield* TestClock.adjust("48 hours");
          expect(
            (yield* service.getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID }))?.status,
          ).toBe("ready");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "the agent session idle longest gives way first, before a researcher's script tab",
    () =>
      Effect.gen(function* () {
        const test = yield* harness({ capacity: 3 });
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            const script = ComputeSessionId.make("script");
            const older = ComputeSessionId.make("agent-older");
            const newer = ComputeSessionId.make("agent-newer");
            yield* service.startSession(
              startInput({ sessionId: script, owner: { _tag: "file", path: "analysis.py" } }),
            );
            for (const [sessionId, threadId] of [
              [older, "a"],
              [newer, "b"],
            ] as const) {
              yield* TestClock.adjust("1 minute");
              yield* service.startSession(
                startInput({
                  sessionId,
                  owner: { _tag: "agent", threadId: threadId as never },
                  requester: "agent",
                }),
              );
            }
            yield* TestClock.adjust("15 minutes");
            yield* service.startSession(
              startInput({
                sessionId: ComputeSessionId.make("next"),
                owner: { _tag: "agent", threadId: "c" as never },
                requester: "agent",
              }),
            );
            const sessions = yield* service.listSessions({ projectId: PROJECT_ID });
            const status = (sessionId: ComputeSessionId) =>
              sessions.find((session) => session.sessionId === sessionId)?.status;
            expect(status(older)).toBe("stopped");
            expect(status(newer)).toBe("ready");
            expect(status(script)).toBe("ready");
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("an agent running a notebook leaves another chat's session alone too", () =>
    Effect.gen(function* () {
      const test = yield* harness({ capacity: 1 });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* service.startSession(
            startInput({ owner: { _tag: "agent", threadId: "a" as never }, requester: "agent" }),
          );
          yield* TestClock.adjust("2 minutes");
          // The notebook's session belongs to its file, so only the requester says who is asking.
          const notebook = startInput({
            sessionId: ComputeSessionId.make("notebook"),
            owner: { _tag: "file", path: "study.ipynb" },
          });
          const refused = yield* Effect.flip(
            service.startSession({ ...notebook, requester: "agent" }),
          );
          expect(refused.reason).toBe("capacity-reached");
          expect((yield* service.startSession(notebook)).requester).toBe("person");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("never takes an agent session's slot while a package is being added to it", () =>
    Effect.gen(function* () {
      const installing = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const test = yield* harness({
        capacity: 1,
        adapter: packagesAdapter,
        libraries: {
          folder: () => Effect.succeed("/compute/added"),
          add: (target: Parameters<PythonLibraries["add"]>[0]) =>
            Deferred.succeed(installing, undefined).pipe(
              Effect.andThen(Deferred.await(finish)),
              Effect.as({
                package: target.distribution,
                python: target.executable,
                pythonVersion: "3.13.1",
                into: "scient" as const,
                installed: [],
                recorded: null,
                note: "",
              }),
            ),
        } as unknown as PythonLibraries,
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* service.startSession(
            startInput({ owner: { _tag: "agent", threadId: "a" as never }, requester: "agent" }),
          );
          yield* waitForSession("ready");
          const status = service
            .getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID })
            .pipe(Effect.map((session) => session?.status));
          const add = yield* service
            .addPythonLibrary({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              distribution: "pandas",
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(installing);
          yield* TestClock.adjust("2 hours");
          const next = startInput({
            sessionId: ComputeSessionId.make("next"),
            owner: { _tag: "agent", threadId: "b" as never },
            requester: "agent",
          });
          expect((yield* Effect.flip(service.startSession(next))).reason).toBe("capacity-reached");
          yield* Deferred.succeed(finish, undefined);
          yield* Fiber.join(add);
          // Idle counts from the end of the install, not from the last run before it.
          yield* TestClock.adjust("5 minutes");
          expect((yield* Effect.flip(service.startSession(next))).message).toContain(
            "try again in 5 minutes",
          );
          expect(yield* status).toBe("ready");
          yield* TestClock.adjust("5 minutes");
          expect((yield* service.startSession(next)).status).toBe("ready");
          expect(yield* status).toBe("stopped");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("never adds a package for a session whose start chose no Python", () =>
    Effect.gen(function* () {
      const adds: Array<string> = [];
      const test = yield* harness({
        adapter: packagesAdapter,
        libraries: {
          folder: () => Effect.succeed("/compute/added"),
          add: (target: Parameters<PythonLibraries["add"]>[0]) =>
            Effect.sync(() => adds.push(target.executable)),
        } as unknown as PythonLibraries,
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* Effect.flip(
            service.startSession(startInput({ requestedExecutable: "/removed/python" })),
          );
          const refused = yield* Effect.flip(
            service.addPythonLibrary({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              distribution: "pandas",
            }),
          );
          expect(refused.reason).toBe("session-not-running");
          expect(refused.message).toContain("never chose a Python");
          expect(adds).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("does not substitute another runtime when an explicit choice disappeared", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const failure = yield* Effect.flip(
            service.startSession(startInput({ requestedExecutable: "/removed/python" })),
          );
          expect(failure.reason).toBe("runtime-missing");
          expect(failure.message).toContain("Refresh runtimes");
          expect(test.opened()).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("rejects reuse of a live session id for a different start request", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* service.startSession(startInput());
          const error = yield* Effect.flip(
            service.startSession(startInput({ configuredExecutable: "/different/python" })),
          );
          expect(error.reason).toBe("session-conflict");
          expect(test.opened()).toEqual([SESSION_ID]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute session execution", () => {
  it.effect("rejects MATLAB definition files before they reach the runtime", () =>
    Effect.gen(function* () {
      const matlabProfile: ComputeRuntimeProfile = {
        ...PROFILE,
        languageId: MATLAB,
        executable: "/Applications/MATLAB.app/bin/matlab",
        languageVersion: "R2026a",
        displayName: "MATLAB R2026a",
      };
      const test = yield* harness({
        adapter: { languageId: MATLAB },
        runtimeProfiles: [matlabProfile],
        runtimeIdentity: {
          ...IDENTITY,
          languageId: MATLAB,
          languageVersion: "R2026a",
        },
      });

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* service.startSession(startInput({ languageId: MATLAB }));
          const error = yield* Effect.flip(
            service.submitExecution({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              executionId: ComputeExecutionId.make("matlab-definition"),
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
              code: "function output = normalize(input)\noutput = input;\nend",
              source: {
                _tag: "document",
                origin: "file",
                path: "helpers/+qautils/normalize.m",
                bufferState: "saved",
                revision: "revision-1",
                range: null,
              },
            }),
          );
          expect(error).toBeInstanceOf(ComputeOperationError);
          expect(error.reason).toBe("source-not-runnable");
          expect(test.submitted()).toEqual([]);
          expect(
            yield* service.listExecutions({ projectId: PROJECT_ID, sessionId: SESSION_ID }),
          ).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("runs code, keeps its transcript, and records how it ended", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          const submitted = yield* submit("print(1)", "execution-1");
          // Nothing was ahead of it, so by the time the call returns it is on
          // its way to the runtime rather than waiting to be.
          expect(submitted.result?.status).toBe("submitting");
          expect(submitted.request.codeHash).toMatch(/^sha256:[0-9a-f]{64}$/);

          const finished = yield* waitForExecution(
            ComputeExecutionId.make("execution-1"),
            "succeeded",
          );
          expect(finished.result?.outcome).toBe("succeeded");
          expect(finished.result?.outputCount).toBe(1);
          expect(finished.result?.outputBytes).toBe(
            computeOutputByteLength(streamOutput(0, "1\n")),
          );
          expect(finished.result?.truncated).toBe(false);
          expect(finished.result?.startedAt).not.toBeNull();
          expect(finished.result?.finishedAt).not.toBeNull();
          expect(finished.result?.queuePosition).toBeNull();

          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(transcript.corruptLineCount).toBe(0);
          expect(transcript.outputs).toEqual([streamOutput(0, "1\n")]);

          const session = yield* waitForSession("ready", { activity: "idle" });
          expect(yield* journalEvents).toEqual([
            "session-created",
            "session-ready",
            "execution-submitted",
            "execution-started",
            "execution-finished",
          ]);
          expect(session.activity).toBe("idle");
          expect(session.activeExecutionId).toBeNull();
          expect(session.pendingCount).toBe(0);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("interrupts the running execution and then runs what was waiting", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          yield* submit("hold", "execution-1");
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "running");
          yield* submit("print(1)", "execution-2");

          yield* service.cancelExecution({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            executionId: ComputeExecutionId.make("execution-1"),
            expectedGeneration: session.generation,
          });

          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "cancelled");
          // The queue moves on by itself; nothing has to ask it to.
          const second = yield* waitForExecution(
            ComputeExecutionId.make("execution-2"),
            "succeeded",
          );
          expect(second.result?.outputCount).toBe(1);
          expect(test.submitted()).toEqual(["hold", "print(1)"]);
          // What the interrupted execution produced before it stopped is kept.
          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(transcript.outputs).toEqual([streamOutput(0, "working\n")]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("records a runtime error where it happened and names the failure", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("boom", "execution-1");

          const failed = yield* waitForExecution(ComputeExecutionId.make("execution-1"), "failed");
          expect(failed.result?.outcome).toBe("failed");
          expect(failed.result?.failureReason).toBe("ZeroDivisionError: division by zero");
          expect(failed.result?.diagnostics).toEqual([
            {
              errorName: "ZeroDivisionError",
              message: "division by zero",
              traceback: ["Traceback (most recent call last):", "ZeroDivisionError"],
              frames: [],
            },
          ]);

          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          // The diagnostic sits at the sequence the runtime reported, so it
          // reads where the failure actually happened.
          expect(transcript.outputs).toEqual([
            {
              _tag: "diagnostic",
              sequence: 7,
              observedAt: OBSERVED_AT,
              diagnostic: {
                errorName: "ZeroDivisionError",
                message: "division by zero",
                traceback: ["Traceback (most recent call last):", "ZeroDivisionError"],
                frames: [],
              },
            },
          ]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("stores every rich resource before publishing the bundle that names it", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          yield* submit("rich-figure", "execution-1");
          const finished = yield* waitForExecution(
            ComputeExecutionId.make("execution-1"),
            "succeeded",
          );
          expect(finished.result?.imageCount).toBe(1);
          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(transcript.outputs).toEqual([richImageOutput]);
          const resolved = yield* service.resolveOutputImage({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            executionId: ComputeExecutionId.make("execution-1"),
            contentHash: PNG_HASH,
          });
          expect(resolved).toMatchObject({
            mediaType: "image/png",
            contentHash: PNG_HASH,
            byteLength: PNG_BYTES.byteLength,
          });
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps a notebook run's output until its notebook has taken it", () =>
    Effect.gen(function* () {
      const oneOutput = computeOutputByteLength(streamOutput(0, "1\n"));
      const test = yield* harness({
        service: { maximumSessionOutputBytes: oneOutput * 2 - 1 },
      });
      const first = ComputeExecutionId.make("execution-1");

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          yield* submit("print(1)", "execution-1", INITIAL_COMPUTE_SESSION_GENERATION, {
            _tag: "document",
            origin: "cell",
            path: "study.ipynb",
            bufferState: "saved",
            revision: null,
            range: null,
            cell: "c1",
          });
          yield* waitForExecution(first, "succeeded");
          yield* submit("print(1)", "execution-2");
          yield* waitForExecution(ComputeExecutionId.make("execution-2"), "succeeded");
          expect((yield* outputsOf(first)).outputs).toEqual([streamOutput(0, "1\n")]);

          yield* service.settledRunRecorded(SESSION_ID, first);
          yield* submit("print(1)", "execution-3");
          yield* waitForExecution(ComputeExecutionId.make("execution-3"), "succeeded");
          expect((yield* outputsOf(first)).outputs[0]).toMatchObject({
            _tag: "system",
            event: "output-truncated",
          });
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("stops a notebook's queued cells when one of its cells does not succeed", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      const cell = (path: string, id: string): ComputeExecutionSource => ({
        _tag: "document",
        origin: "cell",
        path,
        bufferState: "saved",
        revision: null,
        range: null,
        cell: id,
      });

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          yield* submit("quiet-hold", "first", undefined, cell("a.ipynb", "1"));
          yield* waitForExecution(ComputeExecutionId.make("first"), "running");
          yield* submit("print(1)", "second", undefined, cell("a.ipynb", "2"));
          yield* submit("print(1)", "other-notebook", undefined, cell("b.ipynb", "1"));
          yield* submit("print(1)", "console");

          yield* service.interruptSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });

          yield* waitForExecution(ComputeExecutionId.make("second"), "cancelled");
          yield* waitForExecution(ComputeExecutionId.make("other-notebook"), "succeeded");
          yield* waitForExecution(ComputeExecutionId.make("console"), "succeeded");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps a finished execution id immutable and idempotent", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          const first = yield* submit("print(1)", "execution-1");
          const finished = yield* waitForExecution(
            ComputeExecutionId.make("execution-1"),
            "succeeded",
          );
          const retried = yield* submit("print(1)", "execution-1");
          expect(retried).toEqual(finished);
          expect(retried.request.submittedAt).toBe(first.request.submittedAt);
          expect(test.submitted()).toEqual(["print(1)"]);

          const conflict = yield* Effect.flip(submit("print(2)", "execution-1"));
          expect(conflict.reason).toBe("execution-conflict");
          expect(test.submitted()).toEqual(["print(1)"]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute session generations", () => {
  it.effect("restarts into a new generation, clears the queue, and keeps the history", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          yield* submit("print(1)", "execution-1");
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "succeeded");
          yield* submit("hold", "execution-2");
          yield* waitForExecution(ComputeExecutionId.make("execution-2"), "running");
          yield* submit("print(1)", "execution-3");

          const restarted = yield* service.restartSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: session.generation,
          });
          expect(restarted.status).toBe("ready");
          expect(restarted.generation).toBe(session.generation + 1);
          expect(restarted.activeExecutionId).toBeNull();
          expect(restarted.pendingCount).toBe(0);

          // What was waiting never ran, because it was written for a namespace
          // that no longer exists.
          yield* waitForExecution(ComputeExecutionId.make("execution-3"), "cancelled");
          yield* waitForExecution(ComputeExecutionId.make("execution-2"), "cancelled");
          expect(test.submitted()).toEqual(["print(1)", "hold"]);

          // The history of the generation that ended is still the session's.
          const succeeded = yield* executionAt(ComputeExecutionId.make("execution-1"), "succeeded");
          expect(succeeded).not.toBeNull();
          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(transcript.outputs).toEqual([streamOutput(0, "1\n")]);
          expect(yield* journalEvents).toContain("session-restarted");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses every mutating command that names a generation that has been replaced", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          const stale = session.generation;
          yield* service.restartSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: stale,
          });

          const sessionCommand = {
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: stale,
          };
          const errors = [
            yield* Effect.flip(submit("print(1)", "execution-1", stale)),
            yield* Effect.flip(
              service.cancelExecution({
                ...sessionCommand,
                executionId: ComputeExecutionId.make("execution-1"),
              }),
            ),
            yield* Effect.flip(service.interruptSession(sessionCommand)),
            yield* Effect.flip(service.restartSession(sessionCommand)),
            yield* Effect.flip(service.stopSession(sessionCommand)),
          ];
          expect(errors.map((error) => error.reason)).toEqual([
            "generation-stale",
            "generation-stale",
            "generation-stale",
            "generation-stale",
            "generation-stale",
          ]);
          expect(errors[0]?.operation).toBe("submit");
          // Refusing is not the same as breaking: the session is still usable.
          const current = yield* waitForSession("ready");
          expect(current.generation).toBe(stale + 1);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute session endings", () => {
  it.effect("stops a session, measures what it left behind, and refuses later commands", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          yield* submit("print(1)", "execution-1");
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "succeeded");

          const stopped = yield* service.stopSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: session.generation,
          });
          expect(stopped.status).toBe("stopped");
          expect(stopped.closedAt).not.toBeNull();
          expect(stopped.lostReason).toBeNull();
          expect(stopped.storage.totalBytes).toBeGreaterThan(0);
          expect(yield* journalEvents).toContain("session-stopping");
          expect(yield* journalEvents).toContain("session-stopped");

          const error = yield* Effect.flip(submit("print(1)", "execution-2"));
          expect(error.reason).toBe("session-terminal");
          // A stopped session is still readable; only its runtime is gone.
          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(transcript.outputs).toEqual([streamOutput(0, "1\n")]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("records a lost runtime and everything it was running", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("die", "execution-1");

          const lost = yield* waitForSession("lost");
          expect(lost.lostReason).toBe("The kernel exited.");
          expect(lost.closedAt).not.toBeNull();
          expect(lost.activeExecutionId).toBeNull();
          const execution = yield* waitForExecution(ComputeExecutionId.make("execution-1"), "lost");
          expect(execution.result?.outcome).toBeNull();
          expect(execution.result?.failureReason).toBe("The kernel exited.");
          expect(yield* journalEvents).toContain("session-lost");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute session recovery", () => {
  // regression: a session claimed "ready" for weeks with no process behind it, because nothing
  // opened its project again and recovery waited for someone to.
  it.effect("settles every project's leftover sessions at startup, opened or not", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      yield* test.use(
        Effect.gen(function* () {
          yield* (yield* LocalComputeStore.LocalComputeStore).writeSession(leftoverSession);
        }),
      );
      yield* test.use(
        Effect.gen(function* () {
          const store = yield* LocalComputeStore.LocalComputeStore;
          // Only the other project is used; the stale one is read from disk, never through the
          // service, so nothing but the startup pass can settle it.
          yield* (yield* ComputeSessionService).listSessions({ projectId: PROJECT_ID });
          yield* TestClock.adjust("5 seconds");
          yield* (yield* ComputeSessionService).startupRecovered;
          expect(yield* store.loadSession(OTHER_PROJECT_ID, SESSION_ID)).toMatchObject({
            status: "lost",
            lostReason: "The server restarted while this session was running.",
          });
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("reports what a previous run left behind as lost, and replays none of it", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      // A crash, written the only way it can be observed: records that never
      // reached a terminal status.
      yield* test.use(
        Effect.gen(function* () {
          const store = yield* LocalComputeStore.LocalComputeStore;
          const interrupted: ComputeSessionRecord = {
            sessionId: SESSION_ID,
            projectId: PROJECT_ID,
            label: "Analysis",
            languageId: PYTHON,
            transportKind: BRIDGE,
            workingDirectory: process.cwd(),
            runtime: PROFILE,
            identity: IDENTITY,
            environmentFingerprint: null,
            generation: INITIAL_COMPUTE_SESSION_GENERATION,
            status: "ready",
            activity: "busy",
            activeExecutionId: ComputeExecutionId.make("execution-1"),
            pendingCount: 1,
            storage: {
              status: "retained",
              outputBytes: 0,
              imageBytes: 0,
              totalBytes: 0,
              removedAt: null,
            },
            createdAt: OBSERVED_AT,
            lastActivityAt: OBSERVED_AT,
            closedAt: null,
            lostReason: null,
          };
          yield* store.writeSession(interrupted);
          for (const [executionId, status] of [
            ["execution-1", "running"],
            ["execution-2", "queued"],
          ] as const) {
            yield* store.writeExecutionRequest(PROJECT_ID, {
              executionId: ComputeExecutionId.make(executionId),
              sessionId: SESSION_ID,
              generation: INITIAL_COMPUTE_SESSION_GENERATION,
              code: "hold",
              codeHash: "sha256:hold",
              source: { _tag: "console" },
              submittedAt: OBSERVED_AT,
              environmentFingerprint: null,
            });
            yield* store.writeExecutionResult(PROJECT_ID, SESSION_ID, {
              executionId: ComputeExecutionId.make(executionId),
              status,
              outcome: null,
              queuePosition: status === "queued" ? 1 : null,
              startedAt: status === "running" ? OBSERVED_AT : null,
              finishedAt: null,
              diagnostics: [],
              outputCount: 0,
              imageCount: 0,
              outputBytes: 0,
              truncated: false,
              failureReason: null,
            });
          }
          yield* store.appendOutputs({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            executionId: ComputeExecutionId.make("execution-1"),
            outputs: [streamOutput(0, "working\n")],
          });
        }),
      );

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const sessions = yield* service.listSessions({ projectId: PROJECT_ID });
          expect(sessions).toHaveLength(1);
          expect(sessions[0]?.status).toBe("lost");
          expect(sessions[0]?.lostReason).toBe(
            "The server restarted while this session was running.",
          );
          expect(sessions[0]?.activeExecutionId).toBeNull();
          expect(sessions[0]?.pendingCount).toBe(0);
          expect(sessions[0]?.closedAt).not.toBeNull();

          const executions = yield* service.listExecutions({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
          });
          const byId = new Map(
            executions.map((execution) => [execution.request.executionId, execution] as const),
          );
          // What was in flight is lost; what was still waiting never ran.
          expect(byId.get(ComputeExecutionId.make("execution-1"))?.result).toMatchObject({
            status: "lost",
            outcome: null,
            failureReason: "The server restarted while this session was running.",
            // Counted from the transcript rather than trusted from a result
            // file that was being written when the server stopped.
            outputCount: 1,
            outputBytes: computeOutputByteLength(streamOutput(0, "working\n")),
          });
          expect(byId.get(ComputeExecutionId.make("execution-2"))?.result).toMatchObject({
            status: "cancelled",
            outcome: "cancelled",
            queuePosition: null,
          });
          expect(yield* journalEvents).toEqual(["session-recovered"]);

          // The only thing worse than telling a user their code did not run is
          // running it again without being asked.
          expect(test.submitted()).toEqual([]);
          expect(test.opened()).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute session subscriptions", () => {
  it.effect("hands a subscriber a snapshot and then only its own project's events", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const events = yield* service.subscribeSessions({ projectId: PROJECT_ID });

          // A subscription buffers from the moment it is opened, so what
          // happens next is what a live client would have been sent.
          yield* service.startSession(
            startInput({
              projectId: OTHER_PROJECT_ID,
              sessionId: ComputeSessionId.make("session-other"),
            }),
          );
          yield* start;

          const observed = Array.from(yield* events.pipe(Stream.take(2), Stream.runCollect));
          // Another project's session is not this subscriber's business, so the
          // first two events it sees are its own session starting.
          expect(
            observed.map((event) =>
              event._tag === "session-updated" ? event.session.status : event._tag,
            ),
          ).toEqual(["starting", "ready"]);
          for (const event of observed) {
            expect(event._tag === "session-updated" ? event.session.projectId : null).toBe(
              PROJECT_ID,
            );
          }
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
