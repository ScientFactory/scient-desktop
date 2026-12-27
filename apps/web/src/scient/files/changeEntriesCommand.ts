import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { connectionAtomRuntime } from "~/connection/runtime";
export const changeEntriesCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:scient-files:change-entries",
  tag: WS_METHODS.projectsChangeEntries,
});
