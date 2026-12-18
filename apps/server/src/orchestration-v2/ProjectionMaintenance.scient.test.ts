import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import {
  scientBatchGraph,
  scientCandidateSources,
  scientHandoffShownThreads,
  scientLiveForkShownThreads,
  scientShownSources,
  scientThreadContentTables,
} from "./scient-fork/DeletedThreadPurge.ts";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";

// Scient forks and handoffs show their sources' rows by reference, so purging a deleted source
// must wait until nothing shows it.

const database = SqlitePersistence.layerMemory;
const eventStoreProvided = EventStore.layer.pipe(Layer.provideMerge(database));
const projectionStoreProvided = ProjectionStore.layer.pipe(Layer.provideMerge(database));
const stores = Layer.mergeAll(database, eventStoreProvided, projectionStoreProvided);
const layerTest = Layer.mergeAll(
  stores,
  OrchestrationEventStore.layer.pipe(Layer.provide(database)),
  EventSink.layer.pipe(Layer.provide(stores)),
  ProjectionMaintenance.layer.pipe(Layer.provide(stores)),
);

const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };

function makeThread(threadId: ThreadId, now: DateTime.Utc): OrchestrationV2AppThread {
  return {
    id: threadId,
    projectId: ProjectId.make(`project:${threadId}`),
    title: "Turn item compaction",
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function threadCreated(thread: OrchestrationV2AppThread, now: DateTime.Utc) {
  return {
    id: EventId.make("event:turn-item-compaction:thread"),
    type: "thread.created",
    threadId: thread.id,
    providerInstanceId,
    occurredAt: now,
    payload: thread,
  } satisfies OrchestrationV2DomainEvent;
}
function messageUpdated(threadId: ThreadId, now: DateTime.Utc, text: string) {
  return {
    id: EventId.make(`event:purge:${threadId}:message`),
    type: "message.updated",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: MessageId.make(`message:${threadId}`),
      threadId,
      runId: null,
      nodeId: null,
      role: "user",
      text,
      attachments: [],
      streaming: false,
      createdAt: now,
      updatedAt: now,
    },
  } satisfies OrchestrationV2DomainEvent;
}

const writeThread = (thread: OrchestrationV2AppThread, now: DateTime.Utc) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    Effect.gen(function* () {
      yield* sink.write({
        events: [{ ...threadCreated(thread, now), id: EventId.make(`event:purge:${thread.id}`) }],
      });
      yield* sink.write({ events: [messageUpdated(thread.id, now, `secret in ${thread.id}`)] });
    }),
  );

const deleteThread = (thread: OrchestrationV2AppThread, now: DateTime.Utc) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    sink.write({
      events: [
        {
          id: EventId.make(`event:purge:${thread.id}:deleted`),
          type: "thread.deleted",
          threadId: thread.id,
          providerInstanceId,
          occurredAt: now,
          payload: { ...thread, deletedAt: now, updatedAt: now },
        },
      ],
    }),
  );
