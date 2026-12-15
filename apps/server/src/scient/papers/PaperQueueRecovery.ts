import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { forkParked } from "../../serverActivation.ts";
import { AccountsService } from "../accounts/AccountsService.ts";
import { continueWaitingPapers, showPapersAfterRestart } from "./getPaper.ts";

/** After activation, so the first screens load before the queues are read. */
const SHOW_DELAY = "5 seconds";

/**
 * Papers that waited on the user before a restart ask again, wherever the user looks; papers a
 * restart stopped mid-attempt go on as whoever asked for them.
 */
export const paperQueueRecoveryLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const environment = yield* ServerEnvironment;
    const accounts = yield* AccountsService;
    const { browserSignIns } = yield* accounts.signInAttempts;
    if (browserSignIns)
      yield* forkParked(
        Stream.fromQueue(browserSignIns).pipe(
          Stream.runForEach((id) =>
            environment.getEnvironmentId.pipe(
              Effect.flatMap((environmentId) => continueWaitingPapers(environmentId, id)),
            ),
          ),
        ),
      );
    yield* forkParked(
      Effect.sleep(SHOW_DELAY).pipe(
        Effect.andThen(environment.getEnvironmentId),
        Effect.flatMap(showPapersAfterRestart),
      ),
    );
  }),
);
