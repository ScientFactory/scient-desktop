// oxlint-disable effecttsgo/node-builtin-import -- a real project folder for the workspace receipt.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { computeWorkspaceResolverForTest } from "../../../scient/compute/ComputeWorkspaceTestUtils.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { ComputeMcpGateway } from "./ComputeMcpGateway.ts";
import { readScientComputeOutput, runScientCompute, runScientComputeFile } from "./handlers.ts";

const RUN = "8d0c5c55-5a3e-4f5e-9a39-3f7c4f0e2b11";
const AT = "2026-12-18T09:00:00.000Z";

const session = (sessionId: string, overrides: Record<string, unknown> = {}) => ({
  sessionId,
  projectId: "project-1",
  label: "Python",
  languageId: "python",
  owner: { _tag: "agent", threadId: "thread-session-lookup" },
  status: "ready",
  activity: "idle",
  activeExecutionId: null,
  pendingCount: 0,
  generation: 1,
  runtime: null,
  lostReason: null,
  closedAt: null,
  createdAt: AT,
  ...overrides,
});

const execution = (status: string) => ({
  request: {
    executionId: RUN,
    sessionId: "agent-a",
    source: { _tag: "console" },
    submittedAt: AT,
    actor: { _tag: "agent", threadId: "thread-session-lookup" },
  },
  result: { executionId: RUN, status, finishedAt: status === "running" ? null : AT },
});

const withAgent = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    ComputeMcpGateway | WorkspaceBindingResolver | AgentInvocationContext
  >,
  gateway: Record<string, unknown>,
) =>
  Effect.gen(function* () {
    const root = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "session-lookup-")),
    );
    yield* Effect.promise(() => initializeScientProject({ root }));
    const workspace = yield* computeWorkspaceResolverForTest.resolveWorkspaceRoot(root);
    return yield* effect.pipe(
      Effect.provideService(ComputeMcpGateway, {
        listSessions: () => Effect.succeed([session("agent-a")]),
        findRun: () => Effect.succeed(null),
        getExecution: () => Effect.succeed(null),
        listExecutions: () => Effect.succeed([]),
        getFileRun: () => Effect.fail({ _tag: "AnalysisOperationError", reason: "run-not-found" }),
        subscribeSessions: () => Effect.succeed(Stream.never),
        listOutputs: () =>
          Effect.succeed({
            outputs: [
              { _tag: "stream", sequence: 0, observedAt: AT, stream: "stdout", text: "1\n" },
            ],
            corruptLineCount: 0,
          }),
        ...gateway,
      } as never),
      Effect.provideService(WorkspaceBindingResolver, computeWorkspaceResolverForTest),
      Effect.provideService(AgentInvocationContext, {
        environmentId: workspace.binding.environmentId,
        threadId: ThreadId.make("thread-session-lookup"),
        providerSessionId: "provider-session-lookup",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["compute"] as const),
        issuedAt: 1,
        workspace,
      }),
    );
  });

it.effect("says a named session has ended and how to keep working", () =>
  Effect.gen(function* () {
    // Before: "There is no live session 'agent-old'. Call scient_compute_sessions to list them."
    const error = yield* Effect.flip(
      withAgent(runScientCompute({ code: "1", session: "agent-old" }), {
        getSession: () =>
          Effect.succeed(
            session("agent-old", { status: "lost", lostReason: "The kernel exited." }),
          ),
      }),
    );
    expect(error.message).toBe(
      "Session 'agent-old' ended: The kernel exited. Its variables are gone; files on disk are unchanged. Read its runs with scient_compute_output. Omit session to run code in this chat's own session, which starts when needed, or a saved script from a clean start.",
    );
  }),
);

it.effect("tells an agent that passed a run id as the session which session holds it", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      withAgent(readScientComputeOutput({ session: RUN }), {
        getSession: () => Effect.succeed(null),
        findRun: () =>
          Effect.succeed({ session: session("agent-a"), execution: execution("succeeded") }),
      }),
    );
    expect(error.message).toBe(
      `'${RUN}' is a run, not a session. Call scient_compute_output with session 'agent-a' and run '${RUN}'.`,
    );
  }),
);

it.effect("lists the live sessions when the named one does not exist", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      withAgent(runScientCompute({ code: "1", session: "agent-typo" }), {
        getSession: () => Effect.succeed(null),
      }),
    );
    expect(error.message).toContain("There is no session 'agent-typo' in this chat's workspace");
    expect(error.message).toContain("Live sessions: 'agent-a' (python, agent (this chat)).");
  }),
);

