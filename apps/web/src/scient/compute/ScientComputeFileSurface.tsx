import type { FilePostRender } from "~/scient/fileSurfaces/StaticTextFileSurface";
import type { EditorSelection } from "@pierre/diffs/edit";
import type { SelectedLineRange } from "@pierre/diffs/react";
import type { ComputeExecutionId, ComputeSessionId } from "@t3tools/contracts/scient-compute";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { classifyMatlabSource } from "@t3tools/contracts/scient-compute";
import { isSqliteScript } from "@t3tools/contracts/scient/computeRunTable";
import * as Schema from "effect/Schema";
import { Link } from "@tanstack/react-router";
import { Columns2, LoaderCircle, Play, Rows2 } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";

import { Button } from "~/components/ui/button";

import { observeResize } from "~/lib/observeResize";

import { EditableFileSurface } from "~/components/files/FilePreviewPanel";
import { analysisEnvironment } from "~/state/analysis";
import { computeEnvironment } from "~/state/compute";
import { useEnvironmentQuery } from "~/state/query";
import type { DraftId } from "~/composerDraftStore";
import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import type { FileSaveResolution } from "~/scient/fileSurfaces/useWorkspaceFileRefresh";
import { ResizeSeparator } from "~/scient/layout/ResizeSeparator";
import { useScientSplit } from "~/scient/layout/useScientSplit";
import { ScientTooltip } from "~/scient/presentation/ScientTooltip";

import { useComputeRunHistory } from "./useComputeRunHistory";
import { ComputePanel } from "./ComputePanel";
import { ComputeResultPicker } from "./ComputeResultPicker";
import {
  getComputeFilePresentation,
  useComputeFilePresentationStore,
  type ComputePanelView,
} from "./computeFilePresentationStore";
import { computeRunLanguageFor, type ComputeSourceLanguage } from "./computeSourceLanguage";
import { ComputeFileActions, type ComputeFileActionsHandle } from "./ComputeFileActions";
import {
  createComputeContextId,
  ensureComputeContext,
  useComputeContextStore,
  type ComputeContextId,
} from "./computeContextStore";
import {
  ComputeBatchResults,
  useComputeBatchRun,
  type ComputeBatchRunModel,
} from "./ComputeBatchResults";
import { useCancelComputeBatchRun } from "./useCancelComputeBatchRun";
import { m } from "~/scient/bidi/englishInterfaceMessages";
import { computeActiveCell, computeCellQuote } from "./computeSourceSlices";
import { EnglishInterfaceScope } from "../bidi/EnglishInterfaceScope";
import {
  DEFAULT_COMPUTE_FILE_SPLIT,
  MIN_COMPUTE_FILE_SPLIT,
  COMPUTE_FILE_SPLIT_KEYBOARD_STEP,
  COMPUTE_FILE_SPLIT_LAYOUT_STORAGE_KEY,
  COMPUTE_FILE_SPLIT_STORAGE_KEY,
  COMPUTE_FILE_VIEW_LABELS,
  COMPUTE_FILE_RESULTS_VIEW_STORAGE_KEY,
  COMPUTE_FILE_VIEWS,
  computeFileViewAfterRun,
  normalizeComputeFileSplit,
  normalizeComputeFileSplitLayout,
  normalizeComputeFileResultsView,
  type ComputeFileSplitLayout,
  type ComputeFileResultsView,
  type ComputeFileView,
} from "./computeFileSurfaceModel";

/** Below this panel width, Split stacks code above results. */
const NARROW_SPLIT_WIDTH = 640;

const SEGMENT_BUTTON_CLASS =
  "flex h-5.5 cursor-pointer items-center justify-center rounded-[5px] text-[11px] leading-[18px] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset";

