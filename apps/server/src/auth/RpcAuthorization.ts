import {
  CLIENT_GUARDED_RPC_SCOPES,
  clientRpcRequiredScopes,
} from "@t3tools/contracts/clientRpcPermissions";
import type { DeviceListInput } from "@t3tools/contracts/device";
import { containsSecretReference } from "@t3tools/contracts/settingsSecretValue";
import {
  authScopeRequiredResponse,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthDiagnosticsReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type AuthEnvironmentScope,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts/auth";
import { AssetCreateUrlInput } from "@t3tools/contracts/assets";
import {
  ServerSettingsPatch,
  requiredScopesForServerSettingsPatch,
  requiredScopesForProjectMutation,
} from "@t3tools/contracts/settings";
import { ProviderInstanceMutation } from "@t3tools/contracts/providerInstance";
import { ProjectMutation } from "@t3tools/contracts/project";
import { SecretRequestAnswerInput, SecretStorePastedInput } from "@t3tools/contracts/secretRequest";
import { ORCHESTRATION_WS_METHODS } from "@t3tools/contracts/scientOrchestrationRpcMethods";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import { RpcScopeAuthorization, WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import { isProviderSignOutPrompt } from "../orchestration-v2/CommandPolicy.ts";

type WsRpcMethod = RpcGroup.Rpcs<typeof WsRpcGroup>["_tag"];

export const RPC_REQUIRED_SCOPES = {
  ...CLIENT_GUARDED_RPC_SCOPES,
  [ORCHESTRATION_WS_METHODS.getForkOptions]: AuthOrchestrationReadScope,
  [ORCHESTRATION_WS_METHODS.awaitFork]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.getWorkflowScript]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getNativeChildWork]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.getTurnDiff]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.searchThreads]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.searchThread]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.launchThread]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsMutate]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverProbe]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetConfig]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetNpmRelease]: AuthOrchestrationReadScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.serverUpdateProvider]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthStart]: AuthProvidersManageScope,
  [WS_METHODS.providerConsumeResetCredit]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthComplete]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignOut]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewayServers]: AuthOrchestrationReadScope,
  [WS_METHODS.mcpServerIcons]: AuthOrchestrationReadScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.threadMcpStatusSubscribe]: AuthOrchestrationReadScope,
  // SCIENT-FORK: an Antigravity plugin sign-in takes the same grant as an MCP sign-in.
  [WS_METHODS.pluginSignInOpen]: AuthProvidersManageScope,
  [WS_METHODS.chatGptReconnectProfile]: AuthProvidersManageScope,
  [WS_METHODS.chatGptImportProfile]: AuthProvidersManageScope,
  [WS_METHODS.chatGptHandoffSubscribe]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthRespond]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthCancel]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthLogout]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthSubscribe]: AuthProvidersManageScope,
  [WS_METHODS.providerInstallStart]: AuthProvidersManageScope,
  [WS_METHODS.providerInstallCancel]: AuthProvidersManageScope,

  [WS_METHODS.serverStartProviderConnection]: AuthProvidersManageScope,
  [WS_METHODS.serverCancelProviderConnection]: AuthProvidersManageScope,
  // SCIENT-FORK:START — claiming a sign-in page needs the scope that starts the sign-in.
  [WS_METHODS.serverClaimProviderSignInPage]: AuthProvidersManageScope,
  // SCIENT-FORK:END
  [WS_METHODS.serverSubmitProviderAuthorizationCode]: AuthProvidersManageScope,
  [WS_METHODS.serverDisconnectProvider]: AuthProvidersManageScope,
  [WS_METHODS.serverPlanProviderRuntime]: AuthProvidersManageScope,
  [WS_METHODS.serverStartProviderRuntime]: AuthProvidersManageScope,
  [WS_METHODS.serverCancelProviderRuntime]: AuthProvidersManageScope,
  [WS_METHODS.serverObserveProviderRuntimePick]: AuthOrchestrationReadScope,
  [WS_METHODS.providerInstallSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.providerInstallRemove]: AuthProvidersManageScope,
  [WS_METHODS.serverUpdateServer]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverUpdateServerWithProgress]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCommitDesktopUpdate]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverUpsertKeybinding]: AuthSettingsWriteScope,
  [WS_METHODS.serverRemoveKeybinding]: AuthSettingsWriteScope,
  [WS_METHODS.serverGetStorageCleanupReport]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetDatabaseStorage]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetSettings]: AuthOrchestrationReadScope,
  [WS_METHODS.toolsList]: AuthOrchestrationReadScope,
  // Other agents' configs can name private URLs and commands; only someone who manages agents sees them.
  [WS_METHODS.toolsAgentMcpServers]: AuthProvidersManageScope,
  [WS_METHODS.peerLinksList]: AuthAccessReadScope,
  // Names only, so a client that reads threads can open a linked environment's.
  [WS_METHODS.peerLinksNames]: AuthOrchestrationReadScope,
  // A linked environment's thread is read as this one's own are.
  [WS_METHODS.peerLinksSubscribeThread]: AuthOrchestrationReadScope,
  [WS_METHODS.peerLinksThreadHistoryPage]: AuthOrchestrationReadScope,
  [WS_METHODS.peerLinksThreadItem]: AuthOrchestrationReadScope,
  // Moving a thread drives the linked environment through this one's link.
  [WS_METHODS.threadHandoffOptions]: AuthOrchestrationReadScope,
  [WS_METHODS.threadHandoffStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffAdopt]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverUpdateSettings]: AuthSettingsWriteScope,

  [WS_METHODS.serverSaveCustomModel]: AuthSettingsWriteScope,
  [WS_METHODS.serverRemoveCustomModel]: AuthSettingsWriteScope,
  [WS_METHODS.serverTestCustomModel]: AuthSettingsWriteScope,
  [WS_METHODS.skillsList]: AuthOrchestrationReadScope,
  [WS_METHODS.skillsReadDocument]: AuthOrchestrationReadScope,
  // SCIENT-FORK:START — external skill documents require read access.
  [WS_METHODS.providerSkillsReadDocument]: AuthOrchestrationReadScope,
  // SCIENT-FORK:END
  [WS_METHODS.skillsSetProjectPreference]: AuthSettingsWriteScope,
  [WS_METHODS.skillsSetUserActivation]: AuthSettingsWriteScope,
  [WS_METHODS.providerSkillsSetEnabled]: AuthSettingsWriteScope,
  // SCIENT-FORK:START — Scient Accounts: declare read and settings-write permissions.
  [WS_METHODS.accountsSnapshot]: AuthOrchestrationReadScope,
  [WS_METHODS.accountsExternalIdentities]: AuthOrchestrationReadScope,
  [WS_METHODS.accountsSubscribeChanges]: AuthOrchestrationReadScope,
  [WS_METHODS.accountsSave]: AuthSettingsWriteScope,
  [WS_METHODS.accountsRemove]: AuthSettingsWriteScope,
  [WS_METHODS.accountsTest]: AuthSettingsWriteScope,
  [WS_METHODS.accountsCheck]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSignInSeen]: AuthSettingsWriteScope,
  [WS_METHODS.accountsGoogleSessionsSeen]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSessionEnded]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSetCodeSources]: AuthSettingsWriteScope,
  [WS_METHODS.accountsCheckCodeSources]: AuthSettingsWriteScope,
  [WS_METHODS.accountsUndoPassword]: AuthSettingsWriteScope,
  [WS_METHODS.accountsLinkKey]: AuthSettingsWriteScope,
  [WS_METHODS.accountsPaperForSource]: AuthSettingsWriteScope,
  [WS_METHODS.accountsPapersRequest]: AuthSettingsWriteScope,
  [WS_METHODS.accountsPapersContinue]: AuthSettingsWriteScope,
  [WS_METHODS.accountsPapersList]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSignInAsPerson]: AuthSettingsWriteScope,
  [WS_METHODS.accountsPageKeep]: AuthSettingsWriteScope,
  [WS_METHODS.accountsPending]: AuthSettingsWriteScope,
  [WS_METHODS.accountsUniversitySignIn]: AuthSettingsWriteScope,
  [WS_METHODS.accountsUniversityBrowse]: AuthSettingsWriteScope,
  [WS_METHODS.accountsUniversitySignOut]: AuthSettingsWriteScope,
  [WS_METHODS.accountsUniversitySearch]: AuthSettingsWriteScope,
  [WS_METHODS.accountsPlainKeys]: AuthSettingsWriteScope,
  [WS_METHODS.accountsKeepPlainKey]: AuthSettingsWriteScope,
  [WS_METHODS.accountsUnlinkKey]: AuthSettingsWriteScope,
  [WS_METHODS.accountsRestoreKeptKeys]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSetControls]: AuthSettingsWriteScope,
  [WS_METHODS.accountsMoveVaultToKeychain]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSetAgentAccess]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSetRenewAutomatically]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSort]: AuthSettingsWriteScope,
  [WS_METHODS.accountsPinTask]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSaveTask]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfileUpdate]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfileRemove]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfilesStoreDone]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfilesClaim]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfilesUndo]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfilesOperate]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfilesReport]: AuthSettingsWriteScope,
  [WS_METHODS.accountsHandoffCancel]: AuthSettingsWriteScope,
  [WS_METHODS.accountsHandoffUseSaved]: AuthSettingsWriteScope,
  [WS_METHODS.accountsHandoffShow]: AuthSettingsWriteScope,
  [WS_METHODS.accountsApprovalRespond]: AuthSettingsWriteScope,
  [WS_METHODS.accountsActivity]: AuthOrchestrationReadScope,
  [WS_METHODS.accountsKeychainCandidates]: AuthSettingsWriteScope,
  [WS_METHODS.accountsPasswordStore]: AuthSettingsWriteScope,
  [WS_METHODS.accountsOnePasswordConnect]: AuthSettingsWriteScope,
  [WS_METHODS.accountsOnePasswordDisconnect]: AuthSettingsWriteScope,
  [WS_METHODS.accountsImportPasswords]: AuthSettingsWriteScope,
  [WS_METHODS.accountsFillValues]: AuthSettingsWriteScope,
  [WS_METHODS.accountsRememberHujiId]: AuthSettingsWriteScope,
  [WS_METHODS.accountsDetails]: AuthSettingsWriteScope,
  [WS_METHODS.accountsReveal]: AuthSettingsWriteScope,
  [WS_METHODS.accountsUsePassword]: AuthSettingsWriteScope,
  [WS_METHODS.accountsRemovePasswordVersion]: AuthSettingsWriteScope,
  [WS_METHODS.accountsRestorePasswordVersion]: AuthSettingsWriteScope,
  [WS_METHODS.accountsNeverAsk]: AuthSettingsWriteScope,
  [WS_METHODS.accountsMatchSignIn]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfileChoose]: AuthSettingsWriteScope,
  [WS_METHODS.accountsMainFilled]: AuthSettingsWriteScope,
  [WS_METHODS.accountsMainBackfilled]: AuthSettingsWriteScope,
  [WS_METHODS.accountsMainFolded]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfileRetire]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSessionsSeen]: AuthSettingsWriteScope,
  [WS_METHODS.accountsKeepTyped]: AuthSettingsWriteScope,
  [WS_METHODS.accountsTabCode]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSessionsQualify]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSessionsReceive]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSessionsApplied]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSessionsWithdraw]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSessionsSignOutLocal]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfileSendLog]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfileResend]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfileSignedOut]: AuthSettingsWriteScope,
  [WS_METHODS.accountsMainWithdrawn]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfileShared]: AuthSettingsWriteScope,
  [WS_METHODS.accountsProfilesUnshared]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSessionsBind]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSessionsForget]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSenderKey]: AuthSettingsWriteScope,
  [WS_METHODS.accountsKeepSenderKey]: AuthSettingsWriteScope,
  [WS_METHODS.accountsSessionsList]: AuthOrchestrationReadScope,
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Scient extensions: reads observe, every change is a settings write.
  [WS_METHODS.extensionsList]: AuthOrchestrationReadScope,
  [WS_METHODS.extensionsSubscribeChanges]: AuthOrchestrationReadScope,
  [WS_METHODS.extensionsDiscoverSearch]: AuthOrchestrationReadScope,
  [WS_METHODS.extensionsDiscoverCatalog]: AuthOrchestrationReadScope,
  [WS_METHODS.extensionsBrandIcon]: AuthOrchestrationReadScope,
  [WS_METHODS.extensionsProviderStoreSearch]: AuthOrchestrationReadScope,
  // SCIENT-FORK:START — plugin keys obey destination environment permissions.
  [WS_METHODS.extensionsPluginKeys]: AuthOrchestrationReadScope,
  [WS_METHODS.extensionsPluginKeyBind]: AuthSettingsWriteScope,
  [WS_METHODS.extensionsPluginKeyUnbind]: AuthSettingsWriteScope,
  // SCIENT-FORK:END
  [WS_METHODS.extensionsPluginContents]: AuthOrchestrationReadScope,
  [WS_METHODS.extensionsSkillDocument]: AuthOrchestrationReadScope,
  [WS_METHODS.extensionsProviderStoreEntry]: AuthOrchestrationReadScope,
  [WS_METHODS.extensionsDiscoverEntry]: AuthOrchestrationReadScope,
  [WS_METHODS.extensionsDeliveryReceipt]: AuthOrchestrationReadScope,
  [WS_METHODS.extensionsConnectorAdd]: AuthSettingsWriteScope,
  [WS_METHODS.extensionsConnectorStartSignIn]: AuthSettingsWriteScope,
  [WS_METHODS.extensionsConnectorUpdate]: AuthSettingsWriteScope,
  [WS_METHODS.extensionsConnectorRemove]: AuthSettingsWriteScope,
  [WS_METHODS.extensionsConnectorTest]: AuthSettingsWriteScope,
  [WS_METHODS.extensionsConnectorInspectLocal]: AuthSettingsWriteScope,
  [WS_METHODS.extensionsConnectorImportable]: AuthSettingsWriteScope,
  [WS_METHODS.extensionsSettingsServerMove]: AuthProvidersManageScope,
  [WS_METHODS.extensionsPluginInstall]: AuthSettingsWriteScope,
  [WS_METHODS.extensionsPluginRemove]: AuthSettingsWriteScope,
  [WS_METHODS.extensionsPluginSetEnabled]: AuthSettingsWriteScope,
  [WS_METHODS.providerPluginsAct]: AuthSettingsWriteScope,
  // SCIENT-FORK:END

  [WS_METHODS.serverSearchAcpRegistry]: AuthOrchestrationReadScope,
  [WS_METHODS.serverPrepareAcpRegistryAgent]: AuthProvidersManageScope,
  [WS_METHODS.serverUninstallAcpRegistryManagedBinary]: AuthProvidersManageScope,
  [WS_METHODS.serverAcceptAcpRegistryUrlAuth]: AuthProvidersManageScope,
  [WS_METHODS.serverListAcpRegistrySessions]: AuthOrchestrationReadScope,
  [WS_METHODS.serverImportAcpRegistrySession]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverDeleteAcpRegistrySession]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverListAcpRegistryProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetProviderRuntimeModeLimits]: AuthOrchestrationReadScope,
  [WS_METHODS.serverSetAcpRegistryProvider]: AuthProvidersManageScope,
  [WS_METHODS.serverDisableAcpRegistryProvider]: AuthProvidersManageScope,
  [WS_METHODS.serverLogoutAcpRegistry]: AuthProvidersManageScope,
  [WS_METHODS.serverDiscoverSourceControl]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetTraceDiagnostics]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverGetProcessDiagnostics]: AuthDiagnosticsReadScope,
  // Thread load balancing reads host load, so it needs thread scope rather than diagnostics scope.
  [WS_METHODS.serverGetHostResources]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetProcessResourceHistory]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverGetResourceTelemetryHistory]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverRetryResourceTelemetry]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverGetUsageSummary]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverRefreshUsageRates]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverGetWrappedHistory]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverSignalProcess]: AuthEnvironmentMaintainScope,
  [WS_METHODS.voiceManageWords]: AuthSettingsWriteScope,
  [WS_METHODS.voiceReadWords]: AuthOrchestrationOperateScope,
  [WS_METHODS.voiceCorrectTranscript]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverReportClientActivity]: AuthOrchestrationReadScope,
  [WS_METHODS.serverReportClientError]: AuthOrchestrationReadScope,
  [WS_METHODS.scheduledTasksSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.homeWidgetsSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsCounts]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsGet]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsAbout]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsGetDefinition]: AuthFilesystemReadScope,
  [WS_METHODS.secretsAnswerRequest]: AuthOrchestrationOperateScope,
  [WS_METHODS.secretsStorePasted]: AuthOrchestrationOperateScope,
  [WS_METHODS.agentFeedbackAnswerRequest]: AuthOrchestrationOperateScope,
  // Delivery logs hold request bodies, so they need the same scope as the URL.
  [WS_METHODS.scheduledTasksListWebhookDeliveries]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksGetWebhookDelivery]: AuthOrchestrationOperateScope,
  [WS_METHODS.cloudGetRelayClientStatus]: AuthRelayReadScope,
  [WS_METHODS.cloudInstallRelayClient]: AuthRelayWriteScope,
  // SCIENT-FORK:START — Scient Connect on the desktop's own computer (authorize also requires
  // the desktop's own session, checked by its handler).
  [WS_METHODS.scientConnectStatus]: AuthRelayReadScope,
  [WS_METHODS.scientConnectAuthorize]: AuthRelayWriteScope,
  [WS_METHODS.scientConnectTurnOff]: AuthRelayWriteScope,
  // SCIENT-FORK:END
  [WS_METHODS.pullRequestsList]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsListStats]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsFilterOptions]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsSummary]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRouting]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRoutingIdentity]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsStack]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsLinkedThreads]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsDetail]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesList]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesSummaries]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesDetail]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesComments]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesTemplates]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesCandidates]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesLinkedThreads]: AuthOrchestrationReadScope,
  [WS_METHODS.guestShareList]: AuthOrchestrationReadScope,
  [WS_METHODS.issueTrackersList]: AuthOrchestrationReadScope,
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  [WS_METHODS.pullRequestsPreview]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsChecks]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsActivity]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsArtifacts]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsReviewGuide]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsThreadComments]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsDiffFileContents]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsFilesViewed]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsChangeBreakdown]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsInvalidate]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsReportState]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsSubscribeRefreshes]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsReviewerCandidates]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsLabelCandidates]: AuthOrchestrationReadScope,
  [WS_METHODS.sourceControlLookupRepository]: AuthOrchestrationReadScope,
  [WS_METHODS.sourceControlPublishHost]: AuthOrchestrationReadScope,
  [WS_METHODS.sourceControlAppAccess]: AuthOrchestrationReadScope,
  [WS_METHODS.sourceControlStarred]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeProjectClones]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsListEntries]: AuthFilesystemReadScope,
  [WS_METHODS.projectsListIgnoredFiles]: AuthFilesystemReadScope,
  [WS_METHODS.projectsReadFile]: AuthFilesystemReadScope,
  [WS_METHODS.projectsSearchContents]: AuthFilesystemReadScope,
  [WS_METHODS.projectsSearchEntries]: AuthFilesystemReadScope,
  [WS_METHODS.projectsWriteFile]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsWriteFileBatch]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsSubscribePodcastJobs]: AuthFilesystemReadScope,
  [WS_METHODS.projectsPodcastText]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsPodcastJob]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsEnsureScratch]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateNew]: AuthOrchestrationOperateScope,
  [WS_METHODS.shellOpenInEditor]: AuthOrchestrationOperateScope,
  [WS_METHODS.filesystemBrowse]: AuthFilesystemReadScope,
  [WS_METHODS.workspaceListFolders]: AuthFilesystemReadScope,
  // The command text comes out of a file in the project folder.
  [WS_METHODS.workspaceLayoutCommands]: AuthFilesystemReadScope,
  [WS_METHODS.workspaceScanFolders]: AuthFilesystemReadScope,
  [WS_METHODS.workspaceTaskFolder]: AuthFilesystemReadScope,
  [WS_METHODS.projectsListDirectory]: AuthFilesystemReadScope,
  [WS_METHODS.projectsRenameFile]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsDeleteFile]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsListFileVersions]: AuthFilesystemReadScope,
  [WS_METHODS.projectsDiscardFileVersion]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsResolveFileMutation]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsSubscribeFileChanges]: AuthFilesystemReadScope,
  [WS_METHODS.filesystemPrepareFileOpen]: AuthFilesystemReadScope,
  [WS_METHODS.filesystemResolveFileLink]: AuthFilesystemReadScope,
  [WS_METHODS.filesystemSubscribeFileChanges]: AuthFilesystemReadScope,
  [WS_METHODS.analysisInspectRuntimes]: AuthOrchestrationReadScope,
  [WS_METHODS.analysisStartRun]: AuthOrchestrationOperateScope,
  [WS_METHODS.analysisCancelRun]: AuthOrchestrationOperateScope,
  [WS_METHODS.analysisListRuns]: AuthOrchestrationReadScope,
  [WS_METHODS.analysisGetRun]: AuthOrchestrationReadScope,
  [WS_METHODS.analysisStorageSummary]: AuthOrchestrationReadScope,
  [WS_METHODS.analysisCleanupRun]: AuthOrchestrationOperateScope,
  [WS_METHODS.analysisCleanupProject]: AuthOrchestrationOperateScope,
  [WS_METHODS.analysisPromoteRun]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeInspectRuntimes]: AuthOrchestrationReadScope,
  [WS_METHODS.computeRuntimeInventory]: AuthOrchestrationReadScope,
  [WS_METHODS.computeVerifyRuntime]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeManagedRuntimeStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.computeManageRuntime]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeCancelManagedRuntime]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeAddPythonLibrary]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeStartSession]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeListSessions]: AuthOrchestrationReadScope,
  [WS_METHODS.computeGetSession]: AuthOrchestrationReadScope,
  [WS_METHODS.computeRestartSession]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeStopSession]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeSubmitExecution]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeCancelExecution]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeInterruptSession]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeListExecutions]: AuthOrchestrationReadScope,
  // SCIENT-FORK:START — authorize project Compute history reads on the destination.
  [WS_METHODS.computeRunHistory]: AuthOrchestrationReadScope,
  // SCIENT-FORK:END
  [WS_METHODS.computeListOutputs]: AuthOrchestrationReadScope,
  [WS_METHODS.computeInspectVariables]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeReadTable]: AuthOrchestrationOperateScope,
  [WS_METHODS.dataReadFileTable]: AuthFilesystemReadScope,
  // SCIENT-FORK:START — authorize data profiles and view reads on the destination.
  [WS_METHODS.dataProfileFile]: AuthFilesystemReadScope,
  [WS_METHODS.dataViewRevision]: AuthFilesystemReadScope,
  [WS_METHODS.dataReadView]: AuthFilesystemReadScope,
  [WS_METHODS.dataProfileView]: AuthFilesystemReadScope,
  [WS_METHODS.dataProfileVariable]: AuthOrchestrationOperateScope,
  // SCIENT-FORK:END
  [WS_METHODS.computeSaveOutput]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeSaveConsoleNotebook]: AuthOrchestrationOperateScope,
  // SCIENT-FORK:START — linked results keep read, execution, and file-write permissions distinct.
  [WS_METHODS.computeResultsResolve]: AuthOrchestrationReadScope,
  [WS_METHODS.computeResultsList]: AuthOrchestrationReadScope,
  [WS_METHODS.computeResultsSetup]: AuthOrchestrationReadScope,
  [WS_METHODS.computeResultsHistory]: AuthOrchestrationReadScope,
  [WS_METHODS.computeResultsCompare]: AuthOrchestrationReadScope,
  [WS_METHODS.computeResultsPreview]: AuthOrchestrationReadScope,
  [WS_METHODS.computeResultsPublication]: AuthOrchestrationReadScope,
  [WS_METHODS.computeResultsAttemptOutput]: AuthOrchestrationReadScope,
  [WS_METHODS.computeResultsPlaceFigure]: AuthFilesystemWriteScope,
  [WS_METHODS.computeResultsRerun]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeResultsPlaceLatex]: AuthFilesystemWriteScope,
  [WS_METHODS.computeResultsPlacements]: AuthOrchestrationReadScope,
  [WS_METHODS.computeResultsUpdateFiles]: AuthFilesystemWriteScope,
  [WS_METHODS.computeResultsUndoUpdate]: AuthFilesystemWriteScope,
  // SCIENT-FORK:END
  // SCIENT-FORK:START — register result package operations.
  [WS_METHODS.computeResultsHandoffChoices]: AuthOrchestrationReadScope,
  [WS_METHODS.computeResultsExport]: AuthFilesystemWriteScope,
  [WS_METHODS.computeResultsExportProgress]: AuthFilesystemWriteScope,
  [WS_METHODS.computeResultsVerify]: AuthOrchestrationOperateScope,
  [WS_METHODS.computeResultsCancelVerification]: AuthOrchestrationOperateScope,
  // SCIENT-FORK:END
  [WS_METHODS.computeSubmitCells]: AuthOrchestrationOperateScope,
  [WS_METHODS.notebookRead]: AuthFilesystemReadScope,
  [WS_METHODS.notebookReadOutput]: AuthFilesystemReadScope,
  [WS_METHODS.notebookEdit]: AuthFilesystemWriteScope,
  [WS_METHODS.notebookRecordRun]: AuthFilesystemWriteScope,
  [WS_METHODS.officeSend]: AuthFilesystemWriteScope,
  [WS_METHODS.subscribeOfficeDocument]: AuthFilesystemReadScope,
  // SCIENT-FORK:START — fresh notebooks submit work and read its status.
  [WS_METHODS.notebookFreshStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.notebookFreshStatus]: AuthFilesystemReadScope,
  [WS_METHODS.subscribeNotebookFreshRun]: AuthFilesystemReadScope,
  [WS_METHODS.notebookFreshStop]: AuthOrchestrationOperateScope,
  // SCIENT-FORK:END
  [WS_METHODS.filesystemGetMetadata]: AuthFilesystemReadScope,
  [WS_METHODS.agentSessionsScan]: AuthOrchestrationReadScope,
  [WS_METHODS.agentSessionsImport]: AuthOrchestrationOperateScope,
  [WS_METHODS.assetsCreateUrl]: AuthOrchestrationReadScope,
  [WS_METHODS.documentsExportServerBrowserPdf]: AuthPreviewOperateScope,
  [WS_METHODS.documentsNavigateServerBrowser]: AuthPreviewOperateScope,
  [WS_METHODS.documentsPublishBrowserPdfExport]: AuthOrchestrationOperateScope,
  [WS_METHODS.documentsPrepareMarkdownPdf]: AuthOrchestrationOperateScope,
  [WS_METHODS.documentsPublishDocumentPdf]: AuthOrchestrationOperateScope,
  [WS_METHODS.documentsPrepareConversationPdf]: AuthOrchestrationOperateScope,
  [WS_METHODS.documentsReleaseDocumentPdf]: AuthOrchestrationOperateScope,

  [WS_METHODS.assetsPersistChatAttachments]: AuthOrchestrationOperateScope,
  [WS_METHODS.attachmentsCreateUploadUrl]: AuthOrchestrationOperateScope,
  [WS_METHODS.attachmentsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerUploadFeedback]: AuthOrchestrationOperateScope,
  [WS_METHODS.mcpAppsCallTool]: AuthOrchestrationOperateScope,
  [WS_METHODS.mcpAppsToolInfo]: AuthOrchestrationReadScope,
  [WS_METHODS.mcpAppsReadResource]: AuthOrchestrationReadScope,
  [WS_METHODS.mcpAppsUpdateModelContext]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeVcsStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeVcsBranch]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsRefreshBranch]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeWorktreeSetup]: AuthOrchestrationReadScope,
  [WS_METHODS.worktreeSetupCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeResourceTelemetry]: AuthDiagnosticsReadScope,
  [WS_METHODS.documentsHostConnect]: AuthOrchestrationOperateScope,
  [WS_METHODS.documentsHostRespond]: AuthOrchestrationOperateScope,
  // SCIENT-FORK:START — a window answers editor flushes only if it can save files.
  [WS_METHODS.editorsFlushConnect]: AuthFilesystemWriteScope,
  [WS_METHODS.editorsFlushResolve]: AuthFilesystemWriteScope,
  [WS_METHODS.editorsFlushRespond]: AuthFilesystemWriteScope,
  [WS_METHODS.editorsFlushLeave]: AuthFilesystemWriteScope,
  // SCIENT-FORK:END
  // SCIENT-FORK:START — reading who has a thread room open.
  [WS_METHODS.threadRoomPresence]: AuthOrchestrationReadScope,
  // SCIENT-FORK:END
  // SCIENT-FORK:START — a voice call drives the thread's agent like a sent message.
  [WS_METHODS.liveVoiceCall]: AuthOrchestrationOperateScope,
  [WS_METHODS.liveVoiceMute]: AuthOrchestrationOperateScope,
  // SCIENT-FORK:END
  // SCIENT-FORK:START — ChatGPT dictation runs the agent with its sign-in, like transcript correction.
  [WS_METHODS.voiceDictate]: AuthOrchestrationOperateScope,
  [WS_METHODS.voiceCloudChoices]: AuthSettingsWriteScope,
  [WS_METHODS.voiceSavedKeys]: AuthAccessWriteScope,
  [WS_METHODS.voiceConfigureCloud]: AuthSettingsWriteScope,
  [WS_METHODS.voiceNarrate]: AuthSettingsWriteScope,
  [WS_METHODS.voiceChooseCloud]: AuthSettingsWriteScope,
  [WS_METHODS.voiceDictationWait]: AuthOrchestrationOperateScope,
  [WS_METHODS.voiceDictateWithChatGpt]: AuthOrchestrationOperateScope,
  // SCIENT-FORK:END
  // SCIENT-FORK:START — the Files panel's moves, copies, new folders and Trash write files.
  [WS_METHODS.projectsChangeEntries]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsOpenWithApps]: AuthFilesystemReadScope,
  // Opening runs another app on the server's computer, as shell.openInEditor does.
  [WS_METHODS.projectsOpenWith]: AuthOrchestrationOperateScope,
  // SCIENT-FORK:END
  [WS_METHODS.subscribeComputeSessions]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeComputeActiveWork]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeAnalysisRuns]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeDocumentBindingChanges]: AuthFilesystemReadScope,
  [WS_METHODS.vcsRefreshStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.gitResolvePullRequest]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsListRefs]: AuthOrchestrationReadScope,
  [WS_METHODS.reviewGetBranchCommits]: AuthFilesystemReadScope,
  [WS_METHODS.reviewGetDiffPreview]: AuthFilesystemReadScope,
  [WS_METHODS.reviewGetDiffFileContents]: AuthFilesystemReadScope,
  [WS_METHODS.terminalOpen]: AuthTerminalOperateScope,
  [WS_METHODS.terminalAttach]: AuthTerminalOperateScope,
  [WS_METHODS.terminalObserve]: AuthTerminalReadScope,
  [WS_METHODS.terminalWrite]: AuthTerminalOperateScope,
  [WS_METHODS.terminalResize]: AuthTerminalOperateScope,
  [WS_METHODS.terminalClear]: AuthTerminalOperateScope,
  [WS_METHODS.terminalClose]: AuthTerminalOperateScope,
  [WS_METHODS.subscribeTerminalMetadata]: AuthTerminalReadScope,
  [WS_METHODS.previewOpen]: AuthPreviewOperateScope,
  [WS_METHODS.previewResize]: AuthPreviewOperateScope,
  [WS_METHODS.previewAdjust]: AuthPreviewOperateScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  [WS_METHODS.previewList]: AuthOrchestrationReadScope,
  [WS_METHODS.previewClearProfile]: AuthPreviewOperateScope,
  [WS_METHODS.previewReportProfiles]: AuthPreviewOperateScope,
  [WS_METHODS.previewReportStatus]: AuthPreviewOperateScope,
  // SCIENT-FORK:START — Scient Browser: history.
  [WS_METHODS.browserHistoryList]: AuthPreviewOperateScope,
  [WS_METHODS.browserHistoryRemove]: AuthPreviewOperateScope,
  [WS_METHODS.browserHistoryClear]: AuthPreviewOperateScope,
  [WS_METHODS.browserHistorySuggest]: AuthPreviewOperateScope,
  [WS_METHODS.browserSearchSuggest]: AuthPreviewOperateScope,
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Scient WhatsApp: the status carries the live QR code, which links
  // whichever phone scans it to this server, so reading it needs the same grant as linking.
  [WS_METHODS.whatsappStatus]: AuthSettingsWriteScope,
  [WS_METHODS.whatsappSubscribeStatus]: AuthSettingsWriteScope,
  [WS_METHODS.whatsappStartLink]: AuthSettingsWriteScope,
  [WS_METHODS.whatsappCancelLink]: AuthSettingsWriteScope,
  [WS_METHODS.whatsappTalk]: AuthSettingsWriteScope,
  [WS_METHODS.whatsappUnlink]: AuthSettingsWriteScope,
  // SCIENT-FORK:END
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.subscribePreviewEvents]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeHtmlPreviewTheme]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeDiscoveredLocalServers]: AuthOrchestrationReadScope,
  [WS_METHODS.deviceConfigure]: AuthSettingsWriteScope,
  [WS_METHODS.deviceTestHost]: AuthSettingsWriteScope,
  [WS_METHODS.deviceEasAccount]: AuthSettingsWriteScope,
  [WS_METHODS.deviceSimlockIdentity]: AuthSettingsWriteScope,
  [WS_METHODS.deviceList]: AuthOrchestrationReadScope,
  [WS_METHODS.deviceOpen]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceClose]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceShutdown]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceDetail]: AuthOrchestrationReadScope,
  [WS_METHODS.deviceAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeDeviceState]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeServerConfig]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeServerLifecycle]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeAuthAccess]: AuthAccessReadScope,
} as const satisfies Readonly<Record<WsRpcMethod, AuthEnvironmentScope>>;