const contentRowCount = (threadId: ThreadId) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(ProjectionMaintenance.DELETED_THREAD_CONTENT_TABLES, (table) =>
      sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM ${sql(table)} WHERE thread_id = ${threadId}
        `.pipe(Effect.map((rows) => rows[0]?.count ?? 0)),
    ),
  ).pipe(Effect.map((counts) => counts.reduce((sum, count) => sum + count, 0)));

it.effect.each([false, true])(
  "a deleted source a Scient fork shows stays until that fork is deleted (offline=%s)",
  (offline) =>
    Effect.gen(function* () {
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const source = makeThread(ThreadId.make("thread:purge-scient-source"), now);
      const fork = makeThread(ThreadId.make("thread:purge-scient-fork"), now);
      yield* writeThread(source, now);
      yield* writeThread(fork, now);
      yield* sql`
      INSERT INTO scient_fork_history
        (thread_id, position, source_thread_id, source_item_id, item_type, message_id, turn_start, user_turn)
      VALUES (${fork.id}, 0, ${source.id}, 'item:shown', 'user_message', NULL, 1, 1)
    `;
      yield* sql`
      INSERT INTO scient_fork_frozen_items (thread_id, position, item_json, message_json)
      VALUES (${fork.id}, 0, '{"text":"frozen secret"}', NULL)
    `;

      yield* deleteThread(source, now);
      if (offline) yield* maintenance.pruneEventStore(Effect.void, { offline });
      else assert.equal(yield* maintenance.purgeDeletedThread(source.id), 0);
      assert.isAbove(yield* contentRowCount(source.id), 0);

      yield* deleteThread(fork, now);
      if (offline) yield* maintenance.pruneEventStore(Effect.void, { offline });
      else yield* maintenance.purgeDeletedThread(fork.id);
      assert.equal(yield* contentRowCount(source.id), 0);
      assert.equal(yield* contentRowCount(fork.id), 0);
      assert.isEmpty(
        yield* sql`SELECT thread_id FROM scient_fork_history WHERE thread_id = ${fork.id}`,
      );
      assert.deepStrictEqual(
        yield* sql`SELECT thread_id FROM scient_fork_frozen_items WHERE thread_id = ${fork.id}`,
        [],
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a deleted thread a handoff reads by reference keeps its content", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const source = makeThread(ThreadId.make("thread:purge-handoff-source"), now);
    yield* writeThread(source, now);
    yield* sql`
      INSERT INTO scient_handoff_history
        (source_id, position, view_thread_id, source_thread_id, source_item_id, fork_position, run_status, body_id)
      VALUES ('handoff-source:purge', 0, ${source.id}, ${source.id}, 'item:handed-off', NULL, NULL, NULL)
    `;

    yield* deleteThread(source, now);
    assert.equal(yield* maintenance.purgeDeletedThread(source.id), 0);
    assert.isAbove(yield* contentRowCount(source.id), 0);

    yield* sql`UPDATE scient_handoff_history SET body_id = 'body:frozen' WHERE source_id = 'handoff-source:purge'`;
    yield* maintenance.purgeDeletedThread(source.id);
    assert.equal(yield* contentRowCount(source.id), 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a handoff range keeps its deleted fork view and the source that view shows", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const source = makeThread(ThreadId.make("thread:purge-range-source"), now);
    const fork = makeThread(ThreadId.make("thread:purge-range-fork"), now);
    yield* writeThread(source, now);
    yield* writeThread(fork, now);
    yield* sql`
      INSERT INTO scient_fork_history
        (thread_id, position, source_thread_id, source_item_id, item_type, message_id, turn_start, user_turn)
      VALUES (${fork.id}, 0, ${source.id}, 'item:ranged', 'user_message', NULL, 1, 1)
    `;
    yield* sql`
      INSERT INTO scient_fork_frozen_items (thread_id, position, item_json, message_json)
      VALUES (${fork.id}, 0, '{"text":"frozen view"}', NULL)
    `;
    yield* sql`
      INSERT INTO scient_handoff_history_ranges
        (source_id, position, item_count, view_thread_id, fork_position)
      VALUES ('handoff-source:range', 0, 1, ${fork.id}, 0)
    `;

    yield* deleteThread(fork, now);
    yield* deleteThread(source, now);
    assert.equal(yield* maintenance.purgeDeletedThread(fork.id), 0);
    assert.equal(yield* maintenance.purgeDeletedThread(source.id), 0);
    assert.isAbove(yield* contentRowCount(source.id), 0);
    assert.equal(
      (yield* sql`SELECT thread_id FROM scient_fork_frozen_items WHERE thread_id = ${fork.id}`)
        .length,
      1,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  "live",
  "merge",
  "source",
  "view",
  "range",
  "work",
  "task",
  "restore",
  "unowned",
] as const)("rechecks a deleted fork between batches with a late %s owner", (kind) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    for (const id of ["victim", "raw", "shared", "run", "parent"]) {
      const thread = makeThread(ThreadId.make(id), now);
      yield* writeThread(thread, now);
      if (id !== "parent") yield* deleteThread(thread, now);
    }
    // Reverse traversal must cross an ordinary fork, a shared block and a run fork.
    // The cycle must terminate even when no root keeps any of these deleted threads.
    yield* sql`INSERT INTO scient_fork_history VALUES
      ('raw',0,'victim','v','user_message',NULL,1,1),('raw',1,'run','r','user_message',NULL,1,1)`;
    yield* sql`INSERT INTO scient_fork_blocks VALUES (1,zeroblob(32))`;
    yield* sql`INSERT INTO scient_fork_members VALUES (1,0,'raw','c','user_message',NULL,1,1)`;
    yield* sql`INSERT INTO scient_fork_spans(thread_id,base,block) VALUES ('shared',0,1)`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,
      '$.forkedFrom',json_object('type','run','threadId','shared')) WHERE thread_id='run'`;
    yield* sql`WITH RECURSIVE ids(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM ids WHERE i<74)
      INSERT INTO scient_fork_history SELECT 'victim',i,'parent','item:'||i,'user_message',NULL,1,1 FROM ids`;
    const between = {
      live: sql`UPDATE orchestration_v2_projection_threads SET deleted_at=NULL WHERE thread_id='run'`,
      merge: sql`INSERT INTO orchestration_v2_projection_context_transfers
        (context_transfer_id,source_thread_id,target_thread_id,type,status,updated_at,payload_json)
        VALUES ('m','run','parent','merge_back','pending','now','{}')`,
      source: sql`INSERT INTO scient_handoff_history VALUES ('h',0,'parent','run','i',NULL,NULL,NULL)`,
      view: sql`INSERT INTO scient_handoff_history VALUES ('h',0,'run','parent','i',0,NULL,NULL)`,
      range: sql`INSERT INTO scient_handoff_history_ranges VALUES ('h',0,1,'run',0)`,
      work: sql`INSERT INTO orchestration_v2_effect_outbox
        (effect_id,command_id,thread_id,effect_type,payload_json,status,available_at,created_at,updated_at)
        VALUES ('e','cmd','victim','terminal.cleanup','{}','pending','now','now','now')`,
      task: sql`INSERT INTO orchestration_v2_projection_subagents
        (subagent_id,thread_id,parent_node_id,provider,child_thread_id,origin,status,updated_at,payload_json)
        VALUES ('s','parent','n','codex','victim','test','running','now','{}')`,
      restore: sql`UPDATE orchestration_v2_projection_threads SET deleted_at=NULL WHERE thread_id='victim'`,
      unowned: sql`INSERT INTO scient_handoff_history VALUES ('h',0,'run','run','i',0,NULL,'frozen')`,
    }[kind];
    let batches = 0;
    yield* maintenance.purgeDeletedThread(ThreadId.make("victim")).pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) => {
        if (!/DELETE FROM "scient_fork_history"/.test(statement.compile()[0]) || ++batches !== 2)
          return Effect.succeed(statement);
        return between.pipe(
          Effect.provideService(Statement.CurrentTransformer, undefined),
          Effect.orDie,
          Effect.as(statement),
        );
      }),
    );
    assert.equal(batches, 2);
    assert.deepEqual(
      yield* sql`SELECT COUNT(*) AS n FROM scient_fork_history WHERE thread_id='victim'`,
      [{ n: kind === "unowned" ? 0 : 25 }],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("uses indexed owner lookups on the writer", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const plan = yield* sql<{
      detail: string;
    }>`EXPLAIN QUERY PLAN ${scientBatchGraph(sql, "victim")} SELECT * FROM shown`;
    const detail = plan.map((row) => row.detail).join("\n");
    for (const index of [
      "scient_run_forks_by_source",
      "scient_fork_history_source(?:_message)?",
      "scient_fork_blocks_by_source",
      "scient_spans_block",
      "scient_handoff_fork_owner",
      "scient_handoff_history_owner",
      "scient_handoff_history_ranges_fork",
    ]) {
      assert.match(detail, new RegExp("SEARCH .*" + index + " "));
    }
  }).pipe(Effect.provide(layerTest)),
);

