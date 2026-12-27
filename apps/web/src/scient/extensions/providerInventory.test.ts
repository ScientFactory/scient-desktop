import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderWorkspaceSnapshot } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  createProviderInventoryRequest,
  mergeProviderInventory,
  PROVIDER_INVENTORY_REUSE_MS,
  providerInventoryScope,
  type ProviderInventoryView,
  type RetainedProviderInventory,
} from "./providerInventory";

const instanceId = ProviderInstanceId.make("codex");
const provider = (
  workspaceSnapshots: ReadonlyArray<ServerProviderWorkspaceSnapshot> = [],
): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-26T00:00:00.000Z",
  version: null,
  models: [],
  slashCommands: [],
  skills: [],
  plugins: [],
  mcpServers: [],
  workspaceSnapshots,
});
const snapshot = (cwd: string): ServerProviderWorkspaceSnapshot => ({
  cwd,
  checkedAt: "2026-10-26T00:00:00.000Z",
  slashCommands: [],
  skills: [],
  plugins: [{ id: cwd, name: cwd, source: "local", enabled: true }],
});

function views() {
  const values: ProviderInventoryView[] = [];
  return {
    values,
    publish: (view: ProviderInventoryView) => {
      values.push(view);
    },
    last: () => values.at(-1)!,
  };
}

