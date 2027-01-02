import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import * as References from "effect/References";
import { graphemePrefix } from "@t3tools/shared/graphemes";
// SCIENT-FORK:START — Scient transcription and podcast tools on the MCP transport.
import {
  ScientTranscriptionToolkit,
  ScientTranscriptionToolkitHandlersLive,
} from "./toolkits/transcription/tools.ts";
import {
  ScientPodcastsToolkit,
  ScientPodcastsToolkitHandlersLive,
} from "./toolkits/podcasts/tools.ts";
// SCIENT-FORK:END
import { hasThreadLinks } from "@t3tools/shared/threadLinks";
import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
// SCIENT-FORK:START — Scient Accounts: mount account tools on the existing MCP transport.
import { ScientAccountsToolkit } from "../scient/accounts/agent/tools.ts";
import { AccountSessionFilesLive } from "../scient/accounts/agent/sessionFiles.ts";
import { ScientAccountsToolkitHandlersLive } from "../scient/accounts/agent/handlers.ts";
import { AccountsError } from "@t3tools/contracts/scient/accounts";
// SCIENT-FORK:END
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";

import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import type * as Types from "effect/Types";
import * as AiError from "effect/ai/AiError";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import {
  AuthSessionId,
  ThreadId,
  type ProjectId,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import { DeviceToolError } from "@t3tools/contracts/device";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  type PreviewAutomationConsoleEntry,
  PreviewAutomationError,
  type PreviewAutomationNetworkEntry,
} from "@t3tools/contracts/previewAutomation";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { OrchestrationV2LinkedSender } from "@t3tools/contracts/orchestrationV2";

import packageJson from "../../package.json" with { type: "json" };
import { dispatchScientOperation } from "../scient/operations/AgentOperationDispatcher.ts";
import { AgentInvocationContext } from "../scient/operations/AgentInvocationContext.ts";
import {
  scientOperationCatalog,
  scientTools,
  scientToolVariants,
} from "./ScientOperationCatalog.ts";
import { scientAgentCopy, scientAgentToolCopy } from "../provider/ScientAgentCopy.ts";
import { scientInvocationForMcp } from "./ScientMcpInvocation.ts";
import { WorkspaceBindingResolver } from "../scient/projectScope/WorkspaceBindingResolver.ts";
import {
  discoverScientMcpOperationIds,
  hostToolVisibility,
  makeScientToolListLayer,
  ScientMcpProtocol,
  ScientMcpProtocol2026,
  isUnlistedScientTool,
} from "./ScientMcpProtocol.ts";
import * as PendingUploadOwners from "../assets/PendingUploadOwners.ts";
import { parseBearerToken } from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as MilestoneEvents from "../milestones/MilestoneEvents.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as PullRequestWatchService from "../pullRequest/PullRequestWatchService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
// SCIENT-FORK:START — adapt owned tool names and transport results; Scient's working tools count every call.
import {
  BrowserToolCalls,
  isBrowserTool,
  noteToolFailure,
  recordBrowserCall,
  refusedDelegateTarget,
  scientMcpAnalyticsInput,
  scientToolOutcome,
  skillToolFacts,
  ToolFailureNote,
  type ToolFailureFacts,
  unresultedToolFailure,
} from "../telemetry/ScientMcpAnalytics.ts";
import { SCIENT_ACTION_TOOLS } from "../telemetry/ScientFeatureUsage.ts";
import { toolAnswer } from "../telemetry/ToolAnswers.ts";
import { ScientAnalyticsAvailability } from "../telemetry/ScientAnalytics.ts";
import { toolCallOutcome, ToolCalls } from "../telemetry/ToolTurnAnalytics.ts";
// SCIENT-FORK:END
import {
  type AgentThread,
  agentToolProperties,
  handoffSettings,
  MAX_REPORTED_DEPTH,
  toolOutcome,
} from "../telemetry/ProviderDimensions.ts";
import { advertisedJsonSchema, linkOnlyParameters } from "./advertisedJsonSchema.ts";
import * as McpClientInput from "./McpClientInput.ts";
// SCIENT-FORK:START — Scient tools return figures as MCP image content.
import { liftScientToolImages } from "./scientToolImages.ts";
// SCIENT-FORK:END
import * as McpInvocationContext from "./McpInvocationContext.ts";
// SCIENT-FORK:START — derive MCP annotations and eager-load metadata from ScientToolFacts.
import { applyToolFactsToMcpTool } from "./ScientToolFacts.ts";
// SCIENT-FORK:END
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpToolExposure from "./McpToolExposure.ts";
import * as ToolFailures from "./ToolFailures.ts";
import * as McpWebhookTransport from "./McpWebhookTransport.ts";
import { HTML_RENDER_TOOL_NAME } from "@t3tools/shared/htmlRender";
import {
  compactT3McpToolOutput,
  MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH,
  MAX_TOOL_OUTPUT_IMAGES,
} from "@t3tools/shared/toolOutput";
import { resolveT3McpToolId, type T3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  CODEX_DIRECT_ONLY_T3_TOOL_SET,
  MCP_DIRECT_TOOLS_HEADER,
  MCP_TOOL_EXPOSURE_HEADER,
  parseMcpToolExposureMode,
} from "@t3tools/provider-core/server/mcpSession";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import { PreviewControlsToolkit } from "./toolkits/previewControls/tools.ts";
import * as PreviewControlsHandlers from "./toolkits/previewControls/handlers.ts";
import * as FeedbackHandlers from "./toolkits/feedback/handlers.ts";
import { FeedbackToolkit } from "./toolkits/feedback/tools.ts";
import * as Feedback from "../feedback/FeedbackService.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import * as EnvironmentHandlers from "./toolkits/environment/handlers.ts";
import { ThemeToolkit } from "./toolkits/theme/tools.ts";
import * as ThemeHandlers from "./toolkits/theme/handlers.ts";
// SCIENT-FORK:START — agents manage Settings → Custom models.
import { CustomModelsToolkit } from "../scient/customModels/agent/tools.ts";
import * as CustomModelsHandlers from "../scient/customModels/agent/handlers.ts";
// SCIENT-FORK:END
import { HomeWidgetToolkit } from "./toolkits/homeWidgets/tools.ts";
import * as HomeWidgetHandlers from "./toolkits/homeWidgets/handlers.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import * as ProjectHandlers from "./toolkits/project/handlers.ts";
import { AttachmentToolkit } from "./toolkits/attachment/tools.ts";
import * as AttachmentHandlers from "./toolkits/attachment/handlers.ts";
// SCIENT-FORK:START — sidebar thread sections.
import { ThreadSectionsToolkit } from "../scient/threadSections/tools.ts";
import * as ThreadSectionHandlers from "../scient/threadSections/handlers.ts";
// SCIENT-FORK:END
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { WorkflowToolkit } from "./toolkits/workflow/tools.ts";
import * as WorkflowHandlers from "./toolkits/workflow/handlers.ts";
import * as ThreadHandlers from "./toolkits/thread/handlers.ts";
import * as ThreadMetadataMcpService from "./ThreadMetadataMcpService.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";
import * as OrchestratorHandlers from "./toolkits/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import * as PreviewHandlers from "./toolkits/preview/handlers.ts";
import {
  PreviewSnapshotTool,
  PreviewSnapshotToolkit,
  PreviewStandardToolkit,
  PreviewToolkit,
} from "./toolkits/preview/tools.ts";
import * as WorktreeHandlers from "./toolkits/worktree/handlers.ts";
// SCIENT-FORK:START — PDF annotation agent tools.
import { layer as ScientAnnotationsLive } from "../scient/annotations/ScientAnnotations.ts";
import { ScientAnnotationsToolkitHandlersLive } from "./toolkits/annotations/handlers.ts";
import { ScientAnnotationsToolkit } from "./toolkits/annotations/tools.ts";
import { ScientOfficeToolkitHandlersLive } from "./toolkits/office/handlers.ts";
import { ScientOfficeToolkit } from "./toolkits/office/tools.ts";
// SCIENT-FORK:END
import {
  ScientSourcesLibraryToolkitHandlersLive,
  ScientSourcesToolkitHandlersLive,
} from "./toolkits/sources/handlers.ts";
import { ScientSourcesLibraryToolkit, ScientSourcesToolkit } from "./toolkits/sources/tools.ts";
import {
  callAsOutsideClient,
  outsideCall,
  ScientSourcesProjectRegistry,
} from "./toolkits/sources/outside.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ScientSourcesBackend } from "../scient/sources/SourcesBackend.ts";
import { ScientReferencesToolkitHandlersLive } from "./toolkits/references/handlers.ts";
import { ScientReferencesToolkit } from "./toolkits/references/tools.ts";
import {
  ScientSystematicReviewsLibraryToolkitHandlersLive,
  ScientSystematicReviewsToolkitHandlersLive,
} from "./toolkits/systematicReviews/handlers.ts";
import {
  ScientSystematicReviewsLibraryToolkit,
  ScientSystematicReviewsToolkit,
} from "./toolkits/systematicReviews/tools.ts";
import { ScientSkillsToolkitHandlersLive } from "./toolkits/skills/handlers.ts";
import { ScientSkillsToolkit } from "./toolkits/skills/tools.ts";
import {
  ScientDocumentRuntimeToolkitHandlersLive,
  ScientDocumentsToolkitHandlersLive,
} from "./toolkits/documents/handlers.ts";
import {
  ScientDocumentRuntimeToolkit,
  ScientDocumentsToolkit,
} from "./toolkits/documents/tools.ts";
import * as DocumentLabRuntime from "../scient/documents/DocumentLabRuntime.ts";
import * as DocumentOfficeToolchain from "../scient/documents/docxJob/DocumentOfficeToolchain.ts";
import { ScientDocumentJobsToolkitHandlersLive } from "./toolkits/documents/docxTrackedReplaceHandler.ts";
import { ScientDocumentJobsToolkit } from "./toolkits/documents/docxTrackedReplaceTool.ts";
// SCIENT-FORK:START — Overleaf agent tools.
import { ScientOverleafToolkitHandlersLive } from "./toolkits/overleaf/handlers.ts";
import { ScientOverleafToolkit } from "./toolkits/overleaf/tools.ts";
// SCIENT-FORK:END
import { ScientBrowserNetworkToolkitHandlersLive } from "./toolkits/browserNetwork/handlers.ts";
import { ScientBrowserNetworkToolkit } from "./toolkits/browserNetwork/tools.ts";
// SCIENT-FORK:START — Google Docs and Sheets tools in the person's browser tab.
import { ScientGoogleToolkitHandlersLive } from "./toolkits/google/handlers.ts";
import { ScientGoogleToolkit } from "./toolkits/google/tools.ts";
// SCIENT-FORK:END
import { ScientComputeToolkitHandlersLive } from "./toolkits/compute/handlers.ts";
import { ScientComputeToolkit } from "./toolkits/compute/tools.ts";
import { ScientThreadsToolkitHandlersLive } from "./toolkits/threads/handlers.ts";
import { ScientThreadsToolkit } from "./toolkits/threads/tools.ts";
import { WorktreeToolkit } from "./toolkits/worktree/tools.ts";
import * as WorktreeMcpService from "./WorktreeMcpService.ts";
import * as PullRequestsHandlers from "./toolkits/pullRequests/handlers.ts";
import * as ToolSearchHandlers from "./toolkits/toolSearch/handlers.ts";
import { ToolSearchToolkit } from "./toolkits/toolSearch/tools.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import * as IssuesHandlers from "./toolkits/issues/handlers.ts";
import { IssuesToolkit } from "./toolkits/issues/tools.ts";
import * as DeviceHandlers from "./toolkits/device/handlers.ts";
import {
  DeviceScreenshotTool,
  DeviceScreenshotToolkit,
  DeviceStandardToolkit,
  DeviceToolkit,
} from "./toolkits/device/tools.ts";
// SCIENT-FORK:START — WhatsApp agent tools.
import * as WhatsAppHandlers from "./toolkits/whatsapp/handlers.ts";
import { WhatsAppToolkit } from "./toolkits/whatsapp/tools.ts";
// SCIENT-FORK:END
import * as HtmlHandlers from "./toolkits/html/handlers.ts";
import { MessageToolkit } from "./toolkits/message/tools.ts";
import * as MessageHandlers from "./toolkits/message/handlers.ts";
import { HtmlPreviewTool, HtmlPreviewToolkit, HtmlRenderToolkit } from "./toolkits/html/tools.ts";
import { MCP_HTTP_PATH } from "../httpCors.ts";
import { requestUrl } from "../requestUrl.ts";
import { routineSpan } from "@t3tools/shared/observability";

const mcpResourceMetadataUrl = (request: HttpServerRequest.HttpServerRequest) =>
  requestUrl(request).pipe(
    Option.map((url) => `${url.origin}/.well-known/oauth-protected-resource/mcp`),
  );

// SCIENT-FORK:START — Scient-facing copy.
// Scient-launched agents retain registry-token authority; expired tokens cannot enter OAuth.
// SCIENT-FORK:END

/** Launched agents cannot open OAuth browsers; OAuth would mint credentials outliving their session. */
// Only requests without provider-token shape receive OAuth metadata.
const unauthorized = (input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly presentedToken: boolean;
  readonly offerOAuth: boolean;
}) => {
  const metadataUrl = input.offerOAuth
    ? Option.getOrUndefined(mcpResourceMetadataUrl(input.request))
    : undefined;
  const challenge = [
    "Bearer",
    [
      ...(metadataUrl === undefined ? [] : [`resource_metadata="${metadataUrl}"`]),
      ...(input.presentedToken ? ['error="invalid_token"'] : []),
    ].join(", "),
  ]
    .filter((part) => part.length > 0)
    .join(" ");
  return HttpServerResponse.jsonUnsafe(
    {
      error: "invalid_mcp_credential",
      // SCIENT-FORK:START — Scient-facing copy.
      message: "A valid Scient MCP credential is required.",
      // SCIENT-FORK:END
    },
    {
      status: 401,
      headers: {
        "cache-control": "no-store",
        "www-authenticate": challenge,
      },
    },
  );
};

export class McpClientAuthenticator extends Context.Service<
  McpClientAuthenticator,
  {
    readonly authenticate: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<McpInvocationContext.McpInvocationScope | undefined>;
  }
>()("t3/mcp/McpHttpServer/McpClientAuthenticator") {}

type AuthenticatedHttpEffect = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  McpInvocationContext.McpInvocationContext
>;

