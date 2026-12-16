import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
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

import Migration0001 from "./Migrations/001_OrchestrationEvents.ts";
import Migration0002 from "./Migrations/002_OrchestrationCommandReceipts.ts";
import Migration0003 from "./Migrations/003_CheckpointDiffBlobs.ts";
import Migration0004 from "./Migrations/004_ProviderSessionRuntime.ts";
import Migration0005 from "./Migrations/005_Projections.ts";
import Migration0006 from "./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts";
import Migration0007 from "./Migrations/007_ProjectionThreadMessageAttachments.ts";
import Migration0008 from "./Migrations/008_ProjectionThreadActivitySequence.ts";
import Migration0009 from "./Migrations/009_ProviderSessionRuntimeMode.ts";
import Migration0010 from "./Migrations/010_ProjectionThreadsRuntimeMode.ts";
import Migration0011 from "./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts";
import Migration0012 from "./Migrations/012_ProjectionThreadsInteractionMode.ts";
import Migration0013 from "./Migrations/013_ProjectionThreadProposedPlans.ts";
import Migration0014 from "./Migrations/014_ProjectionThreadProposedPlanImplementation.ts";
import Migration0015 from "./Migrations/015_ProjectionTurnsSourceProposedPlan.ts";
import Migration0016 from "./Migrations/016_CanonicalizeModelSelections.ts";
import Migration0017 from "./Migrations/017_ProjectionThreadsArchivedAt.ts";
import Migration0018 from "./Migrations/018_ProjectionThreadsArchivedAtIndex.ts";
import Migration0019 from "./Migrations/019_ProjectionSnapshotLookupIndexes.ts";
import Migration0020 from "./Migrations/020_AuthAccessManagement.ts";
import Migration0021 from "./Migrations/021_AuthSessionClientMetadata.ts";
import Migration0022 from "./Migrations/022_AuthSessionLastConnectedAt.ts";
import Migration0023 from "./Migrations/023_ProjectionThreadShellSummary.ts";
import Migration0024 from "./Migrations/024_BackfillProjectionThreadShellSummary.ts";
import Migration0025 from "./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts";
import Migration0026 from "./Migrations/026_CanonicalizeModelSelectionOptions.ts";
import Migration0027 from "./Migrations/027_ProviderSessionRuntimeInstanceId.ts";
import Migration0028 from "./Migrations/028_ProjectionThreadSessionInstanceId.ts";
import Migration0029 from "./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts";
import Migration0030 from "./Migrations/030_ProjectionThreadShellArchiveIndexes.ts";
import Migration0031 from "./Migrations/031_AuthAuthorizationScopes.ts";
import Migration0032 from "./Migrations/032_AuthPairingProofKeyThumbprint.ts";
import Migration0033 from "./Migrations/033_ProjectionThreadsSettled.ts";
import Migration0034 from "./Migrations/034_ProjectionThreadsSnoozed.ts";
import Migration0035 from "./Migrations/035_ProjectionThreadTitleRegeneration.ts";
import Migration0036 from "./Migrations/036_ProjectionThreadsPinned.ts";
import Migration0037 from "./Migrations/037_ProjectionTurnsKeysetIndex.ts";
import Migration0038 from "./Migrations/038_ProjectionThreadsPinOrderKey.ts";
import Migration0039 from "./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts";
import Migration0040 from "./Migrations/040_ProjectionProjectFaviconPath.ts";
import Migration0041 from "./Migrations/041_ProjectlessThreads.ts";
import Migration0042 from "./Migrations/042_AuthSessionClientConnection.ts";
import Migration0043 from "./Migrations/043_RetireProjectlessThreads.ts";
import Migration0044 from "./Migrations/044_ProjectionThreadLinkedPullRequest.ts";
import Migration0045 from "./Migrations/045_ProjectionThreadsUnsettledAt.ts";
import Migration0046 from "./Migrations/046_ClearAutomaticProjectModelDefaults.ts";
import Migration0047 from "./Migrations/047_ProjectionProjectsAutoPull.ts";
import Migration0048 from "./Migrations/048_RepairAutomaticSettlementTimestamps.ts";
import Migration0049 from "./Migrations/049_ProjectionProjectIcon.ts";
import Migration0051 from "./Migrations/051_ProjectionThreadBranchPullRequest.ts";
import Migration0052 from "./Migrations/052_ProjectionThreadsActiveOrderKey.ts";
import Migration0053 from "./Migrations/053_ProjectionThreadPullRequests.ts";
import Migration0054 from "./Migrations/054_ProjectionThreadMessageContext.ts";
import Migration0055 from "./Migrations/055_ProjectionThreadTitleState.ts";
import Migration0056 from "./Migrations/056_PullRequestFilesViewed.ts";
// T3's migration 54 is renumbered to 57 because Scient's migration IDs are immutable.
import Migration0057 from "./Migrations/057_ProjectionThreadsAutoSettleDisabledAt.ts";
// SCIENT-FORK:START
import Migration0058 from "./Migrations/058_ProjectionThreadSections.ts";
// SCIENT-FORK:END
// T3's migration 55 is renumbered to 059 because Scient already shipped 055 and 056.
// A recorded migration ID is immutable; the runner compares ids only.
import Migration0059 from "./Migrations/059_OrchestrationV2.ts";
// T3's migration 56 follows Scient's immutable migration sequence at the next free ID.
import Migration0060 from "./Migrations/060_RemoveRedundantProjectionIndexes.ts";
// Incoming migrations follow Scient's immutable shipped ledger.
import Migration0061 from "./Migrations/061_ScheduledTaskWebhooks.ts";
import Migration0062 from "./Migrations/062_WebhookRelayDeliveries.ts";
import Migration0063 from "./Migrations/063_McpAppModelContext.ts";
// Incoming migrations follow Scient's immutable shipped ledger.
import Migration0064 from "./Migrations/064_ThreadSnapshotWindowIndexes.ts";
// T3 migration 61 follows Scient shipped ledger at the next free ID.
import Migration0065 from "./Migrations/065_PullRequestReviewGuides.ts";
// Incoming T3 migration 62 follows the immutable Scient ledger.
import Migration0066 from "./Migrations/066_ThreadFailureLookupIndex.ts";
// T3 migration 63 follows the immutable Scient ledger. Scient keeps the V1 tables its history
// import reads; see the migration.
import Migration0067 from "./Migrations/067_DropUnusedV1Projections.ts";
// SCIENT-FORK:START — incoming T3 migration 64 follows the immutable Scient ledger.
import Migration0068 from "./Migrations/068_CanonicalizeThreadPullRequestLinks.ts";
import Migration0069 from "./Migrations/069_CodexUsageNativeTurnIndex.ts";
import Migration0070 from "./Migrations/070_RepairClientSettlementTimestamps.ts";
import Migration0071 from "./Migrations/071_WebhookDedupe.ts";
import Migration0072 from "./Migrations/072_ShellStopRequestIndex.ts";
// T3's migration 69 lands at the next free ID; Scient already recorded 069-072.
import Migration0073 from "./Migrations/073_ThreadMessageSearch.ts";
// T3's migrations 70-72 land at the next free IDs; Scient already recorded 070-073.
import Migration0074 from "./Migrations/074_PeerLinks.ts";
import Migration0075 from "./Migrations/075_PeerLinkFence.ts";
import Migration0076 from "./Migrations/076_WaitingLinkRequestIndex.ts";
// T3's migration 73 lands at the next free ID; Scient already recorded 073-076.
import Migration0077 from "./Migrations/077_ActiveTurnItemIndexes.ts";
// T3's migrations 74-75 land at the next free IDs; Scient already recorded 074-077.
import Migration0078 from "./Migrations/078_ExcludeAttachmentPlaceholdersFromSearch.ts";
import Migration0079 from "./Migrations/079_SubagentDeliveryState.ts";
// T3's migration 76 lands at the next free ID; Scient already recorded 076-079.
import Migration0080 from "./Migrations/080_ProjectionProjectsPinArchive.ts";
// T3's migration 77 lands at the next free ID; Scient already recorded 077-080.
import Migration0081 from "./Migrations/081_RepairBooleanSettledOverride.ts";
// T3's migration 78 lands at the next free ID; Scient already recorded 078-081.
import Migration0082 from "./Migrations/082_DropOrchestrationEventCorrelationIndex.ts";
// T3's migration 79 lands at the next free ID; Scient already recorded 079-082.
import Migration0083 from "./Migrations/083_DelegatedRecoveryIndexes.ts";
// T3's migration 80 lands at the next free ID; Scient already recorded 080-083.
import Migration0084 from "./Migrations/084_ScheduledTaskThreadMode.ts";
// T3's migrations 81-82 land at the next free IDs; Scient already recorded 081-084.
import Migration0085 from "./Migrations/085_ProjectionMessageSearchText.ts";
import Migration0086 from "./Migrations/086_TurnItemConversationIndex.ts";
// T3's migrations 83-86 land at the next free IDs; Scient already recorded 083-086.
import Migration0087 from "./Migrations/087_CommandReadIndexes.ts";
import Migration0088 from "./Migrations/088_LastExecutedRunIndex.ts";
import Migration0089 from "./Migrations/089_TurnItemCounts.ts";
import Migration0090 from "./Migrations/090_QueuedTurnInputIndex.ts";
// T3's migrations 87-89 land at the next free IDs; Scient already recorded 087-090.
import Migration0091 from "./Migrations/091_ProjectionProjectsCustomTitle.ts";
import Migration0092 from "./Migrations/092_TurnItemTypeStatusIndex.ts";
import Migration0093 from "./Migrations/093_ShellThreadReadIndexes.ts";
// T3's migrations 90-91 land at the next free IDs; Scient already recorded 090-093.
import Migration0094 from "./Migrations/094_AuthConnectDevices.ts";
import Migration0095 from "./Migrations/095_AuthConnectDeniedRequests.ts";
// T3's migrations 92-94 land at the next free IDs; Scient already recorded 092-095.
import Migration0096 from "./Migrations/096_QueuedTurnInputIndexJsonValid.ts";
import Migration0097 from "./Migrations/097_ProviderTurnAttemptIndex.ts";
import Migration0098 from "./Migrations/098_TurnItemMessageOrdinalIndex.ts";
// T3's migration 95 follows Scient's immutable migration sequence.
import Migration0099 from "./Migrations/099_TurnItemInlineWorkOutput.ts";
// T3's migration 96 follows Scient's immutable migration sequence.
import Migration0100 from "./Migrations/100_RepairStaleTitleRegeneration.ts";
// T3's migrations 97-98 follow Scient's immutable migration sequence.
import Migration0101 from "./Migrations/101_IssueTrackerBindings.ts";
import Migration0102 from "./Migrations/102_ActiveShellIndexIndexes.ts";
// T3's migration 99 follows Scient's immutable migration sequence.
import Migration0103 from "./Migrations/103_BackgroundRecoveryIndexes.ts";
// T3's migrations 100-102 follow Scient's immutable migration sequence.
import Migration0104 from "./Migrations/104_TurnStartReadIndexes.ts";
import Migration0105 from "./Migrations/105_DelegatedTaskReadIndexes.ts";
import Migration0106 from "./Migrations/106_ThreadItemCounts.ts";
// T3's migrations 103-105 follow Scient's immutable migration sequence.
import Migration0107 from "./Migrations/107_IssueTrackerAdditionalScopes.ts";
import Migration0108 from "./Migrations/108_ProjectionProjectsTrackedFolders.ts";
import Migration0109 from "./Migrations/109_TaskFolders.ts";
// T3's migrations 106-107 follow Scient's immutable migration sequence.
import Migration0110 from "./Migrations/110_WorktreePathKeyIndex.ts";
import Migration0111 from "./Migrations/111_DeferredSlashCommandIndex.ts";
// T3's migrations 108-110 follow Scient's immutable migration sequence.
import Migration0112 from "./Migrations/112_AgentFeedback.ts";
import Migration0113 from "./Migrations/113_IssueTrackerAccounts.ts";
import Migration0114 from "./Migrations/114_Workflows.ts";
// T3's migration 111 follows Scient's immutable migration sequence.
import Migration0115 from "./Migrations/115_SupersededRunAttemptIndex.ts";
// T3's migrations 112-116 follow Scient's immutable migration sequence.
import Migration0116 from "./Migrations/116_LayoutCommandApprovals.ts";
import Migration0117 from "./Migrations/117_WorkflowSkippedRuns.ts";
import Migration0118 from "./Migrations/118_WorkflowRunIndexes.ts";
import Migration0119 from "./Migrations/119_WorkflowRunTags.ts";
import Migration0120 from "./Migrations/120_ForkHistoryMembership.ts";
// T3's migrations 117-119 follow Scient's immutable migration sequence.
import Migration0121 from "./Migrations/121_WorkflowMailSender.ts";
import Migration0122 from "./Migrations/122_WorkflowPools.ts";
import Migration0123 from "./Migrations/123_WorkflowRunSubject.ts";
import Migration0124 from "./Migrations/124_GuardMessageSearchTriggers.ts";
import Migration0125 from "./Migrations/125_PeerLinkReachabilityErrors.ts";
// T3's migration 121 follows Scient's immutable migration sequence.
import Migration0126 from "./Migrations/126_AgentFeedbackErrorCode.ts";
// T3 migration 122 follows the immutable Scient ledger.
import Migration0127 from "./Migrations/127_WorkflowOpenedRunReceipts.ts";
// T3 migrations 123-124 follow the immutable Scient ledger.
import Migration0128 from "./Migrations/128_WorkflowRunTagIndex.ts";
import Migration0129 from "./Migrations/129_PullRequestThreadIndex.ts";
// T3 migrations 125-127 follow the immutable Scient ledger.
import Migration0130 from "./Migrations/130_WorkflowRunReferenceLookup.ts";
import Migration0131 from "./Migrations/131_ScheduledTaskPendingOutcome.ts";
import Migration0132 from "./Migrations/132_ScheduledRunPromptIndex.ts";
import Migration0133 from "./Migrations/133_RunRestartContinuationIndex.ts";
import Migration0134 from "./Migrations/134_PendingSettleScripts.ts";
import Migration0135 from "./Migrations/135_CleanMessageSearchIndex.ts";
import Migration0136 from "./Migrations/136_WorkflowRunResultPreviews.ts";
// T3's migrations 132 and 133 are renumbered to 137 and 138 because Scient's migration IDs are immutable.
import Migration0137 from "./Migrations/137_DropCommandReceiptSequenceIndex.ts";
import Migration0138 from "./Migrations/138_StripStoredToolOutputImageBytes.ts";
// T3's migration 134 is renumbered to 139 because Scient's migration IDs are immutable.
import Migration0139 from "./Migrations/139_RefreshLinkLabelSearchText.ts";
import Migration0140 from "./Migrations/140_ScheduledTaskGateScript.ts";
// T3 migration 136 follows the shipped scheduled-task gate.
import Migration0141 from "./Migrations/141_DropUnusedNodeAndTurnItemIndexes.ts";
import Migration0142 from "./Migrations/142_ScheduledTaskOrigin.ts";
// T3's migration 137 is renumbered to 143 because Scient's migration IDs are immutable.
import Migration0143 from "./Migrations/143_EffectClaimIndex.ts";
import Migration0144 from "./Migrations/144_ActiveShellIndexDelegatedFrom.ts";
import Migration0145 from "./Migrations/145_TurnItemFoldPlanningIndexes.ts";
import Migration0146 from "./Migrations/146_LimitRecoveryWakeIndex.ts";
import Migration0147 from "./Migrations/147_PendingHandoffIndex.ts";
import Migration0148 from "./Migrations/148_ThreadWorktreeLookupIndex.ts";
import Migration0149 from "./Migrations/149_IssueThreadIndex.ts";
// T3's migrations 144-146 are renumbered to 150-152 because Scient already recorded 144-149.
import Migration0150 from "./Migrations/150_ScheduledTaskSendMode.ts";
import Migration0151 from "./Migrations/151_SubagentResultTransferIndex.ts";
import Migration0152 from "./Migrations/152_EffectOutboxPruneIndex.ts";
// T3's migration 147 is renumbered to 153 because Scient already recorded 147-152.
import Migration0153 from "./Migrations/153_WorkflowStepThreadIndex.ts";
import Migration0154 from "./Migrations/154_PackedHistory.ts";
import Migration0155 from "./Migrations/155_FramedHandoffs.ts";
import Migration0156 from "./Migrations/156_PackedHistoryGuards.ts";
import Migration0157 from "./Migrations/157_HomeWidgets.ts";
import Migration0158 from "./Migrations/158_HomeWidgetInlineWorkOutput.ts";
import Migration0159 from "./Migrations/159_PackedImportEvents.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — immutable owned migration identities.
import { scientMigrationLedgerProblem } from "./scientMigrationLedger.ts";
// SCIENT-FORK:END

