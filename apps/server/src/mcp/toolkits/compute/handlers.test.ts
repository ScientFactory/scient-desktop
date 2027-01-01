import { ComputeLanguageId, ComputeSessionId } from "@scientfactory/compute";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ComputeSessionRecord } from "@t3tools/contracts/scient-compute";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import {
  WorkspaceBindingResolutionError,
  type ResolvedThreadWorkspaceBinding,
} from "../../../scient/projectScope/WorkspaceBinding.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { ComputeMcpGateway } from "./ComputeMcpGateway.ts";
import type { AgentScope } from "./agentComputeScope.ts";
import { addPythonPackage, listScientComputeInventory } from "./handlers.ts";

it.effect("lets an agent without the compute grant read what is installed", () => {
  const runtimeInventory = vi.fn(() =>
    Effect.succeed({
      languages: [
        {
          descriptor: {
            languageId: ComputeLanguageId.make("cpp"),
            displayName: "C++",
            sourceExtensions: [],
            capabilities: [],
          },
          enabled: true,
          configuredExecutable: null,
          managedRuntime: null,
          toolkits: [],
          installations: [],
          tools: [
            {
              name: "clang++",
              executable: "/usr/bin/clang++",
              version: null,
              origin: "Xcode tools",
            },
          ],
          failureMessage: null,
        },
        {
          descriptor: {
            languageId: ComputeLanguageId.make("zig"),
            displayName: "Zig",
            sourceExtensions: [],
            capabilities: [],
          },
          enabled: true,
          configuredExecutable: null,
          managedRuntime: null,
          toolkits: [],
          installations: [],
          failureMessage: null,
        },
      ],
    }),
  );
  const inspectRuntimes = vi.fn(() =>
    Effect.succeed({ contractVersion: 1 as const, scope: "environment" as const, languages: [] }),
  );
  return Effect.gen(function* () {
    const inventory = yield* listScientComputeInventory().pipe(
      Effect.provideService(AgentInvocationContext.AgentInvocationContext, {
        environmentId: EnvironmentId.make("environment-compute-handler-test"),
        threadId: ThreadId.make("thread-compute-handler-test"),
        providerSessionId: "provider-session-compute-handler-test",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set<AgentInvocationContext.OperationCapability>(),
        issuedAt: 1,
      }),
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ComputeMcpGateway)({ runtimeInventory, inspectRuntimes }),
          Layer.mock(WorkspaceBindingResolver)({
            resolveThread: () =>
              Effect.fail(
                new WorkspaceBindingResolutionError({
                  operation: "test-resolve",
                  kind: "project-required",
                }),
              ),
          }),
        ),
      ),
    );
    expect(inventory).toEqual({
      languages: [
        {
          language: "cpp",
          name: "C++",
          status: "clang++ · Xcode tools",
          use: "scient_compute_run_file",
          default: null,
          runtimes: [{ executable: "/usr/bin/clang++", version: null, origin: "Xcode tools" }],
        },
      ],
      notFound: ["Zig"],
    });
  });
});

it.effect("refreshes only the thread checkout's Python and keeps a broken choice visible", () => {
  const environmentId = EnvironmentId.make("environment-compute-handler-test");
  const cwd = "/path with spaces/worktree";
  const executable = cwd + "/.venv/bin/python";
  let selected: string | null = executable;
  const inspectRuntimes = vi.fn(() =>
    Effect.succeed({
      contractVersion: 1 as const,
      scope: "project" as const,
      languages: [
        {
          descriptor: {
            languageId: ComputeLanguageId.make("python"),
            displayName: "Python",
            sourceExtensions: [],
            capabilities: [],
          },
          managedRuntime: null,
          configuredExecutable: null,
          runtimes: [],
          toolkits: [],
          enabled: true,
          selection: {
            mode: "project" as const,
            executable: selected,
            problem: selected ? null : "broken venv",
          },
        },
      ],
    }),
  );
  const request = listScientComputeInventory({ pythonOnly: true }).pipe(
    Effect.provideService(AgentInvocationContext.AgentInvocationContext, {
      environmentId,
      threadId: ThreadId.make("thread-compute-handler-test"),
      providerSessionId: "provider-session-compute-handler-test",
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set<AgentInvocationContext.OperationCapability>(),
      issuedAt: 1,
      workspace: {
        binding: { environmentId, canonicalRoot: cwd, trustState: "verified", supersededBy: null },
      } as ResolvedThreadWorkspaceBinding,
    }),
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ComputeMcpGateway)({ inspectRuntimes }),
        Layer.mock(WorkspaceBindingResolver)({}),
      ),
    ),
  );
  return Effect.gen(function* () {
    const first = yield* request;
    expect(first.languages[0]).toMatchObject({
      default: executable,
      shell: { cwd, selection: "project", problem: null },
    });
    expect(first.languages[0]?.shell?.packages).toContain("only in Compute");
    selected = null;
    expect((yield* request).languages[0]).toMatchObject({
      default: null,
      shell: { cwd, problem: "broken venv" },
    });
    expect(inspectRuntimes).toHaveBeenCalledTimes(2);
    expect(inspectRuntimes).toHaveBeenLastCalledWith({
      cwd,
      refresh: true,
      languageIds: ["python"],
    });
  });
});

