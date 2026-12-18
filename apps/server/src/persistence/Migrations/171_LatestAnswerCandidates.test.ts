import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("171_LatestAnswerCandidates", (it) => {
  it.effect("holds exactly the finished assistant messages with text, keyed by their run", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 170 });

      const putRun = (runId: string, threadId: string, ordinal: number) => sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json
        )
        VALUES (${runId}, ${threadId}, ${ordinal}, 'codex', 'completed',
          '2026-12-01T00:00:00.000Z', '{}')
        ON CONFLICT(run_id) DO UPDATE SET
          thread_id = excluded.thread_id, ordinal = excluded.ordinal, status = 'failed'
      `;
      const putMessage = (
        messageId: string,
        runId: string | null,
        text: string | null,
        { role = "assistant", streaming = 0, createdAt = "2026-12-01T00:00:01.000Z" } = {},
      ) => sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at,
          payload_json
        )
        VALUES (${messageId}, 'thread:a', ${runId}, NULL, ${role}, ${streaming}, ${createdAt},
          ${createdAt}, ${text === null ? "not json" : JSON.stringify({ text })})
        ON CONFLICT(message_id) DO UPDATE SET
          thread_id = excluded.thread_id, run_id = excluded.run_id, role = excluded.role,
          streaming = excluded.streaming, created_at = excluded.created_at,
          updated_at = excluded.updated_at, payload_json = excluded.payload_json
      `;
      // REPLACE drops the old row without delete triggers (recursive_triggers is off).
      const replaceMessage = (messageId: string, runId: string, text: string, role: string) => sql`
        INSERT OR REPLACE INTO orchestration_v2_projection_messages (
          message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at,
          payload_json
        )
        VALUES (${messageId}, 'thread:a', ${runId}, NULL, ${role}, 0, '2026-12-02T00:00:00.000Z',
          '2026-12-02T00:00:00.000Z', ${JSON.stringify({ text })})
      `;
      const heldFor = (runId: string) =>
        sql<{ readonly message_id: string }>`
          SELECT message_id FROM scient_latest_answer_candidates WHERE run_id = ${runId}
          ORDER BY message_id
        `;
      const assertCandidates = (step: string) =>
        Effect.gen(function* () {
          const derived = yield* sql`
            SELECT m.thread_id, r.ordinal AS run_ordinal, m.created_at, m.message_id, m.run_id
            FROM orchestration_v2_projection_messages m
            JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
            WHERE m.role = 'assistant' AND m.streaming = 0 AND json_valid(m.payload_json)
              AND trim(json_extract(m.payload_json, '$.text'), char(9, 10, 11, 12, 13, 32, 160, 5760, 8192,
                8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287,
                12288, 65279)) <> ''
            ORDER BY m.message_id
          `;
          const held = yield* sql`
            SELECT thread_id, run_ordinal, created_at, message_id, run_id
            FROM scient_latest_answer_candidates ORDER BY message_id
          `;
          assert.deepStrictEqual(held, derived, step);
        });

      // Rows written before the migration, including ones that are not answers.
      yield* putRun("run:1", "thread:a", 1);
      yield* putRun("run:2", "thread:a", 2);
      yield* putMessage("message:answer", "run:1", "Answer");
      yield* putMessage("message:blank", "run:2", " \u00a0\n\u3000");
      yield* putMessage("message:streaming", "run:2", "Partial", { streaming: 1 });
      yield* putMessage("message:user", "run:2", "Question", { role: "user" });
      yield* putMessage("message:runless", null, "Copied");
      yield* putMessage("message:orphan", "run:missing", "No run");
      yield* putMessage("message:invalid", "run:2", null);
      yield* runMigrations();
      const backfilled = yield* sql`SELECT message_id FROM scient_latest_answer_candidates`;
      assert.deepStrictEqual(backfilled, [{ message_id: "message:answer" }]);
      yield* assertCandidates("backfill");

      const steps: ReadonlyArray<readonly [string, Effect.Effect<unknown, SqlError.SqlError>]> = [
        ["the streaming reply finishes", putMessage("message:streaming", "run:2", "Done")],
        ["a blank reply gains text", putMessage("message:blank", "run:2", "Now text")],
        ["an answer is cleared", putMessage("message:answer", "run:1", "\t")],
        ["the missing run arrives", putRun("run:missing", "thread:a", 3)],
        [
          "a message moves run and time",
          putMessage("message:runless", "run:1", "Copied", {
            createdAt: "2026-11-30T00:00:00.000Z",
          }),
        ],
        ["a run's ordinal moves", putRun("run:1", "thread:a", 9)],
        [
          "a run's identity changes",
          sql`UPDATE orchestration_v2_projection_runs SET run_id = 'run:renamed'
            WHERE run_id = 'run:2'`,
        ],
        [
          "an answer becomes a user message",
          putMessage("message:orphan", "run:missing", "x", {
            role: "user",
          }),
        ],
        [
          "a message is deleted",
          sql`DELETE FROM orchestration_v2_projection_messages WHERE message_id = 'message:runless'`,
        ],
        ["an answer returns", putMessage("message:answer", "run:1", "Answer again")],
        [
          "a run that still owns an answer is deleted",
          Effect.gen(function* () {
            assert.deepStrictEqual(yield* heldFor("run:1"), [{ message_id: "message:answer" }]);
            yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = 'run:1'`;
            assert.deepStrictEqual(yield* heldFor("run:1"), []);
          }),
        ],
        ["a run returns", putRun("run:1", "thread:a", 1)],
        ["the renamed run returns", putRun("run:2", "thread:a", 4)],
        [
          "an answer is replaced by a user message",
          replaceMessage("message:blank", "run:2", "Now a question", "user"),
        ],
        [
          "an answer is replaced by an answer in another run",
          replaceMessage("message:streaming", "run:1", "Replaced", "assistant"),
        ],
        [
          "another run replaces a run in its thread and ordinal",
          Effect.gen(function* () {
            assert.deepStrictEqual(yield* heldFor("run:1"), [
              { message_id: "message:answer" },
              { message_id: "message:streaming" },
            ]);
            yield* sql`
              INSERT OR REPLACE INTO orchestration_v2_projection_runs (
                run_id, thread_id, ordinal, provider, status, requested_at, payload_json
              )
              VALUES ('run:replacement', 'thread:a', 1, 'codex', 'completed',
                '2026-12-02T00:00:00.000Z', '{}')
            `;
            assert.deepStrictEqual(yield* heldFor("run:1"), []);
          }),
        ],
      ];
      for (const [step, write] of steps) {
        yield* write;
        yield* assertCandidates(step);
      }
    }),
  );
});
