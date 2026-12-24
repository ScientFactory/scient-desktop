import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import { EffectOutboxV2, WAITING_FOR_PROVIDER_RECEIPT } from "./EffectOutbox.ts";
import { pendingStartInterruptEffect } from "./scient-fork/PendingStartInterrupt.ts";

it.effect("only the same Stop's child walk can pass a parent retry waiting for a receipt", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutboxV2;
    const threadId = ThreadId.make("thread:stop");
    const commandId = CommandId.make("stop");
    const parent = pendingStartInterruptEffect({
      threadId,
      commandId,
      providerSessionId: ProviderSessionId.make("session"),
      providerThreadId: ProviderThreadId.make("provider-thread"),
      runId: RunId.make("run"),
      expectedAttemptId: RunAttemptId.make("attempt"),
    });
    const child = {
      id: "children",
      threadId,
      commandId,
      request: { type: "delegated-tasks.stop" },
    } as const;
    yield* outbox.enqueue([
      parent,
      child,
      { ...child, id: "later", commandId: CommandId.make("other-stop") },
    ]);
    const claim = (workerId: string) =>
      outbox
        .claimNext({ workerId, lane: "control" })
        .pipe(Effect.map((row) => Option.getOrUndefined(row)?.id));
    const retry = (error: string) =>
      outbox.retry({ effectId: parent.id, workerId: "parent", delayMs: 100, error });

    assert.equal(yield* claim("parent"), parent.id);
    assert.isUndefined(yield* claim("other"));
    assert.isTrue(yield* retry("lookup_failed"));
    assert.isUndefined(yield* claim("other"));

    yield* TestClock.adjust(100);
    assert.equal(yield* claim("parent"), parent.id);
    assert.isTrue(yield* retry(WAITING_FOR_PROVIDER_RECEIPT));
    assert.equal(yield* claim("other"), child.id);
    assert.isTrue(yield* outbox.succeed({ effectId: child.id, workerId: "other" }));
    assert.isUndefined(yield* claim("other"), "another Stop cannot pass the receipt wait");
    yield* TestClock.adjust(100);
    assert.equal(yield* claim("parent"), parent.id);
    assert.isTrue(yield* outbox.succeed({ effectId: parent.id, workerId: "parent" }));
    assert.equal(yield* claim("other"), "later");
  }).pipe(Effect.provide(makePersistenceLayers().layerEffectOutbox)),
);
