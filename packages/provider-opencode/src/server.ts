/** @public Upstream-compatible package default; Scient registers its app-composed wrapper. */
export { OpenCodeDriver } from "./server/driver.ts";
export {
  makeOpenCodeDriver,
  type OpenCodeDriverEnv,
  type OpenCodeDriverOptions,
} from "./server/driver.ts";
/**
 * Default native OpenCode adapter for hosts without application-owned instruction policy.
 *
 * @public
 */
export { OpenCodeAdapterDriver } from "./server/adapter.ts";
export {
  makeOpenCodeAdapterV2Driver,
  openCodeChildPermissionRules,
  openCodePermissionRules,
  type OpenCodeAdapterDriverEnv,
  type OpenCodeAdapterV2DriverOptions,
} from "./server/adapter.ts";
