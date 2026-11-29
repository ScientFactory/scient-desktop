import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  ComputeExecutionId,
  ComputeLanguageId,
  ComputeOperationError,
  ComputeRuntimeError,
  ComputeTransportError,
  ComputeProjectId,
  ComputeSessionId,
  ComputeToolkitId,
  ComputeTransportKind,
  INITIAL_COMPUTE_SESSION_GENERATION,
  MAXIMUM_PENDING_COMPUTE_EXECUTIONS,
  computeOutputByteLength,
  nextComputeSessionGeneration,
  createSimulatedComputeTransport,
  type ComputeCapability,
  type ComputeChannel,
  type ComputeDiagnosticContext,
  type ComputeExecutionStatus,
  type ComputeLanguageAdapter,
  type ComputeExecutionSource,
  type ComputeOutput,
  type ComputeRuntimeIdentity,
  type ComputeRuntimeProfile,
  type ComputeRuntimeReadiness,
  type ComputeManagedRuntimeStatus,
  type ComputeSessionRecord,
  type ComputeSessionStatus,
  type ComputeSessionStreamEvent,
  type ComputeStartSessionInput,
  type ComputeTransport,
  type SimulatedComputeExecution,
} from "@scientfactory/compute";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import { AnalyticsService } from "../../telemetry/AnalyticsService.ts";
import {
  type AnalyticsAvailability,
  ScientAnalyticsAvailability,
} from "../../telemetry/ScientAnalytics.ts";
import {
  ComputeSessionService,
  DEFAULT_COMPUTE_SESSION_SERVICE_OPTIONS,
  recordExecutionSource,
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
import { normalizePythonDiagnostic } from "./PythonDiagnostic.ts";
import { PRIVATE_KERNEL_STARTER } from "./KernelSpecs.ts";
import type { PythonLibraries } from "./PythonLibraries.ts";
import {
  ComputeProjectOutputObserver,
  type ComputeProjectOutputObserverPort,
  type ComputeProjectOutputWatch,
} from "./ComputeProjectOutputObserver.ts";

const fakeProjectOutputs = (
  collect: ComputeProjectOutputWatch["collect"],
): ComputeProjectOutputObserverPort => ({
  watch: (projectRoot) =>
    Effect.succeed({
      ready: Effect.void,
      begin: Effect.succeed({ projectRoot, startedAt: 0, mark: null }),
      collect,
    }),
});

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

const clearOutput = (sequence: number): ComputeOutput => ({
  _tag: "clear-output",
  sequence,
  observedAt: OBSERVED_AT,
  wait: false,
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
    case "chart":
      return { _tag: "completes", outputs: [chartOutput], outcome: "succeeded" };
    case "chart-then-failure":
      return { _tag: "completes", outputs: [chartOutput], outcome: "failed" };
    case "chart-then-missing":
      return {
        _tag: "completes",
        outputs: [chartOutput, { ...imageOutput, sequence: 1 }],
        outcome: "succeeded",
      };
    case "chart-hold":
      return { _tag: "runs-until-interrupted", outputs: [chartOutput] };
    case "chart-updates":
      return {
        _tag: "completes",
        outputs: Array.from({ length: 50 }, (_, sequence) => ({
          ...chartOutput,
          _tag: "display-update" as const,
          sequence,
        })),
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
    case "phantom-rich-figure":
      return { _tag: "completes", outputs: [richImageOutput], outcome: "succeeded" };
    // A transport breaking its own contract: an image line with no bytes under
    // it. Scripted rather than hypothetical because a real one is a mislabelled
    // media type or a bug in a future adapter, and either would arrive here.
    case "phantom-figure":
      return { _tag: "completes", outputs: [imageOutput], outcome: "succeeded" };
    case "subscriber-overflow":
      return {
        _tag: "completes",
        outputs: Array.from({ length: 513 }, (_, index) => streamOutput(index, "line")),
        outcome: "succeeded",
      };
    case "flood":
      return {
        _tag: "completes",
        outputs: [
          streamOutput(0, "a".repeat(40)),
          streamOutput(1, "b".repeat(40)),
          streamOutput(2, "c".repeat(40)),
        ],
        outcome: "succeeded",
      };
    case "empty-display-flood":
      return {
        _tag: "completes",
        outputs: Array.from({ length: 50 }, (_unused, index) => clearOutput(index)),
        outcome: "succeeded",
      };
    case "die":
      return { _tag: "loses-runtime", reason: "The kernel exited." };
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

/** Reports fewer capabilities than the handshake accepted, which a session must catch. */
const withReportedCapabilities = (
  base: ComputeTransport,
  capabilities: ReadonlyArray<ComputeCapability>,
): ComputeTransport => ({
  open: (request) =>
    base.open(request).pipe(
      Effect.map((channel) => ({
        ...channel,
        events: channel.events.pipe(
          Stream.map((event) => (event._tag === "ready" ? { ...event, capabilities } : event)),
        ),
      })),
    ),
});

interface HarnessOptions {
  readonly capacity?: number;
  readonly beforeOpen?: (sessionId: ComputeSessionId) => Effect.Effect<void, never, Scope.Scope>;
  readonly onClosed?: (sessionId: ComputeSessionId) => Effect.Effect<void>;
  readonly transformChannel?: (channel: ComputeChannel) => ComputeChannel;
  readonly adapter?: Partial<ComputeLanguageAdapter>;
  readonly additionalBindings?: ReadonlyArray<ComputeRuntimeBinding>;
  readonly analytics?: AnalyticsService["Service"];
  readonly availability?: AnalyticsAvailability;
  readonly projectOutputs?: ComputeProjectOutputObserverPort;
  readonly capabilities?: ReadonlyArray<ComputeCapability>;
  readonly reportedCapabilities?: ReadonlyArray<ComputeCapability>;
  readonly readiness?: ComputeRuntimeReadiness;
  readonly runtimeProfiles?: ReadonlyArray<ComputeRuntimeProfile>;
  readonly runtimeIdentity?: ComputeRuntimeIdentity;
  readonly service?: Partial<ComputeSessionServiceOptions>;
  readonly toolkitSupport?: ComputeRuntimeBinding["toolkitSupport"];
  readonly managedRuntime?: ComputeRuntimeBinding["managedRuntime"];
  readonly libraries?: ComputeRuntimeBinding["libraries"];
  readonly connection?: "detected";
  readonly failConnection?: boolean;
}

/**
 * Rebuild the whole service over the same throwaway directory to prove recovery from disk alone,
 * with no live registry surviving the previous server run.
 */
const harness = (options: HarnessOptions = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-compute-session-" });
    const submitted: Array<string> = [];
    const opened: Array<ComputeSessionId> = [];
    const closed: Array<ComputeSessionId> = [];
    const simulated = createSimulatedComputeTransport({
      runtime: options.runtimeIdentity ?? IDENTITY,
      capabilities: options.capabilities ?? FULL_CAPABILITIES,
      resolveExecution: (code) => {
        submitted.push(code);
        return script(code);
      },
    });
    const reported = options.reportedCapabilities;
    const base = reported === undefined ? simulated : withReportedCapabilities(simulated, reported);
    const transport: ComputeTransport = {
      open: (request) => {
        opened.push(request.sessionId);
        return Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              closed.push(request.sessionId);
            }).pipe(Effect.andThen(options.onClosed?.(request.sessionId) ?? Effect.void)),
          );
          if (options.failConnection)
            return yield* new ComputeTransportError({
              operation: "handshake",
              message: "License unavailable",
            });
          if (options.beforeOpen !== undefined) yield* options.beforeOpen(request.sessionId);
          const channel = yield* base.open(request);
          return options.transformChannel?.(channel) ?? channel;
        });
      },
    };
    const serviceLayer = layerWithRuntimeBindings(
      Effect.succeed([
        {
          adapter: (() => {
            const adapter = adapterFor(options.readiness ?? "ready", options.runtimeProfiles);
            return {
              ...adapter,
              verify: (request: Parameters<typeof adapter.verify>[0]) =>
                adapter.verify(request).pipe(
                  Effect.map((result) => ({
                    ...result,
                    ...(options.connection === undefined ? {} : { connection: options.connection }),
                  })),
                ),
              ...options.adapter,
            };
          })(),
          transport,
          toolkitSupport: options.toolkitSupport,
          managedRuntime: options.managedRuntime,
          ...(options.libraries === undefined ? {} : { libraries: options.libraries }),
        },
        ...(options.additionalBindings ?? []),
      ]),
      { ...DEFAULT_COMPUTE_SESSION_SERVICE_OPTIONS, ...options.service },
      options.projectOutputs
        ? Layer.succeed(ComputeProjectOutputObserver, options.projectOutputs)
        : undefined,
    ).pipe(
      Layer.provide(
        Layer.succeed(HostProcess.Environment, {
          ...process.env,
          SCIENT_COMPUTE_MAX_LIVE_SESSIONS: String(options.capacity ?? 32),
        }),
      ),
      // Merged rather than provided, so a test can read the disk the
      // coordinator wrote to and check that the two agree.
      Layer.provideMerge(LocalComputeStore.layer),
      Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
      Layer.provideMerge(NodeServices.layer),
      Layer.provide(
        options.analytics
          ? Layer.mergeAll(
              Layer.succeed(AnalyticsService, options.analytics),
              Layer.succeed(
                ScientAnalyticsAvailability,
                options.availability ?? { available: true },
              ),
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

const sessionAt = (status: ComputeSessionStatus) =>
  Effect.gen(function* () {
    const service = yield* ComputeSessionService;
    const session = yield* service.getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID });
    return session !== null && session.status === status ? session : null;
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
      const other = receipt("workspace-b", `${process.cwd()}/other`);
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
            const events = yield* service
              .subscribeSessions({ projectId: PROJECT_ID })
              .pipe(Effect.provideService(ComputeWorkspaceAdmission, authority));
            const initial = yield* Stream.runCollect(Stream.take(events, 1));
            expect(initial.length).toBe(1);
            expect(initial[0]).toMatchObject({ session: { sessionId } });
          }
          expect(test.submitted()).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rechecks authority after discovery, before opening a runtime", () =>
    Effect.gen(function* () {
      const discovered = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      let valid = true;
      const authority = {
        ...receipt(),
        assertCurrent: Effect.suspend(() =>
          valid
            ? Effect.void
            : Effect.fail(
                new ComputeOperationError({
                  operation: "start",
                  reason: "workspace-changed",
                  message: "Workspace replaced",
                }),
              ),
        ),
      };
      const test = yield* harness({
        adapter: {
          discover: () =>
            Deferred.succeed(discovered, undefined).pipe(
              Effect.andThen(Deferred.await(resume)),
              Effect.as([PROFILE]),
            ),
        },
      });
      yield* test.use(
        Effect.gen(function* () {
          const startup = yield* start.pipe(
            Effect.provideService(ComputeWorkspaceAdmission, authority),
            Effect.forkChild,
          );
          yield* Deferred.await(discovered);
          valid = false;
          yield* Deferred.succeed(resume, undefined);
          const error = yield* Fiber.join(startup).pipe(Effect.flip);
          expect(error.reason).toBe("workspace-changed");
          expect(test.opened()).toEqual([]);
          let removable = false;
          yield* withoutComputeWorkspaceOwners(
            process.cwd(),
            Effect.sync(() => {
              removable = true;
            }),
          );
          expect(removable).toBe(true);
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

describe("compute workspace compatibility", () => {
  it.effect("protects the workspace while a temporary connection test owns a runtime", () =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const test = yield* harness({
        connection: "detected",
        beforeOpen: () =>
          Deferred.succeed(opened, undefined).pipe(Effect.andThen(Deferred.await(resume))),
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          let removed = false;
          const cleanup = withoutComputeWorkspaceOwners(
            process.cwd(),
            Effect.sync(() => {
              removed = true;
            }),
          );
          const verification = yield* service
            .verifyRuntime({
              languageId: PYTHON,
              executable: PROFILE.executable,
              workingDirectory: process.cwd(),
              refresh: true,
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(opened);
          yield* cleanup;
          expect(removed).toBe(false);
          yield* Deferred.succeed(resume, undefined);
          expect((yield* Fiber.join(verification)).connection).toBe("verified");
          yield* cleanup;
          expect(removed).toBe(true);
          expect(test.closed()).toEqual(test.opened());
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("ends a subscription when its captured workspace authority becomes stale", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      const owner: ComputeWorkspaceReceipt = {
        scope: workspaceScopeForTest("workspace-a", process.cwd()),
        assertCurrent: Effect.void,
      };
      let valid = true;
      const subscriber = {
        ...owner,
        assertCurrent: Effect.suspend(() =>
          valid
            ? Effect.void
            : Effect.fail(
                new ComputeOperationError({
                  operation: "subscribe",
                  reason: "workspace-changed",
                  message: "stale",
                }),
              ),
        ),
      };
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start.pipe(Effect.provideService(ComputeWorkspaceAdmission, owner));
          const stream = yield* service
            .subscribeSessions({ projectId: PROJECT_ID })
            .pipe(Effect.provideService(ComputeWorkspaceAdmission, subscriber));
          const first = yield* Deferred.make<void>();
          const reading = yield* Stream.runCollect(
            stream.pipe(Stream.tap(() => Deferred.succeed(first, undefined))),
          ).pipe(Effect.forkChild);
          yield* Deferred.await(first);
          valid = false;
          yield* submit("print(1)", "after-revocation").pipe(
            Effect.provideService(ComputeWorkspaceAdmission, owner),
          );
          expect(yield* Fiber.join(reading)).toHaveLength(1);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "retains legacy terminal history at its original root without adopting a live grant",
    () =>
      Effect.gen(function* () {
        const test = yield* harness();
        const authority: ComputeWorkspaceReceipt = {
          scope: workspaceScopeForTest("workspace-a", process.cwd()),
          assertCurrent: Effect.void,
        };
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            yield* start;
            expect(
              yield* service
                .listSessions({ projectId: PROJECT_ID })
                .pipe(Effect.provideService(ComputeWorkspaceAdmission, authority)),
            ).toEqual([]);
            yield* service.stopSession({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            });
          }),
        );
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            const history = yield* service
              .listSessions({ projectId: PROJECT_ID })
              .pipe(Effect.provideService(ComputeWorkspaceAdmission, authority));
            expect(history).toHaveLength(1);
            expect(history[0]?.workspace).toBeUndefined();
            const other = {
              ...authority,
              scope: workspaceScopeForTest("workspace-b", `${process.cwd()}/other`),
            };
            expect(
              yield* service
                .listSessions({ projectId: PROJECT_ID })
                .pipe(Effect.provideService(ComputeWorkspaceAdmission, other)),
            ).toEqual([]);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("partitions live sequence numbers as well as snapshots by workspace", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      const owner: ComputeWorkspaceReceipt = {
        scope: workspaceScopeForTest("workspace-a", process.cwd()),
        assertCurrent: Effect.void,
      };
      const other: ComputeWorkspaceReceipt = {
        scope: workspaceScopeForTest("workspace-b", `${process.cwd()}/other`),
        assertCurrent: Effect.void,
      };
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start.pipe(Effect.provideService(ComputeWorkspaceAdmission, owner));
          const events = yield* service
            .subscribeSessions({ projectId: PROJECT_ID })
            .pipe(Effect.provideService(ComputeWorkspaceAdmission, owner));
          yield* service
            .startSession(
              startInput({
                sessionId: ComputeSessionId.make("other"),
                workingDirectory: other.scope.workspaceRoot,
              }),
            )
            .pipe(Effect.provideService(ComputeWorkspaceAdmission, other));
          yield* submit("print(1)", "owner-output").pipe(
            Effect.provideService(ComputeWorkspaceAdmission, owner),
          );
          const received = yield* Stream.runCollect(
            events.pipe(
              Stream.filter((event) => event._tag !== "session-snapshot"),
              Stream.take(2),
            ),
          );
          expect(received.map((event) => event.eventSequence)).toEqual([0, 1]);
          for (const event of received)
            expect("session" in event ? event.session.sessionId : event.sessionId).toBe(SESSION_ID);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("compute runtime inspection", () => {
  it.effect(
    "inspects independent languages concurrently and keeps healthy rows when one fails",
    () =>
      Effect.gen(function* () {
        const otherRead = yield* Deferred.make<void>();
        const other = {
          ...adapterFor("ready"),
          languageId: ComputeLanguageId.make("matlab"),
          listInstallations: () =>
            Deferred.succeed(otherRead, undefined).pipe(
              Effect.as([
                {
                  executable: "/matlab",
                  source: "configured" as const,
                  version: "R2026a",
                  problem: null,
                },
              ]),
            ),
        };
        const test = yield* harness({
          adapter: {
            listInstallations: () =>
              Deferred.await(otherRead).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ComputeRuntimeError({
                      operation: "discover",
                      message: "Python unavailable",
                    }),
                  ),
                ),
              ),
          },
          additionalBindings: [{ adapter: other, transport: { open: () => Effect.never } }],
        });
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            const { languages: rows } = yield* service.runtimeInventory({
              configuredExecutables: {},
            });
            expect(rows[0]?.failureMessage).toBe("Python unavailable");
            expect(rows[1]?.installations[0]?.executable).toBe("/matlab");
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );
  it.effect("keeps repeated Settings inventory independent of all runtime process operations", () =>
    Effect.gen(function* () {
      let reads = 0;
      const test = yield* harness({
        adapter: {
          discover: () => Effect.never,
          verify: () => Effect.never,
          prepareLaunch: () => Effect.never,
          listInstallations: (request) =>
            Effect.sync(() => {
              reads += 1;
              expect(request.projectRoot).toBeNull();
              expect(request.configuredExecutable).toBe("/chosen/python");
              return [
                {
                  executable: "/chosen/python",
                  source: "configured" as const,
                  version: null,
                  problem: null,
                },
              ];
            }),
        },
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const input = { configuredExecutables: { [PYTHON]: "/chosen/python" } };
          const results = yield* Effect.forEach(
            Array.from({ length: 100 }),
            () => service.runtimeInventory(input),
            { concurrency: 8 },
          );
          expect(reads).toBe(100);
          expect(results.every((result) => result.languages[0]?.installations.length === 1)).toBe(
            true,
          );
          expect(results[0]?.languages[0]).not.toHaveProperty("runtimes");
          expect(reads).toBe(100);
          expect(test.opened()).toEqual([]);
          expect(test.submitted()).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps a choice remembered for this project over a machine's managed selection", () =>
    Effect.gen(function* () {
      const profile = (executable: string, source: "managed" | "configured") => ({
        languageId: PYTHON,
        source,
        executable,
        languageVersion: "3.12.0",
        architecture: null,
        displayName: executable,
      });
      const test = yield* harness({
        runtimeProfiles: [
          profile("/scient/python", "managed"),
          profile("/chosen/python", "configured"),
        ],
        adapter: { selectedExecutable: () => Effect.succeed("/scient/python") },
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const inspect = (chosenForProject: ReadonlySet<string>) =>
            service.inspectRuntimes({
              projectRoot: null,
              workingDirectory: process.cwd(),
              configuredExecutables: { python: "/chosen/python" },
              chosenForProject,
              refresh: false,
            });
          const [chosen] = yield* inspect(new Set(["python"]));
          expect(chosen?.selection?.executable).toBe("/chosen/python");
          const [machine] = yield* inspect(new Set());
          expect(machine?.selection?.executable).toBe("/scient/python");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("offers a language whose kernel appeared after startup, with no restart", () =>
    Effect.gen(function* () {
      const late = {
        adapter: { ...adapterFor("ready"), languageId: ComputeLanguageId.make("haskell") },
        transport: { open: () => Effect.never },
      } satisfies ComputeRuntimeBinding;
      let installed = false;
      const test = yield* harness({
        additionalBindings: [
          {
            ...late,
            adapter: { ...late.adapter, languageId: ComputeLanguageId.make("host") },
            lateBindings: () => Effect.succeed(installed ? [late] : []),
          },
        ],
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const known = () => service.runtimeDescriptors.map((row) => row.languageId as string);
          expect(known()).not.toContain("haskell");
          installed = true;
          yield* service.runtimeInventory({ configuredExecutables: {} });
          expect(known()).toContain("haskell");
          yield* service.runtimeInventory({ configuredExecutables: {} });
          expect(known().filter((languageId) => languageId === "haskell")).toHaveLength(1);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("retains the language row when its inventory fails or is unsupported", () =>
    Effect.gen(function* () {
      for (const adapter of [
        {},
        {
          listInstallations: () =>
            Effect.fail(
              new ComputeRuntimeError({
                operation: "discover",
                message: "Installation is inaccessible.",
              }),
            ),
        },
      ]) {
        const test = yield* harness({
          adapter: { ...adapter, discover: () => Effect.never, verify: () => Effect.never },
        });
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            const {
              languages: [row],
            } = yield* service.runtimeInventory({
              configuredExecutables: {},
            });
            expect(row?.descriptor.languageId).toBe(PYTHON);
            expect(row?.installations).toEqual([]);
            expect(row?.failureMessage).toBe(
              "listInstallations" in adapter ? "Installation is inaccessible." : null,
            );
          }),
        );
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
  it.effect("Automatic inspection and start use the ready runtime, not the first one found", () =>
    Effect.gen(function* () {
      const unready: ComputeRuntimeProfile = { ...PROFILE, executable: "/usr/local/bin/python3" };
      const managed: ComputeRuntimeProfile = {
        ...PROFILE,
        source: "managed",
        executable: "/scient/managed/python",
      };
      let discoveries = 0;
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
          discover: () => Effect.sync(() => (discoveries += 1)).pipe(Effect.as([unready, managed])),
          assess: check,
          verify: (request) => check(request.profile),
        },
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const inspect = (refresh: boolean) =>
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
          expect(discoveries).toBe(1);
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

  it.effect("keeps discovery passive and verifies a connection without retaining a session", () =>
    Effect.gen(function* () {
      const test = yield* harness({ connection: "detected" });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const inspection = yield* service.inspectRuntimes({
            projectRoot: null,
            workingDirectory: process.cwd(),
            configuredExecutables: {},
            refresh: true,
          });
          expect(inspection[0]?.runtimes[0]?.verification.connection).toBe("detected");
          expect(test.opened()).toEqual([]);
          for (let attempt = 0; attempt < 20; attempt += 1) {
            const result = yield* service.verifyRuntime({
              languageId: PYTHON,
              executable: PROFILE.executable,
              workingDirectory: process.cwd(),
              refresh: true,
            });
            expect(result).toMatchObject({ readiness: "ready", connection: "verified" });
          }
          expect(test.opened()).toHaveLength(20);
          expect(test.closed()).toEqual(test.opened());
          expect(test.submitted()).toEqual([]);
          expect(yield* service.listSessions({ projectId: PROJECT_ID })).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps verification cancellable without blocking other sessions or allowing removal",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        let removals = 0;
        const managedStatus: ComputeManagedRuntimeStatus = {
          installed: true,
          selection: "managed",
          updateAvailable: false,
          runtimeVersion: "test",
          toolkitRevision: "test",
          operation: null,
          failureMessage: null,
        };
        const test = yield* harness({
          connection: "detected",
          beforeOpen: (sessionId) =>
            sessionId.startsWith("verify-")
              ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never))
              : Effect.void,
          managedRuntime: {
            isRemoving: () => false,
            status: () => Effect.succeed(managedStatus),
            manage: () =>
              Effect.sync(() => {
                removals += 1;
                return managedStatus;
              }),
            cancel: () => Effect.succeed(managedStatus),
          },
        });
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            const verification = yield* service
              .verifyRuntime({
                languageId: PYTHON,
                executable: PROFILE.executable,
                workingDirectory: process.cwd(),
                refresh: true,
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(entered);
            expect((yield* Effect.flip(service.manageRuntime(PYTHON, "remove"))).reason).toBe(
              "operation-failed",
            );
            // A native verification has a startup slot, not the global admission lock.
            yield* start;
            yield* service.stopSession({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            });
            yield* Fiber.interrupt(verification);
            yield* service.manageRuntime(PYTHON, "remove");
            expect(removals).toBe(1);
            expect(test.closed().toSorted()).toEqual(test.opened().toSorted());
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("retains verification capacity when its process cannot be confirmed closed", () =>
    Effect.gen(function* () {
      const test = yield* harness({
        connection: "detected",
        capacity: 1,
        beforeOpen: () =>
          Effect.addFinalizer(() => Effect.die(new Error("verification cleanup failed"))),
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const verification = yield* service
            .verifyRuntime({
              languageId: PYTHON,
              executable: PROFILE.executable,
              workingDirectory: process.cwd(),
              refresh: true,
            })
            .pipe(Effect.exit);
          expect(Exit.isFailure(verification)).toBe(true);
          expect((yield* Effect.flip(service.startSession(startInput()))).reason).toBe(
            "capacity-reached",
          );
          expect(test.opened()).toHaveLength(1);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("closes every failed verification and reports a useful connection failure", () =>
    Effect.gen(function* () {
      const test = yield* harness({ connection: "detected", failConnection: true });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          for (let attempt = 0; attempt < 20; attempt += 1) {
            const result = yield* service.verifyRuntime({
              languageId: PYTHON,
              executable: PROFILE.executable,
              workingDirectory: process.cwd(),
              refresh: true,
            });
            expect(result).toMatchObject({
              readiness: "unusable",
              connection: "detected",
              message: expect.stringContaining("License unavailable"),
            });
          }
          expect(test.closed()).toEqual(test.opened());
          expect(test.closed()).toHaveLength(20);
          expect(yield* service.listSessions({ projectId: PROJECT_ID })).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps Toolkit metadata and assessment on the language binding", () =>
    Effect.gen(function* () {
      const toolkitId = ComputeToolkitId.make("test-data-toolkit");
      const descriptor = {
        toolkitId,
        languageId: PYTHON,
        displayName: "Test data Toolkit",
        summary: "A test-only capability bundle.",
        packageRequirements: [],
      };
      const test = yield* harness({
        toolkitSupport: {
          descriptors: [descriptor],
          assess: (verification) => [
            {
              toolkitId,
              runtime: verification.profile,
              readiness: "ready",
              missingRequirements: [],
            },
          ],
        },
      });

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const inspection = yield* service.inspectRuntimes({
            projectRoot: null,
            workingDirectory: process.cwd(),
            configuredExecutables: {},
            refresh: false,
          });

          expect(inspection[0]?.toolkits).toEqual([descriptor]);
          expect(inspection[0]?.runtimes[0]?.toolkits).toMatchObject([
            {
              toolkitId,
              readiness: "ready",
              runtime: { executable: PROFILE.executable },
            },
          ]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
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

  it.effect("blocks new sessions during removal and permits them after it finishes", () =>
    Effect.gen(function* () {
      let managedStatus: ComputeManagedRuntimeStatus = {
        installed: true,
        selection: "managed",
        updateAvailable: false,
        runtimeVersion: "Python 3.12.13",
        toolkitRevision: "test",
        operation: {
          operationId: "removing-python",
          action: "remove",
          phase: "removing",
          startedAt: OBSERVED_AT,
          downloadedBytes: null,
          totalBytes: null,
        },
        failureMessage: null,
      };
      const test = yield* harness({
        managedRuntime: {
          isRemoving: () => managedStatus.operation?.action === "remove",
          status: () => Effect.sync(() => managedStatus),
          manage: () => Effect.die("not used"),
          cancel: () => Effect.die("not used"),
        },
      });

      yield* test.use(
        Effect.gen(function* () {
          const blocked = yield* Effect.flip(start);
          expect(blocked.reason).toBe("runtime-unusable");
          expect(blocked.message).toContain("being removed");
          expect(test.opened()).toEqual([]);

          managedStatus = {
            ...managedStatus,
            installed: false,
            selection: "existing",
            operation: null,
          };
          expect((yield* start).status).toBe("ready");
          expect(test.opened()).toEqual([SESSION_ID]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps existing runtime discovery available when managed status fails", () =>
    Effect.gen(function* () {
      const test = yield* harness({
        managedRuntime: {
          isRemoving: () => false,
          status: () =>
            Effect.fail(
              new ComputeOperationError({
                operation: "manage",
                reason: "operation-failed",
                message: "Managed state could not be read.",
              }),
            ),
          manage: () => Effect.die("not used"),
          cancel: () => Effect.die("not used"),
        },
      });

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const inspection = yield* service.inspectRuntimes({
            projectRoot: null,
            workingDirectory: process.cwd(),
            configuredExecutables: {},
            refresh: false,
          });

          expect(inspection[0]?.runtimes[0]?.verification.readiness).toBe("ready");
          expect(inspection[0]?.managedRuntime).toMatchObject({
            installed: false,
            failureMessage: "Managed state could not be read.",
          });
          expect((yield* start).status).toBe("ready");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

const analyticsFixture = () => {
  const events: { name: string; properties: Readonly<Record<string, unknown>> | undefined }[] = [];
  const availability = { available: true };
  const service = AnalyticsService.of({
    recordOwners: () => Effect.void,
    record: (name, properties) =>
      Effect.sync(() => {
        events.push({ name, properties });
        return true;
      }),
    flush: Effect.void,
  });
  const setAvailable = (next: boolean) =>
    Effect.sync(() => {
      availability.available = next;
    });
  return { events, service, availability, setAvailable };
};

describe("interactive capture analytics", () => {
  it.effect.each(
    (
      [
        ["figure", "succeeded", "completed", 1, 0, "observation-unavailable"],
        ["rich-figure", "succeeded", "completed", 1, 0, "observation-unavailable"],
        ["chart", "succeeded", "completed", 1, 0, "observation-unavailable"],
        ["chart-updates", "succeeded", "completed", 50, 0, "observation-unavailable"],
        ["chart-then-failure", "failed", "completed", 1, 0, "observation-unavailable"],
        ["chart-then-missing", "succeeded", "failed", 1, 1, "missing-resource"],
        ["phantom-figure", "succeeded", "failed", 0, 1, "missing-resource"],
        ["phantom-rich-figure", "succeeded", "failed", 0, 1, "resource-mismatch"],
        ["print(1)", "succeeded", "skipped", 0, 0, "observation-unavailable"],
        ["empty-display-flood", "succeeded", "skipped", 0, 0, "observation-unavailable"],
        ["boom", "failed", "skipped", 0, 0, "observation-unavailable"],
        ["die", "lost", "skipped", 0, 0, "observation-unavailable"],
      ] as const
    ).map(([code, outcome, expected, retained, rejected, reason]) => ({
      caseTitle: `captures ${code} as ${expected} independently of ${outcome} execution`,
      code,
      outcome,
      expected,
      retained,
      rejected,
      reason,
    })),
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

  it.effect("records failed capture when a retained-output budget rejects a chart", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({
        analytics: f.service,
        service: { maximumExecutionOutputBytes: 1 },
      });
      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("chart", "limited-output");
          const finished = yield* waitForExecution(
            ComputeExecutionId.make("limited-output"),
            "succeeded",
          );
          expect(finished.result?.truncated).toBe(true);
        }),
      );
      expect(
        f.events
          .filter((event) => event.properties?.operationKind === "compute-artifact")
          .map((event) => event.name),
      ).toEqual(["scient.operation.started", "scient.operation.failed"]);
      expect(f.events.at(-1)?.properties).toMatchObject({
        captureReason: "output-limit",
        rejectedOutputCount: 1,
      });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect.each(
    (
      [
        ["chart-hold", "completed"],
        ["hold", "skipped"],
      ] as const
    ).map(([code, expected]) => ({
      caseTitle: `records ${expected} capture when the user interrupts ${code}`,
      code,
      expected,
    })),
  )("$caseTitle", ({ code, expected }) =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({ analytics: f.service });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          yield* submit(code, "cancel-output");
          const executionId = ComputeExecutionId.make("cancel-output");
          const outputTag = code === "chart-hold" ? "display-data" : "stream";
          yield* waitForComputeEvent(
            outputsOf(executionId).pipe(
              Effect.map(
                ({ outputs }) =>
                  outputs.find((output) => output._tag === outputTag && output.sequence === 0) ??
                  null,
              ),
            ),
            (event) =>
              event._tag === "execution-output" &&
              event.projectId === PROJECT_ID &&
              event.sessionId === SESSION_ID &&
              event.executionId === executionId
                ? (event.outputs.find(
                    (output) => output._tag === outputTag && output.sequence === 0,
                  ) ?? null)
                : null,
          );
          yield* service.interruptSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });
          yield* waitForExecution(ComputeExecutionId.make("cancel-output"), "cancelled");
        }),
      );
      expect(
        f.events
          .filter((event) => event.properties?.operationKind === "compute-artifact")
          .map((event) => event.name),
      ).toEqual(["scient.operation.started", `scient.operation.${expected}`]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("counts a project figure only after it becomes a retained execution output", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({
        analytics: f.service,
        projectOutputs: fakeProjectOutputs(() =>
          Effect.succeed({
            tables: [],
            images: [
              {
                relativePath: "private-figure.png",
                mediaType: "image/png",
                contentHash: PNG_HASH,
                bytes: PNG_BYTES,
                width: 4,
                height: 3,
              },
            ],
            warnings: [],
          }),
        ),
      });
      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("print(1)", "project-figure");
          yield* waitForExecution(ComputeExecutionId.make("project-figure"), "succeeded");
          const transcript = yield* outputsOf(ComputeExecutionId.make("project-figure"));
          expect(transcript.outputs.some((output) => output._tag === "image")).toBe(true);
        }),
      );
      expect(
        f.events
          .filter((event) => event.properties?.operationKind === "compute-artifact")
          .map((event) => event.name),
      ).toEqual(["scient.operation.started", "scient.operation.completed"]);
      expect(yield* encodeUnknownJson(f.events)).not.toMatch(
        /private|project-figure|synthetic|sha256:/u,
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps a partial project-output warning visible without reading its text", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({
        analytics: f.service,
        projectOutputs: fakeProjectOutputs(() =>
          Effect.succeed({
            images: [],
            tables: [],
            warnings: ["private project-output warning /private/path"],
          }),
        ),
      });
      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("chart", "project-warning");
          yield* waitForExecution(ComputeExecutionId.make("project-warning"), "succeeded");
        }),
      );
      expect(
        f.events
          .filter((event) => event.properties?.operationKind === "compute-artifact")
          .map((event) => event.name),
      ).toEqual(["scient.operation.started", "scient.operation.completed"]);
      expect(f.events.at(-1)?.properties).toMatchObject({
        captureOutcome: "retained",
        captureCoverage: "unavailable",
        captureReason: "observation-unavailable",
      });
      expect(yield* encodeUnknownJson(f.events)).not.toMatch(/private|project-warning|synthetic/u);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect.each(["print(1)", "chart"])(
    "separates known retained output from partial watch coverage for %s",
    (code) =>
      Effect.gen(function* () {
        const f = analyticsFixture();
        const test = yield* harness({
          analytics: f.service,
          projectOutputs: fakeProjectOutputs(() =>
            Effect.succeed({
              images: [],
              tables: [],
              warnings: ["private scan detail /private/path"],
              capture: {
                coverage: "partial",
                coverageReason: "watch-overflow",
                rejectedCount: 0,
              },
            }),
          ),
        });
        yield* test.use(
          Effect.gen(function* () {
            yield* start;
            yield* submit(code, "partial-scan");
            const result = yield* waitForExecution(
              ComputeExecutionId.make("partial-scan"),
              "succeeded",
            );
            expect(result.result?.status).toBe("succeeded");
          }),
        );
        const capture = f.events
          .filter((event) => event.properties?.operationKind === "compute-artifact")
          .at(-1);
        expect(capture).toMatchObject({
          name: code === "chart" ? "scient.operation.completed" : "scient.operation.skipped",
          properties: {
            captureOutcome: code === "chart" ? "retained" : "unobserved",
            captureCoverage: "partial",
            captureReason: "watch-overflow",
            rejectedOutputCount: 0,
          },
        });
        expect(yield* encodeUnknownJson(f.events)).not.toMatch(/private|partial-scan|synthetic/u);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect.each(
    (["unavailable", "broken"] as const).map((mode) => ({
      caseTitle: `keeps real output persistence intact with ${mode} analytics`,
      mode,
    })),
  )("$caseTitle", ({ mode }) =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      if (mode === "unavailable") yield* f.setAvailable(false);
      const test = yield* harness({
        analytics:
          mode === "broken"
            ? { ...f.service, record: () => Effect.die("private analytics error") }
            : f.service,
        availability: f.availability,
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          yield* submit("rich-figure", "untracked-output");
          yield* waitForExecution(ComputeExecutionId.make("untracked-output"), "succeeded");
          const transcript = yield* service.listOutputs({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            executionId: ComputeExecutionId.make("untracked-output"),
          });
          expect(transcript.outputs).toEqual([richImageOutput]);
        }),
      );
      expect(f.events).toHaveLength(0);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute outcome analytics", () => {
  it.effect("does not start tracking work submitted while unavailable", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      yield* f.setAvailable(false);
      const test = yield* harness({ analytics: f.service, availability: f.availability });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          yield* submit("hold", "active-before");
          yield* waitForExecution(ComputeExecutionId.make("active-before"), "running");
          yield* submit("hold", "queued-cancel");
          yield* submit("print(1)", "queued-complete");
          yield* f.setAvailable(true);
          yield* service.cancelExecution({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            executionId: ComputeExecutionId.make("queued-cancel"),
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });
          yield* service.interruptSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });
          yield* waitForExecution(ComputeExecutionId.make("queued-complete"), "succeeded");
          yield* submit("boom", "fresh-after");
          yield* waitForExecution(ComputeExecutionId.make("fresh-after"), "failed");
        }),
      );
      for (const kind of ["compute-run", "compute-artifact"]) {
        expect(
          f.events
            .filter((event) => event.properties?.operationKind === kind)
            .map((event) => event.name),
        ).toEqual([
          "scient.operation.started",
          kind === "compute-run" ? "scient.operation.failed" : "scient.operation.skipped",
        ]);
      }
      expect(f.events).toHaveLength(4);
      expect(yield* encodeUnknownJson(f.events)).not.toMatch(
        /project-1|session-1|active-before|fresh-after|queued-|print\(1\)|ZeroDivisionError|division by zero|python3/u,
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute run attribution", () => {
  it.effect.each(
    (
      [
        ["print(1)", "succeeded", "completed", undefined, undefined],
        ["boom", "failed", "failed", "code", "code-error"],
        ["die", "lost", "failed", "unknown", "runtime-exited"],
      ] as const
    ).map(([code, outcome, expected, owner, category]) => ({
      caseTitle: `labels a ${outcome} ${code} run with who owns its failure`,
      code,
      outcome,
      expected,
      owner,
      category,
    })),
  )("$caseTitle", ({ code, outcome, expected, owner, category }) =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({ analytics: f.service });
      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit(code, "private-attributed-run");
          yield* waitForExecution(ComputeExecutionId.make("private-attributed-run"), outcome);
        }),
      );
      const runs = f.events.filter((event) => event.properties?.operationKind === "compute-run");
      expect(runs.map((event) => event.name)).toEqual([
        "scient.operation.started",
        `scient.operation.${expected}`,
      ]);
      expect(runs[1]?.properties).toMatchObject({
        language: "python",
        actor: "user",
        entry: "console",
        runtimeSource: "path",
      });
      expect(runs[1]?.properties?.failureOwner).toBe(owner);
      expect(runs[1]?.properties?.failureCategory).toBe(category);
      expect(yield* encodeUnknownJson(f.events)).not.toMatch(
        /private-|ZeroDivisionError|division by zero|kernel exited/u,
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute run dispatch attribution", () => {
  it.effect("blames Scient, not the code, when the runtime never accepts a run", () =>
    Effect.gen(function* () {
      const f = analyticsFixture();
      const test = yield* harness({
        analytics: f.service,
        transformChannel: (channel) => ({
          ...channel,
          execute: () =>
            Effect.fail(
              new ComputeTransportError({ operation: "execute", message: "Bridge refused" }),
            ),
        }),
      });
      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("print(1)", "refused-run");
          yield* waitForExecution(ComputeExecutionId.make("refused-run"), "failed");
        }),
      );
      const failed = f.events.find(
        (event) =>
          event.name === "scient.operation.failed" &&
          event.properties?.operationKind === "compute-run",
      );
      expect(failed?.properties).toMatchObject({
        failureOwner: "scient",
        failureCategory: "dispatch",
      });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute session startup", () => {
  it.effect(
    "adds a package where the session's kernel reads, for that project's session only",
    () =>
      Effect.gen(function* () {
        const installs: Array<Parameters<PythonLibraries["install"]>[0]> = [];
        const test = yield* harness({
          adapter: {
            prepareLaunch: (request) =>
              Effect.succeed({
                executable: "/bridge/python",
                args: [],
                cwd: request.cwd,
                environment: { ...request.environment, SCIENT_PYTHON_LIBRARIES: "/compute/added" },
                kernel: {
                  argv: [
                    request.profile.executable,
                    "-c",
                    PRIVATE_KERNEL_STARTER,
                    "/compute/kernel",
                  ],
                  language: "python",
                  interruptMode: "signal",
                  variablesExpression: null,
                  pythonFeatures: true,
                },
              }),
          },
          libraries: {
            folder: () => Effect.succeed("/compute/added"),
            install: (target: Parameters<PythonLibraries["install"]>[0]) =>
              Effect.sync(() => {
                installs.push(target);
                return { added: [] };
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
            expect((yield* Effect.flip(add(OTHER_PROJECT_ID))).reason).toBe("session-not-running");
            yield* add(PROJECT_ID);
            expect(installs).toEqual([
              {
                executable: PROFILE.executable,
                folder: "/compute/added",
                privateFolder: "/compute/kernel",
                distribution: "pandas",
              },
            ]);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
  it.effect(
    "does not release host capacity or acknowledge shutdown after process cleanup fails",
    () =>
      Effect.gen(function* () {
        const test = yield* harness({
          capacity: 1,
          beforeOpen: () =>
            Effect.addFinalizer(() => Effect.die(new Error("simulated cleanup failure"))),
        });
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            yield* service.startSession(startInput());
            const stopped = yield* service
              .stopSession({
                projectId: PROJECT_ID,
                sessionId: SESSION_ID,
                expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
              })
              .pipe(Effect.exit);
            expect(Exit.isFailure(stopped)).toBe(true);
            expect(
              (yield* Effect.flip(
                service.startSession(
                  startInput({ sessionId: ComputeSessionId.make("must-not-admit") }),
                ),
              )).reason,
            ).toBe("capacity-reached");
            const store = yield* LocalComputeStore.LocalComputeStore;
            expect((yield* store.loadSession(PROJECT_ID, SESSION_ID))?.lostReason).toContain(
              "cleanup failed",
            );
            const observed = yield* service
              .getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID })
              .pipe(Effect.exit);
            if (Exit.isSuccess(observed)) {
              expect(observed.value?.status).toBe("stopping");
              expect(observed.value?.lostReason).toContain("cleanup failed");
            }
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

  it.effect(
    "fresh admission is idempotent and cancellable during startup without submitting code",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const test = yield* harness({
          beforeOpen: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        });
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            const input = startInput({
              runOnce: {
                executionId: ComputeExecutionId.make("fresh-cancelled"),
                code: "figure",
                source: { _tag: "console" },
              },
            });
            const admitted = yield* service.startSession(input);
            expect(admitted.status).toBe("starting");
            yield* Deferred.await(entered);
            expect((yield* service.startSession(input)).sessionId).toBe(SESSION_ID);
            const stopped = yield* service.stopSession({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: admitted.generation,
            });
            expect(stopped.status).toBe("stopped");
            expect(test.closed()).toEqual([SESSION_ID]);
            expect(test.submitted()).toEqual([]);
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "settles concurrent fresh successes and failures with exactly one execution and cleanup each",
    () =>
      Effect.gen(function* () {
        const test = yield* harness({ capacity: 20 });
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            const inputs = Array.from({ length: 16 }, (_, index) =>
              startInput({
                sessionId: ComputeSessionId.make(`stress-fresh-${index}`),
                runOnce: {
                  executionId: ComputeExecutionId.make(`stress-execution-${index}`),
                  code: index % 2 === 0 ? "figure" : "boom",
                  source: { _tag: "console" },
                },
              }),
            );
            yield* Effect.forEach(inputs, (input) => service.startSession(input), {
              concurrency: 8,
            });
            yield* Effect.forEach(
              inputs,
              (input) => waitForSession("stopped", { sessionId: input.sessionId }),
              { discard: true },
            );
            expect(yield* service.listSessions({ projectId: PROJECT_ID })).toHaveLength(16);
            for (const [index, input] of inputs.entries()) {
              const session = yield* service.getSession({
                projectId: PROJECT_ID,
                sessionId: input.sessionId,
              });
              expect(session?.status).toBe("stopped");
              const executions = yield* service.listExecutions({
                projectId: PROJECT_ID,
                sessionId: input.sessionId,
              });
              expect(executions).toHaveLength(1);
              expect(executions[0]?.result?.status).toBe(index % 2 === 0 ? "succeeded" : "failed");
            }
            expect(new Set(test.closed()).size).toBe(16);
            expect(test.submitted()).toHaveLength(16);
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

  it.effect("a full host leaves Consoles, notebooks and agents' sessions alone", () =>
    Effect.gen(function* () {
      const test = yield* harness({ capacity: 3 });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const held = [
            startInput({ sessionId: ComputeSessionId.make("console") }),
            startInput({
              sessionId: ComputeSessionId.make("notebook"),
              owner: { _tag: "file", path: "study.ipynb" },
            }),
            startInput({
              sessionId: ComputeSessionId.make("agent"),
              owner: { _tag: "agent", threadId: "thread" as never },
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

  it.effect("fresh runs use host admission limits and cannot become interactive sessions", () =>
    Effect.gen(function* () {
      const test = yield* harness({ capacity: 1 });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* service.startSession(
            startInput({
              runOnce: {
                executionId: ComputeExecutionId.make("fresh-hold"),
                code: "chart-hold",
                source: { _tag: "console" },
              },
            }),
          );
          yield* waitForExecution(ComputeExecutionId.make("fresh-hold"), "running");
          expect(
            (yield* Effect.flip(
              service.startSession(startInput({ sessionId: ComputeSessionId.make("another") })),
            )).reason,
          ).toBe("capacity-reached");
          expect(
            (yield* Effect.flip(
              service.restartSession({
                projectId: PROJECT_ID,
                sessionId: SESSION_ID,
                expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
              }),
            )).reason,
          ).toBe("session-conflict");
          expect(
            (yield* Effect.flip(
              service.submitExecution({
                projectId: PROJECT_ID,
                sessionId: SESSION_ID,
                expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
                executionId: ComputeExecutionId.make("injected"),
                code: "figure",
                source: { _tag: "console" },
              }),
            )).reason,
          ).toBe("execution-conflict");
          yield* service.cancelExecution({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            executionId: ComputeExecutionId.make("fresh-hold"),
          });
          yield* waitForSession("stopped");
          expect(test.closed()).toEqual([SESSION_ID]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps explicit session choices separate from the managed default", () =>
    Effect.gen(function* () {
      const managed: ComputeRuntimeProfile = {
        ...PROFILE,
        source: "managed",
        executable: "/scient/managed/python",
      };
      const configured: ComputeRuntimeProfile = { ...PROFILE, source: "configured" };
      const cases = [
        { requestedExecutable: undefined, expected: managed },
        { requestedExecutable: configured.executable, expected: configured },
        { requestedExecutable: "/alias/to/python", expected: configured },
        { requestedExecutable: managed.executable, expected: managed },
      ];
      for (const testCase of cases) {
        // Scient-managed Python is the user's selection; a one-run choice still overrides it.
        const test = yield* harness({
          runtimeProfiles: [managed, configured],
          adapter: { selectedExecutable: () => Effect.succeed(managed.executable) },
        });
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            if (testCase.requestedExecutable !== undefined) {
              const verified = yield* service.verifyRuntime({
                languageId: PYTHON,
                executable: testCase.requestedExecutable,
                workingDirectory: process.cwd(),
                refresh: true,
              });
              expect(verified.profile).toEqual(testCase.expected);
            }
            const request = startInput({
              configuredExecutable: "/environment/default/python",
              requestedExecutable: testCase.requestedExecutable,
            });
            const session = yield* service.startSession(request);
            expect(session.runtime).toEqual(testCase.expected);
            expect(yield* service.startSession(request)).toEqual(session);
            expect(test.opened()).toEqual([SESSION_ID]);
          }),
        );
      }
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

  it.effect("starts a session, records it, and reports the runtime it reached", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const session = yield* start;
          expect(session.status).toBe("ready");
          expect(session.identity).toEqual(IDENTITY);
          expect(session.runtime).toEqual(PROFILE);
          expect(session.generation).toBe(INITIAL_COMPUTE_SESSION_GENERATION);
          expect(session.environmentFingerprint?.hash).toBe("sha256:environment");
          expect(session.activity).toBe("idle");
          expect(yield* journalEvents).toEqual(["session-created", "session-ready"]);

          // The record a client is handed is the record on disk, not a view
          // assembled in memory.
          const store = yield* LocalComputeStore.LocalComputeStore;
          expect(yield* store.loadSession(PROJECT_ID, SESSION_ID)).toEqual(session);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("hands back the same session for a repeated start", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const first = yield* start;
          const second = yield* start;
          expect(second).toEqual(first);
          // A second runtime for the same panel would leak a process.
          expect(test.opened()).toEqual([SESSION_ID]);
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

  it.effect("admits independent live sessions in one project under simultaneous starts", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const ids = [ComputeSessionId.make("session-a"), ComputeSessionId.make("session-b")];
          const outcomes = yield* Effect.forEach(
            ids,
            (sessionId) =>
              service.startSession(startInput({ sessionId })).pipe(
                Effect.map((session) => ({ _tag: "started" as const, session })),
                Effect.catch((error) => Effect.succeed({ _tag: "failed" as const, error })),
              ),
            { concurrency: "unbounded" },
          );
          const started = outcomes.flatMap((outcome) =>
            outcome._tag === "started" ? [outcome.session] : [],
          );
          const failed = outcomes.flatMap((outcome) =>
            outcome._tag === "failed" ? [outcome.error] : [],
          );
          expect(started).toHaveLength(2);
          expect(failed).toEqual([]);
          expect(test.opened()).toHaveLength(2);

          const winner = started[0]!;
          yield* service.stopSession({
            projectId: PROJECT_ID,
            sessionId: winner.sessionId,
            expectedGeneration: winner.generation,
          });
          const next = yield* service.startSession(
            startInput({ sessionId: ComputeSessionId.make("session-c") }),
          );
          expect(next.status).toBe("ready");
          expect(test.opened()).toHaveLength(3);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("can stop a pending handshake while another tab starts and runs", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const test = yield* harness({
        beforeOpen: (id) =>
          id === SESSION_ID
            ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void,
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const opening = yield* start.pipe(Effect.flip, Effect.forkChild);
          yield* Deferred.await(entered);
          expect(
            yield* service.getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID }),
          ).toMatchObject({ status: "starting", identity: null });
          const second = yield* service.startSession(
            startInput({ sessionId: ComputeSessionId.make("parallel") }),
          );
          const stopped = yield* service.stopSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });
          expect(stopped.status).toBe("stopped");
          expect(test.closed()).toEqual([SESSION_ID]);
          expect((yield* Fiber.join(opening)).reason).toBe("session-terminal");
          yield* Deferred.succeed(release, undefined);
          yield* service.submitExecution({
            projectId: PROJECT_ID,
            sessionId: second.sessionId,
            executionId: ComputeExecutionId.make("parallel-result"),
            expectedGeneration: second.generation,
            code: "1",
            source: { _tag: "console" },
          });
          yield* waitForExecution(ComputeExecutionId.make("parallel-result"), "succeeded", {
            sessionId: second.sessionId,
          });
          const executions = yield* service.listExecutions({
            projectId: PROJECT_ID,
            sessionId: second.sessionId,
          });
          expect(executions).toHaveLength(1);
          expect(
            (yield* service.getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID }))?.status,
          ).toBe("stopped");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("retains startup ownership after the requesting client disconnects", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const test = yield* harness({
        beforeOpen: () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const caller = yield* start.pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          yield* Fiber.interrupt(caller);
          expect(
            (yield* service.getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID }))?.status,
          ).toBe("starting");
          yield* service.stopSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });
          yield* Deferred.succeed(release, undefined);
          expect(test.closed()).toEqual([SESSION_ID]);
          expect(
            (yield* service.getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID }))?.status,
          ).toBe("stopped");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("finishes an accepted Stop even when its client disconnects", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const test = yield* harness({
        transformChannel: (channel) => ({
          ...channel,
          shutdown: (input) =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(channel.shutdown(input)),
            ),
        }),
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          const closing = yield* service
            .stopSession({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          const disconnected = yield* Fiber.interrupt(closing).pipe(Effect.forkChild);
          yield* Effect.yieldNow;
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(disconnected);
          expect(test.closed()).toEqual([SESSION_ID]);
          expect(
            (yield* service.getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID }))?.status,
          ).toBe("stopped");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("stops discovery before any runtime is launched", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const test = yield* harness({
        adapter: {
          discover: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        },
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const opening = yield* start.pipe(Effect.flip, Effect.forkChild);
          yield* Deferred.await(entered);
          const stopped = yield* service.stopSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });
          expect(stopped.status).toBe("stopped");
          expect((yield* Fiber.join(opening)).reason).toBe("session-terminal");
          expect(test.opened()).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps sixteen same-project queues isolated when one context closes", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const sessions = yield* Effect.forEach(
            Array.from({ length: 16 }, (_, index) => index),
            (index) =>
              service.startSession(
                startInput({ sessionId: ComputeSessionId.make(`parallel-${index}`) }),
              ),
            { concurrency: "unbounded" },
          );
          yield* Effect.forEach(
            sessions,
            (session) =>
              Effect.gen(function* () {
                const target = {
                  projectId: PROJECT_ID,
                  sessionId: session.sessionId,
                  expectedGeneration: session.generation,
                  source: { _tag: "console" as const },
                };
                yield* service.submitExecution({
                  ...target,
                  code: "hold",
                  executionId: ComputeExecutionId.make("same-active-id"),
                });
                yield* service.submitExecution({
                  ...target,
                  code: "1",
                  executionId: ComputeExecutionId.make("same-queued-id"),
                });
              }),
            { concurrency: "unbounded" },
          );
          const closing = sessions[0]!;
          yield* service.stopSession({
            projectId: PROJECT_ID,
            sessionId: closing.sessionId,
            expectedGeneration: closing.generation,
          });
          expect(test.closed()).toEqual([closing.sessionId]);
          yield* Effect.forEach(
            sessions.slice(1),
            (session) =>
              service.interruptSession({
                projectId: PROJECT_ID,
                sessionId: session.sessionId,
                expectedGeneration: session.generation,
              }),
            { concurrency: "unbounded" },
          );
          for (const session of sessions.slice(1)) {
            yield* waitForExecution(ComputeExecutionId.make("same-queued-id"), "succeeded", {
              sessionId: session.sessionId,
            });
            const executions = yield* service.listExecutions({
              projectId: PROJECT_ID,
              sessionId: session.sessionId,
            });
            expect(executions).toHaveLength(2);
            expect(executions.every((row) => row.request.sessionId === session.sessionId)).toBe(
              true,
            );
          }
          const closedRows = yield* service.listExecutions({
            projectId: PROJECT_ID,
            sessionId: closing.sessionId,
          });
          expect(closedRows.every((row) => row.result?.status === "cancelled")).toBe(true);
        }),
      );
      expect(test.closed().length).toBe(16);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("coalesces duplicate starts while discovery is pending", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const test = yield* harness({
        beforeOpen: () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      });
      yield* test.use(
        Effect.gen(function* () {
          const first = yield* start.pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          const service = yield* ComputeSessionService;
          const compared = yield* Deferred.make<void>();
          // Admission compares the duplicate's requested executable with the reservation under the start lock.
          const second = yield* service
            .startSession({
              ...startInput(),
              get requestedExecutable() {
                Deferred.doneUnsafe(compared, Effect.void);
                return undefined;
              },
            })
            .pipe(Effect.forkChild);
          yield* Effect.raceFirst(
            Deferred.await(compared),
            Fiber.join(second).pipe(
              Effect.andThen(Effect.die("Duplicate returned before discovery finished")),
            ),
          );
          yield* Deferred.succeed(release, undefined);
          const ready = yield* Fiber.join(first);
          expect(ready.status).toBe("ready");
          expect(yield* Fiber.join(second)).toEqual(ready);
          expect(test.opened()).toEqual([SESSION_ID]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("bounds host admission and lets Stop cancel a tab waiting for a startup slot", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const test = yield* harness({
        capacity: 2,
        service: { maximumConcurrentStarts: 1 },
        beforeOpen: (id) =>
          id === SESSION_ID
            ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void,
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const first = yield* start.pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          const queuedId = ComputeSessionId.make("startup-slot-queued");
          const queued = yield* service
            .startSession(startInput({ sessionId: queuedId }))
            .pipe(Effect.flip, Effect.forkChild);
          yield* waitForSession("starting", { sessionId: queuedId });
          expect(test.opened()).toEqual([SESSION_ID]);
          const refused = yield* Effect.flip(
            service.startSession(
              startInput({
                projectId: ComputeProjectId.make("another-project"),
                sessionId: ComputeSessionId.make("beyond-capacity"),
              }),
            ),
          );
          expect(refused.reason).toBe("capacity-reached");
          const stopped = yield* service.stopSession({
            projectId: PROJECT_ID,
            sessionId: queuedId,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          });
          expect(stopped.status).toBe("stopped");
          expect((yield* Fiber.join(queued)).reason).toBe("session-terminal");
          expect(test.opened()).toEqual([SESSION_ID]);
          yield* Deferred.succeed(release, undefined);
          expect((yield* Fiber.join(first)).status).toBe("ready");
          const replacement = yield* service.startSession(
            startInput({ sessionId: ComputeSessionId.make("after-capacity-release") }),
          );
          expect(replacement.status).toBe("ready");
          expect(
            (yield* service.getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID }))?.status,
          ).toBe("ready");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("Stop is not blocked by a runtime's stalled variable inspection", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const test = yield* harness({
        transformChannel: (channel) => ({
          ...channel,
          inspectVariables: () =>
            Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        }),
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          const command = {
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          };
          const inspection = yield* service.inspectVariables(command).pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          expect((yield* service.stopSession(command)).status).toBe("stopped");
          expect(test.closed()).toEqual([SESSION_ID]);
          yield* Fiber.interrupt(inspection);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("Stop does not wait for a restarting runtime's acknowledgement", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const test = yield* harness({
        transformChannel: (channel) => ({
          ...channel,
          restart: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        }),
      });
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          yield* submit("hold", "active-before-restart");
          yield* waitForExecution(ComputeExecutionId.make("active-before-restart"), "running");
          yield* submit("1", "queued-before-restart");
          const command = {
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
          };
          const restarting = yield* service.restartSession(command).pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          expect((yield* service.stopSession(command)).status).toBe("stopped");
          expect(test.closed()).toEqual([SESSION_ID]);
          expect(test.submitted()).toEqual(["hold"]);
          const executions = yield* service.listExecutions(command);
          expect(executions.every((row) => row.result?.status === "cancelled")).toBe(true);
          yield* Fiber.interrupt(restarting);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses a language nothing is registered for", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const error = yield* Effect.flip(
            service.startSession(startInput({ languageId: ComputeLanguageId.make("r") })),
          );
          expect(error.reason).toBe("runtime-missing");
          expect(error.message).toContain("'r'");
          expect(test.opened()).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses a runtime verification says cannot be used, in its own words", () =>
    Effect.gen(function* () {
      const test = yield* harness({ readiness: "missing-requirement" });

      yield* test.use(
        Effect.gen(function* () {
          const error = yield* Effect.flip(start);
          expect(error.reason).toBe("runtime-unusable");
          expect(error.message).toBe("Install ipykernel to use this interpreter.");
          expect(test.opened()).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses a transport that will not shake hands", () =>
    Effect.gen(function* () {
      const test = yield* harness({ capabilities: ["execute"] });

      yield* test.use(
        Effect.gen(function* () {
          const error = yield* Effect.flip(start);
          expect(error.reason).toBe("transport-failed");
          expect(error.message).toContain("interrupt");
          // The accepted startup has durable failed history, never a phantom ready runtime.
          const store = yield* LocalComputeStore.LocalComputeStore;
          expect(yield* store.loadSession(PROJECT_ID, SESSION_ID)).toMatchObject({
            status: "failed",
            identity: null,
          });
          expect(test.closed()).toEqual([SESSION_ID]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("fails a session whose runtime reports it cannot do what a session needs", () =>
    Effect.gen(function* () {
      const test = yield* harness({ reportedCapabilities: ["execute", "restart", "shutdown"] });

      yield* test.use(
        Effect.gen(function* () {
          const error = yield* Effect.flip(start);
          expect(error.reason).toBe("capability-missing");
          expect(error.message).toContain("interrupt");
          const session = yield* waitForSession("failed");
          expect(session.status).toBe("failed");
          // A session that failed is not then also lost: the first ending is
          // the only one, however the runtime's stream ends afterwards.
          expect(yield* journalEvents).toEqual(["session-created", "session-failed"]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses to reuse the name of a session that has ended", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          yield* service.stopSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: session.generation,
          });

          const error = yield* Effect.flip(start);
          expect(error.reason).toBe("session-terminal");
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

  it.effect("queues a second submission behind the first and says where it is", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("hold", "execution-1");
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "running");
          const queued = yield* submit("print(1)", "execution-2");

          expect(queued.result?.status).toBe("queued");
          expect(queued.result?.queuePosition).toBe(1);
          const session = yield* waitForSession("ready");
          expect(session.activity).toBe("busy");
          expect(session.activeExecutionId).toBe(ComputeExecutionId.make("execution-1"));
          expect(session.pendingCount).toBe(1);
          // Only the running execution ever reached the runtime.
          expect(test.submitted()).toEqual(["hold"]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("cancels a queued execution without sending it to the runtime", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          yield* submit("hold", "execution-1");
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "running");
          yield* submit("print(1)", "execution-2");

          const cancelled = yield* service.cancelExecution({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            executionId: ComputeExecutionId.make("execution-2"),
            expectedGeneration: session.generation,
          });
          expect(cancelled.result?.status).toBe("cancelled");
          expect(cancelled.result?.outcome).toBe("cancelled");
          expect(test.submitted()).toEqual(["hold"]);
          const current = yield* waitForSession("ready");
          expect(current.pendingCount).toBe(0);
          expect(current.activeExecutionId).toBe(ComputeExecutionId.make("execution-1"));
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

  it.effect("interrupting an idle session is not an error", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          const current = yield* service.interruptSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: session.generation,
          });
          expect(current.status).toBe("ready");
          expect(current.activity).toBe("idle");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect(
    "retains bounded execution provenance through completion and clears it on restart",
    () =>
      Effect.gen(function* () {
        let context: ComputeDiagnosticContext | undefined;
        const sourceLimit = 4;
        const test = yield* harness({
          service: { maximumExecutionSources: sourceLimit },
          adapter: {
            normalizeDiagnostic: (report, current) => {
              context = current;
              return normalizePythonDiagnostic(
                {
                  ...report,
                  traceback: ['File "<scient-compute-source:6669727374:1>", line 1, in retained'],
                },
                current,
              );
            },
          },
        });
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            yield* start;
            const source: ComputeExecutionSource = {
              _tag: "document",
              origin: "selection",
              path: "original.py",
              bufferState: "dirty",
              revision: "revision-1",
              range: { startLine: 20, startColumn: 0, endLine: 20, endColumn: 8 },
            };
            // Subscribe before submitting so even immediate completion is retained.
            // Disk persistence is asynchronous: a fixed number of event-loop turns
            // is not a reliable completion budget on a busy CI runner.
            const submitAndComplete = (...args: Parameters<typeof submit>) =>
              Effect.scoped(
                Effect.gen(function* () {
                  const events = yield* service.subscribeSessions({ projectId: PROJECT_ID });
                  yield* submit(...args);
                  const [completed] = yield* events.pipe(
                    Stream.filter(
                      (event) =>
                        event._tag === "execution-updated" &&
                        event.execution.request.sessionId === SESSION_ID &&
                        event.execution.request.executionId === args[1] &&
                        (event.execution.result?.status === "succeeded" ||
                          event.execution.result?.status === "failed"),
                    ),
                    Stream.take(1),
                    Stream.runCollect,
                  );
                  if (completed?._tag !== "execution-updated") {
                    return yield* Effect.die(new Error("Execution completion was not delivered."));
                  }
                  return completed.execution;
                }),
              );
            const first = yield* submitAndComplete(
              "print(1)",
              "first",
              INITIAL_COMPUTE_SESSION_GENERATION,
              source,
            );
            expect(first.result?.status).toBe("succeeded");
            const failed = yield* submitAndComplete("boom", "second");
            expect(failed.result?.status).toBe("failed");
            expect(failed.result?.diagnostics[0]?.frames).toEqual([
              { relativePath: "original.py", line: 21, column: null, functionName: "retained" },
            ]);
            for (let i = 0; i < sourceLimit; i++) {
              const id = `bounded-${i}`;
              const completed = yield* submitAndComplete(
                "print(1)",
                id,
                INITIAL_COMPUTE_SESSION_GENERATION,
                source,
              );
              expect(completed.result?.status).toBe("succeeded");
            }
            const evicted = yield* submitAndComplete("boom", "after-eviction");
            expect(evicted.result?.status).toBe("failed");
            expect(context?.executionSources?.size).toBe(sourceLimit);
            expect(context?.executionSources?.has("first")).toBe(false);
            expect(evicted.result?.diagnostics[0]?.frames).toEqual([]);
            const restarted = yield* service.restartSession({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            });
            const afterRestart = yield* submitAndComplete(
              "boom",
              "after-restart",
              restarted.generation,
            );
            expect(afterRestart.result?.status).toBe("failed");
            expect(context?.executionSources?.size).toBe(0);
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

  it.effect("applies output ceilings to runtime diagnostics", () =>
    Effect.gen(function* () {
      const test = yield* harness({ service: { maximumExecutionOutputBytes: 8 } });

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("boom", "execution-1");
          const failed = yield* waitForExecution(ComputeExecutionId.make("execution-1"), "failed");
          expect(failed.result?.truncated).toBe(true);
          expect(failed.result?.diagnostics).toEqual([]);
          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(transcript.outputs).toHaveLength(1);
          expect(transcript.outputs[0]).toMatchObject({
            _tag: "system",
            event: "output-truncated",
            sequence: 7,
          });
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("stores image bytes so the line that names them can be resolved", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          yield* submit("figure", "execution-1");
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "succeeded");

          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(transcript.outputs).toEqual([imageOutput]);

          const resolved = yield* service.resolveOutputImage({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            executionId: ComputeExecutionId.make("execution-1"),
            contentHash: PNG_HASH,
          });
          expect(resolved?.byteLength).toBe(PNG_BYTES.byteLength);
          expect(resolved?.mediaType).toBe("image/png");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses an image line whose bytes never arrived", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          yield* submit("phantom-figure", "execution-1");
          const finished = yield* waitForExecution(
            ComputeExecutionId.make("execution-1"),
            "succeeded",
          );

          // The execution still succeeded -- the code ran -- but the transcript
          // holds a visible marker rather than a line pointing at an image that
          // was never stored, and it says it is incomplete.
          expect(finished.result?.truncated).toBe(true);
          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(transcript.outputs).toHaveLength(1);
          expect(transcript.outputs[0]).toMatchObject({
            _tag: "system",
            event: "output-truncated",
            sequence: imageOutput.sequence,
          });

          const resolved = yield* service.resolveOutputImage({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            executionId: ComputeExecutionId.make("execution-1"),
            contentHash: PNG_HASH,
          });
          expect(resolved).toBeNull();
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

  it.effect("never publishes a rich bundle whose resource bytes are absent", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("phantom-rich-figure", "execution-1");
          const finished = yield* waitForExecution(
            ComputeExecutionId.make("execution-1"),
            "succeeded",
          );
          expect(finished.result?.truncated).toBe(true);
          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(transcript.outputs).toMatchObject([{ _tag: "system", event: "output-truncated" }]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("stops keeping output once an execution reaches its ceiling, and says so", () =>
    Effect.gen(function* () {
      const firstOutput = streamOutput(0, "a".repeat(40));
      const test = yield* harness({
        service: {
          maximumExecutionOutputBytes:
            computeOutputByteLength(firstOutput) +
            computeOutputByteLength(streamOutput(1, "b".repeat(40))) -
            1,
        },
      });

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("flood", "execution-1");

          // The execution still succeeds: a retention ceiling is a limit on
          // what is kept, not on what the user's code may do.
          const finished = yield* waitForExecution(
            ComputeExecutionId.make("execution-1"),
            "succeeded",
          );
          expect(finished.result?.truncated).toBe(true);

          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(transcript.outputs).toHaveLength(2);
          expect(transcript.outputs[0]).toEqual(firstOutput);
          // The marker takes the dropped output's own place in the transcript,
          // and only one is written however much follows it.
          expect(transcript.outputs[1]).toMatchObject({
            _tag: "system",
            event: "output-truncated",
            sequence: 1,
            observedAt: OBSERVED_AT,
          });
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("charges empty display facts so they cannot bypass durable output ceilings", () =>
    Effect.gen(function* () {
      const clearCharge = computeOutputByteLength(clearOutput(0));
      const test = yield* harness({
        service: { maximumExecutionOutputBytes: clearCharge * 4 },
      });

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("empty-display-flood", "execution-1");
          const finished = yield* waitForExecution(
            ComputeExecutionId.make("execution-1"),
            "succeeded",
          );

          expect(finished.result?.truncated).toBe(true);
          expect(finished.result?.outputBytes).toBeGreaterThan(0);
          const transcript = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(transcript.outputs).toHaveLength(5);
          expect(transcript.outputs.slice(0, 4)).toEqual([
            clearOutput(0),
            clearOutput(1),
            clearOutput(2),
            clearOutput(3),
          ]);
          expect(transcript.outputs[4]).toMatchObject({
            _tag: "system",
            event: "output-truncated",
            sequence: 4,
          });
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("gives up the oldest run's output when a session reaches its ceiling", () =>
    Effect.gen(function* () {
      const oneOutput = computeOutputByteLength(streamOutput(0, "1\n"));
      // One retained fact fits and a second equal fact crosses the session
      // ceiling, including each fact's durable envelope.
      const test = yield* harness({
        service: { maximumSessionOutputBytes: oneOutput * 2 - 1 },
      });

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("print(1)", "execution-1");
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "succeeded");
          expect((yield* outputsOf(ComputeExecutionId.make("execution-1"))).outputs).toEqual([
            streamOutput(0, "1\n"),
          ]);

          yield* submit("print(1)", "execution-2");
          const second = yield* waitForExecution(
            ComputeExecutionId.make("execution-2"),
            "succeeded",
          );
          // The newest run keeps what it said, and the run that gave way says so.
          expect(second.result?.truncated).toBe(false);
          expect((yield* outputsOf(ComputeExecutionId.make("execution-2"))).outputs).toEqual([
            streamOutput(0, "1\n"),
          ]);
          const first = yield* outputsOf(ComputeExecutionId.make("execution-1"));
          expect(first.outputs).toHaveLength(1);
          expect(first.outputs[0]).toMatchObject({ _tag: "system", event: "output-truncated" });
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

  it.effect("counts output from before a runtime restart against the session's ceiling", () =>
    Effect.gen(function* () {
      const oneOutput = computeOutputByteLength(streamOutput(0, "1\n"));
      const test = yield* harness({
        service: { maximumSessionOutputBytes: oneOutput * 2 - 1 },
      });

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const original = yield* start;
          yield* submit("print(1)", "execution-1");
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "succeeded");
          const restarted = yield* service.restartSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: original.generation,
          });
          yield* submit("print(1)", "execution-2", restarted.generation);
          const second = yield* waitForExecution(
            ComputeExecutionId.make("execution-2"),
            "succeeded",
          );
          expect(second.result?.truncated).toBe(false);
          expect(
            (yield* outputsOf(ComputeExecutionId.make("execution-1"))).outputs[0],
          ).toMatchObject({ _tag: "system", event: "output-truncated" });
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses more work than the queue can hold, and records the refusal", () =>
    Effect.gen(function* () {
      const limit = 8;
      const test = yield* harness({ service: { maximumPendingExecutions: limit } });

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("quiet-hold", "execution-0");
          yield* waitForExecution(ComputeExecutionId.make("execution-0"), "running");
          for (let index = 0; index < limit; index += 1) {
            yield* submit("print(1)", `execution-${index + 1}`);
          }

          const error = yield* Effect.flip(submit("print(1)", "execution-overflow"));
          expect(error.reason).toBe("queue-full");
          expect(yield* journalEvents).toContain("queue-rejected");
          const session = yield* waitForSession("ready");
          expect(session.pendingCount).toBe(limit);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("stops a notebook's queued cells when one of its cells does not succeed", () =>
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

  it.effect("stops every later cell of a run submitted together", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      const batchId = ComputeExecutionId.make("one");
      const cell = (id: string, code: string, index: number) => ({
        projectId: PROJECT_ID,
        sessionId: SESSION_ID,
        executionId: ComputeExecutionId.make(id),
        expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
        code,
        source: {
          _tag: "document" as const,
          origin: "cell" as const,
          path: "a.ipynb",
          bufferState: "saved" as const,
          revision: null,
          range: null,
          cell: id,
          notebookBatch: { id: batchId, mode: "all" as const, index, count: 3 },
        },
      });

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          const records = yield* service.submitExecutions({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            submissions: [
              cell("one", "boom", 0),
              cell("two", "print(1)", 1),
              cell("three", "print(1)", 2),
            ],
          });
          expect(records).toHaveLength(3);
          const journal = yield* service.listJournal({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
          });
          const submissions = journal.filter((entry) => entry.event === "execution-submitted");
          expect(submissions.map((entry) => entry.executionId)).toEqual(["one", "two", "three"]);
          expect(submissions.map((entry) => entry.sequence)).toEqual([
            submissions[0]!.sequence,
            submissions[0]!.sequence + 1,
            submissions[0]!.sequence + 2,
          ]);
          yield* waitForExecution(ComputeExecutionId.make("one"), "failed");
          yield* waitForExecution(ComputeExecutionId.make("two"), "cancelled");
          yield* waitForExecution(ComputeExecutionId.make("three"), "cancelled");
          const session = yield* service.getSession({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
          });
          expect(session?.lastNotebookBatch).toEqual({
            id: batchId,
            mode: "all",
            status: "failed",
            failedCell: 1,
            firstFailure: {
              path: "a.ipynb",
              cell: "one",
              generation: INITIAL_COMPUTE_SESSION_GENERATION,
            },
            count: 3,
            notRun: 2,
          });
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses a whole run that does not fit in the queue", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      const cell = (id: string) => ({
        projectId: PROJECT_ID,
        sessionId: SESSION_ID,
        executionId: ComputeExecutionId.make(id),
        expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
        code: "print(1)",
        source: { _tag: "console" as const },
      });

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          yield* submit("quiet-hold", "held");
          yield* waitForExecution(ComputeExecutionId.make("held"), "running");
          const submissions = Array.from(
            { length: MAXIMUM_PENDING_COMPUTE_EXECUTIONS + 1 },
            (_, index) => cell(`cell-${index}`),
          );
          const error = yield* Effect.flip(
            service.submitExecutions({ projectId: PROJECT_ID, sessionId: SESSION_ID, submissions }),
          );
          expect(error.reason).toBe("queue-full");
          expect((yield* waitForSession("ready")).pendingCount).toBe(0);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("admits none of a run whose later cell reuses an id for other code", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      const cell = (id: string, code: string) => ({
        projectId: PROJECT_ID,
        sessionId: SESSION_ID,
        executionId: ComputeExecutionId.make(id),
        expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
        code,
        source: { _tag: "console" as const },
      });

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          yield* submit("quiet-hold", "held");
          yield* waitForExecution(ComputeExecutionId.make("held"), "running");
          const error = yield* Effect.flip(
            service.submitExecutions({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              submissions: [cell("fresh", "print(1)"), cell("held", "print(2)")],
            }),
          );
          expect(error.reason).toBe("execution-conflict");
          expect((yield* waitForSession("ready")).pendingCount).toBe(0);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("returns the same execution for a repeated submission", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("quiet-hold", "execution-0");
          yield* waitForExecution(ComputeExecutionId.make("execution-0"), "running");
          const first = yield* submit("print(1)", "execution-1");
          const second = yield* submit("print(1)", "execution-1");
          expect(second.request.submittedAt).toBe(first.request.submittedAt);
          const session = yield* waitForSession("ready");
          expect(session.pendingCount).toBe(1);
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

  it.effect("treats submitted source provenance as part of execution identity", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          const savedSource = {
            _tag: "document",
            origin: "selection",
            path: "analysis.py",
            bufferState: "saved",
            revision: "sha256:saved",
            range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 9 },
          } satisfies Extract<ComputeExecutionSource, { readonly _tag: "document" }>;
          const dirtySource = {
            ...savedSource,
            bufferState: "dirty" as const,
            revision: "sha256:editor-base",
          };

          yield* submit("print(1)", "execution-1", INITIAL_COMPUTE_SESSION_GENERATION, savedSource);
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "succeeded");

          const conflict = yield* Effect.flip(
            submit("print(1)", "execution-1", INITIAL_COMPUTE_SESSION_GENERATION, dirtySource),
          );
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
  it.effect("rejects idle-only replacement after new work is admitted, without cancelling it", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          expect(session.activity).toBe("idle");
          yield* submit("hold", "running-during-choice");
          yield* waitForExecution(ComputeExecutionId.make("running-during-choice"), "running");
          yield* submit("print(1)", "queued-during-choice");
          const command = {
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: session.generation,
          };
          const error = yield* service
            .stopSession({ ...command, onlyIfIdle: true })
            .pipe(Effect.flip);
          expect(error.reason).toBe("session-not-running");
          expect(test.closed()).toEqual([]);
          const executions = yield* service.listExecutions({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
          });
          expect(executions.map((execution) => execution.result?.status).sort()).toEqual([
            "queued",
            "running",
          ]);
          // Explicit Stop must retain its normal interrupting semantics.
          expect((yield* service.stopSession(command)).status).toBe("stopped");
          expect(test.closed()).toEqual([SESSION_ID]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("allows an idle-only replacement and rejects stale generations", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          const command = { projectId: PROJECT_ID, sessionId: SESSION_ID, onlyIfIdle: true };
          yield* service
            .stopSession({
              ...command,
              expectedGeneration: nextComputeSessionGeneration(session.generation),
            })
            .pipe(Effect.flip);
          expect(test.closed()).toEqual([]);
          expect(
            (yield* service.stopSession({ ...command, expectedGeneration: session.generation }))
              .status,
          ).toBe("stopped");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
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

  it.effect("stops a live session when the service itself goes away", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(start);

      // A second lifetime finds a stopped session rather than an orphan to
      // recover, because the first one closed its own runtimes.
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const sessions = yield* service.listSessions({ projectId: PROJECT_ID });
          expect(sessions).toHaveLength(1);
          expect(sessions[0]?.status).toBe("stopped");
          expect(sessions[0]?.lostReason).toBeNull();
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("stops a session that has been idle longer than it is allowed to be", () =>
    Effect.gen(function* () {
      const test = yield* harness({ service: { idleTimeoutMs: 60_000 } });

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* TestClock.adjust("60 seconds");
          const stopped = yield* waitForSession("stopped");
          expect(stopped.closedAt).not.toBeNull();
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("leaves a busy session alone however long it has been running", () =>
    Effect.gen(function* () {
      const test = yield* harness({ service: { idleTimeoutMs: 60_000 } });

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("quiet-hold", "execution-1");
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "running");
          yield* TestClock.adjust("10 minutes");
          const session = yield* sessionAt("ready");
          expect(session?.activity).toBe("busy");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute session recovery", () => {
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

  it.effect("recovers a project once, however many readers ask", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const store = yield* LocalComputeStore.LocalComputeStore;
          yield* store.writeSession({
            sessionId: SESSION_ID,
            projectId: PROJECT_ID,
            label: "Analysis",
            languageId: PYTHON,
            transportKind: BRIDGE,
            workingDirectory: process.cwd(),
            runtime: null,
            identity: null,
            environmentFingerprint: null,
            generation: INITIAL_COMPUTE_SESSION_GENERATION,
            status: "starting",
            activity: "idle",
            activeExecutionId: null,
            pendingCount: 0,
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
          });
        }),
      );

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* Effect.all(
            [
              service.listSessions({ projectId: PROJECT_ID }),
              service.listSessions({ projectId: PROJECT_ID }),
              service.getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID }),
            ],
            { concurrency: "unbounded" },
          );
          // One scan, so one recovery entry: a second would claim the session
          // was lost twice.
          expect(yield* journalEvents).toEqual(["session-recovered"]);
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

  it.effect("opens a subscription with everything the project already has", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          const events = yield* service.subscribeSessions({ projectId: PROJECT_ID });
          const snapshot = Array.from(yield* events.pipe(Stream.take(1), Stream.runCollect));
          expect(snapshot).toHaveLength(1);
          const first = snapshot[0];
          expect(first?._tag).toBe("session-snapshot");
          if (first?._tag === "session-snapshot") {
            expect(first.session.sessionId).toBe(SESSION_ID);
            expect(first.session.status).toBe("ready");
          }
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("compute session reads", () => {
  it.effect("inspects only an idle live namespace at its current generation", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          expect(
            yield* service.inspectVariables({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: session.generation,
            }),
          ).toEqual({ generation: session.generation, variables: [], truncated: false });

          const stale = yield* Effect.flip(
            service.inspectVariables({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: nextComputeSessionGeneration(session.generation),
            }),
          );
          expect(stale.reason).toBe("generation-stale");

          yield* submit("quiet-hold", "variables-busy");
          yield* waitForExecution(ComputeExecutionId.make("variables-busy"), "running");
          const busy = yield* Effect.flip(
            service.inspectVariables({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: session.generation,
            }),
          );
          expect(busy.reason).toBe("session-not-running");
          expect(busy.message).toContain("after the running code finishes");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps variable inspection optional for runtimes without the capability", () =>
    Effect.gen(function* () {
      const test = yield* harness({
        capabilities: FULL_CAPABILITIES.filter((one) => one !== "variables"),
      });

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          const failure = yield* Effect.flip(
            service.inspectVariables({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: session.generation,
            }),
          );
          expect(failure.reason).toBe("capability-missing");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("answers for a session that was never started", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          expect(yield* service.listSessions({ projectId: PROJECT_ID })).toEqual([]);
          expect(
            yield* service.getSession({ projectId: PROJECT_ID, sessionId: SESSION_ID }),
          ).toBeNull();
          expect(
            yield* service.listExecutions({ projectId: PROJECT_ID, sessionId: SESSION_ID }),
          ).toEqual([]);
          const error = yield* Effect.flip(
            service.interruptSession({
              projectId: PROJECT_ID,
              sessionId: SESSION_ID,
              expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
            }),
          );
          expect(error.reason).toBe("session-not-found");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps a session's own output apart from any execution's", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("print(1)", "execution-1");
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "succeeded");
          const sessionScoped = yield* outputsOf(null);
          expect(sessionScoped.outputs).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("reports an execution that has already finished as finished", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const session = yield* start;
          yield* submit("print(1)", "execution-1");
          yield* waitForExecution(ComputeExecutionId.make("execution-1"), "succeeded");

          const command = {
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
            expectedGeneration: session.generation,
          };
          const finished = yield* Effect.flip(
            service.cancelExecution({
              ...command,
              executionId: ComputeExecutionId.make("execution-1"),
            }),
          );
          expect(finished.reason).toBe("execution-already-finished");
          const missing = yield* Effect.flip(
            service.cancelExecution({
              ...command,
              executionId: ComputeExecutionId.make("execution-nowhere"),
            }),
          );
          expect(missing.reason).toBe("execution-not-found");
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

/**
 * Assert backpressure, admission, retention, and multi-session recovery outcomes under load; a
 * happy-path call or absence of exceptions cannot expose their cheap wrong answers.
 */
describe("compute session under load", () => {
  for (const initiallyEmpty of [false, true]) {
    it.effect.each(
      [0, 12].map((unrelatedRuns) => ({
        caseTitle: `retains a paused ${initiallyEmpty ? "empty" : "populated"} project's completion after ${unrelatedRuns} unrelated floods`,
        unrelatedRuns,
      })),
    )("$caseTitle", ({ unrelatedRuns }) =>
      Effect.gen(function* () {
        const test = yield* harness();
        yield* test.use(
          Effect.gen(function* () {
            const service = yield* ComputeSessionService;
            if (!initiallyEmpty) yield* start;
            const events = yield* service.subscribeSessions({ projectId: PROJECT_ID });
            if (initiallyEmpty) {
              yield* start;
            } else {
              const snapshot = yield* events.pipe(Stream.take(1), Stream.runCollect);
              expect(snapshot[0]?._tag).toBe("session-snapshot");
            }

            const executionId = ComputeExecutionId.make("paused-project-completion");
            yield* submit("print(1)", executionId);
            yield* waitForExecution(executionId, "succeeded");

            if (unrelatedRuns > 0) {
              yield* service.startSession(startInput({ projectId: OTHER_PROJECT_ID }));
              for (let index = 0; index < unrelatedRuns; index++) {
                // Deliberately reuse the session and execution identifiers:
                // it is the owner, not these portable IDs, that partitions delivery.
                const otherExecutionId =
                  index === 0 ? executionId : ComputeExecutionId.make(`unrelated-${index}`);
                yield* service.submitExecution({
                  projectId: OTHER_PROJECT_ID,
                  sessionId: SESSION_ID,
                  executionId: otherExecutionId,
                  expectedGeneration: INITIAL_COMPUTE_SESSION_GENERATION,
                  code: "empty-display-flood",
                  source: { _tag: "console" },
                });
                yield* waitForExecution(otherExecutionId, "succeeded", {
                  projectId: OTHER_PROJECT_ID,
                });
              }
            }

            const observed = yield* TestClock.withLive(
              events.pipe(
                Stream.takeUntil(
                  (event) =>
                    event._tag === "execution-updated" &&
                    event.execution.request.executionId === executionId &&
                    event.execution.result?.status === "succeeded",
                ),
                Stream.runCollect,
                Effect.timeout("2 seconds"),
              ),
            );
            expect(observed.at(-1)).toMatchObject({
              _tag: "execution-updated",
              projectId: PROJECT_ID,
              execution: { result: { status: "succeeded" } },
            });
            const deltas = observed.filter((event) => event._tag !== "session-snapshot");
            expect(deltas.map((event) => event.eventSequence)).toEqual(
              Array.from({ length: deltas.length }, (_, index) => index),
            );
            expect(yield* executionAt(executionId, "succeeded")).not.toBeNull();
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    );
  }

  it.effect.each(
    [false, true].map((initiallyEmpty) => ({
      caseTitle: `recovers durable results after its own ${initiallyEmpty ? "empty" : "populated"} subscription overflows`,
      initiallyEmpty,
    })),
  )("$caseTitle", ({ initiallyEmpty }) =>
    Effect.gen(function* () {
      const test = yield* harness();
      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          if (!initiallyEmpty) yield* start;
          const subscriptionScope = yield* Scope.make();
          const events = yield* service
            .subscribeSessions({ projectId: PROJECT_ID })
            .pipe(Effect.provideService(Scope.Scope, subscriptionScope));
          if (initiallyEmpty) yield* start;
          for (let index = 0; index < 12; index++) {
            const executionId = ComputeExecutionId.make(`own-overflow-${index}`);
            yield* submit("empty-display-flood", executionId);
            yield* waitForExecution(executionId, "succeeded");
          }
          const lastId = ComputeExecutionId.make("own-overflow-11");
          const retained = yield* TestClock.withLive(
            events.pipe(
              Stream.takeUntil(
                (event) =>
                  event._tag === "execution-updated" &&
                  event.execution.request.executionId === lastId &&
                  event.execution.result?.status === "succeeded",
              ),
              Stream.runCollect,
              Effect.timeout("2 seconds"),
            ),
          );
          const deltas = retained.filter((event) => event._tag !== "session-snapshot");
          expect(deltas.length).toBeLessThanOrEqual(512);
          expect(deltas[0]!.eventSequence).toBeGreaterThan(0);

          // The first retained cursor signals a gap even for an initially empty
          // project. The existing client recovery rereads, it never reruns code.
          const executions = yield* service.listExecutions({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
          });
          expect(executions).toHaveLength(12);
          expect(executions.every((record) => record.result?.status === "succeeded")).toBe(true);
          expect(
            (yield* outputsOf(ComputeExecutionId.make("own-overflow-0"))).outputs,
          ).toHaveLength(50);
          yield* Scope.close(subscriptionScope, Exit.void);

          const resumed = yield* service.subscribeSessions({ projectId: PROJECT_ID });
          const nextId = ComputeExecutionId.make("after-recovery");
          yield* submit("print(1)", nextId);
          yield* waitForExecution(nextId, "succeeded");
          const recovered = yield* TestClock.withLive(
            resumed.pipe(
              Stream.takeUntil(
                (event) =>
                  event._tag === "execution-updated" &&
                  event.execution.request.executionId === nextId &&
                  event.execution.result?.status === "succeeded",
              ),
              Stream.runCollect,
              Effect.timeout("2 seconds"),
            ),
          );
          expect(recovered[0]).toMatchObject({
            _tag: "session-snapshot",
            eventSequence: 0,
            session: { status: "ready" },
          });
          const live = recovered.filter((event) => event._tag !== "session-snapshot");
          expect(live.map((event) => event.eventSequence)).toEqual(
            Array.from({ length: live.length }, (_, index) => index),
          );
          expect(test.submitted()).toHaveLength(13);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps running while a subscriber never reads a thing", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          yield* start;
          // Subscribed and deliberately never consumed: a background window, a
          // paused renderer, a socket that stopped draining. Publishing runs on
          // the fiber draining the runtime, so if a subscriber's buffer can
          // apply backpressure, this client stops every session on the server.
          const events = yield* service.subscribeSessions({ projectId: PROJECT_ID });
          const executionId = ComputeExecutionId.make("subscriber-overflow");
          yield* submit("subscriber-overflow", executionId);
          yield* waitForExecution(executionId, "succeeded");

          // A durable result precedes idle publication; await idle itself so a
          // blocked publisher cannot pass by leaving an already-ready record.
          const session = yield* waitForSession("ready", { activity: "idle" });
          expect(session.activity).toBe("idle");
          const [oldest] = yield* events.pipe(
            Stream.filter((event) => event._tag !== "session-snapshot"),
            Stream.take(1),
            Stream.runCollect,
          );
          expect(oldest?.eventSequence).toBeGreaterThan(0);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("tells a subscriber that reads late everything it missed, in order", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const events = yield* service.subscribeSessions({ projectId: PROJECT_ID });
          yield* start;

          const count = 40;
          for (let index = 0; index < count; index += 1) {
            const executionId = ComputeExecutionId.make(`late-${index}`);
            yield* submit("flood", executionId);
            yield* waitForExecution(executionId, "succeeded");
          }

          const lastId = ComputeExecutionId.make(`late-${count - 1}`);
          const observed = yield* events.pipe(
            Stream.takeUntil(
              (event) =>
                event._tag === "execution-updated" &&
                event.execution.request.executionId === lastId &&
                event.execution.result?.status === "succeeded",
            ),
            Stream.runCollect,
          );

          // Nothing reordered and nothing dropped: a transcript is built from
          // deltas, so a missing `execution-output` is a transcript that is
          // quietly wrong rather than one that is merely late.
          const sequences = observed.map((event) => event.eventSequence);
          expect(sequences).toEqual([...sequences].sort((left, right) => left - right));
          expect(new Set(sequences).size).toBe(sequences.length);

          const succeeded = new Set(
            observed.flatMap((event) =>
              event._tag === "execution-updated" && event.execution.result?.status === "succeeded"
                ? [event.execution.request.executionId as string]
                : [],
            ),
          );
          expect(succeeded.size).toBe(count);
          const outputChunks = observed.flatMap((event) =>
            event._tag === "execution-output" ? [...event.outputs] : [],
          );
          expect(outputChunks.length).toBe(count * 3);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps many sessions in many projects apart", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const projects = Array.from({ length: 12 }, (_, index) =>
            ComputeProjectId.make(`load-project-${index}`),
          );
          const plan = projects.map((projectId) => ({
            projectId,
            sessionId: ComputeSessionId.make(`${projectId}-session`),
            executionId: ComputeExecutionId.make(`${projectId}-execution`),
          }));

          // Started and driven at once, because a per-session lock that is
          // really a per-service lock only shows up when they overlap.
          yield* Effect.forEach(
            plan,
            (entry) =>
              Effect.gen(function* () {
                const session = yield* service.startSession(
                  startInput({ projectId: entry.projectId, sessionId: entry.sessionId }),
                );
                yield* service.submitExecution({
                  projectId: entry.projectId,
                  sessionId: entry.sessionId,
                  executionId: entry.executionId,
                  expectedGeneration: session.generation,
                  code: "flood",
                  source: { _tag: "console" },
                });
              }),
            { concurrency: "unbounded" },
          );

          for (const entry of plan) {
            yield* waitForExecution(entry.executionId, "succeeded", {
              projectId: entry.projectId,
              sessionId: entry.sessionId,
            });
            const executions = yield* service.listExecutions({
              projectId: entry.projectId,
              sessionId: entry.sessionId,
            });
            expect(executions.every((one) => one.result?.status === "succeeded")).toBe(true);
            // Exactly its own work, and only its own: a session that saw a
            // neighbour's execution would be a coordinator keyed too loosely.
            expect(executions.map((one) => one.request.executionId)).toEqual([entry.executionId]);
            const transcript = yield* service.listOutputs({
              projectId: entry.projectId,
              sessionId: entry.sessionId,
              executionId: entry.executionId,
            });
            expect(transcript.outputs).toHaveLength(3);
          }

          for (const projectId of projects) {
            const sessions = yield* service.listSessions({ projectId });
            expect(sessions).toHaveLength(1);
          }
          expect(test.opened()).toHaveLength(plan.length);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("admits exactly a queue's worth from a simultaneous burst", () =>
    Effect.gen(function* () {
      const limit = 8;
      const test = yield* harness({ service: { maximumPendingExecutions: limit } });

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          yield* submit("quiet-hold", "execution-blocking");
          yield* waitForExecution(ComputeExecutionId.make("execution-blocking"), "running");

          const overflow = 8;
          const ids = Array.from({ length: limit + overflow }, (_, index) => `burst-${index}`);
          // All at once, so an admission check that reads the queue and then
          // writes it across a yield point would over-admit here.
          const outcomes = yield* Effect.forEach(
            ids,
            (id) =>
              submit("quiet-hold", id).pipe(
                Effect.map(() => "accepted" as const),
                Effect.catch((error) => Effect.succeed(error.reason)),
              ),
            { concurrency: "unbounded" },
          );

          const accepted = outcomes.filter((outcome) => outcome === "accepted");
          expect(accepted).toHaveLength(limit);
          expect(outcomes.filter((outcome) => outcome === "queue-full")).toHaveLength(overflow);
          const session = yield* waitForSession("ready");
          expect(session.pendingCount).toBe(limit);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("keeps a session's transcript inside its ceiling however much it produces", () =>
    Effect.gen(function* () {
      // Three equal stream facts cross the session ceiling by exactly one byte.
      const ceiling = 3 * computeOutputByteLength(streamOutput(0, "a".repeat(40))) - 1;
      const test = yield* harness({ service: { maximumSessionOutputBytes: ceiling } });

      yield* test.use(
        Effect.gen(function* () {
          yield* start;
          const count = 8;
          for (let index = 0; index < count; index += 1) {
            const executionId = ComputeExecutionId.make(`bounded-${index}`);
            yield* submit("flood", executionId);
            yield* waitForExecution(executionId, "succeeded");
          }

          let keptBytes = 0;
          let markers = 0;
          for (let index = 0; index < count; index += 1) {
            const transcript = yield* outputsOf(ComputeExecutionId.make(`bounded-${index}`));
            for (const output of transcript.outputs) {
              if (output._tag === "stream")
                keptBytes += Buffer.byteLength(yield* encodeUnknownJson(output), "utf8") + 1;
              if (output._tag === "system" && output.event === "output-truncated") markers += 1;
            }
          }

          expect(keptBytes).toBeGreaterThan(0);
          expect(keptBytes).toBeLessThanOrEqual(ceiling);
          // Every execution past the ceiling says so once, rather than once per
          // chunk it dropped.
          expect(markers).toBeGreaterThan(0);
          expect(markers).toBeLessThanOrEqual(count);
          const session = yield* waitForSession("ready");
          expect(session.storage.outputBytes).toBeLessThanOrEqual(ceiling);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("reports every session a previous run left behind, not just the first", () =>
    Effect.gen(function* () {
      const test = yield* harness();
      const count = 12;
      const crashed = (index: number): ComputeSessionRecord => ({
        sessionId: ComputeSessionId.make(`crashed-${index}`),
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
        activeExecutionId: ComputeExecutionId.make(`crashed-${index}-running`),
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
      });

      yield* test.use(
        Effect.gen(function* () {
          const store = yield* LocalComputeStore.LocalComputeStore;
          for (let index = 0; index < count; index += 1) {
            const session = crashed(index);
            yield* store.writeSession(session);
            for (const [suffix, status] of [
              ["running", "running"],
              ["queued", "queued"],
            ] as const) {
              const executionId = ComputeExecutionId.make(`crashed-${index}-${suffix}`);
              yield* store.writeExecutionRequest(PROJECT_ID, {
                executionId,
                sessionId: session.sessionId,
                generation: INITIAL_COMPUTE_SESSION_GENERATION,
                code: "hold",
                codeHash: "sha256:hold",
                source: { _tag: "console" },
                submittedAt: OBSERVED_AT,
                environmentFingerprint: null,
              });
              yield* store.writeExecutionResult(PROJECT_ID, session.sessionId, {
                executionId,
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
          }
        }),
      );

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          const sessions = yield* service.listSessions({ projectId: PROJECT_ID });
          expect(sessions).toHaveLength(count);
          for (const session of sessions) {
            expect(session.status).toBe("lost");
            expect(session.activeExecutionId).toBeNull();
            expect(session.pendingCount).toBe(0);
            const executions = yield* service.listExecutions({
              projectId: PROJECT_ID,
              sessionId: session.sessionId,
            });
            expect(executions.map((one) => one.result?.status).sort()).toEqual([
              "cancelled",
              "lost",
            ]);
          }
          // Recovery reads what is there; it never runs any of it again.
          expect(test.submitted()).toEqual([]);
          expect(test.opened()).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("stays usable through a storm of interrupts and restarts", () =>
    Effect.gen(function* () {
      const test = yield* harness();

      yield* test.use(
        Effect.gen(function* () {
          const service = yield* ComputeSessionService;
          let generation = (yield* start).generation;

          for (let round = 0; round < 24; round += 1) {
            const executionId = ComputeExecutionId.make(`storm-${round}`);
            yield* submit("hold", executionId, generation);
            yield* waitForExecution(executionId, "running");
            if (round % 4 === 3) {
              const restarted = yield* service.restartSession({
                projectId: PROJECT_ID,
                sessionId: SESSION_ID,
                expectedGeneration: generation,
              });
              expect(restarted.generation).toBe(generation + 1);
              generation = restarted.generation;
            } else {
              yield* service.interruptSession({
                projectId: PROJECT_ID,
                sessionId: SESSION_ID,
                expectedGeneration: generation,
              });
            }
            yield* waitForExecution(executionId, "cancelled");
          }

          // Six restarts, and the session is still the same session: ready,
          // idle, nothing left running, and its whole history still readable.
          const session = yield* waitForSession("ready");
          expect(session.generation).toBe(INITIAL_COMPUTE_SESSION_GENERATION + 6);
          expect(session.activity).toBe("idle");
          expect(session.activeExecutionId).toBeNull();
          expect(session.pendingCount).toBe(0);

          const executions = yield* service.listExecutions({
            projectId: PROJECT_ID,
            sessionId: SESSION_ID,
          });
          expect(executions).toHaveLength(24);
          expect(executions.every((one) => one.result?.status === "cancelled")).toBe(true);

          // Still takes work afterwards, which is the point of surviving.
          yield* submit("print(1)", "storm-after", generation);
          const after = yield* waitForExecution(
            ComputeExecutionId.make("storm-after"),
            "succeeded",
          );
          expect(after.result?.outputCount).toBe(1);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it("evicts the oldest execution provenance entry once the default 256-entry window fills", () => {
    let sources: NonNullable<ComputeDiagnosticContext["executionSources"]> = new Map();
    const firstId = ComputeExecutionId.make("source-0");
    for (let index = 0; index < 256; index += 1) {
      sources = recordExecutionSource(sources, ComputeExecutionId.make(`source-${index}`), {
        relativePath: "analysis.py",
        startLine: index,
        lineCount: 1,
      });
    }
    expect(sources.size).toBe(256);
    expect(sources.has(firstId)).toBe(true);

    sources = recordExecutionSource(sources, ComputeExecutionId.make("source-256"), {
      relativePath: "analysis.py",
      startLine: 256,
      lineCount: 1,
    });
    expect(sources.size).toBe(256);
    expect(sources.has(firstId)).toBe(false);
    expect(sources.has(ComputeExecutionId.make("source-1"))).toBe(true);
    expect(sources.has(ComputeExecutionId.make("source-256"))).toBe(true);

    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, -1]) {
      expect(() =>
        recordExecutionSource(
          sources,
          ComputeExecutionId.make("source-invalid"),
          { relativePath: "analysis.py", startLine: 0, lineCount: 1 },
          invalid,
        ),
      ).toThrow(RangeError);
    }
  });
});