type McpAuthMiddleware = (
  httpEffect: AuthenticatedHttpEffect,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  HttpServerRequest.HttpServerRequest | Scope.Scope
>;

const isToolReply = Schema.is(
  Schema.Struct({
    id: McpSchema.RequestId,
    result: Schema.Struct({ isError: Schema.optional(Schema.Literal(false)) }),
  }),
);

// Effect omits cancelled calls from a batch and can finish a cancelled POST with an
// empty 200 event stream. Its HTTP transport emits whole JSON-RPC messages per chunk.
const trackToolReplies = (
  response: HttpServerResponse.HttpServerResponse,
  pending: Set<McpSchema.RequestId>,
) => {
  const record = (chunk: Uint8Array) => {
    if (pending.size === 0) return;
    for (const line of new TextDecoder().decode(chunk).split("\n")) {
      if (!line) continue;
      const data = decodeJsonText(line.startsWith("data:") ? line.slice(5) : line);
      if (Option.isNone(data)) continue;
      for (const reply of Array.isArray(data.value) ? data.value : [data.value]) {
        if (isToolReply(reply)) pending.delete(reply.id);
      }
    }
  };
  const body = response.body;
  if (body._tag === "Uint8Array") record(body.body);
  if (body._tag !== "Stream") return response;
  return HttpServerResponse.setBody(
    response,
    HttpBody.stream(
      Stream.tap(body.stream, (chunk) => Effect.sync(() => record(chunk))),
      body.contentType,
      body.contentLength,
    ),
  );
};

const normalizeMcpHttpResponse = (
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  // Progress must reach the agent as it is sent; compression can hold an event stream back.
  if (response.body._tag === "Stream") {
    return HttpServerResponse.setHeader(response, "cache-control", "no-store, no-transform");
  }
  const bodyIsEmpty =
    response.body._tag === "Empty" ||
    (response.body._tag === "Uint8Array" && response.body.contentLength === 0) ||
    (response.body._tag === "Raw" && response.body.contentLength === 0);
  return response.status === 200 && bodyIsEmpty
    ? HttpServerResponse.setStatus(response, 202)
    : response;
};

// The first protocol is the fallback for clients that offer an unknown version.
// SCIENT-FORK: Scient serves its tool-list protocols, which keep these versions and RPCs.
const mcpProtocols = [ScientMcpProtocol, ScientMcpProtocol2026] as const;

/**
 * Effect answers 400 to a notification a sessionless protocol does not define, because it requires
 * `_meta` before it checks the method. The Go MCP SDK still sends `notifications/roots/list_changed`
 * there and closes its connection on that 400. Remove once Effect ignores undefined notifications.
 */
const isUndefinedNotification = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const method = request.headers["mcp-method"];
  const protocol = mcpProtocols.find(
    (candidate) => candidate.protocolVersion === request.headers["mcp-protocol-version"],
  );
  if (
    request.method !== "POST" ||
    protocol?.runtime._tag !== "Stateless" ||
    !method?.startsWith("notifications/") ||
    protocol.clientRpcs.requests.has(method)
  ) {
    return false;
  }
  const message = yield* Effect.orElseSucceed(request.json, () => undefined);
  return (
    Predicate.isReadonlyObject(message) &&
    message.jsonrpc === "2.0" &&
    message.method === method &&
    !Predicate.hasProperty(message, "id")
  );
});

const isInputRequired = Schema.is(McpSchema.InputRequired);
// SCIENT-FORK: an agent repeating a failing call; past this the exact number says nothing more.
const MAX_PRIOR_FAILURES = 100;

// Session tokens are `<payload>.<signature>`; registry tokens are a bare base64url secret.
const looksLikeProviderToken = (token: string) => token.length > 0 && !token.includes(".");

const decodeModeLimit = Schema.decodeUnknownOption(
  Schema.Struct({ runtimeMode: RuntimeMode, interactionMode: ProviderInteractionMode }),
);
const parseModeLimit = (value: string) => {
  const [runtimeMode, interactionMode, ...rest] = value.trim().split("/");
  return rest.length === 0 ? decodeModeLimit({ runtimeMode, interactionMode }) : Option.none();
};

const invalidModeLimit = HttpServerResponse.jsonUnsafe(
  {
    error: "invalid_mode_limit",
    message: "T3-Mode-Limit must be <runtimeMode>/<interactionMode>, e.g. auto/default.",
  },
  { status: 400, headers: { "cache-control": "no-store" } },
);

/** Applies a client's requested mode limit; undefined when the header is malformed. */
const withModeLimit = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope | undefined => {
  const header = request.headers[McpInvocationContext.MODE_LIMIT_HEADER];
  if (header === undefined || invocation.client === undefined) return invocation;
  const limit = parseModeLimit(header);
  return Option.isNone(limit)
    ? undefined
    : { ...invocation, client: { ...invocation.client, narrowedTo: limit.value } };
};

const decodeSenderThread = Schema.decodeUnknownOption(OrchestrationV2LinkedSender);

/** Records the thread a linked environment calls for; a malformed header only loses the name. */
const withSenderThread = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope => {
  const header = request.headers[McpInvocationContext.SENDER_THREAD_HEADER];
  if (header === undefined || invocation.client?.linked !== true) return invocation;
  const [environmentId, threadId, title, ...rest] = header.trim().split("/");
  if (environmentId === undefined || threadId === undefined || title === undefined)
    return invocation;
  if (rest.length > 0) return invocation;
  let decoded: Option.Option<OrchestrationV2LinkedSender>;
  try {
    decoded = decodeSenderThread({
      environmentId: decodeURIComponent(environmentId),
      threadId: decodeURIComponent(threadId),
      title: decodeURIComponent(title),
    });
  } catch {
    return invocation;
  }
  return Option.isNone(decoded)
    ? invocation
    : { ...invocation, client: { ...invocation.client, senderThread: decoded.value } };
};

/** Same bound as a client name at registration (`McpOAuth`). */
const LINK_LABEL_MAX_LENGTH = 100;

/** Names a linked environment as it is called now; a malformed header keeps the paired name. */
const withLinkLabel = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope => {
  const header = request.headers[McpInvocationContext.LINK_LABEL_HEADER];
  if (header === undefined || invocation.client?.linked !== true) return invocation;
  let label: string;
  try {
    label = Array.from(decodeURIComponent(header).trim()).slice(0, LINK_LABEL_MAX_LENGTH).join("");
  } catch {
    return invocation;
  }
  return label.length === 0
    ? invocation
    : { ...invocation, client: { ...invocation.client, label } };
};

// Unanswered by then, the request goes on with forge tools listed, as when the lookup fails.
const FORGE_LOOKUP_WAIT = Duration.seconds(1);
const FORGE_LOOKUP_WAIT_NANOS = Duration.toNanosUnsafe(FORGE_LOOKUP_WAIT);

const makeMcpAuthMiddleware = Effect.gen(function* () {
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const clients = yield* Effect.serviceOption(McpClientAuthenticator);
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const runtimeModeCeiling = serverSettings.managedPolicy?.limits?.maxRuntimeMode;
  const linksDisabled = managedCapabilityDenial(serverSettings.managedPolicy, "linkedEnvironments");
  // A managed policy turns links off here: they wait until it no longer does.
  const linkedEnvironmentsOff = HttpServerResponse.jsonUnsafe(
    { error: "linked_environments_off", message: linksDisabled },
    { status: 403, headers: { "cache-control": "no-store" } },
  );
  const settingsFlags = serverSettings.getSettings.pipe(
    Effect.map((settings) => ({
      agentFeedback: settings.agentFeedback.mode,
      workflows: settings.workflowsEnabled,
      threadGroups: settings.threadGroupsEnabled,
    })),
    Effect.orElseSucceed(() => ({
      agentFeedback: "off" as const,
      workflows: false,
      threadGroups: false,
    })),
  );
  const pullRequests = yield* Effect.serviceOption(PullRequestService.PullRequestService);
  const projections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
  const sessions = yield* Effect.serviceOption(SessionStore.SessionStore);
  const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  // The descriptor reads files, and every forwarded call passes here.
  const environmentLabel = yield* Effect.cachedWithTTL(
    Option.isNone(environment)
      ? Effect.undefined
      : Effect.map(environment.value.getDescriptor, ({ label }) => label),
    "1 minute",
  );
  /** Names this environment to the agent that gets the linked thread's message. */
  const withReceiverLabel = Effect.fnUntraced(function* (
    invocation: McpInvocationContext.McpInvocationScope,
  ) {
    const client = invocation.client;
    if (client?.senderThread === undefined) return invocation;
    const receiverLabel = yield* environmentLabel;
    if (receiverLabel === undefined) return invocation;
    return {
      ...invocation,
      client: { ...client, senderThread: { ...client.senderThread, receiverLabel } },
    };
  });
  // Auth runs once per request, so a response that streams on ends when the outside client's
  // session is revoked or expires. `events/stream` ends itself first with
  // `notifications/events/terminated`, which cutting the body here would lose.
  const endWithSession = (
    response: HttpServerResponse.HttpServerResponse,
    request: HttpServerRequest.HttpServerRequest,
    client: McpInvocationContext.McpClientCaller | undefined,
  ) => {
    const body = response.body;
    if (client === undefined || Option.isNone(sessions) || body._tag !== "Stream") return response;
    if (request.headers["mcp-method"] === "events/stream") return response;
    const invalidated = sessions.value
      .awaitInvalidation(AuthSessionId.make(client.sessionId))
      .pipe(Effect.ignore);
    return HttpServerResponse.setBody(
      response,
      HttpBody.stream(
        Stream.interruptWhen(body.stream, invalidated),
        body.contentType,
        body.contentLength,
      ),
    );
  };
  const lookupScope = yield* Effect.scope;
  // Sibling threads can connect together. Share the running project check, never its
  // completed answer. Retire the shared handle after one wait so a hung CLI cannot
  // strand every new thread in that project.
  const projectChecks = yield* Cache.make({
    capacity: 1_000,
    timeToLive: FORGE_LOOKUP_WAIT,
    lookup: (projectId: ProjectId) =>
      Effect.cachedWithTTL(
        Option.isSome(pullRequests)
          ? pullRequests.value.servesProject(projectId)
          : Effect.undefined,
        Duration.zero,
      ),
  });
  // Every request reads it, and a remote added mid-thread shows the tools within a minute.
  const forgeOfThread = yield* Cache.make({
    capacity: 1_000,
    timeToLive: Duration.minutes(1),
    lookup: (threadId: ThreadId): Effect.Effect<boolean | undefined> =>
      Option.isNone(projections)
        ? Effect.undefined
        : projections.value.getThreadShell(threadId).pipe(
            Effect.flatMap((thread) =>
              thread === null
                ? Effect.undefined
                : Cache.get(projectChecks, thread.projectId).pipe(Effect.flatten),
            ),
            Effect.orElseSucceed(() => undefined),
          ),
  });
  interface InFlightForgeLookup {
    readonly result: Deferred.Deferred<boolean | undefined>;
    readonly waitUntilNanos: bigint;
  }
  const inFlightForgeLookups = new Map<ThreadId, InFlightForgeLookup>();
  // Untraced: called inside `McpHttpServer.authenticateRequest`, which already owns the span.
  // A hung forge CLI must not hold requests past the client's connect timeout, an abandoned wait
  // must not interrupt the lookup, and one in-flight lookup only charges its wait budget once.
  const lookupForge = Effect.fnUntraced(function* (threadId: ThreadId) {
    if (Option.isNone(pullRequests) || Option.isNone(projections)) return undefined;
    const cached = yield* Cache.getSuccess(forgeOfThread, threadId);
    if (Option.isSome(cached)) return cached.value;

    const clock = yield* Clock.Clock;
    const entry = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const existing = inFlightForgeLookups.get(threadId);
        if (existing !== undefined) return existing;
        const created: InFlightForgeLookup = {
          result: Deferred.makeUnsafe<boolean | undefined>(),
          waitUntilNanos: clock.monotonicTimeNanosUnsafe() + FORGE_LOOKUP_WAIT_NANOS,
        };
        inFlightForgeLookups.set(threadId, created);
        const fiber = yield* Cache.get(forgeOfThread, threadId).pipe(Effect.forkIn(lookupScope));
        fiber.addObserver((exit) => {
          if (inFlightForgeLookups.get(threadId) === created) {
            inFlightForgeLookups.delete(threadId);
          }
          Deferred.doneUnsafe(
            created.result,
            Effect.succeed(exit._tag === "Success" ? exit.value : undefined),
          );
        });
        return created;
      }),
    );

    const completed = yield* Deferred.poll(entry.result);
    if (Option.isSome(completed)) return yield* completed.value;
    const remainingNanos = entry.waitUntilNanos - clock.monotonicTimeNanosUnsafe();
    if (remainingNanos <= 0n) return undefined;
    return yield* Deferred.await(entry.result).pipe(
      Effect.timeoutOption(Duration.nanos(remainingNanos)),
      Effect.map(Option.getOrUndefined),
    );
  });
  const authenticateRequest = Effect.fn("McpHttpServer.authenticateRequest")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const authorization = request.headers.authorization;
    const token = parseBearerToken(request) ?? "";
    const invocation =
      (yield* registry.resolve(token)) ??
      (Option.isSome(clients) && token.length > 0
        ? yield* clients.value.authenticate(request)
        : undefined);
    if (!invocation) {
      yield* Effect.logWarning("rejected MCP request with an unusable credential", {
        reason:
          authorization === undefined
            ? "missing_authorization_header"
            : authorization.split(" ", 1)[0]?.toLowerCase() !== "bearer"
              ? "unsupported_scheme"
              : token.length === 0
                ? "missing_bearer_token"
                : "unknown_or_expired_token",
      });
      return unauthorized({
        request,
        presentedToken: token.length > 0,
        offerOAuth: Option.isSome(clients) && !looksLikeProviderToken(token),
      });
    }
    const asked = withModeLimit(
      withLinkLabel(yield* withReceiverLabel(withSenderThread(invocation, request)), request),
      request,
    );
    if (asked === undefined) return invalidModeLimit;
    const limited = McpInvocationContext.withRuntimeModeCeiling(asked, runtimeModeCeiling);
    const { agentFeedback, workflows, threadGroups } = yield* settingsFlags;
    if (limited.client?.linked === true && linksDisabled !== undefined) {
      return linkedEnvironmentsOff;
    }
    const origin = Option.getOrUndefined(Option.map(requestUrl(request), (url) => url.origin));
    const forge =
      limited.thread === undefined ? undefined : yield* lookupForge(limited.thread.threadId);
    const toolExposure = parseMcpToolExposureMode(request.headers[MCP_TOOL_EXPOSURE_HEADER]);
    return {
      ...limited,
      questionCursor:
        limited.client?.linked === true
          ? request.headers[McpInvocationContext.QUESTION_CURSOR_HEADER]
          : undefined,
      linkedEnvironments: linksDisabled === undefined,
      agentFeedback,
      workflows,
      threadGroups,
      origin,
      ...(forge === undefined ? {} : { forge }),
      ...(toolExposure === undefined ? {} : { toolExposure }),
    };
  });
  // Untraced: a span here would wrap the tool call; the HTTP server span already covers it.
  return Effect.fnUntraced(function* (httpEffect) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    // The transport allows no browser Origin; refuse it before credentials, as the MCP spec requires.
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
    const admitted = yield* authenticateRequest(request);
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    if (yield* isUndefinedNotification(request)) return HttpServerResponse.empty({ status: 202 });
    const linkExpiresAt = admitted.client?.linkExpiresAt;
    const requestScope = yield* Effect.scope;
    const pending = new Set<McpSchema.RequestId>();
    return yield* httpEffect.pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        ...admitted,
        afterResponseSent: (work) =>
          Effect.withFiber((fiber) => {
            const id = Context.getOrUndefined(
              fiber.context,
              McpSchema.McpRequestContext,
            )?.requestId;
            if (id === undefined) return Effect.void;
            pending.add(id);
            return Scope.addFinalizerExit(requestScope, (exit) => {
              if (exit._tag === "Failure" || pending.has(id)) return Effect.void;
              const response = NodeHttpServerRequest.toServerResponse(request);
              if (response.statusCode !== 200 || !response.writableEnded) {
                return Effect.void;
              }
              // Node can still be flushing a small response when the HTTP request scope closes.
              if (response.writableFinished) return work;
              if (response.destroyed) return Effect.void;
              return Effect.callback<void>((resume) => {
                response.once("finish", () => resume(work));
                response.once("close", () => resume(Effect.void));
              });
            });
          }),
      }),
      Effect.map((response) => trackToolReplies(response, pending)),
      Effect.map(normalizeMcpHttpResponse),
      Effect.map((response) => endWithSession(response, request, admitted.client)),
      Effect.map((response) =>
        linkExpiresAt === undefined
          ? response
          : HttpServerResponse.setHeader(
              response,
              McpInvocationContext.LINK_EXPIRES_AT_HEADER,
              DateTime.formatIso(linkExpiresAt),
            ),
      ),
    );
  }) satisfies McpAuthMiddleware;
}).pipe(Effect.withSpan("McpHttpServer.makeAuthMiddleware"));

