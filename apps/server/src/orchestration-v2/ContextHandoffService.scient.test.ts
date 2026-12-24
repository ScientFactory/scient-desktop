import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../config.ts";
import * as AllocatorCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { captureForkContext } from "./scient-fork/ForkContextBoundary.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type { ContextHistoryCandidate } from "./scient-fork/ContextHistoryCandidates.ts";

const layerTest = ContextHandoffService.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "scient-handoff-" })),
  Layer.provide(NodeServices.layer),
  Layer.provide(IdAllocator.layer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom))),
);

// Bounded fork reads take body-less references, so the `/clear` boundary reads the prompts itself.
const threadId = ThreadId.make("thread:bounded-clear");
const run = (id: string, ordinal: number, freshContext?: true) =>
  ({
    id: RunId.make(id),
    ordinal,
    status: "completed",
    userMessageId: MessageId.make(`message:${id}`),
    startedAt: "2026-01-01T00:00:00.000Z",
    ...(freshContext ? { freshContext } : {}),
  }) as unknown as OrchestrationV2Run;
const candidate = (id: string, runId: string | null): ContextHistoryCandidate => ({
  sourceOnly: true,
  id: TurnItemId.make(id),
  threadId,
  runId: runId === null ? null : RunId.make(runId),
  nodeId: null,
  type: "user_message",
  inputIntent: "turn_start",
  partialSnapshot: false,
});
const prompt = (runId: string, scheduledTaskId?: string) =>
  ({
    id: TurnItemId.make(`prompt:${runId}`),
    threadId,
    runId: RunId.make(runId),
    type: "user_message",
    inputIntent: "turn_start",
    messageId: MessageId.make(`message:${runId}`),
    ordinal: 1,
    ...(scheduledTaskId === undefined ? {} : { scheduledTaskId }),
  }) as unknown as OrchestrationV2TurnItem;

it("uses started resets only and preserves earlier cuts and interleaved exclusions in descendants", () => {
  const runs = [
    run("before", 1),
    run("schedule", 2, true),
    { ...run("queued", 3, true), status: "queued" as const, startedAt: null },
    { ...run("cancelled", 4, true), status: "cancelled" as const, startedAt: null },
    run("first", 5, true),
    run("second", 6, true),
  ];
  const items = [
    prompt("before"),
    prompt("schedule", "task"),
    prompt("queued"),
    prompt("cancelled"),
    prompt("first"),
    prompt("before"),
    prompt("first"),
    prompt("second"),
  ];
  const source = { kind: "settled-run", runId: RunId.make("second") } as const;
  const parent = captureForkContext(items, { runs, visibleTurnItems: [] }, source);
  assert.deepEqual(parent.resets, [
    { start: 4, excluded: [5] },
    { start: 7, excluded: [] },
  ]);
  const inherited = items.map((item) => ({ ...item, runId: null }));
  const cut = (length: number) =>
    captureForkContext(
      inherited.slice(0, length),
      { runs: [], visibleTurnItems: [] },
      source,
      parent,
    ).resets;
  assert.deepEqual(cut(7), [{ start: 4, excluded: [5] }]);
  assert.deepEqual(cut(5), [{ start: 4, excluded: [] }]);
  assert.deepEqual(cut(4), []);
});

it("keeps the current context for a scheduled fresh prompt opened as a draft", () => {
  const scheduled = { ...prompt("scheduled", "task"), freshContext: true as const };
  assert.ok(scheduled.type === "user_message");
  const result = captureForkContext(
    [prompt("before")],
    {
      runs: [run("before", 1), run("scheduled", 2, true)],
      visibleTurnItems: [
        {
          visibility: "local",
          position: 1,
          sourceItemId: scheduled.id,
          sourceThreadId: threadId,
          item: scheduled,
        },
      ],
    },
    { kind: "user-message", messageId: scheduled.messageId },
  );
  assert.deepEqual(result.resets, []);
});

const readBounded = (scheduledTaskId?: string) => {
  const source = {
    thread: {
      id: threadId,
      historyOrigin: "scient_fork",
      forkedFrom: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    } as unknown as OrchestrationV2AppThread,
    runs: [run("run:before", 1), run("run:fresh", 2, true)],
    attempts: [],
  };
  return ContextHandoffService.readPortableForkItems(
    {
      getForkHistoryItems: () => Effect.die("A bounded read keeps bodies out of memory."),
      getBoundedHandoffItems: () => Effect.die("A bounded read keeps bodies out of memory."),
      getForkSourceRunIds: () => Effect.die("A Scient fork records no run membership."),
      getThreadRecords: () =>
        Effect.succeed({ turnItems: [prompt("run:fresh", scheduledTaskId)] }) as never,
      getContextHistoryCandidates: () =>
        Effect.succeed([
          candidate("item:frozen", null),
          candidate("item:before", "run:before"),
          candidate("item:fresh", "run:fresh"),
        ]),
    },
    source,
    source.runs[1]!,
    true,
    source.thread,
  ).pipe(Effect.map((items) => items.map((item) => item.id)));
};

it.effect("a bounded portable fork starts at the source's /clear", () =>
  Effect.gen(function* () {
    assert.deepEqual(yield* readBounded(), [TurnItemId.make("item:fresh")]);
  }),
);

it.effect("a bounded portable fork keeps history past a scheduled fresh run", () =>
  Effect.gen(function* () {
    assert.deepEqual(yield* readBounded("task:scheduled"), [
      TurnItemId.make("item:frozen"),
      TurnItemId.make("item:before"),
      TurnItemId.make("item:fresh"),
    ]);
  }),
);

