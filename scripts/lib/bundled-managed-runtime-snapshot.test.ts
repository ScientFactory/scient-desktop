import { describe, expect, it } from "vite-plus/test";

import bundledCatalogJson from "../../apps/server/src/scient/providerLifecycle/bundled-managed-runtime-catalog.json" with { type: "json" };
import { snapshotBundledManagedRuntimeCatalog } from "./bundled-managed-runtime-snapshot.ts";
import type { ManagedRuntimeCatalogData } from "./managed-runtime-catalog.ts";

const bundled = bundledCatalogJson as ManagedRuntimeCatalogData;
const claude = bundled.providers.claudeAgent!;
const DAY = 24 * 60 * 60 * 1000;

const withClaude = (version: string): ManagedRuntimeCatalogData => ({
  schemaVersion: 1,
  providers: {
    ...bundled.providers,
    claudeAgent: JSON.parse(JSON.stringify(claude).replaceAll(claude.version, version)),
  },
});
const published = (day: number, version: string) => ({
  publishedAt: day * DAY,
  catalog: {
    schemaVersion: 1 as const,
    providers: { claudeAgent: withClaude(version).providers.claudeAgent! },
  },
});
const snapshot = (current: string, history: ReturnType<typeof published>[]) =>
  snapshotBundledManagedRuntimeCatalog({
    bundled: withClaude(current),
    history,
    now: 10 * DAY,
    soakMs: 3 * DAY,
  });

describe("snapshotBundledManagedRuntimeCatalog", () => {
  it("bundles the release the feed offered at the soak cutoff", () => {
    const { catalog, changes } = snapshot("2.1.100", [
      published(1, "2.1.101"),
      published(5, "2.1.102"),
      published(8, "2.1.103"),
    ]);
    expect(changes).toEqual([{ provider: "claudeAgent", from: "2.1.100", to: "2.1.102" }]);
    expect(catalog.providers.claudeAgent).toEqual(withClaude("2.1.102").providers.claudeAgent);
    expect(catalog.providers.codex).toEqual(bundled.providers.codex);
  });

  it("skips a soaked release the feed withdrew afterwards", () => {
    const { changes } = snapshot("2.1.100", [
      published(1, "2.1.101"),
      published(5, "2.1.102"),
      published(8, "2.1.101"),
    ]);
    expect(changes).toEqual([{ provider: "claudeAgent", from: "2.1.100", to: "2.1.101" }]);
  });

  it("does not take a fallback the feed first published after the cutoff", () => {
    const { changes } = snapshot("2.1.100", [
      published(1, "2.1.101"),
      published(5, "2.1.103"),
      published(9, "2.1.102"),
    ]);
    expect(changes).toEqual([]);
  });

  it("never moves the bundled floor back", () => {
    const { catalog, changes } = snapshot("2.1.102", [published(1, "2.1.101")]);
    expect(changes).toEqual([]);
    expect(catalog.providers.claudeAgent?.version).toBe("2.1.102");
  });
});
