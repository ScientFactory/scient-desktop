import * as NodeSqlite from "node:sqlite";

import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  TurnId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  IDLE_COMPACTION_TEXT,
  type OrchestrationV2RunStatus,
} from "@t3tools/contracts/orchestrationV2";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { COMPLETED_ANSWER_TRIM_CHARACTERS } from "@t3tools/shared/scientCompletedAnswer";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import { layerMemory as SqlitePersistenceMemory } from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

declare module "node:sqlite" {
  interface StatementSync {
    // Node 26 has this; @types/node 24 does not declare it yet.
    stat(counter: "vmStep"): number;
  }
}

const layerTest = Layer.mergeAll(
  ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
  SqlitePersistenceMemory,
);
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const driver = ProviderDriverKind.make("codex");
const providerInstanceId = modelSelection.instanceId;
const start = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
const at = (minutes: number) => DateTime.add(start, { minutes });

const runIdOf = (threadId: ThreadId, name: string) => RunId.make(`run:${threadId}:${name}`);
const rootNodeOf = (threadId: ThreadId, name: string) => NodeId.make(`node:${threadId}:${name}`);

const addThread = Effect.fn("addThread")(function* (
  threadId: ThreadId,
  forkedFrom: { readonly threadId: ThreadId; readonly runId: RunId } | null = null,
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  yield* store.apply({
    id: EventId.make(`event:${threadId}:created`),
    type: "thread.created",
    threadId,
    occurredAt: start,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make("project:latest-answer"),
      title: threadId,
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: forkedFrom === null ? null : { type: "run", ...forkedFrom },
      createdAt: start,
      updatedAt: start,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
});

let write = 0;
const putRun = Effect.fn("putRun")(function* (
  threadId: ThreadId,
  name: string,
  ordinal: number,
  status: OrchestrationV2RunStatus,
  completedAt: DateTime.Utc | null = at(ordinal + 0.5),
  rootNodeId: NodeId | null = rootNodeOf(threadId, name),
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const runId = runIdOf(threadId, name);
  write += 1;
  yield* store.apply({
    id: EventId.make(`event:${runId}:${write}`),
    type: "run.updated",
    threadId,
    runId,
    nodeId: rootNodeOf(threadId, name),
    driver,
    providerInstanceId,
    occurredAt: at(ordinal),
    payload: {
      id: runId,
      threadId,
      ordinal,
      providerInstanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${threadId}:${name}:prompt`),
      rootNodeId,
      activeAttemptId: null,
      status,
      requestedAt: at(ordinal),
      startedAt: at(ordinal),
      completedAt,
      checkpointId: null,
      contextHandoffId: null,
    },
  });
  return runId;
});

const putNode = Effect.fn("putNode")(function* (
  threadId: ThreadId,
  run: string,
  id: string,
  parent: NodeId,
  kind: "assistant_message" | "subagent",
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const nodeId = NodeId.make(`node:${threadId}:${id}`);
  yield* store.apply({
    id: EventId.make(`event:${nodeId}`),
    type: "node.updated",
    threadId,
    runId: runIdOf(threadId, run),
    nodeId,
    driver,
    occurredAt: start,
    payload: {
      id: nodeId,
      threadId,
      runId: runIdOf(threadId, run),
      rootNodeId: rootNodeOf(threadId, run),
      parentNodeId: parent,
      kind,
      status: "completed",
      countsForRun: false,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: start,
      completedAt: start,
    },
  });
  return nodeId;
});

const putMessage = Effect.fn("putMessage")(function* (message: {
  readonly threadId: ThreadId;
  readonly id: string;
  readonly runId: RunId | null;
  readonly nodeId: NodeId | null;
  readonly text: string;
  readonly createdAt: number;
  readonly role?: "assistant" | "user";
  readonly streaming?: boolean;
  readonly idleCompaction?: boolean;
}) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const createdAt = at(message.createdAt);
  write += 1;
  yield* store.apply({
    id: EventId.make(`event:${message.id}:${write}`),
    type: "message.updated",
    threadId: message.threadId,
    ...(message.runId === null ? {} : { runId: message.runId }),
    occurredAt: createdAt,
    payload: {
      id: MessageId.make(message.id),
      threadId: message.threadId,
      runId: message.runId,
      nodeId: message.nodeId,
      role: message.role ?? "assistant",
      text: message.text,
      attachments: [],
      streaming: message.streaming ?? false,
      createdBy: message.idleCompaction === true ? "agent" : "user",
      creationSource: message.idleCompaction === true ? "server" : "web",
      ...(message.idleCompaction === true ? { idleCompaction: "onReturn" as const } : {}),
      createdAt,
      updatedAt: createdAt,
    },
  });
});

/** A run with a root answer. */
const answeredRun = Effect.fn("answeredRun")(function* (
  threadId: ThreadId,
  name: string,
  ordinal: number,
  createdAt = ordinal + 0.25,
) {
  const runId = yield* putRun(threadId, name, ordinal, "completed");
  yield* putMessage({
    threadId,
    id: `message:${threadId}:${name}:answer`,
    runId,
    nodeId: rootNodeOf(threadId, name),
    text: `Answer ${name}`,
    createdAt,
  });
  return runId;
});

// The query migration 171 replaced, frozen as the reference for the latest answer's semantics:
// walk the thread's runs newest first and take the newest finished top-level answer of the first
// successful, non-silent run that has one.
const previousLatestAnswer = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly answer: string | null }>`
      SELECT (
        SELECT json_object('turnId', r.run_id, 'messageId', m.message_id,
          'completedAt', r.completed_at)
        FROM orchestration_v2_projection_runs r
        INNER JOIN orchestration_v2_projection_messages m ON m.run_id = r.run_id
        WHERE r.thread_id = t.thread_id AND m.thread_id = t.thread_id
          AND r.status = 'completed'
          AND NOT (
            r.status <> 'failed'
            AND EXISTS (
              SELECT 1 FROM orchestration_v2_projection_messages prompt
              WHERE prompt.message_id = json_extract(r.payload_json, '$.userMessageId')
                AND prompt.role = 'user'
                AND lower(trim(json_extract(prompt.payload_json, '$.text'),
                  ${COMPLETED_ANSWER_TRIM_CHARACTERS})) = ${IDLE_COMPACTION_TEXT}
                AND coalesce(json_array_length(prompt.payload_json, '$.attachments'), 0) = 0
                AND (
                  json_extract(prompt.payload_json, '$.idleCompaction') IS NOT NULL
                  OR (
                    json_extract(prompt.payload_json, '$.createdBy') = 'agent'
                    AND json_extract(prompt.payload_json, '$.creationSource') = 'server'
                  )
                )
            ) AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_turn_items compaction
              WHERE compaction.thread_id = r.thread_id AND compaction.run_id = r.run_id
                AND compaction.type = 'compaction'
                AND compaction.status = 'failed'
            )
          )
          AND r.completed_at IS NOT NULL
          AND m.role = 'assistant'
          AND (
            m.node_id = json_extract(r.payload_json, '$.rootNodeId')
            OR EXISTS (
              SELECT 1 FROM orchestration_v2_projection_nodes answer_node
              WHERE answer_node.thread_id = t.thread_id
                AND answer_node.node_id = m.node_id
                AND json_extract(answer_node.payload_json, '$.kind') = 'assistant_message'
                AND answer_node.parent_node_id = json_extract(r.payload_json, '$.rootNodeId')
            )
          )
          AND m.streaming = 0
          AND trim(json_extract(m.payload_json, '$.text'), ${COMPLETED_ANSWER_TRIM_CHARACTERS}) <> ''
        ORDER BY r.ordinal DESC, m.created_at DESC, m.message_id DESC
        LIMIT 1
      ) AS answer
      FROM orchestration_v2_projection_threads t
      WHERE t.thread_id = ${threadId}
    `;
    const answer = rows[0]?.answer ?? null;
    return answer === null ? null : (JSON.parse(answer) as unknown);
  });

const assertParity = Effect.fn("assertParity")(function* (
  expected: ReadonlyMap<ThreadId, string | null>,
  step: string,
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  for (const [threadId, messageId] of expected) {
    const previous = yield* previousLatestAnswer(threadId);
    const shell = yield* store.getThreadShell(threadId);
    const memory = ProjectionStore.threadShellFromProjection(
      yield* store.getThreadProjection(threadId),
    );
    const label = `${step}: ${threadId}`;
    assert.deepStrictEqual(shell?.latestCompletedAnswer ?? null, previous, label);
    assert.deepStrictEqual(memory.latestCompletedAnswer ?? null, previous, label);
    assert.equal(shell?.latestCompletedAnswer?.messageId ?? null, messageId, label);
  }
});

it.effect("the indexed latest answer matches the run walk it replaced on every history shape", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const expected = new Map<ThreadId, string | null>();
    const thread = (name: string) => ThreadId.make(`thread:latest-answer:${name}`);
    const answerOf = (threadId: ThreadId, run: string) => `message:${threadId}:${run}:answer`;

    const empty = thread("empty");
    yield* addThread(empty);
    expected.set(empty, null);

    const plain = thread("plain");
    yield* addThread(plain);
    yield* answeredRun(plain, "one", 1);
    yield* answeredRun(plain, "two", 2);
    expected.set(plain, answerOf(plain, "two"));

    // Later runs that failed, were cancelled, never answered, answered only whitespace, are
    // still streaming, or completed without a completion time keep the earlier answer.
    const unanswered = thread("unanswered");
    yield* addThread(unanswered);
    yield* answeredRun(unanswered, "answered", 1);
    for (const [ordinal, name, status] of [
      [2, "failed", "failed"],
      [3, "cancelled", "cancelled"],
      [4, "interrupted", "interrupted"],
      [5, "silent-output", "completed"],
      [6, "whitespace", "completed"],
      [7, "streaming", "completed"],
    ] as const) {
      const runId = yield* putRun(unanswered, name, ordinal, status);
      if (name === "silent-output") continue;
      yield* putMessage({
        threadId: unanswered,
        id: answerOf(unanswered, name),
        runId,
        nodeId: rootNodeOf(unanswered, name),
        text: name === "whitespace" ? " \u00a0\n\u3000\ufeff" : `Reply ${name}`,
        createdAt: ordinal + 0.25,
        streaming: name === "streaming",
      });
    }
    const noTime = yield* putRun(unanswered, "no-time", 8, "completed", null);
    yield* putMessage({
      threadId: unanswered,
      id: answerOf(unanswered, "no-time"),
      runId: noTime,
      nodeId: rootNodeOf(unanswered, "no-time"),
      text: "No completion time",
      createdAt: 8.25,
    });
    expected.set(unanswered, answerOf(unanswered, "answered"));

    // An idle compaction is silent unless its compaction failed.
    const silent = thread("silent");
    yield* addThread(silent);
    yield* answeredRun(silent, "answered", 1);
    for (const [ordinal, name] of [
      [2, "compaction"],
      [3, "failed-compaction"],
      [4, "compaction-again"],
    ] as const) {
      yield* putMessage({
        threadId: silent,
        id: `message:${silent}:${name}:prompt`,
        runId: runIdOf(silent, name),
        nodeId: null,
        role: "user",
        text: IDLE_COMPACTION_TEXT,
        createdAt: ordinal,
        idleCompaction: true,
      });
      yield* answeredRun(silent, name, ordinal);
    }
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* store.apply({
      id: EventId.make("event:latest-answer:failed-compaction"),
      type: "turn-item.updated",
      threadId: silent,
      runId: runIdOf(silent, "failed-compaction"),
      nodeId: rootNodeOf(silent, "failed-compaction"),
      driver,
      occurredAt: at(3),
      payload: {
        id: TurnItemId.make("item:latest-answer:failed-compaction"),
        threadId: silent,
        runId: runIdOf(silent, "failed-compaction"),
        nodeId: rootNodeOf(silent, "failed-compaction"),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "failed",
        title: "Compaction",
        startedAt: at(3),
        completedAt: at(3),
        updatedAt: at(3),
        type: "compaction",
        driver,
      },
    });
    expected.set(silent, answerOf(silent, "failed-compaction"));

    // Replies under the run's root count; a subagent's and nested ones do not.
    const subagent = thread("subagent");
    yield* addThread(subagent);
    yield* answeredRun(subagent, "one", 1);
    const reply = yield* putNode(
      subagent,
      "one",
      "reply",
      rootNodeOf(subagent, "one"),
      "assistant_message",
    );
    yield* putMessage({
      threadId: subagent,
      id: `message:${subagent}:reply`,
      runId: runIdOf(subagent, "one"),
      nodeId: reply,
      text: "Top-level reply",
      createdAt: 1.3,
    });
    yield* answeredRun(subagent, "two", 2, 2.1);
    const worker = yield* putNode(
      subagent,
      "two",
      "worker",
      rootNodeOf(subagent, "two"),
      "subagent",
    );
    const nested = yield* putNode(subagent, "two", "nested", worker, "assistant_message");
    for (const [id, nodeId] of [
      ["worker", worker],
      ["nested", nested],
    ] as const) {
      yield* putMessage({
        threadId: subagent,
        id: `message:${subagent}:${id}`,
        runId: runIdOf(subagent, "two"),
        nodeId,
        text: `Subagent ${id}`,
        createdAt: 2.4,
      });
    }
    const unrelated = yield* putRun(subagent, "three", 3, "completed");
    yield* putMessage({
      threadId: subagent,
      id: `message:${subagent}:three`,
      runId: unrelated,
      nodeId: null,
      text: "Runless node",
      createdAt: 3.25,
    });
    expected.set(subagent, answerOf(subagent, "two"));

    // A later run whose messages carry earlier timestamps still wins on ordinal; within a run,
    // ties on time go to the greater message id.
    const outOfOrder = thread("out-of-order");
    yield* addThread(outOfOrder);
    yield* answeredRun(outOfOrder, "one", 1, 500);
    yield* answeredRun(outOfOrder, "two", 2, 10);
    yield* putMessage({
      threadId: outOfOrder,
      id: `${answerOf(outOfOrder, "two")}:b`,
      runId: runIdOf(outOfOrder, "two"),
      nodeId: rootNodeOf(outOfOrder, "two"),
      text: "Same time, greater id",
      createdAt: 10,
    });
    yield* answeredRun(outOfOrder, "three", 3, 5);
    yield* putRun(outOfOrder, "three", 3, "failed");
    expected.set(outOfOrder, `${answerOf(outOfOrder, "two")}:b`);

    // Imported history writes messages, with their original older times, before their runs.
    const imported = thread("imported");
    yield* addThread(imported);
    for (const [name, createdAt] of [
      ["first", -300],
      ["second", -400],
      ["third", -350],
    ] as const) {
      yield* putMessage({
        threadId: imported,
        id: answerOf(imported, name),
        runId: runIdOf(imported, name),
        nodeId: rootNodeOf(imported, name),
        text: `Imported ${name}`,
        createdAt,
      });
    }
    for (const [ordinal, name] of [
      [1, "first"],
      [2, "second"],
      [3, "third"],
    ] as const) {
      yield* putRun(imported, name, ordinal, ordinal === 3 ? "rolled_back" : "completed");
    }
    expected.set(imported, answerOf(imported, "second"));

    const rolledBack = thread("rolled-back");
    yield* addThread(rolledBack);
    yield* answeredRun(rolledBack, "kept", 1);
    yield* answeredRun(rolledBack, "undone", 2);
    yield* putRun(rolledBack, "undone", 2, "rolled_back");
    expected.set(rolledBack, answerOf(rolledBack, "kept"));

    // A fork's copied history is runless, and a message naming its source's run is not its own.
    const forkSource = thread("fork-source");
    yield* addThread(forkSource);
    const sourceRun = yield* answeredRun(forkSource, "source", 1);
    expected.set(forkSource, answerOf(forkSource, "source"));
    const fork = thread("fork");
    yield* addThread(fork, { threadId: forkSource, runId: sourceRun });
    yield* putMessage({
      threadId: fork,
      id: `message:${fork}:copied`,
      runId: null,
      nodeId: null,
      text: "Copied answer",
      createdAt: 1.25,
    });
    yield* putMessage({
      threadId: fork,
      id: `message:${fork}:source-run`,
      runId: sourceRun,
      nodeId: rootNodeOf(forkSource, "source"),
      text: "Source run answer",
      createdAt: 1.5,
    });
    expected.set(fork, null);

    yield* assertParity(expected, "initial");

    const edit = <E, R>(
      step: string,
      write: Effect.Effect<unknown, E, R>,
      threadId: ThreadId,
      answer: string | null,
    ) =>
      Effect.gen(function* () {
        yield* write;
        expected.set(threadId, answer);
        yield* assertParity(expected, step);
      });
    yield* edit("the fork answers", answeredRun(fork, "own", 1), fork, answerOf(fork, "own"));
    yield* edit(
      "the streaming reply finishes",
      putMessage({
        threadId: unanswered,
        id: answerOf(unanswered, "streaming"),
        runId: runIdOf(unanswered, "streaming"),
        nodeId: rootNodeOf(unanswered, "streaming"),
        text: "Reply streaming, finished",
        createdAt: 7.25,
      }),
      unanswered,
      answerOf(unanswered, "streaming"),
    );
    yield* edit(
      "a revert deletes the newest answer",
      sql`DELETE FROM orchestration_v2_projection_messages
        WHERE message_id = ${answerOf(plain, "two")}`,
      plain,
      answerOf(plain, "one"),
    );
    yield* edit(
      "an answer's time moves within its run",
      putMessage({
        threadId: outOfOrder,
        id: answerOf(outOfOrder, "two"),
        runId: runIdOf(outOfOrder, "two"),
        nodeId: rootNodeOf(outOfOrder, "two"),
        text: "Answer two, edited later",
        createdAt: 11,
      }),
      outOfOrder,
      answerOf(outOfOrder, "two"),
    );
    yield* edit(
      "a run's ordinal moves past its successors",
      putRun(imported, "first", 9, "completed", at(1.5)),
      imported,
      answerOf(imported, "first"),
    );
    yield* edit(
      "the rolled-back run is restored below the moved run",
      putRun(imported, "third", 3, "completed"),
      imported,
      answerOf(imported, "first"),
    );
    yield* edit(
      "the moved run returns",
      putRun(imported, "first", 1, "completed", at(1.5)),
      imported,
      answerOf(imported, "third"),
    );
    yield* edit(
      "an answer's text is cleared",
      putMessage({
        threadId: rolledBack,
        id: answerOf(rolledBack, "kept"),
        runId: runIdOf(rolledBack, "kept"),
        nodeId: rootNodeOf(rolledBack, "kept"),
        text: "\t ",
        createdAt: 1.25,
      }),
      rolledBack,
      null,
    );
    yield* edit(
      "a message moves into another run",
      putMessage({
        threadId: rolledBack,
        id: answerOf(rolledBack, "undone"),
        runId: runIdOf(rolledBack, "kept"),
        nodeId: rootNodeOf(rolledBack, "kept"),
        text: "Moved into the kept run",
        createdAt: 2.25,
      }),
      rolledBack,
      answerOf(rolledBack, "undone"),
    );
    yield* edit(
      "a purge removes a run but not its messages",
      sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = ${runIdOf(subagent, "two")}`,
      subagent,
      `message:${subagent}:reply`,
    );
  }).pipe(Effect.provide(layerTest)),
);

// The web acknowledges the answer it finds in memory and the sidebar shows the shell's; both must
// pick the same one. Like T3's root-node matches (SQL `IS`, JS `===`), a run without a root node
// owns the messages without a node.
it.effect(
  "the shell and the in-memory lookup agree on an answer with no node in a rootless run",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:latest-answer:rootless");
      const answerId = `message:${threadId}:rootless:answer`;
      yield* addThread(threadId);
      const runId = yield* putRun(threadId, "rootless", 1, "completed", at(1.5), null);
      yield* putMessage({
        threadId,
        id: answerId,
        runId,
        nodeId: null,
        text: "Answer",
        createdAt: 1.25,
      });

      const shell = yield* store.getThreadShell(threadId);
      const memory = ProjectionStore.threadShellFromProjection(
        yield* store.getThreadProjection(threadId),
      );
      assert.equal(memory.latestCompletedAnswer?.messageId ?? null, answerId);
      assert.deepStrictEqual(shell?.latestCompletedAnswer ?? null, memory.latestCompletedAnswer);
    }).pipe(Effect.provide(layerTest)),
);

