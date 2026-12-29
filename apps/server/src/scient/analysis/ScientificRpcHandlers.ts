/**
 * Handlers for Scient's analysis and compute RPC group, and the analysis
 * runtime inspection that the shared repository group carries. ws.ts builds
 * them per connection with its authorized RPC wrappers.
 *
 * @module ScientificRpcHandlers
 */
import { WS_METHODS, WsRepositoryRpcGroup, WsScientificRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { ScientRpcHandlerSubset, ScientRpcObservers } from "../ScientRpcObservers.ts";
import type { makeComputeConsoleNotebook } from "../compute/ComputeConsoleNotebook.ts";
import type { makeComputeNotebookOutputs } from "../compute/ComputeNotebookOutputs.ts";
import {
  type makeNotebookReader,
  readNotebookWithAlternatives,
} from "../notebook/notebookReader.ts";
import type { makeNotebookRuns } from "../notebook/notebookRuns.ts";
import { deliverWaitingRuns } from "../notebook/NotebookRunRecorder.ts";
import type * as NotebookStore from "../notebook/NotebookStore.ts";
import type * as OfficeStore from "../office/OfficeStore.ts";
import type { makeComputeOutputSave } from "../compute/ComputeOutputSave.ts";
import type { ComputeRpcGateway } from "../compute/ComputeRpcGateway.ts";
import { profileTablePage } from "../data/TableProfile.ts";
import type { DataViews } from "../data/DataViews.ts";
import type * as DataTables from "../data/DataTables.ts";
import type { ResultHandoff } from "../results/handoff/ResultHandoff.ts";
import type { ResultOperations } from "../results/resultOperations.ts";
import type * as AnalysisService from "./AnalysisService.ts";

const ACTIVE_WORK_CHECK_INTERVAL = "1 second";

export const makeScientificRpcHandlers = ({
  observeRpcEffect,
  observeRpcStreamEffect,
  analysis,
  computeGateway,
  saveComputeOutput,
  notebooks,
  office,
  notebookReader,
  notebookRuns,
  saveConsoleNotebook,
  computeNotebookOutputs,
  dataTables,
  dataViews,
  results,
  resultHandoff,
}: Pick<ScientRpcObservers, "observeRpcEffect" | "observeRpcStreamEffect"> & {
  readonly analysis: AnalysisService.AnalysisService["Service"];
  readonly computeGateway: ComputeRpcGateway;
  readonly saveComputeOutput: ReturnType<typeof makeComputeOutputSave>;
  readonly notebookReader: ReturnType<typeof makeNotebookReader>;
  readonly notebookRuns: Pick<
    ReturnType<typeof makeNotebookRuns>,
    "start" | "status" | "watch" | "stop"
  >;
  readonly notebooks: NotebookStore.NotebookStore["Service"];
  readonly office: OfficeStore.OfficeStore["Service"];
  readonly saveConsoleNotebook: ReturnType<typeof makeComputeConsoleNotebook>;
  readonly computeNotebookOutputs: ReturnType<typeof makeComputeNotebookOutputs>;
  readonly dataViews: DataViews["Service"];
  readonly dataTables: DataTables.DataTables["Service"];
  readonly results: ResultOperations;
  readonly resultHandoff: ResultHandoff;
}) => {
  // Most handlers differ only in method, effect and aggregate.
  const observeIn =
    (aggregate: string) =>
    <A, E, R>(method: string, effect: Effect.Effect<A, E, R>) =>
      observeRpcEffect(method, effect, { "rpc.aggregate": aggregate });
  const analysisRpc = observeIn("analysis");
  const computeRpc = observeIn("compute");
  const workspaceRpc = observeIn("workspace");
  return WsScientificRpcGroup.of({
    [WS_METHODS.analysisStartRun]: (input) =>
      analysisRpc(WS_METHODS.analysisStartRun, analysis.startRun(input)),
    [WS_METHODS.analysisCancelRun]: (input) =>
      analysisRpc(WS_METHODS.analysisCancelRun, analysis.cancelRun(input)),
    [WS_METHODS.analysisListRuns]: (input) =>
      analysisRpc(WS_METHODS.analysisListRuns, analysis.listRuns(input)),
    [WS_METHODS.analysisGetRun]: (input) =>
      analysisRpc(WS_METHODS.analysisGetRun, analysis.getRun(input)),
    [WS_METHODS.analysisStorageSummary]: (input) =>
      analysisRpc(WS_METHODS.analysisStorageSummary, analysis.storageSummary(input)),
    [WS_METHODS.analysisCleanupRun]: (input) =>
      analysisRpc(WS_METHODS.analysisCleanupRun, analysis.cleanupRun(input)),
    [WS_METHODS.analysisCleanupProject]: (input) =>
      analysisRpc(WS_METHODS.analysisCleanupProject, analysis.cleanupProject(input)),
    [WS_METHODS.analysisPromoteRun]: (input) =>
      analysisRpc(WS_METHODS.analysisPromoteRun, analysis.promoteRun(input)),
    [WS_METHODS.subscribeAnalysisRuns]: (input) =>
      observeRpcStreamEffect(WS_METHODS.subscribeAnalysisRuns, analysis.subscribeRuns(input), {
        "rpc.aggregate": "analysis",
      }),
    [WS_METHODS.computeInspectRuntimes]: (input) =>
      computeRpc(WS_METHODS.computeInspectRuntimes, computeGateway.inspectRuntimes(input)),
    // Counting reads memory only, so it checks here each second and sends only changes.
    [WS_METHODS.subscribeComputeActiveWork]: () =>
      observeRpcStreamEffect(
        WS_METHODS.subscribeComputeActiveWork,
        Effect.succeed(
          Stream.tick(ACTIVE_WORK_CHECK_INTERVAL).pipe(
            Stream.mapEffect(() =>
              Effect.all([computeGateway.activeWork, analysis.activeRunCount]),
            ),
            Stream.map(([sessions, files]) => sessions + files),
            Stream.changes,
            Stream.map((count) => ({ count })),
          ),
        ),
        { "rpc.aggregate": "compute" },
      ),
    [WS_METHODS.computeRuntimeInventory]: (input) =>
      computeRpc(WS_METHODS.computeRuntimeInventory, computeGateway.runtimeInventory(input)),
    [WS_METHODS.computeVerifyRuntime]: (input) =>
      computeRpc(WS_METHODS.computeVerifyRuntime, computeGateway.verifyRuntime(input)),
    [WS_METHODS.computeManagedRuntimeStatus]: (input) =>
      computeRpc(
        WS_METHODS.computeManagedRuntimeStatus,
        computeGateway.managedRuntimeStatus(input),
      ),
    [WS_METHODS.computeManageRuntime]: (input) =>
      computeRpc(WS_METHODS.computeManageRuntime, computeGateway.manageRuntime(input)),
    [WS_METHODS.computeCancelManagedRuntime]: (input) =>
      computeRpc(
        WS_METHODS.computeCancelManagedRuntime,
        computeGateway.cancelManagedRuntime(input),
      ),
    [WS_METHODS.computeAddPythonLibrary]: (input) =>
      computeRpc(
        WS_METHODS.computeAddPythonLibrary,
        // The app needs only success; what was installed is for agents.
        computeGateway.addPythonLibrary(input).pipe(Effect.asVoid),
      ),
    [WS_METHODS.computeStartSession]: (input) =>
      computeRpc(WS_METHODS.computeStartSession, computeGateway.startSession(input)),
    [WS_METHODS.computeListSessions]: (input) =>
      computeRpc(WS_METHODS.computeListSessions, computeGateway.listSessions(input)),
    [WS_METHODS.computeGetSession]: (input) =>
      computeRpc(WS_METHODS.computeGetSession, computeGateway.getSession(input)),
    [WS_METHODS.computeRestartSession]: (input) =>
      computeRpc(WS_METHODS.computeRestartSession, computeGateway.restartSession(input)),
    [WS_METHODS.computeStopSession]: (input) =>
      computeRpc(WS_METHODS.computeStopSession, computeGateway.stopSession(input)),
    [WS_METHODS.computeSubmitExecution]: (input) =>
      computeRpc(WS_METHODS.computeSubmitExecution, computeGateway.submitExecution(input)),
    [WS_METHODS.computeCancelExecution]: (input) =>
      computeRpc(WS_METHODS.computeCancelExecution, computeGateway.cancelExecution(input)),
    [WS_METHODS.computeInterruptSession]: (input) =>
      computeRpc(WS_METHODS.computeInterruptSession, computeGateway.interruptSession(input)),
    [WS_METHODS.computeListExecutions]: (input) =>
      computeRpc(WS_METHODS.computeListExecutions, computeGateway.listExecutions(input)),
    [WS_METHODS.computeRunHistory]: (input) =>
      computeRpc(WS_METHODS.computeRunHistory, computeGateway.runHistory(input, analysis.listRuns)),
    [WS_METHODS.computeListOutputs]: (input) =>
      computeRpc(WS_METHODS.computeListOutputs, computeGateway.listOutputs(input)),
    [WS_METHODS.computeInspectVariables]: (input) =>
      computeRpc(WS_METHODS.computeInspectVariables, computeGateway.inspectVariables(input)),
    [WS_METHODS.computeReadTable]: (input) =>
      computeRpc(WS_METHODS.computeReadTable, computeGateway.readTable(input)),
    [WS_METHODS.dataReadFileTable]: (input) =>
      workspaceRpc(WS_METHODS.dataReadFileTable, dataTables.readFileTable(input)),
    [WS_METHODS.dataProfileFile]: (input) =>
      observeRpcStreamEffect(
        WS_METHODS.dataProfileFile,
        Effect.succeed(dataViews.profileFile(input)),
        {
          "rpc.aggregate": "workspace",
        },
      ),
    [WS_METHODS.dataProfileVariable]: (input) =>
      computeRpc(
        WS_METHODS.dataProfileVariable,
        computeGateway
          .readTable({
            ...input,
            profile: true,
            query: { offset: 0, limit: 200, sort: null, search: "" },
          })
          .pipe(Effect.map(profileTablePage)),
      ),
    [WS_METHODS.dataViewRevision]: (input) =>
      observeRpcEffect(WS_METHODS.dataViewRevision, dataViews.viewRevision(input), {
        "rpc.aggregate": "filesystem",
      }),
    [WS_METHODS.dataReadView]: (input) =>
      workspaceRpc(WS_METHODS.dataReadView, dataViews.readView(input)),
    [WS_METHODS.dataProfileView]: (input) =>
      workspaceRpc(WS_METHODS.dataProfileView, dataViews.profileView(input)),
    [WS_METHODS.dataSaveView]: (input) =>
      workspaceRpc(WS_METHODS.dataSaveView, dataViews.saveView(input)),
    [WS_METHODS.dataMaterializeView]: (input) =>
      workspaceRpc(WS_METHODS.dataMaterializeView, dataViews.materializeView(input)),
    [WS_METHODS.computeSaveConsoleNotebook]: (input) =>
      computeRpc(WS_METHODS.computeSaveConsoleNotebook, saveConsoleNotebook(input)),
    [WS_METHODS.computeSaveOutput]: (input) =>
      computeRpc(WS_METHODS.computeSaveOutput, saveComputeOutput(input)),
    [WS_METHODS.computeResultsResolve]: (input) =>
      computeRpc(WS_METHODS.computeResultsResolve, results.resolve(input)),
    [WS_METHODS.computeResultsHistory]: (input) =>
      computeRpc(WS_METHODS.computeResultsHistory, results.history(input)),
    [WS_METHODS.computeResultsCompare]: (input) =>
      computeRpc(WS_METHODS.computeResultsCompare, results.compare(input)),
    [WS_METHODS.computeResultsPreview]: (input) =>
      computeRpc(WS_METHODS.computeResultsPreview, results.preview(input)),
    [WS_METHODS.computeResultsSetup]: (input) =>
      computeRpc(WS_METHODS.computeResultsSetup, results.setup(input)),
    [WS_METHODS.computeResultsList]: (input) =>
      computeRpc(WS_METHODS.computeResultsList, results.list(input)),
    [WS_METHODS.computeResultsPublication]: (input) =>
      computeRpc(WS_METHODS.computeResultsPublication, results.runPublication(input)),
    [WS_METHODS.computeResultsAttemptOutput]: (input) =>
      computeRpc(WS_METHODS.computeResultsAttemptOutput, results.attemptOutput(input)),
    [WS_METHODS.computeResultsHandoffChoices]: (input) =>
      computeRpc(WS_METHODS.computeResultsHandoffChoices, resultHandoff.choices(input)),
    [WS_METHODS.computeResultsExport]: (input) =>
      computeRpc(WS_METHODS.computeResultsExport, resultHandoff.exportPackage(input)),
    [WS_METHODS.computeResultsExportProgress]: (input) =>
      computeRpc(WS_METHODS.computeResultsExportProgress, resultHandoff.exportProgress(input)),
    [WS_METHODS.computeResultsVerify]: (input) =>
      computeRpc(WS_METHODS.computeResultsVerify, resultHandoff.verify(input)),
    [WS_METHODS.computeResultsCancelVerification]: (input) =>
      computeRpc(
        WS_METHODS.computeResultsCancelVerification,
        resultHandoff.cancelVerification(input),
      ),
    [WS_METHODS.computeResultsPlaceFigure]: (input) =>
      computeRpc(WS_METHODS.computeResultsPlaceFigure, results.placeFigure(input)),
    [WS_METHODS.computeResultsRerun]: (input) =>
      computeRpc(WS_METHODS.computeResultsRerun, results.rerun(input)),
    [WS_METHODS.computeResultsPlaceLatex]: (input) =>
      computeRpc(WS_METHODS.computeResultsPlaceLatex, results.placeLatex(input)),
    [WS_METHODS.computeResultsPlacements]: (input) =>
      computeRpc(WS_METHODS.computeResultsPlacements, results.placements(input)),
    [WS_METHODS.computeResultsUpdateFiles]: (input) =>
      computeRpc(WS_METHODS.computeResultsUpdateFiles, results.updateFiles(input)),
    [WS_METHODS.computeResultsUndoUpdate]: (input) =>
      computeRpc(WS_METHODS.computeResultsUndoUpdate, results.undoUpdate(input)),
    [WS_METHODS.computeSubmitCells]: (input) =>
      computeRpc(WS_METHODS.computeSubmitCells, computeGateway.submitCells(input)),
    [WS_METHODS.notebookFreshStart]: (input) =>
      computeRpc(WS_METHODS.notebookFreshStart, notebookRuns.start(input)),
    [WS_METHODS.notebookFreshStatus]: (input) =>
      computeRpc(WS_METHODS.notebookFreshStatus, notebookRuns.status(input)),
    [WS_METHODS.notebookFreshStop]: (input) =>
      computeRpc(WS_METHODS.notebookFreshStop, notebookRuns.stop(input)),
    [WS_METHODS.subscribeNotebookFreshRun]: (input) =>
      observeRpcStreamEffect(WS_METHODS.subscribeNotebookFreshRun, notebookRuns.watch(input), {
        "rpc.aggregate": "compute",
      }),
    [WS_METHODS.notebookRead]: (input) =>
      workspaceRpc(
        WS_METHODS.notebookRead,
        readNotebookWithAlternatives(input, notebooks.read, notebookReader).pipe(
          Effect.tap((view) =>
            view === null
              ? Effect.void
              : deliverWaitingRuns(
                  computeGateway,
                  notebooks,
                  computeNotebookOutputs,
                  input,
                  view,
                ).pipe(Effect.ignore, Effect.forkDetach),
          ),
        ),
      ),
    [WS_METHODS.notebookReadOutput]: (input) =>
      workspaceRpc(WS_METHODS.notebookReadOutput, notebooks.readOutput(input)),
    [WS_METHODS.notebookEdit]: (input) =>
      workspaceRpc(WS_METHODS.notebookEdit, notebooks.edit(input)),
    [WS_METHODS.subscribeOfficeDocument]: (input) =>
      observeRpcStreamEffect(
        WS_METHODS.subscribeOfficeDocument,
        Effect.succeed(office.connect(input)),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.officeSend]: (input) => workspaceRpc(WS_METHODS.officeSend, office.send(input)),
    [WS_METHODS.notebookRecordRun]: (input) =>
      workspaceRpc(
        WS_METHODS.notebookRecordRun,
        notebooks.recordRun(input, computeNotebookOutputs),
      ),
    [WS_METHODS.subscribeComputeSessions]: (input) =>
      observeRpcStreamEffect(
        WS_METHODS.subscribeComputeSessions,
        computeGateway.subscribeSessions(input),
        { "rpc.aggregate": "compute" },
      ),
  });
};

export const makeAnalysisRuntimeInspectionHandlers = ({
  observeRpcEffect,
  analysis,
}: Pick<ScientRpcObservers, "observeRpcEffect"> & {
  readonly analysis: AnalysisService.AnalysisService["Service"];
}) =>
  ({
    [WS_METHODS.analysisInspectRuntimes]: (input) =>
      observeRpcEffect(WS_METHODS.analysisInspectRuntimes, analysis.inspectRuntimes(input), {
        "rpc.aggregate": "analysis",
      }),
  }) satisfies ScientRpcHandlerSubset<
    typeof WsRepositoryRpcGroup,
    typeof WS_METHODS.analysisInspectRuntimes
  >;
