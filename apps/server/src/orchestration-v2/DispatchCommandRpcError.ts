import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import type { CommandId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import {
  OrchestratorCommandRejectedError,
  OrchestratorDispatchError,
  OrchestratorCommandPreviouslyRejectedError,
} from "./Orchestrator.ts";
import { dispatchErrorCode, userFacingDispatchErrorMessage } from "./UserFacingErrors.ts";

const isDispatchError = Schema.is(OrchestratorDispatchError);
const isRejected = Schema.is(OrchestratorCommandRejectedError);
const isPreviouslyRejected = Schema.is(OrchestratorCommandPreviouslyRejectedError);

/** Only a durable refused command receipt permits a client to discard its extraction intent. */
export function dispatchCommandRpcError(
  command: { readonly commandId: CommandId; readonly type: string },
  cause: unknown,
) {
  const detail = userFacingDispatchErrorMessage(cause);
  const code = dispatchErrorCode(detail);
  const rejected =
    (isRejected(cause) ||
      isPreviouslyRejected(cause) ||
      (isDispatchError(cause) && cause.commandDisposition === "rejected")) &&
    cause.commandId === command.commandId &&
    cause.commandType === command.type;
  return new OrchestrationV2DispatchCommandError({
    commandId: command.commandId,
    commandType: command.type,
    message: detail ?? "Failed to dispatch orchestration V2 command",
    ...(detail === undefined ? {} : { detail }),
    ...(code === undefined ? {} : { code }),
    ...(rejected ? { commandDisposition: "rejected" as const } : {}),
    cause,
  });
}
