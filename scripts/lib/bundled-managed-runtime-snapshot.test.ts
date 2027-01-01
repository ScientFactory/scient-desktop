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

  it("keeps a provider whole until a complete release soaks, without holding back others", () => {
    const codex = bundled.providers.codex!;
    const nextCodex: typeof codex = JSON.parse(
      JSON.stringify(codex).replaceAll(codex.version, "0.999.0"),
    );
    const older = published(1, "2.1.101");
    const release = older.catalog.providers.claudeAgent;
    const subset = {
      ...release,
      artifacts: Object.fromEntries(
        Object.entries(release.artifacts).filter(([key]) => !key.endsWith("-musl")),
      ),
    };
    const history = [
      {
        ...older,
        catalog: { ...older.catalog, providers: { claudeAgent: subset, codex: nextCodex } },
      },
      published(8, "2.1.102"),
    ];
    const current = withClaude("2.1.100");
    const messages: string[] = [];
    const early = snapshotBundledManagedRuntimeCatalog({
      bundled: current,
      report: (message) => messages.push(message),
      history,
      now: 10 * DAY,
      soakMs: 3 * DAY,
    });
    expect(messages).toEqual([
      expect.stringMatching(/claudeAgent.*linux-arm64-musl.*linux-x64-musl/),
    ]);
    expect(early.catalog.providers.claudeAgent).toEqual(current.providers.claudeAgent);
    expect(early.catalog.providers.codex).toEqual(nextCodex);
    expect(early.changes).toEqual([{ provider: "codex", from: codex.version, to: "0.999.0" }]);
    const later = snapshotBundledManagedRuntimeCatalog({
      bundled: early.catalog,
      history,
      now: 11 * DAY,
      soakMs: 3 * DAY,
    });
    expect(later.catalog.providers.claudeAgent).toEqual(
      withClaude("2.1.102").providers.claudeAgent,
    );
  });

  it("uses a later expansion of the same soaked version", () => {
    const first = published(1, "2.1.101");
    const release = first.catalog.providers.claudeAgent;
    const subset = {
      ...release,
      artifacts: { "darwin-arm64": release.artifacts["darwin-arm64"]! },
    };
    const { catalog } = snapshot("2.1.100", [
      { ...first, catalog: { ...first.catalog, providers: { claudeAgent: subset } } },
      published(9, "2.1.101"),
    ]);
    expect(catalog.providers.claudeAgent).toEqual(release);
  });

  it("bundles a release without the targets its publisher no longer serves", () => {
    const antigravity = bundled.providers.antigravity!;
    const next: typeof antigravity = JSON.parse(
      JSON.stringify(antigravity).replaceAll(antigravity.version, "1.999.0"),
    );
    const glibc = next.artifacts["linux-x64-glibc"]!;
    const musl = {
      ...glibc,
      artifactName: "cli_linux_x64_musl.tar.gz",
      url: glibc.url.replace("/cli_linux_x64", "-musl/cli_linux_x64_musl"),
    };
    const { catalog } = snapshotBundledManagedRuntimeCatalog({
      bundled,
      history: [
        {
          publishedAt: DAY,
          catalog: {
            schemaVersion: 1,
            providers: {
              antigravity: { ...next, artifacts: { ...next.artifacts, "linux-x64-musl": musl } },
            },
          },
        },
      ],
      now: 10 * DAY,
      soakMs: 3 * DAY,
    });
    expect(catalog.providers.antigravity).toEqual(next);
  });

  it("still rejects invalid artifacts in an incomplete release", () => {
    const entry = published(1, "2.1.101");
    const release = entry.catalog.providers.claudeAgent;
    const one = release.artifacts["darwin-arm64"]!;
    const attempt = (artifacts: typeof release.artifacts) =>
      snapshot("2.1.100", [
        {
          ...entry,
          catalog: { ...entry.catalog, providers: { claudeAgent: { ...release, artifacts } } },
        },
      ]);
    expect(() => attempt({})).toThrow(/does not contain any app-approved targets/);
    expect(() => attempt({ unknown: one })).toThrow(/unapproved targets/);
    expect(() =>
      attempt({ "darwin-arm64": { ...one, url: "https://invalid.example/app" } }),
    ).toThrow(/violates app-owned runtime policy/);
  });
});
