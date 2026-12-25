import {
  ComputeGatewayError,
  type ComputeExecutionRecord,
  type ComputeNotebookOutputsResult,
  type ComputeSessionId,
  type ComputeSessionRecord,
  type ComputeSaveConsoleNotebookInput,
  type ComputeSaveConsoleNotebookResult,
} from "@t3tools/contracts/scient-compute";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as WorkspaceFileSystem from "../../workspace/WorkspaceFileSystem.ts";
import type { makeComputeNotebookOutputs } from "./ComputeNotebookOutputs.ts";
import type { ComputeRpcGateway } from "./ComputeRpcGateway.ts";

const MAXIMUM_NAME_ATTEMPTS = 100;

const consoleNotebookError = (message: string, cause?: unknown) =>
  new ComputeGatewayError({
    operation: "save",
    reason: "operation-failed",
    message,
    ...(cause === undefined ? {} : { cause }),
  });

/** What worked at the Console, in the order it ran. A failed try is not part of the analysis. */
export function consoleRunsWorthKeeping(
  executions: ReadonlyArray<ComputeExecutionRecord>,
): ReadonlyArray<ComputeExecutionRecord> {
  return executions
    .filter(
      (execution) =>
        execution.request.source._tag === "console" && execution.result?.status === "succeeded",
    )
    .toSorted((left, right) => left.request.submittedAt.localeCompare(right.request.submittedAt));
}

export function consoleNotebookDocument(input: {
  readonly languageId: string;
  readonly displayName: string;
  /** What a reader must know before the first cell and after the last. */
  readonly header?: ReadonlyArray<string>;
  readonly footer?: ReadonlyArray<string>;
  readonly cells: ReadonlyArray<{
    readonly code: string;
    readonly outputs: ComputeNotebookOutputsResult;
    /** The session restarted before this command, so what came before no longer applied. */
    readonly afterRestart?: boolean;
    /** What ran just before this cell and is not in the file. */
    readonly notes?: ReadonlyArray<string>;
  }>;
}): string {
  const markdown = (id: string, lines: ReadonlyArray<string> = []) =>
    lines.length === 0
      ? []
      : [{ cell_type: "markdown", id, metadata: {}, source: lines.join("\n\n") }];
  const document = {
    cells: input.cells.flatMap((cell, index) => [
      ...(index === 0 ? markdown("console-header", input.header) : []),
      ...markdown(`console-note-${index + 1}`, cell.notes),
      ...(cell.afterRestart
        ? [
            {
              cell_type: "markdown",
              id: `console-restart-${index + 1}`,
              metadata: {},
              source: "*The session restarted here.*",
            },
          ]
        : []),
      {
        cell_type: "code",
        execution_count: cell.outputs.executionCount ?? index + 1,
        id: `console-${index + 1}`,
        metadata: {},
        // Output that was not kept is said so, never shown as a command that printed nothing.
        outputs:
          cell.outputs.truncated || cell.outputs.incomplete
            ? [
                ...cell.outputs.outputs,
                {
                  output_type: "stream",
                  name: "stderr",
                  text: "Some output was not kept and is omitted here.\n",
                },
              ]
            : cell.outputs.outputs,
        source: cell.code,
      },
      ...(index === input.cells.length - 1 ? markdown("console-footer", input.footer) : []),
    ]),
    metadata: {
      kernelspec: {
        display_name: input.displayName,
        language: input.languageId,
        name: input.languageId,
      },
      language_info: { name: input.languageId },
    },
    nbformat: 4,
    nbformat_minor: 5,
  };
  return `${JSON.stringify(document, null, 1)}\n`;
}

/** Comment prefixes for the `%%` cell marker the editor runs, by session language. */
const CELL_COMMENTS: Readonly<Record<string, string>> = { sql: "--", matlab: "" };

/**
 * A script with one `%%` cell per kept run, in the order they ran, so it opens in the editor as
 * runnable cells. Outputs stay in the session's history; a script holds only code.
 */
export function consoleScriptDocument(input: {
  readonly languageId: string;
  readonly header: ReadonlyArray<string>;
  readonly footer?: ReadonlyArray<string>;
  readonly cells: ReadonlyArray<{
    readonly code: string;
    readonly afterRestart?: boolean;
    /** What ran just before this cell and is not in the file. */
    readonly notes?: ReadonlyArray<string>;
  }>;
}): string {
  const comment = CELL_COMMENTS[input.languageId] ?? "#";
  const marker = comment === "" ? "%%" : `${comment} %%`;
  const line = comment === "" ? "%" : comment;
  const comments = (texts: ReadonlyArray<string> = []) => texts.map((text) => `${line} ${text}`);
  return `${[
    ...comments(input.header),
    ...input.cells.flatMap((cell) => [
      "",
      ...comments(cell.notes),
      cell.afterRestart ? `${marker} The session restarted here.` : marker,
      cell.code.replace(/\s+$/u, ""),
    ]),
    ...comments(input.footer),
  ].join("\n")}\n`;
}

