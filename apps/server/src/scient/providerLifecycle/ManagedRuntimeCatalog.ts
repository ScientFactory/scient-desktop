/**
 * Process-scoped catalog of qualified managed-provider releases.
 *
 * The remote file may update immutable release facts only. Every packaging,
 * extraction, launch, environment, host, and support decision stays compiled
 * into the app and is re-applied by `hydrateManagedRuntimeArtifact`.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Pure plan identity needs a synchronous digest; Effect Crypto is asynchronous.
import * as NodeCrypto from "node:crypto";

import {
  MANAGED_RUNTIME_CATALOG_PROVIDERS as managedProviders,
  MANAGED_RUNTIME_POLICY,
  compareManagedRuntimeReleases,
  isSameCursorReleaseDate,
  isValidManagedRuntimeSupersedes,
  MAX_CURSOR_SUPERSEDES,
  fitsManagedRuntimeDownloadLimit,
  hydrateManagedRuntimeArtifact,
  managedRuntimeTargetKey,
  resolveScientAgentArtifactPolicy,
  SCIENT_AGENT_TARGETS,
  type ManagedRuntimeArtifact,
  type ManagedRuntimeArtifactPolicy,
  type ManagedRuntimeArtifactReceipt,
  type ManagedRuntimeCatalogProvider,
} from "@scientfactory/provider-runtime";
import type { ProviderRuntimeCatalogFreshness } from "@t3tools/contracts/providerLifecycle";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as ByteSize from "effect/ByteSize";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { ServerConfig } from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import bundledCatalogJson from "./bundled-managed-runtime-catalog.json" with { type: "json" };

const MANAGED_RUNTIME_CATALOG_URL =
  "https://raw.githubusercontent.com/ScientFactory/scient-desktop/automation/managed-runtime-catalog-v1/apps/server/src/scient/providerLifecycle/managed-runtime-catalog.json";

const CATALOG_TTL_MS = 60 * 60 * 1_000;
const CATALOG_RETRY_MS = 5 * 60 * 1_000;
const CATALOG_POLL_INTERVAL_MS = CATALOG_RETRY_MS;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_CATALOG_BYTES = 2 * 1_024 * 1_024;

const NonEmptyString = (maxLength: number) =>
  Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(maxLength)),
  );

/** A zstd copy of the binary. A copy this app cannot read is ignored, never its release. */
const CatalogCompressedSchema = Schema.Struct({
  format: Schema.Literal("zstd"),
  size: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 * 1_024 * 1_024 * 1_024 })),
  checksum: Schema.Struct({
    algorithm: Schema.Literal("sha256"),
    digest: NonEmptyString(128),
  }),
});
const decodeCatalogCompressed = Schema.decodeUnknownOption(CatalogCompressedSchema);

const CatalogArtifactSchema = Schema.Struct({
  artifactName: NonEmptyString(512),
  url: NonEmptyString(2_048),
  checksum: Schema.Struct({
    algorithm: Schema.Literals(["sha256", "sha512"]),
    digest: NonEmptyString(128),
  }),
  size: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 * 1_024 * 1_024 * 1_024 })),
  /** ACP ships a verified executable/harness pair; paths and launch policy remain app-owned. */
  antigravityAcp: Schema.optionalKey(
    Schema.Struct({
      version: NonEmptyString(128),
      executableBytes: Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: 4 * 1_024 * 1_024 * 1_024 }),
      ),
      harnessBytes: Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: 4 * 1_024 * 1_024 * 1_024 }),
      ),
    }),
  ),
  compressed: Schema.optionalKey(Schema.Unknown),
});

const CatalogProviderSchema = Schema.Struct({
  contractRevision: Schema.Int.check(Schema.isGreaterThan(0)),
  channel: Schema.Literal("stable"),
  version: NonEmptyString(128),
  supersedes: Schema.optionalKey(
    Schema.Array(NonEmptyString(128)).check(Schema.isMaxLength(MAX_CURSOR_SUPERSEDES)),
  ),
  artifacts: Schema.Record(Schema.String, CatalogArtifactSchema),
});

export const ManagedRuntimeCatalogDataSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  providers: Schema.Record(Schema.String, CatalogProviderSchema),
});
export type ManagedRuntimeCatalogData = typeof ManagedRuntimeCatalogDataSchema.Type;

