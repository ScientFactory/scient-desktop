import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpServer, Tool } from "effect/ai";

import { AssetSigner } from "../assets/AssetSigner.ts";
import { WorkspacePreviewRevisions } from "../assets/WorkspacePreviewRevisions.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { DeviceService } from "../device/DeviceService.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { EnvironmentThemeService } from "../environmentTheme.ts";
import { FeedbackStore } from "../feedback/FeedbackStore.ts";
import { GitManager } from "../git/GitManager.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { IssueService } from "../issue/IssueService.ts";
import * as ClaudeAdapterV2 from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as CodexAdapterV2 from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { LegacyV1ThreadImporter } from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { McpSignIn } from "../mcpApps/McpSignIn.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadImportService } from "../orchestration-v2/ThreadImportService.ts";
import { ThreadIssueService } from "../orchestration-v2/ThreadIssueService.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadSearch } from "../orchestration-v2/ThreadSearch.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as HandoffTestkit from "../peer/handoff/ThreadHandoff.testkit.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../peer/PeerLinkRequests.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { RemoteDelegation } from "../peer/RemoteDelegation.ts";
import { PreviewManager } from "../preview/Manager.ts";
import { PreviewBrowser } from "../preview/PreviewBrowser.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectCloneTracker } from "../project/ProjectCloneTracker.ts";
import { ProjectFaviconResolver } from "../project/ProjectFaviconResolver.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { DocumentText } from "../provider/DocumentText.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { SCIENT_PERSON_WAIT_TOOLS } from "../provider/ScientPersonWaitTools.ts";
import {
  SCIENT_ALWAYS_LOADED_TOOLS,
  SCIENT_EAGER_COMPUTE_TOOLS,
} from "../provider/scient/ScientAgentToolLoading.ts";
import { PullRequestReviewGuideService } from "../pullRequest/PullRequestReviewGuideService.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import { HostResources } from "../resourceTelemetry/HostResources.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { AccountsService } from "../scient/accounts/AccountsService.ts";
import { GeneratedDocumentStore } from "../scient/documentArtifacts/GeneratedDocumentStore.ts";
import { DocumentHostBroker } from "../scient/documents/DocumentHostBroker.ts";
import { LatexBuildService } from "../scient/latex/LatexBuildService.ts";
import { OverleafSync } from "../scient/overleaf/OverleafSync.ts";
import { WorkspaceBindingResolver } from "../scient/projectScope/WorkspaceBindingResolver.ts";
import { WhatsAppService } from "../scient/whatsapp/WhatsAppService.ts";
import { ScientServerSettings } from "../scientServerSettings.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { SourceControlRepositoryService } from "../sourceControl/SourceControlRepositoryService.ts";
import { AnalyticsService } from "../telemetry/AnalyticsService.ts";
import { TranscriptionJobs } from "../transcription/TranscriptionJobs.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { VcsStatusBroadcaster } from "../vcs/VcsStatusBroadcaster.ts";
import { Workflows } from "../workflows/Workflows.ts";
import { TaskFolders } from "../workspace/TaskFolders.ts";
import { WorkspaceFileSystem } from "../workspace/WorkspaceFileSystem.ts";
import { WorkspaceFolders } from "../workspace/WorkspaceFolders.ts";
import { WorkspacePaths } from "../workspace/WorkspacePaths.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpToolExposure from "./McpToolExposure.ts";
import { PreviewAutomationBroker } from "./PreviewAutomationBroker.ts";
import { scientToolVariants } from "./ScientOperationCatalog.ts";
import { ScientOperation } from "./ScientOperationTool.ts";
import { SCIENT_CATALOG_TOOLS, SCIENT_TOOL_FACTS } from "./ScientToolCatalog.ts";
import {
  codexAutoPrompts,
  deriveMcpAnnotations,
  resolveToolFacts,
  SCIENT_CODEX_DIRECT_ONLY_TOOLS,
  SCIENT_CORE_TOOLS,
  SCIENT_TOOL_FACT_DECLARATIONS,
} from "./ScientToolFacts.ts";
import * as ToolFailures from "./ToolFailures.ts";
import { ComputeMcpGateway } from "./toolkits/compute/ComputeMcpGateway.ts";
import { ToolSearchToolkit } from "./toolkits/toolSearch/tools.ts";
import reviewedToolFactsSnapshot from "./scientToolFacts.snapshot.json" with { type: "json" };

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
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-tool-facts-" }),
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
  Layer.mock(WorkspacePaths)({}),
  Layer.mock(WorkspaceFolders)({}),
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

