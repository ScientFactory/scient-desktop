import { TranscriptionJobs } from "../transcription/TranscriptionJobs.ts";
import { PodcastJobs } from "./podcast/PodcastJobs.ts";
/**
 * The server-lifetime Scient services that every WebSocket connection's RPC
 * layer is built with. ws.ts captures them once for the route and provides
 * them to each connection, so all clients share the same instances.
 *
 * @module ScientWsServices
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as AnalysisService from "./analysis/AnalysisService.ts";
import * as ComputeSessionService from "./compute/ComputeSessionService.ts";
import * as DataTables from "./data/DataTables.ts";
import { ScientificRunServices } from "./analysis/ScientificRunServices.ts";
import * as DataViews from "./data/DataViews.ts";
import * as NotebookStore from "./notebook/NotebookStore.ts";
import * as OfficeStore from "./office/OfficeStore.ts";
import { ConversationExportService } from "./conversationExport/ConversationExportService.ts";
import { EditorFlush } from "./editorFlush/EditorFlush.ts";
import * as ProviderConnectionManager from "./providerLifecycle/ProviderConnectionManager.ts";
import * as ProviderLifecycleCoordinator from "./providerLifecycle/ProviderLifecycleCoordinator.ts";
import * as ProviderRuntimeManager from "./providerLifecycle/ProviderRuntimeManager.ts";
import { ProviderModelFreshness } from "./providerLifecycle/ProviderModelFreshness.ts";
import { ScientAgentBackgroundRuntime } from "./providerLifecycle/ScientAgentBackgroundRuntime.ts";

// SCIENT-FORK:START — Scient Accounts: capture the shared owner for each client connection.
import { AccountsService } from "./accounts/AccountsService.ts";
import { accountsForRpc } from "./accounts/AccountsRpcHandlers.ts";
import { makeRemoteSessions, RemoteSessions } from "./accounts/remoteSessions.ts";
// SCIENT-FORK:END
import { WhatsAppTalk } from "./whatsapp/WhatsAppTalk.ts";
import { BrowserHistory } from "./browserHistory/BrowserHistory.ts";

export const captureScientWsServices = Effect.gen(function* () {
  // SCIENT-FORK:START — Scient Accounts: preserve one owner across WebSocket connections.
  const accounts = yield* accountsForRpc;
  const remoteSessions = yield* makeRemoteSessions.pipe(
    Effect.provideService(AccountsService, accounts),
  );
  // For the server's life: copies from a desktop revoked here, or silent 30 days, go. Scoped to
  // the route's layer, so shutdown interrupts the sweep and waits for its finalizers.
  yield* remoteSessions.watch.pipe(Effect.forkScoped);
  // SCIENT-FORK:END
  const whatsappTalk = yield* WhatsAppTalk;
  const transcriptionJobs = yield* TranscriptionJobs;
  const podcastJobs = yield* PodcastJobs;
  const analysis = yield* AnalysisService.AnalysisService;
  const browserHistory = yield* BrowserHistory;
  const compute = yield* ComputeSessionService.ComputeSessionService;
  const dataTables = yield* DataTables.DataTables;
  const dataViews = yield* DataViews.DataViews;
  const notebooks = yield* NotebookStore.NotebookStore;
  const office = yield* OfficeStore.OfficeStore;
  const scientificRuns = yield* ScientificRunServices;
  const conversationExports = yield* ConversationExportService;
  const editorFlush = yield* EditorFlush;
  const providerConnectionManager = yield* ProviderConnectionManager.ProviderConnectionManager;
  const providerLifecycleCoordinator =
    yield* ProviderLifecycleCoordinator.ProviderLifecycleCoordinator;
  const providerRuntimeManager = yield* ProviderRuntimeManager.ProviderRuntimeManager;
  const scientAgentBackground = yield* ScientAgentBackgroundRuntime;
  const providerModelFreshness = yield* ProviderModelFreshness;
  return Layer.mergeAll(
    // SCIENT-FORK:START — Scient Accounts: reuse the captured owner.
    Layer.succeed(AccountsService, accounts),
    Layer.succeed(RemoteSessions, remoteSessions),
    // SCIENT-FORK:END
    Layer.succeed(
      ProviderLifecycleCoordinator.ProviderLifecycleCoordinator,
      providerLifecycleCoordinator,
    ),
    Layer.succeed(ProviderConnectionManager.ProviderConnectionManager, providerConnectionManager),
    Layer.succeed(ProviderRuntimeManager.ProviderRuntimeManager, providerRuntimeManager),
    Layer.succeed(ScientAgentBackgroundRuntime, scientAgentBackground),
    Layer.succeed(ProviderModelFreshness, providerModelFreshness),
    Layer.succeed(WhatsAppTalk, whatsappTalk),
    Layer.succeed(TranscriptionJobs, transcriptionJobs),
    Layer.succeed(PodcastJobs, podcastJobs),
    Layer.succeed(AnalysisService.AnalysisService, analysis),
    Layer.succeed(BrowserHistory, browserHistory),
    Layer.succeed(ComputeSessionService.ComputeSessionService, compute),
    Layer.succeed(DataTables.DataTables, dataTables),
    Layer.succeed(DataViews.DataViews, dataViews),
    Layer.succeed(NotebookStore.NotebookStore, notebooks),
    Layer.succeed(OfficeStore.OfficeStore, office),
    Layer.succeed(ScientificRunServices, scientificRuns),
    Layer.succeed(ConversationExportService, conversationExports),
    Layer.succeed(EditorFlush, editorFlush),
  );
});
