import type { CommandId, OrchestrationV2ServerCommand } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { OrchestratorDispatchError } from "../../orchestration-v2/Orchestrator.ts";
import type { WithThreadSectionCatalog } from "./settingsGate.ts";

/** The target must still exist when the metadata command commits. Replays keep their old receipt. */
export const dispatchWithCatalog = Effect.fn("ThreadSections.dispatchWithCatalog")(function* <
  A,
  E,
  R,
>(
  command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.section.set" }>,
  dispatch: Effect.Effect<A, E, R>,
  withCatalog: WithThreadSectionCatalog,
  hasReceipt: (commandId: CommandId) => Effect.Effect<boolean>,
) {
  const reject = (cause: unknown) =>
    new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause,
    });
  return yield* withCatalog(({ read }) =>
    Effect.gen(function* () {
      const { threadSections } = yield* read.pipe(Effect.mapError(reject));
      if (
        !threadSections.some(({ id }) => id === command.sectionId) &&
        !(yield* hasReceipt(command.commandId))
      ) {
        return yield* reject(
          "That thread section no longer exists. List sections and choose a current target.",
        );
      }
      return yield* dispatch;
    }),
  );
});