export const migrationEntries = [
  [1, "OrchestrationEvents", Migration0001],
  [2, "OrchestrationCommandReceipts", Migration0002],
  [3, "CheckpointDiffBlobs", Migration0003],
  [4, "ProviderSessionRuntime", Migration0004],
  [5, "Projections", Migration0005],
  [6, "ProjectionThreadSessionRuntimeModeColumns", Migration0006],
  [7, "ProjectionThreadMessageAttachments", Migration0007],
  [8, "ProjectionThreadActivitySequence", Migration0008],
  [9, "ProviderSessionRuntimeMode", Migration0009],
  [10, "ProjectionThreadsRuntimeMode", Migration0010],
  [11, "OrchestrationThreadCreatedRuntimeMode", Migration0011],
  [12, "ProjectionThreadsInteractionMode", Migration0012],
  [13, "ProjectionThreadProposedPlans", Migration0013],
  [14, "ProjectionThreadProposedPlanImplementation", Migration0014],
  [15, "ProjectionTurnsSourceProposedPlan", Migration0015],
  [16, "CanonicalizeModelSelections", Migration0016],
  [17, "ProjectionThreadsArchivedAt", Migration0017],
  [18, "ProjectionThreadsArchivedAtIndex", Migration0018],
  [19, "ProjectionSnapshotLookupIndexes", Migration0019],
  [20, "AuthAccessManagement", Migration0020],
  [21, "AuthSessionClientMetadata", Migration0021],
  [22, "AuthSessionLastConnectedAt", Migration0022],
  [23, "ProjectionThreadShellSummary", Migration0023],
  [24, "BackfillProjectionThreadShellSummary", Migration0024],
  [25, "CleanupInvalidProjectionPendingApprovals", Migration0025],
  [26, "CanonicalizeModelSelectionOptions", Migration0026],
  [27, "ProviderSessionRuntimeInstanceId", Migration0027],
  [28, "ProjectionThreadSessionInstanceId", Migration0028],
  [29, "ProjectionThreadDetailOrderingIndexes", Migration0029],
  [30, "ProjectionThreadShellArchiveIndexes", Migration0030],
  [31, "AuthAuthorizationScopes", Migration0031],
  [32, "AuthPairingProofKeyThumbprint", Migration0032],
  [33, "ProjectionThreadsSettled", Migration0033],
  [34, "ProjectionThreadsSnoozed", Migration0034],
  [35, "ProjectionThreadTitleRegeneration", Migration0035],
  [36, "ProjectionThreadsPinned", Migration0036],
  [37, "ProjectionTurnsKeysetIndex", Migration0037],
  [38, "ProjectionThreadsPinOrderKey", Migration0038],
  [39, "ProjectionProjectsDefaultThreadEnvMode", Migration0039],
  [40, "ProjectionProjectFaviconPath", Migration0040],
  [41, "ProjectlessThreads", Migration0041],
  [42, "AuthSessionClientConnection", Migration0042],
  [43, "RetireProjectlessThreads", Migration0043],
  [44, "ProjectionThreadLinkedPullRequest", Migration0044],
  [45, "ProjectionThreadsUnsettledAt", Migration0045],
  [46, "ClearAutomaticProjectModelDefaults", Migration0046],
  [47, "ProjectionProjectsAutoPull", Migration0047],
  [48, "RepairAutomaticSettlementTimestamps", Migration0048],
  [49, "ProjectionProjectIcon", Migration0049],
  // 50 was used by the retired development-only ProjectionSessionErrorReason.
  // Never reuse recorded IDs: the runner advances past the highest recorded ID.
  [51, "ProjectionThreadBranchPullRequest", Migration0051],
  [52, "ProjectionThreadsActiveOrderKey", Migration0052],
  // T3's migration 50 follows Scient's immutable history at the next free ID.
  [53, "ProjectionThreadPullRequests", Migration0053],
  // T3's migration 51 follows Scient's immutable migration sequence.
  [54, "ProjectionThreadMessageContext", Migration0054],
  // T3's migration 52 follows Scient's immutable migration sequence.
  [55, "ProjectionThreadTitleState", Migration0055],
  // T3's migration 53 follows Scient's immutable migration sequence.
  [56, "PullRequestFilesViewed", Migration0056],
  // T3's migration 54 follows Scient's immutable migration sequence.
  [57, "ProjectionThreadsAutoSettleDisabledAt", Migration0057],
  // SCIENT-FORK:START — durable thread section membership.
  [58, "ProjectionThreadSections", Migration0058],
  // SCIENT-FORK:END
  // T3's migration 55 lands at the next free ID. Scient already recorded 055 and
  // 056, and a recorded ID is immutable: reusing one would silently skip this
  // migration on every existing database.
  [59, "OrchestrationV2", Migration0059],
  // T3's migration 56 follows Scient's immutable migration sequence.
  [60, "RemoveRedundantProjectionIndexes", Migration0060],
  [61, "ScheduledTaskWebhooks", Migration0061],
  [62, "WebhookRelayDeliveries", Migration0062],
  [63, "McpAppModelContext", Migration0063],
  [64, "ThreadSnapshotWindowIndexes", Migration0064],
  [65, "PullRequestReviewGuides", Migration0065],
  [66, "ThreadFailureLookupIndex", Migration0066],
  [67, "DropUnusedV1Projections", Migration0067],
  // SCIENT-FORK:START — immutable migration numbering.
  [68, "CanonicalizeThreadPullRequestLinks", Migration0068],
  [69, "CodexUsageNativeTurnIndex", Migration0069],
  [70, "RepairClientSettlementTimestamps", Migration0070],
  [71, "WebhookDedupe", Migration0071],
  [72, "ShellStopRequestIndex", Migration0072],
  // T3's migration 69 follows Scient's immutable migration sequence.
  [73, "ThreadMessageSearch", Migration0073],
  // T3's migrations 70-72 follow Scient's immutable migration sequence.
  [74, "PeerLinks", Migration0074],
  [75, "PeerLinkFence", Migration0075],
  [76, "WaitingLinkRequestIndex", Migration0076],
  // T3's migration 73 follows Scient's immutable migration sequence.
  [77, "ActiveTurnItemIndexes", Migration0077],
  [78, "ExcludeAttachmentPlaceholdersFromSearch", Migration0078],
  [79, "SubagentDeliveryState", Migration0079],
  [80, "ProjectionProjectsPinArchive", Migration0080],
  // T3's migration 77 follows Scient's immutable migration sequence.
  [81, "RepairBooleanSettledOverride", Migration0081],
  // T3's migration 78 follows Scient's immutable migration sequence.
  [82, "DropOrchestrationEventCorrelationIndex", Migration0082],
  // T3's migration 79 follows Scient's immutable migration sequence.
  [83, "DelegatedRecoveryIndexes", Migration0083],
  // T3's migration 80 follows Scient's immutable migration sequence.
  [84, "ScheduledTaskThreadMode", Migration0084],
  // T3's migrations 81-82 follow Scient's immutable migration sequence.
  [85, "ProjectionMessageSearchText", Migration0085],
  [86, "TurnItemConversationIndex", Migration0086],
  // T3's migrations 83-86 follow Scient's immutable migration sequence.
  [87, "CommandReadIndexes", Migration0087],
  [88, "LastExecutedRunIndex", Migration0088],
  [89, "TurnItemCounts", Migration0089],
  [90, "QueuedTurnInputIndex", Migration0090],
  // T3's migrations 87-89 follow Scient's immutable migration sequence.
  [91, "ProjectionProjectsCustomTitle", Migration0091],
  [92, "TurnItemTypeStatusIndex", Migration0092],
  [93, "ShellThreadReadIndexes", Migration0093],
  // T3's migrations 90-91 follow Scient's immutable migration sequence.
  [94, "AuthConnectDevices", Migration0094],
  [95, "AuthConnectDeniedRequests", Migration0095],
  // T3's migrations 92-94 follow Scient's immutable migration sequence.
  [96, "QueuedTurnInputIndexJsonValid", Migration0096],
  [97, "ProviderTurnAttemptIndex", Migration0097],
  [98, "TurnItemMessageOrdinalIndex", Migration0098],
  // T3's migration 95 follows Scient's immutable migration sequence.
  [99, "TurnItemInlineWorkOutput", Migration0099],
  // T3's migration 96 follows Scient's immutable migration sequence.
  [100, "RepairStaleTitleRegeneration", Migration0100],
  // T3's migrations 97-98 follow Scient's immutable migration sequence.
  [101, "IssueTrackerBindings", Migration0101],
  [102, "ActiveShellIndexIndexes", Migration0102],
  // T3's migration 99 follows Scient's immutable migration sequence.
  [103, "BackgroundRecoveryIndexes", Migration0103],
  // T3's migrations 100-102 follow Scient's immutable migration sequence.
  [104, "TurnStartReadIndexes", Migration0104],
  [105, "DelegatedTaskReadIndexes", Migration0105],
  [106, "ThreadItemCounts", Migration0106],
  // T3's migrations 103-105 follow Scient's immutable migration sequence.
  [107, "IssueTrackerAdditionalScopes", Migration0107],
  [108, "ProjectionProjectsTrackedFolders", Migration0108],
  [109, "TaskFolders", Migration0109],
  // T3's migrations 106-107 follow Scient's immutable migration sequence.
  [110, "WorktreePathKeyIndex", Migration0110],
  [111, "DeferredSlashCommandIndex", Migration0111],
  // T3's migrations 108-110 follow Scient's immutable migration sequence.
  [112, "AgentFeedback", Migration0112],
  [113, "IssueTrackerAccounts", Migration0113],
  [114, "Workflows", Migration0114],
  // T3's migration 111 follows Scient's immutable migration sequence.
  [115, "SupersededRunAttemptIndex", Migration0115],
  // T3's migrations 112-116 follow Scient's immutable migration sequence.
  [116, "LayoutCommandApprovals", Migration0116],
  [117, "WorkflowSkippedRuns", Migration0117],
  [118, "WorkflowRunIndexes", Migration0118],
  [119, "WorkflowRunTags", Migration0119],
  [120, "ForkHistoryMembership", Migration0120],
  // T3's migrations 117-119 follow Scient's immutable migration sequence.
  [121, "WorkflowMailSender", Migration0121],
  [122, "WorkflowPools", Migration0122],
  [123, "WorkflowRunSubject", Migration0123],
  [124, "GuardMessageSearchTriggers", Migration0124],
  [125, "PeerLinkReachabilityErrors", Migration0125],
  // T3's migration 121 follows Scient's immutable migration sequence.
  [126, "AgentFeedbackErrorCode", Migration0126],
  [127, "WorkflowOpenedRunReceipts", Migration0127],
  // T3's migrations 123-124 follow Scient's immutable migration sequence.
  [128, "WorkflowRunTagIndex", Migration0128],
  [129, "PullRequestThreadIndex", Migration0129],
  // T3's migrations 125-127 follow Scient's immutable migration sequence.
  [130, "WorkflowRunReferenceLookup", Migration0130],
  [131, "ScheduledTaskPendingOutcome", Migration0131],
  [132, "ScheduledRunPromptIndex", Migration0132],
  [133, "RunRestartContinuationIndex", Migration0133],
  [134, "PendingSettleScripts", Migration0134],
  // T3's migrations 130-131 follow Scient's immutable migration sequence.
  [135, "CleanMessageSearchIndex", Migration0135],
  [136, "WorkflowRunResultPreviews", Migration0136],
  [137, "DropCommandReceiptSequenceIndex", Migration0137],
  [138, "StripStoredToolOutputImageBytes", Migration0138],
  // T3's migration 134 follows Scient's immutable migration sequence.
  [139, "RefreshLinkLabelSearchText", Migration0139],
  [140, "ScheduledTaskGateScript", Migration0140],
  [141, "DropUnusedNodeAndTurnItemIndexes", Migration0141],
  [142, "ScheduledTaskOrigin", Migration0142],
  [143, "EffectClaimIndex", Migration0143],
  [144, "ActiveShellIndexDelegatedFrom", Migration0144],
  [145, "TurnItemFoldPlanningIndexes", Migration0145],
  [146, "LimitRecoveryWakeIndex", Migration0146],
  [147, "PendingHandoffIndex", Migration0147],
  [148, "ThreadWorktreeLookupIndex", Migration0148],
  [149, "IssueThreadIndex", Migration0149],
  // T3's migrations 144-146 follow Scient's immutable migration sequence.
  [150, "ScheduledTaskSendMode", Migration0150],
  [151, "SubagentResultTransferIndex", Migration0151],
  [152, "EffectOutboxPruneIndex", Migration0152],
  // T3's migration 147 follows Scient's immutable migration sequence.
  [153, "WorkflowStepThreadIndex", Migration0153],
  [154, "PackedHistory", Migration0154],
  [155, "FramedHandoffs", Migration0155],
  [156, "PackedHistoryGuards", Migration0156],
  [157, "HomeWidgets", Migration0157],
  [158, "HomeWidgetInlineWorkOutput", Migration0158],
  [159, "PackedImportEvents", Migration0159],
  // SCIENT-FORK:END
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

// Each of these scans or rewrites every turn item, event, or message: 145 took 38s on a 10 GB
// database while the rest took milliseconds. Startup screens warn before these, so tag new ones.
// SCIENT-FORK:START — T3's long migrations at their ids in Scient's immutable ledger
// (T3 60, 62, 64, 66, 68, 69, 72, 73, 81, 82, 85, 86, 88, 92, 94, 95, 99, 130, 133, 134, 139).
const LONG_MIGRATION_IDS: ReadonlySet<number> = new Set([
  64, 66, 68, 70, 72, 73, 76, 77, 85, 86, 89, 90, 92, 96, 98, 99, 103, 135, 138, 139, 145, 158,
]);
// SCIENT-FORK:END

const makeMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      migrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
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
    return yield* new Migrator.MigrationError({ kind: "BadState", message: result.reason });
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
    for (const [index, [id, name]] of pending.entries()) {
      const step = {
        current: index + 1,
        total: pending.length,
        ...(LONG_MIGRATION_IDS.has(id) ? { long: true } : {}),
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
      executedMigrations.push(...(yield* run({ loader: makeMigrationLoader(id) })));
    }
  }).pipe(
    Effect.ensuring(Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void),
  );
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));

  return executedMigrations;
});
