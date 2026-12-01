import { describe, expect, it } from "vite-plus/test";
import {
  ANTIGRAVITY_ACP_TARGETS,
  MANAGED_RUNTIME_CATALOG_PROVIDERS,
  MANAGED_RUNTIME_POLICY,
  antigravityAcpExecutableNames,
} from "@scientfactory/provider-runtime";

import {
  mergeQualifiedManagedRuntimeProvider,
  managedRuntimeProviderIdentity,
  readManagedRuntimeCatalog,
  verifyManagedRuntimePromotionPointer,
  parseCursorInstallerVersion,
  parseDroidStableVersion,
  parseGrokStableVersion,
  refreshManagedRuntimeCatalog,
  refreshManagedRuntimeProvider,
  validateManagedRuntimeCatalog,
  validateManagedRuntimeCandidate,
  withGitHubToken,
  type ManagedRuntimeCatalogData,
} from "./managed-runtime-catalog.ts";
import bundledCatalogJson from "../../apps/server/src/scient/providerLifecycle/bundled-managed-runtime-catalog.json" with { type: "json" };

const currentCatalog: ManagedRuntimeCatalogData = validateManagedRuntimeCatalog(bundledCatalogJson);

const scientApi = "https://api.github.com/repos/ScientFactory/scient-agent/releases/latest";
const scientArtifactName = "scient-agent-darwin-arm64";
/** Every binary a Scient Agent release carries, one per supported platform. */
const scientArtifactNames = [
  scientArtifactName,
  "scient-agent-darwin-x64",
  "scient-agent-linux-arm64",
  "scient-agent-linux-x64",
  "scient-agent-windows-arm64.exe",
  "scient-agent-windows-x64.exe",
];
const scientDigest = "a".repeat(64);
/** `compressed`: which of the release's zstd copies to publish, and with their checksums. */
function scientRelease(
  version = "0.1.0",
  compressed: "none" | "all" | "without-checksum" = "none",
  copySize = 123456,
) {
  const files = (name: string) => {
    const url = `https://github.com/ScientFactory/scient-agent/releases/download/v${version}/${name}`;
    const size = name.endsWith(".zst") ? copySize : 123456;
    return [
      { name, browser_download_url: url, size, digest: `sha256:${scientDigest}` },
      { name: `${name}.sha256`, browser_download_url: `${url}.sha256`, size: 94, digest: null },
    ];
  };
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    assets: scientArtifactNames.flatMap((name) => [
      ...files(name),
      ...(compressed === "all" ? files(`${name}.zst`) : []),
      ...(compressed === "without-checksum" ? files(`${name}.zst`).slice(0, 1) : []),
    ]),
  };
}
function scientFetch(
  input: {
    release?: ReturnType<typeof scientRelease>;
    checksum?: string;
    size?: number;
  } = {},
) {
  const release = input.release ?? scientRelease();
  return async (url: URL, init?: RequestInit) => {
    if (url.toString() === scientApi) return Response.json(release);
    if (url.toString().endsWith(".sha256")) {
      const name = url.pathname.split("/").pop()!.slice(0, -".sha256".length);
      return new Response(input.checksum ?? `${scientDigest}  ${name}\n`);
    }
    expect(init?.method).toBe("HEAD");
    // The release's own size for the asset, unless the test overrides it.
    const listed = release.assets.find((asset) => asset.browser_download_url === url.toString());
    const size = input.size ?? listed?.size ?? 123456;
    return new Response(null, { headers: { "content-length": String(size) } });
  };
}