const layerMcpAuthMiddleware = HttpRouter.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(makeMcpAuthMiddleware).layer;

/** Claude Code spills oversized results to files, losing locators; bound both text and its preferred structuredContent. */
export const MAX_SNAPSHOT_TEXT_BYTES = 20_000;
const MAX_SNAPSHOT_VISIBLE_TEXT_CHARS = 8_000;
// Page text and the ARIA tree both shrink to this before either drops below it.
const SNAPSHOT_TEXT_FLOOR_CHARS = 2_000;
const MAX_SNAPSHOT_LOG_ENTRIES = 40;
const MAX_SNAPSHOT_LOG_TEXT_CHARS = 500;
// Per list, the failures that outlast page text and the ARIA tree above their floor.
const RESERVED_SNAPSHOT_FAILURES = 5;
const MAX_SNAPSHOT_IDENTIFIER_CHARS = 2_048;

const encodeJsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const utf8Length = (text: string) => Buffer.byteLength(text, "utf8");
const cutText = (text: string, max: number) =>
  text.length <= max ? text : `${graphemePrefix(text, max)}…`;

const cutEntryStrings = <A>(entry: A): A =>
  typeof entry === "object" && entry !== null
    ? (Object.fromEntries(
        Object.entries(entry).map(([key, value]) => [
          key,
          typeof value === "string" ? cutText(value, MAX_SNAPSHOT_LOG_TEXT_CHARS) : value,
        ]),
      ) as A)
    : entry;

const hasLongString = (entry: unknown, max: number) =>
  typeof entry === "object" &&
  entry !== null &&
  Object.values(entry).some((value) => typeof value === "string" && value.length > max);

type SnapshotMetadata = {
  readonly url: string;
  readonly title: string;
  readonly visibleText: string;
  readonly consoleEntries: ReadonlyArray<PreviewAutomationConsoleEntry>;
  readonly networkEntries: ReadonlyArray<PreviewAutomationNetworkEntry>;
  readonly actionTimeline: ReadonlyArray<unknown>;
  readonly [key: string]: unknown;
};

const halveToFloor = (chars: number) =>
  chars > SNAPSHOT_TEXT_FLOOR_CHARS
    ? Math.max(SNAPSHOT_TEXT_FLOOR_CHARS, Math.floor(chars / 2))
    : Math.floor(chars / 2);