// Quiet scheduled checks can add thousands of runs that never answer. The shell must find the
// answer before them from the index, at the same cost as without them.
it.effect("finds the latest answer past 5,000 runs without one, from its index", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:latest-answer:quiet");
    const history = 5_000;
    yield* addThread(threadId);
    const answered = yield* answeredRun(threadId, "answered", 1);
    const template = yield* putRun(threadId, "template", 2, "completed");
    // Every other run left a whitespace-only reply, which is no answer either.
    yield* sql`
      WITH RECURSIVE n(i) AS (SELECT 3 UNION ALL SELECT i + 1 FROM n WHERE i < ${history + 1})
      INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, provider_thread_id, status,
        requested_at, completed_at, payload_json
      )
      SELECT 'run:quiet:' || i, thread_id, i, provider, provider_thread_id, status,
        requested_at, completed_at,
        json_set(payload_json, '$.id', 'run:quiet:' || i, '$.ordinal', i,
          '$.rootNodeId', 'node:quiet:' || i)
      FROM n, orchestration_v2_projection_runs WHERE run_id = ${template}`;
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
      )
      SELECT 'message:quiet:' || ordinal, thread_id, run_id, 'node:quiet:' || ordinal,
        'assistant', 0, requested_at, requested_at, json_object('text', char(10, 160, 32))
      FROM orchestration_v2_projection_runs
      WHERE run_id GLOB 'run:quiet:*' AND ordinal % 2 = 0`;

    const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const shell = yield* store.getThreadShell(threadId).pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) => {
        statements.push(statement.compile());
        return Effect.succeed(statement);
      }),
    );
    assert.equal(shell?.latestCompletedAnswer?.turnId, TurnId.make(answered));

    const shellStatements = statements.filter(([query]) =>
      query.includes("latest_completed_answer_json"),
    );
    assert.lengthOf(shellStatements, 1);
    const [query, params] = shellStatements[0]!;
    const plan = yield* sql.unsafe<{
      readonly id: number;
      readonly parent: number;
      readonly detail: string;
    }>(`EXPLAIN QUERY PLAN ${query}`, params as Array<unknown>);
    const candidates = plan.find((row) => row.detail.includes("answer_candidate"));
    assert.equal(
      candidates?.detail,
      "SEARCH answer_candidate USING PRIMARY KEY (thread_id=?)",
      "The latest answer reads scient_latest_answer_candidates by thread, in key order",
    );
    // The subquery's own steps: the key walk with no sort, then one lookup per candidate.
    const steps = plan
      .filter((row) => row.parent === candidates!.parent)
      .map((row) => row.detail)
      .filter((detail) => !detail.startsWith("CORRELATED"));
    assert.lengthOf(steps, 3, steps.join("\n"));
    assert.match(steps[1]!, /^SEARCH r USING .*\(run_id=\?/u);
    assert.match(steps[2]!, /^SEARCH m USING .*\(message_id=\?/u);

    // The whole shell read costs the same without the quiet history.
    const path = "file:/latest-answer-quiet?vfs=memdb";
    using copy = new NodeSqlite.DatabaseSync(path);
    yield* sql`VACUUM INTO ${path}`;
    const vmSteps = () => {
      const statement = copy.prepare(query);
      statement.all(...(params as ReadonlyArray<NodeSqlite.SQLInputValue>));
      return statement.stat("vmStep");
    };
    const withHistory = vmSteps();
    copy.exec(
      `DELETE FROM orchestration_v2_projection_messages WHERE message_id GLOB 'message:quiet:*'`,
    );
    copy.exec(`DELETE FROM orchestration_v2_projection_runs WHERE run_id GLOB 'run:quiet:*'`);
    assert.isAtMost(withHistory, vmSteps() * 1.1);
  }).pipe(Effect.provide(layerTest)),
);