describe("Scient Agent first managed release", () => {
  it("keeps the family absent when no stable release is published", async () => {
    const reports: string[] = [];
    const result = await refreshManagedRuntimeProvider(
      currentCatalog,
      "scient",
      async (url) => {
        expect(url.toString()).toBe(scientApi);
        return new Response(null, { status: 404 });
      },
      (message) => reports.push(message),
    );
    expect(result.catalog).toBe(currentCatalog);
    expect(result.catalog.providers.scient).toBeUndefined();
    expect(result.changedProviders).toEqual([]);
    expect(reports.join("\n")).toContain("no published stable release");
  });

  it("discovers and promotes the first qualified release without a bundled placeholder", async () => {
    const result = await refreshManagedRuntimeProvider(currentCatalog, "scient", scientFetch());
    expect(result.changedProviders).toEqual(["scient"]);
    expect(validateManagedRuntimeCandidate(result.catalog, "scient")).toMatchObject({
      contractRevision: 1,
      version: "0.1.0",
      artifacts: {
        "darwin-arm64": {
          artifactName: scientArtifactName,
          checksum: { algorithm: "sha256", digest: scientDigest },
          size: 123456,
        },
        "darwin-x64": { artifactName: "scient-agent-darwin-x64" },
        "linux-arm64-glibc": { artifactName: "scient-agent-linux-arm64" },
        "linux-x64-glibc": { artifactName: "scient-agent-linux-x64" },
        "win32-arm64": { artifactName: "scient-agent-windows-arm64.exe" },
        "win32-x64": { artifactName: "scient-agent-windows-x64.exe" },
      },
    });
    const promoted = mergeQualifiedManagedRuntimeProvider({
      current: currentCatalog,
      candidate: result.catalog,
      provider: "scient",
    });
    expect(promoted.providers.scient).toEqual(result.catalog.providers.scient);
    const { scient: _scient, ...otherProviders } = promoted.providers;
    expect(otherProviders).toEqual(currentCatalog.providers);
    expect(currentCatalog.providers.scient).toBeUndefined();
    expect(
      mergeQualifiedManagedRuntimeProvider({
        current: promoted,
        candidate: result.catalog,
        provider: "scient",
      }),
    ).toBe(promoted);
  });

  it("records each binary's compressed copy when the release carries one", async () => {
    const result = await refreshManagedRuntimeProvider(
      currentCatalog,
      "scient",
      scientFetch({ release: scientRelease("0.1.0", "all") }),
    );
    const release = validateManagedRuntimeCandidate(result.catalog, "scient");
    expect(Object.values(release.artifacts).map((artifact) => artifact.compressed)).toEqual(
      scientArtifactNames.map(() => ({
        format: "zstd",
        size: 123456,
        checksum: { algorithm: "sha256", digest: scientDigest },
      })),
    );
    const without = await refreshManagedRuntimeProvider(currentCatalog, "scient", scientFetch());
    expect(
      Object.values(validateManagedRuntimeCandidate(without.catalog, "scient").artifacts).some(
        (artifact) => artifact.compressed !== undefined,
      ),
    ).toBe(false);
    await expect(
      refreshManagedRuntimeProvider(
        currentCatalog,
        "scient",
        scientFetch({ release: scientRelease("0.1.0", "without-checksum") }),
      ),
    ).rejects.toThrow(/missing scient-agent-.*\.zst or its checksum/u);
  });

  it("leaves out a compressed copy too large to download, and offers the binary alone", async () => {
    const result = await refreshManagedRuntimeProvider(
      currentCatalog,
      "scient",
      scientFetch({ release: scientRelease("0.1.0", "all", 512 * 1024 * 1024 + 1) }),
    );
    const release = validateManagedRuntimeCandidate(result.catalog, "scient");
    expect(Object.values(release.artifacts).map((artifact) => artifact.compressed)).toEqual(
      scientArtifactNames.map(() => undefined),
    );
  });

  it("publishes compressed copies added to an already published release", async () => {
    const first = await refreshManagedRuntimeProvider(currentCatalog, "scient", scientFetch());
    const published = mergeQualifiedManagedRuntimeProvider({
      current: currentCatalog,
      candidate: first.catalog,
      provider: "scient",
    });
    const unchanged = await refreshManagedRuntimeProvider(published, "scient", scientFetch());
    expect(unchanged).toEqual({ catalog: published, changedProviders: [] });
    const added = await refreshManagedRuntimeProvider(
      published,
      "scient",
      scientFetch({ release: scientRelease("0.1.0", "all") }),
    );
    expect(added.changedProviders).toEqual(["scient"]);
    const republished = mergeQualifiedManagedRuntimeProvider({
      current: published,
      candidate: added.catalog,
      provider: "scient",
    });
    expect(republished.providers.scient).toEqual(added.catalog.providers.scient);
    expect(republished.providers.scient!.artifacts["darwin-arm64"]!.compressed).toBeDefined();
    const again = await refreshManagedRuntimeProvider(
      republished,
      "scient",
      scientFetch({ release: scientRelease("0.1.0", "all") }),
    );
    expect(again.changedProviders).toEqual([]);
    // Other binaries under the same version are still a repack.
    const binary = added.catalog.providers.scient!.artifacts["darwin-arm64"]!;
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({
        current: published,
        candidate: {
          ...added.catalog,
          providers: {
            ...added.catalog.providers,
            scient: {
              ...added.catalog.providers.scient!,
              artifacts: {
                ...added.catalog.providers.scient!.artifacts,
                "darwin-arm64": {
                  ...binary,
                  checksum: { algorithm: "sha256", digest: "b".repeat(64) },
                },
              },
            },
          },
        },
        provider: "scient",
      }),
    ).toThrow(/same-version catalog repack/u);
  });

  it("keeps the compressed copies through reading, validation and publication", async () => {
    const discovered = await refreshManagedRuntimeProvider(
      currentCatalog,
      "scient",
      scientFetch({ release: scientRelease("0.1.0", "all") }),
    );
    // As the workflow passes the candidate between jobs: as JSON, read back for one provider.
    const read = readManagedRuntimeCatalog(
      JSON.parse(JSON.stringify(discovered.catalog)),
      "scient",
    );
    const published = mergeQualifiedManagedRuntimeProvider({
      current: currentCatalog,
      candidate: read,
      provider: "scient",
    });
    for (const catalog of [read, published, validateManagedRuntimeCatalog(published)]) {
      expect(catalog.providers.scient).toEqual(discovered.catalog.providers.scient);
    }
    const artifact = discovered.catalog.providers.scient!.artifacts["darwin-arm64"]!;
    for (const compressed of [{ ...artifact.compressed, format: "xz" }, { format: "zstd" }]) {
      expect(() =>
        validateManagedRuntimeCatalog({
          schemaVersion: 1,
          providers: {
            scient: {
              ...discovered.catalog.providers.scient,
              artifacts: {
                ...discovered.catalog.providers.scient!.artifacts,
                "darwin-arm64": { ...artifact, compressed },
              },
            },
          },
        }),
      ).toThrow(/compressed copy/u);
    }
  });

  // regression: 8f4842a96b feat(scient-agent): add managed runtime installation and maintenance
  it.each(["0.0.9", "0.1.0-beta.1", "0.1.0+build", "latest"])(
    "rejects unsupported stable pointer %s",
    async (version) => {
      await expect(
        refreshManagedRuntimeProvider(
          currentCatalog,
          "scient",
          scientFetch({ release: scientRelease(version) }),
        ),
      ).rejects.toThrow(/supported stable version/u);
    },
  );

  it.each(["draft", "prerelease"] as const)("does not expose a %s release", async (flag) => {
    await expect(
      refreshManagedRuntimeProvider(
        currentCatalog,
        "scient",
        scientFetch({ release: { ...scientRelease(), [flag]: true } }),
      ),
    ).rejects.toThrow(/not stable/u);
  });

  it("rejects missing, redirected, repacked, or inconsistent release metadata", async () => {
    const release = scientRelease();
    const malformed = [
      scientFetch({ release: { ...release, assets: release.assets.slice(0, 1) } }),
      scientFetch({
        release: {
          ...release,
          assets: release.assets.map((asset) => ({
            ...asset,
            browser_download_url: asset.browser_download_url.replace("v0.1.0/", "v0.2.0/"),
          })),
        },
      }),
      scientFetch({ checksum: `${scientDigest}  omp-darwin-arm64\n` }),
      scientFetch({ checksum: `${"b".repeat(64)}  ${scientArtifactName}\n` }),
      scientFetch({ size: 654321 }),
    ];
    for (const fetch_ of malformed) {
      await expect(refreshManagedRuntimeProvider(currentCatalog, "scient", fetch_)).rejects.toThrow(
        /Scient Agent/u,
      );
    }
  });

  it("preserves first-release target, source, algorithm and policy revision admission", async () => {
    const { catalog } = await refreshManagedRuntimeProvider(
      currentCatalog,
      "scient",
      scientFetch(),
    );
    const release = catalog.providers.scient!;
    const artifact = release.artifacts["darwin-arm64"]!;
    const invalid = [
      { ...release, contractRevision: 2 },
      { ...release, artifacts: { "darwin-x64": artifact } },
      {
        ...release,
        artifacts: {
          ...release.artifacts,
          "darwin-arm64": {
            ...artifact,
            checksum: { algorithm: "sha512", digest: "a".repeat(128) },
          },
        },
      },
      {
        ...release,
        artifacts: {
          ...release.artifacts,
          "darwin-arm64": { ...artifact, url: artifact.url.replace("v0.1.0/", "v0.2.0/") },
        },
      },
    ];
    for (const candidate of invalid) {
      expect(() =>
        validateManagedRuntimeCatalog({ ...catalog, providers: { scient: candidate } }),
      ).toThrow();
    }
  });

  it("retains immutability and downgrade guards after the first publication", async () => {
    const first = (await refreshManagedRuntimeProvider(currentCatalog, "scient", scientFetch()))
      .catalog;
    const release = first.providers.scient!;
    const artifact = release.artifacts["darwin-arm64"]!;
    const repack = {
      ...first,
      providers: {
        ...first.providers,
        scient: {
          ...release,
          artifacts: {
            ...release.artifacts,
            "darwin-arm64": { ...artifact, size: artifact.size + 1 },
          },
        },
      },
    };
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({
        current: first,
        candidate: repack,
        provider: "scient",
      }),
    ).toThrow(/same-version catalog repack/u);
    const newer = (
      await refreshManagedRuntimeProvider(
        first,
        "scient",
        scientFetch({ release: scientRelease("0.2.0") }),
      )
    ).catalog;
    expect(
      mergeQualifiedManagedRuntimeProvider({ current: first, candidate: newer, provider: "scient" })
        .providers.scient?.version,
    ).toBe("0.2.0");
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({
        current: newer,
        candidate: first,
        provider: "scient",
      }),
    ).toThrow(/not newer/u);
    const missingPointer = await refreshManagedRuntimeProvider(
      first,
      "scient",
      async () => new Response(null, { status: 404 }),
    );
    expect(missingPointer.catalog).toBe(first);
    expect(missingPointer.changedProviders).toEqual([]);
  });

  it("does not treat metadata service failure as no release", async () => {
    await expect(
      refreshManagedRuntimeProvider(
        currentCatalog,
        "scient",
        async () => new Response(null, { status: 500 }),
      ),
    ).rejects.toThrow();
  });
});

const previousCodexCatalog = (): ManagedRuntimeCatalogData => ({
  ...currentCatalog,
  providers: {
    ...currentCatalog.providers,
    codex: { ...currentCatalog.providers.codex!, contractRevision: 3 },
  },
});