const CatalogCacheSchema = Schema.Struct({
  fetchedAtMs: Schema.Number,
  etag: Schema.optional(Schema.String),
  catalog: ManagedRuntimeCatalogDataSchema,
});

const CatalogEnvelopeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  providers: Schema.Record(Schema.String, Schema.Unknown),
});

const decodeCatalogProvider = Schema.decodeUnknownOption(CatalogProviderSchema);
const decodeCatalogEnvelopeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(CatalogEnvelopeSchema),
);
const decodeCatalogCacheEnvelopeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      fetchedAtMs: Schema.Number,
      etag: Schema.optional(Schema.String),
      catalog: CatalogEnvelopeSchema,
    }),
  ),
);

function decodeCatalogEntries(
  envelope: typeof CatalogEnvelopeSchema.Type,
): ManagedRuntimeCatalogData {
  const entries = Object.entries(envelope.providers).flatMap(([name, value]) => {
    const provider = managedProviders.find((provider) => provider === name);
    if (!provider) return [];
    const decoded = decodeCatalogProvider(value);
    if (
      Option.isNone(decoded) ||
      !isValidManagedRuntimeSupersedes(provider, decoded.value.version, decoded.value.supersedes)
    )
      return [];
    return [[provider, decoded.value] as const];
  });
  return { schemaVersion: 1, providers: Object.fromEntries(entries) };
}

const decodeCatalogJson = (raw: string) =>
  decodeCatalogEnvelopeJson(raw).pipe(Effect.map(decodeCatalogEntries));
const decodeCatalogCacheJson = (raw: string) =>
  decodeCatalogCacheEnvelopeJson(raw).pipe(
    Effect.map((cached) => ({ ...cached, catalog: decodeCatalogEntries(cached.catalog) })),
  );
const encodeCatalogCacheJson = Schema.encodeEffect(
  Schema.fromJsonString(
    CatalogCacheSchema as unknown as Schema.Codec<typeof CatalogCacheSchema.Type>,
  ),
);
const decodeBoundedJsonText = Schema.decodeUnknownEffect(
  Schema.String.pipe(Schema.check(Schema.isMaxLength(MAX_CATALOG_BYTES))),
);

export const BUNDLED_MANAGED_RUNTIME_CATALOG: ManagedRuntimeCatalogData = Schema.decodeUnknownSync(
  ManagedRuntimeCatalogDataSchema,
)(bundledCatalogJson);

/**
 * A newly supported family can ship policy before its first qualified release.
 * Its release must carry exactly the targets the policy names, each one valid
 * under that target's policy: the same complete set discovery requires.
 */
function isApprovedUnbundledRelease(
  provider: ManagedRuntimeCatalogProvider,
  release: ManagedRuntimeCatalogData["providers"][string],
): boolean {
  if (provider !== "scient") return false;
  const expected = SCIENT_AGENT_TARGETS.map(managedRuntimeTargetKey).toSorted();
  const targets = Object.keys(release.artifacts).toSorted();
  if (targets.length !== expected.length || targets.some((key, index) => key !== expected[index])) {
    return false;
  }
  const catalog = { schemaVersion: 1 as const, providers: { [provider]: release } };
  return SCIENT_AGENT_TARGETS.every((target) => {
    const policy = resolveScientAgentArtifactPolicy(target);
    return (
      policy !== undefined &&
      resolveManagedRuntimeCatalogArtifact({
        catalog,
        policy,
        contractRevision: MANAGED_RUNTIME_POLICY.scient.revision,
      }) !== undefined
    );
  });
}

/**
 * Merges only strictly newer provider releases. Missing entries, downgrades,
 * contract drift, and same-version repacks never displace a known-good entry.
 */
