import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as CliError from "effect/cli/CliError";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
  formatDatabaseMigrationProgress,
} from "@t3tools/shared/databaseMigrationLog";
import {
  reconciledV2PreviewHistory,
  reconcileV2PreviewMigration,
} from "./reconcileV2PreviewMigration.ts";

// SCIENT-FORK:START — immutable owned migration identities.
import { scientMigrationLedgerProblem } from "./scientMigrationLedger.ts";
// SCIENT-FORK:END

export const migrationEntries = [
  [1, "OrchestrationEvents", () => import("./Migrations/001_OrchestrationEvents.ts")],
  [
    2,
    "OrchestrationCommandReceipts",
    () => import("./Migrations/002_OrchestrationCommandReceipts.ts"),
  ],
  [3, "CheckpointDiffBlobs", () => import("./Migrations/003_CheckpointDiffBlobs.ts")],
  [4, "ProviderSessionRuntime", () => import("./Migrations/004_ProviderSessionRuntime.ts")],
  [5, "Projections", () => import("./Migrations/005_Projections.ts")],
  [
    6,
    "ProjectionThreadSessionRuntimeModeColumns",
    () => import("./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts"),
  ],
  [
    7,
    "ProjectionThreadMessageAttachments",
    () => import("./Migrations/007_ProjectionThreadMessageAttachments.ts"),
  ],
  [
    8,
    "ProjectionThreadActivitySequence",
    () => import("./Migrations/008_ProjectionThreadActivitySequence.ts"),
  ],
  [9, "ProviderSessionRuntimeMode", () => import("./Migrations/009_ProviderSessionRuntimeMode.ts")],
  [
    10,
    "ProjectionThreadsRuntimeMode",
    () => import("./Migrations/010_ProjectionThreadsRuntimeMode.ts"),
  ],
  [
    11,
    "OrchestrationThreadCreatedRuntimeMode",
    () => import("./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts"),
  ],
  [
    12,
    "ProjectionThreadsInteractionMode",
    () => import("./Migrations/012_ProjectionThreadsInteractionMode.ts"),
  ],
  [
    13,
    "ProjectionThreadProposedPlans",
    () => import("./Migrations/013_ProjectionThreadProposedPlans.ts"),
  ],
  [
    14,
    "ProjectionThreadProposedPlanImplementation",
    () => import("./Migrations/014_ProjectionThreadProposedPlanImplementation.ts"),
  ],
  [
    15,
    "ProjectionTurnsSourceProposedPlan",
    () => import("./Migrations/015_ProjectionTurnsSourceProposedPlan.ts"),
  ],
  [
    16,
    "CanonicalizeModelSelections",
    () => import("./Migrations/016_CanonicalizeModelSelections.ts"),
  ],
  [
    17,
    "ProjectionThreadsArchivedAt",
    () => import("./Migrations/017_ProjectionThreadsArchivedAt.ts"),
  ],
  [
    18,
    "ProjectionThreadsArchivedAtIndex",
    () => import("./Migrations/018_ProjectionThreadsArchivedAtIndex.ts"),
  ],
  [
    19,
    "ProjectionSnapshotLookupIndexes",
    () => import("./Migrations/019_ProjectionSnapshotLookupIndexes.ts"),
  ],
  [20, "AuthAccessManagement", () => import("./Migrations/020_AuthAccessManagement.ts")],
  [21, "AuthSessionClientMetadata", () => import("./Migrations/021_AuthSessionClientMetadata.ts")],
  [
    22,
    "AuthSessionLastConnectedAt",
    () => import("./Migrations/022_AuthSessionLastConnectedAt.ts"),
  ],
  [
    23,
    "ProjectionThreadShellSummary",
    () => import("./Migrations/023_ProjectionThreadShellSummary.ts"),
  ],
  [
    24,
    "BackfillProjectionThreadShellSummary",
    () => import("./Migrations/024_BackfillProjectionThreadShellSummary.ts"),
  ],
  [
    25,
    "CleanupInvalidProjectionPendingApprovals",
    () => import("./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts"),
  ],
  [
    26,
    "CanonicalizeModelSelectionOptions",
    () => import("./Migrations/026_CanonicalizeModelSelectionOptions.ts"),
  ],
  [
    27,
    "ProviderSessionRuntimeInstanceId",
    () => import("./Migrations/027_ProviderSessionRuntimeInstanceId.ts"),
  ],
  [
    28,
    "ProjectionThreadSessionInstanceId",
    () => import("./Migrations/028_ProjectionThreadSessionInstanceId.ts"),
  ],
  [
    29,
    "ProjectionThreadDetailOrderingIndexes",
    () => import("./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts"),
  ],
  [
    30,
    "ProjectionThreadShellArchiveIndexes",
    () => import("./Migrations/030_ProjectionThreadShellArchiveIndexes.ts"),
  ],
  [31, "AuthAuthorizationScopes", () => import("./Migrations/031_AuthAuthorizationScopes.ts")],
  [
    32,
    "AuthPairingProofKeyThumbprint",
    () => import("./Migrations/032_AuthPairingProofKeyThumbprint.ts"),
  ],
  [33, "ProjectionThreadsSettled", () => import("./Migrations/033_ProjectionThreadsSettled.ts")],
  [34, "ProjectionThreadsSnoozed", () => import("./Migrations/034_ProjectionThreadsSnoozed.ts")],
  [
    35,
    "ProjectionThreadTitleRegeneration",
    () => import("./Migrations/035_ProjectionThreadTitleRegeneration.ts"),
  ],
  [36, "ProjectionThreadsPinned", () => import("./Migrations/036_ProjectionThreadsPinned.ts")],
  [
    37,
    "ProjectionTurnsKeysetIndex",
    () => import("./Migrations/037_ProjectionTurnsKeysetIndex.ts"),
  ],
  [
    38,
    "ProjectionThreadsPinOrderKey",
    () => import("./Migrations/038_ProjectionThreadsPinOrderKey.ts"),
  ],
  [
    39,
    "ProjectionProjectsDefaultThreadEnvMode",
    () => import("./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts"),
  ],
  [
    40,
    "ProjectionProjectFaviconPath",
    () => import("./Migrations/040_ProjectionProjectFaviconPath.ts"),
  ],
  [41, "ProjectlessThreads", () => import("./Migrations/041_ProjectlessThreads.ts")],
  [
    42,
    "AuthSessionClientConnection",
    () => import("./Migrations/042_AuthSessionClientConnection.ts"),
  ],
  [43, "RetireProjectlessThreads", () => import("./Migrations/043_RetireProjectlessThreads.ts")],
  [
    44,
    "ProjectionThreadLinkedPullRequest",
    () => import("./Migrations/044_ProjectionThreadLinkedPullRequest.ts"),
  ],
  [
    45,
    "ProjectionThreadsUnsettledAt",
    () => import("./Migrations/045_ProjectionThreadsUnsettledAt.ts"),
  ],
  [
    46,
    "ClearAutomaticProjectModelDefaults",
    () => import("./Migrations/046_ClearAutomaticProjectModelDefaults.ts"),
  ],
  [
    47,
    "ProjectionProjectsAutoPull",
    () => import("./Migrations/047_ProjectionProjectsAutoPull.ts"),
  ],
  [
    48,
    "RepairAutomaticSettlementTimestamps",
    () => import("./Migrations/048_RepairAutomaticSettlementTimestamps.ts"),
  ],
  [49, "ProjectionProjectIcon", () => import("./Migrations/049_ProjectionProjectIcon.ts")],
  // 50 was used by the retired development-only ProjectionSessionErrorReason.
  // Never reuse recorded IDs: the runner advances past the highest recorded ID.
  [
    51,
    "ProjectionThreadBranchPullRequest",
    () => import("./Migrations/051_ProjectionThreadBranchPullRequest.ts"),
  ],
  [
    52,
    "ProjectionThreadsActiveOrderKey",
    () => import("./Migrations/052_ProjectionThreadsActiveOrderKey.ts"),
  ],
  // T3's migration 50 follows Scient's immutable history at the next free ID.
  [
    53,
    "ProjectionThreadPullRequests",
    () => import("./Migrations/053_ProjectionThreadPullRequests.ts"),
  ],
  // T3's migration 51 follows Scient's immutable migration sequence.
  [
    54,
    "ProjectionThreadMessageContext",
    () => import("./Migrations/054_ProjectionThreadMessageContext.ts"),
  ],
  // T3's migration 52 follows Scient's immutable migration sequence.
  [
    55,
    "ProjectionThreadTitleState",
    () => import("./Migrations/055_ProjectionThreadTitleState.ts"),
  ],
  // T3's migration 53 follows Scient's immutable migration sequence.
  [56, "PullRequestFilesViewed", () => import("./Migrations/056_PullRequestFilesViewed.ts")],
  // T3's migration 54 follows Scient's immutable migration sequence.
  [
    57,
    "ProjectionThreadsAutoSettleDisabledAt",
    () => import("./Migrations/057_ProjectionThreadsAutoSettleDisabledAt.ts"),
  ],
  // SCIENT-FORK:START — durable thread section membership.
  [58, "ProjectionThreadSections", () => import("./Migrations/058_ProjectionThreadSections.ts")],
  // SCIENT-FORK:END
  // T3's migration 55 lands at the next free ID. Scient already recorded 055 and
  // 056, and a recorded ID is immutable: reusing one would silently skip this
  // migration on every existing database.
  [59, "OrchestrationV2", () => import("./Migrations/059_OrchestrationV2.ts")],
  // T3's migration 56 follows Scient's immutable migration sequence.
  [
    60,
    "RemoveRedundantProjectionIndexes",
    () => import("./Migrations/060_RemoveRedundantProjectionIndexes.ts"),
  ],
  [61, "ScheduledTaskWebhooks", () => import("./Migrations/061_ScheduledTaskWebhooks.ts")],
  [62, "WebhookRelayDeliveries", () => import("./Migrations/062_WebhookRelayDeliveries.ts")],
  [63, "McpAppModelContext", () => import("./Migrations/063_McpAppModelContext.ts")],
  [
    64,
    "ThreadSnapshotWindowIndexes",
    () => import("./Migrations/064_ThreadSnapshotWindowIndexes.ts"),
  ],
  [65, "PullRequestReviewGuides", () => import("./Migrations/065_PullRequestReviewGuides.ts")],
  [66, "ThreadFailureLookupIndex", () => import("./Migrations/066_ThreadFailureLookupIndex.ts")],
  [67, "DropUnusedV1Projections", () => import("./Migrations/067_DropUnusedV1Projections.ts")],
  // SCIENT-FORK:START — immutable migration numbering.
  [
    68,
    "CanonicalizeThreadPullRequestLinks",
    () => import("./Migrations/068_CanonicalizeThreadPullRequestLinks.ts"),
  ],
  [69, "CodexUsageNativeTurnIndex", () => import("./Migrations/069_CodexUsageNativeTurnIndex.ts")],
  [
    70,
    "RepairClientSettlementTimestamps",
    () => import("./Migrations/070_RepairClientSettlementTimestamps.ts"),
  ],
  [71, "WebhookDedupe", () => import("./Migrations/071_WebhookDedupe.ts")],
  [72, "ShellStopRequestIndex", () => import("./Migrations/072_ShellStopRequestIndex.ts")],
  // T3's migration 69 follows Scient's immutable migration sequence.
  [73, "ThreadMessageSearch", () => import("./Migrations/073_ThreadMessageSearch.ts")],
  // T3's migrations 70-72 follow Scient's immutable migration sequence.
  [74, "PeerLinks", () => import("./Migrations/074_PeerLinks.ts")],
  [75, "PeerLinkFence", () => import("./Migrations/075_PeerLinkFence.ts")],
  [76, "WaitingLinkRequestIndex", () => import("./Migrations/076_WaitingLinkRequestIndex.ts")],
  // T3's migration 73 follows Scient's immutable migration sequence.
  [77, "ActiveTurnItemIndexes", () => import("./Migrations/077_ActiveTurnItemIndexes.ts")],
  [
    78,
    "ExcludeAttachmentPlaceholdersFromSearch",
    () => import("./Migrations/078_ExcludeAttachmentPlaceholdersFromSearch.ts"),
  ],
  [79, "SubagentDeliveryState", () => import("./Migrations/079_SubagentDeliveryState.ts")],
  [
    80,
    "ProjectionProjectsPinArchive",
    () => import("./Migrations/080_ProjectionProjectsPinArchive.ts"),
  ],
  // T3's migration 77 follows Scient's immutable migration sequence.
  [
    81,
    "RepairBooleanSettledOverride",
    () => import("./Migrations/081_RepairBooleanSettledOverride.ts"),
  ],
  // T3's migration 78 follows Scient's immutable migration sequence.
  [
    82,
    "DropOrchestrationEventCorrelationIndex",
    () => import("./Migrations/082_DropOrchestrationEventCorrelationIndex.ts"),
  ],
  // T3's migration 79 follows Scient's immutable migration sequence.
  [83, "DelegatedRecoveryIndexes", () => import("./Migrations/083_DelegatedRecoveryIndexes.ts")],
  // T3's migration 80 follows Scient's immutable migration sequence.
  [84, "ScheduledTaskThreadMode", () => import("./Migrations/084_ScheduledTaskThreadMode.ts")],
  // T3's migrations 81-82 follow Scient's immutable migration sequence.
  [
    85,
    "ProjectionMessageSearchText",
    () => import("./Migrations/085_ProjectionMessageSearchText.ts"),
  ],
  [86, "TurnItemConversationIndex", () => import("./Migrations/086_TurnItemConversationIndex.ts")],
  // T3's migrations 83-86 follow Scient's immutable migration sequence.
  [87, "CommandReadIndexes", () => import("./Migrations/087_CommandReadIndexes.ts")],
  [88, "LastExecutedRunIndex", () => import("./Migrations/088_LastExecutedRunIndex.ts")],
  [89, "TurnItemCounts", () => import("./Migrations/089_TurnItemCounts.ts")],
  [90, "QueuedTurnInputIndex", () => import("./Migrations/090_QueuedTurnInputIndex.ts")],
  // T3's migrations 87-89 follow Scient's immutable migration sequence.
  [
    91,
    "ProjectionProjectsCustomTitle",
    () => import("./Migrations/091_ProjectionProjectsCustomTitle.ts"),
  ],
  [92, "TurnItemTypeStatusIndex", () => import("./Migrations/092_TurnItemTypeStatusIndex.ts")],
  [93, "ShellThreadReadIndexes", () => import("./Migrations/093_ShellThreadReadIndexes.ts")],
  // T3's migrations 90-91 follow Scient's immutable migration sequence.
  [94, "AuthConnectDevices", () => import("./Migrations/094_AuthConnectDevices.ts")],
  [95, "AuthConnectDeniedRequests", () => import("./Migrations/095_AuthConnectDeniedRequests.ts")],
  // T3's migrations 92-94 follow Scient's immutable migration sequence.
  [
    96,
    "QueuedTurnInputIndexJsonValid",
    () => import("./Migrations/096_QueuedTurnInputIndexJsonValid.ts"),
  ],
  [97, "ProviderTurnAttemptIndex", () => import("./Migrations/097_ProviderTurnAttemptIndex.ts")],
  [
    98,
    "TurnItemMessageOrdinalIndex",
    () => import("./Migrations/098_TurnItemMessageOrdinalIndex.ts"),
  ],
  // T3's migration 95 follows Scient's immutable migration sequence.
  [99, "TurnItemInlineWorkOutput", () => import("./Migrations/099_TurnItemInlineWorkOutput.ts")],
  // T3's migration 96 follows Scient's immutable migration sequence.
  [
    100,
    "RepairStaleTitleRegeneration",
    () => import("./Migrations/100_RepairStaleTitleRegeneration.ts"),
  ],
  // T3's migrations 97-98 follow Scient's immutable migration sequence.
  [101, "IssueTrackerBindings", () => import("./Migrations/101_IssueTrackerBindings.ts")],
  [102, "ActiveShellIndexIndexes", () => import("./Migrations/102_ActiveShellIndexIndexes.ts")],
  // T3's migration 99 follows Scient's immutable migration sequence.
  [103, "BackgroundRecoveryIndexes", () => import("./Migrations/103_BackgroundRecoveryIndexes.ts")],
  // T3's migrations 100-102 follow Scient's immutable migration sequence.
  [104, "TurnStartReadIndexes", () => import("./Migrations/104_TurnStartReadIndexes.ts")],
  [105, "DelegatedTaskReadIndexes", () => import("./Migrations/105_DelegatedTaskReadIndexes.ts")],
  [106, "ThreadItemCounts", () => import("./Migrations/106_ThreadItemCounts.ts")],
  // T3's migrations 103-105 follow Scient's immutable migration sequence.
  [
    107,
    "IssueTrackerAdditionalScopes",
    () => import("./Migrations/107_IssueTrackerAdditionalScopes.ts"),
  ],
  [
    108,
    "ProjectionProjectsTrackedFolders",
    () => import("./Migrations/108_ProjectionProjectsTrackedFolders.ts"),
  ],
  [109, "TaskFolders", () => import("./Migrations/109_TaskFolders.ts")],
  // T3's migrations 106-107 follow Scient's immutable migration sequence.
  [110, "WorktreePathKeyIndex", () => import("./Migrations/110_WorktreePathKeyIndex.ts")],
  [111, "DeferredSlashCommandIndex", () => import("./Migrations/111_DeferredSlashCommandIndex.ts")],
  // T3's migrations 108-110 follow Scient's immutable migration sequence.
  [112, "AgentFeedback", () => import("./Migrations/112_AgentFeedback.ts")],
  [113, "IssueTrackerAccounts", () => import("./Migrations/113_IssueTrackerAccounts.ts")],
  [114, "Workflows", () => import("./Migrations/114_Workflows.ts")],
  // T3's migration 111 follows Scient's immutable migration sequence.
  [115, "SupersededRunAttemptIndex", () => import("./Migrations/115_SupersededRunAttemptIndex.ts")],
  // T3's migrations 112-116 follow Scient's immutable migration sequence.
  [116, "LayoutCommandApprovals", () => import("./Migrations/116_LayoutCommandApprovals.ts")],
  [117, "WorkflowSkippedRuns", () => import("./Migrations/117_WorkflowSkippedRuns.ts")],
  [118, "WorkflowRunIndexes", () => import("./Migrations/118_WorkflowRunIndexes.ts")],
  [119, "WorkflowRunTags", () => import("./Migrations/119_WorkflowRunTags.ts")],
  [120, "ForkHistoryMembership", () => import("./Migrations/120_ForkHistoryMembership.ts")],
  // T3's migrations 117-119 follow Scient's immutable migration sequence.
  [121, "WorkflowMailSender", () => import("./Migrations/121_WorkflowMailSender.ts")],
  [122, "WorkflowPools", () => import("./Migrations/122_WorkflowPools.ts")],
  [123, "WorkflowRunSubject", () => import("./Migrations/123_WorkflowRunSubject.ts")],
  [
    124,
    "GuardMessageSearchTriggers",
    () => import("./Migrations/124_GuardMessageSearchTriggers.ts"),
  ],
  [
    125,
    "PeerLinkReachabilityErrors",
    () => import("./Migrations/125_PeerLinkReachabilityErrors.ts"),
  ],
  // T3's migration 121 follows Scient's immutable migration sequence.
  [126, "AgentFeedbackErrorCode", () => import("./Migrations/126_AgentFeedbackErrorCode.ts")],
  [127, "WorkflowOpenedRunReceipts", () => import("./Migrations/127_WorkflowOpenedRunReceipts.ts")],
  // T3's migrations 123-124 follow Scient's immutable migration sequence.
  [128, "WorkflowRunTagIndex", () => import("./Migrations/128_WorkflowRunTagIndex.ts")],
  [129, "PullRequestThreadIndex", () => import("./Migrations/129_PullRequestThreadIndex.ts")],
  // T3's migrations 125-127 follow Scient's immutable migration sequence.
  [
    130,
    "WorkflowRunReferenceLookup",
    () => import("./Migrations/130_WorkflowRunReferenceLookup.ts"),
  ],
  [
    131,
    "ScheduledTaskPendingOutcome",
    () => import("./Migrations/131_ScheduledTaskPendingOutcome.ts"),
  ],
  [132, "ScheduledRunPromptIndex", () => import("./Migrations/132_ScheduledRunPromptIndex.ts")],
  [
    133,
    "RunRestartContinuationIndex",
    () => import("./Migrations/133_RunRestartContinuationIndex.ts"),
  ],
  [134, "PendingSettleScripts", () => import("./Migrations/134_PendingSettleScripts.ts")],
  // T3's migrations 130-131 follow Scient's immutable migration sequence.
  [135, "CleanMessageSearchIndex", () => import("./Migrations/135_CleanMessageSearchIndex.ts")],
  [136, "WorkflowRunResultPreviews", () => import("./Migrations/136_WorkflowRunResultPreviews.ts")],
  [
    137,
    "DropCommandReceiptSequenceIndex",
    () => import("./Migrations/137_DropCommandReceiptSequenceIndex.ts"),
  ],
  [
    138,
    "StripStoredToolOutputImageBytes",
    () => import("./Migrations/138_StripStoredToolOutputImageBytes.ts"),
  ],
  // T3's migration 134 follows Scient's immutable migration sequence.
  [
    139,
    "RefreshLinkLabelSearchText",
    () => import("./Migrations/139_RefreshLinkLabelSearchText.ts"),
  ],
  [140, "ScheduledTaskGateScript", () => import("./Migrations/140_ScheduledTaskGateScript.ts")],
  [
    141,
    "DropUnusedNodeAndTurnItemIndexes",
    () => import("./Migrations/141_DropUnusedNodeAndTurnItemIndexes.ts"),
  ],
  [142, "ScheduledTaskOrigin", () => import("./Migrations/142_ScheduledTaskOrigin.ts")],
  [143, "EffectClaimIndex", () => import("./Migrations/143_EffectClaimIndex.ts")],
  [
    144,
    "ActiveShellIndexDelegatedFrom",
    () => import("./Migrations/144_ActiveShellIndexDelegatedFrom.ts"),
  ],
  [
    145,
    "TurnItemFoldPlanningIndexes",
    () => import("./Migrations/145_TurnItemFoldPlanningIndexes.ts"),
  ],
  [146, "LimitRecoveryWakeIndex", () => import("./Migrations/146_LimitRecoveryWakeIndex.ts")],
  [147, "PendingHandoffIndex", () => import("./Migrations/147_PendingHandoffIndex.ts")],
  [148, "ThreadWorktreeLookupIndex", () => import("./Migrations/148_ThreadWorktreeLookupIndex.ts")],
  [149, "IssueThreadIndex", () => import("./Migrations/149_IssueThreadIndex.ts")],
  // T3's migrations 144-146 follow Scient's immutable migration sequence.
  [150, "ScheduledTaskSendMode", () => import("./Migrations/150_ScheduledTaskSendMode.ts")],
  [
    151,
    "SubagentResultTransferIndex",
    () => import("./Migrations/151_SubagentResultTransferIndex.ts"),
  ],
  [152, "EffectOutboxPruneIndex", () => import("./Migrations/152_EffectOutboxPruneIndex.ts")],
  // T3's migration 147 follows Scient's immutable migration sequence.
  [153, "WorkflowStepThreadIndex", () => import("./Migrations/153_WorkflowStepThreadIndex.ts")],
  [154, "PackedHistory", () => import("./Migrations/154_PackedHistory.ts")],
  [155, "FramedHandoffs", () => import("./Migrations/155_FramedHandoffs.ts")],
  [156, "PackedHistoryGuards", () => import("./Migrations/156_PackedHistoryGuards.ts")],
  [157, "HomeWidgets", () => import("./Migrations/157_HomeWidgets.ts")],
  [
    158,
    "HomeWidgetInlineWorkOutput",
    () => import("./Migrations/158_HomeWidgetInlineWorkOutput.ts"),
  ],
  // T3's migration 150 follows Scient's immutable migration sequence.
  [159, "ActiveThreadGroupIndex", () => import("./Migrations/159_ActiveThreadGroupIndex.ts")],
  // T3's migrations 151-161 follow Scient's immutable migration sequence.
  [160, "WebhookTaskDueIndex", () => import("./Migrations/160_WebhookTaskDueIndex.ts")],
  [161, "GuestShareLookupIndex", () => import("./Migrations/161_GuestShareLookupIndex.ts")],
  [162, "RunUpdatedEventIndex", () => import("./Migrations/162_RunUpdatedEventIndex.ts")],
  [
    163,
    "WorkflowRunsByWorkflowIndex",
    () => import("./Migrations/163_WorkflowRunsByWorkflowIndex.ts"),
  ],
  [164, "WorkflowExpiryIndexes", () => import("./Migrations/164_WorkflowExpiryIndexes.ts")],
  [165, "WorkflowRunningStepIndex", () => import("./Migrations/165_WorkflowRunningStepIndex.ts")],
  [166, "FreshContextRunIndex", () => import("./Migrations/166_FreshContextRunIndex.ts")],
  [
    167,
    "WorkflowRunsParentWaitIndex",
    () => import("./Migrations/167_WorkflowRunsParentWaitIndex.ts"),
  ],
  [168, "LiveRunForkIndex", () => import("./Migrations/168_LiveRunForkIndex.ts")],
  [
    169,
    "ProjectSettledThreadsIndex",
    () => import("./Migrations/169_ProjectSettledThreadsIndex.ts"),
  ],
  [
    170,
    "TimelineHistoryReadIndexes",
    () => import("./Migrations/170_TimelineHistoryReadIndexes.ts"),
  ],
  [171, "LatestAnswerCandidates", () => import("./Migrations/171_LatestAnswerCandidates.ts")],
  // T3's migrations 162-164 follow Scient's immutable migration sequence.
  [
    172,
    "LegacyCommandReceiptsIndex",
    () => import("./Migrations/172_LegacyCommandReceiptsIndex.ts"),
  ],
  [173, "ThreadMessageCjkSearch", () => import("./Migrations/173_ThreadMessageCjkSearch.ts")],
  [
    174,
    "ProviderThreadNativeIdIndex",
    () => import("./Migrations/174_ProviderThreadNativeIdIndex.ts"),
  ],
  // T3's migrations 165-169 follow Scient's immutable migration sequence.
  [175, "ProviderTurnUsageIndex", () => import("./Migrations/175_ProviderTurnUsageIndex.ts")],
  [
    176,
    "PendingMergeBackTransferIndex",
    () => import("./Migrations/176_PendingMergeBackTransferIndex.ts"),
  ],
  [177, "RemoteDelegatedTaskIndex", () => import("./Migrations/177_RemoteDelegatedTaskIndex.ts")],
  [178, "TurnPlanningIndexes", () => import("./Migrations/178_TurnPlanningIndexes.ts")],
  [179, "LiveWindowReadIndexes", () => import("./Migrations/179_LiveWindowReadIndexes.ts")],
  [180, "TaskFolderBaseBranch", () => import("./Migrations/180_TaskFolderBaseBranch.ts")],
  [
    181,
    "DeletedThreadWorktreeIndex",
    () => import("./Migrations/181_DeletedThreadWorktreeIndex.ts"),
  ],
  [
    182,
    "PullRequestWatchCandidateIndex",
    () => import("./Migrations/182_PullRequestWatchCandidateIndex.ts"),
  ],
  [183, "RemoteResultIndex", () => import("./Migrations/183_RemoteResultIndex.ts")],
  [184, "DeletedThreadIndex", () => import("./Migrations/184_DeletedThreadIndex.ts")],
  [185, "RunProviderInstanceIndex", () => import("./Migrations/185_RunProviderInstanceIndex.ts")],
  [186, "WorkflowStepThreadIndexes", () => import("./Migrations/186_WorkflowStepThreadIndexes.ts")],
  [
    187,
    "ProviderAutoUpdateReleases",
    () => import("./Migrations/187_ProviderAutoUpdateReleases.ts"),
  ],
  [188, "ScheduledTaskCreatedFrom", () => import("./Migrations/188_ScheduledTaskCreatedFrom.ts")],
  // T3's 179, renumbered after Scient's own steps.
  [189, "ContextHandoffWindowIndex", () => import("./Migrations/189_ContextHandoffWindowIndex.ts")],
  [
    190,
    "ScopedMessageSearchThreadTriggers",
    () => import("./Migrations/190_ScopedMessageSearchThreadTriggers.ts"),
  ],
  [191, "RefreshEscapeSearchText", () => import("./Migrations/191_RefreshEscapeSearchText.ts")],
  [192, "WorkflowStepMessage", () => import("./Migrations/192_WorkflowStepMessage.ts")],
  [
    193,
    "DeletedThreadCleanupClaims",
    () => import("./Migrations/193_DeletedThreadCleanupClaims.ts"),
  ],
  [
    194,
    "LatestAuthoredMessageIndex",
    () => import("./Migrations/194_LatestAuthoredMessageIndex.ts"),
  ],
  [195, "FewerEventIndexWrites", () => import("./Migrations/195_FewerEventIndexWrites.ts")],
  [196, "ResumingMessageIndex", () => import("./Migrations/196_ResumingMessageIndex.ts")],
  [
    197,
    "RunningNativeSubagentIndex",
    () => import("./Migrations/197_RunningNativeSubagentIndex.ts"),
  ],
  [
    198,
    "RefreshMultilineInlineCodeSearchText",
    () => import("./Migrations/198_RefreshMultilineInlineCodeSearchText.ts"),
  ],
  [199, "ActiveRoomIndex", () => import("./Migrations/199_ActiveRoomIndex.ts")],
  [
    200,
    "SharedSessionSubagentIndexes",
    () => import("./Migrations/200_SharedSessionSubagentIndexes.ts"),
  ],
  [201, "LaunchNotices", () => import("./Migrations/201_LaunchNotices.ts")],
  [202, "SubagentThreadIndex", () => import("./Migrations/202_SubagentThreadIndex.ts")],
  [203, "RunInstanceExecutionOrder", () => import("./Migrations/203_RunInstanceExecutionOrder.ts")],
  // SCIENT-FORK:END
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

// Startup screens warn before steps that scan or rewrite every turn item, event, or message.
// SCIENT-FORK:START — T3's long migrations at their ids in Scient's immutable ledger.
const LONG_MIGRATION_IDS: ReadonlySet<number> = new Set([
  64, 66, 68, 70, 72, 73, 76, 77, 85, 86, 89, 90, 92, 96, 98, 99, 103, 135, 138, 139, 145, 158, 162,
  170, 171, 173, 175, 178, 191, 194, 195, 196, 198,
]);
// SCIENT-FORK:END

// The newest migration that can outlast the fixed 30-minute deadline of older service launchers on
// a large database. Under one, a remote update refuses a large database with it pending. Move this
// to a newer migration that rebuilds indexes over every turn item, event, or message.
// SCIENT-FORK:START — TurnItemFoldPlanningIndexes is 145 here.
export const LATEST_DEADLINE_BREAKING_MIGRATION_ID = 145;
// SCIENT-FORK:END

// Node accounts for the process's cgroup limit. Leave room for the WAL and other allocations.
export const migrationPrefetchBytes = (availableBytes: number) => Math.floor(availableBytes * 0.75);

// SQLite skips overflow pages during index builds, defeating filesystem read-ahead.
// Closing another descriptor here would drop SQLite's POSIX locks. Only a child opens the file.
const migrationPrefetch = Effect.fn("migrationPrefetch")(
  function* () {
    const platform = yield* HostProcess.Platform;
    if (platform !== "darwin" && platform !== "linux") return;
    const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
    if (Option.isNone(spawner)) return;
    const sql = yield* SqlClient.SqlClient;
    const [db] = yield* sql<{ file: string; bytes: number }>`
      SELECT file, page_count * page_size AS bytes
      FROM pragma_database_list, pragma_page_count, pragma_page_size
      WHERE name = 'main'
    `;
    const MiB = 1024 * 1024;
    if (!db?.file || db.bytes < 128 * MiB) return;
    const readCommand = (skip: number, count: number) =>
      ChildProcess.make(
        "/bin/dd",
        [`if=${db.file}`, "of=/dev/null", `bs=${MiB}`, `skip=${skip}`, `count=${count}`],
        {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          ...(platform === "linux" ? { forceKillAfter: "2 seconds" } : {}),
        },
      );

    if (platform === "darwin") {
      const totalMemory = yield* HostProcess.TotalMemoryBytes;
      yield* spawner.value.spawn(readCommand(0, Math.floor(totalMemory() / 2 / MiB)));
      return;
    }

    const available = yield* HostProcess.AvailableMemoryBytes;
    const count = Math.min(
      Math.ceil(db.bytes / (4 * MiB)),
      Math.floor(migrationPrefetchBytes(available()) / (4 * MiB)),
    );
    if (count < 1) return;
    // exitCode scopes each child to its read so a failure stops the other readers before migrations run.
    const read = Effect.fn("Migrations.readRange")(function* (skip: number) {
      const code = yield* spawner.value.exitCode(readCommand(skip, count));
      if (code !== 0) return yield* Effect.fail(code);
    });
    return Effect.forEach([0, count, 2 * count, 3 * count], read, {
      concurrency: "unbounded",
      discard: true,
    }).pipe(Effect.ignore);
  },
  Effect.catch(() => Effect.undefined),
);

const makeMigrationLoader = (throughId?: number): Migrator.Loader<never> =>
  Effect.succeed(
    migrationEntries
      .filter(([id]) => throughId === undefined || id <= throughId)
      .map(([id, name, load]) => [id, name, Effect.promise(load)] as const),
  );

const FIRST_V2_MIGRATION_ID = 59;
const manifestNames = new Map<number, string>(migrationManifest);
export const BUILD_MIGRATION_HEAD = Math.max(...migrationManifest.map(([id]) => id));
type MigrationRow = { readonly id: number; readonly name: string };

export function checkMigrationHistory(
  recorded: ReadonlyArray<MigrationRow>,
  throughId = BUILD_MIGRATION_HEAD,
) {
  const unknown = recorded.findLast(
    ({ id }) => id >= FIRST_V2_MIGRATION_ID && !manifestNames.has(id),
  );
  if (unknown) {
    return {
      reason: `This Scient build does not support database migration ${unknown.id}_${unknown.name}. Its latest migration is ${BUILD_MIGRATION_HEAD}. Start the build that wrote the database or update to a release that includes this migration.`,
    };
  }

  // Preview ids move before the migrator skips everything up to the highest recorded id.
  const history =
    throughId < FIRST_V2_MIGRATION_ID ? recorded : reconciledV2PreviewHistory(recorded);
  if (history === null) {
    return {
      reason:
        "Cannot upgrade V2 preview with unexpected later migrations. Start the build that wrote this database.",
    };
  }
  const latest = history.at(-1)?.id ?? 0;
  // SCIENT-FORK:START — check the full shipped ledger, including pre-V2 names and retired ids.
  const reason = scientMigrationLedgerProblem(history, migrationManifest);
  if (reason) return { reason };
  // SCIENT-FORK:END
  return { history, latest, preview: history !== recorded };
}

/**
 * Callers check the tag of Effect's error, so this extends it. The message says which build to
 * start, so the CLI prints it without a stack trace.
 */
class UnsupportedMigrationHistoryError extends Migrator.MigrationError {
  override get [CliError.userMessage]() {
    return this.message;
  }
}

export const checkMigrations = Effect.fn("checkMigrations")(function* (throughId?: number) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return { latest: 0, preview: false };
  const recorded = yield* sql<MigrationRow>`
    SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  const result = checkMigrationHistory(recorded, throughId);
  if (result.reason !== undefined) {
    return yield* new UnsupportedMigrationHistoryError({
      kind: "BadState",
      message: result.reason,
    });
  }
  const divergent = result.history.flatMap(({ id, name }) => {
    const expected = manifestNames.get(id);
    return expected === name ? [] : [`${id}:${name} (this build: ${expected ?? "unknown"})`];
  });
  if (divergent.length > 0) {
    yield* Effect.logWarning(
      "Database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
    ).pipe(Effect.annotateLogs({ divergent }));
  }
  return { latest: result.latest, preview: result.preview };
});

export const isDatabaseBusy = (cause: unknown) =>
  SqlError.isSqlError(cause) && cause.reason._tag === "LockTimeoutError";

// Closing a writer can checkpoint a WAL left by a crashed server, even without a single write.
export const checkDatabaseFile = Effect.fn("checkDatabaseFile")(function* (
  filename: string,
  options?: {
    readonly writerWorker?: boolean;
    readonly sqliteClientLayer?: typeof NodeSqliteClient.layer;
  },
) {
  const clientLayer = options?.sqliteClientLayer ?? NodeSqliteClient.layer;
  yield* checkMigrations().pipe(
    Effect.provide(
      clientLayer({
        ...(options?.writerWorker === undefined ? {} : { writerWorker: options.writerWorker }),
        filename,
        readonly: true,
      }),
    ),
  );
});

/**
 * Migrator run function - no schema dumping needed
 * Uses the base Migrator.make without platform dependencies
 */
const run = Migrator.make({});

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  const progress = yield* Effect.serviceOption(DatabaseMigrationProgress.DatabaseMigrationProgress);
  const { latest: latestRecordedId, preview } = yield* checkMigrations(toMigrationInclusive);
  // The desktop waits past its readiness budget until the finished line follows this one.
  if (preview || latestRecordedId < (toMigrationInclusive ?? BUILD_MIGRATION_HEAD)) {
    yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  }
  const previewMigrations = preview ? yield* reconcileV2PreviewMigration() : [];
  const pending = migrationEntries.filter(
    ([id]) =>
      id > latestRecordedId && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  // One transaction per migration: an index build on a large database can take minutes, and a
  // restart then resumes after the last finished migration instead of rolling all of them back.
  const executedMigrations: Array<readonly [id: number, name: string]> = [...previewMigrations];
  yield* Effect.gen(function* () {
    // SCIENT-FORK:START — T3's 139, 149 and 153 at their ids in Scient's immutable ledger.
    const prefetch =
      latestRecordedId > 0 &&
      pending.some(([id]) => id === 145 || id === 158 || id === 162 || id === 195)
        ? yield* migrationPrefetch()
        : undefined;
    // SCIENT-FORK:END
    for (const [index, [id, name]] of pending.entries()) {
      const step = {
        current: index + 1,
        total: pending.length,
        ...(LONG_MIGRATION_IDS.has(id) || (index === 0 && prefetch) ? { long: true } : {}),
      };
      if (Option.isSome(progress)) {
        yield* Ref.set(progress.value.current, step);
      }
      if (latestRecordedId > 0) {
        yield* Effect.log(formatDatabaseMigrationProgress(step)).pipe(
          Effect.annotateLogs({
            migration: `${id}_${name}`,
            progress: `${index + 1} of ${pending.length}`,
          }),
        );
      }
      if (index === 0 && prefetch) yield* prefetch;
      executedMigrations.push(...(yield* run({ loader: makeMigrationLoader(id) })));
    }
  }).pipe(
    Effect.scoped,
    Effect.ensuring(Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void),
  );
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));

  return executedMigrations;
});