describe("adding a Python package for an agent", () => {
  const record = (overrides: Partial<ComputeSessionRecord>) =>
    ({
      sessionId: ComputeSessionId.make("agent-1"),
      languageId: ComputeLanguageId.make("python"),
      status: "ready",
      runtime: { executable: "/usr/bin/python3", languageVersion: "3.13.1" },
      lostReason: null,
      owner: { _tag: "agent", threadId: "thread" },
      ...overrides,
    }) as ComputeSessionRecord;
  /** What a start reserves before it chooses a Python; adding to it would use any `python`. */
  const reserved = {
    executable: "python",
    languageVersion: "unknown",
    displayName: "Selecting runtime",
  } as ComputeSessionRecord["runtime"];
  const addition = {
    package: "pymupdf",
    python: "/usr/bin/python3",
    pythonVersion: "3.13.1",
    into: "scient" as const,
    installed: ["pymupdf==1.26.0"],
    recorded: null,
    note: "",
  };
  const scopeWith = (gateway: object) =>
    ({ cwd: "/project", threadId: "thread", gateway }) as unknown as AgentScope;

  it.live("waits for the agent's just-started session to choose its Python, then adds there", () =>
    Effect.gen(function* () {
      // Before: the add was refused with "This session is not running." while it started.
      let reads = 0;
      const adds: Array<unknown> = [];
      const gateway = {
        ownedSessions: () => Effect.succeed([]),
        startSession: () => Effect.succeed(record({ status: "starting", runtime: reserved })),
        getSession: () =>
          Effect.sync(() => {
            reads += 1;
            return record({ status: "starting" });
          }),
        addPythonLibrary: (input: unknown) =>
          Effect.sync(() => {
            adds.push(input);
            return addition;
          }),
      };
      const added = yield* addPythonPackage(scopeWith(gateway), {
        distribution: "pymupdf",
        session: undefined,
        into: undefined,
        waitSeconds: 5,
      });
      expect(reads).toBe(1);
      expect(adds).toEqual([
        { cwd: "/project", sessionId: "agent-1", distribution: "pymupdf", into: "auto" },
      ]);
      expect(added).toEqual({ ...addition, session: "agent-1" });
    }),
  );

  it.effect("adds for a session that has ended, such as a fresh file run", () =>
    Effect.gen(function* () {
      const adds: Array<unknown> = [];
      const gateway = {
        getSession: () => Effect.succeed(record({ status: "stopped" })),
        addPythonLibrary: (input: unknown) =>
          Effect.sync(() => {
            adds.push(input);
            return addition;
          }),
      };
      yield* addPythonPackage(scopeWith(gateway), {
        distribution: "pymupdf",
        session: "agent-1",
        into: "scient",
        waitSeconds: 0,
      });
      expect(adds).toEqual([
        { cwd: "/project", sessionId: "agent-1", distribution: "pymupdf", into: "scient" },
      ]);
    }),
  );

  it.effect("says why when the session could not start a Python", () =>
    Effect.gen(function* () {
      const gateway = {
        getSession: () =>
          Effect.succeed(
            record({ status: "failed", runtime: reserved, lostReason: "No Python was found." }),
          ),
      };
      const error = yield* Effect.flip(
        addPythonPackage(scopeWith(gateway), {
          distribution: "pymupdf",
          session: "agent-1",
          into: undefined,
          waitSeconds: 0,
        }),
      );
      expect(error.message).toContain("could not start a Python: No Python was found.");
    }),
  );
});
