import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";

import { connectorProviderSupport } from "./ConnectorProviderSupport.ts";

const provider = (driver: string, displayName?: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make(`${driver}-instance`),
  driver: ProviderDriverKind.make(driver),
  ...(displayName === undefined ? {} : { displayName }),
  status: "ready",
  enabled: true,
  installed: true,
  auth: { status: "authenticated" },
  checkedAt: "2026-10-21T00:00:00.000Z",
  version: null,
  models: [],
  slashCommands: [],
  skills: [],
});

it("fails closed with a reason for drivers it has not reviewed", () => {
  assert.deepEqual(
    connectorProviderSupport([provider("future-agent"), provider("codex", "Work")]),
    [
      {
        providerInstanceId: ProviderInstanceId.make("future-agent-instance"),
        driver: ProviderDriverKind.make("future-agent"),
        displayName: "future-agent",
        status: "unsupported",
        reason: "Scient has not qualified connector delivery for this agent.",
      },
      {
        providerInstanceId: ProviderInstanceId.make("codex-instance"),
        driver: ProviderDriverKind.make("codex"),
        displayName: "Work",
        status: "supported",
      },
    ],
  );
});