interface ScientComputeFileSurfaceProps {
  readonly onCite?: import("../markdownEditor/markdownCitation").MarkdownCiteHandler | undefined;
  readonly citationReveal?: import("@t3tools/contracts/fileCitations").FileCitation | undefined;
  readonly citationBaseline?: string | undefined;
  readonly language: ComputeSourceLanguage;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string;
  readonly relativePath: string;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly contents: string;
  readonly initialSource: string;
  readonly revision: string;
  readonly resolvedTheme: "light" | "dark";
  readonly revealRequestId: number;
  readonly wordWrap: boolean;
  readonly sourcePending: boolean;
  readonly onPostRender: FilePostRender;
  readonly onPendingChange: (relativePath: string, pending: boolean) => void;
  readonly onSaveFailure: (relativePath: string, error: unknown) => void;
  readonly onSaveConfirmed: (relativePath: string, contents: string, revision: string) => void;
  readonly onSaveResolutionApplied: () => void;
  readonly saveResolution: FileSaveResolution | null;
  readonly contextId: ComputeContextId;
  readonly onEditorChange?: ComponentProps<typeof EditableFileSurface>["onEditorChange"];
}

/** A stored preference, normalized; storage that cannot be read counts as nothing stored. */
function readStored<T, E, A>(
  key: string,
  schema: Schema.Codec<T, E>,
  normalize: (value: T | null) => A,
): A {
  try {
    return normalize(getLocalStorageItem(key, schema));
  } catch (error) {
    console.error(error);
    return normalize(null);
  }
}

const initialResultsView = () =>
  readStored(COMPUTE_FILE_RESULTS_VIEW_STORAGE_KEY, Schema.String, normalizeComputeFileResultsView);
const initialSplit = () =>
  readStored(COMPUTE_FILE_SPLIT_STORAGE_KEY, Schema.Number, normalizeComputeFileSplit);
const initialSplitLayout = () =>
  readStored(COMPUTE_FILE_SPLIT_LAYOUT_STORAGE_KEY, Schema.String, normalizeComputeFileSplitLayout);

function persist<T, E>(key: string, value: T, schema: Schema.Codec<T, E>): void {
  try {
    setLocalStorageItem(key, value, schema);
  } catch (error) {
    console.error(error);
  }
}

/** A code file with its Compute results. Its interface is English, left to right, in every app language. */
export function ScientComputeFileSurface(props: ScientComputeFileSurfaceProps) {
  const { languageId, runOnly } = props.language;
  const inspection = useEnvironmentQuery(
    languageId === "matlab" || languageId === "sql" || runOnly === true
      ? analysisEnvironment.runtimes({
          environmentId: props.environmentId,
          input: { cwd: props.cwd },
        })
      : null,
  ).data;
  // Read once: Scient must not swap the surface under someone typing a dot command.
  const [sqliteScript] = useState(() => isSqliteScript(props.initialSource));
  const language = computeRunLanguageFor({
    language: props.language,
    relativePath: props.relativePath,
    sqliteScript,
    isAvailable: (id) =>
      inspection === undefined || inspection === null
        ? null
        : inspection.runtimes.find((runtime) => runtime.kind === id)?.availability === "available",
  });
  return (
    <EnglishInterfaceScope>
      {language.languageId === "matlab" || language.runOnly === true ? (
        <BatchComputeFileSurface {...props} language={language} />
      ) : (
        <ComputeFileSurfaceContent {...props} language={language} />
      )}
    </EnglishInterfaceScope>
  );
}

/** A file that runs without a session: Run, or the way to its language's page when it is absent. */
function RunFileButton(props: {
  readonly batch: ComputeBatchRunModel;
  readonly languageId: string;
  readonly languageName: string;
  readonly environmentId: EnvironmentId;
  readonly onRun: () => void;
}) {
  const gt = useGT();
  const { batch } = props;
  const missing = batch.profile?.availability === "missing";
  return (
    <div className="flex items-center justify-end gap-2">
      {missing ? (
        <Button
          size="xs"
          variant="outline"
          render={
            <Link
              to="/settings/scientific-computing/$languageId"
              params={{ languageId: props.languageId }}
              search={{ environmentId: props.environmentId }}
            />
          }
        >
          <T>
            <Var>{props.languageName}</Var> not found
          </T>
        </Button>
      ) : (
        <Button size="xs" variant="outline" disabled={!batch.canStart} onClick={props.onRun}>
          {batch.isStarting ? <LoaderCircle className="animate-spin" /> : <Play />}
          {gt`Run file`}
        </Button>
      )}
    </div>
  );
}

