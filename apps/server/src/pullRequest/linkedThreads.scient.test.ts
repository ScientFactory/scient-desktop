import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { listLinkedPullRequestThreads } from "./linkedThreads.ts";

const encodePayload = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.effect("lists a thread once when it holds one pull request under two keys", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const linkedAt = "2026-09-01T00:00:00.000Z";
    const link = (host: string, repository: string, source = "manual") => ({
      host,
      repository,
      number: 7,
      source,
      url: `https://${host}/${repository}/pull/7`,
      linkedAt,
      snapshot: null,
      stack: null,
    });
    const threads = [
      {
        id: "twice",
        updatedAt: "2026-09-04T00:00:00.000Z",
        pullRequests: [link("GitHub.com", "ACME/Web"), link("github.com", "acme/web", "agent")],
      },
      {
        id: "other",
        updatedAt: "2026-09-03T00:00:00.000Z",
        pullRequests: [link("github.com", "acme/web")],
      },
      {
        id: "nonmatching-twin",
        updatedAt: "2026-09-02T00:00:00.000Z",
        pullRequests: [link("github.com", "acme/api"), link("github.com", "acme/web")],
      },
      {
        id: "dismissed-twin",
        updatedAt: "2026-09-02T00:00:00.000Z",
        pullRequests: [
          link("github.com", "acme/web"),
          link("GitHub.com", "Acme/Web", "stack-dismissed"),
        ],
      },
      {
        id: "dismissed-only",
        updatedAt: "2026-09-05T00:00:00.000Z",
        pullRequests: [link("github.com", "acme/web", "stack-dismissed")],
      },
    ];
    for (const thread of threads) {
      const payload = yield* encodePayload({
        linkedPullRequest: null,
        settledOverride: null,
        settledAt: null,
        pullRequests: thread.pullRequests,
      });
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES (
          ${thread.id}, 'project-1', ${thread.id}, 'codex', 'full-access', 'default',
          ${linkedAt}, ${thread.updatedAt}, ${payload}
        )
      `;
    }

    const result = yield* listLinkedPullRequestThreads({
      host: "github.com",
      repository: "acme/web",
      number: 7,
    });
    expect(result.threads.map((thread) => thread.id)).toEqual([
      "twice",
      "other",
      "dismissed-twin",
      "nonmatching-twin",
    ]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
