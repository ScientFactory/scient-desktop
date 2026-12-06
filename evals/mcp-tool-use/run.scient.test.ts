import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpServer } from "effect/ai";

import { AssetSigner } from "../../apps/server/src/assets/AssetSigner.ts";
import { WorkspacePreviewRevisions } from "../../apps/server/src/assets/WorkspacePreviewRevisions.ts";
import { ServerSecretStore } from "../../apps/server/src/auth/ServerSecretStore.ts";
import { ServerConfig } from "../../apps/server/src/config.ts";
import { DeviceService } from "../../apps/server/src/device/DeviceService.ts";
import { ServerEnvironment } from "../../apps/server/src/environment/ServerEnvironment.ts";
import { EnvironmentThemeService } from "../../apps/server/src/environmentTheme.ts";
import { FeedbackStore } from "../../apps/server/src/feedback/FeedbackStore.ts";
import { GitManager } from "../../apps/server/src/git/GitManager.ts";
import { GitWorkflowService } from "../../apps/server/src/git/GitWorkflowService.ts";
import { IssueService } from "../../apps/server/src/issue/IssueService.ts";
import { McpSignIn } from "../../apps/server/src/mcpApps/McpSignIn.ts";
import * as McpHttpServer from "../../apps/server/src/mcp/McpHttpServer.ts";
import * as McpToolExposure from "../../apps/server/src/mcp/McpToolExposure.ts";
import { PreviewAutomationBroker } from "../../apps/server/src/mcp/PreviewAutomationBroker.ts";
import * as ToolFailures from "../../apps/server/src/mcp/ToolFailures.ts";
import { ComputeMcpGateway } from "../../apps/server/src/mcp/toolkits/compute/ComputeMcpGateway.ts";
import * as CodexAdapterV2 from "../../apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts";
import { LegacyV1ThreadImporter } from "../../apps/server/src/orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import { OrchestratorV2 } from "../../apps/server/src/orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../../apps/server/src/orchestration-v2/ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "../../apps/server/src/orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadImportService } from "../../apps/server/src/orchestration-v2/ThreadImportService.ts";
import { ThreadIssueService } from "../../apps/server/src/orchestration-v2/ThreadIssueService.ts";
import { ThreadLaunchService } from "../../apps/server/src/orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../apps/server/src/orchestration-v2/ThreadManagementService.ts";
import { ThreadSearch } from "../../apps/server/src/orchestration-v2/ThreadSearch.ts";
import * as ThreadViewers from "../../apps/server/src/orchestration-v2/ThreadViewers.ts";
import * as HandoffTestkit from "../../apps/server/src/peer/handoff/ThreadHandoff.testkit.ts";
import { PeerForwarding } from "../../apps/server/src/peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../../apps/server/src/peer/PeerLinkRequests.ts";
import { PeerLinks } from "../../apps/server/src/peer/PeerLinks.ts";
import { RemoteDelegation } from "../../apps/server/src/peer/RemoteDelegation.ts";
import { PreviewManager } from "../../apps/server/src/preview/Manager.ts";
import { PreviewBrowser } from "../../apps/server/src/preview/PreviewBrowser.ts";
import { ManagedProjectFolders } from "../../apps/server/src/project/ManagedProjectFolders.ts";
import { ProjectCloneTracker } from "../../apps/server/src/project/ProjectCloneTracker.ts";
import { ProjectFaviconResolver } from "../../apps/server/src/project/ProjectFaviconResolver.ts";
import { ProjectService } from "../../apps/server/src/project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../../apps/server/src/project/ProjectSetupScriptRunner.ts";
import { DocumentText } from "../../apps/server/src/provider/DocumentText.ts";
import { ProviderInstanceRegistry } from "../../apps/server/src/provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../apps/server/src/provider/ProviderRegistry.ts";
import { PullRequestReviewGuideService } from "../../apps/server/src/pullRequest/PullRequestReviewGuideService.ts";
import { PullRequestService } from "../../apps/server/src/pullRequest/PullRequestService.ts";
import { HostResources } from "../../apps/server/src/resourceTelemetry/HostResources.ts";
import { ScheduledTaskService } from "../../apps/server/src/scheduledTasks/ScheduledTaskService.ts";
import { AccountsService } from "../../apps/server/src/scient/accounts/AccountsService.ts";
import { GeneratedDocumentStore } from "../../apps/server/src/scient/documentArtifacts/GeneratedDocumentStore.ts";
import { DocumentHostBroker } from "../../apps/server/src/scient/documents/DocumentHostBroker.ts";
import { LatexBuildService } from "../../apps/server/src/scient/latex/LatexBuildService.ts";
import { OverleafSync } from "../../apps/server/src/scient/overleaf/OverleafSync.ts";
import { WorkspaceBindingResolver } from "../../apps/server/src/scient/projectScope/WorkspaceBindingResolver.ts";
import { WhatsAppService } from "../../apps/server/src/scient/whatsapp/WhatsAppService.ts";
import { ScientServerSettings } from "../../apps/server/src/scientServerSettings.ts";
import { SecretRequests } from "../../apps/server/src/secrets/SecretRequests.ts";
import { ServerSettingsService } from "../../apps/server/src/serverSettings.ts";
import { SourceControlRepositoryService } from "../../apps/server/src/sourceControl/SourceControlRepositoryService.ts";
import { AnalyticsService } from "../../apps/server/src/telemetry/AnalyticsService.ts";
import { TranscriptionJobs } from "../../apps/server/src/transcription/TranscriptionJobs.ts";
import { GitVcsDriver } from "../../apps/server/src/vcs/GitVcsDriver.ts";
import { VcsStatusBroadcaster } from "../../apps/server/src/vcs/VcsStatusBroadcaster.ts";
import { Workflows } from "../../apps/server/src/workflows/Workflows.ts";
import { TaskFolders } from "../../apps/server/src/workspace/TaskFolders.ts";
import { WorkspaceFileSystem } from "../../apps/server/src/workspace/WorkspaceFileSystem.ts";
import { WorkspaceFolders } from "../../apps/server/src/workspace/WorkspaceFolders.ts";
import { WorkspacePaths } from "../../apps/server/src/workspace/WorkspacePaths.ts";
import { scientEvalExposure } from "./run.ts";

