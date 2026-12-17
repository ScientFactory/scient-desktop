export { OpenCodeAdapterDriver, type OpenCodeAdapterDriverEnv } from "./server/adapter.ts";
// SCIENT-FORK:START — the app composes its instruction-aware v2 adapter and permission rules.
export {
  makeOpenCodeAdapterV2Driver,
  openCodeChildPermissionRules,
  openCodePermissionRules,
  type OpenCodeAdapterV2DriverOptions,
} from "./server/adapter.ts";
// SCIENT-FORK:END
