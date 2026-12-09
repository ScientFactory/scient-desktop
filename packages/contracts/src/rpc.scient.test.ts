import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { CommandId } from "./baseSchemas.ts";
import {
  OrchestrationV2DispatchCommandError,
  ORCHESTRATION_V2_WS_METHODS,
} from "./orchestrationV2.ts";
import { WsRpcGroup } from "./rpc.ts";

const sharedDispatchRpc = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
if (!sharedDispatchRpc) throw new Error("dispatchCommand is not registered");
const encodeDispatchError = Schema.encodeSync(sharedDispatchRpc.errorSchema);
const decodeDispatchError = Schema.decodeUnknownSync(sharedDispatchRpc.errorSchema);

describe("WebSocket RPC contracts", () => {
  it("preserves durable native extraction refusal while ambiguous failures remain undecided", () => {
    for (const commandDisposition of [undefined, "rejected"] as const) {
      const error = new OrchestrationV2DispatchCommandError({
        commandId: CommandId.make("client:queue-extract:proof"),
        commandType: "queued-run.cancel",
        message: "Queue extraction failed",
        ...(commandDisposition === undefined ? {} : { commandDisposition }),
      });
      expect(decodeDispatchError(encodeDispatchError(error))).toMatchObject({
        commandId: error.commandId,
        commandType: error.commandType,
        ...(commandDisposition === undefined ? {} : { commandDisposition }),
      });
      const roundTrip = decodeDispatchError(encodeDispatchError(error));
      expect("commandDisposition" in roundTrip ? roundTrip.commandDisposition : undefined).toBe(
        commandDisposition,
      );
    }
  });
});
