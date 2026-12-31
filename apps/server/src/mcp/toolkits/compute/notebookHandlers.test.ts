// oxlint-disable effecttsgo/node-builtin-import -- a real project folder for the workspace receipt.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  NotebookCellView,
  NotebookOutputView,
  NotebookView,
} from "@t3tools/contracts/scientNotebook";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { computeWorkspaceResolverForTest } from "../../../scient/compute/ComputeWorkspaceTestUtils.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { computeToolFailure, markComputeFailure } from "../../../telemetry/ComputeFailures.ts";
import { unstartedFreshRun } from "../../../telemetry/NotebookRunAnalytics.ts";
import { ComputeMcpGateway } from "./ComputeMcpGateway.ts";
import { readScientNotebook, runScientNotebook } from "./notebookHandlers.ts";
import { notebookCodeHash } from "@t3tools/shared/notebookStaleness";

const PATH = "analysis.ipynb";
const imagesOf = (result: object) => ("images" in result ? result.images : undefined);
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
    ownedSessions: () =>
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
    expect(imagesOf(result)).toEqual([{ mediaType: "image/png", data: PNG }]);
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

/** A gateway whose run of every cell ends as `finish` says, recording what `record` gives. */
const runGateway = (
  initial: NotebookView,
  options: {
    readonly status: (cellId: string) => string | null;
    readonly record?: (cellId: string, executionId: string) => Partial<NotebookCellView>;
    /** Applied as soon as cells are submitted, as the app's own recorder may do. */
    readonly onSubmit?: (cellId: string, executionId: string) => Partial<NotebookCellView>;
    readonly readNotebookOutput?: (input: {
      cellId: string;
      index: number;
      token?: string;
    }) => Effect.Effect<{ json: string | null; stale?: boolean }>;
  },
) => {
  let view = initial;
  const update = (cellId: string, patch: Partial<NotebookCellView>) => {
    view = {
      ...view,
      cells: view.cells.map((cell) => (cell.id === cellId ? { ...cell, ...patch } : cell)),
    };
  };
  const submitted = new Map<string, string>();
  return {
    readNotebook: () => Effect.sync(() => view),
    ownedSessions: () =>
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
    submitCells: (input: { cells: ReadonlyArray<{ cellId: string; executionId: string }> }) =>
      Effect.sync(() => {
        for (const cell of input.cells) {
          submitted.set(cell.cellId, cell.executionId);
          if (options.onSubmit)
            update(cell.cellId, options.onSubmit(cell.cellId, cell.executionId));
        }
      }),
    editNotebook: () => Effect.succeed({ refused: [] }),
    listExecutions: () =>
      Effect.sync(() =>
        [...submitted].flatMap(([cellId, executionId]) => {
          const status = options.status(cellId);
          return status === null
            ? []
            : [
                {
                  request: {
                    executionId,
                    sessionId: "session-1",
                    code: `print("${cellId}")`,
                    submittedAt: "2026-12-17T00:00:00.000Z",
                  },
                  result: {
                    status,
                    startedAt: "2026-12-17T00:00:00.000Z",
                    finishedAt: status === "running" ? null : "2026-12-17T00:00:01.000Z",
                    executionCount: 2,
                  },
                },
              ];
        }),
      ),
    recordNotebookRun: (input: { cellId: string; executionId: string }) =>
      Effect.sync(() => {
        if (options.record) update(input.cellId, options.record(input.cellId, input.executionId));
      }),
    flushNotebook: () => Effect.void,
    readNotebookOutput: options.readNotebookOutput ?? (() => Effect.succeed({ json: null })),
  };
};

const ranRun = (execution: string) => ({
  execution,
  code: "y",
  at: "2026-12-17T00:00:01.000Z",
  ms: 1,
});

