/**
 * Organization network: a second listener that serves this environment over HTTPS and WSS on the
 * machine's own addresses, so a device on the same organization network or its VPN reaches it
 * without Scient Connect. The server signs its own certificate; a pairing link carries the
 * certificate's fingerprint and the client trusts that certificate and no other.
 */
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "../auth.ts";
import { PortSchema } from "../baseSchemas.ts";

/** Below the ports an operating system hands out by itself, and away from Scient's own. */
export const DEFAULT_ORGANIZATION_NETWORK_PORT = 3443;

export const OrganizationNetworkSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Saved routes name this port, so it stays put until someone changes it. */
  port: PortSchema.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_ORGANIZATION_NETWORK_PORT)),
  ),
}).pipe(Schema.withDecodingDefault(Effect.succeed({})));
export type OrganizationNetworkSettings = typeof OrganizationNetworkSettings.Type;

export const OrganizationNetworkSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  port: Schema.optionalKey(PortSchema),
});
export type OrganizationNetworkSettingsPatch = typeof OrganizationNetworkSettingsPatch.Type;

export const OrganizationNetworkStatus = Schema.Struct({
  state: Schema.Literals([
    "off",
    "listening",
    /** The port could not be opened, or the certificate could not be kept. */
    "failed",
    /** An administrator's policy keeps remote clients out. */
    "not-allowed",
  ]),
  port: Schema.Number,
  /** SHA-256 of the certificate as 64 hex digits, while listening. */
  certificateFingerprint: Schema.optionalKey(Schema.String),
  /** This machine's addresses a client may dial, as IPv4 literals. Any of them may be unreachable. */
  addresses: Schema.Array(Schema.String),
  /** Why it is not listening, for the person. */
  message: Schema.optionalKey(Schema.String),
});
export type OrganizationNetworkStatus = typeof OrganizationNetworkStatus.Type;

/** Spread into rpc.ts WS_METHODS. */
export const SCIENT_ORGANIZATION_NETWORK_WS_METHODS = {
  organizationNetworkStatus: "organizationNetwork.status",
} as const;

/** The current status, then each change. */
export const WsOrganizationNetworkStatusRpc = Rpc.make(
  SCIENT_ORGANIZATION_NETWORK_WS_METHODS.organizationNetworkStatus,
  {
    payload: Schema.Struct({}),
    success: OrganizationNetworkStatus,
    stream: true,
    error: EnvironmentAuthorizationError,
  },
);
