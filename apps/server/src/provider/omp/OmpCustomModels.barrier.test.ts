import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as OmpExecutableGate from "./OmpExecutableGate.ts";
import { OMP_PENDING_CONNECTION_DETAIL } from "./OmpModel.ts";
import { connection, model, secondModel, setup } from "./OmpCustomModels.barrier.testkit.ts";

describe("Oh My Pi custom-model refresh barrier", () => {
  it.effect("refuses isolated model selection after the bridge reports a registration error", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { client, extension } = yield* setup({
          label: "failed-bridge",
          watch: false,
          isolated: true,
        });
        yield* Effect.promise(() =>
          extension.acknowledge(extension.applied(), "registration failed"),
        );
        const error = yield* client.setModel("scient_local", "local-model").pipe(Effect.flip);
        expect(error.message).toContain("registration failed");
      }),
    ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, OmpExecutableGate.layer))),
  );

  it.effect("a newly added model is selectable without an explicit refresh", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { client, changeSettings } = yield* setup({ label: "no-refresh", watch: true });
        yield* changeSettings([{ ...connection, models: [model, secondModel] }]);
        // No refreshModels and no refresh command: the barrier alone suffices.
        expect((yield* client.getModels()).models).toContainEqual(
          expect.objectContaining({ provider: "scient_local", id: "second-model" }),
        );
        yield* client.setModel("scient_local", "second-model");
      }),
    ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, OmpExecutableGate.layer))),
  );

  it.effect("M-7 guarded RPCs never read the secret store", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { client, state, changeSettings } = yield* setup({
          label: "reads",
          watch: true,
        });
        expect(state.resolutions).toBe(1);
        for (let index = 0; index < 5; index += 1) {
          yield* client.getState();
          yield* client.getModels();
          yield* client.getCommands();
          yield* client.prompt({ message: "hello" });
          yield* client.setThinkingLevel("low");
          yield* client.setModel("scient_local", "local-model");
        }
        expect(state.resolutions).toBe(1);
        // A settings change is read once; a repeated revision is not re-read.
        yield* changeSettings([connection], 7);
        expect(state.resolutions).toBe(2);
        yield* changeSettings([connection], 7);
        yield* client.getModels();
        expect(state.resolutions).toBe(2);
      }),
    ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, OmpExecutableGate.layer))),
  );

  it.effect("a keyed connection added mid-conversation asks for a new conversation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { client, changeSettings } = yield* setup({ label: "pending", watch: true });
        yield* changeSettings([
          connection,
          {
            ...connection,
            id: "new-keyed",
            credentialId: "credential",
            apiKey: Redacted.make("new-secret"),
          },
        ]);
        const refused = yield* client.setModel("scient_new-keyed", "local-model").pipe(Effect.flip);
        expect(refused.message).toBe(OMP_PENDING_CONNECTION_DETAIL);
        expect(refused.message).toContain("Start a new conversation to use this connection");
      }),
    ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, OmpExecutableGate.layer))),
  );
});