it.effect("takes a cell's output as this run's once it records this run, confirmed or not", () => {
  const gateway = runGateway(
    { revision: "r1", language: "python", cells: [codeCell("c1")] },
    {
      status: () => null,
      onSubmit: (_cellId, executionId) => ({
        executionCount: 2,
        run: ranRun(executionId),
        outputs: [figure("<Figure size 640x480 with 1 Axes>")],
      }),
    },
  );
  return Effect.gen(function* () {
    const result = yield* scoped(gateway, runScientNotebook({ path: PATH, waitSeconds: 0 }));
    expect(result.cells[0]).toMatchObject({ thisRun: "not confirmed", output: "[figure 1]" });
    expect(imagesOf(result)).toEqual([{ mediaType: "image/png", data: PNG }]);
  });
});

it.effect("labels output another run saved, even after the requested run succeeded", () => {
  const gateway = runGateway(
    { revision: "r1", language: "python", cells: [codeCell("c1")] },
    {
      status: () => "succeeded",
      record: () => ({
        executionCount: 3,
        run: ranRun("another-execution"),
        outputs: [
          inline({ output_type: "stream", name: "stdout", text: "other 1\n" }),
          figure("<Figure size 640x480 with 1 Axes>"),
        ],
      }),
    },
  );
  return Effect.gen(function* () {
    const result = yield* scoped(gateway, runScientNotebook({ path: PATH, waitSeconds: 0 }));
    expect(result.cells[0]).toMatchObject({
      thisRun: "succeeded",
      output: "[saved output from another or unknown run]\nother 1\n[figure, not attached]",
    });
    expect(imagesOf(result)).toBeUndefined();
  });
});

it.effect(
  "reads a large figure only after the failure, within one budget, and never a stale one",
  () => {
    const error = JSON.stringify({
      output_type: "error",
      ename: "ValueError",
      evalue: "bad dose",
      traceback: [],
    });
    const image = (caption: string) =>
      JSON.stringify({
        output_type: "display_data",
        data: { "image/png": PNG, "text/plain": caption },
      });
    const deferred = (outputType: string, mediaTypes: string[], bytes: number, token?: string) => ({
      outputType,
      mediaTypes,
      bytes,
      json: null,
      ...(token === undefined ? {} : { token }),
    });
    const reads: Array<string> = [];
    const gateway = runGateway(
      { revision: "r1", language: "python", cells: [codeCell("c1")] },
      {
        status: () => "failed",
        record: (_cellId, executionId) => ({
          executionCount: 2,
          run: ranRun(executionId),
          outputs: [
            deferred("display_data", ["image/png", "text/plain"], 3 * 1024 * 1024, "t"),
            deferred("display_data", ["image/png", "text/plain"], 100_000, "t"),
            deferred("display_data", ["image/png", "text/plain"], 100_000),
            deferred("display_data", ["image/png", "text/plain"], 100_000, "t"),
            deferred("error", [], 2 * 1024 * 1024, "t"),
          ],
        }),
        readNotebookOutput: (input) => {
          reads.push(`${input.index}`);
          return Effect.succeed(
            input.index === 4
              ? { json: error }
              : input.index === 3
                ? { json: null, stale: true }
                : { json: image(`<PIL.Image ${input.index}>`) },
          );
        },
      },
    );
    return Effect.gen(function* () {
      const result = yield* scoped(gateway, runScientNotebook({ path: PATH, waitSeconds: 0 }));
      // The error first; the 3 MiB figure no longer fits; the one without a token is not read.
      expect(reads).toEqual(["4", "1", "3"]);
      expect(result.cells[0]?.output).toBe(
        [
          "[figure, not attached]",
          "[figure 1] <PIL.Image 1>",
          "[figure, not attached]",
          "[this output changed while it was read; read the cell again]",
          "ValueError: bad dose",
        ].join("\n"),
      );
      expect(imagesOf(result)).toHaveLength(1);
    });
  },
);

