import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import {
  EnvironmentHttpApi,
  ScientThreadQueueOperationError,
  type EnvironmentInternalError,
} from "@t3tools/contracts/environmentHttp";
import { OrchestrationDispatchCommandError } from "@t3tools/contracts/orchestrationDispatch";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../../auth/http.ts";
import { makeLegacyQueueCompatibility } from "../../orchestration-v2/legacy/LegacyQueueCompatibility.ts";
import {
  OrchestratorCommandRejectedError,
  OrchestratorDispatchError,
} from "../../orchestration-v2/Orchestrator.ts";
import { userFacingDispatchErrorMessage } from "../../orchestration-v2/UserFacingErrors.ts";

const isQueueOperationError = Schema.is(ScientThreadQueueOperationError);
const isDispatchError = Schema.is(OrchestratorDispatchError);
const isRejectedError = Schema.is(OrchestratorCommandRejectedError);
const isLegacyDispatchError = Schema.is(OrchestrationDispatchCommandError);

export const scientThreadQueueHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "scientThreadQueue",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* makeLegacyQueueCompatibility;
    const handle = Effect.fn("http.handle")(function* (
      name: string,
      request: Parameters<typeof service.execute>[0],
    ) {
      yield* annotateEnvironmentRequest(name);
      yield* requireEnvironmentScope(
        request.method === "list" ? AuthOrchestrationReadScope : AuthOrchestrationOperateScope,
      );
      return yield* service.execute(request).pipe(
        Effect.catch(
          (
            cause,
          ): Effect.Effect<never, ScientThreadQueueOperationError | EnvironmentInternalError> => {
            if (isQueueOperationError(cause)) return Effect.fail(cause);
            if (isDispatchError(cause) && typeof cause.cause === "string")
              return Effect.fail(new ScientThreadQueueOperationError({ message: cause.cause }));
            if (isRejectedError(cause) && isLegacyDispatchError(cause.cause)) {
              const message = userFacingDispatchErrorMessage(cause.cause);
              if (message !== undefined)
                return Effect.fail(new ScientThreadQueueOperationError({ message }));
            }
            return failEnvironmentInternal("scient_thread_queue_operation_failed", cause);
          },
        ),
      );
    });
    return handlers
      .handle("list", ({ endpoint, payload }) => handle(endpoint.name, { method: "list", payload }))
      .handle("control", ({ endpoint, payload }) =>
        handle(endpoint.name, { method: "control", payload }),
      );
  }),
);
