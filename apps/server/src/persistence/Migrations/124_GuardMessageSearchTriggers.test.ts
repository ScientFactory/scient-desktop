import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

it.effect("refreshes installed search triggers on a profile already at migration 123", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 123 });

    // Restore the shipped insert definition: pre-guard triggers had no json_valid predicates.
    const [trigger] = yield* sql<{ sql: string }>`
      SELECT sql FROM sqlite_master WHERE name = 'orchestration_v2_message_search_insert'
    `;
    yield* sql`DROP TRIGGER orchestration_v2_message_search_insert`;
    yield* sql.unsafe(
      trigger!.sql
        .replace(/^\s*WHEN NOT json_valid\(new\.payload_json\) THEN NULL\s*$/mu, "")
        .replace(/^\s*AND json_valid\(new\.payload_json\)\s*$/gmu, "")
        .replace(/json_valid\(excluded_threads\.payload_json\) IS 1/gu, "1"),
    );
    const time = "2026-11-28T00:00:00.000Z";
    const insertThread = (id: string, payload: string) => sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json)
      VALUES (${id}, 'project-1', 'Thread', 'codex', 'full-access', 'default',
        ${time}, ${time}, ${payload})
    `;
    const insertMessage = (id: string, thread: string) => sql`
      INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
      VALUES (${id}, ${thread}, 'assistant', 0, ${time}, ${time}, '{"text":"needle"}')
    `;
    yield* insertThread("valid", "{}");
    yield* insertMessage("original", "valid");
    yield* insertThread("unreadable", "{not json");
    assert.isTrue(Result.isFailure(yield* Effect.result(insertMessage("new", "unreadable"))));

    assert.deepEqual(yield* runMigrations(), [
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
    yield* insertMessage("new", "unreadable");
    assert.deepEqual(
      yield* sql`
        SELECT messages.message_id FROM orchestration_v2_message_search AS search
        JOIN orchestration_v2_projection_messages AS messages ON messages.rowid = search.rowid
        WHERE orchestration_v2_message_search MATCH 'needle'
        ORDER BY messages.message_id
      `,
      [{ message_id: "new" }, { message_id: "original" }],
    );
    assert.deepEqual(yield* runMigrations(), []);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