export function requiredScopeForRpcMethod(method: string): AuthEnvironmentScope {
  if (!Object.hasOwn(RPC_REQUIRED_SCOPES, method)) {
    throw new Error(`RPC method ${method} has no declared authorization scope.`);
  }
  const requiredScope = RPC_REQUIRED_SCOPES[method as WsRpcMethod];
  if (requiredScope === undefined) {
    throw new Error(`RPC method ${method} has no declared authorization scope.`);
  }
  return requiredScope;
}

export const rpcAuthorizationError = (requiredScope: AuthEnvironmentScope) =>
  new EnvironmentAuthorizationError({
    message: `The authenticated token is missing required scope: ${requiredScope}.`,
    ...authScopeRequiredResponse(requiredScope),
  });

const SettingsUpdate = Schema.Struct({
  patch: ServerSettingsPatch,
  providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
});
// Middleware receives the payload already decoded, so it is checked against the decoded shape.
const decodeSettingsUpdate = Schema.decodeUnknownSync(Schema.toType(SettingsUpdate));

const requiredScopesForSettingsUpdate = (payload: unknown) => {
  const input = decodeSettingsUpdate(payload);
  const scopes = requiredScopesForServerSettingsPatch(input.patch);
  if (input.providerInstanceMutation === undefined) return scopes;
  return Object.values(input.patch).every((value) => value === undefined)
    ? [AuthProvidersManageScope]
    : [...new Set([...scopes, AuthProvidersManageScope])];
};

