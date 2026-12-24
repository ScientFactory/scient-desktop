import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "../vcs/VcsProjectConfig.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";

/** Offline project commands and their tests track clones without a running server. */
export const layerProjectCliCloneTracker = ProjectCloneTracker.layer.pipe(
  Layer.provide(
    SourceControlRepositoryService.layer.pipe(
      Layer.provide(GitVcsDriver.layer),
      Layer.provide(
        SourceControlProviderRegistry.layer.pipe(
          Layer.provide(BuiltInDrivers.layer),
          Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer))),
        ),
      ),
    ),
  ),
  Layer.provide(GitVcsDriver.layer),
  Layer.provide(VcsProcess.layer),
  Layer.provide(FetchHttpClient.layer),
);

export const layerOfflineCloneTracker = layerProjectCliCloneTracker.pipe(
  Layer.provide(FeatureFlags.layer),
);
