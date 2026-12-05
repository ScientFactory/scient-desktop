import * as ThreadImportService from "../../../orchestration-v2/ThreadImportService.ts";
import * as HandoffTestkit from "../../../peer/handoff/ThreadHandoff.testkit.ts";
import { TranscriptionJobs } from "../../../transcription/TranscriptionJobs.ts";
import { PodcastJobs } from "../../../scient/podcast/PodcastJobs.ts";
// SCIENT-FORK:START — Scient Accounts: keep MCP fixtures away from native credential stores.
import * as AccountsTestkit from "../../../scient/accounts/Accounts.testkit.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — the MCP layer registers WhatsApp tools.
import { WhatsAppService } from "../../../scient/whatsapp/WhatsAppService.ts";
// SCIENT-FORK:END
import * as PreviewBrowser from "../../../preview/PreviewBrowser.ts";
import * as ThreadViewers from "../../../orchestration-v2/ThreadViewers.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as DeviceService from "../../../device/DeviceService.ts";
import * as ServerConfig from "../../../config.ts";
import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DocumentText from "../../../provider/DocumentText.ts";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { ProviderSessionManagerV2 } from "../../../orchestration-v2/ProviderSessionManager.ts";
import { EnvironmentThemeService } from "../../../environmentTheme.ts";
import * as Schema from "effect/Schema";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import * as WorkspaceBindingResolver from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { WorkspaceBindingResolutionError } from "../../../scient/projectScope/WorkspaceBinding.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as GitManager from "../../../git/GitManager.ts";
import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as PullRequestReviewGuideService from "../../../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import * as IssueService from "../../../issue/IssueService.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import * as ProjectSetupScriptRunner from "../../../project/ProjectSetupScriptRunner.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
// SCIENT-FORK: the custom models agent tools test models through their agents.
import * as ProviderInstanceRegistry from "../../../provider/ProviderInstanceRegistry.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as VcsStatusBroadcaster from "../../../vcs/VcsStatusBroadcaster.ts";
import * as AssetSigner from "../../../assets/AssetSigner.ts";
import * as WorkspacePreviewRevisions from "../../../assets/WorkspacePreviewRevisions.ts";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as PreviewManager from "../../../preview/Manager.ts";
import * as SourceControlRepositoryService from "../../../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as RemoteDelegation from "../../../peer/RemoteDelegation.ts";
import * as McpSessionRegistry from "../../McpSessionRegistry.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { scientOperationCatalog } from "../../ScientOperationCatalog.ts";
import * as ComputeMcpGateway from "../compute/ComputeMcpGateway.ts";
import * as DocumentHostBroker from "../../../scient/documents/DocumentHostBroker.ts";
import * as GeneratedDocumentStore from "../../../scient/documentArtifacts/GeneratedDocumentStore.ts";
import * as LatexBuildService from "../../../scient/latex/LatexBuildService.ts";
import * as OverleafSync from "../../../scient/overleaf/OverleafSync.ts";
import * as LegacyV1ThreadImporter from "../../../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import * as ProjectFaviconResolver from "../../../project/ProjectFaviconResolver.ts";
import * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";
import * as WorkspaceFileSystem from "../../../workspace/WorkspaceFileSystem.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import * as FeedbackStore from "../../../feedback/FeedbackStore.ts";
import * as MilestoneHub from "../../../milestones/MilestoneHub.ts";
import * as Workflows from "../../../workflows/Workflows.ts";

const layerRepositories = Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)(
  {},
);