describe("managed runtime policy transitions", () => {
  it("discovers and promotes the zsh-free release over the last qualified Codex contract", async () => {
    const codex = currentCatalog.providers.codex!;
    const current = validateManagedRuntimeCatalog({
      ...currentCatalog,
      providers: {
        ...currentCatalog.providers,
        codex: {
          ...codex,
          contractRevision: 3,
          version: "0.162.1",
          artifacts: Object.fromEntries(
            Object.entries(codex.artifacts).map(([key, artifact]) => [
              key,
              { ...artifact, url: artifact.url.replace(codex.version, "0.162.1") },
            ]),
          ),
        },
      },
    });
    const result = await refreshManagedRuntimeProvider(current, "codex", async (url, init) => {
      if (init?.method === "HEAD") {
        expect(url.pathname).toContain("/rust-v0.163.0/codex-package-");
        return new Response(null, { headers: { "content-length": "123456" } });
      }
      return Response.json({
        tag_name: "rust-v0.163.0",
        assets: Object.values(codex.artifacts).map((artifact) => ({
          name: artifact.artifactName,
          browser_download_url: artifact.url.replace(codex.version, "0.163.0"),
          digest: `sha256:${"a".repeat(64)}`,
        })),
      });
    });
    expect(result.changedProviders).toEqual(["codex"]);
    expect(validateManagedRuntimeCandidate(result.catalog, "codex")).toMatchObject({
      version: "0.163.0",
      contractRevision: 5,
    });
    const promoted = mergeQualifiedManagedRuntimeProvider({
      current,
      candidate: result.catalog,
      provider: "codex",
    });
    expect(promoted.providers.codex).toEqual(result.catalog.providers.codex);
    for (const provider of MANAGED_RUNTIME_CATALOG_PROVIDERS) {
      if (provider !== "codex")
        expect(promoted.providers[provider]).toEqual(current.providers[provider]);
    }
    expect(current.providers.codex).toMatchObject({ version: "0.162.1", contractRevision: 3 });
  });

  it("keeps every bundled family aligned with the shared policy registry", () => {
    for (const provider of MANAGED_RUNTIME_CATALOG_PROVIDERS) {
      const policy = MANAGED_RUNTIME_POLICY[provider];
      const bundled = currentCatalog.providers[provider];
      if (bundled) expect(bundled.contractRevision).toBe(policy.revision);
      expect(
        policy.historicalRevisions.every((revision) => revision > 0 && revision < policy.revision),
      ).toBe(true);
    }
  });

  it("preserves the old published revision while other providers discover and publish", async () => {
    const current = validateManagedRuntimeCatalog(previousCodexCatalog());
    expect(current.providers.codex?.contractRevision).toBe(3);
    const { fetch_ } = stableChannelFetch();
    const unchanged = await refreshManagedRuntimeProvider(current, "claudeAgent", fetch_);
    expect(unchanged.changedProviders).toEqual([]);
    const claude = currentCatalog.providers.claudeAgent!;
    const candidate = {
      ...currentCatalog,
      providers: {
        ...currentCatalog.providers,
        claudeAgent: { ...claude, version: nextPatch(claude.version) },
      },
    };
    const published = mergeQualifiedManagedRuntimeProvider({
      current,
      candidate,
      provider: "claudeAgent",
    });
    expect(published.providers.codex).toEqual(current.providers.codex);
    expect(published.providers.claudeAgent?.version).toBe(nextPatch(claude.version));
  });

  it("rediscovers complete metadata when only the contract changed", async () => {
    const current = validateManagedRuntimeCatalog(previousCodexCatalog());
    const codex = current.providers.codex!;
    const requested: string[] = [];
    const result = await refreshManagedRuntimeProvider(current, "codex", async (input, init) => {
      requested.push(input.toString());
      if (init?.method === "HEAD")
        return new Response(null, { headers: { "content-length": "123456" } });
      return Response.json({
        tag_name: `rust-v${codex.version}`,
        assets: Object.values(codex.artifacts).map((artifact) => ({
          name: artifact.artifactName,
          browser_download_url: artifact.url,
          digest: `sha256:${artifact.checksum.digest}`,
        })),
      });
    });
    expect(result.changedProviders).toEqual(["codex"]);
    expect(result.catalog.providers.codex?.contractRevision).toBe(5);
    expect(result.catalog.providers.codex?.version).toBe(codex.version);
    expect(requested).toHaveLength(2 + Object.keys(codex.artifacts).length);
    expect(current.providers.codex?.contractRevision).toBe(3);
  });

  it("retains historical policy data without qualifying it against today's installer", () => {
    const previous = previousCodexCatalog();
    const codex = previous.providers.codex!;
    const historical = {
      ...codex,
      artifacts: { "former-target": codex.artifacts["darwin-arm64"]! },
    };
    const decoded = validateManagedRuntimeCatalog({
      ...previous,
      providers: { ...previous.providers, codex: historical },
    });
    expect(decoded.providers.codex).toEqual(historical);
    expect(() => validateManagedRuntimeCandidate(decoded, "codex")).toThrow(
      /current managed runtime contract/u,
    );
    const revisionTwo = validateManagedRuntimeCatalog({
      ...decoded,
      providers: { codex: { ...historical, contractRevision: 2 } },
    });
    expect(revisionTwo.providers.codex?.contractRevision).toBe(2);
    expect(() => validateManagedRuntimeCandidate(revisionTwo, "codex")).toThrow(
      /current managed runtime contract/u,
    );
    expect(() =>
      validateManagedRuntimeCatalog({
        ...decoded,
        providers: { codex: { ...historical, contractRevision: 5 } },
      }),
    ).toThrow(/unapproved target/u);
  });

  it("promotes a qualified policy-only transition idempotently and preserves other providers", () => {
    const current = validateManagedRuntimeCatalog(previousCodexCatalog());
    const promoted = mergeQualifiedManagedRuntimeProvider({
      current,
      candidate: currentCatalog,
      provider: "codex",
    });
    expect(promoted).toEqual(currentCatalog);
    expect(
      mergeQualifiedManagedRuntimeProvider({
        current: promoted,
        candidate: currentCatalog,
        provider: "codex",
      }),
    ).toBe(promoted);
  });

  it("never lets a contract change authorize repacking or deleting an existing artifact", () => {
    const current = validateManagedRuntimeCatalog(previousCodexCatalog());
    const codex = currentCatalog.providers.codex!;
    const artifact = codex.artifacts["darwin-arm64"]!;
    const candidate = {
      ...currentCatalog,
      providers: {
        ...currentCatalog.providers,
        codex: {
          ...codex,
          artifacts: {
            ...codex.artifacts,
            "darwin-arm64": { ...artifact, size: artifact.size + 1 },
          },
        },
      },
    };
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({ current, candidate, provider: "codex" }),
    ).toThrow(/same-version catalog repack/u);
    const { "darwin-arm64": _removed, ...remaining } = codex.artifacts;
    expect(() =>
      validateManagedRuntimeCandidate(
        { ...candidate, providers: { codex: { ...codex, artifacts: remaining } } },
        "codex",
      ),
    ).toThrow(/every app-approved target/u);
  });

  // regression: aa7e503582 fix(provider-runtime): qualify Codex packages without patched zsh
  it.each([0, 6, 999])("rejects unknown Codex contract %s", (contractRevision) => {
    expect(() =>
      validateManagedRuntimeCatalog({
        ...currentCatalog,
        providers: { codex: { ...currentCatalog.providers.codex!, contractRevision } },
      }),
    ).toThrow(/unsupported managed runtime contract/u);
  });

  it("never qualifies or publishes an older contract through the new installer", () => {
    const legacy = validateManagedRuntimeCatalog(previousCodexCatalog());
    expect(() => validateManagedRuntimeCandidate(legacy, "codex")).toThrow(
      /current managed runtime contract/u,
    );
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({
        current: currentCatalog,
        candidate: legacy,
        provider: "codex",
      }),
    ).toThrow(/current managed runtime contract/u);
  });

  it("does not downgrade a provider version when its policy changes", () => {
    const current = previousCodexCatalog();
    const codex = current.providers.codex!;
    const newer = {
      ...current,
      providers: { ...current.providers, codex: { ...codex, version: nextPatch(codex.version) } },
    };
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({
        current: newer,
        candidate: currentCatalog,
        provider: "codex",
      }),
    ).toThrow(/not newer/u);
  });
});