// T3's purge keeps a deleted thread while a live owner shows it: its `shown` CTE seeds from live
// owners and follows `forkedFrom`, and its `candidate` CTE lets deleting a fork release the sources
// it showed. A Scient fork has no `forkedFrom`; it shows its sources through scient_fork_history and
// compact spans. Each T3 branch therefore needs a Scient counterpart in DeletedThreadPurge.ts.

type ForkEdge = (typeof forkEdges)[number];
const forkEdges = ["run", "history", "span"] as const;
// source <- middle (lower edge) <- top (upper edge). The source is always deleted. A deleted top
// still owns its chain while a pending merge-back or a saved handoff reads it.
const forkShapes = forkEdges.flatMap((lower) =>
  forkEdges.flatMap((upper) =>
    (["live", "deleted"] as const).flatMap((middle) =>
      (["live", "deleted", "merge", "handoff"] as const).map((top) => ({
        name: `${lower}-${upper}-${middle}-${top}`,
        lower,
        upper,
        middle,
        top,
      })),
    ),
  ),
);
type ForkShape = (typeof forkShapes)[number];
const shapeRoles = ["source", "middle", "top"] as const;

const buildForkShape = Effect.fn("buildForkShape")(function* (
  shape: ForkShape,
  block: number,
  mergeTarget: ThreadId,
  now: DateTime.Utc,
) {
  const sql = yield* SqlClient.SqlClient;
  const threadOf = (role: string, parent?: OrchestrationV2AppThread, edge?: ForkEdge) => ({
    ...makeThread(ThreadId.make(`thread:shape:${shape.name}:${role}`), now),
    ...(parent !== undefined && edge === "run"
      ? {
          forkedFrom: {
            type: "run" as const,
            threadId: parent.id,
            runId: RunId.make(`run:${parent.id}`),
          },
        }
      : {}),
  });
  const source = threadOf("source");
  const middle = threadOf("middle", source, shape.lower);
  const top = threadOf("top", middle, shape.upper);
  for (const thread of [source, middle, top]) yield* writeThread(thread, now);
  for (const [child, parent, edge, id] of [
    [middle, source, shape.lower, block],
    [top, middle, shape.upper, block + 1],
  ] as const) {
    if (edge === "history") {
      yield* sql`
        INSERT INTO scient_fork_history
          (thread_id, position, source_thread_id, source_item_id, item_type, message_id, turn_start, user_turn)
        VALUES (${child.id}, 0, ${parent.id}, ${`item:${parent.id}`}, 'user_message', NULL, 1, 1)
      `;
    } else if (edge === "span") {
      yield* sql`INSERT INTO scient_fork_blocks VALUES (${id}, CAST(${`digest:${id}`} AS BLOB))`;
      yield* sql`INSERT INTO scient_fork_members
        VALUES (${id}, 0, ${parent.id}, ${`item:${parent.id}`}, 'user_message', NULL, 1, 1)`;
      yield* sql`INSERT INTO scient_fork_spans (thread_id, base, block) VALUES (${child.id}, 0, ${id})`;
    }
  }
  if (shape.top === "merge") {
    yield* sql`INSERT INTO orchestration_v2_projection_context_transfers
      (context_transfer_id, source_thread_id, target_thread_id, type, status, updated_at, payload_json)
      VALUES (${`transfer:${shape.name}`}, ${top.id}, ${mergeTarget}, 'merge_back', 'pending', 'now', '{}')`;
  } else if (shape.top === "handoff") {
    yield* sql`INSERT INTO scient_handoff_history VALUES
      (${`handoff:${shape.name}`}, 0, ${top.id}, ${top.id}, 'item:handed-off', NULL, NULL, NULL)`;
  }
  const threads = { source, middle, top };
  const deleted = { source: true, middle: shape.middle === "deleted", top: shape.top !== "live" };
  const owner = { source: false, middle: shape.middle === "live", top: shape.top !== "deleted" };
  // A deleted thread stays while it, or a thread forked from it at any depth, is an owner.
  const kept = (role: (typeof shapeRoles)[number]) =>
    !deleted[role] || shapeRoles.slice(shapeRoles.indexOf(role)).some((above) => owner[above]);
  const forkRows = {
    source: false,
    middle: shape.lower !== "run",
    top: shape.upper !== "run",
  };
  return { threads, deleted, kept, forkRows };
});

