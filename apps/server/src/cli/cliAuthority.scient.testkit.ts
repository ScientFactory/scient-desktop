import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { layerProjectCliCloneTracker } from "./projectCloneTracker.scient.ts";
import * as ServerSettings from "../serverSettings.ts";

/**
 * Scient's full command tree requires these execution authorities even when a
 * fixture invokes another subcommand. Their state belongs to a scoped test profile.
 */
export const layerCliAuthority = Layer.mergeAll(
  ThreadCommandExecutor.layer,
  layerProjectCliCloneTracker.pipe(
    Layer.provide(
      ServerSettings.layer.pipe(
        Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layerTest())),
      ),
    ),
    Layer.provide(FeatureFlags.layerTest()),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
    Layer.provide(
      ServerConfig.layerTest("/", { prefix: "scient-cli-authority-test-" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);
