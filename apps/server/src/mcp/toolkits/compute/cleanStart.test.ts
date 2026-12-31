// oxlint-disable effecttsgo/node-builtin-import -- a real project folder for the workspace receipt.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { AnalysisSourceRevision } from "@t3tools/contracts/scientAnalysis";
import type {
  ComputeExecutionRecord,
  ComputeSessionRecord,
} from "@t3tools/contracts/scient-compute";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { computeWorkspaceResolverForTest } from "../../../scient/compute/ComputeWorkspaceTestUtils.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import {
  noteToolFailure,
  scientToolOutcome,
  ToolFailureNote,
  type ToolFailureFacts,
} from "../../../telemetry/ScientMcpAnalytics.ts";
import { markComputeFailure } from "../../../telemetry/ComputeFailures.ts";
import { isUnlistedScientTool } from "../../ScientMcpProtocol.ts";
import { ComputeMcpGateway } from "./ComputeMcpGateway.ts";
import {
  readScientComputeOutput,
  runScientCompute,
  runScientComputeFile,
  saveScientComputeSession,
} from "./handlers.ts";
import { ScientComputeToolkit } from "./tools.ts";

const THREAD = "thread-clean-start";

const sessionRecord = (
  sessionId: string,
  extra: Partial<Record<keyof ComputeSessionRecord, unknown>> = {},
) =>
  ({
    sessionId,
    projectId: "project",
    languageId: "python",
    label: "Python",
    status: "ready",
    generation: 1,
    activeExecutionId: null,
    pendingCount: 0,
    createdAt: "2026-12-18T10:00:00.000Z",
    owner: { _tag: "agent", threadId: THREAD },
    ...extra,
  }) as unknown as ComputeSessionRecord;

const finished = (sessionId: string, executionId: string, status = "succeeded") =>
  ({
    request: {
      executionId,
      sessionId,
      code: "print(1)",
      source: { _tag: "document", origin: "file", path: "analysis.py", range: null },
      actor: { _tag: "agent", threadId: THREAD },
      submittedAt: "2026-12-18T10:00:01.000Z",
    },
    result: { status, finishedAt: "2026-12-18T10:00:02.000Z", writtenFiles: [] },
  }) as unknown as ComputeExecutionRecord;

const summary = {
  revision: "rev-1",
  scriptPath: "analysis.py",
  language: "Python",
  finishedAt: "2026-12-18T10:00:02.000Z",
  runtime: { executable: null, version: null },
  inputTracking: "observed",
  inputs: [],
  inputsTruncated: false,
  causes: [],
  parameters: [],
};

