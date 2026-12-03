import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  compareManagedRuntimeVersions,
  MANAGED_RUNTIME_POLICY,
  managedRuntimeArtifactReceipt,
  resolveReviewedAntigravityArtifact,
  resolveReviewedClaudeArtifact,
  resolveReviewedCodexArtifact,
  resolveReviewedCursorArtifact,
  resolveReviewedDroidArtifact,
  resolveReviewedGrokArtifact,
  resolveReviewedOmpArtifact,
  resolveReviewedPiArtifact,
  managedRuntimeTargetKey,
  resolveScientAgentArtifactPolicy,
  SCIENT_AGENT_TARGETS,
  resolveMuseArtifactPolicy,
  type ManagedRuntimeArtifact,
  type ManagedRuntimeProvider,
  type ManagedRuntimeTarget,
} from "@scientfactory/provider-runtime";
import { MUSE_SUPPORTED_TARGETS as MUSE_TARGETS } from "@scientfactory/provider-runtime/testing";

import { assert, describe, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  BUNDLED_MANAGED_RUNTIME_CATALOG,
  makeWithOptions,
  mergeManagedRuntimeCatalogs,
  resolveManagedRuntimeCatalogArtifact,
  resolveManagedRuntimeCatalogCandidate,
  resolveManagedRuntimeRepairArtifact,
  resolveFetchedManagedRuntimeCatalog,
  changedManagedRuntimeProviders,
  decodeBoundedCatalogJson,
  UNCHECKED_CATALOG_FRESHNESS,
  type ManagedRuntimeCatalogData,
} from "./ManagedRuntimeCatalog.ts";

const targets: ReadonlyArray<ManagedRuntimeTarget> = [
  { platform: "darwin", arch: "arm64" },
  { platform: "darwin", arch: "x64" },
  { platform: "linux", arch: "arm64", libc: "glibc" },
  { platform: "linux", arch: "arm64", libc: "musl" },
  { platform: "linux", arch: "x64", libc: "glibc" },
  { platform: "linux", arch: "x64", libc: "musl" },
  { platform: "win32", arch: "arm64" },
  { platform: "win32", arch: "x64" },
];

const policies: ReadonlyArray<{
  readonly provider: ManagedRuntimeProvider;
  readonly resolve: (target: ManagedRuntimeTarget) => ManagedRuntimeArtifact | undefined;
}> = [
  { provider: "codex", resolve: resolveReviewedCodexArtifact },
  { provider: "claudeAgent", resolve: resolveReviewedClaudeArtifact },
  { provider: "antigravity", resolve: resolveReviewedAntigravityArtifact },
  { provider: "cursor", resolve: resolveReviewedCursorArtifact },
  { provider: "droid", resolve: resolveReviewedDroidArtifact },
  { provider: "grok", resolve: resolveReviewedGrokArtifact },
  { provider: "pi", resolve: resolveReviewedPiArtifact },
  { provider: "omp", resolve: resolveReviewedOmpArtifact },
];

function nextPatch(version: string): string {
  const match = /^(.*\.)([0-9]+)$/u.exec(version);
  if (!match) throw new Error(`Test version '${version}' has no numeric patch component.`);
  return `${match[1]}${Number(match[2]) + 1}`;
}

const bundledCodexVersion = BUNDLED_MANAGED_RUNTIME_CATALOG.providers.codex?.version;
if (!bundledCodexVersion) throw new Error("Bundled Codex catalog release is missing.");
const newerCodexVersion = nextPatch(bundledCodexVersion);

const remoteCatalog = (version = newerCodexVersion): ManagedRuntimeCatalogData => ({
  schemaVersion: 1,
  providers: {
    codex: {
      contractRevision: MANAGED_RUNTIME_POLICY.codex.revision,
      channel: "stable",
      version,
      artifacts: {
        ...BUNDLED_MANAGED_RUNTIME_CATALOG.providers.codex?.artifacts,
        "darwin-arm64": {
          artifactName: `codex-${version}-darwin-arm64.tar.gz`,
          url: `https://github.com/openai/codex/releases/download/rust-v${version}/codex-${version}-darwin-arm64.tar.gz`,
          checksum: { algorithm: "sha256", digest: "a".repeat(64) },
          size: 123_456,
        },
      },
    },
  },
});

/** A Scient Agent release as discovery records it: one binary for every target. */
const scientCatalog = (
  version: string,
  digest = "a".repeat(64),
  compressed?: unknown,
): ManagedRuntimeCatalogData => ({
  schemaVersion: 1,
  providers: {
    scient: {
      contractRevision: MANAGED_RUNTIME_POLICY.scient.revision,
      channel: "stable",
      version,
      artifacts: Object.fromEntries(
        SCIENT_AGENT_TARGETS.map((target) => {
          const { artifactName } = resolveScientAgentArtifactPolicy(target)!;
          return [
            managedRuntimeTargetKey(target),
            {
              artifactName,
              url: `https://github.com/ScientFactory/scient-agent/releases/download/v${version}/${artifactName}`,
              checksum: { algorithm: "sha256" as const, digest },
              size: 123_456,
              ...(compressed === undefined ? {} : { compressed }),
            },
          ];
        }),
      ),
    },
  },
});

const httpClientLayer = (handler: (request: HttpClientRequest.HttpClientRequest) => Response) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, handler(request))),
    ),
  );

const serviceLayers = (input: {
  readonly prefix: string;
  readonly response: (request: HttpClientRequest.HttpClientRequest) => Response;
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
}) =>
  ServerConfig.layerTest(process.cwd(), { prefix: input.prefix }).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(ServerSettings.layerTest(input.settings ?? {})),
    Layer.provideMerge(httpClientLayer(input.response)),
  );