describe("page-owned provider inventory", () => {
  it("retains every root across 16-snapshot server eviction and more than 32 roots", async () => {
    const roots = new Set(Array.from({ length: 40 }, (_, index) => `/project-${index}`));
    const output = views();
    let retained: ServerProviderWorkspaceSnapshot[] = [snapshot("/unrelated")];
    const scanned: string[] = [];
    const request = createProviderInventoryRequest({
      roots,
      publish: output.publish,
      read: async (input) => {
        expect(input.workspaceSnapshotsOnDemand).toBe(false);
        expect(input.omitProviders).toBe(false);
        expect(input.fresh).toBeUndefined();
        expect(input.refreshModels).toBe(false);
        expect(input.refreshManagedRuntimeCatalog).toBe(false);
        if (input.cwd) {
          scanned.push(input.cwd);
          retained = [...retained, snapshot(input.cwd)].slice(-16);
        }
        return { providers: [provider(retained)] };
      },
    });
    await request.refresh(null);
    expect(scanned).toEqual([...roots]);
    expect(output.last().phase).toBe("ready");
    expect(output.last().providers[0]?.workspaceSnapshots?.map((entry) => entry.cwd)).toEqual([
      ...roots,
    ]);
    expect(retained).toHaveLength(16);
    request.dispose();
  });

  it("coalesces revisions during a read and never rescans roots on its own inventory changes", async () => {
    const output = views();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let reads = 0;
    const rootsRead: string[] = [];
    let installed = true;
    const request = createProviderInventoryRequest({
      roots: new Set(["/unopened"]),
      publish: output.publish,
      read: async (input) => {
        reads++;
        if (reads === 3) {
          entered.resolve();
          await release.promise;
        }
        if (input.cwd) rootsRead.push(input.cwd);
        const current = snapshot("/unopened");
        return {
          providers: [
            provider([{ ...current, plugins: installed ? (current.plugins ?? []) : [] }]),
          ],
        };
      },
    });
    await request.refresh(1);
    expect(rootsRead).toEqual(["/unopened"]);
    installed = false;
    const refreshing = request.refresh(2);
    await entered.promise;
    void request.refresh(3);
    void request.refresh(4);
    release.resolve();
    await refreshing;
    expect(reads).toBe(4);
    expect(rootsRead).toEqual(["/unopened"]);
    expect(output.last().providers[0]?.workspaceSnapshots?.[0]?.plugins).toEqual([]);
    // A new timestamp for the same revision is not another invalidation.
    await request.refresh(4);
    expect(reads).toBe(4);
    request.dispose();
  });

  it("suppresses a disposed scope's reply and does not admit its remaining roots", async () => {
    const output = views();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<{ providers: ReadonlyArray<ServerProvider> }>();
    let reads = 0;
    const request = createProviderInventoryRequest({
      roots: new Set(["/old"]),
      publish: output.publish,
      read: () => {
        reads++;
        entered.resolve();
        return release.promise;
      },
    });
    const waiting = request.refresh(null);
    await entered.promise;
    const before = output.values.length;
    request.dispose();
    release.resolve({ providers: [provider([snapshot("/old")])] });
    await waiting;
    expect(output.values).toHaveLength(before);
    expect(reads).toBe(1);
  });

  it("keeps successful rows while a root fails or omits its listing, distinct from empty", async () => {
    const output = views();
    const roots = new Set(["/good", "/failed", "/unknown"]);
    const request = createProviderInventoryRequest({
      roots,
      publish: output.publish,
      read: async (input) => {
        if (input.cwd === "/failed") throw new Error("Workspace unavailable");
        const { plugins: _plugins, ...unknown } = snapshot("/unknown");
        return { providers: [provider([snapshot("/good"), unknown])] };
      },
    });
    await request.refresh(null);
    expect(output.last().phase).toBe("partial");
    expect(output.last().errors).toEqual(["/failed: Workspace unavailable"]);
    expect(output.last().providers[0]?.workspaceSnapshots?.[0]?.plugins).toHaveLength(1);
    request.dispose();

    const empty = createProviderInventoryRequest({
      roots: new Set(),
      publish: output.publish,
      read: async () => ({ providers: [provider()] }),
    });
    await empty.refresh(null);
    expect(output.last()).toMatchObject({ phase: "ready", errors: [] });
    empty.dispose();
    const failed = createProviderInventoryRequest({
      roots: new Set(),
      publish: output.publish,
      read: async () => {
        throw new Error("Denied");
      },
    });
    await failed.refresh(null);
    expect(output.last()).toMatchObject({ phase: "error", providers: [], errors: ["Denied"] });
    failed.dispose();
  });

  it("never merges roots across a coalesced generation reset", () => {
    const roots = new Set(["/a", "/b"]);
    const old = { ...provider([snapshot("/a")]), nativeInventoryGeneration: "old" };
    const replacement = { ...provider([snapshot("/b")]), nativeInventoryGeneration: "new" };
    expect(mergeProviderInventory([old], [replacement], roots)[0]?.workspaceSnapshots).toEqual([
      snapshot("/b"),
    ]);
    expect(providerInventoryScope([old])).not.toBe(providerInventoryScope([replacement]));
    expect(providerInventoryScope([old])).toBe(
      providerInventoryScope([
        { ...old, checkedAt: "2026-10-26T01:00:00.000Z", workspaceSnapshots: [] },
      ]),
    );
  });

  it("rejects a retired-generation reply before publishing or admitting another root", async () => {
    const output = views();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<{ providers: ReadonlyArray<ServerProvider> }>();
    const current = { ...provider(), nativeInventoryGeneration: "current" };
    const request = createProviderInventoryRequest({
      roots: new Set(["/a", "/b"]),
      providerScope: providerInventoryScope([current]),
      publish: output.publish,
      read: () => {
        entered.resolve();
        return release.promise;
      },
    });
    const pending = request.refresh(null);
    await entered.promise;
    const before = output.values.length;
    release.resolve({
      providers: [{ ...provider([snapshot("/a")]), nativeInventoryGeneration: "retired" }],
    });
    await pending;
    expect(output.values).toHaveLength(before);
    expect(output.last().providers).toEqual([]);
    request.dispose();
  });

  it("reads workspaces concurrently, at most four at once, and keeps the newest scan", async () => {
    const roots = new Set(Array.from({ length: 6 }, (_, index) => `/project-${index}`));
    const agents = [provider(), { ...provider(), instanceId: ProviderInstanceId.make("claude") }];
    const output = views();
    let inFlight = 0;
    let mostInFlight = 0;
    let reads = 0;
    const request = createProviderInventoryRequest({
      roots,
      publish: output.publish,
      read: async (input) => {
        reads++;
        inFlight++;
        mostInFlight = Math.max(mostInFlight, inFlight);
        // The first workspace answers last.
        for (let hop = input.cwd === "/project-0" ? 8 : 1; hop > 0; hop--) await Promise.resolve();
        inFlight--;
        // The first workspace's reply also carries an older scan of the second one.
        const stale = { ...snapshot("/project-1"), checkedAt: "2026-10-25T00:00:00.000Z" };
        if (!input.cwd) return { providers: agents };
        return {
          providers: agents.map((agent) => ({
            ...agent,
            workspaceSnapshots:
              input.cwd === "/project-0" ? [snapshot("/project-0"), stale] : [snapshot(input.cwd!)],
          })),
        };
      },
    });
    await request.refresh(null);
    expect(reads).toBe(1 + agents.length * roots.size);
    expect(mostInFlight).toBe(4);
    expect(
      output.last().providers[0]?.workspaceSnapshots?.find((entry) => entry.cwd === "/project-1")
        ?.checkedAt,
    ).toBe(snapshot("/project-1").checkedAt);
    request.dispose();
  });

  it("keeps an agent's scan when an older reply that omits it answers last", async () => {
    const claude = ProviderInstanceId.make("claude");
    const agent = (
      id: ProviderInstanceId,
      scans: ReadonlyArray<ServerProviderWorkspaceSnapshot>,
    ) => ({
      ...provider(scans),
      instanceId: id,
    });
    const output = views();
    const replies = new Map<string, PromiseWithResolvers<{ providers: ServerProvider[] }>>();
    const bothAsked = Promise.withResolvers<void>();
    let retained: RetainedProviderInventory | undefined;
    const request = createProviderInventoryRequest({
      roots: new Set(["/r"]),
      publish: output.publish,
      retain: (inventory) => {
        retained = inventory;
      },
      read: (input) => {
        if (!input.cwd)
          return Promise.resolve({ providers: [agent(instanceId, []), agent(claude, [])] });
        const reply = Promise.withResolvers<{ providers: ServerProvider[] }>();
        replies.set(input.instanceId!, reply);
        if (replies.size === 2) bothAsked.resolve();
        return reply.promise;
      },
    });
    const reading = request.refresh(null);
    await bothAsked.promise;
    // Claude's scan answers first; Codex's reply, answered before Claude's scan finished, last.
    replies.get(claude)!.resolve({
      providers: [agent(instanceId, []), agent(claude, [snapshot("/r")])],
    });
    replies.get(instanceId)!.resolve({
      providers: [agent(instanceId, [snapshot("/r")]), agent(claude, [])],
    });
    await reading;
    expect(output.last().phase).toBe("ready");
    for (const entry of output.last().providers)
      expect(entry.workspaceSnapshots?.map((scan) => scan.cwd)).toEqual(["/r"]);
    expect(retained?.providers).toEqual(output.last().providers);
    request.dispose();
  });

  it("keeps an inventory with an unanswered root for this visit only", async () => {
    let retained: RetainedProviderInventory | undefined;
    const request = createProviderInventoryRequest({
      roots: new Set(["/r"]),
      publish: () => {},
      retain: (inventory) => {
        retained = inventory;
      },
      read: async (input) => {
        const { plugins: _plugins, ...unlisted } = snapshot("/r");
        return { providers: [provider(input.cwd ? [unlisted] : [])] };
      },
    });
    await request.refresh(null);
    expect(retained).toBeUndefined();
    request.dispose();
  });

  it("shows a recent inventory again without reading, and reads only for a newer revision", async () => {
    const roots = new Set(["/a", "/b"]);
    let clock = 1_000;
    let reads = 0;
    // Like the server: every reply carries the workspace scans it still holds.
    const scanned = new Map<string, ServerProviderWorkspaceSnapshot>();
    const read = async (input: { readonly cwd?: string | undefined }) => {
      reads++;
      if (input.cwd) scanned.set(input.cwd, snapshot(input.cwd));
      return { providers: [provider([...scanned.values()])] };
    };
    let retained: RetainedProviderInventory | undefined;
    const first = createProviderInventoryRequest({
      roots,
      read,
      publish: () => {},
      retain: (inventory) => {
        retained = inventory;
      },
      now: () => clock,
    });
    await first.start();
    await first.refresh(7);
    first.dispose();
    expect(reads).toBe(4);
    expect(retained).toMatchObject({ revision: 7, readAt: 1_000 });

    // A revisit within the reuse window shows it at once and reads nothing for the same revision.
    clock += PROVIDER_INVENTORY_REUSE_MS - 1;
    const output = views();
    const revisit = createProviderInventoryRequest({
      roots,
      read,
      publish: output.publish,
      retained,
      now: () => clock,
    });
    await revisit.start();
    await revisit.refresh(7);
    expect(reads).toBe(4);
    expect(output.last().phase).toBe("ready");
    expect(output.last().providers[0]?.workspaceSnapshots?.map((entry) => entry.cwd)).toEqual([
      "/a",
      "/b",
    ]);
    // A new provider-store revision re-reads the machine inventory, not every workspace.
    await revisit.refresh(8);
    expect(reads).toBe(5);
    revisit.dispose();

    // An older inventory is shown while everything is read again.
    clock += 1;
    const stale = createProviderInventoryRequest({
      roots,
      read,
      publish: output.publish,
      retained,
      now: () => clock,
    });
    const before = output.values.length;
    const reading = stale.start();
    await reading;
    expect(output.values[before]).toMatchObject({ phase: "checking" });
    expect(output.values[before]?.providers).toHaveLength(1);
    expect(reads).toBe(8);
    stale.dispose();
  });
});