/** A gateway that records what the handler asked of it; nothing runs. */
const fakeGateway = (live: ComputeSessionRecord | null = null) => {
  const calls = {
    started: [] as Array<Record<string, unknown>>,
    submitted: [] as Array<Record<string, unknown>>,
    saved: [] as Array<Record<string, unknown>>,
  };
  let lastStart: { sessionId: string; executionId: string } | null = null;
  const sessions = [
    sessionRecord("mine-old", { status: "stopped", createdAt: "2026-12-18T09:00:00.000Z" }),
    sessionRecord("mine-new"),
    sessionRecord("mine-r", { languageId: "r" }),
    sessionRecord("mine-fresh", { lifetime: "fresh" }),
    sessionRecord("theirs", { owner: { _tag: "agent", threadId: "another-thread" } }),
    sessionRecord("users"),
  ].map((session, index) => (index === 5 ? { ...session, owner: undefined } : session));
  const gateway = {
    readFile: ({ relativePath }: { readonly relativePath: string }) =>
      Effect.succeed({
        relativePath,
        contents: "print(1)\n",
        revision: AnalysisSourceRevision.make("revision"),
      }),
    subscribeSessions: () => Effect.succeed(Stream.empty),
    getSession: ({ sessionId }: { readonly sessionId: string }) =>
      Effect.succeed(
        live !== null && sessionId === live.sessionId
          ? live
          : sessionRecord(sessionId, { status: "stopped", lifetime: "fresh" }),
      ),
    startSession: (input: {
      readonly sessionId: string;
      readonly waitsForRoomMs?: number;
      readonly runOnce: { readonly executionId: string };
    }) =>
      Effect.sync(() => {
        calls.started.push(input as unknown as Record<string, unknown>);
        lastStart = { sessionId: input.sessionId, executionId: input.runOnce.executionId };
        return sessionRecord(input.sessionId, { lifetime: "fresh" });
      }),
    submitExecution: (input: { readonly sessionId: string; readonly executionId: string }) =>
      Effect.sync(() => {
        calls.submitted.push(input as unknown as Record<string, unknown>);
        return finished(input.sessionId, input.executionId);
      }),
    listExecutions: ({ sessionId }: { readonly sessionId: string }) =>
      Effect.succeed(
        lastStart !== null && sessionId === lastStart.sessionId
          ? [finished(lastStart.sessionId, lastStart.executionId)]
          : [],
      ),
    getExecution: ({
      sessionId,
      executionId,
    }: {
      readonly sessionId: string;
      readonly executionId: string;
    }) => Effect.succeed(finished(sessionId, executionId)),
    listOutputs: () => Effect.succeed({ outputs: [], corruptLineCount: 0 }),
    // Another run of the same script published last; this one made rev-1.
    resultPublication: () => Effect.succeed({ _tag: "published", count: 1, revision: "rev-1" }),
    listResults: ({ revision }: { readonly revision?: string }) =>
      Effect.succeed({
        scripts: [
          {
            latest: { ...summary, revision: revision ?? "rev-of-another-run" },
            revisions: 1,
            values: [{ output: "values.json", pointer: "/n", value: "42" }],
            figures: ["figure.png"],
            tables: [],
          },
        ],
      }),
    // The project's list is capped, so older sessions of this chat are only in ownedSessions.
    listSessions: () => Effect.succeed([]),
    ownedSessions: ({ owner }: { readonly owner: { readonly threadId: string } }) =>
      Effect.succeed(
        sessions.filter(
          (session) => session.owner?._tag === "agent" && session.owner.threadId === owner.threadId,
        ),
      ),
    saveSessionFile: (input: { readonly relativePath: string }) =>
      Effect.sync(() => {
        calls.saved.push(input as unknown as Record<string, unknown>);
        return {
          relativePath: input.relativePath,
          cells: 3,
          omitted: [{ executionId: "run-failed", status: "failed" }],
        };
      }),
  };
  return { gateway, calls };
};

type Needs = ComputeMcpGateway | AgentInvocationContext | WorkspaceBindingResolver;

const inProject = <A, E>(effect: Effect.Effect<A, E, Needs>, gateway: object) =>
  Effect.gen(function* () {
    const root = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "compute-clean-start-")),
    );
    yield* Effect.promise(() => initializeScientProject({ root }));
    const workspace = yield* computeWorkspaceResolverForTest.resolveWorkspaceRoot(root);
    return yield* effect.pipe(
      Effect.provideService(ComputeMcpGateway, gateway as never),
      Effect.provideService(WorkspaceBindingResolver, computeWorkspaceResolverForTest),
      Effect.provideService(AgentInvocationContext, {
        environmentId: workspace.binding.environmentId,
        threadId: ThreadId.make(THREAD),
        providerSessionId: "provider-session-clean-start",
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        capabilities: new Set(["compute"] as const),
        issuedAt: 1,
        workspace,
      }),
      Effect.result,
    );
  });

it.effect("runs a saved script from a clean start, not in the chat's session", () =>
  Effect.gen(function* () {
    const { gateway, calls } = fakeGateway();
    const result = yield* inProject(
      runScientComputeFile({ path: "analysis.py", waitSeconds: 0 }),
      gateway,
    );
    expect(calls.submitted).toEqual([]);
    expect(calls.started).toHaveLength(1);
    expect(calls.started[0]).toMatchObject({
      languageId: "python",
      owner: { _tag: "agent", threadId: THREAD },
      runOnce: { code: "print(1)\n", source: { path: "analysis.py", origin: "file" } },
    });
    // Publishing is asked for, never a side effect of running a script or a sweep.
    expect(calls.started[0]).toMatchObject({ publishResults: false, requester: "agent" });
    expect(result._tag === "Success" && result.success).toMatchObject({
      run: { status: "succeeded" },
    });
  }),
);

