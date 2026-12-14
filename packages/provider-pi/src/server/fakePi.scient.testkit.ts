import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as Effect from "effect/Effect";

type Offer = ProviderContinuationRequests.ProviderContinuationRequest;
type Adapter = ProviderAdapter.ProviderAdapterV2["Service"];
type Runtime = ProviderAdapter.ProviderAdapterV2SessionRuntime;

/** The native model Pi reports while it owns provider-initiated work. */
export const PI_NATIVE_WORK_MODEL = { provider: "test", id: "native-model" } as const;

/**
 * Scient admits an agent continuation only as the provider work Pi offered, under the
 * selection and policy captured with it. This links the turn to the last offer, as the
 * orchestrator does.
 */
export const makeProviderWorkCapture = () => {
  let offered: Offer | undefined;
  const continueOffered = (input: ProviderAdapter.ProviderAdapterV2TurnInput) => {
    const captured = offered?.initiated;
    if (
      captured === undefined ||
      input.message.notification !== undefined ||
      input.message.createdBy !== "agent" ||
      input.message.creationSource !== "provider"
    )
      return input;
    return {
      ...input,
      message: {
        ...input.message,
        notification: {
          outcome: "updated" as const,
          summary: "Pi extension started native work",
          source: {
            kind: "provider_work" as const,
            workId: captured.workId,
            providerSessionId: captured.providerSessionId,
            providerThreadId: input.providerThread.id,
            modelSelection: captured.modelSelection,
            runtimePolicy: captured.runtimePolicy,
          },
        },
      },
      modelSelection: captured.modelSelection,
      runtimePolicy: captured.runtimePolicy,
    };
  };
  const linkRuntime = (runtime: Runtime): Runtime =>
    new Proxy(runtime, {
      get: (target, property) =>
        property === "startTurn"
          ? (input: ProviderAdapter.ProviderAdapterV2TurnInput) =>
              target.startTurn(continueOffered(input))
          : Reflect.get(target, property, target),
    });
  return {
    capture:
      (offer: (request: Offer) => Effect.Effect<void>) =>
      (request: Offer): Effect.Effect<void> =>
        Effect.sync(() => {
          offered = request;
        }).pipe(Effect.andThen(offer(request))),
    link: (adapter: Adapter): Adapter => ({
      ...adapter,
      openSession: (input) => adapter.openSession(input).pipe(Effect.map(linkRuntime)),
    }),
  };
};
