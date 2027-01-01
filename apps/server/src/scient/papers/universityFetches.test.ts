import { AccountId } from "@t3tools/contracts/scient/accounts";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { throughUniversity, withdrawUniversityFetches } from "./universityFetches.ts";

it.effect("a Sign out stops a page load through its university, and waits until it has", () =>
  Effect.gen(function* () {
    const accountId = AccountId.make("acc_loading_univ1");
    const started = yield* Deferred.make<void>();
    let stopped = false;
    const loading = yield* throughUniversity(
      accountId,
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Effect.sync(() => void (stopped = true))),
      ),
    ).pipe(Effect.forkChild);
    yield* Deferred.await(started);
    yield* withdrawUniversityFetches([accountId]);
    // The load had stopped before the Sign out went on.
    expect(stopped).toBe(true);
    expect(yield* Fiber.join(loading)).toEqual(Option.none());
    // Another university's loads go on.
    const other = yield* throughUniversity(AccountId.make("acc_other_univ01"), Effect.succeed(1));
    expect(other).toEqual(Option.some(1));
  }),
);