describe("Cursor qualified replacement delivery", () => {
  const target = { platform: "darwin", arch: "arm64" } as const;
  const policy = resolveReviewedCursorArtifact(target)!;
  const a = BUNDLED_MANAGED_RUNTIME_CATALOG.providers.cursor!.version;
  const date = a.split("-")[0]!;
  const b = `${date}-1111111`;
  const c = `${date}-2222222`;
  const catalog = (
    version: string,
    supersedes?: ReadonlyArray<string>,
  ): ManagedRuntimeCatalogData => ({
    schemaVersion: 1,
    providers: {
      cursor: {
        ...BUNDLED_MANAGED_RUNTIME_CATALOG.providers.cursor!,
        version,
        ...(supersedes ? { supersedes } : {}),
        artifacts: Object.fromEntries(
          Object.entries(BUNDLED_MANAGED_RUNTIME_CATALOG.providers.cursor!.artifacts).map(
            ([key, artifact]) => [key, { ...artifact, url: artifact.url.replace(a, version) }],
          ),
        ),
      },
    },
  });
  const resolve = (data: ManagedRuntimeCatalogData) =>
    resolveManagedRuntimeCatalogCandidate({
      catalog: data,
      bundledArtifact: policy,
      contractRevision: MANAGED_RUNTIME_POLICY.cursor.revision,
    })!;

  it("delivers skips, preserves a known successor, and repairs legacy receipts conservatively", () => {
    const first = catalog(b, [a]);
    const next = catalog(c, [a, b]);
    const artifact = resolve(first);
    assert.deepStrictEqual(artifact.supersedes, [a]);
    assert.strictEqual(resolve(next).version, c);
    const current = resolveFetchedManagedRuntimeCatalog(next);
    assert.strictEqual(
      resolveFetchedManagedRuntimeCatalog(first, current).providers.cursor?.version,
      c,
    );
    assert.strictEqual(
      resolveManagedRuntimeRepairArtifact({
        bundledArtifact: policy,
        candidateArtifact: resolve(first),
        activeArtifact: managedRuntimeArtifactReceipt(resolve(next)),
      })?.version,
      c,
    );
    // Pre-metadata receipts cannot prove same-day order. Repair their pinned bytes.
    const { supersedes: _lineage, ...legacy } = managedRuntimeArtifactReceipt(resolve(next));
    assert.strictEqual(
      resolveManagedRuntimeRepairArtifact({
        bundledArtifact: policy,
        candidateArtifact: artifact,
        activeArtifact: legacy,
      })?.version,
      c,
    );
    assert.notStrictEqual(artifact.catalogRevision, resolve(catalog(b)).catalogRevision);
  });

  it.effect("quarantines a malformed sibling without discarding valid releases", () =>
    Effect.gen(function* () {
      const good = remoteCatalog();
      const decoded = yield* decodeBoundedCatalogJson(
        JSON.stringify({
          ...good,
          providers: {
            ...good.providers,
            cursor: { ...catalog(b, [a]).providers.cursor, supersedes: [b] },
            futureFamily: { futureContract: true },
          },
        }),
      );
      assert.strictEqual(decoded.providers.codex?.version, newerCodexVersion);
      assert.isUndefined(decoded.providers.cursor);
      assert.strictEqual(resolveFetchedManagedRuntimeCatalog(decoded).providers.cursor?.version, a);
    }),
  );

  it.live(
    "persists replacement order across refresh, restart, stale fetch and offline repair",
    () => {
      let response: unknown = catalog(b, [a]);
      return Effect.gen(function* () {
        const service = yield* makeWithOptions({ startBackgroundRefresh: false });
        const first = resolve(yield* service.refreshNow);
        assert.strictEqual(first.version, b);
        response = catalog(c, [a, b]);
        const latest = resolve(yield* service.refreshNow);
        assert.deepStrictEqual(latest.supersedes, [a, b]);
        response = catalog(b, [a]);
        assert.strictEqual(resolve(yield* service.refreshNow).version, c);
        response = { schemaVersion: 999 };
        const rebooted = yield* makeWithOptions({ startBackgroundRefresh: false });
        assert.strictEqual(resolve(yield* rebooted.current).version, c);
        assert.strictEqual(resolve(yield* rebooted.refreshNow).version, c);
        assert.strictEqual(
          resolveManagedRuntimeRepairArtifact({
            bundledArtifact: policy,
            candidateArtifact: resolve(BUNDLED_MANAGED_RUNTIME_CATALOG),
            activeArtifact: managedRuntimeArtifactReceipt(latest),
          })?.version,
          c,
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          serviceLayers({
            prefix: "cursor-replacement-cache",
            response: () => Response.json(response),
          }),
        ),
      );
    },
  );
});

describe("managed runtime catalog resolution", () => {
  it("installs bundled Muse under compiled policy, updates numerically and repairs offline", () => {
    const bundled = BUNDLED_MANAGED_RUNTIME_CATALOG.providers.muse!;
    const release = (version: string): ManagedRuntimeCatalogData => ({
      schemaVersion: 1,
      providers: {
        muse: {
          ...bundled,
          version,
          artifacts: Object.fromEntries(
            Object.entries(bundled.artifacts).map(([key, artifact]) => [
              key,
              { ...artifact, url: artifact.url.replace(bundled.version, version) },
            ]),
          ),
        },
      },
    });
    const resolve = (catalog: ManagedRuntimeCatalogData, target: ManagedRuntimeTarget) =>
      resolveManagedRuntimeCatalogCandidate({
        catalog,
        bundledArtifact: undefined,
        artifactPolicy: resolveMuseArtifactPolicy(target)!,
        contractRevision: MANAGED_RUNTIME_POLICY.muse.revision,
      });
    for (const target of MUSE_TARGETS) {
      assert.strictEqual(
        resolve(BUNDLED_MANAGED_RUNTIME_CATALOG, target)?.version,
        bundled.version,
      );
    }
    const [major, minor, patch, revision] = bundled.version.split(/[.-]R?/u).map(Number);
    const newer = release(`${major}.${minor}.${patch}-R${revision! * 10}.1`);
    assert.deepStrictEqual(
      resolveFetchedManagedRuntimeCatalog(newer).providers.muse,
      newer.providers.muse,
    );
    assert.deepStrictEqual(
      resolveFetchedManagedRuntimeCatalog(release("1.4.6-R6000.1")).providers.muse,
      bundled,
    );
    const darwin = { platform: "darwin", arch: "arm64" } as const;
    const artifact = resolve(BUNDLED_MANAGED_RUNTIME_CATALOG, darwin)!;
    assert.deepStrictEqual(
      resolveManagedRuntimeRepairArtifact({
        bundledArtifact: undefined,
        artifactPolicy: resolveMuseArtifactPolicy(darwin)!,
        candidateArtifact: undefined,
        activeArtifact: managedRuntimeArtifactReceipt(artifact),
      }),
      artifact,
    );
  });
  it("admits Scient's first qualified release using compiled policy without a bundled artifact", () => {
    const policy = resolveScientAgentArtifactPolicy({ platform: "darwin", arch: "arm64" })!;
    const release = scientCatalog("0.1.0");
    const resolve = (catalog: ManagedRuntimeCatalogData) =>
      resolveManagedRuntimeCatalogCandidate({
        catalog,
        bundledArtifact: undefined,
        artifactPolicy: policy,
        contractRevision: MANAGED_RUNTIME_POLICY.scient.revision,
      });
    assert.isUndefined(BUNDLED_MANAGED_RUNTIME_CATALOG.providers.scient);
    assert.isUndefined(resolve(BUNDLED_MANAGED_RUNTIME_CATALOG));
    const fetched = resolveFetchedManagedRuntimeCatalog(release);
    assert.deepStrictEqual(fetched.providers.scient, release.providers.scient);
    assert.deepStrictEqual(fetched.providers.omp, BUNDLED_MANAGED_RUNTIME_CATALOG.providers.omp);
    assert.strictEqual(resolve(fetched)?.version, "0.1.0");
    assert.deepStrictEqual(
      mergeManagedRuntimeCatalogs(BUNDLED_MANAGED_RUNTIME_CATALOG, fetched).providers.scient,
      release.providers.scient,
    );
  });

  it.effect("reads a Scient release whose artifacts carry fields this app does not know", () =>
    Effect.gen(function* () {
      const release = scientCatalog("0.2.0").providers.scient!;
      const decoded = yield* decodeBoundedCatalogJson(
        JSON.stringify({
          schemaVersion: 1,
          providers: {
            scient: {
              ...release,
              artifacts: Object.fromEntries(
                Object.entries(release.artifacts).map(([target, artifact]) => [
                  target,
                  { ...artifact, futureTransport: { format: "future", size: 1 } },
                ]),
              ),
            },
          },
        }),
      );
      assert.strictEqual(decoded.providers.scient?.version, "0.2.0");
      assert.strictEqual(
        resolveFetchedManagedRuntimeCatalog(decoded).providers.scient?.version,
        "0.2.0",
      );
    }),
  );

  const zstdCopy = {
    format: "zstd",
    size: 54_321,
    checksum: { algorithm: "sha256", digest: "c".repeat(64) },
  } as const;

  it.each([
    { name: "a zstd copy", compressed: zstdCopy, used: true },
    { name: "a format this app does not know", compressed: { ...zstdCopy, format: "xz" } },
    { name: "a malformed copy", compressed: { ...zstdCopy, checksum: { digest: "short" } } },
    { name: "a copy that is not an object", compressed: "scient-agent-darwin-arm64.zst" },
  ])("keeps the release whose artifacts name $name", ({ compressed, used }) =>
    Effect.gen(function* () {
      const decoded = yield* decodeBoundedCatalogJson(
        JSON.stringify(scientCatalog("0.2.0", "a".repeat(64), compressed)),
      );
      const artifact = resolveManagedRuntimeCatalogArtifact({
        catalog: resolveFetchedManagedRuntimeCatalog(decoded),
        policy: resolveScientAgentArtifactPolicy({ platform: "win32", arch: "x64" })!,
        contractRevision: MANAGED_RUNTIME_POLICY.scient.revision,
      });
      assert.strictEqual(artifact?.version, "0.2.0");
      assert.deepStrictEqual(
        artifact?.compressed,
        used
          ? {
              ...zstdCopy,
              artifactName: "scient-agent-windows-x64.exe.zst",
              url: "https://github.com/ScientFactory/scient-agent/releases/download/v0.2.0/scient-agent-windows-x64.exe.zst",
              mirrorUrl:
                "https://downloads.scientfactory.com/scient-agent/v0.2.0/scient-agent-windows-x64.exe.zst",
            }
          : undefined,
      );
      // The copy is only a way to download the binary: the receipt never names it.
      assert.notProperty(managedRuntimeArtifactReceipt(artifact!), "compressed");
    }).pipe(Effect.runSync),
  );

  it("takes up a same-version republish that adds or changes compressed copies", () => {
    const plain = resolveFetchedManagedRuntimeCatalog(scientCatalog("0.2.0"));
    const withCopies = scientCatalog("0.2.0", "a".repeat(64), zstdCopy);
    const adopted = resolveFetchedManagedRuntimeCatalog(withCopies, plain);
    assert.deepStrictEqual(adopted.providers.scient, withCopies.providers.scient);
    assert.deepStrictEqual(changedManagedRuntimeProviders(plain, adopted), ["scient"]);
    const changed = scientCatalog("0.2.0", "a".repeat(64), { ...zstdCopy, size: 1 });
    assert.deepStrictEqual(
      resolveFetchedManagedRuntimeCatalog(changed, adopted).providers.scient,
      changed.providers.scient,
    );
    // A different binary under the same version is still a repack.
    assert.deepStrictEqual(
      resolveFetchedManagedRuntimeCatalog(scientCatalog("0.2.0", "b".repeat(64), zstdCopy), adopted)
        .providers.scient,
      adopted.providers.scient,
    );
  });

  it("keeps Scient's known-good release for absence, downgrade, or same-version repack", () => {
    const current = resolveFetchedManagedRuntimeCatalog(scientCatalog("0.2.0"));
    for (const catalog of [
      BUNDLED_MANAGED_RUNTIME_CATALOG,
      scientCatalog("0.1.0"),
      scientCatalog("0.2.0", "b".repeat(64)),
    ]) {
      assert.deepStrictEqual(
        resolveFetchedManagedRuntimeCatalog(catalog, current).providers.scient,
        current.providers.scient,
      );
      assert.deepStrictEqual(
        mergeManagedRuntimeCatalogs(current, catalog).providers.scient,
        current.providers.scient,
      );
    }
    assert.strictEqual(
      resolveFetchedManagedRuntimeCatalog(scientCatalog("0.3.0"), current).providers.scient
        ?.version,
      "0.3.0",
    );
  });

  it("rejects unqualified Scient policy, target, version, and asset identities", () => {
    const valid = scientCatalog("0.1.0").providers.scient!;
    const artifact = valid.artifacts["darwin-arm64"]!;
    const invalid = [
      { ...valid, contractRevision: 999 },
      scientCatalog("0.0.9").providers.scient!,
      scientCatalog("0.1.0-beta.1").providers.scient!,
      { ...valid, artifacts: { "darwin-x64": artifact } },
      // A release that misses a target, or carries one the policy does not name.
      { ...valid, artifacts: { "darwin-arm64": artifact } },
      { ...valid, artifacts: { ...valid.artifacts, "linux-x64-musl": artifact } },
      ...[
        { ...artifact, artifactName: "omp-darwin-arm64" },
        { ...artifact, checksum: { algorithm: "sha256" as const, digest: "a" } },
        { ...artifact, url: artifact.url.replace("/v0.1.0/", "/v0.9.0/") },
        {
          ...artifact,
          url: artifact.url.replace("ScientFactory/scient-agent", "can1357/oh-my-pi"),
        },
      ].map((entry) => ({ ...valid, artifacts: { ...valid.artifacts, "darwin-arm64": entry } })),
    ];
    for (const release of invalid) {
      const catalog = { schemaVersion: 1 as const, providers: { scient: release } };
      assert.isUndefined(resolveFetchedManagedRuntimeCatalog(catalog).providers.scient);
      assert.isUndefined(
        mergeManagedRuntimeCatalogs(BUNDLED_MANAGED_RUNTIME_CATALOG, catalog).providers.scient,
      );
    }
  });

  it("repairs Scient from its durable receipt when the catalog is unavailable", () => {
    const policy = resolveScientAgentArtifactPolicy({ platform: "darwin", arch: "arm64" })!;
    const artifact = resolveManagedRuntimeCatalogArtifact({
      catalog: scientCatalog("0.2.0"),
      policy,
      contractRevision: 1,
    })!;
    const input = {
      bundledArtifact: undefined,
      artifactPolicy: policy,
      candidateArtifact: undefined,
      activeArtifact: managedRuntimeArtifactReceipt(artifact),
    };
    assert.deepStrictEqual(resolveManagedRuntimeRepairArtifact(input), artifact);
    assert.isUndefined(
      resolveManagedRuntimeRepairArtifact({
        ...input,
        activeArtifact: { ...input.activeArtifact, provider: "omp" },
      }),
    );
  });

  it.each([
    { version: "0.162.1", expectsZsh: true },
    { version: "0.163.0", expectsZsh: false },
  ])("applies Codex $version package policy to a qualified feed", ({ version, expectsZsh }) => {
    const bundled = BUNDLED_MANAGED_RUNTIME_CATALOG;
    const codex = bundled.providers.codex!;
    const catalog = {
      ...bundled,
      providers: { ...bundled.providers, codex: { ...codex, version } },
    };
    const artifact = resolveManagedRuntimeCatalogArtifact({
      catalog,
      policy: resolveReviewedCodexArtifact({ platform: "darwin", arch: "arm64" })!,
      contractRevision: MANAGED_RUNTIME_POLICY.codex.revision,
    });
    assert.isDefined(artifact);
    assert.strictEqual(
      artifact.auxiliaryExecutablePaths?.includes("codex-resources/zsh/bin/zsh"),
      expectsZsh,
    );
    assert.strictEqual(
      artifact.auxiliaryExecutablePaths?.includes("bin/codex-code-mode-host"),
      true,
    );
    assert.strictEqual(artifact.auxiliaryExecutablePaths?.includes("codex-path/rg"), true);
  });

  it("keeps contract 1 Muse clients on what they can download and offers contract 2 more", () => {
    const bundled = BUNDLED_MANAGED_RUNTIME_CATALOG;
    const muse = bundled.providers.muse!;
    const version = nextPatch(muse.version);
    const sized = (bytes: number): ManagedRuntimeCatalogData => {
      return {
        schemaVersion: 1,
        providers: {
          ...bundled.providers,
          muse: {
            ...muse,
            version,
            artifacts: Object.fromEntries(
              Object.entries(muse.artifacts).map(([key, artifact]) => [
                key,
                {
                  ...artifact,
                  url: artifact.url.replace(muse.version, version),
                  ...(key === "win32-x64" ? { size: bytes } : {}),
                },
              ]),
            ),
          },
        },
      };
    };
    const feed = sized(578 * 1024 * 1024);
    const contractOneClient = {
      ...bundled,
      providers: { ...bundled.providers, muse: { ...muse, contractRevision: 1 } },
    };
    assert.deepStrictEqual(
      mergeManagedRuntimeCatalogs(contractOneClient, feed).providers.muse,
      contractOneClient.providers.muse,
    );
    const policy = resolveMuseArtifactPolicy({ platform: "win32", arch: "x64" })!;
    assert.isUndefined(
      resolveManagedRuntimeCatalogArtifact({ catalog: feed, policy, contractRevision: 1 }),
    );
    assert.strictEqual(
      resolveManagedRuntimeCatalogArtifact({ catalog: feed, policy, contractRevision: 2 })?.size,
      578 * 1024 * 1024,
    );
    assert.isUndefined(
      resolveManagedRuntimeCatalogArtifact({
        catalog: sized(1024 * 1024 * 1024 + 1),
        policy,
        contractRevision: 2,
      }),
    );
    assert.deepStrictEqual(MANAGED_RUNTIME_POLICY.muse, { revision: 2, historicalRevisions: [1] });
    // Repair reads what is installed in full, but only offers what this build can download.
    const installed = resolveManagedRuntimeCatalogArtifact({
      catalog: feed,
      policy,
      contractRevision: 2,
    })!;
    const bundledArtifact = resolveManagedRuntimeCatalogArtifact({
      catalog: bundled,
      policy,
      contractRevision: 2,
    })!;
    const repair = (size: number) =>
      resolveManagedRuntimeRepairArtifact({
        bundledArtifact,
        artifactPolicy: policy,
        candidateArtifact: bundledArtifact,
        activeArtifact: { ...managedRuntimeArtifactReceipt(installed), size },
      });
    assert.strictEqual(repair(578 * 1024 * 1024)?.version, version);
    // Too large to fetch again, and nothing as new on offer: no repair, rather than a downgrade.
    assert.isUndefined(repair(1024 * 1024 * 1024 + 1));
  });

  it("protects revision 1 through 4 clients while accepting the new Codex contract", () => {
    const bundled = BUNDLED_MANAGED_RUNTIME_CATALOG;
    const codex = bundled.providers.codex!;
    const claude = bundled.providers.claudeAgent!;
    const oldClient = {
      ...bundled,
      providers: { ...bundled.providers, codex: { ...codex, contractRevision: 1 } },
    };
    const revisionTwoClient = {
      ...bundled,
      providers: { ...bundled.providers, codex: { ...codex, contractRevision: 2 } },
    };
    const revisionThreeClient = {
      ...bundled,
      providers: { ...bundled.providers, codex: { ...codex, contractRevision: 3 } },
    };
    const revisionFourClient = {
      ...bundled,
      providers: { ...bundled.providers, codex: { ...codex, contractRevision: 4 } },
    };
    const feed = {
      ...bundled,
      providers: {
        ...bundled.providers,
        codex: { ...codex, version: newerCodexVersion },
        claudeAgent: { ...claude, version: nextPatch(claude.version) },
      },
    };
    const oldResult = mergeManagedRuntimeCatalogs(oldClient, feed);
    assert.deepStrictEqual(oldResult.providers.codex, oldClient.providers.codex);
    assert.deepStrictEqual(
      mergeManagedRuntimeCatalogs(revisionTwoClient, feed).providers.codex,
      revisionTwoClient.providers.codex,
    );
    assert.deepStrictEqual(
      mergeManagedRuntimeCatalogs(revisionThreeClient, feed).providers.codex,
      revisionThreeClient.providers.codex,
    );
    assert.deepStrictEqual(
      mergeManagedRuntimeCatalogs(revisionFourClient, feed).providers.codex,
      revisionFourClient.providers.codex,
    );
    assert.strictEqual(oldResult.providers.claudeAgent?.version, nextPatch(claude.version));
    assert.strictEqual(
      resolveFetchedManagedRuntimeCatalog(feed).providers.codex?.version,
      newerCodexVersion,
    );
    assert.deepStrictEqual(resolveFetchedManagedRuntimeCatalog(oldClient).providers.codex, codex);
    assert.deepStrictEqual(mergeManagedRuntimeCatalogs(bundled, oldClient).providers.codex, codex);

    const policy = resolveReviewedCodexArtifact({ platform: "darwin", arch: "arm64" })!;
    assert.isUndefined(
      resolveManagedRuntimeCatalogArtifact({ catalog: feed, policy, contractRevision: 1 }),
    );
    assert.deepStrictEqual(
      resolveManagedRuntimeCatalogArtifact({ catalog: feed, policy, contractRevision: 5 })
        ?.extractionLimits,
      { maxEntries: 128, maxExpandedBytes: 768 * 1024 * 1024 },
    );
    const windowsPolicy = resolveReviewedCodexArtifact({ platform: "win32", arch: "x64" })!;
    assert.deepStrictEqual(
      resolveManagedRuntimeCatalogArtifact({
        catalog: feed,
        policy: windowsPolicy,
        contractRevision: 5,
      })?.extractionLimits,
      { maxEntries: 128, maxExpandedBytes: 768 * 1024 * 1024 },
    );
    assert.isUndefined(
      resolveManagedRuntimeCatalogArtifact({ catalog: feed, policy, contractRevision: 2 }),
    );
    assert.isUndefined(
      resolveManagedRuntimeCatalogArtifact({ catalog: feed, policy, contractRevision: 3 }),
    );
    assert.isUndefined(
      resolveManagedRuntimeCatalogArtifact({ catalog: feed, policy, contractRevision: 4 }),
    );
    assert.deepStrictEqual(MANAGED_RUNTIME_POLICY.codex.historicalRevisions, [1, 2, 3, 4]);
  });

  it("never lets an older cache outrank a newer bundled provider release", () => {
    const bundled = BUNDLED_MANAGED_RUNTIME_CATALOG;
    const codex = bundled.providers.codex;
    const claude = bundled.providers.claudeAgent;
    assert.isDefined(codex);
    assert.isDefined(claude);
    const merged = mergeManagedRuntimeCatalogs(bundled, {
      schemaVersion: 1,
      providers: {
        codex: { ...codex, version: "0.0.1" },
        claudeAgent: { ...claude, version: nextPatch(claude.version) },
      },
    });
    assert.strictEqual(merged.providers.codex?.version, codex.version);
    assert.strictEqual(merged.providers.claudeAgent?.version, nextPatch(claude.version));
    assert.isDefined(merged.providers.antigravity);
  });

  it("ignores same-version repacks and contract drift", () => {
    const bundled = BUNDLED_MANAGED_RUNTIME_CATALOG;
    const codex = bundled.providers.codex;
    assert.isDefined(codex);
    const darwin = codex.artifacts["darwin-arm64"];
    assert.isDefined(darwin);
    const repacked = mergeManagedRuntimeCatalogs(bundled, {
      schemaVersion: 1,
      providers: {
        codex: {
          ...codex,
          artifacts: {
            ...codex.artifacts,
            "darwin-arm64": {
              ...darwin,
              checksum: { algorithm: "sha256", digest: "e".repeat(64) },
            },
          },
        },
      },
    });
    assert.deepStrictEqual(repacked.providers.codex, codex);
    const contractDrift = mergeManagedRuntimeCatalogs(bundled, {
      schemaVersion: 1,
      providers: { codex: { ...codex, contractRevision: 999, version: newerCodexVersion } },
    });
    assert.deepStrictEqual(contractDrift.providers.codex, codex);
  });

  it("lets the authoritative catalog withdraw a cached release without undercutting the app bundle", () => {
    const bundled = BUNDLED_MANAGED_RUNTIME_CATALOG;
    const codex = bundled.providers.codex;
    assert.isDefined(codex);
    const fetched = resolveFetchedManagedRuntimeCatalog(remoteCatalog(), bundled);
    assert.strictEqual(fetched.providers.codex?.version, newerCodexVersion);

    const withdrawn = resolveFetchedManagedRuntimeCatalog(
      { schemaVersion: 1, providers: { codex } },
      fetched,
    );
    assert.strictEqual(withdrawn.providers.codex?.version, codex.version);
    assert.isDefined(withdrawn.providers.claudeAgent);

    const undercut = resolveFetchedManagedRuntimeCatalog(
      { schemaVersion: 1, providers: { codex: { ...codex, version: "0.0.1" } } },
      fetched,
    );
    assert.strictEqual(undercut.providers.codex?.version, newerCodexVersion);
  });

  it("retains the current release for same-version repacks and missing entries", () => {
    const current = remoteCatalog();
    const codex = current.providers.codex;
    assert.isDefined(codex);
    const darwin = codex.artifacts["darwin-arm64"];
    assert.isDefined(darwin);
    const repacked = resolveFetchedManagedRuntimeCatalog(
      {
        schemaVersion: 1,
        providers: {
          codex: {
            ...codex,
            artifacts: {
              ...codex.artifacts,
              "darwin-arm64": {
                ...darwin,
                checksum: { ...darwin.checksum, digest: "f".repeat(64) },
              },
            },
          },
        },
      },
      current,
    );
    assert.deepStrictEqual(repacked.providers.codex, codex);
    assert.deepStrictEqual(
      resolveFetchedManagedRuntimeCatalog({ schemaVersion: 1, providers: {} }, current).providers
        .codex,
      codex,
    );
  });

  it("accepts a same-version republish that only adds targets", () => {
    const full = remoteCatalog();
    const codex = full.providers.codex;
    assert.isDefined(codex);
    const darwin = codex.artifacts["darwin-arm64"];
    assert.isDefined(darwin);
    const sparse = { ...codex, artifacts: { "darwin-arm64": darwin } };
    const cached = { schemaVersion: 1 as const, providers: { ...full.providers, codex: sparse } };

    assert.deepStrictEqual(
      resolveFetchedManagedRuntimeCatalog(full, cached).providers.codex,
      codex,
    );
    // The expansion is announced so runtime actions are reconciled.
    assert.deepStrictEqual(
      changedManagedRuntimeProviders(cached, resolveFetchedManagedRuntimeCatalog(full, cached)),
      ["codex"],
    );
    assert.deepStrictEqual(changedManagedRuntimeProviders(full, full), []);
    // Dropping a target the cached release lists is not an extension.
    assert.deepStrictEqual(
      resolveFetchedManagedRuntimeCatalog(cached, full).providers.codex,
      codex,
    );
  });

  it("keeps release facts synchronized with every bundled provider target", () => {
    for (const { provider, resolve } of policies) {
      for (const target of targets) {
        const policy = resolve(target);
        if (!policy) continue;
        const resolved = resolveManagedRuntimeCatalogArtifact({
          catalog: BUNDLED_MANAGED_RUNTIME_CATALOG,
          policy,
          contractRevision: MANAGED_RUNTIME_POLICY[provider].revision,
        });
        assert.isDefined(resolved, `${provider} ${JSON.stringify(target)}`);
        assert.strictEqual(
          resolved.version,
          BUNDLED_MANAGED_RUNTIME_CATALOG.providers[provider]?.version,
        );
        assert.strictEqual(resolved.executablePath, policy.executablePath);
        // Companions the vendor retired before the bundled release are not required.
        const retired = new Set(
          policy.auxiliaryExecutableRules
            ?.filter(
              ({ maximumVersionExclusive }) =>
                maximumVersionExclusive !== undefined &&
                compareManagedRuntimeVersions({
                  provider,
                  current: maximumVersionExclusive,
                  candidate: resolved.version,
                }) !== "older",
            )
            .map(({ path }) => path),
        );
        assert.deepStrictEqual(
          resolved.auxiliaryExecutablePaths,
          policy.auxiliaryExecutablePaths?.filter((path) => !retired.has(path)),
        );
        assert.deepStrictEqual(resolved.smokeArgs, policy.smokeArgs);
        assert.deepStrictEqual(resolved.allowedHosts, policy.allowedHosts);
      }
    }
  });

  it("selects only strictly newer catalog releases for every provider policy", () => {
    const policy = resolveReviewedClaudeArtifact({ platform: "darwin", arch: "arm64" });
    assert.isDefined(policy);
    const current = BUNDLED_MANAGED_RUNTIME_CATALOG.providers.claudeAgent;
    assert.isDefined(current);
    const release = current.artifacts["darwin-arm64"];
    assert.isDefined(release);
    const newerVersion = nextPatch(current.version);
    const candidate = resolveManagedRuntimeCatalogCandidate({
      bundledArtifact: policy,
      contractRevision: 1,
      catalog: {
        schemaVersion: 1,
        providers: {
          claudeAgent: {
            ...current,
            version: newerVersion,
            artifacts: {
              ...current.artifacts,
              "darwin-arm64": {
                ...release,
                artifactName: `claude-${newerVersion}-darwin-arm64`,
                url: `https://downloads.claude.ai/claude-code-releases/${newerVersion}/darwin-arm64/claude`,
                checksum: { algorithm: "sha256", digest: "c".repeat(64) },
              },
            },
          },
        },
      },
    });
    assert.strictEqual(candidate?.version, newerVersion);

    const sameVersionRepack = resolveManagedRuntimeCatalogCandidate({
      bundledArtifact: policy,
      contractRevision: 1,
      catalog: {
        schemaVersion: 1,
        providers: {
          claudeAgent: {
            ...current,
            version: policy.version,
            artifacts: {
              ...current.artifacts,
              "darwin-arm64": {
                ...release,
                checksum: { algorithm: "sha256", digest: "d".repeat(64) },
              },
            },
          },
        },
      },
    });
    assert.strictEqual(sameVersionRepack, policy);
  });

  it("updates release facts without widening app-owned execution policy", () => {
    const policy = resolveReviewedCodexArtifact({ platform: "darwin", arch: "arm64" });
    assert.isDefined(policy);
    const resolved = resolveManagedRuntimeCatalogArtifact({
      catalog: remoteCatalog(),
      policy,
      contractRevision: MANAGED_RUNTIME_POLICY.codex.revision,
    });
    assert.isDefined(resolved);
    assert.strictEqual(resolved.version, newerCodexVersion);
    assert.strictEqual(resolved.size, 123_456);
    assert.strictEqual(resolved.archiveFormat, policy.archiveFormat);
    assert.strictEqual(resolved.executablePath, policy.executablePath);
    assert.deepStrictEqual(resolved.smokeArgs, policy.smokeArgs);
    assert.deepStrictEqual(resolved.allowedHosts, policy.allowedHosts);
    assert.strictEqual(resolved.supportTier, policy.supportTier);
  });

  it("fails closed for stale contracts and unapproved hosts", () => {
    const policy = resolveReviewedCodexArtifact({ platform: "darwin", arch: "arm64" });
    assert.isDefined(policy);
    assert.isUndefined(
      resolveManagedRuntimeCatalogArtifact({
        catalog: remoteCatalog(),
        policy,
        contractRevision: 1,
      }),
    );
    const catalog = remoteCatalog();
    const codex = catalog.providers.codex;
    assert.isDefined(codex);
    const artifact = codex.artifacts["darwin-arm64"];
    assert.isDefined(artifact);
    assert.isUndefined(
      resolveManagedRuntimeCatalogArtifact({
        catalog: {
          ...catalog,
          providers: {
            codex: {
              ...codex,
              artifacts: {
                ...codex.artifacts,
                "darwin-arm64": { ...artifact, url: "https://example.com/codex.tar.gz" },
              },
            },
          },
        },
        policy,
        contractRevision: MANAGED_RUNTIME_POLICY.codex.revision,
      }),
    );
  });
});

describe("ManagedRuntimeCatalog service", () => {
  it.effect.each(
    (["headers", "body"] as const).map((stalledStage) => ({
      caseTitle: `aborts stalled ${stalledStage}, preserves the cache, and allows a later refresh`,
      stalledStage,
    })),
  )("$caseTitle", ({ stalledStage }) =>
    Effect.gen(function* () {
      const requested = yield* Deferred.make<void>();
      const headersReceived = yield* Deferred.make<void>();
      const requests: Array<string | undefined> = [];
      let stalledSignal: AbortSignal | undefined;
      const client = HttpClient.make((request, _url, signal) =>
        Effect.gen(function* () {
          requests.push(request.headers["if-none-match"]);
          if (requests.length !== 2) {
            return HttpClientResponse.fromWeb(
              request,
              Response.json(remoteCatalog(), { headers: { etag: '"good"' } }),
            );
          }
          stalledSignal = signal;
          yield* Deferred.succeed(requested, undefined);
          if (stalledStage === "headers") return yield* Effect.never;
          // The body gets only the time remaining after the headers arrive.
          yield* Effect.sleep(6_000);
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              signal.addEventListener(
                "abort",
                () => controller.error(new Error("Request aborted")),
                { once: true },
              );
            },
          });
          yield* Deferred.succeed(headersReceived, undefined);
          return HttpClientResponse.fromWeb(
            request,
            new Response(body, { headers: { etag: '"incomplete"' } }),
          );
        }),
      );
      const service = yield* makeWithOptions({ startBackgroundRefresh: false }).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );
      const good = yield* service.refresh;
      yield* TestClock.adjust(60 * 60_000);
      const refresh = yield* Effect.forkChild(service.refresh);
      yield* Deferred.await(requested);
      if (stalledStage === "body") {
        yield* TestClock.adjust(6_000);
        yield* Deferred.await(headersReceived);
        yield* TestClock.adjust(4_000);
      } else {
        yield* TestClock.adjust(10_000);
      }
      assert.deepStrictEqual(yield* Fiber.join(refresh), good);
      assert.isTrue(stalledSignal?.aborted);
      assert.deepStrictEqual(yield* service.current, good);
      // The failed response must not poison the ETag or start a success TTL.
      assert.deepStrictEqual(yield* service.refresh, good);
      assert.strictEqual(requests.length, 2);
      yield* TestClock.adjust(5 * 60_000);
      assert.deepStrictEqual(yield* service.refresh, good);
      assert.deepStrictEqual(requests, [undefined, '"good"', '"good"']);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: `managed-runtime-catalog-stalled-${stalledStage}-test`,
          response: () => Response.json(remoteCatalog()),
        }),
      ),
    ),
  );

  it.live("prefers a valid remote catalog and restores it from the atomic disk cache", () =>
    Effect.gen(function* () {
      let fetchCount = 0;
      const service = yield* makeWithOptions({ startBackgroundRefresh: false }).pipe(
        Effect.provide(
          httpClientLayer(() => {
            fetchCount += 1;
            return Response.json(remoteCatalog());
          }),
        ),
      );
      const refreshed = yield* service.refresh;
      assert.strictEqual(refreshed.providers.codex?.version, newerCodexVersion);
      assert.strictEqual(fetchCount, 1);

      const rebooted = yield* makeWithOptions({ startBackgroundRefresh: false }).pipe(
        Effect.provide(
          httpClientLayer(() => {
            fetchCount += 1;
            return Response.json({ schemaVersion: 999 });
          }),
        ),
      );
      assert.strictEqual((yield* rebooted.current).providers.codex?.version, newerCodexVersion);
      assert.strictEqual(fetchCount, 1);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "managed-runtime-catalog-fetch-test",
          response: () => Response.json(remoteCatalog()),
        }),
      ),
    ),
  );

  it.live("lets an explicit refresh bypass the automatic success and retry windows", () =>
    Effect.gen(function* () {
      let fetchCount = 0;
      let responseVersion = newerCodexVersion;
      const requestEtags: Array<string | undefined> = [];
      const service = yield* makeWithOptions({ startBackgroundRefresh: false }).pipe(
        Effect.provide(
          httpClientLayer((request) => {
            fetchCount += 1;
            requestEtags.push(request.headers["if-none-match"]);
            return Response.json(remoteCatalog(responseVersion), {
              headers: { etag: `"catalog-${fetchCount}"` },
            });
          }),
        ),
      );

      assert.strictEqual((yield* service.refresh).providers.codex?.version, newerCodexVersion);
      responseVersion = nextPatch(newerCodexVersion);

      // Ordinary refresh remains inside the existing hourly TTL.
      assert.strictEqual((yield* service.refresh).providers.codex?.version, newerCodexVersion);
      assert.strictEqual(fetchCount, 1);

      // A user-requested refresh revalidates immediately with the existing
      // ETag, bounded response, validation, and atomic-cache path.
      assert.strictEqual((yield* service.refreshNow).providers.codex?.version, responseVersion);
      assert.strictEqual(fetchCount, 2);
      assert.deepStrictEqual(requestEtags, [undefined, '"catalog-1"']);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "managed-runtime-catalog-forced-refresh-test",
          response: () => Response.json(remoteCatalog()),
        }),
      ),
    ),
  );

  it.live("reports when the list was last checked and why the latest check failed", () =>
    Effect.gen(function* () {
      const responses = [
        () => new Response(null, { status: 503 }),
        () => Response.json(remoteCatalog()),
        () => new Response(null, { status: 503 }),
      ];
      const service = yield* makeWithOptions({ startBackgroundRefresh: false }).pipe(
        Effect.provide(httpClientLayer(() => responses.shift()!())),
      );
      assert.deepStrictEqual(yield* service.freshness, UNCHECKED_CATALOG_FRESHNESS);

      yield* service.refreshNow;
      const failedFirst = yield* service.freshness;
      assert.strictEqual(failedFirst.checkedAt, null);
      assert.strictEqual(failedFirst.failure?.message, "The release list answered with HTTP 503.");

      yield* service.refreshNow;
      const checked = yield* service.freshness;
      assert.notStrictEqual(checked.checkedAt, null);
      assert.strictEqual(checked.failure, null);

      // A failed check keeps the last good list and when it was checked.
      const kept = yield* service.refreshNow;
      assert.strictEqual(kept.providers.codex?.version, newerCodexVersion);
      const failedLater = yield* service.freshness;
      assert.strictEqual(failedLater.checkedAt, checked.checkedAt);
      assert.strictEqual(failedLater.failure?.message, "The release list answered with HTTP 503.");

      // The disk cache carries the last good check across a restart.
      const rebooted = yield* makeWithOptions({ startBackgroundRefresh: false });
      assert.deepStrictEqual(yield* rebooted.freshness, {
        checkedAt: checked.checkedAt,
        failure: null,
        checksDisabled: false,
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "managed-runtime-catalog-freshness-test",
          response: () => Response.json(remoteCatalog()),
        }),
      ),
    ),
  );

  it.live("keeps the bundled catalog when remote data is malformed", () =>
    Effect.gen(function* () {
      const service = yield* makeWithOptions({ startBackgroundRefresh: false });
      assert.deepStrictEqual(yield* service.refresh, BUNDLED_MANAGED_RUNTIME_CATALOG);
      assert.deepStrictEqual(yield* service.refreshNow, BUNDLED_MANAGED_RUNTIME_CATALOG);
      assert.strictEqual(
        (yield* service.freshness).failure?.message,
        "Scient could not read the release list.",
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "managed-runtime-catalog-malformed-test",
          response: () => Response.json({ schemaVersion: 999, providers: {} }),
        }),
      ),
    ),
  );

  it.live("does not fetch when provider update checks are disabled", () =>
    Effect.gen(function* () {
      let fetchCount = 0;
      const service = yield* makeWithOptions({ startBackgroundRefresh: false }).pipe(
        Effect.provide(
          httpClientLayer(() => {
            fetchCount += 1;
            return Response.json(remoteCatalog());
          }),
        ),
      );
      assert.deepStrictEqual(yield* service.refresh, BUNDLED_MANAGED_RUNTIME_CATALOG);
      assert.deepStrictEqual(yield* service.refreshNow, BUNDLED_MANAGED_RUNTIME_CATALOG);
      assert.strictEqual(fetchCount, 0);
      assert.deepStrictEqual(yield* service.freshness, {
        ...UNCHECKED_CATALOG_FRESHNESS,
        checksDisabled: true,
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "managed-runtime-catalog-optout-test",
          response: () => Response.json(remoteCatalog()),
          settings: { enableProviderUpdateChecks: false },
        }),
      ),
    ),
  );

  it.live("discovers Scient from an unchanged feed after loading an older filtered cache", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const cachePath = path.join(config.stateDir, "managed-runtime-catalog-cache.json");
      const validator = '"unchanged-full-feed"';
      yield* fs.writeFileString(
        cachePath,
        JSON.stringify({
          fetchedAtMs: yield* Clock.currentTimeMillis,
          etag: validator,
          catalog: BUNDLED_MANAGED_RUNTIME_CATALOG,
        }),
      );
      const requests: Array<string | undefined> = [];
      const service = yield* makeWithOptions({ startBackgroundRefresh: false }).pipe(
        Effect.provide(
          httpClientLayer((request) => {
            requests.push(request.headers["if-none-match"]);
            return request.headers["if-none-match"] === validator
              ? new Response(null, { status: 304 })
              : Response.json(scientCatalog("0.1.0"), { headers: { etag: validator } });
          }),
        ),
      );
      assert.isUndefined((yield* service.current).providers.scient);
      const changes = yield* service.subscribeChanges;
      const recovered = yield* service.refresh;
      assert.strictEqual(recovered.providers.scient?.version, "0.1.0");
      assert.deepStrictEqual(requests, [undefined]);
      const change = Option.getOrThrow(yield* changes.pipe(Stream.runHead));
      assert.deepStrictEqual(change.changedProviders, ["scient"]);
      assert.strictEqual(
        resolveManagedRuntimeCatalogCandidate({
          catalog: recovered,
          bundledArtifact: undefined,
          artifactPolicy: resolveScientAgentArtifactPolicy({ platform: "darwin", arch: "arm64" }),
          contractRevision: MANAGED_RUNTIME_POLICY.scient.revision,
        })?.version,
        "0.1.0",
      );
      assert.isUndefined(JSON.parse(yield* fs.readFileString(cachePath)).etag);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "managed-runtime-catalog-legacy-discovery-readiness",
          response: () => Response.json(scientCatalog("0.1.0")),
        }),
      ),
    ),
  );

  it.effect("retries an unexpected unconditional 304 without starting the success TTL", () =>
    Effect.gen(function* () {
      let fetchCount = 0;
      const service = yield* makeWithOptions({ startBackgroundRefresh: false }).pipe(
        Effect.provide(
          httpClientLayer(() => {
            fetchCount += 1;
            return fetchCount === 1
              ? new Response(null, { status: 304 })
              : Response.json(scientCatalog("0.1.0"));
          }),
        ),
      );
      assert.isUndefined((yield* service.refresh).providers.scient);
      yield* TestClock.adjust(5 * 60_000);
      assert.strictEqual((yield* service.refresh).providers.scient?.version, "0.1.0");
      assert.strictEqual(fetchCount, 2);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "managed-runtime-catalog-unconditional-304-readiness",
          response: () => Response.json(scientCatalog("0.1.0")),
        }),
      ),
    ),
  );

  it.live("uses ETags within one process and fetches a complete catalog after restart", () =>
    Effect.gen(function* () {
      const requests: Array<string | undefined> = [];
      const client = httpClientLayer((request) => {
        requests.push(request.headers["if-none-match"]);
        return request.headers["if-none-match"] === '"catalog-v1"'
          ? new Response(null, { status: 304 })
          : Response.json(remoteCatalog(), { headers: { etag: '"catalog-v1"' } });
      });
      const first = yield* makeWithOptions({ startBackgroundRefresh: false }).pipe(
        Effect.provide(client),
      );
      yield* first.refresh;
      const sameProcess = yield* first.refreshNow;
      assert.strictEqual(sameProcess.providers.codex?.version, newerCodexVersion);

      const rebooted = yield* makeWithOptions({ startBackgroundRefresh: false }).pipe(
        Effect.provide(client),
      );
      const refreshed = yield* rebooted.refresh;
      assert.strictEqual(refreshed.providers.codex?.version, newerCodexVersion);
      assert.deepStrictEqual(requests, [undefined, '"catalog-v1"', undefined]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "managed-runtime-catalog-etag-test",
          response: () => Response.json(remoteCatalog()),
        }),
      ),
    ),
  );

  it.live("announces every finished check, including failed and unchanged ones", () =>
    Effect.gen(function* () {
      const responses = [
        () => new Response(null, { status: 503 }),
        () => Response.json(BUNDLED_MANAGED_RUNTIME_CATALOG),
      ];
      const service = yield* makeWithOptions({ startBackgroundRefresh: false }).pipe(
        Effect.provide(httpClientLayer(() => responses.shift()!())),
      );
      const changes = yield* service.subscribeChanges;
      yield* service.refreshNow;
      yield* service.refreshNow;
      const announced = yield* changes.pipe(Stream.take(2), Stream.runCollect);
      assert.deepStrictEqual(
        [...announced].map((change) => change.changedProviders),
        [[], []],
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "managed-runtime-catalog-check-events-test",
          response: () => Response.json(remoteCatalog()),
        }),
      ),
    ),
  );

  it.live("announces turning automatic checks off, though nothing is fetched", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const current = yield* settings.getSettings;
      const off = { ...current, enableProviderUpdateChecks: false };
      const publish = yield* Deferred.make<void>();
      const service = yield* makeWithOptions().pipe(
        Effect.provideService(
          ServerSettings.ServerSettingsService,
          ServerSettings.ServerSettingsService.of({
            ...settings,
            getSettings: Effect.succeed(off),
            // The change arrives after this test has subscribed.
            subscribeChanges: Effect.succeed(
              Stream.fromEffect(Deferred.await(publish).pipe(Effect.as(off))),
            ),
          }),
        ),
      );
      const changes = yield* service.subscribeChanges;
      yield* Deferred.succeed(publish, undefined);
      const announced = Option.getOrThrow(yield* changes.pipe(Stream.runHead));
      assert.deepStrictEqual(announced.changedProviders, []);
      assert.strictEqual((yield* service.freshness).checksDisabled, true);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "managed-runtime-catalog-checks-off-test",
          response: () => Response.json(remoteCatalog()),
          settings: { enableProviderUpdateChecks: false },
        }),
      ),
    ),
  );

  it.live("emits the exact provider whose qualified release changed", () =>
    Effect.gen(function* () {
      const service = yield* makeWithOptions({ startBackgroundRefresh: false });
      const changes = yield* service.subscribeChanges;
      yield* service.refresh;
      const change = Option.getOrThrow(yield* changes.pipe(Stream.runHead));
      assert.deepStrictEqual(change.changedProviders, ["codex"]);
      assert.strictEqual(change.catalog.providers.codex?.version, newerCodexVersion);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "managed-runtime-catalog-change-test",
          response: () => Response.json(remoteCatalog()),
        }),
      ),
    ),
  );
});

