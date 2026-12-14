// SCIENT-FORK: Scient services the production RPC routes (`Ws.layer`) require.
// Tests that build the real routes but never call a Scient capability provide these
// mocks; an unexpected call fails through `Layer.mock`.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ConversationForkService } from "../orchestration-v2/scient-fork/ConversationForkService.ts";
import * as ThreadMcpStatusRegistry from "../mcpApps/ThreadMcpStatusRegistry.ts";
import * as AnalysisService from "../scient/analysis/AnalysisService.ts";
import * as ScientificRunServices from "../scient/analysis/ScientificRunServices.ts";
import { BrowserHistory } from "../scient/browserHistory/BrowserHistory.ts";
import * as ComputeSessionService from "../scient/compute/ComputeSessionService.ts";
import { ScientificRuntimePreferences } from "../scient/compute/ScientificRuntimePreferences.ts";
import { ConversationExportService } from "../scient/conversationExport/ConversationExportService.ts";
import * as DataTables from "../scient/data/DataTables.ts";
import * as DataViews from "../scient/data/DataViews.ts";
import * as GeneratedDocumentStore from "../scient/documentArtifacts/GeneratedDocumentStore.ts";
import * as DocumentHostBroker from "../scient/documents/DocumentHostBroker.ts";
import { EditorFlush } from "../scient/editorFlush/EditorFlush.ts";
import { ExecutionProcess } from "../scient/execution/LocalExecutionProcess.ts";
import { ExtensionsChangeFeed } from "../scient/extensions/ExtensionsRpcHandlers.ts";
import * as ExtensionsServices from "../scient/extensions/ExtensionsServices.ts";
import * as NotebookStore from "../scient/notebook/NotebookStore.ts";
import { NotebookRunJobs } from "../scient/notebook/NotebookRunJobs.ts";
import { PodcastJobs } from "../scient/podcast/PodcastJobs.ts";
import { WorkspaceBindingResolver } from "../scient/projectScope/WorkspaceBindingResolver.ts";
import * as ProviderConnectionManager from "../scient/providerLifecycle/ProviderConnectionManager.ts";
import * as ProviderLifecycleCoordinator from "../scient/providerLifecycle/ProviderLifecycleCoordinator.ts";
import { ProviderModelFreshness } from "../scient/providerLifecycle/ProviderModelFreshness.ts";
import * as ProviderRuntimeManager from "../scient/providerLifecycle/ProviderRuntimeManager.ts";
import { ScientAgentBackgroundRuntime } from "../scient/providerLifecycle/ScientAgentBackgroundRuntime.ts";
import * as ComputeResults from "../scient/results/ComputeResults.ts";
import * as ThreadRoomService from "../scient/room/ThreadRoomService.ts";
import { WhatsAppService } from "../scient/whatsapp/WhatsAppService.ts";
import { WhatsAppTalk } from "../scient/whatsapp/WhatsAppTalk.ts";
import * as Speech from "../speech/SpeechService.ts";
import * as SpeechCloud from "../transcription/CloudEngines.ts";
import { TranscriptionJobs } from "../transcription/TranscriptionJobs.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import { WorkspacePaths } from "../workspace/WorkspacePaths.ts";

/**
 * Scient services the routes need, plus what the real `ScientificRunServices.layer`
 * needs, for tests that build that layer themselves.
 */
export const layerScientRpcUnusedDependencies = Layer.mergeAll(
  Layer.mock(TranscriptionJobs)({}),
  Layer.mock(PodcastJobs)({}),
  Layer.mock(AnalysisService.AnalysisService)({}),
  Layer.mock(ComputeSessionService.ComputeSessionService)({ runtimeDescriptors: [] }),
  Layer.mock(DataTables.DataTables)({}),
  Layer.mock(DataViews.DataViews)({}),
  Layer.mock(NotebookStore.NotebookStore)({}),
  // Fresh notebook RPCs share a server-lifetime owner.
  Layer.mock(NotebookRunJobs)({}),
  Layer.mock(ComputeResults.ComputeResults)({}),
  Layer.mock(ScientificRuntimePreferences)({}),
  Layer.mock(ConversationExportService)({}),
  Layer.mock(ConversationForkService)({}),
  Layer.mock(DocumentHostBroker.DocumentHostBroker)({}),
  Layer.mock(EditorFlush)({}),
  Layer.mock(GeneratedDocumentStore.GeneratedDocumentStore)({}),
  Layer.mock(ProviderConnectionManager.ProviderConnectionManager)({}),
  Layer.mock(ProviderRuntimeManager.ProviderRuntimeManager)({}),
  Layer.mock(ScientAgentBackgroundRuntime)({}),
  Layer.mock(ProviderModelFreshness)({ refreshStale: Effect.void }),
  Layer.mock(WorkspaceBindingResolver)({}),
  Layer.mock(ExtensionsServices.ConnectorRuntime)({}),
  Layer.mock(ExtensionsServices.ExtensionDeliveryReceipts)({}),
  Layer.mock(ExtensionsServices.ExtensionsDiscover)({}),
  Layer.mock(ExtensionsServices.ScientPluginRegistry)({}),
  Layer.mock(ExtensionsServices.ProviderPluginManagement)({}),
  Layer.mock(ExtensionsChangeFeed)({}),
  Layer.mock(ThreadMcpStatusRegistry.ThreadMcpStatusRegistry)({}),
  Layer.mock(BrowserHistory)({}),
  Layer.mock(WhatsAppService)({}),
  Layer.mock(WhatsAppTalk)({}),
  Layer.mock(ThreadRoomService.ThreadRoomService)({}),
);

/**
 * Every Scient service the routes need, for tests that call none of them. The real
 * `ScientificRunServices.layer` is built over mocks, so it needs only `ServerConfig` and
 * `FileSystem` from the caller.
 */
export const layerScientRpcUnusedServices = ScientificRunServices.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(ExecutionProcess)({}),
      Layer.mock(WorkspaceFileSystem.WorkspaceFileSystem)({}),
      Layer.mock(WorkspacePaths)({}),
    ),
  ),
  Layer.provideMerge(
    Layer.mergeAll(
      layerScientRpcUnusedDependencies,
      Layer.mock(Speech.SpeechService)({
        openRecordingVad: async () => {
          throw new Error("not used");
        },
        withRecordingWindow: async () => {
          throw new Error("not used");
        },
      }),
      Layer.mock(SpeechCloud.CloudEngines)({}),
      Layer.mock(ProviderLifecycleCoordinator.ProviderLifecycleCoordinator)({}),
    ),
  ),
);