export function mergeManagedRuntimeCatalogs(
  current: ManagedRuntimeCatalogData,
  candidate: ManagedRuntimeCatalogData,
): ManagedRuntimeCatalogData {
  const providers = { ...current.providers };
  for (const provider of managedProviders) {
    const existing = current.providers[provider];
    const next = candidate.providers[provider];
    if (!next) continue;
    if (!BUNDLED_MANAGED_RUNTIME_CATALOG.providers[provider]) {
      if (!isApprovedUnbundledRelease(provider, next)) continue;
      if (!existing) {
        providers[provider] = next;
        continue;
      }
    }
    if (!existing || next.contractRevision !== existing.contractRevision) continue;
    if (
      compareManagedRuntimeReleases({
        provider,
        current: existing,
        candidate: next,
      }) === "newer"
    ) {
      providers[provider] = next;
    }
  }
  return { schemaVersion: 1, providers };
}

/** With `withTransport: false`, the release's identity alone: a compressed copy is left out. */
function normalizedProviderRelease(
  release: ManagedRuntimeCatalogData["providers"][string] | undefined,
  withTransport = true,
) {
  if (!release) return null;
  return {
    contractRevision: release.contractRevision,
    channel: release.channel,
    version: release.version,
    ...(release.supersedes ? { supersedes: release.supersedes.toSorted() } : {}),
    artifacts: Object.fromEntries(
      Object.entries(release.artifacts)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([target, artifact]) => [
          target,
          {
            artifactName: artifact.artifactName,
            url: artifact.url,
            checksum: {
              algorithm: artifact.checksum.algorithm,
              digest: artifact.checksum.digest,
            },
            size: artifact.size,
            ...(artifact.antigravityAcp ? { antigravityAcp: artifact.antigravityAcp } : {}),
            ...(withTransport && artifact.compressed !== undefined
              ? { compressed: artifact.compressed }
              : {}),
          },
        ]),
    ),
  };
}

/**
 * The same release, or a republish that only adds targets (newly approved by app
 * policy) or compressed copies: every binary `reference` lists is unchanged in
 * `candidate`. A compressed copy is only another way to download those bytes.
 */
function extendsProviderRelease(
  candidate: ManagedRuntimeCatalogData["providers"][string],
  reference: ManagedRuntimeCatalogData["providers"][string],
): boolean {
  const next = normalizedProviderRelease(candidate, false);
  const base = normalizedProviderRelease(reference, false);
  if (!next || !base) return false;
  return (
    next.contractRevision === base.contractRevision &&
    next.channel === base.channel &&
    next.version === base.version &&
    JSON.stringify(next.supersedes) === JSON.stringify(base.supersedes) &&
    Object.entries(base.artifacts).every(
      ([target, artifact]) => JSON.stringify(next.artifacts[target]) === JSON.stringify(artifact),
    )
  );
}

/**
 * Providers whose release differs between two catalogs, by version or by
 * artifacts, so a same-version republish that adds a target is announced too.
 */
export function changedManagedRuntimeProviders(
  previous: ManagedRuntimeCatalogData,
  next: ManagedRuntimeCatalogData,
): ReadonlyArray<ManagedRuntimeCatalogProvider> {
  return managedProviders.filter(
    (provider) =>
      JSON.stringify(normalizedProviderRelease(previous.providers[provider])) !==
      JSON.stringify(normalizedProviderRelease(next.providers[provider])),
  );
}

/**
 * Allow explicit withdrawals only down to the bundled floor. Missing/incomparable entries and
 * same-version repacks retain known-good; a same-version publication adding targets alone may
 * replace it.
 */
export function resolveFetchedManagedRuntimeCatalog(
  fetched: ManagedRuntimeCatalogData,
  current: ManagedRuntimeCatalogData = BUNDLED_MANAGED_RUNTIME_CATALOG,
): ManagedRuntimeCatalogData {
  const providers = { ...current.providers };
  for (const provider of managedProviders) {
    const bundled = BUNDLED_MANAGED_RUNTIME_CATALOG.providers[provider];
    const existing = current.providers[provider] ?? bundled;
    const candidate = fetched.providers[provider];
    // With no bundled release there is no reviewed rollback floor. Preserve
    // the last known-good release, accepting only valid first or newer ones.
    if (!bundled) {
      if (
        candidate &&
        isApprovedUnbundledRelease(provider, candidate) &&
        (!existing ||
          compareManagedRuntimeReleases({
            provider,
            current: existing,
            candidate,
          }) === "newer" ||
          extendsProviderRelease(candidate, existing))
      ) {
        providers[provider] = candidate;
      }
      continue;
    }
    if (
      !existing ||
      !candidate ||
      candidate.channel !== "stable" ||
      candidate.contractRevision !== bundled.contractRevision
    ) {
      continue;
    }

    const floorComparison = compareManagedRuntimeReleases({
      provider,
      current: bundled,
      candidate,
    });
    if (floorComparison === "older" || floorComparison === "unknown") continue;
    if (floorComparison === "equal" && !extendsProviderRelease(candidate, bundled)) continue;

    const currentComparison = compareManagedRuntimeReleases({
      provider,
      current: existing,
      candidate,
    });
    if (
      currentComparison === "unknown" ||
      (provider === "cursor" &&
        currentComparison === "older" &&
        isSameCursorReleaseDate(existing.version, candidate.version))
    )
      continue;
    if (currentComparison === "equal" && !extendsProviderRelease(candidate, existing)) continue;
    providers[provider] = candidate;
  }
  return { schemaVersion: 1, providers };
}