const decodeProjectMutation = Schema.decodeUnknownSync(ProjectMutation);
const decodeAssetCreateUrlInput = Schema.decodeUnknownSync(AssetCreateUrlInput);
const decodeSecretRequestAnswer = Schema.decodeUnknownSync(SecretRequestAnswerInput);
const decodeSecretStorePasted = Schema.decodeUnknownSync(SecretStorePastedInput);

/**
 * A queued edit that omits `attachments` keeps the queued ones, which a payload cannot show;
 * ThreadMessageIntake.dispatchCommand decides that case.
 */
const sendsProviderSignOutPrompt = (method: string, payload: unknown): boolean => {
  if (method === ORCHESTRATION_V2_WS_METHODS.launchThread) {
    const message = (payload as OrchestrationV2ThreadLaunchInput).initialMessage;
    return message !== undefined && isProviderSignOutPrompt(message);
  }
  if (method !== ORCHESTRATION_V2_WS_METHODS.dispatchCommand) return false;
  const command = payload as OrchestrationV2Command;
  switch (command.type) {
    case "message.dispatch":
      return isProviderSignOutPrompt(command);
    case "queued-run.edit":
      return (
        command.attachments !== undefined &&
        isProviderSignOutPrompt({ text: command.text, attachments: command.attachments })
      );
    case "delegated_task.request":
      return isProviderSignOutPrompt({ text: command.task, attachments: [] });
    default:
      return false;
  }
};

