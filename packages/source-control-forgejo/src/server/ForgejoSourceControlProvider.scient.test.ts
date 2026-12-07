import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";

import * as ForgejoCli from "./ForgejoCli.ts";
import * as ForgejoPullRequestProvider from "./ForgejoPullRequestProvider.ts";

const processOutput = TestSourceControlHost.processOutput;

const encodeJsonEffect = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.effect("reads Forgejo jobs that did not run as finished checks", () =>
  Effect.gen(function* () {
    const provider = yield* ForgejoPullRequestProvider.make;
    const read = provider.getChangeRequestChecks;
    if (read === undefined) return yield* Effect.die("checks read missing");
    const result = yield* read({
      cwd: "/repo",
      repository: "acme/web",
      host: "forgejo.test",
      number: 1,
    });
    assert.deepStrictEqual(
      result.checks.map((check) => [check.name, check.status, check.outcome]),
      [
        ["deploy", "skipped", undefined],
        ["audit", "pending", "warning"],
        ["docs", "pending", undefined],
      ],
    );
  }).pipe(
    Effect.provide(
      Layer.mock(ForgejoCli.ForgejoCli)({
        api: (input) => {
          if (input.path.endsWith("branches/main")) {
            return encodeJsonEffect({}).pipe(Effect.orDie, Effect.map(processOutput));
          }
          const status = (context: string, state: string) => ({
            context,
            status: state,
            description: null,
            target_url: null,
            updated_at: "2026-10-11T00:00:00Z",
          });
          const body = input.path.endsWith("branches/main")
            ? {}
            : input.path.endsWith("pulls/1")
              ? {
                  number: 1,
                  title: "Checks",
                  body: "",
                  html_url: "https://forgejo.test/acme/web/pulls/1",
                  user: null,
                  state: "open",
                  merged: false,
                  head: { ref: "feature", sha: "head", repo: null },
                  base: { ref: "main", sha: "base", repo: null },
                  created_at: "2026-10-11T00:00:00Z",
                  updated_at: "2026-10-11T00:00:00Z",
                  closed_at: null,
                  merged_at: null,
                  labels: [],
                }
              : input.path.endsWith("page=1")
                ? [
                    status("deploy", "skipped"),
                    status("audit", "warning"),
                    status("docs", "future-state"),
                  ]
                : [];
          return encodeJsonEffect(body).pipe(Effect.orDie, Effect.map(processOutput));
        },
      }),
    ),
  ),
);
