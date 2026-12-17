// @effect-diagnostics nodeBuiltinImport:off -- a real project folder for the workspace receipt.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import { expect, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  ThreadId,
  type NotebookCellView,
  type NotebookOutputView,
  type NotebookView,
} from "@t3tools/contracts";
import { notebookCodeHash } from "@t3tools/shared/notebookStaleness";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { computeWorkspaceResolverForTest } from "../../../scient/compute/ComputeWorkspaceTestUtils.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { ComputeMcpGateway } from "./ComputeMcpGateway.ts";
import { readScientNotebook, runScientNotebook } from "./notebookHandlers.ts";

const PATH = "analysis.ipynb";
const PNG = "iVBORw0KGgo=";

const inline = (output: Record<string, unknown>): NotebookOutputView => ({
  outputType: String(output.output_type),
  mediaTypes: Object.keys((output.data as Record<string, unknown> | undefined) ?? {}),
  bytes: JSON.stringify(output).length,
  json: JSON.stringify(output),
});

const codeCell = (id: string, overrides: Partial<NotebookCellView> = {}): NotebookCellView => ({
  id,
  cellType: "code",
  source: `print("${id}")`,
  executionCount: null,
  run: null,
  pendingExecution: null,
  outputs: [],
  ...overrides,
});

const figure = (caption: string) =>
  inline({
    output_type: "display_data",
    data: { "image/png": PNG, "text/plain": caption },
    metadata: {},
  });

/** Runs a handler against a gateway fake, in a real project folder. */
const scoped = <A, E>(
  gateway: Record<string, unknown>,
  handler: Effect.Effect<
    A,
    E,
    ComputeMcpGateway | WorkspaceBindingResolver | AgentInvocationContext
  >,
) =>
  Effect.gen(function* () {
    const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "nb-out-")));
    yield* Effect.promise(() => initializeScientProject({ root }));
    const workspace = yield* computeWorkspaceResolverForTest.resolveWorkspaceRoot(root);
    return yield* handler.pipe(
      Effect.provideService(ComputeMcpGateway, gateway as never),
      Effect.provideService(WorkspaceBindingResolver, computeWorkspaceResolverForTest),
      Effect.provideService(AgentInvocationContext, {
        environmentId: workspace.binding.environmentId,
        threadId: ThreadId.make("thread-notebook-output"),
        providerSessionId: "provider-session-notebook-output",
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        capabilities: new Set(["compute"] as const),
        issuedAt: 1,
        workspace,
      }),
    );
  });

it.effect("does not present another run's saved output or figures as this run's", () => {
  // c1's run is still going, so its cell keeps an earlier run's output and figure. c2 finishes.
  let view: NotebookView = {
    revision: "r1",
    language: "python",
    cells: [
      codeCell("c1", {
        run: { execution: "earlier", code: "x", at: "2026-12-01T00:00:00.000Z", ms: 1 },
        executionCount: 1,
        outputs: [
          inline({ output_type: "stream", name: "stdout", text: "old estimate 0.42\n" }),
          figure("<Figure size 640x480 with 1 Axes>"),
        ],
      }),
      codeCell("c2"),
    ],
  };
  const submitted = new Map<string, string>();
  const gateway = {
    readNotebook: () => Effect.succeed(view),
    listSessions: () =>
      Effect.succeed([
        {
          sessionId: "session-1",
          status: "ready",
          lifetime: "interactive",
          languageId: "python",
          owner: { _tag: "file", path: PATH },
          generation: 1,
        },
      ]),
    subscribeSessions: () => Effect.succeed(Stream.empty),
    submitCells: (input: { cells: ReadonlyArray<{ cellId: string; executionId: string }> }) => {
      for (const cell of input.cells) submitted.set(cell.cellId, cell.executionId);
      return Effect.void;
    },
    editNotebook: () => Effect.succeed({ refused: [] }),
    // Read when run, as the store does: the history is fetched again after submitting.
    listExecutions: () =>
      Effect.sync(() =>
        [...submitted].map(([cellId, executionId]) => ({
          request: {
            executionId,
            sessionId: "session-1",
            code: `print("${cellId}")`,
            submittedAt: "2026-12-17T00:00:00.000Z",
          },
          result:
            cellId === "c1"
              ? { status: "running", startedAt: "2026-12-17T00:00:00.000Z", finishedAt: null }
              : {
                  status: "succeeded",
                  startedAt: "2026-12-17T00:00:00.000Z",
                  finishedAt: "2026-12-17T00:00:01.000Z",
                  executionCount: 2,
                },
        })),
      ),
    recordNotebookRun: (input: { cellId: string; executionId: string }) => {
      view = {
        ...view,
        cells: view.cells.map((cell) =>
          cell.id === input.cellId
            ? {
                ...cell,
                executionCount: 2,
                run: {
                  execution: input.executionId,
                  code: "y",
                  at: "2026-12-17T00:00:01.000Z",
                  ms: 1,
                },
                outputs: [
                  inline({ output_type: "stream", name: "stdout", text: "new estimate 0.37\n" }),
                  figure("<Figure size 640x480 with 1 Axes>"),
                ],
              }
            : cell,
        ),
      };
      return Effect.void;
    },
    flushNotebook: () => Effect.void,
    readNotebookOutput: () => Effect.succeed({ json: null }),
  };
  return Effect.gen(function* () {
    const result = yield* scoped(gateway, runScientNotebook({ path: PATH, waitSeconds: 0 }));
    const [first, second] = result.cells;
    expect(first).toMatchObject({ cell: "c1", thisRun: "running" });
    expect(first?.output).toBe(
      "[saved output from another or unknown run]\nold estimate 0.42\n[figure, not attached]",
    );
    expect(second).toMatchObject({ cell: "c2", thisRun: "succeeded" });
    expect(second?.output).toBe("new estimate 0.37\n[figure 1]");
    expect(result.images).toEqual([{ mediaType: "image/png", data: PNG }]);
  });
});