const requiredScopesForRpcCall = (
  method: string,
  payload: unknown,
): ReadonlyArray<AuthEnvironmentScope> => {
  if (method === WS_METHODS.documentsExportServerBrowserPdf) {
    return [AuthPreviewOperateScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.serverRetryResourceTelemetry) {
    return [AuthEnvironmentMaintainScope, AuthDiagnosticsReadScope];
  }
  if (method === WS_METHODS.serverGetWrappedHistory) {
    return [AuthDiagnosticsReadScope, AuthOrchestrationReadScope];
  }
  if (method === WS_METHODS.assetsCreateUrl) {
    const { resource } = decodeAssetCreateUrlInput(payload);
    return [
      resource._tag === "workspace-file" ||
      resource._tag === "media-file" ||
      resource._tag === "draft-workspace-file" ||
      (resource._tag === "native-app-icon" && resource.app._tag === "app-path")
        ? AuthFilesystemReadScope
        : AuthOrchestrationReadScope,
    ];
  }
  // SCIENT-FORK: adds a connector and turns off the settings server it replaces.
  if (method === WS_METHODS.extensionsSettingsServerMove) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  if (method === WS_METHODS.voiceConfigureCloud) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  if (method === WS_METHODS.serverUpdateSettings) return requiredScopesForSettingsUpdate(payload);
  // These send the credential they are given to a URL the caller names, as a saved setting would.
  if (
    (method === WS_METHODS.deviceSimlockIdentity ||
      method === WS_METHODS.deviceEasAccount ||
      method === WS_METHODS.serverListTextGeneratorModels) &&
    containsSecretReference(payload)
  ) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  // A reference answer has the server read a secret the caller names, as a saved reference does.
  // Typed values can use any field names, so the answer's type decides, not its shape.
  if (
    method === WS_METHODS.secretsAnswerRequest &&
    decodeSecretRequestAnswer(payload).answer.type === "reference"
  ) {
    return [AuthOrchestrationOperateScope, AuthProvidersManageScope];
  }
  if (method === WS_METHODS.secretsStorePasted && "reference" in decodeSecretStorePasted(payload)) {
    return [AuthOrchestrationOperateScope, AuthProvidersManageScope];
  }
  if (method === WS_METHODS.projectsMutate) {
    return requiredScopesForProjectMutation(decodeProjectMutation(payload));
  }
  const guarded = clientRpcRequiredScopes(method, payload);
  const scopes = guarded.length > 0 ? guarded : [requiredScopeForRpcMethod(method)];
  return sendsProviderSignOutPrompt(method, payload)
    ? [...scopes, AuthProvidersManageScope]
    : scopes;
};

/**
 * `onAuthorized` runs once after an authorized request succeeds; for a stream
 * RPC, that is when the stream completes. Every RPC passes through here, so it
 * is the one place to observe requests without wrapping each handler.
 */
export const layer = (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  onAuthorized?: (method: string, payload: unknown) => Effect.Effect<void>,
) =>
  Layer.succeed(RpcScopeAuthorization)((effect, { rpc, payload }) => {
    const requiredScopes = requiredScopesForRpcCall(rpc._tag, payload);
    const requiredScope = requiredScopes.find((scope) => !scopes.includes(scope));
    if (requiredScope !== undefined) return Effect.fail(rpcAuthorizationError(requiredScope));
    return onAuthorized === undefined
      ? effect
      : Effect.tap(effect, () => onAuthorized(rpc._tag, payload));
  });

/** Retrying can install or restart tools even though ordinary listing is readable. */
export const requiredScopeForDeviceList = (input: DeviceListInput): AuthEnvironmentScope =>
  input.retryHostId || input.updateTool
    ? AuthOrchestrationOperateScope
    : AuthOrchestrationReadScope;
