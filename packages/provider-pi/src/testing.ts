/** Test support for Pi adapter replay tests and extension-source fixtures. */
export { PI_PROVIDER, type PiAdapterOptions } from "./server/adapter.ts";
export {
  makePiRpcConnection,
  parsePiModelSlug,
  PiRpcError,
  PiRpcTimeoutError,
  type PiRpcConnection,
  type PiRpcRecord,
  type PiRpcSpawnOptions,
} from "./server/rpc.ts";
export { makePiMcpExtensionSource } from "./server/mcpExtensionSource.ts";
export { piInstanceStateRoot } from "./server/sessionFile.ts";
// SCIENT-FORK:START — run the real session manager over the synthetic Pi transport.
export { makeFakePi, makeFakePiAdapter } from "./server/fakePi.testkit.ts";
// SCIENT-FORK:END
