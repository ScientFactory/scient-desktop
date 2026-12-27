import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CommandId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import { AttachmentRollbackPruneDeferred } from "./AttachmentRollbackPruneService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";

const { layerAll } = makePersistenceLayers();

const pruneRequest = (name: string) =>
  ({
    type: "attachment.rollback-prune",
    attachmentIds: [`attachment-${name}`],
    revertedRunIds: [RunId.make(`run:reverted-${name}`)],
    checkpointId: CheckpointId.make(`checkpoint:${name}`),
    providerThreadId: ProviderThreadId.make(`provider-thread:${name}`),
  }) as const;

/** Every prune defers, as it does while a native reader may still hold the files. */
const deferringExecutor = (
  pruneAttempts: Ref.Ref<number>,
  executed: Ref.Ref<ReadonlyArray<string>>,
) =>
  EffectWorker.OrchestrationEffectExecutorV2.of({
    execute: (effect) =>
      effect.request.type === "attachment.rollback-prune"
        ? Ref.update(pruneAttempts, (count) => count + 1).pipe(
            Effect.andThen(
              Effect.fail(
                new EffectWorker.OrchestrationEffectExecutionError({
                  effectId: effect.id,
                  effectType: effect.request.type,
                  cause: new AttachmentRollbackPruneDeferred({
                    reason: "Native reader release is unproven",
                  }),
                }),
              ),
            ),
          )
        : Ref.update(executed, (ids) => [...ids, effect.id]),
  });

const runWorkerFor = (
  outbox: EffectOutbox.EffectOutboxV2["Service"],
  executor: EffectWorker.OrchestrationEffectExecutorV2["Service"],
  steps: number,
) =>
  Effect.gen(function* () {
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    for (let step = 0; step < steps; step++) {
      yield* worker.runOnce({ lane: "housekeeping" });
      yield* worker.runOnce({ lane: "turns" });
      yield* TestClock.adjust("30 seconds");
    }
  }).pipe(
    Effect.provide(
      EffectWorker.layerWithOptions({ workerId: "rollback-prune-test" }).pipe(
        Layer.provide(
          Layer.merge(
            Layer.succeed(EffectOutbox.EffectOutboxV2, outbox),
            Layer.succeed(EffectWorker.OrchestrationEffectExecutorV2, executor),
          ),
        ),
      ),
    ),
  );

it.layer(layerAll)("EffectWorker rollback prune (Scient)", (it) => {
  it.effect("a deferred rollback prune does not hold back later work on its thread", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("thread:prune-then-start");
      yield* outbox.enqueue([
        {
          id: "effect:prune-then-start:prune",
          commandId: CommandId.make("rollback:prune-then-start"),
          threadId,
          request: pruneRequest("prune-then-start"),
        },
      ]);
      yield* outbox.enqueue([
        {
          id: "effect:prune-then-start:start",
          commandId: CommandId.make("message:prune-then-start"),
          threadId,
          request: { type: "provider-turn.start", runId: RunId.make("run:prune-then-start") },
        },
      ]);
      const pruneAttempts = yield* Ref.make(0);
      const executed = yield* Ref.make<ReadonlyArray<string>>([]);

      yield* runWorkerFor(outbox, deferringExecutor(pruneAttempts, executed), 4);

      assert.deepStrictEqual(yield* Ref.get(executed), ["effect:prune-then-start:start"]);
      const start = Option.getOrThrow(yield* outbox.get("effect:prune-then-start:start"));
      assert.strictEqual(start.status, "succeeded");
      // The prune keeps waiting for its files to be released; it is never dropped.
      const prune = Option.getOrThrow(yield* outbox.get("effect:prune-then-start:prune"));
      assert.strictEqual(prune.status, "pending");
      assert.isAtLeast(yield* Ref.get(pruneAttempts), 1);
    }),
  );

  it.effect("a deferred rollback prune backs off well past 30 seconds between retries", () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      yield* outbox.enqueue([
        {
          id: "effect:prune-backoff",
          commandId: CommandId.make("rollback:prune-backoff"),
          threadId: ThreadId.make("thread:prune-backoff"),
          request: pruneRequest("prune-backoff"),
        },
      ]);
      const pruneAttempts = yield* Ref.make(0);
      const executed = yield* Ref.make<ReadonlyArray<string>>([]);

      // One simulated hour.
      yield* runWorkerFor(outbox, deferringExecutor(pruneAttempts, executed), 120);

      // A 30-second cap would retry about 120 times in an hour.
      assert.isAtMost(yield* Ref.get(pruneAttempts), 40);
      const prune = Option.getOrThrow(yield* outbox.get("effect:prune-backoff"));
      assert.strictEqual(prune.status, "pending");
    }),
  );
});