function BatchComputeFileSurface(props: ScientComputeFileSurfaceProps) {
  const resultContextId = useComputeFilePresentationStore(
    (state) => state.presentations[props.contextId]?.resultsContextId ?? null,
  );
  const batchRunId = useComputeContextStore((state) =>
    resultContextId === null ? null : (state.bindings[resultContextId]?.batchRunId ?? null),
  );
  const cancelBatchRun = useCancelComputeBatchRun(m);
  const pastRuns = useEnvironmentQuery(
    analysisEnvironment.runs({
      environmentId: props.environmentId,
      input: { cwd: props.cwd, relativePath: props.relativePath, limit: 1 },
    }),
  );
  // What was read before this file's last run says it has none.
  const refreshPastRuns = pastRuns.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads the file's run history from the server when its tab opens
  useEffect(() => refreshPastRuns(), [refreshPastRuns]);
  const batch = useComputeBatchRun(
    {
      environmentId: props.environmentId,
      threadRef: props.threadRef,
      cwd: props.cwd,
      relativePath: props.relativePath,
      sourceRevision: props.revision,
      sourcePending: props.sourcePending,
      runtimeKind: props.language.languageId,
      runtimeLabel: props.language.displayName,
    },
    {
      runId: batchRunId,
      onRunReserved: (runId) => {
        const parent = ensureComputeContext({
          contextId: props.contextId,
          environmentId: props.environmentId,
          cwd: props.cwd,
          relativePath: props.relativePath,
          ownerKey: props.contextId,
        });
        if (parent.lifecycle === "closing" || parent.lifecycle === "close-failed") return false;
        const childId = createComputeContextId();
        ensureComputeContext({
          contextId: childId,
          parentContextId: props.contextId,
          batchRunId: runId,
          startedAt: new Date().toISOString(),
          environmentId: props.environmentId,
          cwd: props.cwd,
          relativePath: props.relativePath,
          ownerKey: props.contextId,
        });
        useComputeFilePresentationStore.getState().setResultsContext(props.contextId, childId);
        return true;
      },
      onRunStarted: (run) => {
        const binding = Object.values(useComputeContextStore.getState().bindings).find(
          (candidate) =>
            candidate.parentContextId === props.contextId &&
            candidate.batchRunId === run.receipt.runId,
        );
        if (binding?.lifecycle === "closing" || binding?.lifecycle === "close-failed") {
          void cancelBatchRun({
            environmentId: props.environmentId,
            cwd: props.cwd,
            runId: run.receipt.runId,
            waitForExit: true,
          });
        }
      },
      onStartRejected: (runId) => {
        const binding = Object.values(useComputeContextStore.getState().bindings).find(
          (candidate) =>
            candidate.parentContextId === props.contextId && candidate.batchRunId === runId,
        );
        if (binding === undefined) return;
        useComputeContextStore.getState().removeContext(binding.contextId);
        const presentation = getComputeFilePresentation(props.contextId);
        if (presentation.resultsContextId === binding.contextId) {
          useComputeFilePresentationStore.getState().setResultsContext(props.contextId, null);
        }
      },
    },
  );
  return (
    <ComputeFileSurfaceContent
      {...props}
      batch={batch}
      hasRun={batchRunId !== null || (pastRuns.data?.runs.length ?? 0) > 0}
    />
  );
}