function importedItem(
  input:
    | {
        readonly role: "user";
        readonly id: string;
        readonly text: string;
        readonly ordinal: number;
      }
    | {
        readonly role: "assistant";
        readonly id: string;
        readonly text: string;
        readonly ordinal: number;
      },
): OrchestrationV2TurnItem {
  const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
  const base = {
    id: TurnItemId.make(`turn-item:${input.id}`),
    threadId: ThreadId.make("thread:legacy-context"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.ordinal,
    status: "completed" as const,
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    messageId: MessageId.make(`message:${input.id}`),
    text: input.text,
  };
  return input.role === "user"
    ? {
        ...base,
        createdBy: "user",
        creationSource: "server",
        type: "user_message",
        inputIntent: "turn_start",
        attachments: [],
      }
    : {
        ...base,
        type: "assistant_message",
        streaming: false,
      };
}

it.effect(
  "stores immutable source references instead of a transcript on the default Scient path",
  () =>
    Effect.gen(function* () {
      const service = yield* ContextHandoffService.ContextHandoffServiceV2;
      const text = "historical output ".repeat(60_000);
      const handoff = yield* service.prepareProviderHandoff({
        threadId: ThreadId.make("thread:legacy-context"),
        targetRunId: RunId.make("run:next"),
        transferId: null,
        purpose: "scient_fork",
        fromProviderThreadIds: [],
        toProviderThreadId: ProviderThreadId.make("provider-thread:next"),
        fromProviderInstanceId: ProviderInstanceId.make("codex"),
        toProviderInstanceId: ProviderInstanceId.make("codex"),
        coveredRunOrdinals: { from: 1, to: 1 },
        strategy: "full_thread_summary",
        items: Array.from({ length: 12 }, (_, ordinal) =>
          importedItem({
            role: ordinal === 0 ? "user" : "assistant",
            id: `large:${ordinal}`,
            text,
            ordinal,
          }),
        ),
        createdAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z"),
      });
      assert.isBelow(JSON.stringify(handoff).length, 16_000);
      assert.notInclude(handoff.summaryText, text);
      assert.deepEqual(handoff.history?.messages ?? [], []);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("portable fork references keep frozen rows and drop removed conversation", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:frozen-parent");
    const run = (id: string, ordinal: number, status: OrchestrationV2Run["status"]) =>
      ({ id: RunId.make(id), ordinal, status }) as OrchestrationV2Run;
    const candidate = (
      id: string,
      runId: string | null,
      inputIntent: string,
    ): ContextHistoryCandidate => ({
      sourceOnly: true,
      id: TurnItemId.make(id),
      threadId,
      runId: runId === null ? null : RunId.make(runId),
      nodeId: null,
      type: "user_message",
      inputIntent,
      partialSnapshot: false,
    });
    const source = {
      thread: {
        id: threadId,
        historyOrigin: "scient_fork",
        forkedFrom: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      } as unknown as OrchestrationV2AppThread,
      runs: [
        run("run:rolled-back", 1, "rolled_back"),
        run("run:cancelled", 2, "cancelled"),
        run("run:kept", 3, "completed"),
        run("run:later", 4, "running"),
      ],
      attempts: [],
    };
    const requested: Array<ReadonlyArray<RunId | null> | undefined> = [];
    const items = yield* ContextHandoffService.readPortableForkItems(
      {
        getForkHistoryItems: () => Effect.die("A bounded read keeps bodies out of memory."),
        getBoundedHandoffItems: () => Effect.die("A bounded read keeps bodies out of memory."),
        getThreadRecords: () => Effect.die("A Scient fork names no run-fork ancestor."),
        getForkSourceRunIds: () => Effect.die("A Scient fork records no run membership."),
        getContextHistoryCandidates: (_threadId, runIds) =>
          Effect.sync(() => {
            requested.push(runIds);
            return [
              candidate("item:frozen", null, "turn_start"),
              candidate("item:rolled-back", "run:rolled-back", "turn_start"),
              candidate("item:cancelled-queued", "run:cancelled", "queued_turn"),
              candidate("item:kept", "run:kept", "turn_start"),
            ];
          }),
      },
      source,
      source.runs[2]!,
      true,
      source.thread,
    );

    assert.deepEqual(requested, [
      [RunId.make("run:rolled-back"), RunId.make("run:cancelled"), RunId.make("run:kept"), null],
    ]);
    assert.deepEqual(
      items.map((item) => item.id),
      [TurnItemId.make("item:frozen"), TurnItemId.make("item:kept")],
    );
  }),
);

it.effect("a Scient fork resolves local copies and frozen rows together", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:frozen-digest-parent");
    const frozen = importedItem({ role: "user", id: "frozen", text: "Frozen", ordinal: 0 });
    const imported = importedItem({ role: "user", id: "imported", text: "Imported", ordinal: 1 });
    const source = {
      thread: {
        id: threadId,
        historyOrigin: "scient_fork",
        forkedFrom: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      } as unknown as OrchestrationV2AppThread,
      runs: [],
      attempts: [],
    };
    const items = yield* ContextHandoffService.readPortableForkItems(
      {
        getContextHistoryCandidates: () => Effect.die("A full read uses bodies."),
        getForkHistoryItems: (id, local) => {
          assert.equal(id, threadId);
          assert.deepEqual<unknown>(local, [frozen, imported]);
          return Effect.succeed(local ?? []);
        },
        // The thread's own runless rows include the copy its history already lists.
        getBoundedHandoffItems: () => Effect.succeed([frozen, imported]),
        getThreadRecords: () => Effect.die("A Scient fork names no run-fork ancestor."),
        getForkSourceRunIds: () => Effect.die("A Scient fork records no run membership."),
      },
      source,
      null,
      false,
      source.thread,
    );
    assert.deepEqual(
      items.map((item) => item.id),
      [frozen.id, imported.id],
    );
  }),
);
