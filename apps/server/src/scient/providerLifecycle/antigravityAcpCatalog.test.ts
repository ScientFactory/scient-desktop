import { expect, it } from "@effect/vitest";

import catalog from "./bundled-managed-runtime-catalog.json" with { type: "json" };
import {
  resolveAntigravityAcpCatalogAsset,
  resolveAntigravityCliCatalogAsset,
} from "./antigravityAcpCatalog.ts";
import {
  BUNDLED_MANAGED_RUNTIME_CATALOG,
  type ManagedRuntimeCatalogData,
} from "./ManagedRuntimeCatalog.ts";
import { selectAntigravityManagedRelease } from "./ScientAntigravityInstallation.ts";

const targets = [
  ["darwin", "arm64"],
  ["linux", "x64"],
  ["linux", "arm64"],
  ["win32", "x64"],
  ["win32", "arm64"],
] as const;

it.each(["1.0.0", "1.2.0"])(
  "rejects an ACP catalog release below the contract floor (%s)",
  (version) => {
    const staleCatalog = {
      ...catalog,
      providers: {
        ...catalog.providers,
        antigravityAcp: { ...catalog.providers.antigravityAcp, version },
      },
    };
    for (const [platform, arch] of targets) {
      expect(resolveAntigravityAcpCatalogAsset(staleCatalog, platform, arch)).toBeUndefined();
    }
  },
);

it.each(["latest", "../1.3.0", `agy_acp_server_${"a".repeat(97)}`])(
  "rejects malformed native release identity %s",
  (version) => {
    const release = catalog.providers.antigravityAcp;
    const artifact = release.artifacts["linux-x64"];
    expect(
      resolveAntigravityAcpCatalogAsset(
        {
          ...catalog,
          providers: {
            ...catalog.providers,
            antigravityAcp: {
              ...release,
              artifacts: {
                ...release.artifacts,
                "linux-x64": {
                  ...artifact,
                  artifactName: `agy-acp-server-${version}-linux-x86_64.zip`,
                  url: `https://dl.google.com/agy-extensions/releases/linux/agy-acp-server-${version}-linux-x86_64.zip`,
                  antigravityAcp: { ...artifact.antigravityAcp, version },
                },
              },
            },
          },
        },
        "linux",
        "x64",
      ),
    ).toBeUndefined();
  },
);

it("rejects feed attempts to change the approved ACP host, member facts, or release order", () => {
  const release = catalog.providers.antigravityAcp;
  const artifact = release.artifacts["linux-x64"];
  const resolve = (override: unknown) =>
    resolveAntigravityAcpCatalogAsset(override as typeof catalog, "linux", "x64");

  expect(
    resolve({
      ...catalog,
      providers: {
        ...catalog.providers,
        antigravityAcp: {
          ...release,
          artifacts: {
            ...release.artifacts,
            "linux-x64": { ...artifact, url: "https://example.com/runtime.zip" },
          },
        },
      },
    }),
  ).toBeUndefined();
  expect(
    resolve({
      ...catalog,
      providers: {
        ...catalog.providers,
        antigravityAcp: {
          ...release,
          version: "0.9.0",
        },
      },
    }),
  ).toBeUndefined();
  expect(
    resolve({
      ...catalog,
      providers: {
        ...catalog.providers,
        antigravityAcp: {
          ...release,
          artifacts: {
            ...release.artifacts,
            "linux-x64": {
              ...artifact,
              antigravityAcp: { ...artifact.antigravityAcp, harnessBytes: 0 },
            },
          },
        },
      },
    }),
  ).toBeUndefined();
});