function ComputeFileSurfaceContent(
  props: ScientComputeFileSurfaceProps & {
    readonly batch?: ComputeBatchRunModel;
    readonly hasRun?: boolean;
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const view = useComputeFilePresentationStore(
    (state) => state.presentations[props.contextId]?.view ?? "code",
  );
  const panelView = useComputeFilePresentationStore(
    (state) => state.presentations[props.contextId]?.panelView ?? "results",
  );
  const setFileView = useComputeFilePresentationStore((state) => state.setFileView);
  const setPanelView = useComputeFilePresentationStore((state) => state.setPanelView);
  const resultsContextId = useComputeFilePresentationStore(
    (state) => state.presentations[props.contextId]?.resultsContextId ?? props.contextId,
  );
  const showingBatch = useComputeContextStore(
    (state) =>
      props.language.runOnly === true || state.bindings[resultsContextId]?.batchRunId !== undefined,
  );
  const hasSession = useComputeContextStore(
    (state) => (state.bindings[props.contextId]?.sessionId ?? null) !== null,
  );
  const sessions = useEnvironmentQuery(
    computeEnvironment.sessions({ environmentId: props.environmentId, input: { cwd: props.cwd } }),
  );
  const refreshSessions = sessions.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads the project's sessions from the server when this file's tab opens
  useEffect(() => refreshSessions(), [refreshSessions]);
  const hadSession = sessions.data?.some(
    (session) => session.owner?._tag === "file" && session.owner.path === props.relativePath,
  );
  // There is nothing to switch to until the file has a result.
  const fileHistory = useComputeRunHistory(
    props.environmentId,
    props.language.runOnly ? null : { cwd: props.cwd, path: props.relativePath, limit: 200 },
  );
  const hasAgentRuns = fileHistory.runs.some(
    ({ execution }) => execution.request.actor !== undefined,
  );
  const [showSessionRuns, setShowSessionRuns] = useState(false);
  const showViews =
    view !== "code" || props.hasRun === true || hasSession || hadSession === true || hasAgentRuns;
  // A file with runs but no session, such as MATLAB reopened, has only those runs to show.
  const onlyRuns = props.hasRun === true && !hasSession && hadSession !== true;
  const [preferredResultsView, setPreferredResultsView] =
    useState<ComputeFileResultsView>(initialResultsView);
  const [split, setSplit] = useState(initialSplit);
  const [splitLayout, setSplitLayout] = useState<ComputeFileSplitLayout>(initialSplitLayout);
  const [selection, setSelection] = useState<{
    readonly start: number;
    readonly end: number;
  } | null>(null);
  const [editorSelection, setEditorSelection] = useState<EditorSelection | null>(null);
  const [focusExecution, setFocusExecution] = useState<{
    readonly sessionId: ComputeSessionId;
    readonly executionId: ComputeExecutionId;
  } | null>(null);
  const actionsRef = useRef<ComputeFileActionsHandle>(null);

  const activeCellRange: SelectedLineRange | null = (() => {
    const cell = computeActiveCell(props.contents, editorSelection, props.language.cellMarker);
    return cell === null ? null : { start: cell.range.startLine + 1, end: cell.range.endLine + 1 };
  })();
  const hasExplicitCells = props.contents
    .split(/\r?\n/)
    .some((line) => props.language.cellMarker.test(line));
  const sourceRunUnavailableReason =
    props.language.languageId === "matlab"
      ? classifyMatlabSource({ path: props.relativePath, code: props.contents }).reason
      : null;

  const selectView = (next: ComputeFileView) => {
    setFileView(props.contextId, next);
    if (next === "code") return;
    setPreferredResultsView(next);
    persist(COMPUTE_FILE_RESULTS_VIEW_STORAGE_KEY, next, Schema.String);
  };
  const selectSplitLayout = (next: ComputeFileSplitLayout) => {
    setSplitLayout(next);
    persist(COMPUTE_FILE_SPLIT_LAYOUT_STORAGE_KEY, next, Schema.String);
  };
  const commitSplit = (next: number) => {
    setSplit(next);
    persist(COMPUTE_FILE_SPLIT_STORAGE_KEY, next, Schema.Number);
  };
  // Side by side needs room for both panes; a narrow panel stacks them without changing the choice.
  const [narrow, setNarrow] = useState(false);
  const observeWidth = (element: HTMLDivElement | null) => {
    if (element === null) return;
    return observeResize(element, () => setNarrow(element.clientWidth < NARROW_SPLIT_WIDTH));
  };
  const effectiveSplitLayout = narrow ? "stacked" : splitLayout;
  const isStacked = view === "split" && effectiveSplitLayout === "stacked";
  const { containerRef, primaryPaneRef, separatorHandlers } = useScientSplit({
    active: view === "split",
    axis: effectiveSplitLayout === "stacked" ? "y" : "x",
    fraction: split,
    minimum: MIN_COMPUTE_FILE_SPLIT,
    fallback: DEFAULT_COMPUTE_FILE_SPLIT,
    keyboardStep: COMPUTE_FILE_SPLIT_KEYBOARD_STEP,
    onCommit: commitSplit,
  });
  const handleRunRequested = () => {
    useComputeFilePresentationStore.getState().setResultsContext(props.contextId, null);
    const currentView = getComputeFilePresentation(props.contextId).view;
    setFileView(props.contextId, computeFileViewAfterRun(currentView, preferredResultsView));
    setPanelView(props.contextId, "results");
  };
  const handleEmptyResultsRun = () => {
    actionsRef.current?.runFile();
  };
  const handlePanelViewChange = (next: ComputePanelView) => setPanelView(props.contextId, next);
  const handleExecutionSubmitted = (
    sessionId: ComputeSessionId,
    executionId: ComputeExecutionId,
  ) => {
    setFocusExecution({ sessionId, executionId });
  };
  const handleFocusConsumed = (executionId: string) => {
    setFocusExecution((current) => (current?.executionId === executionId ? null : current));
  };

  const showEditor = view !== "results";
  const showResults = view !== "code";

  return (
    <div
      ref={observeWidth}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      dir="ltr"
      lang="en"
    >
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/60 bg-muted/20 px-2 py-1">
        {showViews ? (
          <div
            className="flex shrink-0 items-center gap-px rounded-[6px] border border-border p-px"
            role="group"
            aria-label={gt`${{ language: props.language.displayName }} view layout`}
          >
            {COMPUTE_FILE_VIEWS.map((candidate) => (
              <button
                key={candidate}
                type="button"
                className={cn(
                  SEGMENT_BUTTON_CLASS,
                  "px-2",
                  view === candidate && "bg-accent text-accent-foreground",
                )}
                aria-pressed={view === candidate}
                onClick={() => selectView(candidate)}
              >
                {messages(COMPUTE_FILE_VIEW_LABELS[candidate])}
              </button>
            ))}
          </div>
        ) : null}
        {(showingBatch || onlyRuns) && hasAgentRuns && view !== "code" ? (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-pressed={showSessionRuns}
            onClick={() => setShowSessionRuns((current) => !current)}
          >
            <T>Session runs</T>
          </Button>
        ) : null}
        {view === "split" && !narrow ? (
          <div
            className="flex shrink-0 items-center gap-px rounded-[6px] border border-border p-px"
            role="group"
            aria-label={gt`Split layout orientation`}
          >
            <ScientTooltip content={gt`Side by side`}>
              <button
                type="button"
                className={cn(
                  SEGMENT_BUTTON_CLASS,
                  "w-5.5",
                  splitLayout === "side-by-side" && "bg-accent text-accent-foreground",
                )}
                aria-pressed={splitLayout === "side-by-side"}
                aria-label={gt`Arrange code and results side by side`}
                onClick={() => selectSplitLayout("side-by-side")}
              >
                <Columns2 className="size-3" />
              </button>
            </ScientTooltip>
            <ScientTooltip content={gt`Stacked`}>
              <button
                type="button"
                className={cn(
                  SEGMENT_BUTTON_CLASS,
                  "w-5.5",
                  splitLayout === "stacked" && "bg-accent text-accent-foreground",
                )}
                aria-pressed={splitLayout === "stacked"}
                aria-label={gt`Stack code above results`}
                onClick={() => selectSplitLayout("stacked")}
              >
                <Rows2 className="size-3" />
              </button>
            </ScientTooltip>
          </div>
        ) : null}
        <div className="min-w-22 flex-1">
          {props.language.runOnly === true && props.batch !== undefined ? (
            <RunFileButton
              batch={props.batch}
              languageId={props.language.languageId}
              languageName={props.language.displayName}
              environmentId={props.environmentId}
              onRun={() => {
                handleRunRequested();
                void props.batch?.start();
              }}
            />
          ) : (
            <ComputeFileActions
              ref={actionsRef}
              language={props.language}
              environmentId={props.environmentId}
              cwd={props.cwd}
              relativePath={props.relativePath}
              contents={props.contents}
              sourceRevision={props.revision}
              sourcePending={props.sourcePending}
              selection={selection}
              editorSelection={editorSelection}
              contextId={props.contextId}
              onRunRequested={handleRunRequested}
              onShowMatlabOneShot={() => {
                handleRunRequested();
                void props.batch?.start();
              }}
              batchCanStart={props.batch?.canStart ?? false}
              onExecutionSubmitted={handleExecutionSubmitted}
            />
          )}
        </div>
      </div>

      <div
        ref={containerRef}
        className={cn("flex min-h-0 flex-1 overflow-hidden", isStacked ? "flex-col" : "flex-row")}
      >
        {showEditor ? (
          <div
            ref={primaryPaneRef}
            className={cn("flex min-h-0 min-w-0 flex-1 flex-col", view === "split" && "grow-0")}
          >
            <EditableFileSurface
              threadRef={props.threadRef}
              onCite={props.onCite}
              citationReveal={props.citationReveal}
              citationBaseline={props.citationBaseline}
              environmentId={props.environmentId}
              cwd={props.cwd}
              relativePath={props.relativePath}
              composerDraftTarget={props.composerDraftTarget}
              contents={props.contents}
              initialSource={props.initialSource}
              revision={props.revision}
              resolvedTheme={props.resolvedTheme}
              revealRequestId={props.revealRequestId}
              wordWrap={props.wordWrap}
              onPostRender={props.onPostRender}
              onPendingChange={props.onPendingChange}
              onSaveFailure={props.onSaveFailure}
              onSaveConfirmed={props.onSaveConfirmed}
              onSaveResolutionApplied={props.onSaveResolutionApplied}
              saveResolution={props.saveResolution}
              onEditorChange={props.onEditorChange}
              onSelectionChange={setSelection}
              activeLineRange={activeCellRange}
              caretQuote={(source, line) =>
                computeCellQuote(source, line, props.language.cellMarker)
              }
              onEditorSelectionChange={setEditorSelection}
              gutterUtilityVisibility="hover"
              {...(hasExplicitCells
                ? {
                    renderEditorGutterAction: (
                      getHoveredLine: () => { lineNumber: number } | undefined,
                    ) => (
                      <button
                        type="button"
                        className="flex size-5 cursor-pointer items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        aria-label={gt`Run cell`}
                        onClick={() => {
                          const hoveredLine = getHoveredLine();
                          if (hoveredLine !== undefined) {
                            actionsRef.current?.runCellAtLine(hoveredLine.lineNumber);
                          }
                        }}
                      >
                        <Play className="size-3" />
                      </button>
                    ),
                  }
                : {})}
              onRunShortcut={(currentSelection) => actionsRef.current?.runPrimary(currentSelection)}
            />
          </div>
        ) : null}

        {showResults ? (
          <div
            className={cn(
              "relative flex min-h-0 min-w-0 flex-1 flex-col",
              showEditor && (isStacked ? "border-t border-border" : "border-s border-border"),
            )}
          >
            {showEditor ? (
              <ResizeSeparator
                orientation={isStacked ? "horizontal" : "vertical"}
                className={cn("absolute", isStacked ? "inset-x-0 -top-1" : "inset-y-0 -start-1")}
                tabIndex={0}
                aria-label={gt`Resize ${{ language: props.language.displayName }} results`}
                aria-valuemin={Math.round(MIN_COMPUTE_FILE_SPLIT * 100)}
                aria-valuemax={Math.round((1 - MIN_COMPUTE_FILE_SPLIT) * 100)}
                aria-valuenow={Math.round(split * 100)}
                {...separatorHandlers}
              />
            ) : null}
            {(showingBatch || onlyRuns) && !showSessionRuns && props.batch !== undefined ? (
              <ComputeBatchResults
                key={resultsContextId}
                model={props.batch}
                onRevealCode={() => {
                  if (view === "results") setFileView(props.contextId, "split");
                }}
                {...(props.language.runOnly === true || onlyRuns
                  ? {}
                  : { resultPicker: <ComputeResultPicker contextId={props.contextId} /> })}
              />
            ) : (
              <ComputePanel
                key={resultsContextId}
                resultPicker={<ComputeResultPicker contextId={props.contextId} />}
                environmentId={props.environmentId}
                cwd={props.cwd}
                threadRef={props.threadRef}
                sourcePath={props.relativePath}
                sourceRunUnavailableReason={sourceRunUnavailableReason}
                contextId={showSessionRuns ? props.contextId : resultsContextId}
                focusExecutionId={focusExecution?.executionId ?? null}
                onFocusConsumed={handleFocusConsumed}
                onRunSource={handleEmptyResultsRun}
                panelView={panelView}
                onPanelViewChange={handlePanelViewChange}
                embedded
              />
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