const scientRowCount = (threadId: ThreadId) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(scientThreadContentTables, (table) =>
      sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM ${sql(table)} WHERE thread_id = ${threadId}
      `.pipe(Effect.map((rows) => rows[0]?.count ?? 0)),
    ),
  ).pipe(Effect.map((counts) => counts.reduce((sum, count) => sum + count, 0)));

it.effect.each(["delete", "sweep", "offline"] as const)(
  "purges exactly the deleted threads no owner shows, across every fork chain (%s)",
  (mode) =>
    Effect.gen(function* () {
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const now = yield* DateTime.now;
      const mergeTarget = makeThread(ThreadId.make("thread:shape:merge-target"), now);
      yield* writeThread(mergeTarget, now);
      const built = yield* Effect.forEach(forkShapes, (shape, index) =>
        buildForkShape(shape, index * 2 + 1, mergeTarget.id, now).pipe(
          Effect.map((graph) => ({ shape, ...graph })),
        ),
      );
      const wrong: Array<string> = [];
      const expect = Effect.fn("expect")(function* (
        { shape, threads, forkRows }: (typeof built)[number],
        role: (typeof shapeRoles)[number],
        kept: boolean,
        when: string,
      ) {
        const content = yield* contentRowCount(threads[role].id);
        const scient = yield* scientRowCount(threads[role].id);
        const ok = kept ? content > 0 && scient > 0 === forkRows[role] : content + scient === 0;
        if (!ok) {
          wrong.push(
            `${shape.name} ${when}: ${role} should be ${kept ? "kept" : "purged"}; ` +
              `${content} content and ${scient} Scient fork rows remain`,
          );
        }
      });

      for (const graph of built) {
        for (const role of shapeRoles) {
          if (!graph.deleted[role]) continue;
          yield* deleteThread(graph.threads[role], now);
          if (mode !== "delete") continue;
          yield* maintenance.purgeDeletedThread(graph.threads[role].id);
          // Threads above are still live while the source and middle are deleted first.
          if (role === "source") yield* expect(graph, role, true, "while its forks are live");
        }
      }
      if (mode !== "delete") {
        yield* maintenance.pruneEventStore(Effect.void, { offline: mode === "offline" });
      }
      for (const graph of built) {
        for (const role of shapeRoles) yield* expect(graph, role, graph.kept(role), "at the end");
      }
      assert.deepStrictEqual(wrong, []);
    }).pipe(Effect.provide(layerTest)),
);

const normalizeSql = (text: string) => text.replace(/\s+/gu, " ").trim();

/** The body of `name(thread_id) AS (…)` in a recursive statement. */
function cteBody(statement: string, name: string) {
  const head = `${name}(thread_id) AS (`;
  const start = statement.indexOf(head);
  assert.isAtLeast(start, 0, `The purge graph has no ${name} CTE`);
  let depth = 1;
  let quoted = false;
  for (let index = start + head.length; index < statement.length; index += 1) {
    const character = statement[index];
    if (character === "'") quoted = !quoted;
    if (quoted) continue;
    if (character === "(") depth += 1;
    if (character === ")" && --depth === 0) return statement.slice(start + head.length, index);
  }
  return assert.fail(`The ${name} CTE never closes`);
}

/** `UNION` branches outside parentheses and strings. */
function unionBranches(body: string) {
  const branches: Array<string> = [];
  let depth = 0;
  let quoted = false;
  let from = 0;
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index];
    if (character === "'") quoted = !quoted;
    if (quoted) continue;
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    const union = /^ UNION(?: ALL)? /u.exec(body.slice(index));
    if (depth === 0 && union !== null) {
      branches.push(body.slice(from, index).trim());
      from = index + union[0].length;
      index = from - 1;
    }
  }
  return [...branches, body.slice(from).trim()].filter((branch) => branch !== "");
}

/** What a branch reads: a recursive step or a seed, its tables and JSON paths. */
function branchShape(branch: string) {
  const step = /\b(?:FROM|JOIN) (?:shown|candidate)\b/u.test(branch);
  const reads = [
    ...new Set([
      ...(branch.match(/\b(?:orchestration_v2|scient)_[a-z0-9_]+/gu) ?? []),
      ...(branch.match(/'\$\.[A-Za-z0-9_.]+'/gu) ?? []),
    ]),
  ].toSorted();
  return `${step ? "step" : "seed"}: ${reads.join(" ") || "the deleted thread"}`;
}

const forkedFromRun =
  "'$.forkedFrom.threadId' '$.forkedFrom.type' orchestration_v2_projection_threads";
interface PurgeBranch {
  /** How many UNION branches of T3's walk have this shape. A second one needs its own review. */
  readonly branches: number;
  readonly hooks: ReadonlyArray<string>;
  readonly why: string;
}
// Each branch of T3's walk, with the Scient hooks that carry it to Scient forks and handoffs.
const T3_PURGE_BRANCHES: Record<"shown" | "candidate", Record<string, PurgeBranch>> = {
  shown: {
    [`seed: ${forkedFromRun}`]: {
      branches: 1,
      hooks: ["scientLiveForkShownThreads"],
      why: "live Scient forks show their deleted sources",
    },
    "seed: orchestration_v2_projection_context_transfers orchestration_v2_projection_threads": {
      branches: 1,
      hooks: ["scientShownSources"],
      why: "a merge-back names its source; the recursion adds what that source shows as a Scient fork",
    },
    [`step: ${forkedFromRun}`]: {
      branches: 1,
      hooks: ["scientShownSources"],
      why: "a shown Scient fork shows its own sources",
    },
  },
  candidate: {
    "seed: the deleted thread": { branches: 1, hooks: [], why: "the deleted thread itself" },
    [`step: ${forkedFromRun}`]: {
      branches: 1,
      hooks: ["scientCandidateSources"],
      why: "deleting a Scient fork can release the sources it showed",
    },
  },
};
// Scient-only roots with no T3 branch to follow.
const SCIENT_ONLY_HOOKS = { shown: ["scientHandoffShownThreads"], candidate: [] } as const;

const newBranchAdvice = (cte: "shown" | "candidate", shape: string) =>
  `Scient forks show their sources through scient_fork_history and scient_fork_spans ` +
  `(forkedFrom is null), and saved handoffs read threads by reference. If this branch ` +
  `keeps or releases a thread because something shows it, add the Scient counterpart ` +
  `to scient-fork/DeletedThreadPurge.ts and call it beside the other hooks in purgeGraph ` +
  `(${cte === "shown" ? "seeds next to scientLiveForkShownThreads, recursive branches in scientShownSources" : "release branches in scientCandidateSources"}), ` +
  `mirror it in scientBatchGraph, add the shape to the fork-chain test above, then ` +
  `register "${shape}" in T3_PURGE_BRANCHES.${cte} with its hooks.`;

/** Every way the purge graph's T3 branches differ from what the Scient hooks were built for. */
function purgeBranchProblems(
  graph: string,
  hookSql: ReadonlyArray<readonly [name: string, sql: string]>,
) {
  const problems: Array<string> = [];
  const statement = normalizeSql(graph);
  for (const cte of ["shown", "candidate"] as const) {
    const body = cteBody(statement, cte);
    const known = T3_PURGE_BRANCHES[cte];
    const required = new Set([
      ...Object.values(known).flatMap((branch) => branch.hooks),
      ...SCIENT_ONLY_HOOKS[cte],
    ]);
    let t3Body = body;
    for (const [name, text] of hookSql) {
      if (body.includes(text)) t3Body = t3Body.replace(text, " ");
      else if (required.has(name)) {
        problems.push(
          `${name} (scient-fork/DeletedThreadPurge.ts) is missing from the purge's ${cte} CTE. ` +
            `Restore it in purgeGraph in ProjectionMaintenance.ts, inside its SCIENT-FORK region: ` +
            Object.entries(known)
              .filter(([, branch]) => branch.hooks.includes(name))
              .map(([shape, branch]) => `T3's "${shape}" needs it because ${branch.why}`)
              .join("; ") || `${name} adds Scient-only roots`,
        );
      }
    }
    const byShape = new Map<string, Array<string>>();
    for (const branch of unionBranches(normalizeSql(t3Body))) {
      const shape = branchShape(branch);
      byShape.set(shape, [...(byShape.get(shape) ?? []), branch]);
    }
    for (const [shape, branches] of byShape) {
      const kind = shape.startsWith("step") ? "recursive branch" : "seed";
      const expected = known[shape];
      if (expected === undefined) {
        for (const branch of branches) {
          problems.push(
            `T3's purge has a new ${cte} ${kind}:\n  ${branch}\n` + newBranchAdvice(cte, shape),
          );
        }
      } else if (branches.length > expected.branches) {
        // Same tables and paths, different meaning: e.g. a second pending transfer type.
        problems.push(
          `T3's purge has ${branches.length} ${cte} branches shaped "${shape}" where Scient ` +
            `reviewed ${expected.branches}:\n` +
            branches.map((branch) => `  ${branch}`).join("\n") +
            `\nIts hooks (${expected.hooks.join(", ") || "none"}) were built because ` +
            `${expected.why}; a second branch with the same tables can mean something else. ` +
            newBranchAdvice(cte, shape) +
            ` Raise its branches count once each one has its counterpart.`,
        );
      }
    }
    for (const [shape, expected] of Object.entries(known)) {
      const found = byShape.get(shape)?.length ?? 0;
      if (found >= expected.branches) continue;
      problems.push(
        found === 0
          ? `T3's purge no longer has the ${cte} branch "${shape}". Find what replaced it, check ` +
              `that its Scient counterpart (${expected.hooks.join(", ") || "none"}) still ` +
              `matches, and update T3_PURGE_BRANCHES.${cte}.`
          : `T3's purge has ${found} ${cte} branches shaped "${shape}" where Scient reviewed ` +
              `${expected.branches}. Find what was removed, check its Scient counterpart ` +
              `(${expected.hooks.join(", ") || "none"}), and lower its branches count.`,
      );
    }
  }
  return problems;
}

