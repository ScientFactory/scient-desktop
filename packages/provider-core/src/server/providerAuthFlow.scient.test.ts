import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ProviderAuthFlow from "./providerAuthFlow.ts";

const instanceId = ProviderInstanceId.make("auth-flow-test");
const method = { id: "browser", name: "Browser", description: null, type: "agent" as const };

it.effect("does not turn unverified native completion into an account-status witness", () =>
  Effect.gen(function* () {
    const controller = yield* ProviderAuthFlow.make({
      instanceId,
      credentialBinding: { owner: "provider", key: "native-host-account" },
      methods: Effect.succeed([method]),
      accountVerified: false,
      successMessage: "Native account setup finished. Verification is unavailable.",
      authenticate: () => Effect.void,
      logout: Effect.void,
    });
    yield* controller.start("owner");
    const state = yield* controller.subscribe("owner").pipe(
      Stream.filter((state) => state.phase === "idle" && state.flowId !== null),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
    assert.strictEqual(state.accountVerified, false);
    assert.strictEqual(state.phase, "idle");
    assert.strictEqual(
      state.message,
      "Native account setup finished. Verification is unavailable.",
    );
    const other = yield* controller
      .subscribe("other")
      .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
    assert.strictEqual(other.accountVerified, false);
    assert.isNull(other.interaction);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