export function decodeBoundedCatalogJson(raw: string) {
  return decodeBoundedJsonText(raw).pipe(Effect.flatMap(decodeCatalogJson));
}

function decodeBoundedCatalogCacheJson(raw: string) {
  return decodeBoundedJsonText(raw).pipe(Effect.flatMap(decodeCatalogCacheJson));
}

function catalogRevision(input: {
  readonly receipt: Omit<ManagedRuntimeArtifactReceipt, "catalogRevision">;
  readonly contractRevision: number;
}): string {
  const { receipt } = input;
  const revision = [
    "managed-runtime",
    receipt.provider,
    `contract-${input.contractRevision}`,
    receipt.version,
    managedRuntimeTargetKey(receipt.target),
    receipt.checksum.algorithm,
    receipt.checksum.digest,
  ].join(":");
  return receipt.supersedes?.length
    ? `${revision}:order-${NodeCrypto.createHash("sha256").update(JSON.stringify(receipt.supersedes.toSorted())).digest("hex")}`
    : revision;
}

/**
 * Resolves one catalog release through a provider policy shipped by this app.
 * Unsupported providers, targets, contract revisions, hosts, or checksum
 * algorithms fail closed without weakening the provider's bundled fallback.
 */
export function resolveManagedRuntimeCatalogArtifact(input: {
  readonly catalog: ManagedRuntimeCatalogData;
  readonly policy: ManagedRuntimeArtifactPolicy;
  readonly contractRevision: number;
}): ManagedRuntimeArtifact | undefined {
  const provider = input.catalog.providers[input.policy.provider];
  if (
    !provider ||
    provider.channel !== "stable" ||
    provider.contractRevision !== input.contractRevision
  ) {
    return undefined;
  }
  const release = provider.artifacts[managedRuntimeTargetKey(input.policy.target)];
  if (!release) return undefined;
  const receiptWithoutRevision = {
    provider: input.policy.provider,
    version: provider.version,
    ...(provider.supersedes ? { supersedes: provider.supersedes } : {}),
    target: input.policy.target,
    artifactName: release.artifactName,
    url: release.url,
    checksum: release.checksum,
    size: release.size,
  } satisfies Omit<ManagedRuntimeArtifactReceipt, "catalogRevision">;
  const artifact = hydrateManagedRuntimeArtifact(
    input.policy,
    {
      ...receiptWithoutRevision,
      catalogRevision: catalogRevision({
        receipt: receiptWithoutRevision,
        contractRevision: input.contractRevision,
      }),
    },
    Option.getOrUndefined(decodeCatalogCompressed(release.compressed)),
  );
  // A release this build couldn't download is never offered.
  return artifact && fitsManagedRuntimeDownloadLimit(artifact) ? artifact : undefined;
}

function isSameManagedRuntimeRelease(
  left: ManagedRuntimeArtifact,
  right: ManagedRuntimeArtifact,
): boolean {
  return (
    left.version === right.version &&
    left.artifactName === right.artifactName &&
    left.url === right.url &&
    left.checksum.algorithm === right.checksum.algorithm &&
    left.checksum.digest === right.checksum.digest &&
    left.size === right.size &&
    JSON.stringify(left.supersedes?.toSorted()) === JSON.stringify(right.supersedes?.toSorted())
  );
}

