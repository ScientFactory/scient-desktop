import {
  EnvironmentId,
  IsoDateTime,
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
    "List sidebar sections, their thread counts per project, and deletions you can undo. `__general__` holds unsectioned threads.",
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
    deleted: Schema.Array(
      Schema.Struct({
        sectionId: ThreadSectionId,
        name: Schema.String,
        deletedAt: IsoDateTime,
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
    "Change sidebar sections. Needs full access. reorder: pass every ID, with `__general__`. delete: only a section without unarchived threads. undo_delete: within 30 days.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: Schema.Literals(["create", "rename", "reorder", "delete", "undo_delete"]),
    projectId: Schema.optional(ProjectId),
    sectionId: Schema.optional(ThreadSectionId),
    name: Schema.optional(TrimmedNonEmptyString),
    orderedSectionIds: Schema.optional(Schema.Array(ThreadSectionId)),
  }),
  success: Schema.Union([
    Schema.Struct({
      status: Schema.Literals(["updated", "unchanged"]),
      sectionId: Schema.optionalKey(ThreadSectionId),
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
    "Move this project's threads to a sidebar section, or out with `__general__`. Omit `threadIds` for this thread.",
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
