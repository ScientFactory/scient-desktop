/**
 * Keep every Scient RPC behind shared scope checks and instrumentation. Group subsets must still
 * satisfy the shared payload/result contract.
 */
import type { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type * as RpcGroup from "effect/rpc/RpcGroup";

export interface ScientRpcObservers {
  readonly observeRpcEffect: <A, E, R>(
    method: string,
    effect: Effect.Effect<A, E, R>,
    traceAttributes?: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<A, E | EnvironmentAuthorizationError, R>;
  readonly observeRpcStream: <A, E, R>(
    method: string,
    stream: Stream.Stream<A, E, R>,
    traceAttributes?: Readonly<Record<string, unknown>>,
  ) => Stream.Stream<A, E | EnvironmentAuthorizationError, R>;
  readonly observeRpcStreamEffect: <A, StreamError, StreamContext, EffectError, EffectContext>(
    method: string,
    effect: Effect.Effect<Stream.Stream<A, StreamError, StreamContext>, EffectError, EffectContext>,
    traceAttributes?: Readonly<Record<string, unknown>>,
  ) => Stream.Stream<
    A,
    StreamError | EffectError | EnvironmentAuthorizationError,
    StreamContext | EffectContext
  >;
}

/** The handlers for `Tags` within `Group`, as that group's `of` expects them. */
export type ScientRpcHandlerSubset<
  Group,
  Tags extends keyof RpcGroup.HandlersFrom<RpcGroup.Rpcs<Group>>,
> = Pick<RpcGroup.HandlersFrom<RpcGroup.Rpcs<Group>>, Tags>;