const StubServicesLive = Layer.mergeAll(
  Layer.mock(TranscriptionJobs)({}),
  Layer.mock(PodcastJobs)({}),
  // SCIENT-FORK:START — Scient Accounts: use an in-memory account owner.
  AccountsTestkit.layer,
  // SCIENT-FORK:END
  Layer.mock(PreviewBrowser.PreviewBrowser)({}),
  ThreadViewers.layer,
  // T3's pull request tools read the checkout through GitManager.
  Layer.mock(GitManager.GitManager)({}),
  Layer.mock(EnvironmentThemeService)({}),
  // The environment read tool reports machine load; tool listing never reads it.
  Layer.mock(HostResources.HostResources)({}),
  Layer.mock(ProviderSessionManagerV2)({
    resolveMcpInvocationPolicy: () => Effect.die("Tool listing cannot grant mutation authority."),
  }),
  Layer.mock(WorkspaceBindingResolver.WorkspaceBindingResolver)({
    // This fixture has no verified Scient project workspace. Host tools keep
    // their own invocation checks rather than obtaining a workspace grant.
    resolveThread: () =>
      Effect.fail(
        new WorkspaceBindingResolutionError({
          operation: "worktree-registration-fixture",
          kind: "project-required",
        }),
      ),
  }),
  Layer.mock(Orchestrator.OrchestratorV2)({}),
  // Every MCP request asks which thread it serves, to list forge tools only where they work.
  Layer.mock(ProjectionStore.ProjectionStoreV2)({ getThreadShell: () => Effect.succeed(null) }),
  Layer.mock(DeviceService.DeviceService)({}),
  // SCIENT-FORK: the MCP layer registers WhatsApp tools.
  Layer.mock(WhatsAppService)({}),
  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
  Layer.mock(ProviderRegistry.ProviderRegistry)({}),
  Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
  Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestService.PullRequestService)({}),
  Layer.mock(IssueService.IssueService)({}),
  Layer.mock(ThreadIssueService.ThreadIssueService)({}),
  ServerSettings.layerTest({ linkedEnvironmentsEnabled: true }),
  Layer.mock(GitWorkflowService.GitWorkflowService)({}),
  Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
  Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({}),
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
  Layer.mock(PreviewManager.PreviewManager)({}),
  Layer.mock(ServerSecretStore.ServerSecretStore)({}),
  Layer.mock(AssetSigner.AssetSigner)({}),
  Layer.mock(WorkspacePreviewRevisions.WorkspacePreviewRevisions)({}),
  layerRepositories,
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
  Layer.mock(ThreadSearch.ThreadSearch)({}),
  // Discovery captures static services but must never invoke their operations.
  // Layer.mock defects on every unspecified operation.
  Layer.mock(ComputeMcpGateway.ComputeMcpGateway)({}),
  Layer.mock(DocumentHostBroker.DocumentHostBroker)({}),
  Layer.mock(GeneratedDocumentStore.GeneratedDocumentStore)({}),
  Layer.mock(LatexBuildService.LatexBuildService)({}),
  Layer.mock(OverleafSync.OverleafSync)({}),
  Layer.mock(WorkspaceFileSystem.WorkspaceFileSystem)({}),
  Layer.mock(TaskFolders.TaskFolders)({}),
  Layer.mock(Workflows.Workflows)({}),
  Layer.mock(FeedbackStore.FeedbackStore)({}),
  Layer.mock(MilestoneHub.MilestoneHub)({}),
  // SCIENT-FORK: the custom models agent tools test models through their agents.
  Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
  Layer.mock(LegacyV1ThreadImporter.LegacyV1ThreadImporter)({}),
  ProjectCloneTracker.layer.pipe(Layer.provide(layerRepositories)),
  Layer.mock(ProjectFaviconResolver.ProjectFaviconResolver)({}),
  WorkspacePaths.layer.pipe(Layer.provide(NodeServices.layer)),
  McpProviderSessions.layer,
  Layer.mock(ThreadImportService.ThreadImportService)({}),
  HandoffTestkit.layerUnused,
);

const ToolsListPayload = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      tools: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          inputSchema: Schema.Struct({ type: Schema.optional(Schema.String) }),
          annotations: Schema.optional(
            Schema.Struct({
              readOnlyHint: Schema.optional(Schema.Boolean),
              destructiveHint: Schema.optional(Schema.Boolean),
              openWorldHint: Schema.optional(Schema.Boolean),
            }),
          ),
        }),
      ),
    }),
  }),
);
const decodeToolsListPayload = Schema.decodeUnknownEffect(ToolsListPayload);

