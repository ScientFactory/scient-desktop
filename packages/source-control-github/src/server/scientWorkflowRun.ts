import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { GitHubRest } from "./GitHubRest.ts";

const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Int,
      status: Schema.String,
      conclusion: Schema.NullOr(Schema.String),
      run_attempt: Schema.Int,
      head_sha: Schema.String,
    }),
  ),
);

export function workflowRunReader(
  api: Pick<GitHubRest["Service"], "rest" | "withRepositoryAccount">,
) {
  return Effect.fn("GitHub.readWorkflowRun")(function* (repository: string, runId: number) {
    const host = "github.com";
    const response = yield* api
      .withRepositoryAccount(
        { host, repository },
        api.rest({
          host,
          operation: "readWorkflowRun",
          path: `repos/${repository}/actions/runs/${runId}`,
          allowReserve: false,
        }),
      )
      .pipe(
        Effect.mapError((error) => {
          switch (error._tag) {
            case "SourceControlRateLimitPausedError":
            case "GitHubApiRateLimitError":
              return "limited" as const;
            case "GitHubNotSignedInError":
            case "GitHubApiAuthenticationError":
            case "GitHubApiNotFoundError":
            case "GitHubCliMissingError":
              return "unavailable" as const;
            case "GitHubApiResponseError":
              return error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)
                ? ("unavailable" as const)
                : ("retry" as const);
            default:
              return "retry" as const;
          }
        }),
      );
    const run = yield* decode(response.body).pipe(Effect.mapError(() => "unavailable" as const));
    if (run.id !== runId || !/^[a-f0-9]{40}$/i.test(run.head_sha) || run.run_attempt < 1)
      return yield* Effect.fail("unavailable" as const);
    return {
      status: run.status,
      conclusion: run.conclusion,
      headSha: run.head_sha,
      attempt: run.run_attempt,
    };
  });
}

export const makeWorkflowRunReader = Effect.map(GitHubRest, workflowRunReader);