const unixAcpArchive = Buffer.from(
  "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXV9yAykQAAAADgAAABUAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWzLyU9OzFHISCzKSy0u5gIAUEsBAhQDFAAAAAgAAAAiXXMTL+gUAAAAFAAAABIAAAAAAAAAAAAAAO2BAAAAAGFneV9hY3Bfc2VydmVyLnBhclBLAQIUAxQAAAAIAAAAIl1fcgMpEAAAAA4AAAAVAAAAAAAAAAAAAADtgUQAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWxQSwUGAAAAAAIAAgCDAAAAhwAAAAAA",
  "base64",
);
const windowsAcpArchive = Buffer.from(
  "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIuZXhlS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXV9yAykQAAAADgAAABkAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWwuZXhly8lPTsxRyEgsykstLuYCAFBLAQIUAxQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAAAAAAAAAAADtgQAAAABhZ3lfYWNwX3NlcnZlci5leGVQSwECFAMUAAAACAAAACJdX3IDKRAAAAAOAAAAGQAAAAAAAAAAAAAA7YFEAAAAbG9jYWxoYXJuZXNzX2V4dGVybmFsLmV4ZVBLBQYAAAAAAgACAIcAAACLAAAAAAA=",
  "base64",
);

function acpRegistry(version: string, nativeVersion: string) {
  return {
    id: "antigravity-acp",
    version,
    distribution: {
      binary: Object.fromEntries(
        ANTIGRAVITY_ACP_TARGETS.map((target) => {
          const names = antigravityAcpExecutableNames(target.platform);
          return [
            target.registryKey,
            {
              archive: `https://dl.google.com/agy-extensions/releases/${target.directory}/agy-acp-server-${nativeVersion}-${target.archiveSuffix}.zip`,
              cmd: `./${names.executable}`,
            },
          ];
        }),
      ),
    },
  };
}

const OMP_RELEASES_URL = "https://api.github.com/repos/can1357/oh-my-pi/releases?per_page=20";

function ompRelease(version: string) {
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    assets: Object.values(bundledCatalogJson.providers.omp.artifacts).map(({ artifactName }) => ({
      name: artifactName,
      browser_download_url: `https://github.com/can1357/oh-my-pi/releases/download/v${version}/${artifactName}`,
      digest: `sha256:${"b".repeat(64)}`,
    })),
  };
}

function nextPatch(version: string): string {
  const match = /^(.*\.)([0-9]+)$/u.exec(version);
  if (!match) throw new Error(`Test version '${version}' has no numeric patch component.`);
  return `${match[1]}${Number(match[2]) + 1}`;
}

function stableChannelFetch(codexVersion = bundledCatalogJson.providers.codex.version) {
  const requested: string[] = [];
  const fetch_ = async (input: URL) => {
    const url = input.toString();
    requested.push(url);
    if (url === "https://releases.openai.com/codex/channels/latest") {
      return Response.json({ tag_name: `rust-v${codexVersion}` });
    }
    if (url === "https://downloads.claude.ai/claude-code-releases/latest") {
      return new Response(bundledCatalogJson.providers.claudeAgent.version);
    }
    if (url.endsWith("/manifests/darwin_arm64.json")) {
      return Response.json({ version: bundledCatalogJson.providers.antigravity.version });
    }
    if (url === "https://cursor.com/install") {
      return new Response(
        `DOWNLOAD_URL="https://downloads.cursor.com/lab/${bundledCatalogJson.providers.cursor.version}/\${OS}/\${ARCH}/agent-cli-package.tar.gz"`,
      );
    }
    if (url === "https://downloads.factory.ai/factory-cli/LATEST") {
      return new Response(`${bundledCatalogJson.providers.droid.version}\n`);
    }
    if (url === "https://x.ai/cli/stable")
      return new Response(bundledCatalogJson.providers.grok.version);
    if (
      url ===
      "https://raw.githubusercontent.com/agentclientprotocol/registry/main/antigravity-acp/agent.json"
    ) {
      return Response.json({ version: bundledCatalogJson.providers.antigravityAcp.version });
    }
    if (url === "https://api.github.com/repos/earendil-works/pi/releases/latest")
      return Response.json({
        tag_name: `v${bundledCatalogJson.providers.pi.version}`,
        draft: false,
        prerelease: false,
      });
    if (url === OMP_RELEASES_URL)
      return Response.json([
        {
          tag_name: `v${bundledCatalogJson.providers.omp.version}`,
          draft: false,
          prerelease: false,
        },
      ]);
    if (url === "https://api.github.com/repos/ScientFactory/scient-agent/releases/latest")
      return new Response(null, { status: 404 });
    if (url === "https://api.meta.ai/muse-code/channels/muse-stable") {
      const version = bundledCatalogJson.providers.muse.version;
      return Response.json({
        channel: "muse-stable",
        state: "public",
        version,
        manifest_url: `https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=${version}&file=manifest.json`,
      });
    }
    throw new Error(`Unexpected release request: ${url}`);
  };
  return { fetch_, requested };
}

