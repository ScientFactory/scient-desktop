import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ConnectorSummary, ExtensionsInventory } from "@t3tools/contracts/scient/extensions";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import {
  connectorAgents,
  keepAnswer,
  latestInventory,
  needsComputerSignIn,
  phoneCallbackOrigin,
  projectChange,
  type SavedAnswer,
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
  // The computer replaces the list it is sent; the phone still shows the read from before.
  const read = list(4, [a, b]);
  const shown = (answer: ExtensionsInventory | undefined) =>
    latestInventory(read, answer && { inventory: answer, session: 1 }, 1)!.connectors[0]!;

  expect(projectChange(shown(undefined), [a, b], a, false).availability).toEqual({
    type: "projects",
    projectIds: [b],
  });
  expect(projectChange(shown(list(4, [b])), [a, b], b, false).availability).toEqual({
    type: "projects",
    projectIds: [],
  });
  const withoutCodex = list(5, [], toggleSelection(agents, agents[0]!, false));
  expect(toggleSelection(shown(withoutCodex).agents!, agents[1]!, false)).toEqual([agents[2]]);
});

it("replaces a change's answer with the first read that began after it, whatever their revisions", async () => {
  const [a, b, c] = [ProjectId.make("a"), ProjectId.make("b"), ProjectId.make("c")];
  const list = (revision: number, projectIds: readonly ProjectId[]) =>
    ({
      revision,
      connectors: [{ availability: { type: "projects", projectIds } }],
    }) as unknown as ExtensionsInventory;
  // Each read of the list waits here for the computer's answer.
  const reads: Array<(inventory: ExtensionsInventory) => void> = [];
  const read = Atom.make(() =>
    Effect.promise(() => {
      const answer = Promise.withResolvers<ExtensionsInventory>();
      reads.push(answer.resolve);
      return answer.promise;
    }),
  );
  const kept = Atom.make<SavedAnswer | undefined>(undefined);
  const registry = AtomRegistry.make();
  const landed: ExtensionsInventory[] = [];
  let onLanding = () => {};
  registry.subscribe(read, (result) => {
    if (result._tag !== "Success" || result.waiting) return;
    landed.push(result.value);
    onLanding();
  });
  const land = (index: number, inventory: ExtensionsInventory) => {
    const landing = Promise.withResolvers<void>();
    onLanding = landing.resolve;
    reads[index]!(inventory);
    return landing.promise;
  };
  const turnOffB = () =>
    projectChange(
      latestInventory(landed.at(-1)!, registry.get(kept), 1)!.connectors[0]!,
      [a, b, c],
      b,
      false,
    ).availability;

  await land(0, list(5, [a, b, c]));
  // A background read is in flight when the phone turns A off.
  registry.refresh(read);
  // The computer turned C off before the answer read its revision: an older list, the same number.
  keepAnswer(registry, read, kept, { inventory: list(6, [b, c]), session: 1 });
  reads[1]!(list(5, [a, b, c]));
  expect(turnOffB()).toEqual({ type: "projects", projectIds: [c] });
  await land(2, list(6, [b]));
  // The read from before the change never landed, and C stays off.
  expect(landed.map((inventory) => inventory.revision)).toEqual([5, 6]);
  expect(turnOffB()).toEqual({ type: "projects", projectIds: [] });

  // The computer restarted: its revisions begin again below the answer's.
  const answer = { inventory: list(9, [a, b]), session: 1 };
  keepAnswer(registry, read, kept, answer);
  expect(turnOffB()).toEqual({ type: "projects", projectIds: [a] });
  // Over a new connection the answer is not built on, nor the older read.
  expect(latestInventory(landed.at(-1)!, answer, 2)).toBeNull();
  await land(3, list(0, [b, c]));
  expect(turnOffB()).toEqual({ type: "projects", projectIds: [c] });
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