it.effect.each(
  [false, true].map((includeThreadRead) => ({
    caseTitle: `production mcp layer lists worktree tools over http with thread-read grant ${includeThreadRead}`,
    includeThreadRead,
  })),
)("$caseTitle", ({ includeThreadRead }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const layerEnvironment = Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-scratch")),
      });
      const registryContext = yield* Layer.build(
        McpSessionRegistry.layer.pipe(Layer.provide(layerEnvironment)),
      );
      const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
      const routes = McpHttpServer.layer.pipe(
        Layer.provide(Layer.succeed(McpSessionRegistry.McpSessionRegistry, registry)),
      );
      yield* HttpRouter.serve(routes, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provide(layerEnvironment),
        Layer.provide(PreviewAutomationBroker.layer),
        Layer.provide(StubServicesLive),
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(PeerForwarding.PeerForwarding)({}),
            Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
            Layer.mock(PeerLinks.PeerLinks)({}),
            Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          ),
        ),
        Layer.build,
      );

      const credential = yield* registry.issue({
        threadId: ThreadId.make("thread-scratch"),
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        capabilities: new Set([
          "worktree",
          "orchestration",
          "preview",
          ...(includeThreadRead ? ["threads:read" as const] : []),
        ]),
      });
      expect(credential).toBeDefined();

      const httpClient = yield* HttpClient.HttpClient;
      const auth = credential!.config.authorizationHeader;
      const initResponse = yield* httpClient.post("/mcp", {
        headers: {
          accept: "application/json, text/event-stream",
          "x-t3-orchestration-protocol": "2",
          authorization: auth,
        },
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"scratch","version":"1.0.0"}}}`,
          "application/json",
        ),
      });
      expect(initResponse.status).toBe(200);
      const sessionId = initResponse.headers["mcp-session-id"];

      const listResponse = yield* httpClient.post("/mcp", {
        headers: {
          accept: "application/json, text/event-stream",
          "x-t3-orchestration-protocol": "2",
          authorization: auth,
          "mcp-protocol-version": "2025-06-18",
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        },
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}`,
          "application/json",
        ),
      });
      const bodyText = yield* listResponse.text;
      expect(listResponse.status, bodyText).toBe(200);
      expect(
        bodyText,
        "tool discovery must return a result rather than a JSON-RPC error",
      ).not.toContain('"error":');
      const payload = yield* decodeToolsListPayload(bodyText.match(/\{.*\}/s)![0]);
      const tools = payload.result.tools;
      const toolNames = tools.map((tool) => tool.name);
      // Device and issue tools need missing grants; tool_search is for deferring clients;
      // scient_background_wait needs background-wait; scient_workflow is hiddenFromThreads.
      const unlisted = new Set([
        ...McpHttpServer.hostMcpToolGrants.device.map((tool) => tool.name),
        ...McpHttpServer.hostMcpToolGrants.issues.map((tool) => tool.name),
        // SCIENT-FORK: WhatsApp tools need the whatsapp grant.
        ...McpHttpServer.hostMcpToolGrants.whatsapp.map((tool) => tool.name),
        "tool_search",
        "tool_call",
        "scient_background_wait",
        "scient_workflow",
        // The receiving half of a handoff is listed only for linked callers.
        "scient_thread_import",
      ]);
      const hostNames = McpHttpServer.hostMcpTools.map((tool) => tool.name);
      expect(toolNames.filter((name) => name === "scient_handoff_summary_read")).toHaveLength(
        includeThreadRead ? 1 : 0,
      );
      if (includeThreadRead)
        expect(
          tools.find((tool) => tool.name === "scient_handoff_summary_read")?.annotations
            ?.readOnlyHint,
        ).toBe(true);
      expect(toolNames.filter((name) => name === "scient_thread_inspect")).toHaveLength(1);
      expect(
        tools.find((tool) => tool.name === "scient_thread_inspect")?.annotations?.readOnlyHint,
      ).toBe(false);
      expect(new Set(hostNames).size).toBe(hostNames.length);
      expect(new Set(toolNames).size).toBe(toolNames.length);
      for (const name of hostNames) {
        expect(scientOperationCatalog.forTool(name), `${name} must have one owner`).toBeUndefined();
        expect(toolNames.includes(name), `registered host tool ${name}`).toBe(!unlisted.has(name));
      }
      for (const name of toolNames) {
        expect(
          hostNames.includes(name) || scientOperationCatalog.forTool(name) !== undefined,
          `${name} must be declared`,
        ).toBe(true);
      }
      expect(toolNames).toContain("scient_worktree_handoff");
      expect(toolNames).toContain("scient_worktree_status");
      expect(toolNames).toContain("preview_status");
      expect(toolNames).toContain("delegate_task");

      const handoff = tools.find((tool) => tool.name === "scient_worktree_handoff");
      expect(handoff?.annotations?.readOnlyHint).toBe(false);
      expect(handoff?.annotations?.destructiveHint).toBe(true);
      expect(handoff?.annotations?.openWorldHint).toBe(true);
      const status = tools.find((tool) => tool.name === "scient_worktree_status");
      expect(status?.annotations?.readOnlyHint).toBe(true);
      expect(status?.annotations?.destructiveHint).toBe(false);

      // MCP requires every tool input schema to be a top-level object schema.
      // A non-object schema (e.g. the anyOf produced by an empty
      // Schema.Struct({})) makes clients reject the entire server.
      for (const tool of tools) {
        expect(tool.inputSchema.type, `inputSchema.type of ${tool.name}`).toBe("object");
      }
    }),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeHttpServer.layerTest,
        NodeCrypto.layer,
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-worktree-mcp-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    ),
  ),
);
