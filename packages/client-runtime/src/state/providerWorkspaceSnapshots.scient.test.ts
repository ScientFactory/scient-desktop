import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import {
  recordFetchedWorkspaceInventory,
  recordFetchedWorkspaceSnapshot,
  withFetchedWorkspaceSnapshots,
} from "./providerWorkspaceSnapshots.ts";
import {
  INVENTORY_PROVIDER,
  OTHER_INVENTORY_PROVIDER,
  inventoryConfig,
  inventoryProvider,
  inventorySnapshot,
} from "./providerWorkspaceSnapshots.scient.fixture.ts";

it("keeps the composer cache bounded while leaving full inventory replies complete", () => {
  const providers: ServerProvider[] = Array.from({ length: 3 }, (_, instance) => ({
    instanceId: ProviderInstanceId.make(`provider-${instance}`),
    driver: ProviderDriverKind.make("codex"),
    status: "ready",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    checkedAt: "2026-10-26T00:00:00.000Z",
    version: null,
    models: [],
    skills: [],
    slashCommands: [],
    workspaceSnapshots: Array.from({ length: 16 }, (_, cwd) => ({
      cwd: `/project-${instance}-${cwd}`,
      checkedAt: "2026-10-26T00:00:00.000Z",
      skills: [],
      slashCommands: [],
      plugins: [{ id: "plugin", name: "Plugin", enabled: true, source: "local" as const }],
    })),
  }));
  const fetched = recordFetchedWorkspaceInventory([], providers, providers);
  expect(fetched).toHaveLength(32);
  expect(providers.flatMap((provider) => provider.workspaceSnapshots ?? [])).toHaveLength(48);
  expect(fetched.at(-1)?.snapshot.plugins?.[0]?.id).toBe("plugin");
  expect(recordFetchedWorkspaceInventory(fetched, providers, providers)).toBe(fetched);

  const config = {
    environment: { capabilities: { providerWorkspaceSnapshotsOnDemand: false } },
    providers,
  } as unknown as ServerConfig;
  expect(withFetchedWorkspaceSnapshots(config, fetched)).toBe(config);
  expect(
    recordFetchedWorkspaceInventory(
      fetched,
      providers.map((provider) => ({ ...provider, workspaceSnapshots: [] })),
      providers,
    ),
  ).toEqual([]);
});

it("drops cached A inventory on a same-ID B replacement with identical machine fields", () => {
  const a = inventoryProvider("A", [inventorySnapshot("/project", "old")]);
  const b = inventoryProvider("B");
  const fetched = recordFetchedWorkspaceInventory([], [a], [a]);
  expect(
    withFetchedWorkspaceSnapshots(inventoryConfig([a]), fetched).providers[0]?.workspaceSnapshots,
  ).toEqual(a.workspaceSnapshots);
  expect(
    withFetchedWorkspaceSnapshots(inventoryConfig([b]), fetched).providers[0]?.workspaceSnapshots,
  ).toEqual([]);
});

it("keeps a full reply's machine provenance", () => {
  const reply = inventoryProvider("B", [inventorySnapshot("/project", "reply")]);
  const current = { ...inventoryProvider("B"), slashCommands: [{ name: "new-machine-command" }] };
  const fetched = recordFetchedWorkspaceInventory([], [reply], [current]);
  expect(fetched).toHaveLength(1);
  expect(
    withFetchedWorkspaceSnapshots(inventoryConfig([current]), fetched).providers[0]
      ?.workspaceSnapshots,
  ).toEqual([]);
  expect(
    withFetchedWorkspaceSnapshots(inventoryConfig([reply]), fetched).providers[0]
      ?.workspaceSnapshots,
  ).toEqual(reply.workspaceSnapshots);
});

it("merges a cwd reply, which leaves out the machine lists, into the config's provider", () => {
  const current = { ...inventoryProvider("B"), slashCommands: [{ name: "machine-command" }] };
  // The server answers a cwd refresh with its models, slash commands and skills left out.
  const reply = inventoryProvider("B", [inventorySnapshot("/project", "reply")]);
  const fetched = recordFetchedWorkspaceSnapshot(
    [],
    { instanceId: INVENTORY_PROVIDER, cwd: "/project", fresh: false },
    [reply],
    current,
  );
  expect(
    withFetchedWorkspaceSnapshots(inventoryConfig([current]), fetched).providers[0]
      ?.workspaceSnapshots,
  ).toEqual(reply.workspaceSnapshots);
});

it.each([
  ["A", "B"],
  [undefined, "B"],
  ["A", undefined],
] as const)(
  "refuses generation %s against %s before either writer can clear entries",
  (replyGeneration, currentGeneration) => {
    const currentProvider = inventoryProvider(currentGeneration, [
      inventorySnapshot("/project", "current"),
    ]);
    const other = inventoryProvider(
      "other",
      [inventorySnapshot("/project", "other")],
      OTHER_INVENTORY_PROVIDER,
    );
    const providers = [currentProvider, other];
    const fetched = recordFetchedWorkspaceInventory([], providers, providers);
    const reply = inventoryProvider(replyGeneration, [inventorySnapshot("/project", "retired")]);
    expect(recordFetchedWorkspaceInventory(fetched, [reply, other], providers)).toBe(fetched);
    expect(
      recordFetchedWorkspaceSnapshot(
        fetched,
        { instanceId: INVENTORY_PROVIDER, cwd: "/project", fresh: true },
        [reply],
        currentProvider,
      ),
    ).toBe(fetched);
  },
);

it("rejects full replies missing a current generation or still containing a removed one", () => {
  const b = inventoryProvider("B", [inventorySnapshot("/project", "current")]);
  const other = inventoryProvider(
    "other",
    [inventorySnapshot("/project", "other")],
    OTHER_INVENTORY_PROVIDER,
  );
  const fetched = recordFetchedWorkspaceInventory([], [b, other], [b, other]);
  expect(recordFetchedWorkspaceInventory(fetched, [b], [b, other])).toBe(fetched);
  expect(recordFetchedWorkspaceInventory(fetched, [b, other], [b])).toBe(fetched);
  expect(
    recordFetchedWorkspaceSnapshot(
      fetched,
      { instanceId: INVENTORY_PROVIDER, cwd: "/project", fresh: true },
      [],
      b,
    ),
  ).toBe(fetched);
});