const bundledCli = BUNDLED_MANAGED_RUNTIME_CATALOG.providers.antigravity!;
const withCli = (
  version: string,
  url: (url: string) => string = (value) =>
    value.replace(/antigravity-cli\/[^/]+\//u, `antigravity-cli/${version}-5302690847260672/`),
): ManagedRuntimeCatalogData => ({
  ...BUNDLED_MANAGED_RUNTIME_CATALOG,
  providers: {
    ...BUNDLED_MANAGED_RUNTIME_CATALOG.providers,
    antigravity: {
      ...bundledCli,
      version,
      artifacts: Object.fromEntries(
        Object.entries(bundledCli.artifacts).map(([key, artifact]) => [
          key,
          { ...artifact, url: url(artifact.url) },
        ]),
      ),
    },
  },
});

const cliTargets = [...targets, ["darwin", "x64"]] as const;

it("makes the catalog's ACP-capable agy CLI the managed default on every ACP target", () => {
  const served = withCli("1.5.14");
  for (const [platform, arch] of cliTargets) {
    const key = platform === "linux" ? `${platform}-${arch}-glibc` : `${platform}-${arch}`;
    const artifact = served.providers.antigravity!.artifacts[key]!;
    const selected = selectAntigravityManagedRelease(served, platform, arch, false);
    expect(selected).toEqual({
      version: "1.5.14",
      url: artifact.url,
      sha512: artifact.checksum.digest,
      archiveBytes: artifact.size,
      executable: { name: platform === "win32" ? "agy.exe" : "antigravity" },
      format: platform === "win32" ? "executable" : "tar.gz",
    });
  }
});

it("prefers the bundled CLI when the feed is stale or invalid, keeping the pair only for missing targets", () => {
  const paired = (platform: NodeJS.Platform, arch: string) =>
    resolveAntigravityAcpCatalogAsset(BUNDLED_MANAGED_RUNTIME_CATALOG, platform, arch);
  // Offline, the bundled CLI is the default; the bundled catalog lacks musl.
  for (const [platform, arch] of cliTargets) {
    const cli = resolveAntigravityCliCatalogAsset(BUNDLED_MANAGED_RUNTIME_CATALOG, platform, arch);
    expect(cli).toBeDefined();
    expect(
      selectAntigravityManagedRelease(BUNDLED_MANAGED_RUNTIME_CATALOG, platform, arch, false),
    ).toEqual(cli);
  }
  expect(
    selectAntigravityManagedRelease(BUNDLED_MANAGED_RUNTIME_CATALOG, "linux", "x64", true),
  ).toEqual(paired("linux", "x64"));
  expect(selectAntigravityManagedRelease(withCli("1.5.11"), "linux", "x64", false)).toEqual(
    resolveAntigravityCliCatalogAsset(BUNDLED_MANAGED_RUNTIME_CATALOG, "linux", "x64"),
  );
  // A glibc CLI must never be offered on musl.
  expect(selectAntigravityManagedRelease(withCli("1.5.14"), "linux", "x64", true)).toEqual(
    paired("linux", "x64"),
  );
  expect(
    selectAntigravityManagedRelease(
      withCli("1.5.14", (url) => url.replace("storage.googleapis.com", "example.com")),
      "linux",
      "x64",
      false,
    ),
  ).toEqual(resolveAntigravityCliCatalogAsset(BUNDLED_MANAGED_RUNTIME_CATALOG, "linux", "x64"));
});

it.each(["x64", "arm64"])("resolves only the matching qualified musl CLI on Linux %s", (arch) => {
  const catalog = withCli("1.5.30");
  const cli = catalog.providers.antigravity!;
  const glibc = cli.artifacts["linux-" + arch + "-glibc"]!;
  const musl = {
    ...glibc,
    artifactName: "cli_linux_" + arch + "_musl.tar.gz",
    url: glibc.url.replace("/cli_linux", "-musl/cli_linux").replace(".tar.gz", "_musl.tar.gz"),
  };
  const withMusl = {
    ...catalog,
    providers: {
      ...catalog.providers,
      antigravity: { ...cli, artifacts: { ...cli.artifacts, ["linux-" + arch + "-musl"]: musl } },
    },
  };
  expect(selectAntigravityManagedRelease(withMusl, "linux", arch, true)?.url).toBe(musl.url);
  expect(selectAntigravityManagedRelease(withMusl, "linux", arch, false)?.url).toBe(glibc.url);
  expect(resolveAntigravityCliCatalogAsset(catalog, "linux", arch, true)).toBeUndefined();
});
