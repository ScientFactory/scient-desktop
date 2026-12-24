import type { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";

import type {
  ProviderAdapterV2InitiatedWorkIdentity,
  ProviderAdapterSessionRuntime,
} from "@t3tools/provider-core/server/ProviderAdapter";

type AuthoritySessionEntry = {
  readonly runtime: ProviderAdapterSessionRuntime;
  readonly exposedRuntime: ProviderAdapterSessionRuntime;
  readonly scope: Scope.Closeable;
  readonly attachedThreadIds: ReadonlySet<ThreadId>;
};

/** Execution authority bound only to the exact live native owner. */
export const makeSessionAuthority = <Entry extends AuthoritySessionEntry>(input: {
  readonly sessions: Ref.Ref<Map<string, Entry>>;
  readonly sessionKey: (providerSessionId: ProviderSessionId) => string;
  readonly releasingRuntimes: WeakSet<ProviderAdapterSessionRuntime>;
}) => {
  const { sessions, sessionKey, releasingRuntimes } = input;
  return {
    withProviderWorkAdmission: Effect.fn("SessionAuthority.withProviderWorkAdmission")(function* <
      A,
      E2,
      R,
    >(
      identity: ProviderAdapterV2InitiatedWorkIdentity,
      expectedRuntime: ProviderAdapterSessionRuntime,
      commit: Effect.Effect<A, E2, R>,
    ) {
      const key = sessionKey(identity.providerSessionId);
      const entry = (yield* Ref.get(sessions)).get(key);
      if (
        entry === undefined ||
        entry.exposedRuntime !== expectedRuntime ||
        !entry.attachedThreadIds.has(identity.threadId) ||
        entry.runtime.driver !== identity.driver ||
        entry.runtime.instanceId !== identity.providerInstanceId ||
        entry.runtime.withInitiatedWorkAdmission === undefined
      )
        return Option.none<A>();
      return yield* entry.runtime
        .withInitiatedWorkAdmission(
          identity,
          Effect.gen(function* () {
            const current = (yield* Ref.get(sessions)).get(key);
            if (
              current?.runtime !== entry.runtime ||
              current.scope !== entry.scope ||
              current.exposedRuntime !== expectedRuntime ||
              !current.attachedThreadIds.has(identity.threadId) ||
              releasingRuntimes.has(current.runtime)
            )
              return Option.none<A>();
            return Option.some(yield* commit);
          }),
        )
        .pipe(Effect.map(Option.flatten));
    }),
  };
};
