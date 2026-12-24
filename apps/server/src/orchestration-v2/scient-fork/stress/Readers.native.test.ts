import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { ProjectionStoreV2 } from "../../ProjectionStore.ts";
import {
  ProjectionReplay,
  layer as projectionReplayLayer,
} from "../../../../testkit/ProjectionReplay.ts";
import { fork, remove, run, seed } from "./stressHarness.ts";
import { EventId, MessageId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { createAttachmentId } from "../../../attachmentStore.ts";
import { EventSinkV2 } from "../../EventSink.ts";

it.live(
  "six-level chains keep all surviving visible rows after nonsequential deletion and rebuild",
  () =>
    run(
      Effect.gen(function* () {
        const store = yield* ProjectionStoreV2;
        const source = yield* seed({
          turns: 3,
          reasoning: true,
          workLog: true,
          workLogPerTurn: 2,
          attachments: true,
        });
        const levels = [source];
        for (let level = 1; level <= 6; level++)
          levels.push((yield* fork(levels.at(-1)!.thread.id, `chain-${level}`)).projection);
        for (const level of levels) {
          assert.deepEqual(
            level.messages.map((m) => m.text),
            source.messages.map((m) => m.text),
          );
          assert.equal(yield* store.getMessageCount(level.thread.id), level.messages.length);
          const shell = yield* store.getThreadShell(level.thread.id);
          assert.ok(shell);
          assert.equal(shell.visibleItemCount, level.visibleTurnItems.length);
          for (const view of ["activity", "messages"] as const) {
            const expected = level.visibleTurnItems.filter(
              (row) =>
                view === "activity" ||
                ["user_message", "assistant_message", "proposed_plan"].includes(row.item.type),
            );
            const collected = [];
            let afterPosition = -1;
            while (true) {
              const page = yield* store.getTimelinePage(level.thread.id, {
                view,
                limit: 1,
                afterPosition,
              });
              assert.equal(page.totalItems, level.visibleTurnItems.length);
              collected.push(...page.items);
              if (!page.hasMore) break;
              assert.isAbove(page.items.length, 0);
              afterPosition = page.items.at(-1)!.position;
            }
            assert.deepEqual(collected, expected, `level ${level.thread.id}, view ${view}`);
          }
        }
        const live = new Set(levels.map((p) => p.thread.id));
        for (const index of [0, 3, 1, 5, 2, 4]) {
          yield* remove(levels[index]!.thread.id);
          live.delete(levels[index]!.thread.id);
          for (const level of levels.filter((p) => live.has(p.thread.id))) {
            const after = yield* store.getThreadProjection(level.thread.id);
            assert.deepEqual(after.visibleTurnItems, level.visibleTurnItems);
            assert.deepEqual(after.messages, level.messages);
          }
        }
        const verification = yield* ProjectionReplay.use((m) => m.rebuild).pipe(
          Effect.provide(projectionReplayLayer),
        );
        assert.isTrue(verification.valid);
        assert.deepEqual(
          (yield* store.getThreadProjection(levels[6]!.thread.id)).visibleTurnItems,
          levels[6]!.visibleTurnItems,
        );
      }),
    ),
);

it.live("a fork keeps the tool page it shows, not one its original was rewritten to show", () =>
  run(
    Effect.gen(function* () {
      const source = yield* seed({ turns: 2 });
      const store = yield* ProjectionStoreV2;
      const sink = yield* EventSinkV2;
      const now = yield* DateTime.now;
      const shownPage = createAttachmentId(source.thread.id, "html")!;
      const laterPage = createAttachmentId(source.thread.id, "html")!;
      const toolItem = (page: string) => ({
        id: TurnItemId.make(`${source.thread.id}~page-tool`),
        type: "dynamic_tool" as const,
        threadId: source.thread.id,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed" as const,
        title: "Weather",
        toolName: "weather.get_weather",
        input: {},
        output: {
          t3McpApp: {
            attachmentId: page,
            server: "weather",
            tool: "get_weather",
            resourceUri: "ui://weather/dashboard",
          },
        },
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      });
      const lastAnswer = source.turnItems.findLast((item) => item.type === "assistant_message")!;
      const lastMessage = source.messages.findLast((message) => message.role === "assistant")!;
      assert.ok(lastAnswer.type === "assistant_message");
      const laterId = MessageId.make(`${lastMessage.id}~after-page`);
      yield* sink.write({
        events: [
          {
            id: EventId.make("page-tool-shown"),
            threadId: source.thread.id,
            type: "turn-item.updated",
            occurredAt: now,
            payload: toolItem(shownPage),
          },
          {
            id: EventId.make("page-tool-answer-message"),
            threadId: source.thread.id,
            type: "message.updated",
            occurredAt: now,
            payload: { ...lastMessage, id: laterId, text: "After the page" },
          },
          {
            id: EventId.make("page-tool-answer-item"),
            threadId: source.thread.id,
            type: "turn-item.updated",
            occurredAt: now,
            payload: {
              ...lastAnswer,
              id: TurnItemId.make(`${lastAnswer.id}~after-page`),
              messageId: laterId,
              text: "After the page",
            },
          },
        ],
      });
      const child = (yield* fork(source.thread.id, "page-rewrite-child")).projection;
      assert.isTrue(child.visibleTurnItems.some((row) => row.item.type === "dynamic_tool"));
      // The original is rewritten to show another page; the fork keeps its own.
      yield* sink.write({
        events: [
          {
            id: EventId.make("page-tool-rewritten"),
            threadId: source.thread.id,
            type: "turn-item.updated",
            occurredAt: now,
            payload: toolItem(laterPage),
          },
        ],
      });
      yield* remove(source.thread.id);
      const released = yield* store.getReleasableFiles(source.thread.id);
      assert.include(released, laterPage);
      assert.notInclude(released, shownPage);
    }),
  ),
);