type NotebookOutputsEffect = ReturnType<ReturnType<typeof makeComputeNotebookOutputs>>;
const NO_OUTPUTS: Effect.Success<NotebookOutputsEffect> = {
  outputs: [],
  executionCount: null,
  truncated: false,
};

type ConsoleExportDependencies = {
  readonly gateway: Pick<ComputeRpcGateway, "getSession" | "listAllExecutions">;
  readonly notebookOutputs: ReturnType<typeof makeComputeNotebookOutputs>;
  readonly workspaceFileSystem: Pick<
    WorkspaceFileSystem.WorkspaceFileSystem["Service"],
    "createBinaryFile"
  >;
};

/** A run that is not in the saved file, though later work may depend on what it did. */
export interface SavedSessionOmission {
  readonly executionId: string;
  readonly status: string;
}

const succeeded = (run: ComputeExecutionRecord) => run.result?.status === "succeeded";

/** One line where the omitted runs were, so a reader sees which later code may lean on them. */
const omissionNote = (runs: ReadonlyArray<ComputeExecutionRecord>) =>
  runs.length === 0
    ? []
    : [
        runs.length === 1
          ? "Left out here: a run that did not succeed."
          : `Left out here: ${runs.length} runs that did not succeed.`,
      ];

/**
 * The runs `choose` selects across sessions, oldest session first; those that succeeded become
 * cells and the rest are left out. A new session or a restart means what came before no longer
 * applied, so the next cell says so.
 */
const keptCells = Effect.fn("ComputeConsoleNotebook.keptCells")(function* (
  input: ConsoleExportDependencies,
  request: {
    readonly cwd: string;
    readonly sessionIds: ReadonlyArray<ComputeSessionId>;
    readonly withOutputs: boolean;
    readonly choose: (
      executions: ReadonlyArray<ComputeExecutionRecord>,
    ) => ReadonlyArray<ComputeExecutionRecord>;
  },
) {
  const { cwd } = request;
  const sessions = yield* Effect.forEach(request.sessionIds, (sessionId) =>
    // Every run, not the feed's newest: a later cell can depend on the first one.
    input.gateway
      .listAllExecutions({ cwd, sessionId })
      .pipe(Effect.map((executions) => ({ sessionId, runs: request.choose(executions) }))),
  );
  const kept: Array<{
    readonly sessionId: ComputeSessionId;
    readonly run: ComputeExecutionRecord;
    readonly afterRestart: boolean;
    readonly notes: ReadonlyArray<string>;
  }> = [];
  const omitted: Array<SavedSessionOmission> = [];
  let pending: Array<ComputeExecutionRecord> = [];
  for (const { sessionId, runs } of sessions) {
    for (const run of runs) {
      if (!succeeded(run)) {
        pending.push(run);
        omitted.push({
          executionId: run.request.executionId,
          status: run.result?.status ?? "queued",
        });
        continue;
      }
      const previous = kept.at(-1);
      kept.push({
        sessionId,
        run,
        afterRestart:
          previous !== undefined &&
          (previous.sessionId !== sessionId ||
            previous.run.request.generation !== run.request.generation),
        notes: omissionNote(pending),
      });
      pending = [];
    }
  }
  const cells = yield* Effect.forEach(
    kept,
    ({ sessionId, run, afterRestart, notes }) => {
      // A script keeps only code, so it reads no outputs.
      const outputs: NotebookOutputsEffect = request.withOutputs
        ? input.notebookOutputs({ cwd, sessionId, executionId: run.request.executionId })
        : Effect.succeed(NO_OUTPUTS);
      return outputs.pipe(
        Effect.map((read) => ({ code: run.request.code, outputs: read, afterRestart, notes })),
      );
    },
    { concurrency: 4 },
  );
  return { cells, footer: omissionNote(pending), omitted };
});