it.effect("reads a run from the session that holds it when another session was named", () =>
  Effect.gen(function* () {
    const result = yield* withAgent(readScientComputeOutput({ session: "agent-stale", run: RUN }), {
      getSession: ({ sessionId }: { readonly sessionId: string }) =>
        Effect.succeed(sessionId === "agent-a" ? session("agent-a") : null),
      findRun: () =>
        Effect.succeed({ session: session("agent-a"), execution: execution("succeeded") }),
      getExecution: ({ sessionId }: { readonly sessionId: string }) =>
        Effect.succeed(sessionId === "agent-a" ? execution("succeeded") : null),
    });
    expect(result.session.session).toBe("agent-a");
    expect(result.run).toMatchObject({ run: RUN, status: "succeeded" });
    expect(result.run.output).toContain("1");
  }),
);

it.effect("says how to wait for a run still going instead of polling", () =>
  Effect.gen(function* () {
    const result = yield* withAgent(readScientComputeOutput({ session: "agent-a", run: RUN }), {
      getSession: () => Effect.succeed(session("agent-a")),
      getExecution: () => Effect.succeed(execution("running")),
    });
    expect(result.run.output).toContain("1");
    expect(result.run.output).toContain(
      `(still running; to wait for it, call scient_compute_output with session 'agent-a', run '${RUN}' and waitSeconds up to 1800)`,
    );
  }),
);

const starting = (overrides: Record<string, unknown> = {}) =>
  session("fresh-a", {
    status: "starting",
    lifetime: "fresh",
    runOnceExecutionId: RUN,
    ...overrides,
  });

it.effect(
  "reports a clean run whose runtime is still starting, instead of calling it missing",
  () =>
    Effect.gen(function* () {
      const gateway = {
        getSession: () => Effect.succeed(starting()),
        findRun: () => Effect.succeed({ session: starting(), execution: null }),
      };
      const byFile = yield* withAgent(
        runScientComputeFile({ path: "a.py", run: RUN, waitSeconds: 0 }),
        gateway,
      );
      const bySession = yield* withAgent(
        readScientComputeOutput({ session: "fresh-a", run: RUN }),
        gateway,
      );
      // No run id: the session's own run is meant.
      const latest = yield* withAgent(readScientComputeOutput({ session: "fresh-a" }), gateway);
      for (const { run } of [byFile, bySession, latest]) {
        expect(run).toMatchObject({ run: RUN, status: "queued" });
        expect(run.output).toContain("(runtime is starting) (still running; to wait for it, call");
      }
    }),
);

it.effect("waits for a clean run through its startup and then reads the result", () =>
  Effect.gen(function* () {
    let finished = false;
    const result = yield* withAgent(
      runScientComputeFile({ path: "a.py", run: RUN, waitSeconds: 5 }),
      {
        getSession: () => Effect.succeed(starting(finished ? { status: "stopped" } : {})),
        findRun: () => Effect.succeed({ session: starting(), execution: null }),
        getExecution: () => Effect.succeed(finished ? execution("succeeded") : null),
        subscribeSessions: () =>
          Effect.succeed(
            Stream.fromEffect(
              Effect.sync(() => {
                finished = true;
                return {
                  _tag: "execution-updated",
                  sessionId: "fresh-a",
                  execution: execution("succeeded"),
                };
              }),
            ),
          ),
      },
    );
    expect(result.run).toMatchObject({ run: RUN, status: "succeeded" });
  }),
);

it.effect("reads a run that finished just before the subscription opened", () =>
  Effect.gen(function* () {
    let finished = false;
    const result = yield* withAgent(
      readScientComputeOutput({ session: "agent-a", run: RUN, waitSeconds: 30 }),
      {
        getSession: () => Effect.succeed(session("agent-a")),
        getExecution: () => Effect.succeed(execution(finished ? "succeeded" : "running")),
        subscribeSessions: () =>
          Effect.sync(() => {
            finished = true;
            // The stream cannot replay an execution that finished before we subscribed.
            return Stream.die("Waited for a completion that already happened.");
          }),
      },
    );
    expect(result.run.status).toBe("succeeded");
  }),
);

it.effect("recognizes a failed startup from the subscription's initial snapshot", () =>
  Effect.gen(function* () {
    const failed = starting({ status: "failed", lostReason: "Python did not start." });
    const error = yield* Effect.flip(
      withAgent(runScientComputeFile({ path: "a.py", run: RUN, waitSeconds: 30 }), {
        findRun: () => Effect.succeed({ session: starting(), execution: null }),
        getSession: () => Effect.succeed(failed),
        subscribeSessions: () =>
          Effect.succeed(
            Stream.concat(
              Stream.make({ _tag: "session-snapshot", session: failed }),
              Stream.die("The failed session sends no further events."),
            ),
          ),
      }),
    );
    expect(error.message).toBe("Python did not start.");
  }),
);