/**
 * Pinned baseline of tools that prompted in Codex Auto mode before W1 (`a254b1c554f`).
 * Any change to the live prompt set must appear in `REVIEWED_CODEX_AUTO_PROMPT_DIFF`.
 */
const BASELINE_CODEX_AUTO_PROMPT_TOOLS: ReadonlyArray<string> = [
  "ci_rerun",
  "comment_on_issue",
  "create_issue",
  "create_threads",
  "delegate_task",
  "delete_scheduled_task",
  "device_close",
  "device_open",
  "preview_act",
  "preview_dialog",
  "preview_evaluate",
  "preview_navigate",
  "preview_open",
  "preview_recording_start",
  "preview_recording_stop",
  "preview_resize",
  "preview_set_appearance",
  "preview_snapshot",
  "pull_request_create",
  "pull_request_merge",
  "pull_request_respond",
  "pull_request_review",
  "pull_request_update",
  "request_secret",
  "run_scheduled_task_now",
  "schedule_task",
  "scient_account_add",
  "scient_account_browser_session",
  "scient_account_credentials",
  "scient_account_fill",
  "scient_account_find_profile",
  "scient_account_manage",
  "scient_account_request",
  "scient_account_sign_in",
  "scient_annotations_remove",
  "scient_attachment_discard",
  "scient_attachment_prepare_upload",
  "scient_browser_profiles",
  "scient_compute_control",
  "scient_compute_run",
  "scient_compute_run_file",
  "scient_compute_setup",
  "scient_connector_add",
  "scient_connector_check",
  "scient_connector_control",
  "scient_connector_copy",
  "scient_connector_save",
  "scient_connector_setup",
  "scient_custom_models_manage",
  "scient_document_export",
  "scient_environment_link",
  "scient_environment_preferences_update",
  "scient_environment_unlink",
  "scient_latex_build",
  "scient_mcp_server_update",
  "scient_notebook_run",
  "scient_notebook_stop",
  "scient_overleaf_connect",
  "scient_overleaf_kept_copies",
  "scient_overleaf_manage",
  "scient_overleaf_preview",
  "scient_overleaf_sync",
  "scient_overleaf_token",
  "scient_overleaf_undo",
  "scient_paper_get",
  "scient_papers_queue",
  "scient_pdf_build",
  "scient_pending_request",
  "scient_preview_close",
  "scient_project_clone",
  "scient_project_create",
  "scient_project_delete",
  "scient_project_update",
  "scient_queue",
  "scient_results_run",
  "scient_results_verify",
  "scient_sources_add",
  "scient_sources_bibliography",
  "scient_sources_check",
  "scient_sources_cite",
  "scient_sources_detach_pdf",
  "scient_sources_remove",
  "scient_sources_save_page",
  "scient_sources_zotero_import",
  "scient_sources_zotero_refresh",
  "scient_sources_zotero_send",
  "scient_theme_set",
  "scient_thread_configure",
  "scient_thread_handoff",
  "scient_thread_import",
  "scient_thread_inspect",
  "scient_thread_interrupt",
  "scient_thread_launch",
  "scient_thread_organize",
  "scient_thread_sections_manage",
  "scient_thread_sections_move",
  "scient_thread_send",
  "scient_thread_send_attachments",
  "scient_thread_transfer",
  "scient_thread_update",
  "scient_transcription_cancel",
  "scient_transcription_start",
  "scient_workflow",
  "scient_workflow_stop",
  "scient_worktree_handoff",
  "set_issue_state",
  "t3_feedback",
  "task_cancel",
  "task_status",
  "tool_call",
  "unlink_issue",
  "unlink_pull_request",
  "unlink_pull_requests",
  "whatsapp_send",
  "write_pull_request_guides",
];

/**
 * Reviewed intentional changes to the Codex Auto prompt set:
 * - removed `task_status` and `scient_thread_inspect`: both only prompted because Effect defaults
 *   `Tool.OpenWorld` to true; neither touches files or third parties (they remain non-read-only
 *   because they mark child completion delivered).
 */
