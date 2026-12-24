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
import { readScientComputeOutput, runScientCompute } from "./handlers.ts";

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
        runHistory: () => Effect.succeed({ runs: [], fileRuns: [], next: null }),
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
        runHistory: () =>
          Effect.succeed({
            runs: [{ session: session("agent-a"), execution: execution("succeeded") }],
            fileRuns: [],
            next: null,
          }),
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
      runHistory: () =>
        Effect.succeed({
          runs: [{ session: session("agent-a"), execution: execution("succeeded") }],
          fileRuns: [],
          next: null,
        }),
      listExecutions: () => Effect.succeed([execution("succeeded")]),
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
      listExecutions: () => Effect.succeed([execution("running")]),
    });
    expect(result.run.output).toContain("1");
    expect(result.run.output).toContain(
      `(still running; to wait for it, call scient_compute_output with session 'agent-a', run '${RUN}' and waitSeconds up to 1800)`,
    );
  }),
);
