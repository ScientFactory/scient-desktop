import type {
  OrchestrationV2Notification,
  OrchestrationV2ProviderRuntimePolicy,
} from "@t3tools/contracts/orchestrationV2";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  MessageId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { Quiescence } from "@t3tools/shared/Quiescence";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";

export interface ProviderContinuationRequest {
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly driver: ProviderDriverKind;
  readonly detail: string | null;
  /**
   * Stable work IDs deduplicate buffered native work; startTurn adopts it without a new prompt.
   * Stop invalidates dispatchIfCurrent and clears the buffer. Busy predecessors defer without a receipt;
   * the worker retries the same generation after a bounded delay.
   */
  readonly initiated?: {
    readonly providerInstanceId: ProviderInstanceId;
    readonly providerSessionId: ProviderSessionId;
    readonly workId: string;
    /** Capture the applied native settings when work begins, never app defaults at offer time. */
    readonly modelSelection: ModelSelection;
    readonly runtimePolicy: OrchestrationV2ProviderRuntimePolicy;
  };
  readonly notification?: OrchestrationV2Notification;
  readonly delegatedCompletion?: {
    readonly parentRunId: RunId;
    readonly generation: number;
    readonly messageId: MessageId;
  };
  /** Optional backoff before dispatching a retried delegated completion wake. */
  readonly delayMs?: number;
  /** adapter_buffered (default) ingests existing CLI output; message_text delivers app-owned wake text. */
  readonly delivery?: "adapter_buffered" | "message_text";
  readonly messageId?: MessageId;
  readonly dispatchIfCurrent?: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<Option.Option<A>, E, R>;
  readonly clearIfCurrent?: () => Effect.Effect<void>;
  /** Called when the run this request dispatched ends without starting, such as a cancelled queued run. */
  readonly onRunEndedWithoutStarting?: () => Effect.Effect<void>;
}

/** A native generation must be fenced against Stop and support explicit buffer disposal. */
export type ProviderInitiatedWorkRequest = ProviderContinuationRequest & {
  readonly initiated: NonNullable<ProviderContinuationRequest["initiated"]>;
  readonly dispatchIfCurrent: NonNullable<ProviderContinuationRequest["dispatchIfCurrent"]>;
  readonly clearIfCurrent: NonNullable<ProviderContinuationRequest["clearIfCurrent"]>;
};
export interface TrackedProviderContinuationRequest {
  readonly request: ProviderContinuationRequest;
  /** Call once the work the request starts is tracked elsewhere. */
  readonly release: () => void;
  /** The request's dispatch committed or failed. */
  readonly settle: () => void;
}

/** The default drops requests; share the live layer with the worker that drains them. */
export class ProviderContinuationRequests extends Context.Reference<{
  readonly offer: (request: ProviderContinuationRequest) => Effect.Effect<void>;
  readonly take: Effect.Effect<TrackedProviderContinuationRequest>;
  /** Counts a run that is on its way for the thread. Call the result once it is active or failed. */
  readonly track?: (threadId: ThreadId) => () => void;
  /** Ends when the next run on its way for the thread settles. Undefined when there is none. */
  readonly settled?: (threadId: ThreadId) => Effect.Effect<void> | undefined;
}>("@t3tools/provider-core/server/ProviderContinuationRequests", {
  defaultValue: () => ({ offer: () => Effect.void, take: Effect.never }),
}) {}

export const layer = Layer.effect(
  ProviderContinuationRequests,
  Effect.gen(function* () {
    const quiescence = yield* Quiescence;
    const queue = yield* Queue.unbounded<TrackedProviderContinuationRequest>();
    const open = new Map<ThreadId, { count: number; next: Deferred.Deferred<void> }>();
    const track = (threadId: ThreadId) => {
      const entry = open.get(threadId) ?? { count: 0, next: Deferred.makeUnsafe<void>() };
      entry.count += 1;
      open.set(threadId, entry);
      return () => {
        const settled = entry.next;
        entry.count -= 1;
        entry.next = Deferred.makeUnsafe<void>();
        if (entry.count === 0) open.delete(threadId);
        Deferred.doneUnsafe(settled, Exit.void);
      };
    };
    return {
      offer: Effect.fn("ProviderContinuationRequests.offer")(function (
        request: ProviderContinuationRequest,
      ) {
        return Effect.suspend(() => {
          const release = quiescence.enqueue();
          const settle = track(request.threadId);
          return Queue.offer(queue, { request, release, settle }).pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                release();
                settle();
              }),
            ),
            Effect.asVoid,
          );
        });
      }),
      take: Queue.take(queue),
      track,
      settled: (threadId: ThreadId) => {
        const entry = open.get(threadId);
        return entry === undefined ? undefined : Deferred.await(entry.next);
      },
    };
  }),
);