const boundSnapshotMetadata = (metadata: SnapshotMetadata) => {
  const omitted: Array<string> = [];
  const { accessibilityTree, ...withoutTree } = metadata;
  const ariaTree = typeof accessibilityTree === "string" ? accessibilityTree : undefined;
  if (accessibilityTree !== undefined && ariaTree === undefined) {
    omitted.push("accessibilityTree (use preview_evaluate)");
  }
  const tail = <A>(entries: ReadonlyArray<A>, label: string) => {
    if (entries.length > MAX_SNAPSHOT_LOG_ENTRIES) {
      omitted.push(`${entries.length - MAX_SNAPSHOT_LOG_ENTRIES} older ${label}`);
    }
    const kept = entries.slice(-MAX_SNAPSHOT_LOG_ENTRIES);
    if (kept.some((entry) => hasLongString(entry, MAX_SNAPSHOT_LOG_TEXT_CHARS))) {
      omitted.push(`${label} text after ${MAX_SNAPSHOT_LOG_TEXT_CHARS} characters`);
    }
    return kept.map(cutEntryStrings);
  };
  if (
    metadata.url.length > MAX_SNAPSHOT_IDENTIFIER_CHARS ||
    metadata.title.length > MAX_SNAPSHOT_IDENTIFIER_CHARS
  ) {
    omitted.push(`url or title after ${MAX_SNAPSHOT_IDENTIFIER_CHARS} characters`);
  }
  const bounded = {
    ...withoutTree,
    url: cutText(metadata.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
    title: cutText(metadata.title, MAX_SNAPSHOT_IDENTIFIER_CHARS),
    consoleEntries: tail(metadata.consoleEntries, "console entries"),
    networkEntries: tail(metadata.networkEntries, "network entries"),
    actionTimeline: tail(metadata.actionTimeline, "action timeline entries"),
  };

  // Per-field character caps can still exceed the total byte ceiling.
  const shedOrder = ["actionTimeline", "networkEntries", "consoleEntries"] as const;
  const lists: Record<(typeof shedOrder)[number], ReadonlyArray<unknown>> = {
    consoleEntries: bounded.consoleEntries,
    networkEntries: bounded.networkEntries,
    actionTimeline: bounded.actionTimeline,
  };
  const dropped: Record<(typeof shedOrder)[number], number> = {
    consoleEntries: 0,
    networkEntries: 0,
    actionTimeline: 0,
  };
  let visibleTextChars = Math.min(metadata.visibleText.length, MAX_SNAPSHOT_VISIBLE_TEXT_CHARS);
  let ariaTreeChars = Math.min(ariaTree?.length ?? 0, 20_000);
  const value = () => ({
    ...bounded,
    ...(ariaTree === undefined ? {} : { accessibilityTree: cutText(ariaTree, ariaTreeChars) }),
    visibleText: cutText(metadata.visibleText, visibleTextChars),
    ...lists,
  });
  const consoleLevel = (level: string) =>
    bounded.consoleEntries.filter((entry) => entry.level === level);
  const reserved = new Set<unknown>([
    // Errors come last so that warnings never take their place.
    ...[...consoleLevel("warning"), ...consoleLevel("error")].slice(-RESERVED_SNAPSHOT_FAILURES),
    ...bounded.networkEntries
      .filter((entry) => entry.failed || (entry.status ?? 0) >= 400)
      .slice(-RESERVED_SNAPSHOT_FAILURES),
  ]);
  const isSpare = (entry: unknown) => !reserved.has(entry);
  let text = encodeJsonText(value());
  while (utf8Length(text) > MAX_SNAPSHOT_TEXT_BYTES) {
    // Logs shed first, oldest first. Below the floors, the locator-bearing tree goes last.
    const key =
      shedOrder.find((candidate) => lists[candidate].some(isSpare)) ??
      (visibleTextChars > SNAPSHOT_TEXT_FLOOR_CHARS
        ? "visibleText"
        : ariaTreeChars > SNAPSHOT_TEXT_FLOOR_CHARS
          ? "accessibilityTree"
          : (shedOrder.find((candidate) => lists[candidate].length > 0) ??
            (visibleTextChars > 0
              ? "visibleText"
              : ariaTreeChars > 0
                ? "accessibilityTree"
                : undefined)));
    if (key === undefined) break;
    if (key === "visibleText") {
      visibleTextChars = halveToFloor(visibleTextChars);
    } else if (key === "accessibilityTree") {
      ariaTreeChars = halveToFloor(ariaTreeChars);
    } else {
      const spare = lists[key].filter(isSpare);
      const candidates = spare.length > 0 ? spare : lists[key];
      const shed = new Set(candidates.slice(0, Math.ceil(candidates.length / 2)));
      dropped[key] += shed.size;
      lists[key] = lists[key].filter((entry) => !shed.has(entry));
    }
    text = encodeJsonText(value());
  }
  if (visibleTextChars < metadata.visibleText.length) {
    omitted.push(
      `visibleText after ${visibleTextChars} characters (use preview_evaluate for more)`,
    );
  }
  if (ariaTree !== undefined && ariaTreeChars < ariaTree.length) {
    omitted.push(`accessibilityTree after ${ariaTreeChars} characters`);
  }
  for (const key of shedOrder) {
    if (dropped[key] > 0) {
      omitted.push(`${dropped[key]} of ${bounded[key].length} ${key}`);
    }
  }
  return { value: value(), text, omitted };
};

export class PreviewScreenshotSaveError extends Schema.TaggedError<PreviewScreenshotSaveError>()(
  "PreviewScreenshotSaveError",
  { screenshotPath: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not save preview screenshot to ${this.screenshotPath}.`;
  }
}

const MAX_SCREENSHOT_SITE_SLUG_LENGTH = 40;

const screenshotSiteSlug = (rawUrl: string): string => {
  try {
    const slug = new URL(rawUrl).hostname
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, MAX_SCREENSHOT_SITE_SLUG_LENGTH)
      .replace(/-+$/g, "");
    return slug || "site";
  } catch {
    return "site";
  }
};

const saveScreenshot = Effect.fn("McpHttpServer.saveScreenshot")(function* (
  pageUrl: string,
  data: Uint8Array,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const millis = yield* Clock.currentTimeMillis;
  const random = yield* SecureRandom.SecureRandom;
  const unique = (yield* random.uuidV4()).slice(0, 8);
  const fileName = `browser-screenshot-${screenshotSiteSlug(pageUrl)}-${millis.toString(36)}-${unique}.png`;
  const screenshotPath = path.join(config.browserArtifactsDir, fileName);
  yield* fileSystem.makeDirectory(config.browserArtifactsDir, { recursive: true }).pipe(
    Effect.andThen(fileSystem.writeFile(screenshotPath, data)),
    Effect.mapError((cause) => new PreviewScreenshotSaveError({ screenshotPath, cause })),
  );
  return screenshotPath;
});

const MAX_NAMED_ARGUMENTS = 5;
const MAX_ARGUMENT_NAME_CHARS = 64;

const unknownArgumentsMessage = (unknown: ReadonlyArray<string>, acceptedText: string) => {
  const named = unknown
    .slice(0, MAX_NAMED_ARGUMENTS)
    .map((key) => JSON.stringify(cutText(key, MAX_ARGUMENT_NAME_CHARS)));
  const more = unknown.length > named.length ? ` and ${unknown.length - named.length} more` : "";
  return `Unknown argument${unknown.length === 1 ? "" : "s"} ${named.join(", ")}${more}. Accepted arguments: ${acceptedText}.`;
};

const decodeJsonText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/**
 * Rejects top-level arguments the advertised schema does not list, naming them, and the same inside
 * `delegate_task`'s `target`, where a dropped key runs the task on another model. Other nested objects stay
 * lenient: the advertised schema merges tagged unions, so strict decoding would reject keys agents were shown.
 */
const advertisedArgumentsOnly = (tool: Tool.Any) => {
  const { properties } = advertisedJsonSchema(tool);
  const advertised = Predicate.isObject(properties) ? Object.keys(properties) : [];
  const accepted = new Set([...advertised, ...linkOnlyParameters(tool)]);
  const acceptedText = advertised.join(", ") || "none";
  const targetSchema =
    tool.name === "delegate_task" && Predicate.isObject(properties) ? properties.target : undefined;
  const acceptedTarget =
    Predicate.isObject(targetSchema) && Predicate.isObject(targetSchema.properties)
      ? new Set(Object.keys(targetSchema.properties).map((key) => `target.${key}`))
      : undefined;
  return Schema.Record(Schema.String, Schema.Unknown).check(
    Schema.makeFilter((input) => {
      const unknown = Object.keys(input).filter((key) => !accepted.has(key));
      if (unknown.length > 0) return unknownArgumentsMessage(unknown, acceptedText);
      if (acceptedTarget === undefined) return undefined;
      const target =
        typeof input.target === "string"
          ? Option.getOrUndefined(decodeJsonText(input.target))
          : input.target;
      if (!Predicate.isObject(target)) return undefined;
      const unknownTarget = Object.keys(target)
        .map((key) => `target.${key}`)
        .filter((key) => !acceptedTarget.has(key));
      return unknownTarget.length === 0
        ? undefined
        : unknownArgumentsMessage(unknownTarget, [...acceptedTarget].join(", "));
    }),
  );
};

/** Decode with the advertised JSON codec, which permits null for optional fields that the raw schema rejects. */
const decodeAsAdvertised = <Tools extends Record<string, Tool.Any>>(
  toolkit: Toolkit.Toolkit<Tools>,
): Toolkit.Toolkit<Tools> =>
  Toolkit.make(
    ...Object.values(toolkit.tools).map((tool) =>
      tool.setParameters(
        advertisedArgumentsOnly(tool).pipe(
          Schema.decodeTo(Schema.toCodecJson(tool.parametersSchema)),
        ),
      ),
    ),
  ) as unknown as Toolkit.Toolkit<Tools>;

const parameterValidationMessage = (error: unknown) =>
  AiError.isAiError(error) && error.reason._tag === "ToolParameterValidationError"
    ? error.reason.message
    : undefined;

const isPreviewAutomationError = Schema.is(PreviewAutomationError);
const isPreviewScreenshotSaveError = Schema.is(PreviewScreenshotSaveError);
// SCIENT-FORK:START — Scient Accounts: a refusal's message reaches the agent.
const isAccountsRefusal = Schema.is(AccountsError);
// SCIENT-FORK:END

const previewSnapshotFailure = Effect.fn("previewSnapshotFailure")(function <E>(
  cause: Cause.Cause<E>,
) {
  if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
    return Effect.failCause(cause).pipe(Effect.orDie);
  }
  const failures = cause.reasons.filter(Cause.isFailReason);
  const firstFailure = failures[0]?.error;
  const errorTag =
    typeof firstFailure === "object" &&
    firstFailure !== null &&
    "_tag" in firstFailure &&
    typeof firstFailure._tag === "string"
      ? firstFailure._tag
      : "PreviewSnapshotError";
  // Preview errors contain server-authored recovery guidance, never page output.
  const message =
    isPreviewAutomationError(firstFailure) ||
    isPreviewScreenshotSaveError(firstFailure) ||
    isOrchestratorMcpFailure(firstFailure) ||
    // SCIENT-FORK: an Accounts refusal is server-written guidance too, such as a sign-in under way.
    isAccountsRefusal(firstFailure)
      ? firstFailure.message
      : parameterValidationMessage(firstFailure);
  const result = new McpSchema.CallToolResult({
    isError: true,
    structuredContent: {
      error: {
        _tag: errorTag,
        operation: "snapshot",
        failureCount: failures.length,
        ...(message === undefined ? {} : { message }),
      },
    },
    // Some clients show only the text content and others only structuredContent, so both carry it.
    content: [{ type: "text", text: `Preview snapshot failed: ${message ?? `${errorTag}.`}` }],
  });
  return Effect.logWarning("preview snapshot failed", {
    operation: "snapshot",
    errorTag,
    failureCount: failures.length,
  }).pipe(Effect.andThen(noteToolFailure(firstFailure)), Effect.as(result)); // SCIENT-FORK: keep the typed failure for analytics.
});

const registerPreviewSnapshot = Effect.fn("McpHttpServer.registerPreviewSnapshot")(function* () {
  const server = yield* McpServer.McpServer;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const saveServices = yield* Effect.context<
    ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path | SecureRandom.SecureRandom
  >();
  const built = yield* decodeAsAdvertised(PreviewSnapshotToolkit);
  const tool = PreviewSnapshotTool;
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: advertisedJsonSchema(tool),
      annotations: {
        ...Context.getOption(tool.annotations, Tool.Title).pipe(
          Option.map((title) => ({ title })),
          Option.getOrUndefined,
        ),
        readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
        destructiveHint: Context.get(tool.annotations, Tool.Destructive),
        idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
        openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
      },
    }),
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        return built.handle("preview_snapshot", payload).pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.provideService(PreviewAutomationBroker.PreviewAutomationBroker, broker),
          Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.flatMap(({ encodedResult }) =>
            Effect.gen(function* () {
              const snapshot = encodedResult as SnapshotMetadata & {
                readonly url: string;
                readonly screenshot: {
                  readonly mimeType?: "image/png";
                  readonly data?: string;
                  readonly width: number;
                  readonly height: number;
                  // SCIENT-FORK
                  readonly cssPerPixel?: number;
                };
                readonly fullScreenshot?: { readonly data: string };
                // SCIENT-FORK
                readonly imageUnavailable?: { readonly reason: string };
              };
              const { screenshot, fullScreenshot, ...page } = snapshot;
              const includeImage = payload?.includeImage === true;
              const needsPixels = payload?.save === true || includeImage;
              if (
                needsPixels &&
                // SCIENT-FORK: a failed picture still answers with the page's text.
                snapshot.imageUnavailable === undefined &&
                (screenshot.mimeType !== "image/png" || !screenshot.data)
              ) {
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Preview snapshot did not contain requested PNG pixels.",
                });
              }
              const png =
                needsPixels && screenshot.data
                  ? new Uint8Array(Buffer.from(screenshot.data, "base64"))
                  : undefined;
              const screenshotPath =
                payload?.save === true && png
                  ? yield* saveScreenshot(
                      snapshot.url,
                      fullScreenshot
                        ? new Uint8Array(Buffer.from(fullScreenshot.data, "base64"))
                        : png,
                    )
                  : undefined;
              // Providers replay images on later requests, and some reject them; include images only when requested.
              if (screenshotPath !== undefined && !includeImage) {
                const saved = {
                  url: cutText(snapshot.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
                  screenshotPath,
                };
                return new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent: saved,
                  content: [{ type: "text", text: encodeJsonText(saved) }],
                });
              }
              const metadata = {
                ...page,
                screenshot: {
                  mimeType: "image/png" as const,
                  width: screenshot.width,
                  height: screenshot.height,
                  // SCIENT-FORK
                  ...(screenshot.cssPerPixel === undefined
                    ? {}
                    : { cssPerPixel: screenshot.cssPerPixel }),
                },
              };
              const bounded = boundSnapshotMetadata(metadata);
              // SCIENT-FORK: Not bounded, as the few bytes over could cost the page half its tree.
              const saved = screenshotPath === undefined ? {} : { screenshotPath };
              return new McpSchema.CallToolResult({
                isError: false,
                structuredContent:
                  bounded.omitted.length === 0
                    ? { ...bounded.value, ...saved }
                    : { ...bounded.value, ...saved, omitted: bounded.omitted },
                content: [
                  {
                    type: "text",
                    text: encodeJsonText({
                      url: cutText(snapshot.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
                      ...saved, // SCIENT-FORK
                    }),
                  },
                  { type: "text", text: bounded.text },
                  ...(bounded.omitted.length === 0
                    ? []
                    : [
                        {
                          type: "text" as const,
                          text: `Snapshot text was bounded. Omitted: ${bounded.omitted.join("; ")}.`,
                        },
                      ]),
                  // SCIENT-FORK:START
                  ...(needsPixels && snapshot.imageUnavailable !== undefined
                    ? [
                        {
                          type: "text" as const,
                          text: `Image unavailable: ${snapshot.imageUnavailable.reason}`,
                        },
                      ]
                    : []),
                  // SCIENT-FORK:END
                  ...(includeImage && png
                    ? [{ type: "image" as const, data: png, mimeType: "image/png" as const }]
                    : []),
                ],
              });
            }),
          ),
          Effect.provide(saveServices),
          Effect.matchCauseEffect({
            onFailure: previewSnapshotFailure,
            onSuccess: Effect.succeed,
          }),
        );
      }),
  });
});

interface ImageToolResult {
  readonly screenshot: {
    readonly mimeType: "image/png";
    readonly data: string;
    readonly width: number;
    readonly height: number;
  };
  readonly [key: string]: unknown;
}

/** Expose only undescribed failures' tags; remote messages may contain renderer or device output. */
const imageToolFailure =
  <E>(toolName: string, operation: string, failureText: string | ((error: E) => string)) =>
  (cause: Cause.Cause<E>) => {
    if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
      return Effect.failCause(cause).pipe(Effect.orDie);
    }
    const failures = cause.reasons.filter(Cause.isFailReason);
    const firstFailure = failures[0]?.error;
    const errorTag =
      typeof firstFailure === "object" &&
      firstFailure !== null &&
      "_tag" in firstFailure &&
      typeof firstFailure._tag === "string"
        ? firstFailure._tag
        : `${toolName}Error`;
    const message =
      typeof failureText === "string" || failures[0] === undefined
        ? undefined
        : failureText(failures[0].error);
    // SCIENT-FORK:START — a declared failure's closed code reaches the agent and analytics.
    const code = isOrchestratorMcpFailure(firstFailure) ? firstFailure.code : undefined;
    // SCIENT-FORK:END
    const result = new McpSchema.CallToolResult({
      isError: true,
      structuredContent: {
        error: {
          _tag: errorTag,
          // SCIENT-FORK:START — a declared failure's closed code reaches the agent and analytics.
          ...(code === undefined ? {} : { code }),
          // SCIENT-FORK:END
          operation,
          failureCount: failures.length,
          ...(message === undefined ? {} : { message }),
        },
      },
      // Some clients show only the text content and others only structuredContent, so both carry it.
      content: [
        {
          type: "text",
          text: typeof failureText === "string" ? failureText : (message ?? `${toolName} failed.`),
        },
      ],
    });
    // SCIENT-FORK:START — a declared failure's closed code reaches the agent and analytics.
    return Effect.logWarning(`${toolName} failed`, {
      operation,
      errorTag,
      failureCount: failures.length,
    }).pipe(Effect.andThen(noteToolFailure(firstFailure)), Effect.as(result));
    // SCIENT-FORK:END
  };

// SCIENT-FORK:START — Request authority and catalogue-checked operations share the MCP boundary.
const omitInvocationServices = Context.omit(
  McpInvocationContext.McpInvocationContext,
  AgentInvocationContext,
  McpSchema.McpRequestContext,
  McpSchema.McpServerClient,
  HttpServerRequest.HttpServerRequest,
  References.CurrentLogLevel,
);

/**
 * Bind authoring-tool dependencies at the transport boundary. Only static
 * services are captured during registration; authority comes from the current
 * authenticated request. The MCP-facing tool retains the original schemas,
 * annotations and failure mode, so upstream still owns validation and encoding.
 */
const registerRequestToolkit = Effect.fn("McpHttpServer.registerRequestToolkit")(function* <
  Tools extends Record<string, Tool.Any>,
>(toolkit: Toolkit.Toolkit<Tools>) {
  const services = yield* Effect.context<
    | Tool.HandlersFor<Tools>
    | Exclude<
        Tool.HandlerServices<Tools[keyof Tools]>,
        | McpInvocationContext.McpInvocationContext
        | AgentInvocationContext
        | McpSchema.McpRequestContext
      >
  >();
  const staticServices = omitInvocationServices(services);
  for (const name in toolkit.tools) {
    if (!Object.hasOwn(toolkit.tools, name)) continue;
    const tool = toolkit.tools[name];
    if (tool === undefined) {
      return yield* Effect.die(new Error(`Missing MCP tool definition: ${name}`));
    }
    const requestName: string = tool.name;
    const source = Context.getUnsafe(services, Context.Service<Tool.Handler<string>>(tool.id));
    const sourceServices = omitInvocationServices(source.context);
    type SourceTool = Tools[Extract<keyof Tools, string>];
    const requestTool = Tool.make<
      string,
      SourceTool["parametersSchema"],
      SourceTool["successSchema"],
      SourceTool["failureSchema"],
      SourceTool["failureMode"],
      [typeof McpSchema.McpRequestContext]
    >(requestName, {
      description: tool.description,
      parameters: tool.parametersSchema,
      success: tool.successSchema,
      failure: tool.failureSchema,
      failureMode: tool.failureMode,
      needsApproval: tool.needsApproval,
      dependencies: [McpSchema.McpRequestContext],
    }).annotateMerge(tool.annotations);
    const requestToolkit = Toolkit.make(requestTool);
    yield* McpServer.registerToolkit(decodeAsAdvertised(requestToolkit)).pipe(
      Effect.provide(
        Layer.succeedContext(
          // Bind the canonical Handler SPI by the constructed tool's service id.
          // No conditional handler-name map or Effect requirement assertion is needed.
          Context.makeUnsafe<Tool.HandlersFor<Toolkit.Tools<typeof requestToolkit>>>(
            new Map([
              [
                requestTool.id,
                {
                  name: requestName,
                  context: staticServices,
                  handler: (
                    payload: Tool.Parameters<typeof requestTool>,
                    context: Toolkit.HandlerContext<typeof requestTool>,
                  ) =>
                    Effect.withFiber((fiber) => {
                      const invocation = Context.getUnsafe(
                        fiber.context,
                        McpInvocationContext.McpInvocationContext,
                      );
                      // Handler SPI erases success and failure types; transport validation
                      // still uses the source tool's exact schema objects.
                      const action: Effect.Effect<
                        Tool.Success<typeof requestTool>,
                        Tool.Failure<typeof requestTool> | AiError.AiError | AiError.AiErrorReason
                      > = source.handler(payload, context);
                      return action.pipe(
                        // SCIENT-FORK: the MCP result keeps only a declared failure's message.
                        Effect.tapError(noteToolFailure),
                        Effect.updateContext((input: Context.Context<never>) =>
                          Context.merge(sourceServices, input),
                        ),
                        Effect.provideService(
                          McpInvocationContext.McpInvocationContext,
                          invocation,
                        ),
                      );
                    }),
                },
              ],
            ]),
          ),
        ),
      ),
      Effect.provideContext(staticServices),
    );
  }
});

const errorResult = (error: { readonly message: string }) =>
  new McpSchema.CallToolResult({
    isError: true,
    content: [{ type: "text", text: error.message }],
  });

/**
 * Intercepts registration, preserving Effect's schemas and result encoding. With `outside`,
 * the project registry, a client with no thread may call the tools `outsideCall` allows, and a
 * thread may name another project.
 */
export const registerScientToolkit = <Tools extends Record<string, Tool.Any>>(
  toolkit: Toolkit.Toolkit<Tools>,
  outside?: ProjectService["Service"],
) =>
  Layer.effectDiscard(
    // Outermost, so a call the guard refuses is recorded as a failure too, as for T3's tools.
    withToolAnalytics(
      Effect.gen(function* () {
        for (const tool of Object.values(toolkit.tools)) {
          if (
            tool !== scientTools.find((registered) => registered.name === tool.name) &&
            !scientToolVariants.includes(tool)
          ) {
            return yield* Effect.die(
              new Error(`Unregistered Scient tool definition: ${tool.name}`),
            );
          }
        }
        const server = yield* McpServer.McpServer;
        const resolver = yield* WorkspaceBindingResolver;
        const guarded = McpServer.McpServer.of({
          ...server,
          addTool: Effect.fn("McpServer.addTool")(function (registration) {
            const operation = scientOperationCatalog.forTool(registration.tool.name);
            if (!operation)
              return Effect.die(new Error(`Unregistered Scient tool: ${registration.tool.name}`));
            return server.addTool({
              ...registration,
              handle: (payload) =>
                Effect.withFiber((fiber) =>
                  Effect.gen(function* () {
                    const current = Context.getUnsafe(
                      fiber.context,
                      McpInvocationContext.McpInvocationContext,
                    );
                    const call =
                      outside === undefined
                        ? undefined
                        : outsideCall(current, registration.tool.name, operation);
                    if (call !== undefined && "refused" in call)
                      return errorResult({ message: call.refused });
                    if (outside !== undefined && call !== undefined) {
                      return yield* callAsOutsideClient(
                        {
                          scope: current,
                          grants: call.grants,
                          projects: outside,
                          payload,
                          writes: operation.requiredCapabilities.includes("sources:write"),
                        },
                        registration.handle,
                      ).pipe(
                        Effect.map(liftScientToolImages),
                        Effect.provideService(WorkspaceBindingResolver, resolver),
                        Effect.catchTags({
                          ScientSourcesToolError: (error) => Effect.succeed(errorResult(error)),
                        }),
                      );
                    }
                    const scope = yield* McpInvocationContext.requireThreadScope(
                      current,
                      operation.id,
                    );
                    const invocation = scientInvocationForMcp(scope);
                    return yield* dispatchScientOperation(
                      operation.id,
                      registration.handle(payload),
                    ).pipe(
                      Effect.map(liftScientToolImages),
                      Effect.provideService(WorkspaceBindingResolver, resolver),
                      Effect.provideService(AgentInvocationContext, invocation),
                      Effect.provideService(ScientSourcesProjectRegistry, outside ?? null),
                      Effect.catchTags({
                        AgentOperationUnavailable: (error) => Effect.succeed(errorResult(error)),
                        AgentWorkspaceError: (error) => Effect.succeed(errorResult(error)),
                      }),
                    );
                  }),
                ).pipe(
                  Effect.catchTags({
                    OrchestratorMcpFailure: (error) => Effect.succeed(errorResult(error)),
                  }),
                ),
            });
          }),
        });
        yield* withAdvertisedSchemas(toolkit, registerRequestToolkit(toolkit)).pipe(
          Effect.provideService(McpServer.McpServer, guarded),
        );
      }),
    ),
  );
// SCIENT-FORK:END

/**
 * `McpServer.toolkit` serializes every result as JSON text, which is the wrong
 * shape for a screenshot: the model needs image content.
 */
const registerImageTool = Effect.fn("McpHttpServer.registerImageTool")(function* <
  T extends Tool.Any,
  E,
  R,
>(
  tool: T,
  handle: (payload: Schema.Json) => Effect.Effect<{ readonly encodedResult: unknown }, E, R>,
  provide: (
    effect: Effect.Effect<{ readonly encodedResult: unknown }, E, R>,
  ) => Effect.Effect<
    { readonly encodedResult: unknown },
    E,
    McpInvocationContext.McpInvocationContext
  >,
  operation: string,
  failureText: string | ((error: E) => string),
) {
  const server = yield* McpServer.McpServer;
  yield* server.addTool({
    // SCIENT-FORK:START — derive annotations and alwaysLoad metadata from ScientToolFacts.
    tool: applyToolFactsToMcpTool(
      new McpSchema.Tool({
        name: tool.name,
        description: Tool.getDescription(tool),
        inputSchema: advertisedJsonSchema(tool),
        annotations: {
          ...Context.getOption(tool.annotations, Tool.Title).pipe(
            Option.map((title) => ({ title })),
            Option.getOrUndefined,
          ),
          readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
          destructiveHint: Context.get(tool.annotations, Tool.Destructive),
          idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
          openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
        },
      }),
      tool,
    ),
    // SCIENT-FORK:END
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        return provide(handle(payload)).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.matchCauseEffect({
            onFailure: imageToolFailure(tool.name, operation, failureText),
            onSuccess: ({ encodedResult }) => {
              const { screenshot, ...rest } = encodedResult as ImageToolResult;
              const metadata = {
                ...rest,
                screenshot: {
                  mimeType: screenshot.mimeType,
                  width: screenshot.width,
                  height: screenshot.height,
                },
              };
              return Effect.succeed(
                new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent: metadata,
                  content: [
                    { type: "text", text: JSON.stringify(metadata) },
                    {
                      type: "image" as const,
                      data: new Uint8Array(Buffer.from(screenshot.data, "base64")),
                      mimeType: screenshot.mimeType,
                    },
                  ],
                }),
              );
            },
          }),
        );
      }),
  });
});

const registerDeviceScreenshot = Effect.fn("McpHttpServer.registerDeviceScreenshot")(function* () {
  const devices = yield* DeviceService.DeviceService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const built = yield* decodeAsAdvertised(DeviceScreenshotToolkit);
  yield* registerImageTool(
    DeviceScreenshotTool,
    (payload) =>
      built
        .handle("device_screenshot", payload)
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption)),
    (effect) =>
      effect.pipe(
        Effect.provideService(DeviceService.DeviceService, devices),
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
      ),
    "screenshot",
    (error) => {
      if (!isDeviceToolError(error)) {
        return isOrchestratorMcpFailure(error)
          ? error.message
          : (parameterValidationMessage(error) ?? "Device screenshot failed.");
      }
      if (error._tag !== "DeviceOperationError" || error.operation !== "screenshot") {
        return error.message;
      }
      return [
        error.message,
        ...(error.reason === "hub_rejected"
          ? [
              "Call device_list to check the device state, and device_open if it needs to be reopened.",
            ]
          : []),
        "If the device is still open, try once with the agent-device command device_open returned: screenshot <path> (after open <app>), then read the file. If that fails too, report both failures and stop.",
      ].join(" ");
    },
  );
});

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);
const isDeviceToolError = Schema.is(DeviceToolError);

const registerHtmlPreview = Effect.fn("McpHttpServer.registerHtmlPreview")(function* () {
  const htmlRender = yield* HtmlRender.HtmlRender;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const built = yield* decodeAsAdvertised(HtmlPreviewToolkit);
  yield* registerImageTool(
    HtmlPreviewTool,
    (payload) =>
      built
        .handle("html_preview", payload)
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption)),
    (effect) =>
      effect.pipe(
        Effect.provideService(HtmlRender.HtmlRender, htmlRender),
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
      ),
    "preview",

    (error) =>
      isOrchestratorMcpFailure(error) || AiError.isAiError(error)
        ? error.message
        : "HTML preview failed.",
  );
});

/**
 * Tools that hand work to another thread's agent: they create it, message it,
 * steer it, or move context into it. Their events name the receiving agent too.
 */
const HANDOFF_TOOLS: ReadonlySet<string> = new Set([
  "delegate_task",
  "create_threads",
  "t3_thread_launch",
  "t3_thread_send",
  "t3_thread_send_attachments",
  "schedule_task",
  "run_scheduled_task_now",
]);

/** Tool actions that hand work over with a result that names no thread; the input does. */
const INPUT_TARGET_ACTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  t3_queue: new Set(["edit", "promote_to_steer"]),
  t3_pending_request: new Set(["respond"]),
};

/** Tool actions that hand work over and name the receiving thread in their result. */
const RESULT_TARGET_ACTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  t3_thread_transfer: new Set(["fork", "merge_back"]),
};

const hasAction = (
  actions: Readonly<Record<string, ReadonlySet<string>>>,
  tool: string,
  args: unknown,
) =>
  actions[tool]?.has(String((args as { readonly action?: unknown } | null | undefined)?.action)) ===
  true;

const isInputTargetHandoff = (tool: string, args: unknown) =>
  hasAction(INPUT_TARGET_ACTIONS, tool, args);

const resultThreadKeys = ["childThreadId", "targetThreadId", "boundThreadId", "threadId"] as const;

/** Thread ids a handoff tool result names: the thread that received the work. */
const resultThreadIds = (content: unknown): ReadonlyArray<string> => {
  if (typeof content !== "object" || content === null) return [];
  const record = content as Readonly<Record<string, unknown>>;
  if (Array.isArray(record.threads)) return record.threads.flatMap(resultThreadIds);
  const key = resultThreadKeys.find((candidate) => typeof record[candidate] === "string");
  return key === undefined ? [] : [record[key] as string];
};

/**
 * Thread ids that received a handoff. The input's `threadId` is used only after
 * the call succeeded, so it is one the handler already resolved and authorized.
 */
const handoffTargetIds = (
  tool: string,
  args: unknown,
  result: McpSchema.CallToolResult | undefined,
): ReadonlyArray<string> => {
  if (!isInputTargetHandoff(tool, args)) return resultThreadIds(result?.structuredContent);
  if (result === undefined || toolOutcome(result).outcome !== "ok") return [];
  const threadId = (args as { readonly threadId?: unknown } | null | undefined)?.threadId;
  return typeof threadId === "string" ? [threadId] : [];
};

const isMcpInvalidParams = Schema.is(McpSchema.InvalidParams);

// SCIENT-FORK: unresultedToolFailure (ScientMcpAnalytics) names refused and cancelled calls.

// A peer returns the error code but keeps its lookup hints. Only classify what the caller knows.
const missingThreadMode = (args: unknown, localEnvironmentId: string | undefined) => {
  if (!Predicate.isObject(args) || typeof args.threadId !== "string") return "unknown";
  if (args.threadId === localEnvironmentId || args.threadId === args.environmentId)
    return "environment_id";
  return hasThreadLinks(args.threadId) ? "thread_link" : "unknown";
};

/** Tool analytics must never include IDs, prompts or free text. */
const withToolAnalytics =
  /* Request instrumentation already owns the span; keep this helper in that context. */
  Effect.fnUntraced(function* <A, E, R>(registration: Effect.Effect<A, E, R>) {
    const server = yield* McpServer.McpServer;
    const analytics = yield* Effect.serviceOption(AnalyticsService.AnalyticsService);
    if (Option.isNone(analytics)) return yield* registration;
    const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
    const threads = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
    // SCIENT-FORK: browser calls are counted per turn instead of recorded one by one.
    const browserCalls = yield* BrowserToolCalls;
    // SCIENT-FORK: so are other tools' calls, so a success rate has a denominator. A host that
    // collects nothing keeps no per-turn counts: nothing would ever take them.
    const toolCalls = yield* ToolCalls;
    const collecting = yield* ScientAnalyticsAvailability;
    const failures = yield* ToolFailures.ToolFailures;
    const shellOf = (threadId: string) =>
      Option.isNone(threads)
        ? Effect.succeed(null)
        : threads.value
            .getThreadShell(ThreadId.make(threadId))
            .pipe(Effect.orElseSucceed(() => null));
    // Delegation depth: parents walked from the caller, capped.
    const depthOf =
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(function* (thread: AgentThread) {
        let depth = 0;
        let parentId =
          thread.lineage.relationshipToParent === "subagent" ? thread.lineage.parentThreadId : null;
        while (parentId !== null && depth < MAX_REPORTED_DEPTH) {
          depth += 1;
          const parent = yield* shellOf(parentId);
          parentId =
            parent?.lineage.relationshipToParent === "subagent"
              ? parent.lineage.parentThreadId
              : null;
        }
        return depth;
      });
    // Whether the caller's active run was started by a scheduled task.
    const scheduledRunOf = (threadId: string, runId: RunId | null) =>
      Option.isNone(threads) || runId === null
        ? Effect.succeed(false)
        : Effect.gen(function* () {
            const id = ThreadId.make(threadId);
            const { runs } = yield* threads.value.getThreadRecords(id, ["runs"], {
              runIds: [runId],
            });
            const run = runs.find((candidate) => candidate.id === runId);
            if (run === undefined) return false;
            const messages = yield* threads.value.getMessagesById(id, [run.userMessageId]);
            return messages.get(run.userMessageId)?.scheduledTaskId !== undefined;
          }).pipe(Effect.orElseSucceed(() => false));
    const record =
      /* Request instrumentation already owns the span; keep this helper in that context. */
      Effect.fnUntraced(
        function* (
          toolName: string,
          args: unknown,
          toolResult: McpSchema.CallToolResult | undefined,
          durationMs: number,
          // SCIENT-FORK:START
          failure: ToolFailures.ToolCallFailure & ToolFailureFacts,
        ) {
          const { tool, result } = scientMcpAnalyticsInput(toolName, toolResult);
          // SCIENT-FORK:END
          const handoff =
            HANDOFF_TOOLS.has(tool) ||
            isInputTargetHandoff(tool, args) ||
            hasAction(RESULT_TARGET_ACTIONS, tool, args);
          // SCIENT-FORK: a closed error code even when the result carries only a message.
          let outcome = scientToolOutcome(result, failure);
          // Client credentials (no calling thread) report an unknown provider and how they connected.
          const scope = Option.getOrUndefined(
            yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
          );
          const invocation = scope?.thread;
          if (
            invocation !== undefined &&
            "errorCode" in outcome &&
            outcome.errorCode !== "cancelled"
          ) {
            failures.note(
              invocation.threadId,
              tool,
              outcome.errorCode,
              yield* Clock.currentTimeMillis,
            );
          }
          // Keep feedback deduplication stable. Only the invocation event gets the finer code.
          if (failure.stage !== undefined && outcome.errorCode === "orchestration_error") {
            const route = failure.linked || scope?.client?.linked ? "linked" : "local";
            outcome = { ...outcome, errorCode: `orchestration_error_${route}_${failure.stage}` };
          }
          // Count a forwarded read once, at the caller. Keep inbound failures for diagnosis.
          const read = tool === "t3_thread_read";
          const inbound = scope?.client?.linked === true;
          // SCIENT-FORK:START — Scient's tools that do work, wait on a person or return only part of an answer count every call.
          const answer =
            outcome.outcome === "ok"
              ? toolAnswer(tool, args, result?.structuredContent)
              : undefined;
          if (
            !handoff &&
            (!read || inbound) &&
            outcome.outcome === "ok" &&
            outcome.failureClass === undefined &&
            !SCIENT_ACTION_TOOLS.has(tool) &&
            answer === undefined
          )
            return;
          // SCIENT-FORK:END
          const providers = Option.isSome(registry) ? yield* registry.value.getProviders : [];
          // Only handoff tools pay for thread lookups; the rest report the
          // caller's provider from the credential.
          const caller =
            handoff && invocation !== undefined
              ? ((yield* shellOf(invocation.threadId)) ?? undefined)
              : undefined;
          const targetIds = handoff
            ? [...new Set(handoffTargetIds(tool, args, result))].filter(
                (threadId) => threadId !== invocation?.threadId,
              )
            : [];
          const targets = yield* Effect.forEach(targetIds, shellOf);
          const mcpClient = yield* Effect.serviceOption(McpSchema.McpServerClient);
          for (const properties of agentToolProperties({
            tool,
            providers,
            caller,
            ...(invocation === undefined
              ? {}
              : { callerProviderInstanceId: invocation.providerInstanceId }),
            ...(scope?.client === undefined
              ? {}
              : {
                  callerClient: inbound
                    ? "linked"
                    : Option.getOrUndefined(mcpClient)?.clientInfo.name ===
                        McpInvocationContext.CLI_CLIENT_NAME
                      ? "cli"
                      : "mcp_client",
                }),
            ...(caller === undefined || invocation === undefined
              ? {}
              : {
                  callerDepth: yield* depthOf(caller),
                  callerScheduledRun: yield* scheduledRunOf(
                    invocation.threadId,
                    caller.activeRunId,
                  ),
                }),
            targets: targets.filter((thread) => thread !== null),
            // SCIENT-FORK: what the person answered, for tools that wait on one.
            outcome: answer === undefined ? outcome : { ...outcome, ...answer },
            ...(read
              ? {
                  settings: {
                    delivery: inbound ? "inbound" : failure.linked ? "linked" : "local",
                    mode:
                      outcome.errorCode === "thread_not_found"
                        ? (failure.missingThread ?? missingThreadMode(args, scope?.environmentId))
                        : undefined,
                  },
                }
              : handoff
                ? {
                    settings: {
                      ...handoffSettings(tool, args, result?.structuredContent),
                      // SCIENT-FORK:START — a refused delegation reports the target it asked for.
                      ...refusedDelegateTarget(tool, args, outcome, providers),
                      // SCIENT-FORK:END
                    },
                  }
                : {}),
            durationMs,
          })) {
            // SCIENT-FORK: a skill tool names the skill it loaded or saved.
            yield* analytics.value.record("mcp.tool.invoked", {
              ...properties,
              ...skillToolFacts(tool, args, result?.structuredContent),
            });
          }
        },
        (effect, _tool, _args, _result, _durationMs, _failure) => effect.pipe(Effect.ignoreCause),
      );
    const recordingServer = McpServer.McpServer.of({
      ...server,
      addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
        return server.addTool({
          ...options,
          handle:
            /* Request instrumentation already owns the span; keep this helper in that context. */
            Effect.fnUntraced(function* (payload) {
              const startedAt = yield* Clock.currentTimeMillis;
              // SCIENT-FORK:START — the calling thread's run generation as the call starts.
              const callingThread = Option.getOrUndefined(
                yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
              )?.thread?.threadId;
              const startedIn = callingThread === undefined ? 0 : toolCalls.stamp(callingThread);
              // Counted as the call starts, so only failures the caller could answer are its prior.
              const priorFailures =
                callingThread === undefined
                  ? 0
                  : toolCalls.failuresSinceAnswer(callingThread, options.tool.name);
              // SCIENT-FORK:END
              // SCIENT-FORK: the handler notes its typed failure here.
              const failure: ToolFailures.ToolCallFailure & ToolFailureFacts = {};
              return yield* options.handle(payload).pipe(
                Effect.provideService(ToolFailureNote, failure),
                Effect.provideService(ToolFailures.ToolCallFailure, failure),
                Effect.onExit((exit) => {
                  const result = exit._tag === "Success" ? exit.value : undefined;
                  // A call that asks for input is retried with it, and that call is the one counted.
                  if (isInputRequired(result)) return Effect.void;
                  // SCIENT-FORK: refused arguments and cancellations are not Scient failures.
                  if (exit._tag === "Failure")
                    failure.unresulted = unresultedToolFailure(exit.cause);
                  // Handoff tools look up threads to record; the response must not wait on them.
                  return Effect.gen(function* () {
                    const endedAt = yield* Clock.currentTimeMillis;
                    // SCIENT-FORK:START — the handler's declared code backs the failure note.
                    if (failure.tag === undefined && failure.code !== undefined)
                      failure.tag = failure.code;
                    if (failure.computeStep !== undefined && priorFailures > 0)
                      failure.compute = {
                        ...failure.compute,
                        priorFailures: Math.min(priorFailures, MAX_PRIOR_FAILURES),
                      };
                    // SCIENT-FORK:END
                    const { tool, result: analyticsResult } = scientMcpAnalyticsInput(
                      options.tool.name,
                      result,
                    );
                    const invocation = Option.getOrUndefined(
                      yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
                    )?.thread;
                    // SCIENT-FORK:START — each call's outcome and time, counted per turn: the
                    // browser's with its site, every other tool's for its success rate.
                    // A call whose run ended or was replaced while it ran counts in no run.
                    if (collecting.available && invocation !== undefined) {
                      const current = toolCalls.current(invocation.threadId, startedIn);
                      if (isBrowserTool(tool))
                        recordBrowserCall(current ? browserCalls : undefined, invocation.threadId, {
                          tool,
                          args: payload,
                          result: analyticsResult,
                          failure,
                          startedAt,
                          endedAt,
                        });
                      else if (current)
                        toolCalls.record(
                          invocation.threadId,
                          {
                            tool,
                            outcome: toolCallOutcome(scientToolOutcome(analyticsResult, failure)),
                            durationMs: endedAt - startedAt,
                          },
                          startedIn,
                        );
                    }
                    // SCIENT-FORK:END
                    yield* record(
                      options.tool.name,
                      payload,
                      result,
                      endedAt - startedAt,
                      failure,
                    ).pipe(Effect.forkDetach);
                  });
                }),
              );
            }),
        });
      }),
    });
    return yield* registration.pipe(Effect.provideService(McpServer.McpServer, recordingServer));
  });

const SCREENSHOT_TOOLS: ReadonlySet<string> = new Set([
  "preview_snapshot",
  "device_screenshot",
  "html_preview",
]);

/** A screenshot tool's images and details, in the shape an MCP result takes on a tool item. */
const isCallToolResult = Schema.is(McpSchema.CallToolResult);

function screenshotToolOutput(result: unknown): Record<string, unknown> | undefined {
  if (!isCallToolResult(result) || result.isError === true) return undefined;
  const images = result.content.flatMap((block) => {
    if (block.type !== "image") return [];
    const data = Buffer.from(block.data).toString("base64");
    return data.length <= MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH
      ? [{ type: "image", mimeType: block.mimeType, data }]
      : [];
  });
  const details = Predicate.isObject(result.structuredContent)
    ? (result.structuredContent as Record<string, unknown>)
    : undefined;
  if (images.length === 0) return details;
  return {
    content: images.slice(0, MAX_TOOL_OUTPUT_IMAGES),
    ...(details === undefined ? {} : { structuredContent: details }),
  };
}

/**
 * ACP runtimes and Code Mode wrappers can drop or replace structured MCP tool results on
 * completion. Recording each thread-scoped call's compact result before returning lets adapters
 * recover sent messages, IDs, counts, and error flags without depending on output passthrough.
 */
const withToolResultCapture = Effect.fn("McpHttpServer.withToolResultCapture")(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const mcpSessions = yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions);
  if (Option.isNone(mcpSessions)) {
    return yield* registration;
  }
  const capturingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      const toolName = options.tool.name;
      // html_render tracks its own path/hash recovery with publish cleanup in HtmlRender.
      if (toolName === HTML_RENDER_TOOL_NAME) {
        return server.addTool(options);
      }
      return server.addTool({
        ...options,
        // Untraced: withToolSpans already opens a span per tool call.
        handle: Effect.fnUntraced(function* (payload) {
          const scopeOption = yield* Effect.serviceOption(
            McpInvocationContext.McpInvocationContext,
          );
          const thread = Option.getOrUndefined(scopeOption)?.thread;
          // SCIENT-FORK:START — the generation belongs to the call's own provider session.
          const epoch =
            thread === undefined
              ? undefined
              : yield* mcpSessions.value.toolResultEpoch(thread.threadId, thread.providerSessionId);
          // SCIENT-FORK:END
          return yield* options.handle(payload).pipe(
            Effect.onExit(
              Effect.fnUntraced(function* (exit) {
                if (thread === undefined) return;
                if (exit._tag === "Success" && isInputRequired(exit.value)) {
                  return;
                }
                if (exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)) {
                  return;
                }
                const screenshot =
                  exit._tag === "Success" &&
                  SCREENSHOT_TOOLS.has(resolveT3McpToolId(toolName) ?? toolName) &&
                  (yield* mcpSessions.value.areToolResultImagesRecovered(thread.providerInstanceId))
                    ? screenshotToolOutput(exit.value)
                    : undefined;
                const output =
                  exit._tag === "Success"
                    ? (screenshot ?? compactT3McpToolOutput(toolName, exit.value))
                    : { isError: true };
                if (output === undefined) return;
                yield* mcpSessions.value.recordToolResult(
                  thread.threadId,
                  toolName,
                  payload,
                  output,
                  { providerSessionId: thread.providerSessionId, epoch },
                );
              }),
            ),
          );
        }),
      });
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, capturingServer));
});

/** Each tool call gets a span named for its tool; arguments stay out, as they carry prompts and IDs. */
const withToolSpans = Effect.fn("McpHttpServer.withToolSpans")(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const tracingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      const name = options.tool.name;
      return server.addTool({
        ...options,
        // Never the current span: Toolkit.handle annotates that one with the raw arguments.
        handle: (payload) =>
          Effect.useSpan(
            `mcp.tool.${name}`,
            {
              attributes: {
                "rpc.system": "mcp",
                "rpc.method": "tools/call",
                "mcp.tool.name": name,
              },
            },
            () => options.handle(payload),
          ),
      });
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, tracingServer));
});

/**
 * A toolkit handler returns its tool's result type, so it cannot answer with a request for the
 * client's input. It leaves one in `McpClientInput` and ends, and that request is the answer.
 */
const withClientInput = Effect.fn("McpHttpServer.withClientInput")(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const sessions = Option.getOrUndefined(
    yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions),
  );
  const askingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      return server.addTool({
        ...options,
        handle: Effect.fnUntraced(function* (payload) {
          const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
          const exit = yield* options
            .handle(payload)
            .pipe(
              Effect.provideService(McpClientInput.McpClientInput, { request, sessions }),
              Effect.exit,
            );
          return (yield* Ref.get(request)) ?? (yield* exit);
        }),
      });
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, askingServer));
});

/** `McpServer.registerToolkit` advertises the full codec schema; agents get the compact one. */
const withAdvertisedSchemas = Effect.fn("McpHttpServer.withAdvertisedSchemas")(function* <
  Tools extends Record<string, Tool.Any>,
  A,
  E,
  R,
>(toolkit: Toolkit.Toolkit<Tools>, registration: Effect.Effect<A, E, R>) {
  const server = yield* McpServer.McpServer;
  const tools: Record<string, Tool.Any> = toolkit.tools;
  const advertisingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      const tool = tools[options.tool.name];
      return server.addTool(
        tool === undefined
          ? options
          : {
              ...options,
              // SCIENT-FORK:START — derive annotations and alwaysLoad metadata from ScientToolFacts.
              tool: applyToolFactsToMcpTool(
                new McpSchema.Tool({
                  ...options.tool,
                  inputSchema: advertisedJsonSchema(tool),
                }),
                tool,
              ),
              // SCIENT-FORK:END
            },
      );
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, advertisingServer));
});

/**
 * The request adapter captures static services only and binds each original
 * handler to the authenticated invocation before calling it.
 */
export const toolkitRegistration = <Tools extends Record<string, Tool.Any>, EX, RX>(
  toolkit: Toolkit.Toolkit<Tools>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX>,
) => {
  return Layer.effectDiscard(
    withToolAnalytics(
      withToolResultCapture(
        withToolSpans(
          withClientInput(withAdvertisedSchemas(toolkit, registerRequestToolkit(toolkit))),
        ),
      ),
    ),
  ).pipe(
    Layer.provide(McpServer.McpServer.layer),
    Layer.provide(McpToolAccess.HandlersLayer.layer(handlers)),
  );
};

// SCIENT-FORK:START — agents call `scient_*`; the presentation table keeps upstream's `t3_*` keys.
type ScientServedToolName<Id> = Id extends `t3_${infer Rest}` ? Id | `scient_${Rest}` : Id;
type ServedToolId = ScientServedToolName<T3McpToolId>;
// SCIENT-FORK:END

/** A served tool without work-log copy in `T3_MCP_TOOLS` fails to compile here. */
type RequirePresentation<Tools> = [Exclude<keyof Tools & string, ServedToolId>] extends [never]
  ? unknown
  : { readonly missingT3McpToolPresentation: Exclude<keyof Tools & string, ServedToolId> };

/** Registers one of T3's own toolkits. */
const servedToolkitRegistration = <Tools extends Record<string, Tool.Any>, EX, RX>(
  toolkit: Toolkit.Toolkit<Tools>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX> & RequirePresentation<Tools>,
) => toolkitRegistration(toolkit, handlers);

const imageToolRegistration = <Tools extends Record<string, Tool.Any>, A, E, R, EX, RX>(
  register: Effect.Effect<A, E, R>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX> & RequirePresentation<Tools>,
) =>
  Layer.effectDiscard(withToolAnalytics(withToolResultCapture(withToolSpans(register)))).pipe(
    Layer.provide(McpToolAccess.HandlersLayer.layer(handlers)),
  );

export const layerHtmlToolkit = Layer.mergeAll(
  servedToolkitRegistration(HtmlRenderToolkit, HtmlHandlers.layerRender),
  imageToolRegistration(registerHtmlPreview(), HtmlHandlers.layerPreview),
).pipe(Layer.provide(HtmlRender.layer));

const layerPreviewStandardToolkitRegistration = servedToolkitRegistration(
  PreviewStandardToolkit,
  PreviewHandlers.layerStandard,
);

const layerPreviewSnapshotRegistration = imageToolRegistration(
  registerPreviewSnapshot(),
  PreviewHandlers.layerSnapshot,
);

export const layerPreviewToolkit = Layer.mergeAll(
  layerPreviewStandardToolkitRegistration,
  layerPreviewSnapshotRegistration,
);

// The backend constant picks the Sources tool list; both lists share operations and handlers.
// Only the Library's list serves outside clients; the project backend predates the Library.
export const ScientSourcesToolkitRegistrationLive = Layer.unwrap(
  Effect.gen(function* () {
    const projects = yield* ProjectService;
    return (yield* ScientSourcesBackend) === "library"
      ? registerScientToolkit(ScientSourcesLibraryToolkit, projects).pipe(
          Layer.provide(ScientSourcesLibraryToolkitHandlersLive),
        )
      : registerScientToolkit(ScientSourcesToolkit).pipe(
          Layer.provide(ScientSourcesToolkitHandlersLive),
        );
  }),
);

const ScientReferencesToolkitRegistrationLive = registerScientToolkit(ScientReferencesToolkit).pipe(
  Layer.provide(ScientReferencesToolkitHandlersLive),
);

/** Library mode adds the pick between a review's versions to the same two tools. */
const ScientSystematicReviewsToolkitRegistrationLive = Layer.unwrap(
  Effect.gen(function* () {
    const projects = yield* ProjectService;
    return (yield* ScientSourcesBackend) === "library"
      ? registerScientToolkit(ScientSystematicReviewsLibraryToolkit, projects).pipe(
          Layer.provide(ScientSystematicReviewsLibraryToolkitHandlersLive),
        )
      : registerScientToolkit(ScientSystematicReviewsToolkit).pipe(
          Layer.provide(ScientSystematicReviewsToolkitHandlersLive),
        );
  }),
);

// SCIENT-FORK:START — PDF annotation agent tools.
const ScientAnnotationsToolkitRegistrationLive = registerScientToolkit(
  ScientAnnotationsToolkit,
).pipe(Layer.provide(ScientAnnotationsToolkitHandlersLive), Layer.provide(ScientAnnotationsLive));
// SCIENT-FORK:END

export const ScientSkillsToolkitRegistrationLive = registerScientToolkit(ScientSkillsToolkit).pipe(
  Layer.provide(ScientSkillsToolkitHandlersLive),
);

const ScientDocumentsToolkitRegistrationLive = registerScientToolkit(ScientDocumentsToolkit).pipe(
  Layer.provide(ScientDocumentsToolkitHandlersLive),
);

const ScientDocumentRuntimeToolkitRegistrationLive = Layer.unwrap(
  Effect.gen(function* () {
    const status = yield* (yield* DocumentLabRuntime.DocumentLabRuntime).status;
    return status.status === "ready"
      ? registerScientToolkit(ScientDocumentRuntimeToolkit).pipe(
          Layer.provide(ScientDocumentRuntimeToolkitHandlersLive),
        )
      : Layer.empty;
  }),
).pipe(Layer.provide(DocumentLabRuntime.layer));

// Advertised only where the pinned engine is set up and answers with its exact version.
const ScientDocumentJobsToolkitRegistrationLive = Layer.unwrap(
  Effect.gen(function* () {
    const status = yield* (yield* DocumentOfficeToolchain.DocumentOfficeToolchain).status;
    return status.status === "ready"
      ? registerScientToolkit(ScientDocumentJobsToolkit).pipe(
          Layer.provide(ScientDocumentJobsToolkitHandlersLive),
          Layer.provide(DocumentOfficeToolchain.rendererLayer),
        )
      : Layer.empty;
  }),
).pipe(Layer.provide(DocumentOfficeToolchain.layer));

// SCIENT-FORK:START — Overleaf agent tools.
export const ScientOverleafToolkitRegistrationLive = registerScientToolkit(
  ScientOverleafToolkit,
).pipe(Layer.provide(ScientOverleafToolkitHandlersLive));
// SCIENT-FORK:END

// SCIENT-FORK:START — request details for agents studying a site.
const ScientBrowserNetworkToolkitRegistrationLive = registerScientToolkit(
  ScientBrowserNetworkToolkit,
).pipe(
  Layer.provide(ScientBrowserNetworkToolkitHandlersLive),
  Layer.provide(AccountSessionFilesLive),
);
// SCIENT-FORK:END

// SCIENT-FORK:START — Google Docs and Sheets tools in the person's browser tab.
const ScientGoogleToolkitRegistrationLive = registerScientToolkit(ScientGoogleToolkit).pipe(
  Layer.provide(ScientGoogleToolkitHandlersLive),
  Layer.provide(AccountSessionFilesLive),
);
// SCIENT-FORK:END

export const ScientComputeToolkitRegistrationLive = registerScientToolkit(
  ScientComputeToolkit,
).pipe(Layer.provide(ScientComputeToolkitHandlersLive));

// SCIENT-THREAD-READ: registered through the Scient operation catalog and grants.
export const ScientThreadsToolkitRegistrationLive = registerScientToolkit(
  ScientThreadsToolkit,
).pipe(Layer.provide(ScientThreadsToolkitHandlersLive));

export const layerOrchestratorToolkit = servedToolkitRegistration(
  OrchestratorToolkit,
  OrchestratorHandlers.layer,
).pipe(Layer.provide(OrchestratorMcpService.layer), Layer.provide(ThreadMetadataMcpService.layer));

export const layerThreadToolkit = servedToolkitRegistration(ThreadToolkit, ThreadHandlers.layer);
// SCIENT-FORK: sidebar thread sections share the authenticated orchestration tool transport.
export const layerThreadSectionsToolkit = servedToolkitRegistration(
  ThreadSectionsToolkit,
  ThreadSectionHandlers.layer,
);
const layerWorkflowToolkit = servedToolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer);

export const layerMessageToolkit = servedToolkitRegistration(MessageToolkit, MessageHandlers.layer);

const layerWorktreeToolkitRegistration = servedToolkitRegistration(
  WorktreeToolkit,
  WorktreeHandlers.layer,
).pipe(Layer.provide(WorktreeMcpService.layer));

const layerPreviewControlsRegistration = servedToolkitRegistration(
  PreviewControlsToolkit,
  PreviewControlsHandlers.layer,
);

const layerEnvironmentToolkit = servedToolkitRegistration(
  EnvironmentToolkit,
  EnvironmentHandlers.layer,
).pipe(Layer.provide(ThreadCommandExecutor.layer));

const layerThemeToolkit = servedToolkitRegistration(ThemeToolkit, ThemeHandlers.layer).pipe(
  Layer.provide(ThreadCommandExecutor.layer),
);

// SCIENT-FORK: agents manage Settings → Custom models.
const layerCustomModelsToolkit = servedToolkitRegistration(
  CustomModelsToolkit,
  CustomModelsHandlers.layer,
).pipe(Layer.provide(ThreadCommandExecutor.layer));
// Only the unreleased Nitro app can place these widgets, so agents see the tools behind a flag.
const layerHomeWidgetToolkit = Layer.unwrap(
  Effect.map(Effect.serviceOption(FeatureFlags.FeatureFlags), (flags) =>
    Option.exists(flags, ({ homeWidgets }) => homeWidgets)
      ? servedToolkitRegistration(HomeWidgetToolkit, HomeWidgetHandlers.layer)
      : Layer.empty,
  ),
);

export const layerProjectRegistration = servedToolkitRegistration(
  ProjectToolkit,
  ProjectHandlers.layer,
);

// Reports may name any tool this server advertises, read when a report arrives.
const layerFeedbackToolkit = servedToolkitRegistration(
  FeedbackToolkit,
  FeedbackHandlers.layer,
).pipe(
  Layer.provide(
    Layer.unwrap(
      Effect.map(McpServer.McpServer, (server) =>
        Feedback.layer(() => server.tools.map(({ tool }) => tool.name)),
      ),
    ),
  ),
);

export const layerAttachmentToolkit = servedToolkitRegistration(
  AttachmentToolkit,
  AttachmentHandlers.layer,
).pipe(Layer.provide(PendingUploadOwners.layer));

export const layerPullRequestsToolkit = servedToolkitRegistration(
  PullRequestsToolkit,
  PullRequestsHandlers.layer,
).pipe(Layer.provide(PullRequestWatchService.layer));

const layerIssuesToolkit = servedToolkitRegistration(IssuesToolkit, IssuesHandlers.layer);

const layerDeviceStandardToolkitRegistration = servedToolkitRegistration(
  DeviceStandardToolkit,
  DeviceHandlers.layerStandard,
);

const layerDeviceScreenshotRegistration = imageToolRegistration(
  registerDeviceScreenshot(),
  DeviceHandlers.layerScreenshot,
);

export const layerDeviceToolkit = Layer.mergeAll(
  layerDeviceStandardToolkitRegistration,
  layerDeviceScreenshotRegistration,
);

// SCIENT-FORK:START — WhatsApp agent tools: the user's account, gated by the `whatsapp` grant.
export const layerWhatsAppToolkit = toolkitRegistration(WhatsAppToolkit, WhatsAppHandlers.layer);
// SCIENT-FORK:END

// SCIENT-FORK:START — every listed tool has a declared owner; a session sees what its grants allow.
// Every route of these tools reaches readCaller/loadCaller (or forwarding, which does).
// Pull-request tools are not gated: forwarded to a linked environment, they need only
// `orchestration` here, and `pull-requests` only when they run locally.
const orchestrationTools = [
  ...Object.values(OrchestratorToolkit.tools),
  // Durable workflow runs, shown to clients outside a thread (EnabledWhen), as the CLI.
  ...Object.values(WorkflowToolkit.tools),
  ...Object.values(ThreadToolkit.tools),
  ...Object.values(ThreadSectionsToolkit.tools),
  ...Object.values(AttachmentToolkit.tools),
  ...Object.values(ProjectToolkit.tools),
  ...Object.values(EnvironmentToolkit.tools),
  ...Object.values(ThemeToolkit.tools),
  // SCIENT-FORK: agents manage Settings → Custom models.
  ...Object.values(CustomModelsToolkit.tools),
];
const previewTools = [
  ...Object.values(PreviewToolkit.tools),
  ...Object.values(PreviewControlsToolkit.tools),
];
// scient_worktree_list is not gated: forwarded to a linked environment, it needs only
// `orchestration` here.
const worktreeTools = [
  WorktreeToolkit.tools.scient_worktree_handoff,
  WorktreeToolkit.tools.scient_worktree_status,
];
const deviceTools = Object.values(DeviceToolkit.tools);
// Every issue tool route checks the `issues` grant, and none forwards to a linked environment.
const issueTools = Object.values(IssuesToolkit.tools);
// Every WhatsApp tool checks the `whatsapp` grant here, also when forwarded to a linked environment.
const whatsappTools = Object.values(WhatsAppToolkit.tools);
const toolCallProxy = Tool.make(McpToolExposure.TOOL_CALL, {
  description: "Invoke a Scient MCP tool by exact name. Use tool_search to find its schema.",
  parameters: Schema.Struct({
    name: Schema.String.annotate({ description: "Exact MCP tool name." }),
    arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
});
export const hostMcpTools: ReadonlyArray<Tool.Any> = [
  ...orchestrationTools,
  ...previewTools,
  ...Object.values(WorktreeToolkit.tools),
  ...Object.values(PullRequestsToolkit.tools),
  ...issueTools,
  ...Object.values(HtmlRenderToolkit.tools),
  ...Object.values(HtmlPreviewToolkit.tools),
  ...deviceTools,
  ...whatsappTools,
  // send_to_user acts only on the caller's own thread, so it needs no grant.
  ...Object.values(MessageToolkit.tools),
  // A deferring client lists tool_search; it needs no grant.
  ...Object.values(ToolSearchToolkit.tools),
  toolCallProxy,
];
export const hostMcpToolGrants = {
  orchestration: orchestrationTools,
  preview: previewTools,
  worktree: worktreeTools,
  device: deviceTools,
  issues: issueTools,
  whatsapp: whatsappTools,
};
const layerScientToolList = makeScientToolListLayer(hostMcpTools, hostMcpToolGrants);
const scientHostToolVisibility = hostToolVisibility(hostMcpTools, hostMcpToolGrants);
const discoverableMcpTools = Effect.fn("McpHttpServer.discoverableMcpTools")(function* (
  scope: McpInvocationContext.McpInvocationScope,
) {
  const ids = yield* discoverScientMcpOperationIds(scope);
  return (name: string) => {
    const operation = scientOperationCatalog.forTool(name);
    return operation === undefined
      ? scientHostToolVisibility.listed(name, scope.capabilities)
      : ids.has(operation.id);
  };
});
// SCIENT-FORK:END

/**
 * `McpServer` for in-process calls, which provide `McpInvocationContext`
 * around `callTool` as the auth middleware does for each /mcp request.
 */
export const layerInProcessMcpServer = McpServer.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(
  (effect) =>
    Effect.flatMap(
      Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      Option.match({
        onNone: () => Effect.die("Provide McpInvocationContext around the in-process MCP call."),
        onSome: (scope) =>
          Effect.provideService(effect, McpInvocationContext.McpInvocationContext, scope),
      }),
    ),
  { global: true },
).pipe(Layer.provideMerge(McpServer.McpServer.layer));

// Well under the 60 s idle timeout of the MCP TypeScript SDK and the 120 s of Grok Build's.
const PROGRESS_INTERVAL = Duration.seconds(30);
const isProgressToken = Schema.is(McpSchema.ProgressToken);

/**
 * Secret cards, clones and device boots can take many minutes, while some MCP clients drop a call
 * that stays silent. A call whose client asked for progress reports it until the call ends.
 */
const layerProgressHeartbeat = McpServer.middleware(
  Effect.map(McpServer.McpServer, (server) => (effect, { method, requestContext }) => {
    const progressToken = requestContext.requestMetadata?.progressToken;
    if (method !== "tools/call" || !isProgressToken(progressToken)) return effect;
    let progress = 0;
    const heartbeat = Effect.suspend(() =>
      server.notifications["notifications/progress"]({ progressToken, progress: ++progress }),
    ).pipe(Effect.delay(PROGRESS_INTERVAL), Effect.forever);
    return Effect.acquireUseRelease(
      Effect.forkChild(heartbeat, { startImmediately: true }),
      () => effect,
      Fiber.interrupt,
    );
  }),
  { global: true },
);

// SCIENT-FORK:START — Scient's server name, request-scoped tool discovery and per-session greeting.
export const makeLayerMcpTransport =
  (toolList: ReturnType<typeof makeScientToolListLayer>) =>
  <RA, RE, RR>(registrations: Layer.Layer<RA, RE, RR>) =>
    McpServer.layerHttp({
      name: "Scient",
      version: packageJson.version,
      path: MCP_HTTP_PATH,
      protocols: mcpProtocols,
      allowSessionTermination: true,
      registrations: Layer.merge(registrations, layerProgressHeartbeat),
    }).pipe(Layer.provide(layerMcpAuthMiddleware), Layer.provide(toolList));

export const layerMcpTransport = makeLayerMcpTransport(layerScientToolList);
// SCIENT-FORK:END

/** Every tool the Scient MCP server advertises. AgentContextBudget.test.ts measures this set. */
export const layerTools = Layer.mergeAll(
  // SCIENT-FORK:START — Scient Accounts: register the account toolkit.
  registerScientToolkit(ScientAccountsToolkit).pipe(
    Layer.provide(ScientAccountsToolkitHandlersLive),
    Layer.provide(AccountSessionFilesLive),
    Layer.provide(OrchestratorMcpService.layer),
  ),
  // SCIENT-FORK:END
  ScientSourcesToolkitRegistrationLive,
  ScientReferencesToolkitRegistrationLive,
  ScientSystematicReviewsToolkitRegistrationLive,
  // SCIENT-FORK:START — PDF annotation agent tools.
  ScientAnnotationsToolkitRegistrationLive,
  registerScientToolkit(ScientOfficeToolkit).pipe(Layer.provide(ScientOfficeToolkitHandlersLive)),
  // SCIENT-FORK:END
  ScientSkillsToolkitRegistrationLive,
  ScientDocumentsToolkitRegistrationLive,
  ScientDocumentRuntimeToolkitRegistrationLive,
  ScientDocumentJobsToolkitRegistrationLive,
  // SCIENT-FORK:START — Overleaf agent tools.
  ScientOverleafToolkitRegistrationLive,
  // SCIENT-FORK:END
  ScientComputeToolkitRegistrationLive,
  registerScientToolkit(ScientTranscriptionToolkit).pipe(
    Layer.provide(ScientTranscriptionToolkitHandlersLive),
  ),
  registerScientToolkit(ScientPodcastsToolkit).pipe(
    Layer.provide(ScientPodcastsToolkitHandlersLive),
  ),
  ScientThreadsToolkitRegistrationLive,
  // SCIENT-FORK:START — request details for agents studying a site.
  ScientBrowserNetworkToolkitRegistrationLive,
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Google Docs and Sheets tools in the person's browser tab.
  ScientGoogleToolkitRegistrationLive,
  // SCIENT-FORK:END
  layerPreviewToolkit,
  layerOrchestratorToolkit,
  layerThreadToolkit,
  // SCIENT-FORK: sidebar thread section list and mutations.
  layerThreadSectionsToolkit,
  layerWorkflowToolkit,
  layerAttachmentToolkit,
  layerProjectRegistration,
  layerFeedbackToolkit,
  layerEnvironmentToolkit,
  layerThemeToolkit,
  // SCIENT-FORK: agents manage Settings → Custom models.
  layerCustomModelsToolkit,
  layerHomeWidgetToolkit,
  layerPreviewControlsRegistration,
  layerWorktreeToolkitRegistration,
  layerPullRequestsToolkit,
  layerIssuesToolkit,
  layerDeviceToolkit,
  // SCIENT-FORK: WhatsApp agent tools.
  layerWhatsAppToolkit,
  layerHtmlToolkit,
  layerMessageToolkit,
);

const enabledWhenFallbackClient = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "t3-code", version: packageJson.version },
} as const;

const isToolRegistrationEnabled = (
  annotations: Context.Context<never>,
  initializePayload?: (typeof McpSchema.Initialize.payloadSchema)["Type"],
): boolean => {
  const enabledWhen = Context.getOrUndefined(annotations, McpSchema.EnabledWhen);
  if (enabledWhen === undefined) return true;
  if (initializePayload !== undefined) return enabledWhen(initializePayload);
  const fiber = Fiber.getCurrent();
  const client = fiber
    ? Context.getOrUndefined(fiber.context, McpSchema.McpServerClient)
    : undefined;
  return enabledWhen(client?.initializePayload ?? enabledWhenFallbackClient);
};

const layerToolExposure = Layer.effect(
  McpToolExposure.McpToolExposure,
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const resolver = yield* WorkspaceBindingResolver;
    const exposure = McpToolExposure.make(
      () =>
        server.tools.map(({ tool, annotations }) => ({
          name: tool.name,
          // SCIENT-FORK: use the ordinary tool list's copy, including selected schemas.
          description: scientAgentCopy(tool.description ?? ""),
          get inputSchema() {
            return scientAgentToolCopy(tool.inputSchema);
          },
          isEnabled: () => isToolRegistrationEnabled(annotations),
        })),
      () => server.notifications["notifications/tools/list_changed"]({}),
    );
    // SCIENT-FORK:START — proxy search returns schemas, so use the same grants as MCP tools/list.
    return {
      ...exposure,
      search: Effect.fnUntraced(function* (providerSessionId, query, options) {
        const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
        if (Option.isNone(scope)) return { tools: [] };
        const allows = yield* discoverableMcpTools(scope.value).pipe(
          Effect.provideService(WorkspaceBindingResolver, resolver),
        );
        return yield* exposure.search(providerSessionId, query, {
          ...options,
          allows: (name) => allows(name) && !isUnlistedScientTool(name),
        });
      }),
    };
    // SCIENT-FORK:END
  }),
);

const isMcpInternalError = Schema.is(McpSchema.InternalError);

/**
 * agy requires a display-only `toolSummary` on every MCP call and models copy it into the
 * proxied arguments, where the target tool's strict argument check would reject the call.
 */
const withoutUndeclaredToolSummary = (
  args: Record<string, unknown>,
  inputSchema: unknown,
): Record<string, unknown> => {
  if (!("toolSummary" in args)) return args;
  const properties = Predicate.isObject(inputSchema)
    ? (inputSchema as { readonly properties?: unknown }).properties
    : undefined;
  if (Predicate.isObject(properties) && "toolSummary" in properties) return args;
  const { toolSummary: _toolSummary, ...rest } = args;
  return rest;
};

/**
 * Runs a deferred T3 MCP tool by name for ACP harnesses that freeze their tool list
 * per turn. Registered directly on `McpServer` so image results pass through intact.
 */
const registerToolCall = Effect.fn("McpHttpServer.registerToolCall")(function* () {
  const server = yield* McpServer.McpServer;
  const resolver = yield* WorkspaceBindingResolver;
  const annotations = Context.make(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  );
  yield* server.addTool({
    // SCIENT-FORK:START — derive proxy tool annotations from ScientToolFacts.
    tool: applyToolFactsToMcpTool(
      new McpSchema.Tool({
        name: toolCallProxy.name,
        description: Tool.getDescription(toolCallProxy),
        inputSchema: advertisedJsonSchema(toolCallProxy),
        annotations: {
          readOnlyHint: false,
          openWorldHint: false,
        },
      }),
      toolCallProxy,
    ),
    // SCIENT-FORK:END
    annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getOrUndefined(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        if (invocation?.thread === undefined) {
          return Effect.fail(
            new McpSchema.InvalidParams({
              message: "tool_call requires an active Scient thread session.",
            }),
          );
        }
        const record =
          typeof payload === "object" && payload !== null && !Array.isArray(payload)
            ? (payload as Record<string, unknown>)
            : undefined;
        const unknownKeys = record
          ? Object.keys(record).filter(
              (key) => key !== "name" && key !== "arguments" && key !== "toolSummary",
            )
          : [];
        if (unknownKeys.length > 0) {
          return Effect.fail(
            new McpSchema.InvalidParams({
              message: unknownArgumentsMessage(unknownKeys, "name, arguments"),
            }),
          );
        }
        const name = typeof record?.name === "string" ? record.name.trim() : "";
        if (name.length === 0) {
          return Effect.fail(new McpSchema.InvalidParams({ message: "name is required." }));
        }
        if (name === McpToolExposure.TOOL_CALL || name === McpToolExposure.TOOL_SEARCH) {
          return Effect.fail(
            new McpSchema.InvalidParams({ message: `Cannot invoke '${name}' via tool_call.` }),
          );
        }
        const rawArgs = record?.arguments;
        if (
          rawArgs !== undefined &&
          (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))
        ) {
          return Effect.fail(
            new McpSchema.InvalidParams({ message: "arguments must be a JSON object." }),
          );
        }
        const requestContext = Context.getOrUndefined(fiber.context, McpSchema.McpRequestContext);
        const client =
          Context.getOrUndefined(fiber.context, McpSchema.McpServerClient) ??
          McpSchema.McpServerClient.of({
            clientId: 0,
            clientCapabilities: requestContext?.clientCapabilities ?? {},
            clientInfo: requestContext?.clientInfo ?? enabledWhenFallbackClient.clientInfo,
            protocolVersion: enabledWhenFallbackClient.protocolVersion,
            initializePayload: {
              protocolVersion: enabledWhenFallbackClient.protocolVersion,
              capabilities: requestContext?.clientCapabilities ?? {},
              clientInfo: requestContext?.clientInfo ?? enabledWhenFallbackClient.clientInfo,
            },
            getClient: Effect.die("Stateless MCP requests do not expose a client RPC handle."),
          });
        // SCIENT-FORK: the proxy can return argument schemas, which follow discovery grants.
        return discoverableMcpTools(invocation).pipe(
          Effect.provideService(WorkspaceBindingResolver, resolver),
          Effect.flatMap((allows) =>
            allows(name)
              ? server.callTool({
                  name,
                  arguments: withoutUndeclaredToolSummary(
                    (rawArgs as Record<string, unknown> | undefined) ?? {},
                    server.tools.find((candidate) => candidate.tool.name === name)?.tool
                      .inputSchema,
                  ),
                })
              : Effect.fail(new McpSchema.InvalidParams({ message: `Tool '${name}' not found` })),
          ),
          Effect.provideService(McpSchema.McpServerClient, {
            ...client,
            requestMetadata: undefined,
          }),
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.catch(
            (
              error,
            ): Effect.Effect<
              McpSchema.CallToolResult,
              McpSchema.InternalError | McpSchema.InvalidParams
            > => {
              if (isMcpInvalidParams(error) && error.message !== `Tool '${name}' not found`) {
                const entry = server.tools.find(
                  (candidate) =>
                    candidate.tool.name === name &&
                    isToolRegistrationEnabled(candidate.annotations, client.initializePayload),
                );
                if (entry !== undefined) {
                  return Effect.succeed(
                    new McpSchema.CallToolResult({
                      isError: true,
                      content: [
                        {
                          type: "text",
                          text: `${error.message}\nExpected inputSchema: ${encodeJsonText(scientAgentToolCopy(entry.tool.inputSchema))}`,
                        },
                      ],
                    }),
                  );
                }
                return Effect.fail(error);
              }
              return Effect.fail(
                isMcpInternalError(error) || isMcpInvalidParams(error)
                  ? error
                  : new McpSchema.InternalError({ message: error.message }),
              );
            },
          ),
        );
      }),
  });
});

/**
 * A provider session sending `MCP_TOOL_EXPOSURE_HEADER` (`deferred` or `deferred-proxy`)
 * lists only its core set (plus any tools dynamically loaded in `deferred` mode).
 * Calls are never gated, and every other client lists everything except `tool_search`/`tool_call`.
 */
const layerDeferredListing = McpServer.visibility(
  Effect.gen(function* () {
    const exposure = yield* McpToolExposure.McpToolExposure;
    // Untraced: it runs once per tool on every list request.
    return Effect.fnUntraced(function* ({ method, target, headers }: McpServer.MiddlewareOptions) {
      if (method !== "tools/list") return true;
      const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
      const providerSessionId = Option.getOrUndefined(scope)?.thread?.providerSessionId;
      if (
        providerSessionId !== undefined &&
        headers[MCP_DIRECT_TOOLS_HEADER]?.trim() === "1" &&
        !CODEX_DIRECT_ONLY_T3_TOOL_SET.has(target)
      ) {
        return false;
      }
      const mode = parseMcpToolExposureMode(headers[MCP_TOOL_EXPOSURE_HEADER]);
      if (mode === undefined || providerSessionId === undefined) {
        return target !== McpToolExposure.TOOL_SEARCH && target !== McpToolExposure.TOOL_CALL;
      }
      return exposure.isListed(providerSessionId, target, mode);
    });
  }),
  { global: true },
);

/** Outside layerTools: the clients its budget measures never list `tool_search` or `tool_call`. */
export const layerToolSearch = Layer.mergeAll(
  servedToolkitRegistration(ToolSearchToolkit, ToolSearchHandlers.layer),
  Layer.effectDiscard(registerToolCall()),
  layerDeferredListing,
).pipe(Layer.provide(layerToolExposure));

/**
 * A webhook subscription belongs to the outside client's session. Its id is the same for the
 * session's whole life, and a client signs in again rather than refreshing a token, so a new
 * sign-in is a new principal whose subscriptions the old session's end does not touch.
 */
const webhookPrincipal = Effect.serviceOption(McpInvocationContext.McpInvocationContext).pipe(
  Effect.flatMap((scope) => {
    const client = Option.getOrUndefined(scope)?.client;
    return client === undefined
      ? Effect.fail(
          new McpSchema.Forbidden({
            message: "Webhook delivery needs an outside client's sign-in",
          }),
        )
      : Effect.succeed(client.sessionId);
  }),
);

/** Webhooks reach public addresses only, through a client pinned to the address it checked. */
const layerWebhookTransport = Layer.unwrap(
  Effect.gen(function* () {
    const transport = McpWebhookTransport.make(yield* McpWebhookTransport.allowedHosts);
    return Layer.merge(
      Layer.succeed(McpServer.CallbackGuard, {
        allowsPlaintext: transport.allowsPlaintext,
        check: Effect.fn("McpHttpServer.webhookCallbackCheck")(function* (url: URL) {
          return yield* transport
            .check(url)
            .pipe(Effect.mapError((error) => new McpServer.CallbackRejected(error)));
        }),
      }),
      transport.layerClient,
    );
  }).pipe(Effect.orDie),
);

/**
 * Milestones as MCP events (SEP-3415) for outside clients to poll, stream or receive by webhook.
 * Protocol-level, so no thread lists them.
 */
export const layerMilestoneEvents = Layer.effectDiscard(
  Effect.gen(function* () {
    const annotations = Context.make(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);
    const events = yield* MilestoneEvents.make;
    for (const options of events.threads) {
      yield* McpServer.registerEvent({ ...options, annotations });
    }
    // Listed only while Labs → Workflows is on, since no run can reach them otherwise.
    const workflowAnnotations = Context.make(
      McpSchema.EnabledWhen,
      McpInvocationContext.hiddenUnlessWorkflowEvents,
    );
    for (const options of events.workflows) {
      yield* McpServer.registerEvent({ ...options, annotations: workflowAnnotations });
    }
  }),
).pipe(
  Layer.provide(McpServer.layerEventWebhooks({ principal: webhookPrincipal })),
  Layer.provide(layerWebhookTransport),
);

export const layer = layerMcpTransport(
  Layer.mergeAll(layerTools, layerToolSearch, layerMilestoneEvents).pipe(
    Layer.provide(ToolFailures.layer),
  ),
);