describe("latest qualified repair selection", () => {
  // regression: e434651620 merge(upstream): align T3 through 468ade3049
  it.each(
    policies.map(({ provider, resolve }) => ({
      caseTitle: `repairs latest for ${provider} and never downgrades a newer compatible receipt offline`,
      provider,
      resolve,
    })),
  )("$caseTitle", ({ provider, resolve }) => {
    const bundled = resolve({ platform: "darwin", arch: "arm64" });
    assert.isDefined(bundled);
    const candidate = resolveManagedRuntimeCatalogCandidate({
      bundledArtifact: bundled,
      catalog: BUNDLED_MANAGED_RUNTIME_CATALOG,
      contractRevision: MANAGED_RUNTIME_POLICY[provider].revision,
    });
    assert.isDefined(candidate);
    const newer = {
      ...candidate,
      version: provider === "cursor" ? "2099.01.01-abcdef0" : "99.0.0",
      catalogRevision: "fixture-newer",
    };
    assert.strictEqual(
      resolveManagedRuntimeRepairArtifact({
        bundledArtifact: bundled,
        candidateArtifact: newer,
        activeArtifact: managedRuntimeArtifactReceipt(candidate),
      }),
      newer,
    );
    assert.strictEqual(
      resolveManagedRuntimeRepairArtifact({
        bundledArtifact: bundled,
        candidateArtifact: candidate,
        activeArtifact: undefined,
      }),
      candidate,
    );
    assert.equal(
      resolveManagedRuntimeRepairArtifact({
        bundledArtifact: bundled,
        candidateArtifact: candidate,
        activeArtifact: managedRuntimeArtifactReceipt(newer),
      })?.version,
      newer.version,
    );
    assert.strictEqual(
      resolveManagedRuntimeRepairArtifact({
        bundledArtifact: bundled,
        candidateArtifact: candidate,
        activeArtifact: {
          ...managedRuntimeArtifactReceipt(newer),
          url: "https://untrusted.example/runtime",
        },
      }),
      candidate,
    );
  });
});

describe("compressed copies in the catalog cache", () => {
  it.live("survives a restart with the release's compressed copies", () => {
    const release = scientCatalog("0.2.0", "a".repeat(64), {
      format: "zstd",
      size: 54_321,
      checksum: { algorithm: "sha256", digest: "c".repeat(64) },
    });
    let online = true;
    return Effect.gen(function* () {
      const service = yield* makeWithOptions({ startBackgroundRefresh: false });
      assert.deepStrictEqual(
        (yield* service.refreshNow).providers.scient,
        release.providers.scient,
      );
      online = false;
      const rebooted = yield* makeWithOptions({ startBackgroundRefresh: false });
      assert.deepStrictEqual((yield* rebooted.current).providers.scient, release.providers.scient);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        serviceLayers({
          prefix: "compressed-copy-cache",
          response: () => (online ? Response.json(release) : new Response(null, { status: 503 })),
        }),
      ),
    );
  });
});