const T3_PREFIX = "mcp__t3-code__";
const stripPrefix = (name: string) =>
  name.startsWith(T3_PREFIX) ? name.slice(T3_PREFIX.length) : name;

const toolHandlerServices = Layer.mergeAll(
  Layer.mock(AnalyticsService)({}),
  Layer.mock(TranscriptionJobs)({}),
  Layer.mock(AssetSigner)({}),
  Layer.mock(WorkspacePreviewRevisions)({}),
  Layer.mock(DeviceService)({}),
  Layer.mock(DocumentText)({}),
  Layer.mock(EnvironmentThemeService)({}),
  Layer.mock(GitVcsDriver)({}),
  Layer.mock(GitWorkflowService)({}),
  Layer.mock(HostResources)({}),
  Layer.mock(TaskFolders)({}),
  Layer.mock(IssueService)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "" }),
  Layer.mock(McpProviderSessions)({}),
  ThreadViewers.layer,
  Layer.mock(OrchestratorV2)({}),
  Layer.mock(PeerForwarding)({}),
  Layer.mock(PeerLinkRequests)({}),
  Layer.mock(PeerLinks)({}),
  Layer.mock(PreviewAutomationBroker)({}),
  Layer.mock(PreviewBrowser)({}),
  Layer.mock(PreviewManager)({}),
  Layer.mock(Workflows)({}),
  Layer.mock(ProjectCloneTracker)({}),
  Layer.mock(ProjectService)({}),
  Layer.mock(ProjectSetupScriptRunner)({}),
  Layer.mock(ProviderAdapterRegistryV2)({}),
  Layer.mock(ProviderRegistry)({}),
  Layer.mock(ProviderInstanceRegistry)({}),
  Layer.mock(PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestService)({}),
  Layer.mock(GitManager)({}),
  Layer.mock(RemoteDelegation)({}),
  Layer.mock(ScheduledTaskService)({}),
  Layer.mock(SecretRequests)({}),
  Layer.mock(FeedbackStore)({}),
  NodeSqliteClient.layer({ filename: ":memory:" }),
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-eval-exposure-" }),
  Layer.mock(ServerEnvironment)({}),
  Layer.mock(ServerSecretStore)({}),
  Layer.mock(ServerSettingsService)({}),
  Layer.mock(SourceControlRepositoryService)({}),
  Layer.mock(ThreadIssueService)({}),
  Layer.mock(ThreadLaunchService)({}),
  Layer.mock(ThreadImportService)({}),
  HandoffTestkit.layerUnused,
  Layer.mock(ThreadManagementService)({}),
  Layer.mock(ThreadSearch)({}),
  Layer.mock(VcsStatusBroadcaster)({}),
  Layer.mock(ComputeMcpGateway)({}),
  Layer.mock(DocumentHostBroker)({}),
  Layer.mock(GeneratedDocumentStore)({}),
  Layer.mock(LatexBuildService)({}),
  Layer.mock(LegacyV1ThreadImporter)({}),
  Layer.mock(ProjectFaviconResolver)({}),
  Layer.mock(ProjectionStoreV2)({}),
  Layer.mock(WorkspaceBindingResolver)({}),
  Layer.mock(WorkspaceFileSystem)({}),
  Layer.mock(WorkspaceFolders)({}),
  Layer.mock(WorkspacePaths)({}),
  Layer.mock(McpSignIn)({}),
  Layer.mock(AccountsService)({}),
  Layer.mock(OverleafSync)({}),
  Layer.mock(WhatsAppService)({}),
  Layer.mock(ScientServerSettings)({
    committedCustomModels: () => ({ revision: 0, connections: [] }),
  }),
  ToolFailures.layer,
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerAllRegisteredTools = Layer.mergeAll(
  McpHttpServer.layerTools,
  McpHttpServer.layerToolSearch,
).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(toolHandlerServices),
);

