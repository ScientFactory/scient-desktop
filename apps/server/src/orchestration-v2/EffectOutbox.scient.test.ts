import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import {
  makeProviderThread,
  makeRun,
  makeThread,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import { EffectOutboxV2, WAITING_FOR_PROVIDER_RECEIPT } from "./EffectOutbox.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { pendingStartInterruptEffect } from "./scient-fork/PendingStartInterrupt.ts";

it.effect("Stop passes a held interrupt except for the same session", () =>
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
      {
        ...parent,
        id: "later-parent",
        commandId: CommandId.make("other-stop"),
      },
      {
        id: "later-elsewhere",
        threadId,
        commandId: CommandId.make("other-stop"),
        request: {
          type: "provider-turn.interrupt",
          providerSessionId: ProviderSessionId.make("elsewhere"),
          providerThreadId: ProviderThreadId.make("elsewhere"),
          providerTurnId: ProviderTurnId.make("elsewhere"),
        },
      },
      { ...child, id: "later", commandId: CommandId.make("other-stop") },
    ]);
    const claim = (workerId: string) =>
      outbox
        .claimNext({ workerId, lane: "control" })
        .pipe(Effect.map((row) => Option.getOrUndefined(row)?.id));
    const retry = (error: string, effectId = parent.id, workerId = "parent") =>
      outbox.retry({
        effectId,
        workerId,
        delayMs: 100,
        error,
        uncounted: error === WAITING_FOR_PROVIDER_RECEIPT,
      });

    assert.equal(yield* claim("parent"), parent.id);
    assert.isUndefined(yield* claim("other"));
    assert.isTrue(yield* retry("lookup_failed"));
    assert.isUndefined(yield* claim("other"));

    yield* TestClock.adjust(100);
    assert.equal(yield* claim("parent"), parent.id);
    assert.isTrue(yield* retry(WAITING_FOR_PROVIDER_RECEIPT));
    assert.equal(yield* claim("other"), child.id);
    assert.isTrue(yield* outbox.succeed({ effectId: child.id, workerId: "other" }));
    // regression: a second Stop's work elsewhere waited behind the first one's receipt.
    const passed: Array<string | undefined> = [];
    for (let count = 0; count < 2; count++) {
      const effectId = yield* claim("other");
      passed.push(effectId);
      if (effectId !== undefined) yield* outbox.succeed({ effectId, workerId: "other" });
    }
    assert.sameMembers(passed, ["later", "later-elsewhere"]);
    assert.isUndefined(yield* claim("other"), "one session's interrupts keep their order");
    yield* TestClock.adjust(100);
    assert.equal(yield* claim("parent"), parent.id);
    const claimed = Option.getOrThrow(yield* outbox.get(parent.id));
    assert.equal(claimed.attemptCount, 2, "waiting for a receipt uses no attempt");
    assert.isTrue(yield* outbox.succeed({ effectId: parent.id, workerId: "parent" }));
    assert.equal(yield* claim("other"), "later-parent");
  }).pipe(Effect.provide(makePersistenceLayers().layerEffectOutbox)),
);

// A launch can take minutes and confirm its turn before it returns: one session, one call at a time.
it.effect("Stop passes a running launch except for the launching session", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutboxV2;
    const sink = yield* EventSinkV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:launch");
    const runId = RunId.make("launch");
    const launching = makeProviderThread(threadId, ProviderThreadId.make("launching"), now, {
      providerSessionId: ProviderSessionId.make("launching"),
    });
    yield* sink.write({
      events: [
        threadCreatedEvent("created", makeThread(threadId, now)),
        providerThreadUpdatedEvent("selected", launching),
        runEvent(
          "launched",
          "run.created",
          makeRun(threadId, runId, now, { status: "running", providerThreadId: launching.id }),
        ),
      ],
    });
    const stop = { threadId, commandId: CommandId.make("stop") };
    const interrupt = (session: string) => ({
      ...stop,
      id: session,
      request: {
        type: "provider-turn.interrupt" as const,
        providerSessionId: ProviderSessionId.make(session),
        providerThreadId: ProviderThreadId.make(session),
        providerTurnId: ProviderTurnId.make(session),
      },
    });
    const claim = (lane: "turns" | "control") =>
      outbox
        .claimNext({ workerId: "worker", lane })
        .pipe(Effect.map((row) => Option.getOrUndefined(row)?.id));
    yield* outbox.enqueue([
      {
        id: "launch",
        threadId,
        commandId: CommandId.make("send"),
        request: { type: "provider-turn.start", runId },
      },
    ]);
    assert.equal(yield* claim("turns"), "launch");
    yield* outbox.enqueue([interrupt("launching"), interrupt("earlier")]);
    assert.equal(yield* claim("control"), "earlier");
    yield* outbox.succeed({ effectId: "earlier", workerId: "worker" });
    assert.isUndefined(yield* claim("control"));
    yield* outbox.succeed({ effectId: "launch", workerId: "worker" });
    assert.equal(yield* claim("control"), "launching");
  }).pipe(Effect.provide(makePersistenceLayers().layerAll)),
);

