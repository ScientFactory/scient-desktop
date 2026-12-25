import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as GitVcsDriver from "../src/vcs/GitVcsDriver.ts";
import * as AgentPullRequestEnds from "../src/orchestration-v2/AgentPullRequestEnds.ts";
import * as CommandOutputHub from "../src/orchestration-v2/CommandOutputHub.ts";
import type * as EventSink from "../src/orchestration-v2/EventSink.ts";
import type * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";

/** Scripted sessions run outside a git checkout, so no worktree branch is ever renamed. */
export const layerGitVcsDriverWithoutBranches = Layer.mock(GitVcsDriver.GitVcsDriver)({
  resolveBranchName: () => Effect.succeed(null),
});

/**
 * The services a session manager and its event ingestor need beyond a test's
 * own stores: the live command-output hub over those stores, a git driver that
 * never resolves a branch, and an empty record of agent-ended pull requests.
 */
export const layerProviderRuntimeTestServices = <E, R>(
  stores: Layer.Layer<EventSink.EventSinkV2 | ProjectionStore.ProjectionStoreV2, E, R>,
) =>
  Layer.mergeAll(
    AgentPullRequestEnds.layer,
    CommandOutputHub.layer.pipe(Layer.provide(stores)),
    layerGitVcsDriverWithoutBranches,
  );
