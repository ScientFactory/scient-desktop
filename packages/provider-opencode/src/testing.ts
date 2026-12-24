export {
  OPENCODE_DEFAULT_INSTANCE_ID,
  OPENCODE_PROVIDER,
  OPENCODE_SDK_PROTOCOL,
} from "./server/adapter.ts";
export { OPENCODE_2_STILL_STOPPING, t3McpServerName } from "./server/v2/adapter.ts";
// SCIENT-FORK:START — test the legacy adapter with an in-memory SDK peer.
export { makeOpenCodeAdapter } from "./server/adapter.ts";
// SCIENT-FORK:END
