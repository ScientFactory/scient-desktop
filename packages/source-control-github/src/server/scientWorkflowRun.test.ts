import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { workflowRunReader } from "./scientWorkflowRun.ts";

it.effect(
  "uses the repository account, leaves the interactive reserve alone and checks the returned id",
  () =>
    Effect.gen(function* () {
      const headSha = "2".repeat(40);
      const repository = "org/repo";
      const read = workflowRunReader({
        withRepositoryAccount: (address, effect) => {
          assert.deepEqual(address, { host: "github.com", repository });
          return effect;
        },
        rest: (input) => {
          assert.equal(input.allowReserve, false);
          assert.match(input.path, /^repos\/org\/repo\/actions\/runs\/5[12]$/);
          return Effect.succeed({
            body: JSON.stringify({
              id: 51,
              head_sha: headSha,
              status: "completed",
              conclusion: "success",
              run_attempt: 2,
            }),
            status: 200,
            headers: {},
            invalidUtf8: false,
            truncated: false,
          });
        },
      });
      assert.deepEqual(yield* read(repository, 51), {
        headSha,
        status: "completed",
        conclusion: "success",
        attempt: 2,
      });
      assert.equal(yield* read(repository, 52).pipe(Effect.flip), "retry");
    }),
);
