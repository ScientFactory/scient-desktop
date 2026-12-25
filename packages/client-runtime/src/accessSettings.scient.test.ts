import { AuthRelayReadScope, AuthRelayWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import {
  accessSettingPresence,
  accessSettingTarget,
  type AccessSettingsEnvironment,
} from "./accessSettings.ts";

const settings = (
  switchedOn: AccessSettingsEnvironment["switchedOn"],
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
  },
  linkPending: false,
  linkFailure: null,
  relayProviderKind: managedTunnelActive ? "cloudflare_tunnel" : undefined,
  connection: { throughTunnel: false, needsTunnel: false },
  activityHidden: true,
  switchedOn,
});

it("shows Scient Connect as its server keeps it, so Off reaches one still connecting", () => {
  expect(accessSettingTarget("tunnel", settings(true, false))?.on).toBe(true);
  expect(accessSettingTarget("tunnel", settings(false, true))?.on).toBe(false);
  // Until it answers, its tunnel would read as Off and a change for all would pass it by.
  expect(accessSettingTarget("tunnel", settings("pending", false))).toBeNull();
  // Where clients link the environment, only the tunnel says.
  expect(accessSettingTarget("tunnel", settings(undefined, true))?.on).toBe(true);
});

it("never waits for an activity switch it does not show", () => {
  const pending = { ...settings(undefined, false), link: null, linkPending: true };
  expect(accessSettingPresence("activity", [pending])).toBe("hidden");
  expect(accessSettingPresence("tunnel", [pending])).toBe("checking");
});
