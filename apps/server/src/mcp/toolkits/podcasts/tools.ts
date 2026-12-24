import type { OperationCapability } from "@scientfactory/operations";
import { PodcastNarrationError } from "@t3tools/contracts/scient/chatGptDictation";
import * as Effect from "effect/Effect";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { accountSessionScope } from "../../../scient/accounts/agent/scope.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { consumeAgentWorkspace } from "../../../scient/operations/AgentWorkspaceScope.ts";
import { PodcastJobs } from "../../../scient/podcast/PodcastJobs.ts";
import {
  PodcastCreate,
  PodcastEdit,
  PodcastEpisode,
  PodcastJobResult,
  PodcastList,
  PodcastListResult,
  PodcastRead,
  PodcastStart,
} from "../../../scient/podcast/podcastEpisodeSchemas.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { McpInvocationContext, requireThreadScope } from "../../McpInvocationContext.ts";
import { ScientOperation } from "../../ScientOperationTool.ts";

const schemas = {
  failure: PodcastNarrationError,
  dependencies: [AgentInvocationContext, WorkspaceBindingResolver, PodcastJobs],
};
const writeSchemas = {
  ...schemas,
  dependencies: [...schemas.dependencies, McpInvocationContext],
};
const operation = (name: string, ...requiredCapabilities: OperationCapability[]) =>
  ({ id: `podcasts.${name}`, scope: "workspace", requiredCapabilities }) as const;
const create = Tool.make("scient_podcast_create", {
  ...writeSchemas,
  parameters: PodcastCreate,
  success: PodcastEpisode,
  description:
    "Save a written podcast script as a new episode in this project. Optionally include project-relative source files, language, duration and speaker count. Two-speaker scripts use Host 1: and Host 2:.",
}).annotate(ScientOperation, operation("create", "podcasts:read", "podcasts:write"));

const list = Tool.make("scient_podcast_list", {
  ...schemas,
  parameters: PodcastList,
  success: PodcastListResult,
  description:
    "List up to 25 saved podcast scripts and recordings in this project. Pass nextOffset as offset for another page.",
})
  .annotate(Tool.Readonly, true)
  .annotate(ScientOperation, operation("list", "podcasts:read"));

const read = Tool.make("scient_podcast_read", {
  ...schemas,
  parameters: PodcastRead,
  success: PodcastEpisode,
  description:
    "Read a saved Scient podcast script and its settings. Use its scriptPath and revision to edit or narrate it.",
})
  .annotate(Tool.Readonly, true)
  .annotate(ScientOperation, operation("read", "podcasts:read"));

const edit = Tool.make("scient_podcast_edit", {
  ...writeSchemas,
  parameters: PodcastEdit,
  success: PodcastEpisode,
  description:
    "Save a revised podcast script as a new version of the same episode. Supply the revision returned by read. The previous script and recording remain available.",
}).annotate(ScientOperation, operation("edit", "podcasts:read", "podcasts:write"));

const start = Tool.make("scient_podcast_start", {
  ...writeSchemas,
  dependencies: [...writeSchemas.dependencies, ProjectionStoreV2],
  parameters: PodcastStart,
  success: PodcastJobResult,
  description:
    "Start background narration for the saved script and revision. Defaults to local Phonon. Provider grok narrates English with the Grok sign-in in Scient Agent. A cloud provider and configured engineId send the script to that provider. Starting again publishes audio already narrated for this revision.",
})
  .annotate(Tool.OpenWorld, true)
  .annotate(
    ScientOperation,
    operation("start", "podcasts:read", "podcasts:write", "podcasts:narrate"),
  );

const cancel = Tool.make("scient_podcast_cancel", {
  ...writeSchemas,
  parameters: PodcastRead,
  success: PodcastJobResult,
  description:
    "Stop the narration job for this podcast script while keeping the saved script. A save already in progress completes.",
}).annotate(ScientOperation, operation("cancel", "podcasts:read", "podcasts:write"));

const status = Tool.make("scient_podcast_status", {
  ...schemas,
  parameters: PodcastRead,
  success: PodcastJobResult,
  description:
    "Check shared narration progress and the verified MP3 path for this podcast script. A null job means it has no server narration job.",
})
  .annotate(Tool.Readonly, true)
  .annotate(ScientOperation, operation("status", "podcasts:read"));

export const ScientPodcastsToolkit = Toolkit.make(create, list, read, edit, start, cancel, status);

// Episodes belong to the project's main workspace, also when a worktree chat manages them.
const currentProject = Effect.fn("ScientPodcasts.project")(function* () {
  const { binding } = yield* consumeAgentWorkspace().pipe(
    Effect.mapError((error) => new PodcastNarrationError({ detail: error.message })),
  );
  return { projectId: binding.hostProjectId };
});

const writableProject = Effect.fn("ScientPodcasts.writableProject")(function* () {
  const caller = yield* McpInvocationContext;
  yield* Effect.mapError(
    requireThreadScope(caller, "Manage a project podcast"),
    (error) => new PodcastNarrationError({ detail: error.message }),
  );
  // As for other tools, only a read-only client is limited; the thread's modes are the agent's.
  if (caller.client?.access === "read-only")
    return yield* new PodcastNarrationError({
      detail: "This session can only read project podcasts.",
    });
  return yield* currentProject();
});

export const ScientPodcastsToolkitHandlersLive = ScientPodcastsToolkit.toLayer({
  scient_podcast_create: Effect.fn("ScientPodcasts.create")(function* (input) {
    return yield* (yield* PodcastJobs).create(yield* writableProject(), input);
  }),
  scient_podcast_list: Effect.fn("ScientPodcasts.list")(function* (input) {
    return yield* (yield* PodcastJobs).list(yield* currentProject(), input);
  }),
  scient_podcast_read: Effect.fn("ScientPodcasts.read")(function* (input) {
    return yield* (yield* PodcastJobs).read(yield* currentProject(), input);
  }),
  scient_podcast_edit: Effect.fn("ScientPodcasts.edit")(function* (input) {
    return yield* (yield* PodcastJobs).edit(yield* writableProject(), input);
  }),
  scient_podcast_start: Effect.fn("ScientPodcasts.start")(function* (input) {
    const project = yield* writableProject();
    const actor = yield* accountSessionScope().pipe(
      Effect.mapError((error) => new PodcastNarrationError({ detail: error.message })),
    );
    return { job: yield* (yield* PodcastJobs).startSaved(project, input, actor) };
  }),
  scient_podcast_cancel: Effect.fn("ScientPodcasts.cancel")(function* (input) {
    return { job: yield* (yield* PodcastJobs).savedJob(yield* writableProject(), "cancel", input) };
  }),
  scient_podcast_status: Effect.fn("ScientPodcasts.status")(function* (input) {
    return { job: yield* (yield* PodcastJobs).savedJob(yield* currentProject(), "status", input) };
  }),
});