it.effect("keeps saved JSON as JSON, arrays and exact integers included", () => {
  const display = (value: string) =>
    `{"output_type":"display_data","data":{"text/plain":"<IPython.core.display.JSON object>","application/json":${value}}}`;
  const saved = (value: string): NotebookOutputView => ({
    outputType: "display_data",
    mediaTypes: ["text/plain", "application/json"],
    bytes: 100,
    json: display(value),
  });
  const view: NotebookView = {
    revision: "r1",
    language: "python",
    cells: [
      codeCell("c1", {
        executionCount: 1,
        outputs: [saved('["12","34"]'), saved("[]"), saved('{"id":9007199254740993}')],
      }),
    ],
  };
  return Effect.gen(function* () {
    const result = yield* scoped(
      { readNotebook: () => Effect.succeed(view) },
      readScientNotebook({ path: PATH, cells: ["c1"] }),
    );
    expect(result.cells[0]?.output).toBe('["12","34"]\n[]\n{"id":9007199254740993}');
  });
});

it.effect("loads large outputs of selected cells when alternatives are asked for too", () => {
  const view: NotebookView = {
    revision: "r1",
    language: "python",
    cells: [
      codeCell("c1", {
        executionCount: 1,
        outputs: [{ outputType: "stream", mediaTypes: [], bytes: 70_000, json: null, token: "t" }],
      }),
    ],
  };
  const gateway = {
    readNotebook: () => Effect.succeed(view),
    notebookAlternatives: () =>
      Effect.succeed({ runs: [], publishedRevision: null, prunedRuns: 0 }),
    readNotebookOutput: () =>
      Effect.succeed({
        json: JSON.stringify({ output_type: "stream", name: "stdout", text: "loaded 7\n" }),
      }),
  };
  return Effect.gen(function* () {
    const result = yield* scoped(
      gateway,
      readScientNotebook({ path: PATH, cells: ["c1"], includeAlternatives: true }),
    );
    expect(result.cells[0]?.output).toBe("loaded 7");
  });
});

it.effect("reads a deferred figure's text in a selected read without attaching it", () => {
  const view: NotebookView = {
    revision: "r1",
    language: "python",
    cells: [
      codeCell("c1", {
        executionCount: 1,
        outputs: [
          {
            outputType: "display_data",
            mediaTypes: ["image/png", "text/plain"],
            bytes: 70_000,
            json: null,
            token: "t",
          },
        ],
      }),
    ],
  };
  const gateway = {
    readNotebook: () => Effect.succeed(view),
    readNotebookOutput: () =>
      Effect.succeed({
        json: JSON.stringify({
          output_type: "display_data",
          data: { "image/png": PNG, "text/plain": "estimate 0.42 (95% CI 0.3-0.5)" },
        }),
      }),
  };
  return Effect.gen(function* () {
    const result = yield* scoped(gateway, readScientNotebook({ path: PATH, cells: ["c1"] }));
    expect(result.cells[0]?.output).toBe("[figure, not attached] estimate 0.42 (95% CI 0.3-0.5)");
    expect(imagesOf(result)).toBeUndefined();
  });
});

it.effect("fills every image place with usable figures, counting inline ones", () => {
  const pngOutput = JSON.stringify({ output_type: "display_data", data: { "image/png": PNG } });
  const deferredPng = {
    outputType: "display_data",
    mediaTypes: ["image/png"],
    bytes: 1000,
    json: null,
    token: "t",
  };
  const reads: string[] = [];
  const gateway = runGateway(
    { revision: "r1", language: "python", cells: [codeCell("a"), codeCell("b"), codeCell("c")] },
    {
      status: () => "succeeded",
      record: (cellId, executionId) => ({
        executionCount: 2,
        run: ranRun(executionId),
        outputs:
          cellId === "a"
            ? [deferredPng]
            : cellId === "b"
              ? Array.from({ length: 6 }, () => deferredPng)
              : Array.from({ length: 6 }, () => ({ ...inline(JSON.parse(pngOutput)) })),
      }),
      readNotebookOutput: (input) => {
        reads.push(`${input.cellId}:${input.index}`);
        return Effect.succeed(
          input.cellId === "a" ? { json: null, stale: true } : { json: pngOutput },
        );
      },
    },
  );
  return Effect.gen(function* () {
    const result = yield* scoped(gateway, runScientNotebook({ path: PATH, waitSeconds: 0 }));
    // The stale one takes no place; once six are usable, the inline ones need no read.
    expect(imagesOf(result)).toHaveLength(6);
    expect(reads).toEqual(["a:0", "b:0", "b:1", "b:2", "b:3", "b:4", "b:5"]);
    expect(result.cells[1]?.output).toBe(
      "[figure 1]\n[figure 2]\n[figure 3]\n[figure 4]\n[figure 5]\n[figure 6]",
    );
  });
});