it.effect("publishes when asked, with the script's defaults, and returns its own revision", () =>
  Effect.gen(function* () {
    const { gateway, calls } = fakeGateway();
    const result = yield* inProject(
      runScientComputeFile({ path: "analysis.py", publish: true, waitSeconds: 0 }),
      gateway,
    );
    expect(calls.started[0]).not.toHaveProperty("publishResults");
    // Left out, these would be taken from whatever this script published last.
    expect(calls.started[0]?.runOnce).toMatchObject({ parameters: {}, inputs: [] });
    expect(result._tag === "Success" && result.success).toMatchObject({
      published: {
        revision: { revision: "rev-1", script: "analysis.py" },
        values: [{ value: "42", markdown: expect.any(String) }],
        figures: ["figure.png"],
      },
    });
  }),
);

it.effect("passes parameters and declared inputs to the clean run", () =>
  Effect.gen(function* () {
    const { gateway, calls } = fakeGateway();
    yield* inProject(
      runScientComputeFile({
        path: "analysis.py",
        parameters: { threshold: 0.7 },
        inputs: ["data/cohort.csv"],
        waitSeconds: 0,
      }),
      gateway,
    );
    expect(calls.started[0]?.runOnce).toMatchObject({
      parameters: { threshold: "0.7" },
      inputs: ["data/cohort.csv"],
    });
  }),
);

it.effect("reports why a clean run that succeeded published nothing", () =>
  Effect.gen(function* () {
    const { gateway } = fakeGateway();
    const result = yield* inProject(
      runScientComputeFile({ path: "analysis.py", publish: true, waitSeconds: 0 }),
      {
        ...gateway,
        resultPublication: () =>
          Effect.succeed({
            _tag: "failed",
            message: "The script wrote nothing to SCIENT_RESULTS_DIR.",
          }),
      },
    );
    const success = result._tag === "Success" ? result.success : undefined;
    expect(success !== undefined && "unpublished" in success ? success.unpublished : "").toContain(
      "SCIENT_RESULTS_DIR",
    );
    expect(success).not.toHaveProperty("published");
  }),
);

it.effect("reports what a long run published when its output is read later", () =>
  Effect.gen(function* () {
    const { gateway } = fakeGateway();
    const read = yield* inProject(
      readScientComputeOutput({ session: "clean-session", run: "clean-run" }),
      gateway,
    );
    expect(read._tag === "Success" && read.success).toMatchObject({
      published: { revision: { revision: "rev-1" } },
    });
  }),
);

it.effect("refuses to publish a run nobody could repeat", () =>
  Effect.gen(function* () {
    const { gateway, calls } = fakeGateway(sessionRecord("mine-new"));
    for (const extra of [{ session: "mine-new" }, { run: "clean-run" }]) {
      const refused = yield* inProject(
        runScientComputeFile({ path: "analysis.py", publish: true, ...extra }),
        gateway,
      );
      expect(refused._tag).toBe("Failure");
    }
    expect(calls.submitted).toEqual([]);
  }),
);

const noRoom = {
  _tag: "ComputeOperationError",
  reason: "capacity-reached",
  message: "It is full.",
};

it.live("waits for room instead of failing while another clean run ends", () =>
  Effect.gen(function* () {
    const { gateway, calls } = fakeGateway();
    const waits: Array<number | undefined> = [];
    const result = yield* inProject(runScientComputeFile({ path: "analysis.py", waitSeconds: 5 }), {
      ...gateway,
      startSession: (input: Parameters<typeof gateway.startSession>[0]) =>
        Effect.suspend(() =>
          waits.push(input.waitsForRoomMs) === 1
            ? Effect.fail(noRoom)
            : gateway.startSession(input),
        ),
    });
    expect(result._tag).toBe("Success");
    expect(calls.started).toHaveLength(1);
    // Refusals while it waits are not the run's outcome, so telemetry must be told it waits.
    expect(waits).toEqual([5_000, expect.any(Number)]);
    expect(waits[1]).toBeGreaterThan(0);
  }),
);