it.effect("says why a clean run never began", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      withAgent(readScientComputeOutput({ session: "fresh-a", run: RUN }), {
        getSession: () =>
          Effect.succeed(starting({ status: "failed", lostReason: "Python did not start." })),
      }),
    );
    expect(error.message).toBe("Python did not start.");
  }),
);

it.effect("reports history it cannot read as that failure, not as a missing run", () =>
  Effect.gen(function* () {
    const unreadable = () =>
      Effect.fail({ _tag: "ComputeOperationError", message: "Unable to read compute sessions." });
    const sessions = yield* Effect.flip(
      withAgent(runScientComputeFile({ path: "a.py", run: RUN }), { findRun: unreadable }),
    );
    expect(sessions.message).toBe("Unable to read compute sessions.");
    const files = yield* Effect.flip(
      withAgent(runScientComputeFile({ path: "a.py", run: RUN }), {
        getFileRun: () =>
          Effect.fail({
            reason: "persistence-failed",
            message: "Unable to load local run history.",
          }),
      }),
    );
    expect(files.message).toBe("Unable to load local run history.");
  }),
);

it.effect("reads a named run directly, however many newer runs its session has", () =>
  Effect.gen(function* () {
    const result = yield* withAgent(readScientComputeOutput({ session: "agent-a", run: RUN }), {
      getSession: () => Effect.succeed(session("agent-a")),
      getExecution: () => Effect.succeed(execution("succeeded")),
      // The newest 200 do not include it.
      listExecutions: () => Effect.succeed([]),
    });
    expect(result.run).toMatchObject({ run: RUN, status: "succeeded" });
  }),
);

const closedOld = session("agent-old", {
  status: "stopped",
  identity: {},
  closedAt: "2026-12-18T10:00:00.000Z",
  lostReason: "Closed to make room for another session.",
});

/** A gateway whose idle session closes as soon as code is submitted to it. */
const closingOnSubmit = () => {
  let sessions = [session("agent-old", { identity: {} })];
  const submitted: Array<{ readonly sessionId: string; readonly code: string }> = [];
  const started: Array<Record<string, unknown>> = [];
  return {
    submitted,
    started,
    gateway: {
      ownedSessions: () => Effect.sync(() => sessions),
      getSession: ({ sessionId }: { readonly sessionId: string }) =>
        Effect.sync(() => sessions.find((entry) => entry.sessionId === sessionId) ?? null),
      startSession: (input: Record<string, unknown>) =>
        Effect.sync(() => {
          started.push(input);
          const next = session(String(input["sessionId"]), {
            identity: {},
            createdAt: "2026-12-18T10:00:01.000Z",
          });
          sessions = [...sessions, next];
          return next;
        }),
      submitExecution: (input: {
        readonly sessionId: string;
        readonly executionId: string;
        readonly code: string;
      }) =>
        Effect.suspend(() => {
          submitted.push({ sessionId: input.sessionId, code: input.code });
          if (input.sessionId === "agent-old") {
            sessions = [closedOld];
            return Effect.fail({
              _tag: "ComputeOperationError",
              reason: "session-terminal",
              message: "Compute session 'agent-old' is stopped and is not running.",
            });
          }
          const done = execution("succeeded");
          return Effect.succeed({
            request: { ...done.request, executionId: input.executionId },
            result: done.result,
          });
        }),
    },
  };
};

it.effect("runs in a new session when the idle one closes as the code arrives, and says so", () =>
  Effect.gen(function* () {
    const { gateway, started, submitted } = closingOnSubmit();
    const result = yield* withAgent(runScientCompute({ code: "x = 1" }), gateway);
    expect(submitted.map(({ sessionId }) => sessionId === "agent-old")).toEqual([true, false]);
    // The host treats this start as an agent's, so it never closes another chat's recent work.
    expect(started[0]).toMatchObject({ requester: "agent" });
    expect(result.session).toMatchObject({
      session: submitted[1]?.sessionId,
      notice: expect.stringContaining("Closed to make room"),
    });
  }),
);

it.effect("does not replace a session the agent named, and says how it ended", () =>
  Effect.gen(function* () {
    const { gateway, started } = closingOnSubmit();
    const error = yield* Effect.flip(
      withAgent(runScientCompute({ code: "x = 1", session: "agent-old" }), gateway),
    );
    expect(started).toEqual([]);
    expect(error.message).toContain("Session 'agent-old' ended at 2026-12-18T10:00:00.000Z");
    expect(error.message).toContain("Omit session to run code in this chat's own session");
  }),
);