it.effect("does not spend the budget on a chart's unused HTML before the result", () => {
  const view: NotebookView = {
    revision: "r1",
    language: "python",
    cells: [
      codeCell("c1", {
        executionCount: 1,
        outputs: [
          {
            outputType: "display_data",
            mediaTypes: ["application/vnd.plotly.v1+json", "text/html"],
            bytes: 4_150_159,
            json: null,
            token: "t",
          },
          { outputType: "stream", mediaTypes: [], bytes: 70_071, json: null, token: "t" },
        ],
      }),
    ],
  };
  const reads: number[] = [];
  const gateway = {
    readNotebook: () => Effect.succeed(view),
    readNotebookOutput: (input: { index: number }) => {
      reads.push(input.index);
      return Effect.succeed({
        json: JSON.stringify({
          output_type: "stream",
          name: "stdout",
          text: "FINAL ESTIMATE 0.45\n",
        }),
      });
    },
  };
  return Effect.gen(function* () {
    const result = yield* scoped(gateway, readScientNotebook({ path: PATH, cells: ["c1"] }));
    expect(reads).toEqual([1]);
    expect(result.cells[0]?.output).toContain("FINAL ESTIMATE 0.45");
  });
});

it.effect("an empty image takes no image place", () => {
  const valid = JSON.stringify({ output_type: "display_data", data: { "image/png": PNG } });
  const gateway = runGateway(
    { revision: "r1", language: "python", cells: [codeCell("c1")] },
    {
      status: () => "succeeded",
      record: (_cellId, executionId) => ({
        executionCount: 2,
        run: ranRun(executionId),
        outputs: [
          inline({ output_type: "display_data", data: { "image/png": " \n" } }),
          ...Array.from({ length: 6 }, () => ({
            outputType: "display_data",
            mediaTypes: ["image/png"],
            bytes: 1000,
            json: null,
            token: "t",
          })),
        ],
      }),
      readNotebookOutput: () => Effect.succeed({ json: valid }),
    },
  );
  return Effect.gen(function* () {
    const result = yield* scoped(gateway, runScientNotebook({ path: PATH, waitSeconds: 0 }));
    expect(imagesOf(result)).toEqual(
      Array.from({ length: 6 }, () => ({ mediaType: "image/png", data: PNG })),
    );
  });
});

// regression: a fresh run that found no Python after its call returned gave no way forward.
it.effect("says how to add a Python when a fresh run ended after its call stopped waiting", () => {
  const start = computeToolFailure(
    markComputeFailure(
      { _tag: "ComputeOperationError", operation: "start", reason: "runtime-missing" },
      { languageId: "python", step: "discovery", runtimeChoice: "automatic" },
    ),
  )!;
  const outcome = unstartedFreshRun(start, "The notebook stopped.");
  const gateway = {
    readNotebook: () =>
      Effect.succeed({ revision: "r1", language: "python", cells: [codeCell("c1")] }),
    runNotebookFresh: () => Effect.succeed({ runId: "run" }),
    waitNotebookFresh: () => Effect.never,
    notebookFreshStatus: () => Effect.succeed({ runId: "run", outcome }),
  };
  const advice = { message: expect.stringContaining("scient_compute_setup") };
  return Effect.gen(function* () {
    expect(
      yield* scoped(gateway, readScientNotebook({ path: PATH, includeFreshRun: true })),
    ).toMatchObject({ freshRun: { outcome: advice } });
    // It ended between the wait and the read of its status.
    const run = yield* scoped(
      { ...gateway, waitNotebookFresh: () => Effect.succeed(undefined) },
      runScientNotebook({ path: PATH, fresh: true }),
    );
    expect(run).toMatchObject({ freshRun: { outcome: advice }, publication: advice });
  });
});
