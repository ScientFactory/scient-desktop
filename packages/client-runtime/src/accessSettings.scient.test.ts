import { AuthRelayReadScope, AuthRelayWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import {
  accessSettingPresence,
  accessSettingTarget,
  type AccessSettingsEnvironment,
} from "./accessSettings.ts";

const settings = (
  switchedOn: boolean | undefined,
  managedTunnelActive: boolean,
): AccessSettingsEnvironment => ({
  environment: {
    environmentId: EnvironmentId.make("mini"),
    label: "mini",
    machine: null,
    online: true,
    scopes: [AuthRelayReadScope, AuthRelayWriteScope],
    canWrite: true,
    read: "ready",
    lists: null,
  } as unknown as AccessSettingsEnvironment["environment"],
  config: null,
  link: {
    linked: managedTunnelActive,
    cloudUserId: null,
    relayUrl: null,
    relayIssuer: null,
    managedTunnelActive,
    publishAgentActivity: false,
    ...(switchedOn === undefined ? {} : { switchedOn }),
  },
  linkPending: false,
  linkFailure: null,
  relayProviderKind: managedTunnelActive ? "cloudflare_tunnel" : undefined,
  connection: { throughTunnel: false, needsTunnel: false },
  activityHidden: true,
});

it("shows Scient Connect as its server keeps it, so Off reaches one still connecting", () => {
  expect(accessSettingTarget("tunnel", settings(true, false))?.on).toBe(true);
  expect(accessSettingTarget("tunnel", settings(false, true))?.on).toBe(false);
  // A server that leaves linking to its clients reports only the tunnel.
  expect(accessSettingTarget("tunnel", settings(undefined, true))?.on).toBe(true);
});

it("never waits for an activity switch it does not show", () => {
  const pending = { ...settings(undefined, false), link: null, linkPending: true };
  expect(accessSettingPresence("activity", [pending])).toBe("hidden");
  expect(accessSettingPresence("tunnel", [pending])).toBe("checking");
});
