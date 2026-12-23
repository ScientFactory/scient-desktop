import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runMigrations } from "./Migrations.ts";
import { runScientMigrations } from "../orchestration-v2/scient-fork/scientMigrator.ts";

for (const previousId of [49, 50, 71] as const) {
  it.layer(Layer.fresh(NodeSqliteClient.layer({ filename: ":memory:" })))(
    `migration compatibility after ${previousId}`,
    (it) => {
      it.effect("runs every pending step without rewriting recorded history or session data", () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations({ toMigrationInclusive: previousId === 50 ? 49 : previousId });
          if (previousId === 50) {
            yield* sql`ALTER TABLE projection_thread_sessions ADD COLUMN last_error_reason TEXT`;
            yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
              VALUES (50, 'ProjectionSessionErrorReason')`;
          }
          if (previousId === 71) {
            // Startup always runs these first; Scient's migrations read projects through the
            // current store, which needs the columns 80, 91 and 108 add.
            yield* sql`ALTER TABLE projection_projects ADD COLUMN pinned_at TEXT`;
            yield* sql`ALTER TABLE projection_projects ADD COLUMN archived_at TEXT`;
            yield* sql`ALTER TABLE projection_projects
              ADD COLUMN has_custom_title INTEGER NOT NULL DEFAULT 0`;
            yield* sql`ALTER TABLE projection_projects
              ADD COLUMN tracked_folders_json TEXT NOT NULL DEFAULT '[]'`;
            yield* runScientMigrations(sql);
            yield* sql`ALTER TABLE projection_projects DROP COLUMN pinned_at`;
            yield* sql`ALTER TABLE projection_projects DROP COLUMN archived_at`;
            yield* sql`ALTER TABLE projection_projects DROP COLUMN has_custom_title`;
            yield* sql`ALTER TABLE projection_projects DROP COLUMN tracked_folders_json`;
          }
          const scientificBefore =
            previousId === 71
              ? yield* sql`SELECT * FROM scient_schema_migrations ORDER BY migration_id`
              : [];
          const historyBefore =
            yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
          yield* sql`INSERT INTO projection_thread_sessions
            (thread_id, status, provider_name, runtime_mode, last_error, updated_at)
            VALUES ('legacy', 'error', 'pi', 'full-access', 'Old error', '2026-09-06T00:00:00.000Z')`;

          const applied = yield* runMigrations();
          if (previousId === 71) {
            assert.deepStrictEqual(applied, [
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
            ]);
            assert.deepStrictEqual(
              yield* sql`SELECT * FROM scient_schema_migrations ORDER BY migration_id`,
              scientificBefore,
            );
            assert.deepStrictEqual(
              yield* sql`SELECT name FROM sqlite_master WHERE type = 'index'
                AND name = 'orchestration_v2_projection_turn_items_stop_request_idx'`,
              [{ name: "orchestration_v2_projection_turn_items_stop_request_idx" }],
            );
          }
          assert.deepStrictEqual(
            yield* sql`SELECT * FROM effect_sql_migrations
              WHERE migration_id <= ${previousId} ORDER BY migration_id`,
            historyBefore,
          );
          const rows = yield* sql`SELECT last_error, updated_at
            FROM projection_thread_sessions WHERE thread_id = 'legacy'`;
          assert.deepStrictEqual(rows, [
            { last_error: "Old error", updated_at: "2026-09-06T00:00:00.000Z" },
          ]);
          const completedLedger =
            yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
          yield* runMigrations();
          assert.deepStrictEqual(
            yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`,
            completedLedger,
          );
        }),
      );
    },
  );
}

it.layer(Layer.fresh(NodeSqliteClient.layer({ filename: ":memory:" })))(
  "migration ledger collisions",
  (it) => {
    it.effect(
      "refuses a conflicting recorded migration without rewriting the ledger or applying later steps",
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations({ toMigrationInclusive: 40 });
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (41, 'ForeignBuildMigration')`;
          const original = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
          assert.equal((yield* Effect.exit(runMigrations()))._tag, "Failure");
          assert.deepStrictEqual(
            yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`,
            original,
          );
          assert.deepStrictEqual(
            yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_v2_projection_threads'`,
            [],
          );
        }),
    );
  },
);
