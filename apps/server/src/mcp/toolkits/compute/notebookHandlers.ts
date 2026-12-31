// oxlint-disable effecttsgo/node-builtin-import -- cell and execution ids are random UUIDs.
import * as NodeCrypto from "node:crypto";

import {
  ComputeExecutionId,
  TERMINAL_COMPUTE_EXECUTION_STATUSES,
  type ComputeExecutionRecord,
  type ComputeSessionId,
} from "@t3tools/contracts/scient-compute";
import type { ComputeResultsRerunInput } from "@t3tools/contracts/scientComputeResults";
import type {
  NotebookFold,
  NotebookCellView,
  NotebookEdit,
  NotebookView,
} from "@t3tools/contracts/scientNotebook";
import {
  notebookCellRun,
  notebookCodeHash,
  notebookHeadings,
  staleNotebookCells,
  type NotebookStaleness,
} from "@t3tools/shared/notebookStaleness";
import {
  notebookOverrideAllowed,
  notebookParameters,
  parseNotebookOverride,
} from "@t3tools/shared/notebookParameters";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  atComputeStep,
  computeRunStatus,
  noteComputeCall,
  noteFreshRun,
  worstRunStatus,
} from "../../../telemetry/ComputeCallFacts.ts";
import { notebookSourceDigest } from "../../../scient/notebook/notebookRevisionSource.ts";
import {
  agentScope,
  computeFailed,
  refused,
  useOwnedSession,
  type AgentScope,
  type OwnedSession,
} from "./agentComputeScope.ts";
import {
  agentOutputText,
  isJsonMediaType,
  parseJsonLossless,
  stringifyJsonLossless,
  type AgentOutputRecord,
} from "./agentOutputText.ts";
import { adviseFreshRun } from "./pythonSetup.ts";
import type { ComputeToolImage, ComputeToolNotebookCell } from "./tools.ts";