/** Selects only a strictly newer qualified release, never a downgrade or same-version repack. */
export function resolveManagedRuntimeCatalogCandidate(input: {
  readonly catalog: ManagedRuntimeCatalogData;
  readonly bundledArtifact: ManagedRuntimeArtifact | undefined;
  readonly artifactPolicy?: ManagedRuntimeArtifactPolicy | undefined;
  readonly contractRevision: number;
}): ManagedRuntimeArtifact | undefined {
  const { bundledArtifact } = input;
  const policy = input.artifactPolicy ?? bundledArtifact;
  if (!policy) return undefined;
  const remote = resolveManagedRuntimeCatalogArtifact({
    catalog: input.catalog,
    policy,
    contractRevision: input.contractRevision,
  });
  if (!bundledArtifact) return remote;
  if (!remote) return bundledArtifact;
  if (isSameManagedRuntimeRelease(remote, bundledArtifact)) return remote;
  return compareManagedRuntimeReleases({
    provider: bundledArtifact.provider,
    current: bundledArtifact,
    candidate: remote,
  }) === "newer"
    ? remote
    : bundledArtifact;
}

/**
 * Latest known qualified repair target, including a newer durable installation receipt offline.
 * Repair never goes back: with an installed release newer than any this build can download (a
 * receipt names no zstd copy, so an installation too large to fetch raw is one), there is none.
 */
export function resolveManagedRuntimeRepairArtifact(input: {
  readonly bundledArtifact: ManagedRuntimeArtifact | undefined;
  readonly artifactPolicy?: ManagedRuntimeArtifactPolicy | undefined;
  readonly candidateArtifact: ManagedRuntimeArtifact | undefined;
  readonly activeArtifact: ManagedRuntimeArtifactReceipt | null | undefined;
}): ManagedRuntimeArtifact | undefined {
  const candidate = input.candidateArtifact;
  const policy = input.artifactPolicy ?? input.bundledArtifact;
  const installed =
    policy && input.activeArtifact
      ? hydrateManagedRuntimeArtifact(policy, input.activeArtifact)
      : undefined;
  if (!installed) return candidate;
  const downloadable = fitsManagedRuntimeDownloadLimit(installed) ? installed : undefined;
  if (!candidate) return downloadable;
  const comparison = compareManagedRuntimeReleases({
    provider: installed.provider,
    current: candidate,
    candidate: installed,
  });
  return comparison === "newer" ||
    (installed.provider === "cursor" &&
      comparison === "unknown" &&
      isSameCursorReleaseDate(installed.version, candidate.version))
    ? downloadable
    : candidate;
}

export interface ManagedRuntimeCatalogService {
  /** Already-cached catalog; never waits on the network. */
  readonly current: Effect.Effect<ManagedRuntimeCatalogData>;
  /** TTL-gated remote refresh; always falls back to the last good catalog. */
  readonly refresh: Effect.Effect<ManagedRuntimeCatalogData>;
  /** Explicit user refresh; bypasses the automatic TTL and retry windows. */
  readonly refreshNow: Effect.Effect<ManagedRuntimeCatalogData>;
  /** When the list was last checked, and whether the latest check failed. */
  readonly freshness: Effect.Effect<ProviderRuntimeCatalogFreshness>;
  /**
   * Acquire a process-scoped stream of finished checks. Each names the
   * providers whose qualified release changed, possibly none; every check also
   * changes the freshness that runtime summaries carry.
   */
  readonly subscribeChanges: Effect.Effect<
    Stream.Stream<ManagedRuntimeCatalogChange>,
    never,
    Scope.Scope
  >;
}

export interface ManagedRuntimeCatalogChange {
  readonly catalog: ManagedRuntimeCatalogData;
  readonly changedProviders: ReadonlyArray<ManagedRuntimeCatalogProvider>;
}

/** A catalog never checked remotely, as the bundled-only service reports it. */
export const UNCHECKED_CATALOG_FRESHNESS: ProviderRuntimeCatalogFreshness = {
  checkedAt: null,
  failure: null,
  checksDisabled: false,
};

