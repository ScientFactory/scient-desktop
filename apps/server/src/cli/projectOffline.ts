import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "../vcs/VcsProjectConfig.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { layerProjectService } from "../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";

const ProjectCliCloneTrackerLive = ProjectCloneTracker.layer.pipe(
  Layer.provide(
    SourceControlRepositoryService.layer.pipe(
      Layer.provideMerge(GitVcsDriver.layer),
      Layer.provide(
        SourceControlProviderRegistry.layer.pipe(
          Layer.provide(BuiltInDrivers.layer),
          Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer))),
        ),
      ),
    ),
  ),
  Layer.provide(GitVcsDriver.layer),
  Layer.provide(
    ServerSettings.layer.pipe(
      Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layer)),
    ),
  ),
  Layer.provide(VcsProcess.layer),
  Layer.provide(FetchHttpClient.layer),
);

/** Opens the database in this process. Import it lazily: it loads most of the server. */
export const layerProjectOffline = layerProjectService.pipe(
  Layer.provide(ProjectCliCloneTrackerLive),
  Layer.provideMerge(ProjectEnrichmentService.layer),
  Layer.provideMerge(RepositoryIdentityResolver.layer),
  Layer.provideMerge(
    ProjectFaviconResolver.layer.pipe(
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(T3ProjectFileLoader.layer),
    ),
  ),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(
    ServerSettings.layer.pipe(
      Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layer)),
    ),
  ),
  // Built after acquireServerOwnership; layerCliConfig would contend with this process's own lock.
  Layer.provideMerge(SqlitePersistence.layerConfig),
  Layer.provideMerge(FeatureFlags.layer),
);

export const projectService = Effect.service(ProjectService.ProjectService);
