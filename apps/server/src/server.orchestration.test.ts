// @effect-diagnostics nodeBuiltinImport:off
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2ShellStreamItem,
  EventId,
  ProviderDriverKind,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { assertTrue } from "@effect/vitest/utils";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import {
  threadCreated as transferV2ThreadCreated,
  THREAD_ID as transferV2ThreadId,
} from "../integration/TransferBudgetV2Fixture.integration.ts";
import { collectQueueUntil } from "../integration/TransferBudgetScenario.integration.ts";
import {
  NodeHttpServerTest,
  buildAppUnderTest,
  collectV2ShellCatchup,
  collectV2ThreadCatchup,
  getWsServerUrl,
  makeNativeArchiveFixture,
  seedV2StreamThread,
  withWsRpcClient,
} from "./server.testkit.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "server router seam: orchestration",
  (it) => {
    it.effect.each(
      (["thread", "shell"] as const).map((subscription) => ({
        caseTitle: `keeps V2 ${subscription} changes committed during snapshot capture`,
        subscription,
      })),
    )("$caseTitle", ({ subscription }) =>
      Effect.gen(function* () {
        const captureEntered = yield* Deferred.make<void>();
        const releaseCapture = yield* Deferred.make<void>();
        const app = yield* buildAppUnderTest({
          transformThreadManagementV2: (threads) => ({
            ...threads,
            getThreadSnapshot: (threadId) =>
              threads.getThreadSnapshot(threadId).pipe(
                Effect.tap(() => Deferred.succeed(captureEntered, undefined)),
                Effect.tap(() => Deferred.await(releaseCapture)),
              ),
            readShellSnapshot: (options) =>
              threads.readShellSnapshot(options).pipe(
                // The inner decode runs after the shell read transaction commits.
                // Hold emission here so the competing writer can commit independently.
                Effect.map((decode) =>
                  decode.pipe(
                    Effect.tap(() => Deferred.succeed(captureEntered, undefined)),
                    Effect.tap(() => Deferred.await(releaseCapture)),
                  ),
                ),
              ),
          }),
        });
        const seeded = yield* seedV2StreamThread(app);
        const received = yield* Queue.unbounded<
          OrchestrationV2ThreadStreamItem | OrchestrationV2ShellStreamItem
        >();
        const wsUrl = yield* getWsServerUrl("/ws");
        const reader = yield* withWsRpcClient(wsUrl, (client) =>
          Effect.gen(function* () {
            if (subscription === "thread") {
              return yield* client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
                threadId: transferV2ThreadId,
                requestCompletionMarker: true,
              }).pipe(Stream.runForEach((item) => Queue.offer(received, item)));
            }
            return yield* client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({
              requestCompletionMarker: true,
            }).pipe(Stream.runForEach((item) => Queue.offer(received, item)));
          }),
        ).pipe(Effect.forkScoped);
        yield* Deferred.await(captureEntered);
        const writer = yield* app.v2.eventSink
          .write({
            events: [
              {
                id: EventId.make("snapshot-race-update"),
                type: "thread.metadata-updated",
                threadId: transferV2ThreadId,
                occurredAt: seeded.thread.updatedAt,
                payload: { ...seeded.thread, title: "Committed during capture" },
              },
            ],
          })
          .pipe(Effect.forkScoped);
        yield* Deferred.succeed(releaseCapture, undefined);
        const stored = yield* Fiber.join(writer);
        const prefix = yield* collectQueueUntil(
          received,
          (item) => item.kind === "synchronized",
          "snapshot capture completion",
        );
        if (subscription === "shell") yield* TestClock.adjust(Duration.millis(100));
        const changes = yield* collectQueueUntil(
          received,
          (item) =>
            subscription === "thread"
              ? item.kind === "event" && item.sequence === stored[0]!.sequence
              : item.kind === "thread.updated" && item.thread.title === "Committed during capture",
          `a committed ${subscription} change after snapshot capture`,
        );
        const items = [...prefix, ...changes];
        assert.equal(items[0]?.kind, "snapshot");
        assert.equal(items[1]?.kind, "synchronized");
        assert.equal(items.at(-1)?.kind, subscription === "thread" ? "event" : "thread.updated");
        yield* Fiber.interrupt(reader);
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "keeps concurrent V2 commits beyond a captured replay high-water mark after synchronization",
      () =>
        Effect.gen(function* () {
          const replayEntered = yield* Deferred.make<void>();
          const releaseReplay = yield* Deferred.make<void>();
          const app = yield* buildAppUnderTest({
            transformApplicationEventStore: (events) => ({
              ...events,
              readAgentEvents: (input) =>
                Stream.unwrap(
                  Deferred.succeed(replayEntered, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseReplay)),
                    Effect.as(events.readAgentEvents(input)),
                  ),
                ),
            }),
          });
          const seeded = yield* seedV2StreamThread(app);
          const previous = yield* app.v2.eventSink.write({
            events: [
              {
                id: EventId.make("high-water-before"),
                type: "thread.metadata-updated",
                threadId: transferV2ThreadId,
                occurredAt: seeded.thread.updatedAt,
                payload: { ...seeded.thread, title: "Before high water" },
              },
            ],
          });
          const received = yield* Queue.unbounded<OrchestrationV2ThreadStreamItem>();
          const reader = yield* withWsRpcClient(yield* getWsServerUrl("/ws"), (client) =>
            client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
              threadId: transferV2ThreadId,
              afterSequence: seeded.sequence,
              requestCompletionMarker: true,
            }).pipe(Stream.runForEach((item) => Queue.offer(received, item))),
          ).pipe(Effect.forkScoped);
          yield* Deferred.await(replayEntered);
          const concurrent = yield* app.v2.eventSink.write({
            events: [
              {
                id: EventId.make("high-water-concurrent"),
                type: "thread.metadata-updated",
                threadId: transferV2ThreadId,
                occurredAt: seeded.thread.updatedAt,
                payload: { ...seeded.thread, title: "After high water" },
              },
            ],
          });
          yield* Deferred.succeed(releaseReplay, undefined);
          const items = yield* collectQueueUntil(
            received,
            (item) => item.kind === "event" && item.sequence === concurrent[0]!.sequence,
            "commit after captured replay head",
          );
          assert.deepEqual(
            items.map((item) => (item.kind === "event" ? item.sequence : item.kind)),
            [previous[0]!.sequence, "synchronized", concurrent[0]!.sequence],
          );
          yield* Fiber.interrupt(reader);
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect.each(
      (["thread", "shell"] as const).map((subscription) => ({
        caseTitle: `replaces an ahead-of-head V2 ${subscription} cursor with an authoritative snapshot`,
        subscription,
      })),
    )("$caseTitle", ({ subscription }) =>
      Effect.gen(function* () {
        const app = yield* buildAppUnderTest();
        const seeded = yield* seedV2StreamThread(app);
        const wsUrl = yield* getWsServerUrl("/ws");
        if (subscription === "thread") {
          const items = yield* collectV2ThreadCatchup(wsUrl, seeded.sequence + 100);
          const snapshot = items[0];
          assertTrue(snapshot?.kind === "snapshot");
          assert.equal(snapshot.snapshotSequence, seeded.sequence);
          assert.equal(snapshot.projection.thread.id, transferV2ThreadId);
        } else {
          const items = yield* collectV2ShellCatchup(wsUrl, seeded.sequence + 100);
          const snapshot = items[0];
          assertTrue(snapshot?.kind === "snapshot");
          assert.equal(snapshot.snapshot.snapshotSequence, seeded.sequence);
          assert.equal(snapshot.snapshot.threads[0]?.id, transferV2ThreadId);
        }
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect.each(
      (["thread", "shell"] as const).map((subscription) => ({
        caseTitle:
          subscription === "thread"
            ? "replaces an over-limit V2 thread replay with a complete snapshot"
            : "replays only the changed thread after an over-limit V2 shell gap",
        subscription,
      })),
    )("$caseTitle", ({ subscription }) =>
      Effect.gen(function* () {
        const app = yield* buildAppUnderTest();
        const seeded = yield* seedV2StreamThread(app);
        const stored = yield* app.v2.eventSink.write({
          events: Array.from({ length: 1_001 }, (_, index) => ({
            id: EventId.make(`over-limit-${index}`),
            type: "thread.metadata-updated" as const,
            threadId: transferV2ThreadId,
            occurredAt: seeded.thread.updatedAt,
            payload: { ...seeded.thread, title: `Updated ${index}` },
          })),
        });
        const wsUrl = yield* getWsServerUrl("/ws");
        if (subscription === "thread") {
          const items = yield* collectV2ThreadCatchup(wsUrl, seeded.sequence);
          const snapshot = items[0];
          assertTrue(snapshot?.kind === "snapshot");
          assert.equal(snapshot.snapshotSequence, stored.at(-1)!.sequence);
          assert.equal(snapshot.projection.thread.title, "Updated 1000");
          assert.deepEqual(items.at(-1), { kind: "synchronized" });
        } else {
          // The shell replays the current row of each changed thread past the event caps.
          const items = yield* collectV2ShellCatchup(wsUrl, seeded.sequence);
          assert.deepEqual(
            items.map((item) => item.kind),
            ["thread.updated", "synchronized"],
          );
          const update = items[0];
          assertTrue(update?.kind === "thread.updated");
          assert.equal(update.sequence, stored.at(-1)!.sequence);
          assert.equal(update.thread.title, "Updated 1000");
        }
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("resets cached V2 history when a deleted thread ID is created again", () =>
      Effect.gen(function* () {
        const app = yield* buildAppUnderTest();
        const seeded = yield* seedV2StreamThread(app);
        yield* app.v2.eventSink.write({
          events: [
            {
              id: EventId.make("delete-before-recreation"),
              type: "thread.deleted",
              threadId: transferV2ThreadId,
              occurredAt: seeded.thread.updatedAt,
              payload: { ...seeded.thread, deletedAt: seeded.thread.updatedAt },
            },
          ],
        });
        const recreated = transferV2ThreadCreated(ProviderDriverKind.make("codex"));
        assertTrue(recreated.type === "thread.created");
        yield* app.v2.eventSink.write({
          events: [
            {
              ...recreated,
              id: EventId.make("recreated-thread"),
              payload: { ...recreated.payload, title: "Recreated thread" },
            },
          ],
        });
        const items = yield* collectV2ThreadCatchup(yield* getWsServerUrl("/ws"), seeded.sequence);
        const snapshot = items[0];
        assertTrue(snapshot?.kind === "snapshot");
        assert.equal(snapshot.projection.thread.title, "Recreated thread");
        assert.deepEqual(snapshot.projection.messages, []);
        assert.deepEqual(items.at(-1), { kind: "synchronized" });
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect.each(
      [false, true].map((oversized) => ({
        caseTitle: `synchronizes a deleted V2 thread through authoritative ${oversized ? "changed-row" : "event"} replay`,
        oversized,
      })),
    )("$caseTitle", ({ oversized }) =>
      Effect.gen(function* () {
        const app = yield* buildAppUnderTest();
        const seeded = yield* seedV2StreamThread(app);
        if (oversized) {
          yield* app.v2.eventSink.write({
            events: Array.from({ length: 1_001 }, (_, index) => ({
              id: EventId.make(`deleted-over-limit-${index}`),
              type: "thread.metadata-updated" as const,
              threadId: transferV2ThreadId,
              occurredAt: seeded.thread.updatedAt,
              payload: { ...seeded.thread, title: `Updated ${index}` },
            })),
          });
        }
        const deleted = yield* app.v2.eventSink.write({
          events: [
            {
              id: EventId.make("deleted-thread"),
              type: "thread.deleted",
              threadId: transferV2ThreadId,
              occurredAt: seeded.thread.updatedAt,
              payload: { ...seeded.thread, deletedAt: seeded.thread.updatedAt },
            },
          ],
        });
        const wsUrl = yield* getWsServerUrl("/ws");
        const result = yield* collectV2ThreadCatchup(wsUrl, seeded.sequence).pipe(Effect.result);
        if (oversized) {
          // A deleted thread's snapshot reads as missing; the shell removes it below.
          assertTrue(result._tag === "Failure");
          assert.equal(result.failure._tag, "OrchestrationV2GetThreadProjectionError");
          // SCIENT-FORK: the failure names the missing thread, so a warm client retires its cache.
          assertTrue(
            result.failure._tag === "OrchestrationV2GetThreadProjectionError" &&
              result.failure.reason === "thread_not_found",
          );
        } else {
          assertTrue(result._tag === "Success");
          assert.deepEqual(
            result.success.map((item) => item.kind),
            ["event", "synchronized"],
          );
        }
        // Past the event caps the shell replays the deleted thread's current row: its removal.
        const shell = yield* collectV2ShellCatchup(wsUrl, seeded.sequence);
        assert.isTrue(
          shell.some(
            (item) =>
              item.kind === "thread.removed" &&
              item.threadId === transferV2ThreadId &&
              item.sequence === deleted[0]!.sequence &&
              item.location === "active",
          ),
        );
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect.each(
      (
        [
          { name: "ready", sessionState: "ready", unloadFailure: undefined },
          { name: "no-session", sessionState: "absent", unloadFailure: undefined },
          { name: "stopped", sessionState: "stopped", unloadFailure: undefined },
          { name: "unload-failure", sessionState: "ready", unloadFailure: "failure" },
          { name: "unload-defect", sessionState: "ready", unloadFailure: "defect" },
        ] as const
      ).map((scenario) => ({
        caseTitle: `archives native threads and closes terminals (${scenario.name})`,
        scenario,
      })),
    )("$caseTitle", ({ scenario }) =>
      Effect.gen(function* () {
        const fixture = yield* makeNativeArchiveFixture(
          scenario.name,
          scenario.sessionState,
          scenario.unloadFailure,
        );
        const commandId = CommandId.make(`native-archive-${scenario.name}`);
        const before = yield* fixture.app.v2.eventSink.latestSequence();
        const receipt = yield* fixture.dispatch("thread.archive", commandId);
        assert.isAbove(receipt.sequence, before);
        assert.deepEqual(fixture.effects, []);
        const archived = yield* fixture.app.v2.threads.getThreadProjection(fixture.threadId);
        assert.isNotNull(archived.thread.archivedAt);
        const expectedTypes =
          scenario.sessionState === "ready"
            ? ["provider-session.detach", "terminal.cleanup"]
            : ["terminal.cleanup"];
        const pending = yield* fixture.app.v2.outbox.listByCommandId(commandId);
        assert.sameMembers(
          pending.map((row) => row.request.type),
          expectedTypes,
        );
        assert.isTrue(pending.every((row) => row.status === "pending"));
        if (scenario.sessionState === "ready") {
          assert.isUndefined(
            archived.providerSessions.find((row) => row.id === fixture.providerSessionId),
          );
          const detach = pending.find((row) => row.request.type === "provider-session.detach");
          assertTrue(detach?.request.type === "provider-session.detach");
          assert.equal(detach.request.providerSessionId, fixture.providerSessionId);
          assert.isTrue(detach.request.revokeMcpCredential);
        }
        assert.equal(yield* fixture.app.v2.worker.drain(), expectedTypes.length);
        assert.deepEqual(
          fixture.effects,
          scenario.sessionState === "ready"
            ? [`provider.unload:${fixture.threadId}`, `terminal.close:${fixture.threadId}`]
            : [`terminal.close:${fixture.threadId}`],
        );
        const completed = yield* fixture.app.v2.outbox.listByCommandId(commandId);
        assert.isTrue(completed.every((row) => row.status === "succeeded"));
        const repeated = yield* fixture.dispatch("thread.archive", commandId);
        assert.equal(repeated.sequence, receipt.sequence);
        assert.equal(yield* fixture.app.v2.worker.drain(), 0);
        assert.deepEqual(yield* fixture.app.v2.outbox.listByCommandId(commandId), completed);
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );
  },
);