/** Turns what worked in a Console into a notebook in the project. */
export function makeComputeConsoleNotebook(input: ConsoleExportDependencies) {
  return Effect.fn("ComputeConsoleNotebook.save")(function* (
    request: ComputeSaveConsoleNotebookInput,
  ) {
    const session = yield* input.gateway.getSession({
      cwd: request.cwd,
      sessionId: request.sessionId,
    });
    if (session === null)
      return yield* consoleNotebookError("This compute session is no longer available.");
    const { cells } = yield* keptCells(input, {
      cwd: request.cwd,
      sessionIds: [request.sessionId],
      withOutputs: true,
      choose: consoleRunsWorthKeeping,
    });
    if (cells.length === 0)
      return yield* consoleNotebookError("Nothing has run successfully in this Console yet.");
    const bytes = new TextEncoder().encode(
      consoleNotebookDocument({
        languageId: session.languageId,
        displayName: session.label,
        cells,
      }),
    );
    const today = DateTime.formatIsoDate(yield* DateTime.now);
    for (let attempt = 1; attempt <= MAXIMUM_NAME_ATTEMPTS; attempt += 1) {
      const relativePath =
        attempt === 1 ? `console-${today}.ipynb` : `console-${today}-${attempt}.ipynb`;
      const written = yield* input.workspaceFileSystem
        .createBinaryFile({ cwd: request.cwd, relativePath, bytes })
        .pipe(
          Effect.map((result): ComputeSaveConsoleNotebookResult => ({
            relativePath: result.relativePath,
          })),
          Effect.catchTags({ WorkspaceFileExistsError: () => Effect.succeed(null) }),
          Effect.mapError((cause) =>
            consoleNotebookError("The notebook could not be saved in the project.", cause),
          ),
        );
      if (written !== null) return written;
    }
    return yield* consoleNotebookError("Too many notebooks already use this name.");
  });
}

/** What every saved session file says, since rerunning it does more than recompute numbers. */
export const SAVED_SESSION_REPEATS_WRITES =
  "Running this file repeats everything these runs did, including writes to files, databases and online services.";

/**
 * Saves what worked in one or more sessions of a language as a new project file: a notebook with
 * outputs for `.ipynb`, otherwise a `%%`-cell script. Whole files run in the session count, since
 * later code can use what they defined. It never replaces an existing file.
 */
export function makeComputeSessionSave(input: ConsoleExportDependencies) {
  return Effect.fn("ComputeConsoleNotebook.saveSessions")(function* (request: {
    readonly cwd: string;
    readonly sessions: ReadonlyArray<
      Pick<ComputeSessionRecord, "sessionId" | "languageId" | "label">
    >;
    readonly relativePath: string;
  }) {
    const first = request.sessions[0];
    if (first === undefined) return yield* consoleNotebookError("Choose a session to save.");
    const notebook = request.relativePath.toLowerCase().endsWith(".ipynb");
    const { cells, footer, omitted } = yield* keptCells(input, {
      cwd: request.cwd,
      sessionIds: request.sessions.map(({ sessionId }) => sessionId),
      withOutputs: notebook,
      choose: (executions) =>
        executions.toSorted((left, right) =>
          left.request.submittedAt.localeCompare(right.request.submittedAt),
        ),
    });
    if (cells.length === 0)
      return yield* consoleNotebookError("Nothing has run successfully in this session yet.");
    const today = DateTime.formatIsoDate(yield* DateTime.now);
    const header = [
      `Saved from Scient Compute on ${today}: the code that succeeded, in the order it ran.`,
      ...(omitted.length === 0
        ? []
        : [
            `Not saved: ${omitted.length} ${omitted.length === 1 ? "run" : "runs"} that did not succeed, noted below. Later code may depend on what they did before they stopped.`,
          ]),
      SAVED_SESSION_REPEATS_WRITES,
    ];
    const document = notebook
      ? consoleNotebookDocument({
          languageId: first.languageId,
          displayName: first.label,
          header,
          footer,
          cells,
        })
      : consoleScriptDocument({ languageId: first.languageId, header, footer, cells });
    const written = yield* input.workspaceFileSystem
      .createBinaryFile({
        cwd: request.cwd,
        relativePath: request.relativePath,
        bytes: new TextEncoder().encode(document),
      })
      .pipe(
        Effect.map((result) => ({
          relativePath: result.relativePath,
          cells: cells.length,
          omitted,
        })),
        Effect.catchTags({ WorkspaceFileExistsError: () => Effect.succeed(null) }),
        Effect.mapError((cause) =>
          consoleNotebookError("The file could not be saved in the project.", cause),
        ),
      );
    if (written === null)
      return yield* consoleNotebookError(
        `${request.relativePath} already exists. Choose a new path; this never replaces a file.`,
      );
    return written;
  });
}
