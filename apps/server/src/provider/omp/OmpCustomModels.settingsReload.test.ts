import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AccountId } from "@t3tools/contracts/scient/accounts";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { customModelSettingsSource, ScientServerSettings } from "../../scientServerSettings.ts";
import * as ServerSettingsModule from "../../serverSettings.ts";
import { scientAgentTarget } from "../scient/ScientAgentTarget.ts";
import { makeOmpCustomModelsClientFactory } from "./OmpCustomModels.ts";
import * as OmpExecutableGate from "./OmpExecutableGate.ts";
import type { OmpRpcProcess } from "./OmpRpcProcess.ts";

const layer = ServerSettingsModule.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-agent-settings-" })),
  ),
  Layer.provideMerge(OmpExecutableGate.layer),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);
const instanceId = ProviderInstanceId.make("scient");
const accountId = AccountId.make("acc_router_test");

it.live("an unrelated settings save leaves an agent on a linked account key running", () =>
  Effect.gen(function* () {
    const settings = yield* ServerSettingsModule.ServerSettingsService;
    const scient = yield* ScientServerSettings;
    const config = yield* ServerConfig.ServerConfig;
    const saved = yield* scient.saveCustomModel({
      revision: 0,
      connection: {
        id: "router",
        name: "Router",
        protocol: "openai-completions",
        baseUrl: "https://example.test/v1",
        models: [
          {
            id: "model",
            modelId: "model",
            name: "Model",
            configurationMode: "manual",
            contextWindow: 32_000,
            maxOutputTokens: 2_048,
            images: false,
            reasoning: false,
            instanceIds: [instanceId],
          },
        ],
      },
    });
    const accounts = scient.customModelAccounts!;
    yield* accounts.setBinding(saved.connections[0]!, { accountId, credentialId: null });
    // The Accounts service installs its resolver like this at every server start.
    const resolved = yield* Queue.unbounded<void>();
    const keyRead = yield* Deferred.make<void>();
    let blockKeyReads = false;
    yield* accounts.install(
      () =>
        Queue.offer(resolved, undefined).pipe(
          Effect.andThen(
            Effect.suspend(() => (blockKeyReads ? Deferred.await(keyRead) : Effect.void)),
          ),
          Effect.as({ token: Redacted.make("synthetic-key-0123456789") }),
        ),
      Effect.void,
    );

    let shutdowns = 0;
    const stopped = yield* Deferred.make<void>();
    const factory = yield* makeOmpCustomModelsClientFactory(
      scientAgentTarget,
      customModelSettingsSource(settings, scient),
      instanceId,
      config.stateDir,
      () =>
        Effect.succeed({
          events: Stream.empty,
          ready: Effect.succeed({ type: "ready" }),
          getState: () => Effect.succeed({ isStreaming: true }),
          close: () => Effect.void,
          shutdown: Effect.sync(() => {
            shutdowns += 1;
            return { code: 0, forced: false, stderrTail: "" };
          }).pipe(Effect.tap(() => Deferred.succeed(stopped, undefined))),
        } as unknown as OmpRpcProcess),
    );
    const options = { target: scientAgentTarget, command: "fake-scient-agent", env: { PATH: "" } };
    const agent = yield* factory(options);
    yield* Queue.take(resolved);
    let superseded = false;
    const conversation = yield* factory({
      ...options,
      onConnectionsSuperseded: Effect.sync(() => {
        superseded = true;
      }),
    });
    yield* Queue.take(resolved);

    yield* settings.updateSettings({ sidebarAutoSettleAfterDays: 9 });
    // The agent checks its keys under the same permit this command waits for.
    yield* Queue.takeN(resolved, 2);
    yield* agent.getState();
    yield* conversation.getState();
    yield* conversation.checkConnections!;
    assert.isFalse(superseded);
    assert.equal(shutdowns, 0);

    blockKeyReads = true;
    yield* accounts.invalidate(new Set([accountId]), "replaced");
    // A message sent now sees the replaced key, although neither agent could read it yet.
    yield* conversation.checkConnections!;
    assert.isTrue(superseded);
    yield* Deferred.succeed(keyRead, undefined);
    // Without an owner to replace it, the other agent stops once its key is read.
    yield* Deferred.await(stopped);
    assert.equal((yield* Effect.exit(agent.getState()))._tag, "Failure");
    assert.equal(shutdowns, 1);
  }).pipe(Effect.scoped, Effect.timeout("10 seconds"), Effect.provide(layer)),
);