const bundledOnlyService: ManagedRuntimeCatalogService = {
  current: Effect.succeed(BUNDLED_MANAGED_RUNTIME_CATALOG),
  refresh: Effect.succeed(BUNDLED_MANAGED_RUNTIME_CATALOG),
  refreshNow: Effect.succeed(BUNDLED_MANAGED_RUNTIME_CATALOG),
  freshness: Effect.succeed(UNCHECKED_CATALOG_FRESHNESS),
  subscribeChanges: Effect.succeed(Stream.empty),
};

/** Why a catalog check failed, in plain words, without its URL or response body. */
function catalogCheckFailureMessage(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  if (Cause.isTimeoutError(error)) return "The check timed out.";
  if (HttpClientError.isHttpClientError(error)) {
    if (error.reason._tag === "StatusCodeError") {
      return `The release list answered with HTTP ${error.reason.response.status}.`;
    }
    if (error.reason._tag === "TransportError") return "Scient could not reach the release list.";
  }
  return "Scient could not read the release list.";
}

const isoFromMillis = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

/** Bundled-only by default; the production server explicitly provides `layer`. */
export class ManagedRuntimeCatalog extends Context.Reference<ManagedRuntimeCatalogService>(
  "t3/scient/providerLifecycle/ManagedRuntimeCatalog",
  { defaultValue: () => bundledOnlyService },
) {}

/** @public */
export const layerTest = Layer.succeed(ManagedRuntimeCatalog, bundledOnlyService);