// regression: a second wrapping dropped the class, so a full host was reported as `unknown`.
it.live("keeps why a full host refused, through the real handlers", () =>
  Effect.gen(function* () {
    const { gateway } = fakeGateway();
    const waits: Array<number | undefined> = [];
    const full = {
      ...gateway,
      startSession: (input: Parameters<typeof gateway.startSession>[0]) =>
        Effect.suspend(() => {
          waits.push(input.waitsForRoomMs);
          return Effect.fail(noRoom);
        }),
      ownedSessions: () => Effect.succeed([]),
    };
    for (const result of [
      yield* inProject(runScientComputeFile({ path: "analysis.py", waitSeconds: 0 }), full),
      yield* inProject(runScientCompute({ code: "print(1)", waitSeconds: 0 }), full),
    ]) {
      const facts: ToolFailureFacts = {};
      if (result._tag === "Failure")
        yield* noteToolFailure(result.failure).pipe(Effect.provideService(ToolFailureNote, facts));
      expect(
        scientToolOutcome({ content: [{ type: "text", text: "private" }], isError: true }, facts),
      ).toMatchObject({
        outcome: "error",
        errorCode: "compute_failed",
        failureClass: "compute_capacity_reached",
        failureOwner: "scient",
      });
    }
    // Neither waits, so each refusal is counted, once.
    expect(waits).toEqual([0, 0]);
  }),
);

it.live("a snippet waits for a slot within its own wait, and else points to a script", () =>
  Effect.gen(function* () {
    const { gateway } = fakeGateway();
    const started: Array<Parameters<typeof gateway.startSession>[0]> = [];
    const refusing = (refusals: number) => ({
      ...gateway,
      startSession: (input: Parameters<typeof gateway.startSession>[0]) =>
        Effect.suspend(() =>
          started.push(input) <= refusals
            ? Effect.fail(noRoom)
            : Effect.succeed(sessionRecord(input.sessionId)),
        ),
      ownedSessions: () => Effect.succeed([]),
    });
    yield* inProject(runScientCompute({ code: "print(1)", waitSeconds: 5 }), refusing(1));
    expect(started).toHaveLength(2);
    // One session asks twice; two ids would count its refusal as a start of its own.
    expect(new Set(started.map((input) => input.sessionId)).size).toBe(1);

    const refused = yield* inProject(
      runScientCompute({ code: "print(1)", waitSeconds: 0 }),
      refusing(Number.MAX_SAFE_INTEGER),
    );
    expect(refused._tag === "Failure" && refused.failure.message).toMatch(
      /^It is full\. Or save this code as a script and run it with scient_compute_run_file/u,
    );
  }),
);

// regression: a waiting snippet held the chat's lock, so a call that would not wait waited too.
it.live("a waiting snippet does not hold up the chat's next call", () =>
  Effect.gen(function* () {
    const { gateway } = fakeGateway();
    const full = {
      ...gateway,
      startSession: () => Effect.fail(noRoom),
      ownedSessions: () => Effect.succeed([]),
    };
    const waiting = yield* inProject(
      runScientCompute({ code: "print(1)", waitSeconds: 1_800 }),
      full,
    ).pipe(Effect.forkChild({ startImmediately: true }));
    const next = yield* inProject(
      runScientCompute({ code: "print(2)", waitSeconds: 0 }),
      full,
    ).pipe(Effect.timeoutOption("5 seconds"));
    expect(Option.getOrThrow(next)._tag).toBe("Failure");
    yield* Fiber.interrupt(waiting);
  }),
);

// regression: a refused script rebuilt its failure from the message and lost the counts.
it.live("a refused script reports what held the slots", () =>
  Effect.gen(function* () {
    const { gateway } = fakeGateway();
    const capacity = { limit: 2, working: 1, idle: 0, kept: 2, roomInMs: null };
    const result = yield* inProject(runScientComputeFile({ path: "analysis.py", waitSeconds: 0 }), {
      ...gateway,
      startSession: () =>
        Effect.fail(markComputeFailure({ ...noRoom }, { step: "admission", capacity })),
    });
    const facts: ToolFailureFacts = {};
    if (result._tag === "Failure")
      yield* noteToolFailure(result.failure).pipe(Effect.provideService(ToolFailureNote, facts));
    expect(scientToolOutcome({ content: [], isError: true }, facts)).toMatchObject({
      failureClass: "compute_capacity_reached",
      failureStep: "admission",
      capacityLimit: 2,
      capacityIdle: 0,
      capacityKept: 2,
    });
  }),
);