it.effect("loads a large error for a selected cell and reads its cause and location", () => {
  const error = JSON.stringify({
    output_type: "error",
    ename: "KeyError",
    evalue: "'dose'",
    traceback: ["\u001b[0;31m----> 3\u001b[0m df['dose']", "\u001b[0;31mKeyError\u001b[0m: 'dose'"],
  });
  const view: NotebookView = {
    revision: "r1",
    language: "python",
    cells: [
      codeCell("c1", {
        executionCount: 1,
        outputs: [
          { outputType: "error", mediaTypes: [], bytes: 70_000, json: null, token: "t1" },
          { outputType: "stream", mediaTypes: [], bytes: 70_000, json: null, token: "t1" },
        ],
      }),
    ],
  };
  const reads: number[] = [];
  const gateway = {
    readNotebook: () => Effect.succeed(view),
    readNotebookOutput: (input: { index: number; token?: string }) => {
      reads.push(input.index);
      expect(input.token).toBe("t1");
      return Effect.succeed(input.index === 0 ? { json: error } : { json: null, stale: true });
    },
  };
  return Effect.gen(function* () {
    const result = yield* scoped(gateway, readScientNotebook({ path: PATH, cells: ["c1"] }));
    expect(reads).toEqual([0, 1]);
    expect(result.cells[0]?.output).toBe(
      "----> 3 df['dose']\nKeyError: 'dose'\n[this output changed while it was read; read the cell again]",
    );
  });
});

it.effect("outlines name a failure, even one whose details were not loaded", () => {
  const view: NotebookView = {
    revision: "r1",
    language: "python",
    cells: [
      codeCell("c1", {
        executionCount: 1,
        outputs: [
          inline({ output_type: "stream", name: "stdout", text: "x".repeat(500) }),
          { outputType: "error", mediaTypes: [], bytes: 70_000, json: null, token: "t1" },
        ],
      }),
    ],
  };
  return Effect.gen(function* () {
    const result = yield* scoped(
      { readNotebook: () => Effect.succeed(view) },
      readScientNotebook({ path: PATH }),
    );
    expect(result.cells[0]).toMatchObject({
      state: "failed",
      output: "failed; error details not loaded",
    });
  });
});

it.effect("labels today's cells when a saved revision's own source is unavailable", () => {
  const view: NotebookView = {
    revision: "r1",
    language: "python",
    cells: [
      codeCell("c1", {
        executionCount: 1,
        run: { execution: "e", code: notebookCodeHash('print("c1")'), at: "t", ms: 1 },
      }),
    ],
  };
  const gateway = {
    readNotebook: () => Effect.succeed(view),
    notebookAlternatives: () =>
      Effect.succeed({
        runs: [{ revision: "rev-a", parameters: {}, outputs: [], values: {} }],
        publishedRevision: "rev-a",
        prunedRuns: 0,
      }),
  };
  return Effect.gen(function* () {
    const result = yield* scoped(
      gateway,
      readScientNotebook({ path: PATH, savedRevision: "rev-a" }),
    );
    expect(result.cells[0]?.state).toBe("current notebook (saved source unavailable); ran");
  });
});