describe("evals/mcp-tool-use Scient exposure", () => {
  it.effect("matches real McpHttpServer registration and Codex scient-direct routing", () =>
    Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const proxyNames = new Set<string>([McpToolExposure.TOOL_SEARCH, McpToolExposure.TOOL_CALL]);
      const realRegistered = mcp.tools
        .map(({ tool }) => tool)
        .filter((tool) => !proxyNames.has(tool.name));
      const realAlwaysLoaded = realRegistered
        .filter((tool) => tool._meta?.["anthropic/alwaysLoad"] === true)
        .map((tool) => tool.name)
        .toSorted();

      const claude = scientEvalExposure("claude-sonnet-5-5");
      const evalCatalogNames = new Set(claude.catalog.map((tool) => stripPrefix(tool.name)));
      for (const tool of realRegistered) {
        expect(evalCatalogNames.has(tool.name), `missing ${tool.name} from eval catalog`).toBe(
          true,
        );
      }
      expect(claude.upFront.map((tool) => stripPrefix(tool.name)).toSorted()).toEqual(
        realAlwaysLoaded,
      );
      expect(claude.modelVisibleBytes).toBeLessThan(claude.wireSchemaBytes);

      const codexParams = CodexAdapterV2.codexThreadRuntimeParams({
        threadId: null,
        mcpSession: {
          environmentId: EnvironmentId.make("env-eval-exposure"),
          threadId: ThreadId.make("thread-eval-exposure"),
          providerSessionId: "session-eval-exposure",
          providerInstanceId: ProviderInstanceId.make("codex"),
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer synthetic",
          capabilities: new Set(),
          connectors: [],
        },
      });
      const codexDirect = (
        codexParams.config["mcp_servers.scient-direct"] as {
          readonly enabled_tools: ReadonlyArray<string>;
        }
      ).enabled_tools;
      const codexDisabled = (
        codexParams.config["mcp_servers.scient"] as {
          readonly disabled_tools: ReadonlyArray<string>;
        }
      ).disabled_tools;

      const codex = scientEvalExposure("gpt-6-luna");
      const evalCodexDirect = codex.upFront.map((tool) => stripPrefix(tool.name)).toSorted();
      expect(evalCodexDirect).toEqual([...codexDirect].toSorted());
      expect(evalCodexDirect).toEqual([...codexDisabled].toSorted());
      expect(codex.modelVisibleBytes).toBeLessThan(codex.wireSchemaBytes);
    }).pipe(Effect.provide(layerAllRegisteredTools)),
  );
});