const DEFAULT_WAIT_SECONDS = 120;
const POLL_INTERVAL = Duration.millis(400);
/** While waiting on run events, history is still re-read this often in case one was dropped. */
const RECHECK_MILLIS = 1000;
/** A session lists at most this many recent runs. */
const RUN_HISTORY_LIMIT = 200;
const MAXIMUM_CELL_OUTPUT_CHARACTERS = 4000;
/** A whole-notebook read is an outline; asking for cells by id returns them in full. */
const OUTLINE_CHARACTERS = 160;
const MAXIMUM_IMAGES = 6;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif"] as const;
/** A stored output, read without changing any number's digits. */
const parseOutput = (json: string): unknown => {
  try {
    return parseJsonLossless(json);
  } catch {
    return null;
  }
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === "string"
    ? value
    : Array.isArray(value)
      ? value.filter((line) => typeof line === "string").join("")
      : "";
/**
 * A media type's value as stored. A JSON type is JSON, whatever its shape; any other type is text,
 * which nbformat may split into a list of lines.
 */
const representationValue = (mediaType: string, value: unknown): string =>
  isJsonMediaType(mediaType)
    ? stringifyJsonLossless(value)
    : typeof value === "string" ||
        (Array.isArray(value) && value.every((line) => typeof line === "string"))
      ? text(value)
      : stringifyJsonLossless(value);

/** Large outputs a selected read or a run loads, in stored bytes, per answer. */
const LOAD_BYTES = 4 * 1024 * 1024;
/** Of a cut cell output, a quarter comes from its start; its end usually holds the result. */
const CELL_HEAD_SHARE = 1 / 4;
const VISUAL_TYPE =
  /^image\/|^application\/vnd\.(?:plotly|vegalite|jupyter\.widget-view|mathworks\.matlab\.figure)/u;
const FOREIGN_OUTPUT = "[saved output from another or unknown run]";

/** Outputs loaded on demand for this answer: their JSON, or `stale` when the cell changed. */
type LoadedOutputs = ReadonlyMap<string, string | "stale">;
const outputKey = (cellId: string, index: number) => `${cellId}\u0000${index}`;

/** A cell's saved outputs as the records the agent's text is made from. */
function cellRecords(
  cell: NotebookCellView,
  loaded: LoadedOutputs | undefined,
): ReadonlyArray<AgentOutputRecord<number>> {
  const records: AgentOutputRecord<number>[] = [];
  for (const [index, output] of cell.outputs.entries()) {
    const json = output.json ?? loaded?.get(outputKey(cell.id, index)) ?? null;
    if (json === "stale") {
      records.push({
        _tag: "notice",
        text: "[this output changed while it was read; read the cell again]",
        integrity: true,
      });
      continue;
    }
    const parsed = json === null ? null : parseOutput(json);
    if (json === null || !isRecord(parsed)) {
      // Not loaded: say what it is without its content.
      if (output.outputType === "error")
        records.push({
          _tag: "error",
          name: "",
          message: "failed; error details not loaded",
          traceback: [],
        });
      else if (output.mediaTypes.some((type) => VISUAL_TYPE.test(type)))
        records.push({
          _tag: "display",
          representations: output.mediaTypes.map((mediaType) => ({ mediaType, text: null })),
          figure: index,
        });
      else
        records.push({
          _tag: "notice",
          text: `[${json === null ? "output not loaded" : "unreadable output"}: ${output.bytes} bytes${output.mediaTypes.length > 0 ? `, ${output.mediaTypes.join(", ")}` : ""}]`,
          integrity: true,
        });
      continue;
    }
    switch (parsed.output_type) {
      case "stream":
        records.push({
          _tag: "stream",
          channel: parsed.name === "stderr" ? "stderr" : "stdout",
          text: text(parsed.text),
        });
        break;
      case "error":
        records.push({
          _tag: "error",
          name: typeof parsed.ename === "string" ? parsed.ename : "",
          message: typeof parsed.evalue === "string" ? parsed.evalue : "",
          traceback: Array.isArray(parsed.traceback)
            ? parsed.traceback.filter((frame): frame is string => typeof frame === "string")
            : [],
        });
        break;
      default:
        if (isRecord(parsed.data))
          records.push({
            _tag: "display",
            representations: Object.entries(parsed.data).map(([mediaType, value]) => ({
              mediaType,
              text: representationValue(mediaType, value),
            })),
            figure: index,
          });
        else if ("text" in parsed)
          records.push({ _tag: "stream", channel: "stdout", text: text(parsed.text) });
    }
  }
  return records;
}

/** How a cell's saved outputs relate to the run that was asked for. */
interface CellRunReport {
  /** The saved outputs belong to the requested run. */
  readonly owned: boolean;
  /** The requested run's own status. */
  readonly status: string;
}

interface DescribeOptions {
  readonly loaded?: LoadedOutputs;
  /** The number a figure was attached under, by cell and output index. */
  readonly figureNumbers?: ReadonlyMap<string, number>;
  readonly runs?: ReadonlyMap<string, CellRunReport>;
  /** Overrides the state of every cell, for cells that are not the notebook as it is now. */
  readonly state?: (state: string) => string;
}

function describeCell(
  cell: NotebookCellView,
  stale: NotebookStaleness | undefined,
  options: DescribeOptions = {},
): ComputeToolNotebookCell & { readonly summary: string; readonly failed: boolean } {
  const report = options.runs?.get(cell.id);
  const foreignRun = report !== undefined && !report.owned;
  const readout = agentOutputText(cellRecords(cell, options.loaded), {
    // The note that the output is another run's fits inside the cell's limit.
    budget: MAXIMUM_CELL_OUTPUT_CHARACTERS - (foreignRun ? FOREIGN_OUTPUT.length + 1 : 0),
    headShare: CELL_HEAD_SHARE,
    figureNumber: (index) => options.figureNumbers?.get(outputKey(cell.id, index)) ?? null,
  });
  // Output another run saved is never presented as this run's evidence.
  const foreign = foreignRun && readout.text !== "";
  const output = foreign ? `${FOREIGN_OUTPUT}\n${readout.text}` : readout.text;
  const failed = cell.outputs.some((entry) => entry.outputType === "error");
  const state =
    cell.cellType !== "code"
      ? "text"
      : stale === "edited"
        ? "edited since it ran"
        : stale === "upstream"
          ? "output may be out of date"
          : cell.pendingExecution !== null
            ? "running"
            : failed
              ? "failed"
              : cell.run === null && cell.executionCount === null
                ? "never run"
                : "ran";
  return {
    cell: cell.id,
    type: cell.cellType,
    source: cell.source,
    version: notebookCodeHash(cell.source),
    state: options.state === undefined ? state : options.state(state),
    count: cell.executionCount,
    ...(cell.folded === undefined ? {} : { folded: cell.folded }),
    ...(cell.injectedParameters ? { parameterRole: "scient-injected-parameters" as const } : {}),
    ...(report === undefined ? {} : { thisRun: report.status }),
    output,
    figures: cell.outputs.filter((entry) =>
      entry.mediaTypes.some((type) => type.startsWith("image/")),
    ).length,
    summary: foreign ? FOREIGN_OUTPUT : readout.summary,
    failed: readout.failed,
  };
}

/** At most OUTLINE_CHARACTERS, the ellipsis included, never ending mid-pair. */
const outlined = (value: string) => {
  if (value.length <= OUTLINE_CHARACTERS) return value;
  let end = OUTLINE_CHARACTERS - 1;
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${value.slice(0, end)}…`;
};

/** Every cell as an outline, or the given cells in full. */
const describeNotebook = (
  view: NotebookView,
  only?: ReadonlySet<string>,
  options: DescribeOptions = {},
) => {
  const stale = staleNotebookCells(view.cells);
  const cells = view.cells
    .filter((cell) => only === undefined || only.has(cell.id))
    .map((cell) => describeCell(cell, stale.get(cell.id), options));
  const parameterCell = view.cells.find((cell) => cell.parameterCell);
  return {
    language: view.language,
    total: view.cells.length,
    outline: view.cells.flatMap((cell) =>
      cell.cellType === "markdown"
        ? notebookHeadings(cell.source).map((heading) => ({ ...heading, cell: cell.id }))
        : [],
    ),
    ...(parameterCell === undefined
      ? {}
      : {
          parameterCell: parameterCell.id,
          parameters: notebookParameters(parameterCell, view.language).map((parameter) => ({
            name: parameter.name,
            value: parameter.defaultJson ?? null,
            saved: Object.hasOwn(parameterCell.savedParameters ?? {}, parameter.name)
              ? (parameterCell.savedParameters?.[parameter.name] ?? null)
              : null,
          })),
        }),
    cells: cells.map(({ summary, failed, ...cell }) =>
      only !== undefined
        ? cell
        : {
            ...cell,
            source: outlined(cell.source),
            // An outline names the failure first; otherwise it starts the result.
            output: outlined(failed ? summary : cell.output),
          },
    ),
  };
};

type CellOutput = NotebookCellView["outputs"][number];
const isVisual = (output: CellOutput) => output.mediaTypes.some((type) => VISUAL_TYPE.test(type));
const attachableType = (output: CellOutput) =>
  IMAGE_TYPES.find((type) => output.mediaTypes.includes(type));
/** A figure's plain text is its caption, such as a printed estimate; other text is not read. */
const hasCaption = (output: CellOutput) => output.mediaTypes.includes("text/plain");
const imageData = (json: string | "stale" | null, mediaType: string) => {
  const parsed = json === null || json === "stale" ? null : parseOutput(json);
  const data = isRecord(parsed) && isRecord(parsed.data) ? parsed.data[mediaType] : undefined;
  const base64 = data === undefined ? "" : text(data).replaceAll(/\s/gu, "");
  return base64 === "" ? null : base64;
};

/**
 * Loads the large outputs of the given cells within one byte budget, charged before each read:
 * failures first, then other text (figures with a caption included), then, in order, the
 * figures of `figureCells` until MAXIMUM_IMAGES can be attached. A cell that changed since the
 * view was read answers `stale` instead of another output at its index.
 */
const loadOutputs = Effect.fn("ScientComputeToolkit.loadNotebookOutputs")(function* (
  scope: AgentScope,
  path: string,
  view: NotebookView,
  cellIds: ReadonlySet<string>,
  figureCells: ReadonlySet<string> = new Set(),
) {
  const loaded = new Map<string, string | "stale">();
  let left = LOAD_BYTES;
  const load = Effect.fn("ScientComputeToolkit.loadNotebookOutput")(function* (
    cellId: string,
    index: number,
    output: CellOutput,
  ) {
    const key = outputKey(cellId, index);
    if (output.json !== null || output.token === undefined || loaded.has(key)) return;
    if (output.bytes > left) return;
    left -= output.bytes;
    const read = yield* scope.gateway
      .readNotebookOutput({ cwd: scope.cwd, path, cellId, index, token: output.token })
      .pipe(Effect.mapError(computeFailed));
    if (read.stale) loaded.set(key, "stale");
    else if (read.json !== null) loaded.set(key, read.json);
  });
  const selected = view.cells
    .filter((cell) => cellIds.has(cell.id))
    .flatMap((cell) => cell.outputs.map((output, index) => ({ cell, output, index })));
  for (const { cell, output, index } of selected)
    if (output.outputType === "error") yield* load(cell.id, index, output);
  for (const { cell, output, index } of selected)
    if (output.outputType !== "error" && (!isVisual(output) || hasCaption(output)))
      yield* load(cell.id, index, output);
  // Figures in the order they are attached; only one that can be attached takes a place.
  let attachable = 0;
  for (const cell of view.cells) {
    if (!figureCells.has(cell.id)) continue;
    for (const [index, output] of cell.outputs.entries()) {
      if (attachable >= MAXIMUM_IMAGES) return loaded;
      const mediaType = attachableType(output);
      if (mediaType === undefined) continue;
      yield* load(cell.id, index, output);
      const json = output.json ?? loaded.get(outputKey(cell.id, index)) ?? null;
      if (imageData(json, mediaType) !== null) attachable += 1;
    }
  }
  return loaded;
});

const requireNotebook = Effect.fn("ScientComputeToolkit.requireNotebook")(function* (
  scope: AgentScope,
  path: string,
) {
  const view = yield* scope.gateway
    .readNotebook({ cwd: scope.cwd, path })
    .pipe(Effect.mapError(computeFailed));
  if (view === null)
    return yield* refused("compute_notebook_unreadable", "This notebook could not be read.");
  return view;
});

/** Writes a settled run's results into its cell, so the run tool can answer with them. */
const recordRun = Effect.fn("ScientComputeToolkit.recordNotebookRun")(function* (
  scope: AgentScope,
  path: string,
  cells: ReadonlyMap<string, string>,
  execution: ComputeExecutionRecord,
) {
  const { executionId, sessionId } = execution.request;
  const cellId = cells.get(executionId);
  if (cellId === undefined || !execution.result?.startedAt) return;
  yield* scope.gateway
    .recordNotebookRun(
      {
        cwd: scope.cwd,
        path,
        cellId,
        sessionId,
        executionId,
        executionCount: execution.result.executionCount ?? null,
        run: notebookCellRun(execution),
      },
      scope.gateway.notebookOutputs,
    )
    .pipe(Effect.mapError(computeFailed));
});

/** Attaches the cells' loaded figures, up to the limit, numbered in attachment order. */
function figuresOf(view: NotebookView, cellIds: ReadonlySet<string>, loaded: LoadedOutputs) {
  const images: Array<ComputeToolImage> = [];
  const numbers = new Map<string, number>();
  for (const cell of view.cells) {
    if (!cellIds.has(cell.id)) continue;
    for (const [index, output] of cell.outputs.entries()) {
      if (images.length >= MAXIMUM_IMAGES) return { images, numbers };
      const mediaType = attachableType(output);
      if (mediaType === undefined) continue;
      // An output that changed while it was read is not this run's figure.
      const data = imageData(
        output.json ?? loaded.get(outputKey(cell.id, index)) ?? null,
        mediaType,
      );
      if (data === null) continue;
      images.push({ mediaType, data });
      numbers.set(outputKey(cell.id, index), images.length);
    }
  }
  return { images, numbers };
}

export const readScientNotebook = Effect.fn("ScientComputeToolkit.notebookRead")(function* (input: {
  readonly path: string;
  readonly cells?: ReadonlyArray<string> | undefined;
  readonly includeAlternatives?: boolean | undefined;
  readonly savedRevision?: string | undefined;
  readonly freshRunId?: ComputeSessionId | undefined;
  readonly includeFreshRun?: boolean | undefined;
}) {
  const scope = yield* agentScope();
  if (input.includeFreshRun || input.freshRunId !== undefined) {
    const freshRun = yield* scope.gateway
      .notebookFreshStatus({
        cwd: scope.cwd,
        scriptPath: input.path,
        ...(input.freshRunId === undefined ? {} : { runId: input.freshRunId }),
      })
      .pipe(Effect.mapError(computeFailed));
    return {
      ...describeNotebook(yield* requireNotebook(scope, input.path)),
      freshRun:
        freshRun?.outcome === undefined
          ? freshRun
          : { ...freshRun, outcome: adviseFreshRun(freshRun.outcome) },
    };
  }
  if (input.includeAlternatives || input.savedRevision !== undefined) {
    const notebook = yield* requireNotebook(scope, input.path);
    const sourceSha256 = notebookSourceDigest(notebook);
    const alternatives = yield* scope.gateway
      .notebookAlternatives({ cwd: scope.cwd, path: input.path }, sourceSha256)
      .pipe(Effect.mapError(computeFailed));
    const selected = alternatives.runs.find((entry) => entry.revision === input.savedRevision);
    if (input.savedRevision !== undefined && selected === undefined) {
      return yield* refused(
        "compute_saved_run_missing",
        "That saved notebook revision is unavailable.",
      );
    }
    const images = (selected?.outputs ?? [])
      .flatMap(({ preview }) =>
        preview?._tag === "figure" &&
        (preview.mediaType === "image/png" || preview.mediaType === "image/jpeg")
          ? [{ mediaType: preview.mediaType, data: preview.data }]
          : [],
      )
      .slice(0, MAXIMUM_IMAGES);
    const source = selected?.source;
    const view =
      source === undefined || selected === undefined
        ? notebook
        : {
            revision: selected.revision,
            language: source.language,
            cells: source.cells.map((cell) => ({
              ...cell,
              executionCount: null,
              run: null,
              pendingExecution: null,
              outputs: [],
            })),
          };
    // A saved revision's cells are its source, not runs; without that source they are today's
    // code, which must not read as the method behind the saved values.
    const state =
      selected === undefined
        ? undefined
        : source === undefined
          ? (current: string) => `current notebook (saved source unavailable); ${current}`
          : () => "saved revision; outputs are not kept per cell";
    const only = input.cells === undefined ? undefined : new Set(input.cells);
    // Cells read from today's notebook bring their large outputs, as a plain read does.
    const loaded =
      only !== undefined && view === notebook
        ? yield* loadOutputs(scope, input.path, notebook, only)
        : undefined;
    return {
      ...describeNotebook(view, only, {
        ...(state === undefined ? {} : { state }),
        ...(loaded === undefined ? {} : { loaded }),
      }),
      alternatives: (selected === undefined ? alternatives.runs : [selected]).map((run) => ({
        revision: run.revision,
        ...(run.codeSha256 === undefined ? {} : { codeSha256: run.codeSha256 }),
        sourceStatus:
          run.notebookDigestVersion === undefined
            ? ("unconfirmed" as const)
            : run.codeSha256 === sourceSha256
              ? ("current" as const)
              : ("earlier" as const),
        parameters: run.parameters,
        outputs: run.outputs.map(({ name, preview }) => ({
          name,
          ...(preview?._tag === "table" && selected !== undefined
            ? { rows: preview.rows, partial: preview.partial }
            : {}),
        })),
        ...(selected === undefined ? {} : { values: run.values }),
      })),
      publishedRevision: alternatives.publishedRevision,
      omittedAlternatives: alternatives.prunedRuns,
      ...(images.length === 0 ? {} : { images }),
    };
  }
  const notebook = yield* requireNotebook(scope, input.path);
  if (input.cells === undefined) return describeNotebook(notebook);
  const only = new Set(input.cells);
  return describeNotebook(notebook, only, {
    loaded: yield* loadOutputs(scope, input.path, notebook, only),
  });
});

type AgentEdit =
  | {
      readonly op: "replace";
      readonly cell: string;
      readonly source: string;
      readonly version: string;
    }
  | {
      readonly op: "insert";
      readonly after: string | null;
      readonly type: "code" | "markdown";
      readonly source: string;
    }
  | { readonly op: "delete"; readonly cell: string }
  | { readonly op: "move"; readonly cell: string; readonly offset: -1 | 1 }
  | {
      readonly op: "fold";
      readonly cell: string;
      readonly part: NotebookFold;
      readonly folded: boolean;
    }
  | { readonly op: "parameters"; readonly cell: string; readonly enabled: boolean }
  | { readonly op: "clear-outputs" };

function notebookEdit(edit: AgentEdit): NotebookEdit {
  switch (edit.op) {
    case "replace":
      return { _tag: "set-source", cellId: edit.cell, source: edit.source, base: edit.version };
    case "insert":
      return {
        _tag: "insert",
        cellId: NodeCrypto.randomUUID().slice(0, 12),
        afterCellId: edit.after,
        cellType: edit.type,
        source: edit.source,
      };
    case "delete":
      return { _tag: "delete", cellId: edit.cell };
    case "move":
      return { _tag: "move", cellId: edit.cell, offset: edit.offset };
    case "fold":
      return { _tag: "set-fold", cellId: edit.cell, part: edit.part, folded: edit.folded };
    case "parameters":
      return { _tag: "set-parameters", cellId: edit.cell, enabled: edit.enabled };
    case "clear-outputs":
      return { _tag: "clear-outputs" };
  }
}

export const editScientNotebook = Effect.fn("ScientComputeToolkit.notebookEdit")(function* (input: {
  readonly path: string;
  readonly edits: ReadonlyArray<AgentEdit>;
}) {
  const scope = yield* agentScope();
  const edits = input.edits.map(notebookEdit);
  const { refused, saveProblem } = yield* scope.gateway
    .editNotebook({ cwd: scope.cwd, path: input.path, edits, durable: true })
    .pipe(Effect.mapError(computeFailed));
  return {
    ...describeNotebook(
      yield* requireNotebook(scope, input.path),
      new Set(edits.flatMap((edit) => ("cellId" in edit ? [edit.cellId] : []))),
    ),
    ...(refused.length > 0 ? { refused } : {}),
    ...(saveProblem === undefined ? {} : { saveProblem }),
  };
});

type AgentParameterValues = Readonly<Record<string, Schema.Json>>;

function normalizeAgentNotebookParameters(
  values: AgentParameterValues,
  parameters: ReturnType<typeof notebookParameters>,
) {
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => {
      if (typeof value === "string") {
        const legacy = parseNotebookOverride(value);
        const declared = parameters.find((parameter) => parameter.name === name);
        if (
          legacy !== undefined &&
          (declared === undefined || notebookOverrideAllowed(declared, legacy))
        )
          return [name, value];
      }
      return [name, JSON.stringify(value)];
    }),
  );
}

export const stopScientNotebook = Effect.fn("ScientComputeToolkit.notebookStop")(function* (input: {
  readonly path: string;
  readonly runId: ComputeSessionId;
}) {
  const scope = yield* agentScope();
  const job = yield* scope.gateway
    .stopNotebookFresh({ cwd: scope.cwd, scriptPath: input.path, runId: input.runId })
    .pipe(Effect.mapError(computeFailed));
  if (job === null)
    return yield* refused("compute_saved_run_missing", "That notebook run is unavailable.");
  const stopped = job.progress?.phase === "stopping" && job.outcome !== undefined;
  return {
    status: stopped
      ? ("stopped" as const)
      : job.outcome === undefined
        ? ("saving" as const)
        : ("finished" as const),
    completedSettings:
      job.sweepSummary === undefined
        ? job.outcome === undefined || stopped
          ? 0
          : 1
        : job.sweepSummary.saved + job.sweepSummary.failures.length,
    freshRun: job,
  };
});

/**
 * Completes once the session stream has reported every run finished, or the stream ends.
 * `null` when the stream is unavailable. Events only wake the wait: history still decides.
 */
const watchRunsFinished = Effect.fn("ScientComputeToolkit.watchNotebookRuns")(
  function* (scope: AgentScope, sessionId: ComputeSessionId, executionIds: ReadonlyArray<string>) {
    const events = yield* scope.gateway.subscribeSessions({ cwd: scope.cwd });
    const remaining = new Set(executionIds);
    const finished = yield* Deferred.make<void>();
    yield* events.pipe(
      Stream.takeUntil((event) => {
        if (
          event._tag === "execution-updated" &&
          event.sessionId === sessionId &&
          event.execution.result !== null &&
          TERMINAL_COMPUTE_EXECUTION_STATUSES.has(event.execution.result.status)
        )
          remaining.delete(event.execution.request.executionId);
        return remaining.size === 0;
      }),
      Stream.runDrain,
      Effect.andThen(Deferred.succeed(finished, undefined)),
      Effect.forkScoped,
    );
    return finished;
  },
  Effect.orElseSucceed(() => null),
);

export const runScientNotebook = Effect.fn("ScientComputeToolkit.notebookRun")(function* (input: {
  readonly path: string;
  readonly cells?: ReadonlyArray<string> | undefined;
  readonly waitSeconds?: number | undefined;
  readonly includeImages?: boolean | undefined;
  readonly fresh?: boolean | undefined;
  readonly sweep?: ReadonlyArray<AgentParameterValues> | undefined;
  readonly parameters?: AgentParameterValues | undefined;
  readonly inputs?: ComputeResultsRerunInput["inputs"] | undefined;
}) {
  const scope = yield* agentScope();
  yield* atComputeStep("request");
  yield* noteComputeCall({ entry: "cell" });
  if (
    input.fresh ||
    input.sweep !== undefined ||
    input.parameters !== undefined ||
    input.inputs !== undefined
  ) {
    if (input.cells !== undefined) {
      return yield* refused(
        "compute_options_conflict",
        "A fresh notebook run runs every code cell. Omit cells.",
      );
    }
    const view = yield* requireNotebook(scope, input.path);
    const declared = notebookParameters(
      view.cells.find((cell) => cell.parameterCell),
      view.language,
    );
    yield* atComputeStep("start");
    yield* noteComputeCall({
      language: view.language,
      sessionKind: "notebook-run",
      sessionUse: "fresh",
    });
    const freshRun = yield* scope.gateway
      .runNotebookFresh({
        cwd: scope.cwd,
        scriptPath: input.path,
        threadId: scope.threadId,
        ...(input.parameters === undefined
          ? {}
          : { parameters: normalizeAgentNotebookParameters(input.parameters, declared) }),
        ...(input.sweep === undefined
          ? {}
          : {
              sweep: input.sweep.map((values) =>
                normalizeAgentNotebookParameters(values, declared),
              ),
            }),
        ...(input.inputs === undefined ? {} : { inputs: input.inputs }),
      })
      .pipe(Effect.mapError(computeFailed));
    yield* atComputeStep("execution");
    const outcome =
      freshRun.outcome ??
      Option.getOrUndefined(
        yield* scope.gateway
          .waitNotebookFresh({ cwd: scope.cwd, scriptPath: input.path, runId: freshRun.runId })
          .pipe(
            Effect.timeoutOption(Duration.seconds(input.waitSeconds ?? DEFAULT_WAIT_SECONDS)),
            Effect.mapError(computeFailed),
          ),
      );
    const current = yield* scope.gateway
      .notebookFreshStatus({
        cwd: scope.cwd,
        scriptPath: input.path,
        runId: freshRun.runId,
      })
      .pipe(Effect.mapError(computeFailed));
    yield* atComputeStep("output");
    yield* noteFreshRun(outcome);
    // A run can end while its status is read, after the wait for it is over.
    const ended = outcome ?? current?.outcome;
    const answered = ended === undefined ? undefined : adviseFreshRun(ended);
    return {
      ...describeNotebook(yield* requireNotebook(scope, input.path)),
      freshRun: {
        ...(current ?? freshRun),
        ...(answered === undefined ? {} : { outcome: answered }),
      },
      ...(answered === undefined || answered._tag === "completed" || input.sweep !== undefined
        ? {}
        : { publication: answered }),
    };
  }
  const view = yield* requireNotebook(scope, input.path);
  const requested = input.cells === undefined ? null : new Set(input.cells);
  const targets = view.cells.filter(
    (cell) =>
      cell.cellType === "code" &&
      cell.source.trim() !== "" &&
      (requested === null || requested.has(cell.id)),
  );
  if (targets.length === 0) {
    return yield* refused("compute_notebook_empty", "None of these cells has code to run.");
  }
  const runs = targets.map((cell) => ({
    cellId: cell.id,
    executionId: ComputeExecutionId.make(NodeCrypto.randomUUID()),
    code: cell.source,
  }));
  const cellByRun = new Map(runs.map((run) => [run.executionId as string, run.cellId]));
  const waitMillis = (input.waitSeconds ?? DEFAULT_WAIT_SECONDS) * 1000;
  const unsettled = (executions: ReadonlyArray<ComputeExecutionRecord>) =>
    executions.some(
      (execution) =>
        cellByRun.has(execution.request.executionId) &&
        (execution.result === null ||
          !TERMINAL_COMPUTE_EXECUTION_STATUSES.has(execution.result.status)),
    );
  const runCells = Effect.fn("ScientComputeToolkit.runNotebookCells")(function* ({
    session,
  }: OwnedSession) {
    const history = scope.gateway
      .listExecutions({ cwd: scope.cwd, sessionId: session.sessionId, limit: RUN_HISTORY_LIMIT })
      .pipe(Effect.mapError(computeFailed));
    // Subscribe before submitting so a fast run cannot finish unobserved.
    const finished = yield* watchRunsFinished(scope, session.sessionId, [...cellByRun.keys()]);
    yield* atComputeStep("submit");
    yield* scope.gateway.submitCells({
      cwd: scope.cwd,
      sessionId: session.sessionId,
      expectedGeneration: session.generation,
      path: input.path,
      ...(requested === null ? { runAll: true } : {}),
      actor: { _tag: "agent", threadId: scope.threadId },
      cells: runs,
    });
    yield* scope.gateway
      .editNotebook({
        cwd: scope.cwd,
        path: input.path,
        edits: runs.map((run) => ({
          _tag: "expect-run" as const,
          cellId: run.cellId,
          execution: run.executionId,
        })),
      })
      .pipe(Effect.mapError(computeFailed));

    yield* atComputeStep("execution");
    // Each history read loads the session's whole run log, so wait on run events and
    // re-read on a slow timer; once events are done or unavailable, poll as before.
    let current = yield* history;
    let waited = 0;
    while (waited < waitMillis && unsettled(current)) {
      const started = yield* Clock.currentTimeMillis;
      if (finished === null || (yield* Deferred.isDone(finished))) {
        yield* Effect.sleep(POLL_INTERVAL);
      } else {
        yield* Deferred.await(finished).pipe(
          Effect.timeoutOption(Duration.millis(Math.min(RECHECK_MILLIS, waitMillis - waited))),
        );
      }
      waited += (yield* Clock.currentTimeMillis) - started;
      current = yield* history;
    }
    return current;
  }, Effect.scoped);
  const executions = yield* useOwnedSession(
    scope,
    view.language,
    { _tag: "file", path: input.path },
    runCells,
  );
  yield* atComputeStep("output");
  yield* noteComputeCall({
    runStatus: worstRunStatus(
      runs.map((run) =>
        computeRunStatus(
          executions.find((execution) => execution.request.executionId === run.executionId)?.result
            ?.status,
        ),
      ),
    ),
  });
  const settled = executions
    .filter((execution) => cellByRun.has(execution.request.executionId))
    .filter(
      (execution) =>
        execution.result !== null &&
        TERMINAL_COMPUTE_EXECUTION_STATUSES.has(execution.result.status),
    )
    .toSorted((left, right) => left.request.submittedAt.localeCompare(right.request.submittedAt));
  for (const execution of settled) yield* recordRun(scope, input.path, cellByRun, execution);
  yield* scope.gateway
    .flushNotebook({ cwd: scope.cwd, path: input.path })
    .pipe(Effect.mapError(computeFailed));

  const after = yield* requireNotebook(scope, input.path);
  const ran = new Set(runs.map((run) => run.cellId));
  // A cell's saved outputs are this run's only when the cell records this run's execution: a
  // run still going, skipped or lost leaves another run's outputs in place.
  const reports = new Map<string, CellRunReport>();
  for (const run of runs) {
    const cell = after.cells.find((entry) => entry.id === run.cellId);
    const record = executions.find(
      (execution) => execution.request.executionId === run.executionId,
    );
    reports.set(run.cellId, {
      owned: cell?.run?.execution === run.executionId,
      status:
        record?.result?.status ??
        (record !== undefined || cell?.pendingExecution === run.executionId
          ? "pending"
          : "not confirmed"),
    });
  }
  const owned = new Set([...reports].flatMap(([cellId, report]) => (report.owned ? [cellId] : [])));
  const figureCells = (input.includeImages ?? true) ? owned : new Set<string>();
  const loaded = yield* loadOutputs(scope, input.path, after, ran, figureCells);
  const { images, numbers } = figuresOf(after, figureCells, loaded);
  return {
    ...describeNotebook(after, ran, {
      loaded,
      figureNumbers: numbers,
      runs: reports,
    }),
    ...(images.length === 0 ? {} : { images }),
  };
});
