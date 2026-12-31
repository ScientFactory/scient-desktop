import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PullRequestReviewGuide } from "@t3tools/contracts/pullRequestReviewGuide";
import * as Option from "effect/Option";
import * as ReviewGuides from "../PullRequestReviewGuides.ts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationEntries, runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" })));

layer("059_OrchestrationV2", (it) => {
  it.effect("preserves released migration ids and leaves retired migration 50 unused", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        migrationEntries.map(([id]) => id),
        Array.from({ length: 203 }, (_, index) => index + 1).filter((id) => id !== 50),
      );
    }),
  );

  it.effect("upgrades released schema 56 through the latest migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 56 });

      const executed = yield* runMigrations();
      assert.deepStrictEqual(executed, [
        [57, "ProjectionThreadsAutoSettleDisabledAt"],
        [58, "ProjectionThreadSections"],
        [59, "OrchestrationV2"],
        [60, "RemoveRedundantProjectionIndexes"],
        [61, "ScheduledTaskWebhooks"],
        [62, "WebhookRelayDeliveries"],
        [63, "McpAppModelContext"],
        [64, "ThreadSnapshotWindowIndexes"],
        [65, "PullRequestReviewGuides"],
        [66, "ThreadFailureLookupIndex"],
        [67, "DropUnusedV1Projections"],
        [68, "CanonicalizeThreadPullRequestLinks"],
        [69, "CodexUsageNativeTurnIndex"],
        [70, "RepairClientSettlementTimestamps"],
        [71, "WebhookDedupe"],
        [72, "ShellStopRequestIndex"],
        [73, "ThreadMessageSearch"],
        [74, "PeerLinks"],
        [75, "PeerLinkFence"],
        [76, "WaitingLinkRequestIndex"],
        [77, "ActiveTurnItemIndexes"],
        [78, "ExcludeAttachmentPlaceholdersFromSearch"],
        [79, "SubagentDeliveryState"],
        [80, "ProjectionProjectsPinArchive"],
        [81, "RepairBooleanSettledOverride"],
        [82, "DropOrchestrationEventCorrelationIndex"],
        [83, "DelegatedRecoveryIndexes"],
        [84, "ScheduledTaskThreadMode"],
        [85, "ProjectionMessageSearchText"],
        [86, "TurnItemConversationIndex"],
        [87, "CommandReadIndexes"],
        [88, "LastExecutedRunIndex"],
        [89, "TurnItemCounts"],
        [90, "QueuedTurnInputIndex"],
        [91, "ProjectionProjectsCustomTitle"],
        [92, "TurnItemTypeStatusIndex"],
        [93, "ShellThreadReadIndexes"],
        [94, "AuthConnectDevices"],
        [95, "AuthConnectDeniedRequests"],
        [96, "QueuedTurnInputIndexJsonValid"],
        [97, "ProviderTurnAttemptIndex"],
        [98, "TurnItemMessageOrdinalIndex"],
        [99, "TurnItemInlineWorkOutput"],
        [100, "RepairStaleTitleRegeneration"],
        [101, "IssueTrackerBindings"],
        [102, "ActiveShellIndexIndexes"],
        [103, "BackgroundRecoveryIndexes"],
        [104, "TurnStartReadIndexes"],
        [105, "DelegatedTaskReadIndexes"],
        [106, "ThreadItemCounts"],
        [107, "IssueTrackerAdditionalScopes"],
        [108, "ProjectionProjectsTrackedFolders"],
        [109, "TaskFolders"],
        [110, "WorktreePathKeyIndex"],
        [111, "DeferredSlashCommandIndex"],
        [112, "AgentFeedback"],
        [113, "IssueTrackerAccounts"],
        [114, "Workflows"],
        [115, "SupersededRunAttemptIndex"],
        [116, "LayoutCommandApprovals"],
        [117, "WorkflowSkippedRuns"],
        [118, "WorkflowRunIndexes"],
        [119, "WorkflowRunTags"],
        [120, "ForkHistoryMembership"],
        [121, "WorkflowMailSender"],
        [122, "WorkflowPools"],
        [123, "WorkflowRunSubject"],
        [124, "GuardMessageSearchTriggers"],
        [125, "PeerLinkReachabilityErrors"],
        [126, "AgentFeedbackErrorCode"],
        [127, "WorkflowOpenedRunReceipts"],
        [128, "WorkflowRunTagIndex"],
        [129, "PullRequestThreadIndex"],
        [130, "WorkflowRunReferenceLookup"],
        [131, "ScheduledTaskPendingOutcome"],
        [132, "ScheduledRunPromptIndex"],
        [133, "RunRestartContinuationIndex"],
        [134, "PendingSettleScripts"],
        [135, "CleanMessageSearchIndex"],
        [136, "WorkflowRunResultPreviews"],
        [137, "DropCommandReceiptSequenceIndex"],
        [138, "StripStoredToolOutputImageBytes"],
        [139, "RefreshLinkLabelSearchText"],
        [140, "ScheduledTaskGateScript"],
        [141, "DropUnusedNodeAndTurnItemIndexes"],
        [142, "ScheduledTaskOrigin"],
        [143, "EffectClaimIndex"],
        [144, "ActiveShellIndexDelegatedFrom"],
        [145, "TurnItemFoldPlanningIndexes"],
        [146, "LimitRecoveryWakeIndex"],
        [147, "PendingHandoffIndex"],
        [148, "ThreadWorktreeLookupIndex"],
        [149, "IssueThreadIndex"],
        [150, "ScheduledTaskSendMode"],
        [151, "SubagentResultTransferIndex"],
        [152, "EffectOutboxPruneIndex"],
        [153, "WorkflowStepThreadIndex"],
        [154, "PackedHistory"],
        [155, "FramedHandoffs"],
        [156, "PackedHistoryGuards"],
        [157, "HomeWidgets"],
        [158, "HomeWidgetInlineWorkOutput"],
        [159, "ActiveThreadGroupIndex"],
        [160, "WebhookTaskDueIndex"],
        [161, "GuestShareLookupIndex"],
        [162, "RunUpdatedEventIndex"],
        [163, "WorkflowRunsByWorkflowIndex"],
        [164, "WorkflowExpiryIndexes"],
        [165, "WorkflowRunningStepIndex"],
        [166, "FreshContextRunIndex"],
        [167, "WorkflowRunsParentWaitIndex"],
        [168, "LiveRunForkIndex"],
        [169, "ProjectSettledThreadsIndex"],
        [170, "TimelineHistoryReadIndexes"],
        [171, "LatestAnswerCandidates"],
        [172, "LegacyCommandReceiptsIndex"],
        [173, "ThreadMessageCjkSearch"],
        [174, "ProviderThreadNativeIdIndex"],
        [175, "ProviderTurnUsageIndex"],
        [176, "PendingMergeBackTransferIndex"],
        [177, "RemoteDelegatedTaskIndex"],
        [178, "TurnPlanningIndexes"],
        [179, "LiveWindowReadIndexes"],
        [180, "TaskFolderBaseBranch"],
        [181, "DeletedThreadWorktreeIndex"],
        [182, "PullRequestWatchCandidateIndex"],
        [183, "RemoteResultIndex"],
        [184, "DeletedThreadIndex"],
        [185, "RunProviderInstanceIndex"],
        [186, "WorkflowStepThreadIndexes"],
        [187, "ProviderAutoUpdateReleases"],
        [188, "ScheduledTaskCreatedFrom"],
        [189, "ContextHandoffWindowIndex"],
        [190, "ScopedMessageSearchThreadTriggers"],
        [191, "RefreshEscapeSearchText"],
        [192, "WorkflowStepMessage"],
        [193, "DeletedThreadCleanupClaims"],
        [194, "LatestAuthoredMessageIndex"],
        [195, "FewerEventIndexWrites"],
        [196, "ResumingMessageIndex"],
        [197, "RunningNativeSubagentIndex"],
        [198, "RefreshMultilineInlineCodeSearchText"],
        [199, "ActiveRoomIndex"],
        [200, "SharedSessionSubagentIndexes"],
        [201, "LaunchNotices"],
        [202, "SubagentThreadIndex"],
        [203, "RunInstanceExecutionOrder"],
      ]);
      assert.deepStrictEqual(yield* runMigrations(), []);

      const migrations = yield* sql<{
        readonly migration_id: number;
        readonly name: string;
      }>`
        SELECT migration_id, name
        FROM effect_sql_migrations
        WHERE migration_id >= 48
        ORDER BY migration_id
      `;
      assert.deepStrictEqual(migrations, [
        { migration_id: 48, name: "RepairAutomaticSettlementTimestamps" },
        { migration_id: 49, name: "ProjectionProjectIcon" },
        { migration_id: 51, name: "ProjectionThreadBranchPullRequest" },
        { migration_id: 52, name: "ProjectionThreadsActiveOrderKey" },
        { migration_id: 53, name: "ProjectionThreadPullRequests" },
        { migration_id: 54, name: "ProjectionThreadMessageContext" },
        { migration_id: 55, name: "ProjectionThreadTitleState" },
        { migration_id: 56, name: "PullRequestFilesViewed" },
        { migration_id: 57, name: "ProjectionThreadsAutoSettleDisabledAt" },
        { migration_id: 58, name: "ProjectionThreadSections" },
        { migration_id: 59, name: "OrchestrationV2" },
        { migration_id: 60, name: "RemoveRedundantProjectionIndexes" },
        { migration_id: 61, name: "ScheduledTaskWebhooks" },
        { migration_id: 62, name: "WebhookRelayDeliveries" },
        { migration_id: 63, name: "McpAppModelContext" },
        { migration_id: 64, name: "ThreadSnapshotWindowIndexes" },
        { migration_id: 65, name: "PullRequestReviewGuides" },
        { migration_id: 66, name: "ThreadFailureLookupIndex" },
        { migration_id: 67, name: "DropUnusedV1Projections" },
        { migration_id: 68, name: "CanonicalizeThreadPullRequestLinks" },
        { migration_id: 69, name: "CodexUsageNativeTurnIndex" },
        { migration_id: 70, name: "RepairClientSettlementTimestamps" },
        { migration_id: 71, name: "WebhookDedupe" },
        { migration_id: 72, name: "ShellStopRequestIndex" },
        { migration_id: 73, name: "ThreadMessageSearch" },
        { migration_id: 74, name: "PeerLinks" },
        { migration_id: 75, name: "PeerLinkFence" },
        { migration_id: 76, name: "WaitingLinkRequestIndex" },
        { migration_id: 77, name: "ActiveTurnItemIndexes" },
        { migration_id: 78, name: "ExcludeAttachmentPlaceholdersFromSearch" },
        { migration_id: 79, name: "SubagentDeliveryState" },
        { migration_id: 80, name: "ProjectionProjectsPinArchive" },
        { migration_id: 81, name: "RepairBooleanSettledOverride" },
        { migration_id: 82, name: "DropOrchestrationEventCorrelationIndex" },
        { migration_id: 83, name: "DelegatedRecoveryIndexes" },
        { migration_id: 84, name: "ScheduledTaskThreadMode" },
        { migration_id: 85, name: "ProjectionMessageSearchText" },
        { migration_id: 86, name: "TurnItemConversationIndex" },
        { migration_id: 87, name: "CommandReadIndexes" },
        { migration_id: 88, name: "LastExecutedRunIndex" },
        { migration_id: 89, name: "TurnItemCounts" },
        { migration_id: 90, name: "QueuedTurnInputIndex" },
        { migration_id: 91, name: "ProjectionProjectsCustomTitle" },
        { migration_id: 92, name: "TurnItemTypeStatusIndex" },
        { migration_id: 93, name: "ShellThreadReadIndexes" },
        { migration_id: 94, name: "AuthConnectDevices" },
        { migration_id: 95, name: "AuthConnectDeniedRequests" },
        { migration_id: 96, name: "QueuedTurnInputIndexJsonValid" },
        { migration_id: 97, name: "ProviderTurnAttemptIndex" },
        { migration_id: 98, name: "TurnItemMessageOrdinalIndex" },
        { migration_id: 99, name: "TurnItemInlineWorkOutput" },
        { migration_id: 100, name: "RepairStaleTitleRegeneration" },
        { migration_id: 101, name: "IssueTrackerBindings" },
        { migration_id: 102, name: "ActiveShellIndexIndexes" },
        { migration_id: 103, name: "BackgroundRecoveryIndexes" },
        { migration_id: 104, name: "TurnStartReadIndexes" },
        { migration_id: 105, name: "DelegatedTaskReadIndexes" },
        { migration_id: 106, name: "ThreadItemCounts" },
        { migration_id: 107, name: "IssueTrackerAdditionalScopes" },
        { migration_id: 108, name: "ProjectionProjectsTrackedFolders" },
        { migration_id: 109, name: "TaskFolders" },
        { migration_id: 110, name: "WorktreePathKeyIndex" },
        { migration_id: 111, name: "DeferredSlashCommandIndex" },
        { migration_id: 112, name: "AgentFeedback" },
        { migration_id: 113, name: "IssueTrackerAccounts" },
        { migration_id: 114, name: "Workflows" },
        { migration_id: 115, name: "SupersededRunAttemptIndex" },
        { migration_id: 116, name: "LayoutCommandApprovals" },
        { migration_id: 117, name: "WorkflowSkippedRuns" },
        { migration_id: 118, name: "WorkflowRunIndexes" },
        { migration_id: 119, name: "WorkflowRunTags" },
        { migration_id: 120, name: "ForkHistoryMembership" },
        { migration_id: 121, name: "WorkflowMailSender" },
        { migration_id: 122, name: "WorkflowPools" },
        { migration_id: 123, name: "WorkflowRunSubject" },
        { migration_id: 124, name: "GuardMessageSearchTriggers" },
        { migration_id: 125, name: "PeerLinkReachabilityErrors" },
        { migration_id: 126, name: "AgentFeedbackErrorCode" },
        { migration_id: 127, name: "WorkflowOpenedRunReceipts" },
        { migration_id: 128, name: "WorkflowRunTagIndex" },
        { migration_id: 129, name: "PullRequestThreadIndex" },
        { migration_id: 130, name: "WorkflowRunReferenceLookup" },
        { migration_id: 131, name: "ScheduledTaskPendingOutcome" },
        { migration_id: 132, name: "ScheduledRunPromptIndex" },
        { migration_id: 133, name: "RunRestartContinuationIndex" },
        { migration_id: 134, name: "PendingSettleScripts" },
        { migration_id: 135, name: "CleanMessageSearchIndex" },
        { migration_id: 136, name: "WorkflowRunResultPreviews" },
        { migration_id: 137, name: "DropCommandReceiptSequenceIndex" },
        { migration_id: 138, name: "StripStoredToolOutputImageBytes" },
        { migration_id: 139, name: "RefreshLinkLabelSearchText" },
        { migration_id: 140, name: "ScheduledTaskGateScript" },
        { migration_id: 141, name: "DropUnusedNodeAndTurnItemIndexes" },
        { migration_id: 142, name: "ScheduledTaskOrigin" },
        { migration_id: 143, name: "EffectClaimIndex" },
        { migration_id: 144, name: "ActiveShellIndexDelegatedFrom" },
        { migration_id: 145, name: "TurnItemFoldPlanningIndexes" },
        { migration_id: 146, name: "LimitRecoveryWakeIndex" },
        { migration_id: 147, name: "PendingHandoffIndex" },
        { migration_id: 148, name: "ThreadWorktreeLookupIndex" },
        { migration_id: 149, name: "IssueThreadIndex" },
        { migration_id: 150, name: "ScheduledTaskSendMode" },
        { migration_id: 151, name: "SubagentResultTransferIndex" },
        { migration_id: 152, name: "EffectOutboxPruneIndex" },
        { migration_id: 153, name: "WorkflowStepThreadIndex" },
        { migration_id: 154, name: "PackedHistory" },
        { migration_id: 155, name: "FramedHandoffs" },
        { migration_id: 156, name: "PackedHistoryGuards" },
        { migration_id: 157, name: "HomeWidgets" },
        { migration_id: 158, name: "HomeWidgetInlineWorkOutput" },
        { migration_id: 159, name: "ActiveThreadGroupIndex" },
        { migration_id: 160, name: "WebhookTaskDueIndex" },
        { migration_id: 161, name: "GuestShareLookupIndex" },
        { migration_id: 162, name: "RunUpdatedEventIndex" },
        { migration_id: 163, name: "WorkflowRunsByWorkflowIndex" },
        { migration_id: 164, name: "WorkflowExpiryIndexes" },
        { migration_id: 165, name: "WorkflowRunningStepIndex" },
        { migration_id: 166, name: "FreshContextRunIndex" },
        { migration_id: 167, name: "WorkflowRunsParentWaitIndex" },
        { migration_id: 168, name: "LiveRunForkIndex" },
        { migration_id: 169, name: "ProjectSettledThreadsIndex" },
        { migration_id: 170, name: "TimelineHistoryReadIndexes" },
        { migration_id: 171, name: "LatestAnswerCandidates" },
        { migration_id: 172, name: "LegacyCommandReceiptsIndex" },
        { migration_id: 173, name: "ThreadMessageCjkSearch" },
        { migration_id: 174, name: "ProviderThreadNativeIdIndex" },
        { migration_id: 175, name: "ProviderTurnUsageIndex" },
        { migration_id: 176, name: "PendingMergeBackTransferIndex" },
        { migration_id: 177, name: "RemoteDelegatedTaskIndex" },
        { migration_id: 178, name: "TurnPlanningIndexes" },
        { migration_id: 179, name: "LiveWindowReadIndexes" },
        { migration_id: 180, name: "TaskFolderBaseBranch" },
        { migration_id: 181, name: "DeletedThreadWorktreeIndex" },
        { migration_id: 182, name: "PullRequestWatchCandidateIndex" },
        { migration_id: 183, name: "RemoteResultIndex" },
        { migration_id: 184, name: "DeletedThreadIndex" },
        { migration_id: 185, name: "RunProviderInstanceIndex" },
        { migration_id: 186, name: "WorkflowStepThreadIndexes" },
        { migration_id: 187, name: "ProviderAutoUpdateReleases" },
        { migration_id: 188, name: "ScheduledTaskCreatedFrom" },
        { migration_id: 189, name: "ContextHandoffWindowIndex" },
        { migration_id: 190, name: "ScopedMessageSearchThreadTriggers" },
        { migration_id: 191, name: "RefreshEscapeSearchText" },
        { migration_id: 192, name: "WorkflowStepMessage" },
        { migration_id: 193, name: "DeletedThreadCleanupClaims" },
        { migration_id: 194, name: "LatestAuthoredMessageIndex" },
        { migration_id: 195, name: "FewerEventIndexWrites" },
        { migration_id: 196, name: "ResumingMessageIndex" },
        { migration_id: 197, name: "RunningNativeSubagentIndex" },
        { migration_id: 198, name: "RefreshMultilineInlineCodeSearchText" },
        { migration_id: 199, name: "ActiveRoomIndex" },
        { migration_id: 200, name: "SharedSessionSubagentIndexes" },
        { migration_id: 201, name: "LaunchNotices" },
        { migration_id: 202, name: "SubagentThreadIndex" },
        { migration_id: 203, name: "RunInstanceExecutionOrder" },
      ]);

      const tables = yield* sql<{ readonly name: string }>`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
          AND name IN (
            'orchestration_v2_projection_threads',
            'orchestration_v2_projection_subagents',
            'orchestration_v2_effect_outbox',
            'orchestration_v2_turn_item_positions',
            'orchestration_v2_projection_metadata',
            'orchestration_v2_projection_provider_session_bindings',
            'orchestration_v2_thread_launch_workflows',
            'orchestration_v2_legacy_imports',
            'scheduled_tasks',
            'scheduled_task_webhook_deliveries',
            'scheduled_task_webhook_relay_deliveries',
            'mcp_app_model_context'
          )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        tables.map(({ name }) => name),
        [
          "mcp_app_model_context",
          "orchestration_v2_effect_outbox",
          "orchestration_v2_legacy_imports",
          "orchestration_v2_projection_metadata",
          "orchestration_v2_projection_provider_session_bindings",
          "orchestration_v2_projection_subagents",
          "orchestration_v2_projection_threads",
          "orchestration_v2_thread_launch_workflows",
          "orchestration_v2_turn_item_positions",
          "scheduled_task_webhook_deliveries",
          "scheduled_task_webhook_relay_deliveries",
          "scheduled_tasks",
        ],
      );

      const eventColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_events)
      `;
      const receiptColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_command_receipts)
      `;
      const threadColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_v2_projection_threads)
      `;
      const subagentColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(orchestration_v2_projection_subagents)
      `;
      assert.ok(eventColumns.some(({ name }) => name === "application_event_version"));
      assert.ok(receiptColumns.some(({ name }) => name === "command_type"));
      assert.ok(threadColumns.some(({ name }) => name === "provider_instance_id"));
      assert.ok(subagentColumns.some(({ name }) => name === "driver"));
      assert.ok(subagentColumns.some(({ name }) => name === "provider_instance_id"));

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name
        FROM sqlite_master
        WHERE type = 'index'
          AND name IN (
            'idx_orchestration_events_application_high_water',
            'orchestration_events_v2_created_threads_idx',
            'orchestration_v2_projection_turn_items_shell_pending_idx'
          )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        indexes.map(({ name }) => name),
        [
          "idx_orchestration_events_application_high_water",
          "orchestration_events_v2_created_threads_idx",
          "orchestration_v2_projection_turn_items_shell_pending_idx",
        ],
      );
    }),
  );
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("065_PullRequestReviewGuides", (it) => {
  it.effect("upgrades the shipped webhook ledger and persists guides independently by host", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 64 });
      const before =
        yield* sql`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`;
      const webhookColumns = yield* sql`PRAGMA table_info(scheduled_tasks)`;
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 65 }), [
        [65, "PullRequestReviewGuides"],
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id <= 64 ORDER BY migration_id`,
        before,
      );
      assert.deepStrictEqual(yield* sql`PRAGMA table_info(scheduled_tasks)`, webhookColumns);
      const guide: PullRequestReviewGuide = {
        headSha: "fixture-head",
        generatedAt: "2026-10-12T00:00:00.000Z",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "fixture-model" },
        stops: [],
      };
      yield* Effect.gen(function* () {
        const repository = yield* ReviewGuides.PullRequestReviewGuideRepository;
        const key = { host: "github", repository: "fixture/repository", number: 1 };
        yield* repository.put(key, guide);
        yield* repository.put({ ...key, host: "gitlab" }, { ...guide, headSha: "other-host" });
        assert.deepStrictEqual(Option.getOrNull(yield* repository.get(key)), guide);
        assert.equal(
          Option.getOrNull(yield* repository.get({ ...key, host: "gitlab" }))?.headSha,
          "other-host",
        );
        yield* repository.put(key, { ...guide, headSha: "updated-head" });
        assert.equal(Option.getOrNull(yield* repository.get(key))?.headSha, "updated-head");
      }).pipe(Effect.provide(ReviewGuides.layer));
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 65 }), []);
    }),
  );
});