// An older request says nothing about files. It may restore them, so it must not overlap a capture.
it.effect("a rewind that does not say it keeps the files waits for a running capture", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutboxV2;
    const threadId = ThreadId.make("thread:rewind");
    const commandId = CommandId.make("rewind");
    const scopeId = CheckpointScopeId.make("scope");
    yield* outbox.enqueue([
      {
        id: "capture",
        threadId,
        commandId,
        request: { type: "checkpoint.capture", runId: RunId.make("run"), scopeId },
      },
      {
        id: "rewind",
        threadId,
        commandId,
        request: {
          type: "provider-thread.rollback",
          providerThreadId: ProviderThreadId.make("provider-thread"),
          checkpointId: CheckpointId.make("checkpoint"),
          scopeId,
        },
      },
    ]);
    const claim = (workerId: string) =>
      outbox.claimNext({ workerId }).pipe(Effect.map((row) => Option.getOrUndefined(row)?.id));
    assert.equal(yield* claim("capturing"), "capture");
    assert.isUndefined(yield* claim("other"));
    assert.equal(Option.getOrThrow(yield* outbox.get("rewind")).status, "pending");
    yield* outbox.succeed({ effectId: "capture", workerId: "capturing" });
    assert.equal(yield* claim("other"), "rewind");
  }).pipe(Effect.provide(makePersistenceLayers().layerEffectOutbox)),
);

// regressions: an earlier provider that hung while stopping held up the running one, and one that
// answered before the running turn had ended left its work marked running.
it.effect("an earlier session's interrupt waits for the running one, never the reverse", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutboxV2;
    const sink = yield* EventSinkV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:sessions");
    const newer = ProviderSessionId.make("newer");
    yield* sink.write({
      events: [
        threadCreatedEvent("created", makeThread(threadId, now)),
        providerThreadUpdatedEvent(
          "selected",
          makeProviderThread(threadId, ProviderThreadId.make("newer"), now, {
            providerSessionId: newer,
          }),
        ),
      ],
    });
    const interrupt = (id: string, session: string) => ({
      id,
      threadId,
      commandId: CommandId.make("stop"),
      request: {
        type: "provider-turn.interrupt" as const,
        providerSessionId: ProviderSessionId.make(session),
        providerThreadId: ProviderThreadId.make(session),
        providerTurnId: ProviderTurnId.make(session),
      },
    });
    yield* outbox.enqueue([
      interrupt("1", "earlier"),
      interrupt("2", "newer"),
      interrupt("3", "newer"),
      interrupt("4", "another earlier"),
    ]);
    const claim = outbox
      .claimNext({ workerId: "worker", lane: "control" })
      .pipe(Effect.map((row) => Option.getOrUndefined(row)?.id));
    assert.deepEqual([yield* claim, yield* claim, yield* claim], ["1", "2", undefined]);
    yield* outbox.succeed({ effectId: "2", workerId: "worker" });
    assert.deepEqual([yield* claim, yield* claim], ["3", undefined]);
    yield* outbox.succeed({ effectId: "3", workerId: "worker" });
    assert.equal(yield* claim, "4");
  }).pipe(Effect.provide(makePersistenceLayers().layerAll)),
);
