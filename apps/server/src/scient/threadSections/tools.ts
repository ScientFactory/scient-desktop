import {
  EnvironmentId,
  NonNegativeInt,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
  ThreadSectionId,
  ThreadSectionProjectRef,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";

const projectMembership = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  activeCount: NonNegativeInt,
  settledCount: NonNegativeInt,
});

const common = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext, ThreadManagementService, ServerSettingsService],
};

const List = Tool.make("scient_thread_sections_list", {
  ...common,
  description:
    "List the environment's sidebar sections, including General (__general__), in display order. Counts cover all non-archived threads, including older settled threads. Omit projectId to report cross-project usage relative to this thread's project. Outside a thread, an omitted project shows environment totals without a project comparison.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
  }),
  success: Schema.Struct({
    environmentId: EnvironmentId,
    projectId: Schema.NullOr(ProjectId),
    sections: Schema.Array(
      Schema.Struct({
        sectionId: ThreadSectionId,
        name: Schema.String,
        order: NonNegativeInt,
        createdInProjects: Schema.Array(ThreadSectionProjectRef),
        activeCount: NonNegativeInt,
        settledCount: NonNegativeInt,
        membership: Schema.Array(projectMembership),
        usedByOtherProjects: Schema.NullOr(Schema.Boolean),
      }),
    ),
  }),
  dependencies: [...common.dependencies, ProjectService],
})
  .annotate(Tool.Title, "List thread sections")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const Manage = Tool.make("scient_thread_sections_manage", {
  ...common,
  description:
    "Manage the environment's sidebar sections with full access. Use create with name and optional projectId, which defaults to this thread's project. Use rename with sectionId and name. For reorder, pass every section and __general__ once in orderedSectionIds. Delete requires an empty sectionId, so refile all non-archived threads first. Use undo_delete with the returned undoToken within 10 minutes in this session. General can only be reordered.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: Schema.Literals(["create", "rename", "reorder", "delete", "undo_delete"]),
    projectId: Schema.optional(ProjectId),
    sectionId: Schema.optional(ThreadSectionId),
    name: Schema.optional(TrimmedNonEmptyString),
    orderedSectionIds: Schema.optional(Schema.Array(ThreadSectionId)),
    undoToken: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Union([
    Schema.Struct({
      status: Schema.Literals(["updated", "unchanged"]),
      sectionId: Schema.optionalKey(ThreadSectionId),
      undoToken: Schema.optionalKey(Schema.String),
    }),
    Schema.Struct({
      status: Schema.Literal("occupied"),
      sectionId: ThreadSectionId,
      blockers: Schema.Array(
        Schema.Struct({
          ...projectMembership.fields,
          threadIds: Schema.optionalKey(Schema.Array(ThreadId)),
        }),
      ),
      next: Schema.String,
    }),
  ]),
  dependencies: [
    ...common.dependencies,
    ProjectService,
    SecureRandom.SecureRandom,
    ProviderSessionManagerV2,
  ],
})
  .annotate(Tool.Title, "Manage thread sections")
  .annotate(Tool.Destructive, true);

const Move = Tool.make("scient_thread_sections_move", {
  ...common,
  description:
    "Move threads into sectionId, or use __general__ for General. Omit threadIds to move this thread. Targets must live on one environment and thread callers can only move threads in their own project. Returns the outcome of each distinct thread ID. Filing keeps pin, settle, snooze, and activity state.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    sectionId: ThreadSectionId,
    threadIds: Schema.optional(
      Schema.Array(ThreadId).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    ),
  }),
  success: Schema.Struct({
    sectionId: ThreadSectionId,
    results: Schema.Array(
      Schema.Union([
        Schema.Struct({ threadId: ThreadId, status: Schema.Literals(["moved", "unchanged"]) }),
        Schema.Struct({
          threadId: ThreadId,
          status: Schema.Literal("failed"),
          failure: OrchestratorMcpFailure,
        }),
      ]),
    ),
  }),
  dependencies: [...common.dependencies, SecureRandom.SecureRandom, ProviderSessionManagerV2],
})
  .annotate(Tool.Title, "Move threads to a section")
  .annotate(Tool.Destructive, true);

export const ThreadSectionsToolkit = Toolkit.make(List, Manage, Move);