describe("managed runtime release discovery", () => {
  it("validates the generated catalog against every app-owned provider target", () => {
    const catalog = validateManagedRuntimeCatalog(bundledCatalogJson);
    expect(Object.keys(catalog.providers)).toEqual(
      MANAGED_RUNTIME_CATALOG_PROVIDERS.filter((provider) => provider !== "scient"),
    );
    expect(catalog.providers.scient).toBeUndefined();
    expect(catalog.providers.codex?.version).toBe(bundledCatalogJson.providers.codex.version);
    expect(() =>
      validateManagedRuntimeCatalog({
        ...bundledCatalogJson,
        providers: {
          ...bundledCatalogJson.providers,
          codex: {
            ...bundledCatalogJson.providers.codex,
            artifacts: {
              ...bundledCatalogJson.providers.codex.artifacts,
              "plan9-mips": bundledCatalogJson.providers.codex.artifacts["darwin-arm64"],
            },
          },
        },
      }),
    ).toThrow(/unapproved targets/u);
  });

  it("preserves an approved older target subset until its provider is requalified", () => {
    const pi = bundledCatalogJson.providers.pi;
    const legacy = validateManagedRuntimeCatalog({
      ...bundledCatalogJson,
      providers: {
        ...bundledCatalogJson.providers,
        pi: { ...pi, artifacts: { "darwin-arm64": pi.artifacts["darwin-arm64"] } },
      },
    });
    expect(Object.keys(legacy.providers.pi!.artifacts)).toEqual(["darwin-arm64"]);
    expect(() =>
      validateManagedRuntimeCatalog({
        ...bundledCatalogJson,
        providers: {
          ...bundledCatalogJson.providers,
          pi: { ...pi, artifacts: {} },
        },
      }),
    ).toThrow(/does not contain any app-approved targets/u);
  });

  it("extracts one unambiguous Cursor CLI release", () => {
    expect(
      parseCursorInstallerVersion(
        'DOWNLOAD_URL="https://downloads.cursor.com/lab/2026.08.25-3e8eec8/${OS}/${ARCH}/agent-cli-package.tar.gz"',
      ),
    ).toBe("2026.08.25-3e8eec8");
    expect(() =>
      parseCursorInstallerVersion(
        "https://downloads.cursor.com/lab/1.0.0/${OS}/${ARCH}/x https://downloads.cursor.com/lab/2.0.0/${OS}/${ARCH}/x",
      ),
    ).toThrow(/unambiguous/u);
  });

  it("reads the native Droid stable pointer and rejects changelog text", () => {
    expect(parseDroidStableVersion("0.213.0\n")).toBe("0.213.0");
    expect(() => parseDroidStableVersion("<title>CLI v0.209.0</title>")).toThrow(/Droid/u);
  });

  it("allows an older feed without Pi without seeding or blocking other providers", async () => {
    const { pi: _pi, ...providers } = bundledCatalogJson.providers;
    const legacy = validateManagedRuntimeCatalog({ ...bundledCatalogJson, providers });
    expect(legacy.providers.pi).toBeUndefined();
    const { fetch_, requested } = stableChannelFetch(providers.codex.version);
    const result = await refreshManagedRuntimeProvider(legacy, "codex", fetch_);
    expect(result.changedProviders).toEqual([]);
    expect(result.catalog.providers.pi).toBeUndefined();
    expect(requested).toEqual(["https://releases.openai.com/codex/channels/latest"]);
    const promoted = mergeQualifiedManagedRuntimeProvider({
      current: legacy,
      candidate: legacy,
      provider: "codex",
    });
    expect(promoted.providers.pi).toBeUndefined();
    expect(
      mergeQualifiedManagedRuntimeProvider({
        current: legacy,
        candidate: validateManagedRuntimeCatalog(bundledCatalogJson),
        provider: "pi",
      }).providers.pi,
    ).toEqual(bundledCatalogJson.providers.pi);
  });

  it.each(MANAGED_RUNTIME_CATALOG_PROVIDERS.filter((provider) => provider !== "scient"))(
    "bootstraps only the qualified missing %s entry",
    (provider) => {
      const current = validateManagedRuntimeCatalog(bundledCatalogJson);
      const providers = { ...current.providers };
      delete providers[provider];
      const legacy = validateManagedRuntimeCatalog({ ...current, providers });
      expect(legacy.providers[provider]).toBeUndefined();
      expect(
        mergeQualifiedManagedRuntimeProvider({ current: legacy, candidate: current, provider }),
      ).toEqual(current);
    },
  );

  it("still rejects malformed or unapproved provider entries", () => {
    expect(() =>
      validateManagedRuntimeCatalog({
        ...bundledCatalogJson,
        providers: { ...bundledCatalogJson.providers, pi: {} },
      }),
    ).toThrow(/pi/u);
    expect(() =>
      validateManagedRuntimeCatalog({
        ...bundledCatalogJson,
        providers: { ...bundledCatalogJson.providers, unapproved: bundledCatalogJson.providers.pi },
      }),
    ).toThrow(/unknown providers/u);
  });

  it.each([false, true])("discovers missing Pi before qualification (newer=%s)", async (newer) => {
    const { pi, ...providers } = bundledCatalogJson.providers;
    const legacy = validateManagedRuntimeCatalog({ ...bundledCatalogJson, providers });
    const version = newer ? nextPatch(pi.version) : pi.version;
    const releaseArtifacts = Object.values(pi.artifacts).map((artifact) => ({
      ...artifact,
      url: artifact.url.replace(`/v${pi.version}/`, `/v${version}/`),
    }));
    const requested: string[] = [];
    const result = await refreshManagedRuntimeProvider(legacy, "pi", async (input, init) => {
      const url = input.toString();
      requested.push(url);
      if (url === "https://api.github.com/repos/earendil-works/pi/releases/latest") {
        return Response.json({
          tag_name: `v${version}`,
          draft: false,
          prerelease: false,
          assets: releaseArtifacts.map((artifact) => ({
            name: artifact.artifactName,
            browser_download_url: artifact.url,
            digest: `sha256:${artifact.checksum.digest}`,
          })),
        });
      }
      const artifact = releaseArtifacts.find((value) => value.url === url);
      expect(artifact).toBeDefined();
      expect(init?.method).toBe("HEAD");
      return new Response(null, { headers: { "content-length": String(artifact!.size) } });
    });
    expect(result.changedProviders).toEqual(["pi"]);
    expect(result.catalog.providers.pi?.version).toBe(version);
    expect(Object.keys(result.catalog.providers.pi!.artifacts)).toEqual([
      "darwin-arm64",
      "darwin-x64",
      "linux-arm64-glibc",
      "linux-x64-glibc",
      "win32-arm64",
      "win32-x64",
    ]);
    expect(requested).toHaveLength(8);
    expect(legacy.providers.pi).toBeUndefined();
    const promoted = mergeQualifiedManagedRuntimeProvider({
      current: legacy,
      candidate: result.catalog,
      provider: "pi",
    });
    expect(promoted.providers.pi?.version).toBe(version);
    expect(promoted.providers.codex).toEqual(legacy.providers.codex);
  });

  it("discovers and promotes a qualified same-version target expansion", async () => {
    const full = validateManagedRuntimeCatalog(bundledCatalogJson);
    const pi = bundledCatalogJson.providers.pi;
    const current = validateManagedRuntimeCatalog({
      ...bundledCatalogJson,
      providers: {
        ...bundledCatalogJson.providers,
        pi: { ...pi, artifacts: { "darwin-arm64": pi.artifacts["darwin-arm64"] } },
      },
    });
    const artifacts = Object.values(pi.artifacts);
    const result = await refreshManagedRuntimeProvider(current, "pi", async (input, init) => {
      const url = input.toString();
      if (url === "https://api.github.com/repos/earendil-works/pi/releases/latest") {
        return Response.json({
          tag_name: `v${pi.version}`,
          draft: false,
          prerelease: false,
          assets: artifacts.map((artifact) => ({
            name: artifact.artifactName,
            browser_download_url: artifact.url,
            digest: `sha256:${artifact.checksum.digest}`,
          })),
        });
      }
      const artifact = artifacts.find((value) => value.url === url);
      expect(artifact).toBeDefined();
      expect(init?.method).toBe("HEAD");
      return new Response(null, { headers: { "content-length": String(artifact!.size) } });
    });
    expect(result.changedProviders).toEqual(["pi"]);
    expect(result.catalog.providers.pi).toEqual(full.providers.pi);
    expect(
      mergeQualifiedManagedRuntimeProvider({ current, candidate: result.catalog, provider: "pi" })
        .providers.pi,
    ).toEqual(full.providers.pi);
  });

  it("keeps same-version expansion additive and immutable", () => {
    const candidate = validateManagedRuntimeCatalog(bundledCatalogJson);
    const pi = bundledCatalogJson.providers.pi;
    const current = validateManagedRuntimeCatalog({
      ...bundledCatalogJson,
      providers: {
        ...bundledCatalogJson.providers,
        pi: { ...pi, artifacts: { "darwin-arm64": pi.artifacts["darwin-arm64"] } },
      },
    });
    const changedExisting: ManagedRuntimeCatalogData = {
      ...candidate,
      providers: {
        ...candidate.providers,
        pi: {
          ...candidate.providers.pi!,
          artifacts: {
            ...candidate.providers.pi!.artifacts,
            "darwin-arm64": {
              ...candidate.providers.pi!.artifacts["darwin-arm64"]!,
              checksum: { algorithm: "sha256", digest: "a".repeat(64) },
            },
          },
        },
      },
    };
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({
        current,
        candidate: changedExisting,
        provider: "pi",
      }),
    ).toThrow(/same-version catalog repack/u);
    const incomplete: ManagedRuntimeCatalogData = {
      ...candidate,
      providers: {
        ...candidate.providers,
        pi: {
          ...candidate.providers.pi!,
          artifacts: {
            "darwin-arm64": candidate.providers.pi!.artifacts["darwin-arm64"]!,
            "darwin-x64": candidate.providers.pi!.artifacts["darwin-x64"]!,
          },
        },
      },
    };
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({ current, candidate: incomplete, provider: "pi" }),
    ).toThrow(/every app-approved target/u);
  });

  it("rejects an incomplete newer release during publication", () => {
    const current = validateManagedRuntimeCatalog(bundledCatalogJson);
    const pi = current.providers.pi!;
    const candidate = validateManagedRuntimeCatalog({
      ...current,
      providers: {
        ...current.providers,
        pi: {
          ...pi,
          version: nextPatch(pi.version),
          artifacts: { "darwin-arm64": pi.artifacts["darwin-arm64"] },
        },
      },
    });
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({ current, candidate, provider: "pi" }),
    ).toThrow(/every app-approved target/u);
  });

  it("discovers every existing Droid target from its native channel", async () => {
    const current = validateManagedRuntimeCatalog(bundledCatalogJson);
    const version = nextPatch(current.providers.droid!.version);
    const result = await refreshManagedRuntimeProvider(current, "droid", async (input, init) => {
      const url = input.toString();
      if (url === "https://downloads.factory.ai/factory-cli/LATEST")
        return new Response(`${version}\n`);
      expect(url).toContain(`/factory-cli/releases/${version}/`);
      if (url.endsWith(".sha256")) return new Response("a".repeat(64));
      expect(init?.method).toBe("HEAD");
      return new Response(null, { headers: { "content-length": "100000000" } });
    });
    expect(result.changedProviders).toEqual(["droid"]);
    expect(result.catalog.providers.droid?.version).toBe(version);
    expect(Object.keys(result.catalog.providers.droid!.artifacts)).toHaveLength(6);
  });

  it("keeps the qualified Oh My Pi release while only a new major is newer", async () => {
    const current = validateManagedRuntimeCatalog(bundledCatalogJson);
    const requested: string[] = [];
    const reports: string[] = [];
    const qualified = bundledCatalogJson.providers.omp.version;
    const fetch_ = async (input: URL) => {
      const url = input.toString();
      requested.push(url);
      if (url === OMP_RELEASES_URL) {
        return Response.json([
          ompRelease("19.0.1"),
          ompRelease("19.0.0"),
          ompRelease(qualified),
          ompRelease("17.9.0"),
        ]);
      }
      throw new Error(`Unexpected release request: ${url}`);
    };
    const result = await refreshManagedRuntimeProvider(current, "omp", fetch_, (message) =>
      reports.push(message),
    );
    expect(result.changedProviders).toEqual([]);
    expect(result.catalog).toBe(current);
    expect(reports).toContain(
      "Oh My Pi 19.0.1 is outside the supported major 18; it is not published until the new major is qualified.",
    );
    // Discovery stops at the release list; no artifact metadata is fetched.
    expect(requested).toEqual([OMP_RELEASES_URL]);
  });

  it("discovers the newest Oh My Pi patch of the supported major past a newer major", async () => {
    const current = validateManagedRuntimeCatalog(bundledCatalogJson);
    const patch = "18.99.1";
    const fetch_ = async (input: URL, init?: RequestInit) => {
      const url = input.toString();
      if (url === OMP_RELEASES_URL) {
        return Response.json([
          ompRelease("19.0.1"),
          { ...ompRelease("18.99.2"), prerelease: true },
          { ...ompRelease("18.99.3"), draft: true },
          { tag_name: "nightly", draft: false, prerelease: false },
          { ...ompRelease("18.99.9"), tag_name: "18.99.9" },
          ompRelease(patch),
          ompRelease("18.99.0"),
        ]);
      }
      expect(
        url.startsWith(`https://github.com/can1357/oh-my-pi/releases/download/v${patch}/`),
      ).toBe(true);
      expect(init?.method).toBe("HEAD");
      return new Response(null, { headers: { "content-length": "100000000" } });
    };
    const result = await refreshManagedRuntimeProvider(current, "omp", fetch_);
    expect(result.changedProviders).toEqual(["omp"]);
    expect(result.catalog.providers.omp?.version).toBe(patch);
    expect(Object.keys(result.catalog.providers.omp!.artifacts)).toHaveLength(6);
  });

  it("accepts only a strict Grok 1.x stable version", () => {
    expect(parseGrokStableVersion("1.0.13\n")).toBe("1.0.13");
    expect(() => parseGrokStableVersion("2.0.6")).toThrow(/only Grok 1\.x/u);
    expect(() => parseGrokStableVersion("latest")).toThrow(/invalid/u);
  });

  it("checks only stable pointers when every provider is current", async () => {
    const { fetch_, requested } = stableChannelFetch();
    const result = await refreshManagedRuntimeCatalog(currentCatalog, fetch_);
    expect(result.changedProviders).toEqual([]);
    expect(result.catalog).toEqual(currentCatalog);
    expect(requested).toHaveLength(11);
  });

  it("discovers one provider without coupling it to another provider channel", async () => {
    const { fetch_, requested } = stableChannelFetch();
    const result = await refreshManagedRuntimeProvider(currentCatalog, "codex", fetch_);
    expect(result.changedProviders).toEqual([]);
    expect(requested).toEqual(["https://releases.openai.com/codex/channels/latest"]);
  });

  it.each(["1.3.1", "agy_acp_server_fixture"])(
    "discovers and inspects every approved ACP target with native identity %s as one release family",
    async (nativeVersion) => {
      const version = nextPatch(bundledCatalogJson.providers.antigravityAcp.version);
      const registry = acpRegistry(version, nativeVersion);
      const requested: string[] = [];
      const result = await refreshManagedRuntimeProvider(
        currentCatalog,
        "antigravityAcp",
        async (input) => {
          const url = input.toString();
          requested.push(url);
          if (url.includes("raw.githubusercontent.com")) return Response.json(registry);
          return new Response(url.includes("windows") ? windowsAcpArchive : unixAcpArchive);
        },
      );

      expect(result.changedProviders).toEqual(["antigravityAcp"]);
      expect(result.catalog.providers.antigravityAcp?.version).toBe(version);
      expect(Object.keys(result.catalog.providers.antigravityAcp?.artifacts ?? {})).toHaveLength(5);
      expect(
        Object.values(result.catalog.providers.antigravityAcp?.artifacts ?? {}).map(
          (artifact) => artifact.antigravityAcp?.version,
        ),
      ).toEqual(Array(5).fill(nativeVersion));
      expect(requested).toHaveLength(7);
    },
  );

  it.each([
    "latest",
    "1.3",
    "1.3.0/other",
    "../1.3.0",
    "agy_acp_server_",
    `agy_acp_server_${"a".repeat(97)}`,
  ])(
    "refuses malformed ACP native identity %s before inspecting archives",
    async (nativeVersion) => {
      const registry = acpRegistry(
        nextPatch(bundledCatalogJson.providers.antigravityAcp.version),
        nativeVersion,
      );
      const reports: string[] = [];
      const requested: string[] = [];
      const originalCatalog = structuredClone(currentCatalog);
      const refresh = refreshManagedRuntimeProvider(
        currentCatalog,
        "antigravityAcp",
        async (input) => {
          const url = input.toString();
          requested.push(url);
          if (url.includes("raw.githubusercontent.com")) return Response.json(registry);
          throw new Error("Malformed identities must not fetch an archive.");
        },
        (message) => reports.push(message),
      );
      await expect(refresh).rejects.toThrow(
        "Antigravity ACP returned an invalid native release identity.",
      );
      expect(currentCatalog).toEqual(originalCatalog);
      expect(requested).toHaveLength(2);
      expect(requested.every((url) => url.includes("raw.githubusercontent.com"))).toBe(true);
      expect(reports.join("\n")).not.toContain("candidate metadata is complete");
    },
  );

  it("discovers a missing ACP feed entry even when its version equals the bundled release", async () => {
    const current = validateManagedRuntimeCatalog(bundledCatalogJson);
    const { antigravityAcp: _bundledAcp, ...providers } = current.providers;
    const legacy = { ...current, providers };
    const version = bundledCatalogJson.providers.antigravityAcp.version;
    const registry = acpRegistry(version, "agy_acp_server_fixture");
    const result = await refreshManagedRuntimeProvider(legacy, "antigravityAcp", async (input) =>
      input.toString().includes("raw.githubusercontent.com")
        ? Response.json(registry)
        : new Response(input.toString().includes("windows") ? windowsAcpArchive : unixAcpArchive),
    );
    expect(result.changedProviders).toEqual(["antigravityAcp"]);
    expect(result.catalog.providers.antigravityAcp?.version).toBe(version);
    // Native qualification must still run before publication. A matching bundled
    // release can then initialize an older feed without waiting for another version.
    const promoted = mergeQualifiedManagedRuntimeProvider({
      current: legacy,
      candidate: validateManagedRuntimeCatalog(bundledCatalogJson),
      provider: "antigravityAcp",
    });
    expect(promoted.providers.antigravityAcp).toEqual(bundledCatalogJson.providers.antigravityAcp);
    expect("antigravityAcp" in legacy.providers).toBe(false);
  });

  it("merges only the qualified provider into the latest published catalog", () => {
    const catalog = validateManagedRuntimeCatalog(bundledCatalogJson);
    const codexVersion = nextPatch(catalog.providers.codex!.version);
    const claudeVersion = nextPatch(catalog.providers.claudeAgent!.version);
    const droidVersion = nextPatch(catalog.providers.droid!.version);
    const candidate: ManagedRuntimeCatalogData = {
      ...catalog,
      providers: {
        ...catalog.providers,
        codex: {
          ...catalog.providers.codex!,
          version: codexVersion,
        },
        claudeAgent: {
          ...catalog.providers.claudeAgent!,
          version: claudeVersion,
        },
      },
    };
    const latest: ManagedRuntimeCatalogData = {
      ...catalog,
      providers: {
        ...catalog.providers,
        droid: {
          ...catalog.providers.droid!,
          version: droidVersion,
        },
      },
    };
    const promoted = mergeQualifiedManagedRuntimeProvider({
      current: latest,
      candidate,
      provider: "codex",
    });
    expect(promoted.providers.codex?.version).toBe(codexVersion);
    expect(promoted.providers.droid?.version).toBe(droidVersion);
    expect(promoted.providers.claudeAgent?.version).toBe(latest.providers.claudeAgent?.version);
  });

  it("rejects same-version metadata replacement during publication", () => {
    const catalog = validateManagedRuntimeCatalog(bundledCatalogJson);
    const codex = catalog.providers.codex!;
    const darwin = codex.artifacts["darwin-arm64"]!;
    const candidate: ManagedRuntimeCatalogData = {
      ...catalog,
      providers: {
        ...catalog.providers,
        codex: {
          ...codex,
          artifacts: {
            ...codex.artifacts,
            "darwin-arm64": {
              ...darwin,
              checksum: { ...darwin.checksum, digest: "a".repeat(64) },
            },
          },
        },
      },
    };
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({ current: catalog, candidate, provider: "codex" }),
    ).toThrow(/same-version catalog repack/u);
  });

  it("fails closed when an official stable pointer moves backwards", async () => {
    const { fetch_, requested } = stableChannelFetch("0.149.1");
    await expect(refreshManagedRuntimeProvider(currentCatalog, "codex", fetch_)).rejects.toThrow(
      /moved backwards/u,
    );
    expect(requested).toEqual(["https://releases.openai.com/codex/channels/latest"]);
    const result = await refreshManagedRuntimeCatalog(currentCatalog, fetch_);
    expect(result.failedProviders).toEqual(["codex"]);
    expect(result.catalog.providers.codex).toEqual(currentCatalog.providers.codex);
    expect(requested).toContain("https://cursor.com/install");
  });

  it("rejects a missing family's release below its bundled baseline before collecting artifacts", async () => {
    const current = validateManagedRuntimeCatalog(bundledCatalogJson);
    const { pi: _pi, ...providers } = current.providers;
    let requests = 0;
    await expect(
      refreshManagedRuntimeProvider({ ...current, providers }, "pi", async () => {
        requests++;
        return Response.json({ tag_name: "v0.1.0", draft: false, prerelease: false });
      }),
    ).rejects.toThrow(/moved backwards/u);
    expect(requests).toBe(1);
  });
});

