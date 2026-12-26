import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ConnectorSummary, ExtensionsInventory } from "@t3tools/contracts/scient/extensions";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";

import {
  connectorAgents,
  latestInventory,
  needsComputerSignIn,
  phoneCallbackOrigin,
  projectChange,
  toggleSelection,
} from "./connectorOptions";

it("uses the connected HTTPS tunnel or direct origin, never a desktop-only or path-scoped callback", () => {
  expect(phoneCallbackOrigin("RelayConnectionTarget", "https://host.example/")).toBe(
    "https://host.example",
  );
  expect(phoneCallbackOrigin("BearerConnectionTarget", "https://server.example:8443")).toBe(
    "https://server.example:8443",
  );
  expect(phoneCallbackOrigin("SshConnectionTarget", "https://host.example")).toBeNull();
  for (const url of [
    "not an address",
    "http://192.168.1.10:3773",
    "http://localhost:3773",
    "https://127.0.0.2",
    "https://[::1]",
    "https://localhost",
    "https://name@server.example",
    "https://server.example/scient",
    "https://server.example/?path=abc",
  ])
    expect(phoneCallbackOrigin("BearerConnectionTarget", url)).toBeNull();
});

it("switches a withheld project explicitly and keeps ordinary project edits separate from account choice", () => {
  const a = ProjectId.make("a");
  const b = ProjectId.make("b");
  const connector = {
    availability: { type: "projects", projectIds: [a, ProjectId.make("deleted")] },
    withheldIn: [b],
  } as const;
  expect(projectChange(connector, [a, b], b, true)).toEqual({
    projectChoice: { projectId: b, chosen: true },
  });
  expect(projectChange(connector, [a, b], a, false)).toEqual({
    availability: { type: "projects", projectIds: [] },
  });
  expect(projectChange({ availability: connector.availability }, [a, b], b, true)).toEqual({
    availability: { type: "projects", projectIds: [a, b] },
  });
});

it("builds a second project or agent change on the first while the list is still being re-read", () => {
  const [a, b] = [ProjectId.make("a"), ProjectId.make("b")];
  const agents = ["codex", "claude", "scient"].map((id) => ProviderInstanceId.make(id));
  const list = (revision: number, projectIds: readonly ProjectId[], selected = agents) =>
    ({
      revision,
      connectors: [{ availability: { type: "projects", projectIds }, agents: selected }],
    }) as unknown as ExtensionsInventory;
  // The computer replaces the list it is sent. Its answer can carry the revision the phone has.
  const read = list(4, [a, b]);
  const turnOff = (answer: ExtensionsInventory | undefined, project: ProjectId) =>
    projectChange(latestInventory(read, answer).connectors[0]!, [a, b], project, false);

  expect(turnOff(undefined, a).availability).toEqual({ type: "projects", projectIds: [b] });
  const first = list(4, [b]);
  expect(turnOff(first, b).availability).toEqual({ type: "projects", projectIds: [] });

  const withoutCodex = list(5, [], toggleSelection(agents, agents[0]!, false));
  expect(
    toggleSelection(latestInventory(read, withoutCodex).connectors[0]!.agents!, agents[1]!, false),
  ).toEqual([agents[2]]);

  // A later read wins, such as a change made on the computer meanwhile.
  const later = list(6, [a]);
  expect(latestInventory(later, withoutCodex)).toBe(later);
});

it("sends the person to the computer only for a sign-in the connector is waiting for", () => {
  const oauth = { type: "oauth", usesOwnClient: false } as const;
  const github = { type: "source-control", host: "github.com", account: "octo" } as const;
  const local = { signIn: { site: "https://notes.example", state: "needs-user" } };
  const needs = (
    connector: Pick<ConnectorSummary, "auth" | "status"> & { readonly local?: typeof local },
    callbackOrigin: string | null = null,
  ) =>
    needsComputerSignIn(
      connector as Pick<ConnectorSummary, "auth" | "status" | "local">,
      callbackOrigin,
    );

  // Signed in over SSH or plain HTTP: nothing to do, though the phone could not start a sign-in.
  expect(needs({ auth: oauth, status: "connected" })).toBe(false);
  expect(needs({ auth: oauth, status: "needs-auth" })).toBe(true);
  // The phone offers Sign in itself where the sign-in page can return to the computer.
  expect(needs({ auth: oauth, status: "needs-auth" }, "https://host.example")).toBe(false);
  expect(needs({ auth: github, status: "needs-credential" }, "https://host.example")).toBe(true);
  expect(needs({ auth: github, status: "connected" })).toBe(false);
  expect(needs({ auth: { type: "none" }, status: "connected", local })).toBe(true);
});

it("offers a connector only to agents that are ready and can receive connectors", () => {
  const agent = (id: string, patch: Partial<ServerProvider> = {}) =>
    ({
      instanceId: ProviderInstanceId.make(id),
      driver: ProviderDriverKind.make(id),
      enabled: true,
      installed: true,
      status: "ready",
      ...patch,
    }) as ServerProvider;
  const providers = [
    agent("ready"),
    agent("warning", { status: "warning" }),
    agent("off", { enabled: false }),
    agent("not-installed", { installed: false }),
    agent("unavailable", { availability: "unavailable" }),
    agent("unsupported"),
    agent("unreported"),
  ];
  const support = providers
    .filter((provider) => provider.instanceId !== "unreported")
    .map((provider) => ({
      providerInstanceId: provider.instanceId,
      driver: provider.driver,
      displayName: provider.instanceId,
      status:
        provider.instanceId === "unsupported"
          ? ("unsupported" as const)
          : provider.instanceId === "warning"
            ? ("conditional" as const)
            : ("supported" as const),
    }));

  expect(connectorAgents(providers, support).map((provider) => provider.instanceId)).toEqual([
    "ready",
    "warning",
  ]);
});