it.live("names the chat's own session when a clean run cannot get room", () =>
  Effect.gen(function* () {
    const { gateway } = fakeGateway();
    const full = {
      ...gateway,
      startSession: () => Effect.fail(noRoom),
    };
    const options = { path: "analysis.py", waitSeconds: 0 };
    const result = yield* inProject(runScientComputeFile(options), full);
    const message = result._tag === "Failure" ? result.failure.message : "";
    expect(message).toContain("It is full.");
    expect(message).toContain("pass session 'mine-new'");
    for (const extra of [{ publish: true }, { inputs: ["data.csv"] }, { parameters: { x: 1 } }]) {
      const refused = yield* inProject(runScientComputeFile({ ...options, ...extra }), full);
      const advice = refused._tag === "Failure" ? refused.failure.message : "";
      expect(advice).not.toContain("pass session");
      expect(advice).toContain("try again");
    }
  }),
);

it.effect("runs in a named session only when asked, keeping its variables", () =>
  Effect.gen(function* () {
    const live = sessionRecord("users-session", { owner: undefined });
    const { gateway, calls } = fakeGateway(live);
    const result = yield* inProject(
      runScientComputeFile({ path: "analysis.py", session: "users-session", waitSeconds: 0 }),
      gateway,
    );
    expect(calls.started).toEqual([]);
    expect(calls.submitted).toHaveLength(1);
    expect(calls.submitted[0]).toMatchObject({ sessionId: "users-session", code: "print(1)\n" });
    // A run inside a live session is not a recipe anyone can rerun, so it publishes nothing.
    expect(result._tag === "Success" && result.success).not.toHaveProperty("published");
  }),
);

it.effect("saves every one of the chat's own sessions in the file's language, oldest first", () =>
  Effect.gen(function* () {
    const { gateway, calls } = fakeGateway();
    const result = yield* inProject(saveScientComputeSession({ path: "explore.py" }), gateway);
    expect(result._tag === "Success" && result.success).toEqual({
      path: "explore.py",
      cells: 3,
      leftOut: [{ run: "run-failed", status: "failed" }],
      note: expect.stringMatching(/Later code may depend on.*writes to files, databases/u),
    });
    const saved = calls.saved[0] as {
      readonly relativePath: string;
      readonly sessions: ReadonlyArray<{ readonly sessionId: string }>;
    };
    expect(saved.relativePath).toBe("explore.py");
    // Stopped sessions count, fresh runs and other owners do not, and R stays out of a .py file.
    expect(saved.sessions.map(({ sessionId }) => sessionId)).toEqual(["mine-old", "mine-new"]);
  }),
);

it.effect("saves a named session, and refuses a script in another language", () =>
  Effect.gen(function* () {
    const { gateway, calls } = fakeGateway(sessionRecord("users", { owner: undefined }));
    yield* inProject(saveScientComputeSession({ path: "users.ipynb", session: "users" }), gateway);
    expect(
      (calls.saved[0] as { readonly sessions: ReadonlyArray<{ readonly sessionId: string }> })
        .sessions[0]?.sessionId,
    ).toBe("users");
    const refused = yield* inProject(
      saveScientComputeSession({ path: "users.r", session: "users" }),
      gateway,
    );
    expect(refused._tag).toBe("Failure");
    expect(refused._tag === "Failure" && refused.failure.message).toContain("runs python");
    const unknown = yield* inProject(saveScientComputeSession({ path: "notes.txt" }), gateway);
    expect(unknown._tag === "Failure" && unknown.failure.message).toContain(".ipynb");
  }),
);

it("keeps the older publishing tool registered but out of the list", () => {
  expect(Object.keys(ScientComputeToolkit.tools)).toContain("scient_results_run");
  expect(isUnlistedScientTool("scient_results_run")).toBe(true);
  expect(isUnlistedScientTool("scient_compute_run_file")).toBe(false);
  expect(isUnlistedScientTool("scient_compute_save")).toBe(false);
});