const REVIEWED_CODEX_AUTO_PROMPT_DIFF = {
  added: [] as ReadonlyArray<string>,
  removed: ["scient_thread_inspect", "task_status"] as ReadonlyArray<string>,
};

type ToolFactsSnapshot = Readonly<
  Record<
    string,
    {
      readonly effect: string;
      readonly approval: string;
      readonly load: string;
      readonly blocksOnPerson: boolean;
      readonly blocksOnThread: boolean;
      readonly openWorld: boolean;
      readonly destructive: boolean;
    }
  >
>;

function diffToolFactsSnapshot(expected: ToolFactsSnapshot, actual: ToolFactsSnapshot) {
  const added = Object.keys(actual)
    .filter((name) => !(name in expected))
    .toSorted();
  const removed = Object.keys(expected)
    .filter((name) => !(name in actual))
    .toSorted();
  const changed = Object.keys(actual)
    .filter((name) => name in expected)
    .filter((name) => JSON.stringify(actual[name]) !== JSON.stringify(expected[name]))
    .toSorted();
  return { added, removed, changed };
}

describe("ScientToolFacts", () => {
  it.effect(
    "matches the reviewed resolved-facts snapshot for all registered and catalog tools",
    () =>
      Effect.gen(function* () {
        const mcp = yield* McpServer.McpServer;
        const accessKinds = McpToolAccess.registeredToolAccessKinds();
        const toolsByName = new Map<string, Tool.Any>([
          ...SCIENT_CATALOG_TOOLS.map((tool) => [tool.name, tool] as const),
          ...Object.values(ToolSearchToolkit.tools).map((tool) => [tool.name, tool] as const),
        ]);

        // Every registered MCP tool must be covered by the reviewed snapshot.
        for (const { tool: registered } of mcp.tools) {
          expect(
            registered.name in reviewedToolFactsSnapshot,
            `unreviewed registered MCP tool: ${registered.name}`,
          ).toBe(true);
          if (registered.name === McpToolExposure.TOOL_CALL) continue;
          const sourceTool = toolsByName.get(registered.name);
          expect(sourceTool, `missing catalog tool for ${registered.name}`).toBeDefined();
          const resolved = resolveToolFacts(sourceTool!, {
            accessKind: accessKinds.get(registered.name),
          });
          expect(resolved, registered.name).toEqual(
            (reviewedToolFactsSnapshot as ToolFactsSnapshot)[registered.name],
          );
        }

        // Pin the complete deterministic catalog (including conditional host-toolchain tools).
        const actualSnapshot: Record<string, ToolFactsSnapshot[string]> = Object.fromEntries(
          [
            ...SCIENT_CATALOG_TOOLS.map((tool) => [
              tool.name,
              resolveToolFacts(tool, { accessKind: accessKinds.get(tool.name) }),
            ]),
            ...Object.values(ToolSearchToolkit.tools).map((tool) => [
              tool.name,
              resolveToolFacts(tool, { accessKind: accessKinds.get(tool.name) }),
            ]),
            [
              McpToolExposure.TOOL_CALL,
              {
                effect: "external-write",
                approval: "ask",
                load: "deferred",
                blocksOnPerson: false,
                blocksOnThread: false,
                openWorld: false,
                destructive: true,
              },
            ],
          ].toSorted(([left], [right]) => String(left).localeCompare(String(right))),
        );

        expect(
          diffToolFactsSnapshot(reviewedToolFactsSnapshot as ToolFactsSnapshot, actualSnapshot),
        ).toEqual({
          added: [],
          removed: [],
          changed: [],
        });
      }).pipe(Effect.provide(layerAllRegisteredTools)),
  );

  it("flags a synthetic added, removed, or changed tool against the reviewed snapshot", () => {
    const baseline = reviewedToolFactsSnapshot as ToolFactsSnapshot;
    const withAdded: ToolFactsSnapshot = {
      ...baseline,
      synthetic_new_upstream_tool: {
        effect: "read",
        approval: "none",
        load: "deferred",
        blocksOnPerson: false,
        blocksOnThread: false,
        openWorld: false,
        destructive: false,
      },
    };
    expect(diffToolFactsSnapshot(baseline, withAdded)).toEqual({
      added: ["synthetic_new_upstream_tool"],
      removed: [],
      changed: [],
    });

    const withChanged: ToolFactsSnapshot = {
      ...baseline,
      orchestrator_capabilities: {
        ...baseline.orchestrator_capabilities!,
        effect: "workspace-write",
      },
    };
    expect(diffToolFactsSnapshot(baseline, withChanged)).toEqual({
      added: [],
      removed: [],
      changed: ["orchestrator_capabilities"],
    });

    const { orchestrator_capabilities: _dropped, ...withRemoved } = baseline;
    expect(diffToolFactsSnapshot(baseline, withRemoved)).toEqual({
      added: [],
      removed: ["orchestrator_capabilities"],
      changed: [],
    });
  });

  it.effect("pins the Codex Auto approval prompt set against unreviewed changes", () =>
    Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const actualPrompting = mcp.tools
        .filter(({ tool }) => codexAutoPrompts(tool.annotations ?? {}))
        .map(({ tool }) => tool.name)
        .toSorted();

      const expected = [
        ...BASELINE_CODEX_AUTO_PROMPT_TOOLS.filter(
          (name) => !REVIEWED_CODEX_AUTO_PROMPT_DIFF.removed.includes(name),
        ),
        ...REVIEWED_CODEX_AUTO_PROMPT_DIFF.added,
      ].toSorted();

      expect(actualPrompting).toEqual(expected);
      for (const mustPrompt of [
        "delegate_task",
        "schedule_task",
        "scient_thread_launch",
        "scient_mcp_server_update",
      ]) {
        expect(actualPrompting, mustPrompt).toContain(mustPrompt);
      }

      // Also pin conditional catalog tools (Document Lab runtime & Office toolchain) that may be
      // absent from layerTools when their host toolchains are not installed.
      expect(
        codexAutoPrompts(deriveMcpAnnotations(SCIENT_TOOL_FACTS.get("scient_document_runtime")!)),
      ).toBe(false);
      expect(
        codexAutoPrompts(
          deriveMcpAnnotations(SCIENT_TOOL_FACTS.get("scient_docx_tracked_replace")!),
        ),
      ).toBe(true);
    }).pipe(Effect.provide(layerAllRegisteredTools)),
  );

  it.effect(
    "keeps every derived annotation, load list, allowlist, and access wrapper in sync",
    () =>
      Effect.gen(function* () {
        const mcp = yield* McpServer.McpServer;
        const accessKinds = McpToolAccess.registeredToolAccessKinds();
        const toolsByName = new Map<string, Tool.Any>([
          ...SCIENT_CATALOG_TOOLS.map((tool) => [tool.name, tool] as const),
          ...Object.values(ToolSearchToolkit.tools).map((tool) => [tool.name, tool] as const),
        ]);

        // Every registered MCP tool must match its resolved declaration and access wrapper.
        for (const { tool: registered } of mcp.tools) {
          const sourceTool = toolsByName.get(registered.name);
          const accessKind = accessKinds.get(registered.name);
          if (registered.name === McpToolExposure.TOOL_CALL) {
            expect(registered.annotations).toMatchObject({
              readOnlyHint: false,
              destructiveHint: true,
              openWorldHint: false,
            });
            continue;
          }
          expect(sourceTool, `missing catalog tool for ${registered.name}`).toBeDefined();
          const facts = resolveToolFacts(sourceTool!, { accessKind });
          const derived = deriveMcpAnnotations(facts);

          expect(registered.annotations, registered.name).toMatchObject(derived);
          expect(codexAutoPrompts(registered.annotations ?? {}), registered.name).toBe(
            facts.approval === "ask",
          );
          expect(registered._meta?.["anthropic/alwaysLoad"] === true, registered.name).toBe(
            facts.load === "core",
          );
        }

        // Every host tool (except the direct tool_call proxy) must have a recorded McpToolAccess wrapper.
        const readWrapperExceptions: Array<string> = [];
        for (const hostTool of McpHttpServer.hostMcpTools) {
          if (hostTool.name === McpToolExposure.TOOL_CALL) continue;
          const accessKind = accessKinds.get(hostTool.name);
          expect(accessKind, `missing McpToolAccess wrapper for ${hostTool.name}`).toBeDefined();
          const facts = resolveToolFacts(hostTool, { accessKind });
          if (accessKind === "read" && facts.effect !== "read") {
            readWrapperExceptions.push(hostTool.name);
          }
        }
        // Race audit: only these two read-wrapper tools mutate shared state and stay non-read-only.
        expect(readWrapperExceptions.toSorted()).toEqual([
          "preview_snapshot",
          "scient_thread_inspect",
        ]);

        // Library-backend tool variants must agree with their primary catalog tool facts.
        for (const variant of scientToolVariants) {
          const primary = SCIENT_TOOL_FACTS.get(variant.name);
          expect(primary, `missing primary facts for variant ${variant.name}`).toBeDefined();
          expect(resolveToolFacts(variant), variant.name).toEqual(primary);
        }

        // No stale or typo declarations outside the real tool catalog.
        const allKnownNames = new Set([
          ...SCIENT_CATALOG_TOOLS.map((tool) => tool.name),
          McpToolExposure.TOOL_SEARCH,
          McpToolExposure.TOOL_CALL,
        ]);
        const orphanDeclarations = Object.keys(SCIENT_TOOL_FACT_DECLARATIONS).filter(
          (name) => !allKnownNames.has(name),
        );
        expect(orphanDeclarations).toEqual([]);

        // All four load / direct-only lists derive from the single declaration.
        expect(SCIENT_ALWAYS_LOADED_TOOLS).toEqual(SCIENT_CORE_TOOLS);
        expect(SCIENT_EAGER_COMPUTE_TOOLS).toEqual(
          SCIENT_CORE_TOOLS.filter((name) => name.startsWith("scient_compute_")),
        );

        const exposure = McpToolExposure.make(
          () => [],
          () => Effect.void,
        );
        for (const { tool } of mcp.tools) {
          const expectedDeferred =
            SCIENT_CORE_TOOLS.includes(tool.name) || tool.name === McpToolExposure.TOOL_SEARCH;
          const expectedProxy = expectedDeferred || tool.name === McpToolExposure.TOOL_CALL;
          expect(exposure.isListed("session", tool.name, "deferred"), tool.name).toBe(
            expectedDeferred,
          );
          expect(exposure.isListed("session", tool.name, "deferred-proxy"), tool.name).toBe(
            expectedProxy,
          );
        }

        const expectedPersonWait = [...SCIENT_TOOL_FACTS.entries()]
          .filter(([, facts]) => facts.blocksOnPerson)
          .map(([name]) => name)
          .toSorted();
        expect([...SCIENT_PERSON_WAIT_TOOLS].toSorted()).toEqual(expectedPersonWait);

        const codexParams = CodexAdapterV2.codexThreadRuntimeParams({
          threadId: null,
          mcpSession: {
            environmentId: EnvironmentId.make("env-tool-facts"),
            threadId: ThreadId.make("thread-tool-facts"),
            providerSessionId: "session-tool-facts",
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
        expect(codexDirect).toEqual(SCIENT_CODEX_DIRECT_ONLY_TOOLS);

        // Claude read-only allowlist (D1): every read tool plus the three thread-post tools.
        const expectedClaudeReadOnly = SCIENT_CATALOG_TOOLS.filter((tool) => {
          const facts = SCIENT_TOOL_FACTS.get(tool.name)!;
          return facts.effect === "read" || facts.effect === "thread-post";
        })
          .map((tool) => `mcp__scient__${tool.name}`)
          .toSorted();
        expect([...ClaudeAdapterV2.CLAUDE_READ_ONLY_T3_MCP_ALLOWED_TOOLS].toSorted()).toEqual(
          expectedClaudeReadOnly,
        );
      }).pipe(Effect.provide(layerAllRegisteredTools)),
  );

  it.effect("preserves thread-post semantics and race-audit non-read-only decisions", () =>
    Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const byName = new Map(mcp.tools.map(({ tool }) => [tool.name, tool]));

      for (const threadPost of ["send_to_user", "html_render", "scient_submit_output"]) {
        expect(SCIENT_TOOL_FACTS.get(threadPost)?.effect, threadPost).toBe("thread-post");
        expect(byName.get(threadPost)?.annotations, threadPost).toMatchObject({
          readOnlyHint: false,
          destructiveHint: false,
          openWorldHint: false,
        });
        expect(ClaudeAdapterV2.CLAUDE_READ_ONLY_T3_MCP_ALLOWED_TOOLS, threadPost).toContain(
          `mcp__scient__${threadPost}`,
        );
      }

      // Race audit: delivery-acknowledging reads and disk/aria-ref snapshotting stay non-read-only.
      for (const nonReadOnly of ["task_status", "scient_thread_inspect", "preview_snapshot"]) {
        expect(byName.get(nonReadOnly)?.annotations?.readOnlyHint, nonReadOnly).toBe(false);
        expect(ClaudeAdapterV2.CLAUDE_READ_ONLY_T3_MCP_ALLOWED_TOOLS, nonReadOnly).not.toContain(
          `mcp__scient__${nonReadOnly}`,
        );
      }

      // Reviewed reads with Scient bookkeeping / resume / site-check side effects stay read-only,
      // with openWorldHint: true where publishers or external sites are reached.
      for (const openWorldRead of ["scient_papers_status", "scient_account_check"]) {
        expect(byName.get(openWorldRead)?.annotations, openWorldRead).toMatchObject({
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: true,
        });
      }
      for (const localBookkeepingRead of [
        "preview_network",
        "scient_overleaf_status",
        "scient_sources_search",
        "scient_sources_read_text",
        "scient_sources_quote_check",
      ]) {
        expect(byName.get(localBookkeepingRead)?.annotations, localBookkeepingRead).toMatchObject({
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        });
      }
    }).pipe(Effect.provide(layerAllRegisteredTools)),
  );

  it("rejects undeclared ambiguous wrappers and contradictory tool facts", () => {
    const unknownTool = Tool.make("synthetic_ambiguous", { parameters: Schema.Struct({}) });
    expect(() => resolveToolFacts(unknownTool, { accessKind: "ambiguous" })).toThrow(
      /ambiguous access wrapper/u,
    );

    const readToolWithWriteWrapper = Tool.make("synthetic_write_read", {
      parameters: Schema.Struct({}),
    }).annotate(Tool.Readonly, true);
    expect(() => resolveToolFacts(readToolWithWriteWrapper, { accessKind: "write" })).toThrow(
      /write access wrapper/u,
    );

    const sourcesWriteMarkedRead = Tool.make("synthetic_sources_write_read", {
      parameters: Schema.Struct({}),
    })
      .annotate(Tool.Readonly, true)
      .annotate(ScientOperation, {
        id: "synthetic.sources.write",
        scope: "workspace",
        requiredCapabilities: ["sources:read", "sources:write"],
      });
    expect(() => resolveToolFacts(sourcesWriteMarkedRead)).toThrow(/sources:write/u);

    const sourcesReadMarkedWrite = Tool.make("synthetic_sources_read_write", {
      parameters: Schema.Struct({}),
    })
      .annotate(Tool.Readonly, false)
      .annotate(ScientOperation, {
        id: "synthetic.sources.read",
        scope: "workspace",
        requiredCapabilities: ["sources:read"],
      });
    expect(() => resolveToolFacts(sourcesReadMarkedWrite)).toThrow(/sources:read/u);
  });

  it("keeps tool descriptions concise and action-first for cleaned Scient tools", () => {
    const MAX_DESCRIPTION_BYTES = 2_000;
    for (const tool of SCIENT_CATALOG_TOOLS) {
      const description = Tool.getDescription(tool) ?? "";
      expect(description.length, `${tool.name} needs a description`).toBeGreaterThan(0);
      expect(
        Buffer.byteLength(description, "utf8"),
        `${tool.name} description exceeds soft cap (${MAX_DESCRIPTION_BYTES}B)`,
      ).toBeLessThanOrEqual(MAX_DESCRIPTION_BYTES);
    }

    const byName = new Map(SCIENT_CATALOG_TOOLS.map((tool) => [tool.name, tool]));
    expect(Tool.getDescription(byName.get("scient_connector_list")!)).toMatch(/^List /u);
    expect(Tool.getDescription(byName.get("scient_connector_setup")!)).toMatch(/^Configure /u);
    expect(Tool.getDescription(byName.get("scient_account_find_profile")!)).toMatch(/^Find /u);
    expect(Tool.getDescription(byName.get("scient_paper_get")!)).toMatch(/^Fetch /u);
    expect(Tool.getDescription(byName.get("scient_papers_status")!)).toMatch(/^Check /u);
    expect(Tool.getDescription(byName.get("scient_results_markdown")!)).toMatch(/^Format /u);
    const librarySourcesList = scientToolVariants.find(
      (tool) => tool.name === "scient_sources_list",
    );
    expect(librarySourcesList).toBeDefined();
    expect(Tool.getDescription(librarySourcesList!)).toMatch(/^List Library sources/u);
  });
});
