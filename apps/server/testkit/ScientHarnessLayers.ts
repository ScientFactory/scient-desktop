/**
 * Services Scient's product adds to T3's orchestration test harnesses, so each T3 harness
 * provides one Scient layer instead of editing its own wiring.
 *
 * @module ScientHarnessLayers
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectCloneTracker from "../src/project/ProjectCloneTracker.ts";
import * as ProviderRegistry from "../src/provider/ProviderRegistry.ts";
import { makeProviderRegistryMock } from "../src/provider/testUtils/providerRegistryMock.ts";
import * as ThreadCommandExecutor from "../src/orchestration-v2/ThreadCommandExecutor.ts";
import { ThreadWorktreeRestore } from "../src/workspace/restoreMissingWorktree.ts";

/** A snapshot registry for recorded providers: an unexpected auth invalidation fails visibly. */
export const layerRecordedProviderRegistry = Layer.succeed(ProviderRegistry.ProviderRegistry, {
  ...makeProviderRegistryMock(),
  setProviderAuthenticationFailure: Effect.fn("ProviderRegistry.setProviderAuthenticationFailure")(
    function () {
      return Effect.die("Unexpected authentication invalidation in a recorded provider harness.");
    },
  ),
});

/** No project is being cloned: what Scient's project and thread services read in T3's tests. */
export const layerNoProjectClones = Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({
  get: () => Effect.succeed(null),
  discard: () => Effect.void,
});

/** No worktree goes missing: the restore T3's replay harness leaves provides to its graph. */
export const layerNoWorktreeRestore = Layer.mock(ThreadWorktreeRestore)({
  restore: () => Effect.void,
  restoreLeased: () => Effect.void,
  markSetupPending: () => Effect.void,
  pendingSetup: () => Effect.undefined,
  setupDone: () => Effect.void,
  runSetupOnce: (_worktreePath, setup) => setup,
});

/** What the platform layers of T3's runtime and project-upgrade tests also need in Scient. */
export const layerRuntimeHarness = Layer.mergeAll(
  layerRecordedProviderRegistry,
  layerNoProjectClones,
  ThreadCommandExecutor.layer,
);