export const makeWithOptions = Effect.fn("ManagedRuntimeCatalog.makeWithOptions")(
  function* (options?: { readonly startBackgroundRefresh?: boolean }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig;
    const settingsService = yield* ServerSettings.ServerSettingsService;
    const httpClient = yield* HttpClient.HttpClient;
    const serviceScope = yield* Effect.scope;

    const cachePath = path.join(config.stateDir, "managed-runtime-catalog-cache.json");
    let catalog = BUNDLED_MANAGED_RUNTIME_CATALOG;
    let fetchedAtMs: number | null = null;
    let lastAttemptMs: number | null = null;
    let etag: string | null = null;
    // What the user is told about the list: its last good check, which the disk
    // cache carries across restarts, and the latest check when it failed.
    let checkedAtMs: number | null = null;
    let failure: { readonly atMs: number; readonly message: string } | null = null;
    const refreshSemaphore = yield* Semaphore.make(1);
    const changesPubSub = yield* Effect.acquireRelease(
      PubSub.sliding<ManagedRuntimeCatalogChange>(managedProviders.length),
      PubSub.shutdown,
    );

    const ensureDiskCacheLoaded = yield* Effect.cached(
      Effect.gen(function* () {
        const cached = yield* fileSystem.readFileString(cachePath).pipe(
          Effect.flatMap(decodeBoundedCatalogCacheJson),
          Effect.catchCause(() => Effect.succeed(null)),
        );
        if (cached === null) return;
        catalog = mergeManagedRuntimeCatalogs(catalog, cached.catalog);
        checkedAtMs = cached.fetchedAtMs;
        // Fetch the complete feed once per process. An older app may have
        // filtered out entries while retaining the full response's validator.
        fetchedAtMs = null;
      }),
    );

    const persistCache = (now: number) =>
      encodeCatalogCacheJson({
        fetchedAtMs: now,
        catalog,
      }).pipe(
        Effect.flatMap((contents) =>
          writeFileStringAtomically({ filePath: cachePath, contents, mode: 0o600 }),
        ),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.ignoreCause,
      );

    const refresh = Effect.fn("ManagedRuntimeCatalog.refresh")(function* (force: boolean) {
      yield* ensureDiskCacheLoaded;
      const now = yield* Clock.currentTimeMillis;
      const isWithin = (sinceMs: number | null, windowMs: number) =>
        sinceMs !== null && now >= sinceMs && now - sinceMs < windowMs;
      if (!force && isWithin(fetchedAtMs, CATALOG_TTL_MS)) return catalog;
      if (!force && isWithin(lastAttemptMs, CATALOG_RETRY_MS)) return catalog;

      const settings = yield* settingsService.getSettings.pipe(
        Effect.catchCause(() => Effect.succeed(null)),
      );
      if (settings !== null && !settings.enableProviderUpdateChecks) return catalog;

      lastAttemptMs = now;
      const request = HttpClientRequest.get(MANAGED_RUNTIME_CATALOG_URL).pipe(
        etag === null ? (request_) => request_ : HttpClientRequest.setHeader("if-none-match", etag),
      );
      // One deadline covers headers and body consumption. Interrupting the
      // client response also aborts its request, releasing the refresh lock.
      const fetched = yield* Effect.gen(function* () {
        const response = yield* httpClient.execute(request);
        if (response.status === 304 && etag !== null) return { response, data: null };
        yield* HttpClientResponse.filterStatusOk(response);
        const data = yield* response.text.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_CATALOG_BYTES)),
          Effect.flatMap(decodeBoundedCatalogJson),
        );
        return { response, data };
      }).pipe(
        Effect.timeout(FETCH_TIMEOUT_MS),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            failure = { atMs: now, message: catalogCheckFailureMessage(cause) };
            return null;
          }),
        ),
      );
      if (fetched === null) {
        yield* PubSub.publish(changesPubSub, { catalog, changedProviders: [] });
        return catalog;
      }
      checkedAtMs = now;
      failure = null;
      if (fetched.data === null) {
        fetchedAtMs = now;
        yield* persistCache(now);
        yield* PubSub.publish(changesPubSub, { catalog, changedProviders: [] });
        return catalog;
      }

      const previous = catalog;
      const next = resolveFetchedManagedRuntimeCatalog(fetched.data, catalog);
      const changedProviders = changedManagedRuntimeProviders(previous, next);
      catalog = next;
      etag = fetched.response.headers.etag?.trim() || null;
      fetchedAtMs = now;
      yield* persistCache(now);
      yield* PubSub.publish(changesPubSub, { catalog, changedProviders });
      return catalog;
    });

    const guardedRefresh = refreshSemaphore.withPermits(1)(refresh(false));
    const guardedRefreshNow = refreshSemaphore.withPermits(1)(refresh(true));
    if (options?.startBackgroundRefresh !== false) {
      // Acquire the settings subscription before starting either fiber so an
      // enable transition cannot fall into a startup gap.
      const settingsChanges = yield* settingsService.subscribeChanges;
      yield* Effect.forkIn(
        guardedRefresh.pipe(
          Effect.andThen(Effect.sleep(Duration.millis(CATALOG_POLL_INTERVAL_MS))),
          Effect.forever,
        ),
        serviceScope,
      );
      // Turning checks on or off changes what every summary says even when no
      // fetch follows (checks off, or a check still within its TTL).
      let checksEnabled: boolean | null = null;
      yield* Effect.forkIn(
        settingsChanges.pipe(
          Stream.runForEach((settings) =>
            Effect.gen(function* () {
              if (settings.enableProviderUpdateChecks) yield* guardedRefresh;
              if (checksEnabled === settings.enableProviderUpdateChecks) return;
              checksEnabled = settings.enableProviderUpdateChecks;
              yield* PubSub.publish(changesPubSub, { catalog, changedProviders: [] });
            }),
          ),
        ),
        serviceScope,
      );
    }
    return ManagedRuntimeCatalog.of({
      current: ensureDiskCacheLoaded.pipe(Effect.map(() => catalog)),
      refresh: guardedRefresh,
      refreshNow: guardedRefreshNow,
      freshness: Effect.gen(function* () {
        yield* ensureDiskCacheLoaded;
        const settings = yield* settingsService.getSettings.pipe(
          Effect.catchCause(() => Effect.succeed(null)),
        );
        return {
          checkedAt: checkedAtMs === null ? null : isoFromMillis(checkedAtMs),
          failure:
            failure === null ? null : { at: isoFromMillis(failure.atMs), message: failure.message },
          checksDisabled: settings !== null && !settings.enableProviderUpdateChecks,
        };
      }),
      subscribeChanges: PubSub.subscribe(changesPubSub).pipe(Effect.map(Stream.fromSubscription)),
    });
  },
);

/** @public */
export const make = makeWithOptions();

export const layer = Layer.effect(ManagedRuntimeCatalog, make);

/** Test-only decoder that exercises the same schema as bundle, disk, and network data. */