const capturePurgeGraph = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
  const now = yield* DateTime.now;
  const thread = makeThread(ThreadId.make("thread:purge-branches"), now);
  yield* writeThread(thread, now);
  yield* deleteThread(thread, now);
  const statements: Array<string> = [];
  yield* maintenance.purgeDeletedThread(thread.id).pipe(
    Effect.provideService(Statement.CurrentTransformer, (statement) => {
      statements.push(statement.compile()[0]);
      return Effect.succeed(statement);
    }),
  );
  const graph = statements.find((statement) => statement.includes("shown(thread_id) AS ("));
  assert.isDefined(graph, "purgeDeletedThread no longer reads T3's shown/candidate graph");

  const hooks = {
    scientLiveForkShownThreads: scientLiveForkShownThreads(sql),
    scientHandoffShownThreads: scientHandoffShownThreads(sql),
    scientShownSources: scientShownSources(sql),
    scientCandidateSources: scientCandidateSources(sql),
  };
  const hookSql = Object.entries(hooks).map(
    ([name, hook]) => [name, normalizeSql(hook.compile()[0])] as const,
  );
  return { graph: graph!, hookSql };
});

it.effect("every seed and release branch of T3's purge has its Scient counterpart", () =>
  Effect.gen(function* () {
    const { graph, hookSql } = yield* capturePurgeGraph;
    assert.deepStrictEqual(purgeBranchProblems(graph, hookSql), []);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a second T3 seed with a known shape still trips the branch check", () =>
  Effect.gen(function* () {
    const { graph, hookSql } = yield* capturePurgeGraph;
    const mergeBack =
      "WHERE transfer.type = 'merge_back' AND transfer.status = 'pending' " +
      "AND target.deleted_at IS NULL";
    const statement = normalizeSql(graph);
    assert.include(statement, mergeBack);
    // A pending provider handoff read like a merge-back: same tables, new meaning, no new hook.
    const withHandoff = statement.replace(
      mergeBack,
      `${mergeBack} UNION SELECT transfer.source_thread_id ` +
        "FROM orchestration_v2_projection_context_transfers AS transfer " +
        "JOIN orchestration_v2_projection_threads AS target " +
        "ON target.thread_id = transfer.target_thread_id " +
        "WHERE transfer.type = 'provider_handoff' AND transfer.status = 'pending' " +
        "AND target.deleted_at IS NULL",
    );
    const problems = purgeBranchProblems(withHandoff, hookSql);
    assert.lengthOf(problems, 1);
    assert.match(
      problems[0]!,
      /^T3's purge has 2 shown branches shaped "seed: orchestration_v2_projection_context_transfers orchestration_v2_projection_threads" where Scient reviewed 1:/u,
    );
    assert.include(problems[0]!, "'provider_handoff'");
  }).pipe(Effect.provide(layerTest)),
);