function cursorRelease(version: string, supersedes?: ReadonlyArray<string>) {
  const bundled = currentCatalog.providers.cursor!;
  return {
    ...bundled,
    version,
    ...(supersedes ? { supersedes } : {}),
    artifacts: Object.fromEntries(
      Object.entries(bundled.artifacts).map(([key, artifact]) => [
        key,
        {
          ...artifact,
          url: artifact.url.replace(bundled.version, version),
        },
      ]),
    ),
  };
}

const cursorA = "2026.10.01-14929f9";
const cursorB = "2026.10.01-e373342";
const cursorC = "2026.10.01-abcdef1";
const cursorPointer = (version: string) =>
  new Response(
    `DOWNLOAD_URL="https://downloads.cursor.com/lab/${version}/` +
      '${OS}/${ARCH}/agent-cli-package.tar.gz"',
  );

describe("independent provider publication", () => {
  it("preserves unknown family names as own data without changing the catalog prototype", () => {
    const unknown = currentCatalog.providers.claudeAgent!;
    const providers = Object.fromEntries([
      ["__proto__", unknown],
      ["claudeAgent", unknown],
    ]);
    const decoded = readManagedRuntimeCatalog({ schemaVersion: 1, providers }, "claudeAgent");
    expect(Object.hasOwn(decoded.providers, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(decoded.providers)).toBe(Object.prototype);
    expect(Object.entries(decoded.providers).find(([name]) => name === "__proto__")?.[1]).toEqual(
      unknown,
    );
  });

  it("reads historical and future siblings without granting them current execution policy", () => {
    const historical = {
      ...currentCatalog.providers.antigravityAcp!,
      version: "1.1.1",
      contractRevision: 1,
    };
    const future = { ...currentCatalog.providers.codex!, contractRevision: 999 };
    const input = {
      schemaVersion: 1,
      providers: {
        claudeAgent: currentCatalog.providers.claudeAgent,
        antigravityAcp: historical,
        codex: future,
        futureFamily: future,
      },
    };
    const current = readManagedRuntimeCatalog(input, "claudeAgent");
    expect(current.providers.antigravityAcp).toEqual(historical);
    expect(current.providers.codex).toEqual(future);
    expect(Object.keys(current.providers)).toContain("futureFamily");
    expect(() => readManagedRuntimeCatalog(input, "codex")).toThrow(/unsupported.*contract/u);
    expect(() =>
      validateManagedRuntimeCandidate(
        readManagedRuntimeCatalog(input, "antigravityAcp"),
        "antigravityAcp",
      ),
    ).toThrow(/current.*contract/u);
    const next = {
      ...current.providers.claudeAgent!,
      version: nextPatch(current.providers.claudeAgent!.version),
    };
    const merged = mergeQualifiedManagedRuntimeProvider({
      current,
      candidate: { schemaVersion: 1, providers: { claudeAgent: next } },
      provider: "claudeAgent",
    });
    expect(merged.providers.antigravityAcp).toEqual(historical);
    expect(merged.providers.codex).toEqual(future);
  });

  it("quarantines malformed siblings for old clients but fails the selected malformed family", () => {
    const reports: string[] = [];
    const input = {
      schemaVersion: 1,
      providers: { ...currentCatalog.providers, cursor: { invalid: true } },
    };
    const decoded = readManagedRuntimeCatalog(input, "codex", (message) => reports.push(message));
    expect(decoded.providers.cursor).toBeUndefined();
    expect(decoded.providers.codex).toEqual(currentCatalog.providers.codex);
    expect(reports).toEqual(["Quarantined cursor malformed catalog entry."]);
    expect(() => readManagedRuntimeCatalog(input, "cursor")).toThrow();
    expect(() => readManagedRuntimeCatalog({ schemaVersion: 999, providers: {} }, "codex")).toThrow(
      /schema/u,
    );
  });

  it("preserves all healthy merges over repeatedly shuffled publication orders", () => {
    const providers = ["codex", "claudeAgent", "droid", "grok", "pi", "omp"] as const;
    let seed = 7919;
    for (let run = 0; run < 100; run++) {
      const order = [...providers];
      for (let i = order.length - 1; i > 0; i--) {
        seed = (seed * 16807) % 2147483647;
        const j = seed % (i + 1);
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
      let published = currentCatalog;
      for (const provider of order) {
        const release = currentCatalog.providers[provider]!;
        // Every candidate deliberately carries a stale snapshot of all siblings.
        const candidate = {
          ...currentCatalog,
          providers: {
            ...currentCatalog.providers,
            [provider]: { ...release, version: nextPatch(release.version) },
          },
        };
        published = mergeQualifiedManagedRuntimeProvider({
          current: published,
          candidate,
          provider,
        });
      }
      for (const provider of providers)
        expect(published.providers[provider]?.version).toBe(
          nextPatch(currentCatalog.providers[provider]!.version),
        );
      expect(published.providers.antigravityAcp).toEqual(currentCatalog.providers.antigravityAcp);
    }
  });
});

describe("qualified Cursor same-day replacements", () => {
  it("discovers and promotes B, preserves siblings, and rejects stale predecessors and pointers", async () => {
    const current: ManagedRuntimeCatalogData = {
      schemaVersion: 1,
      providers: { ...currentCatalog.providers, cursor: cursorRelease(cursorA) },
    };
    const fetched: string[] = [];
    const result = await refreshManagedRuntimeProvider(current, "cursor", async (url) => {
      fetched.push(url.toString());
      return url.toString() === "https://cursor.com/install"
        ? cursorPointer(cursorB)
        : new Response("qualified by a separate native job");
    });
    expect(result.catalog.providers.cursor?.supersedes).toEqual([cursorA]);
    expect(result.catalog.cursorDiscoveryBase).toBe(
      managedRuntimeProviderIdentity(current.providers.cursor),
    );
    expect(fetched.filter((url) => url.startsWith("https://downloads.cursor.com/"))).toHaveLength(
      6,
    );
    const withSibling = {
      ...current,
      providers: {
        ...current.providers,
        claudeAgent: {
          ...current.providers.claudeAgent!,
          version: nextPatch(current.providers.claudeAgent!.version),
        },
      },
    };
    const published = mergeQualifiedManagedRuntimeProvider({
      current: withSibling,
      candidate: result.catalog,
      provider: "cursor",
    });
    expect(published.providers.cursor?.version).toBe(cursorB);
    expect(published.providers.claudeAgent).toEqual(withSibling.providers.claudeAgent);
    expect(published.cursorDiscoveryBase).toBeUndefined();
    expect(
      mergeQualifiedManagedRuntimeProvider({
        current: published,
        candidate: result.catalog,
        provider: "cursor",
      }),
    ).toBe(published);
    await verifyManagedRuntimePromotionPointer(
      { current, candidate: result.catalog, provider: "cursor" },
      async () => cursorPointer(cursorB),
    );
    await expect(
      verifyManagedRuntimePromotionPointer(
        { current, candidate: result.catalog, provider: "cursor" },
        async () => cursorPointer(cursorC),
      ),
    ).rejects.toThrow(/pointer changed/u);
    const advanced = {
      ...published,
      providers: { ...published.providers, cursor: cursorRelease(cursorC, [cursorA, cursorB]) },
    };
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({
        current: advanced,
        candidate: result.catalog,
        provider: "cursor",
      }),
    ).toThrow(/predecessor changed/u);
    const { cursorDiscoveryBase: _base, ...unbound } = result.catalog;
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({ current, candidate: unbound, provider: "cursor" }),
    ).toThrow(/predecessor changed/u);
  });

  it("rejects a return to an ancestor and does not alter lineage during same-version expansion", async () => {
    const current: ManagedRuntimeCatalogData = {
      schemaVersion: 1,
      providers: { cursor: cursorRelease(cursorB, [cursorA]) },
    };
    await expect(
      refreshManagedRuntimeProvider(current, "cursor", async () => cursorPointer(cursorA)),
    ).rejects.toThrow(/moved backwards/u);
    const candidate = { ...current, providers: { cursor: cursorRelease(cursorB, []) } };
    expect(() =>
      mergeQualifiedManagedRuntimeProvider({ current, candidate, provider: "cursor" }),
    ).toThrow(/repack/u);
    expect(() =>
      readManagedRuntimeCatalog(
        { ...current, providers: { cursor: cursorRelease(cursorB, [cursorA, cursorA]) } },
        "cursor",
      ),
    ).toThrow(/ordering metadata/u);
  });
});

describe("GitHub API token", () => {
  it("authenticates only GitHub API requests and keeps their other headers", async () => {
    const sent: Array<{ url: string; headers: Headers }> = [];
    const fetch_ = withGitHubToken(async (input, init) => {
      sent.push({ url: input.href, headers: new Headers(init?.headers) });
      return new Response("{}");
    }, "token-1");
    const headers = { "user-agent": "catalog-test" };
    await fetch_(new URL(scientApi), { headers });
    await fetch_(new URL("https://github.com/ScientFactory/scient-agent/releases"), { headers });
    await fetch_(new URL("https://api.github.com.example.org/repos"), { headers });
    expect(sent.map(({ headers }) => headers.get("authorization"))).toEqual([
      "Bearer token-1",
      null,
      null,
    ]);
    expect(sent.every(({ headers }) => headers.get("user-agent") === "catalog-test")).toBe(true);
  });

  it("leaves requests anonymous without a token", async () => {
    const plain = async () => new Response("{}");
    expect(withGitHubToken(plain, undefined)).toBe(plain);
    expect(withGitHubToken(plain, "")).toBe(plain);
  });
});
