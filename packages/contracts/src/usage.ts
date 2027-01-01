import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  NonBlankString,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { UsageAccountingSourceId } from "./usageAccountingSourceId.ts";

/** Bump for incompatible UsageSummary changes; skipped unknown array variants need no bump. */
export const USAGE_CONTRACT_VERSION = 6 as const;

/**
 * v4 Claude/Codex buckets remain mergeable alongside newer provider/source accounting.
 * Mixed-version environments must retain valid totals instead of treating every older server as stale.
 */
export const USAGE_MERGE_COMPATIBLE_SINCE = 4 as const;

export const UsageProviderKind = Schema.Literals([
  "claude",
  "codex",
  "grok",
  "cursor",
  "opencode",
  "antigravity",
  "pi",
  "muse",
  "githubCopilot",
  "scient",
]);
export type UsageProviderKind = typeof UsageProviderKind.Type;

const USAGE_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const UsageDay = TrimmedNonEmptyString.check(Schema.isPattern(USAGE_DAY_PATTERN)).pipe(
  Schema.brand("UsageDay"),
);
export type UsageDay = typeof UsageDay.Type;

export const UsageResolution = Schema.Literals(["day", "hour"]);
export type UsageResolution = typeof UsageResolution.Type;

export const UsageCostSource = Schema.Literals(["providerReported", "modelPriced", "unpriced"]);
export type UsageCostSource = typeof UsageCostSource.Type;

/** Sum uncached input, cache reads, and cache writes for input totals; reasoning is already included in output. */
export const UsageTokenTotals = Schema.Struct({
  uncachedInputTokens: NonNegativeInt,
  cachedInputTokens: NonNegativeInt,
  cacheCreationTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  reasoningTokens: NonNegativeInt,
});
export type UsageTokenTotals = typeof UsageTokenTotals.Type;

export const UsageCategoryCost = Schema.Struct({
  input: Schema.Number,
  cacheRead: Schema.Number,
  cacheWrite: Schema.Number,
  output: Schema.Number,
});
export type UsageCategoryCost = typeof UsageCategoryCost.Type;

export const UsageBucket = Schema.Struct({
  day: UsageDay,
  hourStart: Schema.optional(TrimmedNonEmptyString),
  provider: UsageProviderKind,
  model: TrimmedNonEmptyString,
  sourcePath: Schema.optional(NonBlankString),
  totals: UsageTokenTotals,
  costUsd: Schema.Number,
  /** The part of `costUsd` from sessions T3 Code is known to have run. Absent when there is none. */
  t3CostUsd: Schema.optional(Schema.Number),
  cacheSavingsUsd: Schema.Number,
  /** Cached input with a known rate, even when the provider supplies the total. Absent on older servers. */
  pricedCachedInputTokens: Schema.optional(NonNegativeInt),
  categoryCostUsd: Schema.optional(UsageCategoryCost),
  fastCostUsd: Schema.optional(Schema.Number),
  ultrafastCostUsd: Schema.optional(Schema.Number),
  speedPremiumUsd: Schema.optional(Schema.Number),
  costSource: UsageCostSource,
  records: NonNegativeInt,
  unpricedRecords: NonNegativeInt,
  /** Absent from older servers; merges then estimate it from the unpriced record share. */
  unpricedTokens: Schema.optional(NonNegativeInt),
  sessions: NonNegativeInt,
});
export type UsageBucket = typeof UsageBucket.Type;

export const UsageSourceFingerprint = Schema.Struct({
  hostId: TrimmedNonEmptyString,
  provider: UsageProviderKind,
  resolvedHomePath: NonBlankString,
  /** Transcript directory device:inode distinguishes machines sharing a hostname and home path. */
  volumeId: Schema.String,
  /**
   * Opaque identity of a directory that the Windows server of a desktop install
   * reads natively and its managed WSL server reads through a drvfs mount. Path
   * and `volumeId` differ between the two sides, so clients treat sources with
   * an equal value as one directory in addition to the fields above.
   */
  physicalSourceId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type UsageSourceFingerprint = typeof UsageSourceFingerprint.Type;

export const UsageSourceStatus = Schema.Literals(["ok", "missing", "partial", "failed"]);
export type UsageSourceStatus = typeof UsageSourceStatus.Type;

export const UsageSource = Schema.Struct({
  fingerprint: UsageSourceFingerprint,
  status: UsageSourceStatus,
  scannedFiles: NonNegativeInt,
  skippedFiles: NonNegativeInt,
  malformedRecords: NonNegativeInt,
  /** Total this count; bucket counts double-count sessions spanning days or models. */
  distinctSessions: NonNegativeInt,
  message: Schema.NullOr(TrimmedNonEmptyString),
  /** Cached response during refresh; repeat with awaitRefresh for fresh data. */
  refreshing: Schema.optionalKey(Schema.Literal(true)),
  /**
   * On an account's history, which several environments can read: how many events it has in each
   * bucket period (`hourStart`, else `day`), before model filtering.
   */
  accountEvents: Schema.optionalKey(Schema.Record(Schema.String, NonNegativeInt)),
  /** On turns this server recorded to fill gaps in the account history at `account`. */
  accountFill: Schema.optionalKey(
    Schema.Struct({
      account: NonBlankString,
      /** First and last period in which an event could cover the turns bucketed in a period. */
      spans: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.Tuple([Schema.String, Schema.String])),
      ),
      /** This source's distinct sessions, grouped by the periods they were counted in. */
      sessions: Schema.Array(
        Schema.Struct({ count: NonNegativeInt, periods: Schema.Array(Schema.String) }),
      ),
    }),
  ),
});
export type UsageSource = typeof UsageSource.Type;

export const UsagePricingStatus = Schema.Literals(["fresh", "cached", "unavailable"]);
export type UsagePricingStatus = typeof UsagePricingStatus.Type;

export const UsagePricing = Schema.Struct({
  status: UsagePricingStatus,
  source: TrimmedNonEmptyString,
  fetchedAt: Schema.NullOr(Schema.String),
  knownModels: NonNegativeInt,
});
export type UsagePricing = typeof UsagePricing.Type;

/** Provider-billed metrics returned by OpenRouter's Analytics API. */
export const UsageAccountingMetrics = Schema.Struct({
  requests: NonNegativeInt,
  totalTokens: NonNegativeInt,
  promptTokens: NonNegativeInt,
  completionTokens: NonNegativeInt,
  reasoningTokens: NonNegativeInt,
  cachedTokens: NonNegativeInt,
  totalCostUsd: Schema.Number,
  creditsCostUsd: Schema.Number,
  byokCostUsd: Schema.Number,
  upstreamCostUsd: Schema.Number,
  cacheCostUsd: Schema.Number,
  dataCostUsd: Schema.Number,
  webCostUsd: Schema.Number,
});
export type UsageAccountingMetrics = typeof UsageAccountingMetrics.Type;

export const UsageAccountingKey = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  label: Schema.optional(TrimmedNonEmptyString),
  workspaceId: Schema.optional(TrimmedNonEmptyString),
  disabled: Schema.Boolean,
  limitUsd: Schema.NullOr(Schema.Number),
  limitRemainingUsd: Schema.NullOr(Schema.Number),
  limitReset: Schema.optional(Schema.NullOr(Schema.Literals(["daily", "weekly", "monthly"]))),
  includeByokInLimit: Schema.optional(Schema.Boolean),
  usageUsd: Schema.Number,
  usageDailyUsd: Schema.Number,
  usageWeeklyUsd: Schema.Number,
  usageMonthlyUsd: Schema.Number,
  byokUsageUsd: Schema.Number,
  expiresAt: Schema.NullOr(Schema.String),
});
export type UsageAccountingKey = typeof UsageAccountingKey.Type;

/** One authoritative `(UTC day, API key, model)` OpenRouter cell. */
export const UsageAccountingRow = Schema.Struct({
  day: UsageDay,
  keyId: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  /** Provider-authored display name when the model catalog can resolve the analytics slug. */
  modelName: Schema.optional(TrimmedNonEmptyString),
  metrics: UsageAccountingMetrics,
});
export type UsageAccountingRow = typeof UsageAccountingRow.Type;

export const UsageAccountingSourceStatus = Schema.Literals(["ok", "cached", "partial", "failed"]);
export type UsageAccountingSourceStatus = typeof UsageAccountingSourceStatus.Type;
export const UsageAccountingSourceSummary = Schema.Struct({
  sourceId: UsageAccountingSourceId,
  kind: Schema.Literal("openrouter"),
  label: TrimmedNonEmptyString,
  status: UsageAccountingSourceStatus,
  lastSyncedAt: Schema.NullOr(Schema.String),
  message: Schema.NullOr(TrimmedNonEmptyString),
  truncated: Schema.Boolean,
  totalCreditsUsd: Schema.NullOr(Schema.Number),
  totalUsageUsd: Schema.NullOr(Schema.Number),
  keys: Schema.Array(UsageAccountingKey),
  rows: Schema.Array(UsageAccountingRow),
});
export type UsageAccountingSourceSummary = typeof UsageAccountingSourceSummary.Type;

/** Local pi execution truth. Cost is explicitly an estimate, never billed spend. */
export const PiUsageRow = Schema.Struct({
  day: UsageDay,
  connectionId: TrimmedNonEmptyString,
  /** Friendly labels resolved from current custom-model settings when available. */
  connectionName: Schema.optional(TrimmedNonEmptyString),
  provider: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  modelName: Schema.optional(TrimmedNonEmptyString),
  totals: UsageTokenTotals,
  estimatedCostUsd: Schema.Number,
  records: NonNegativeInt,
  sessions: NonNegativeInt,
  generations: NonNegativeInt,
});
export type PiUsageRow = typeof PiUsageRow.Type;

export const UsageAccountingSummary = Schema.Struct({
  sources: Schema.Array(UsageAccountingSourceSummary),
  pi: Schema.Array(PiUsageRow),
});
export type UsageAccountingSummary = typeof UsageAccountingSummary.Type;

/**
 * Matches a provider's original model ID, before usage model aliases apply. Omit provider to
 * match any; a string provider lets older clients carry selectors for providers they lack.
 */
export const UsageModelSelector = Schema.Struct({
  provider: Schema.optional(TrimmedNonEmptyString),
  model: TrimmedNonEmptyString,
});
export type UsageModelSelector = typeof UsageModelSelector.Type;

/** Keeps records matching `include` (all when omitted) and not matching `exclude`. */
export const UsageModelFilter = Schema.Struct({
  include: Schema.optional(Schema.Array(UsageModelSelector)),
  exclude: Schema.optional(Schema.Array(UsageModelSelector)),
});
export type UsageModelFilter = typeof UsageModelFilter.Type;

export const UsageSummaryInput = Schema.Struct({
  sinceDay: UsageDay,
  untilDay: UsageDay,
  /** IANA bucketing zone; offsets fail across DST boundaries. */
  timeZone: TrimmedNonEmptyString,
  resolution: Schema.optional(UsageResolution),
  sinceTime: Schema.optional(TrimmedNonEmptyString),
  untilTime: Schema.optional(TrimmedNonEmptyString),
  /** Opt-in because provider billing may require bounded external API calls. */
  includeAccounting: Schema.optional(Schema.Boolean),
  awaitRefresh: Schema.optional(Schema.Boolean),
  /** Accept an immediate answer from the last scan; its sources are marked refreshing. */
  provisional: Schema.optional(Schema.Boolean),
  /** Reuse a completed scan covering this window when it finished within this many milliseconds. */
  maxStaleMs: Schema.optional(NonNegativeInt),
  modelFilter: Schema.optional(UsageModelFilter),
  /** Revision from a previous summary; when matched, the server omits `buckets` and sets `notModified`. */
  ifRevision: Schema.optional(TrimmedNonEmptyString),
});
export type UsageSummaryInput = typeof UsageSummaryInput.Type;

/** An enabled provider whose usage files T3 has not been allowed to read yet. Nothing was read. */
export const UsageAccessRequest = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  provider: UsageProviderKind,
  /** Folders a grant would let T3 read; empty when finding them would itself read the provider. */
  paths: Schema.Array(TrimmedNonEmptyString),
});
export type UsageAccessRequest = typeof UsageAccessRequest.Type;

export const UsageSummary = Schema.Struct({
  contractVersion: Schema.Number,
  readAt: Schema.String,
  timeZone: TrimmedNonEmptyString,
  sinceDay: UsageDay,
  untilDay: UsageDay,
  buckets: ForwardCompatibleArray(UsageBucket),
  sources: ForwardCompatibleArray(UsageSource),
  pricing: UsagePricing,
  /** Optional for version-skew compatibility with servers before v6. */
  accounting: Schema.optional(UsageAccountingSummary),
  scanDurationMs: NonNegativeInt,
  /** The filter the server applied; absent means unfiltered, including servers that predate filters. */
  modelFilter: Schema.optional(UsageModelFilter),
  /** Absent from servers that read every provider without asking. */
  accessRequests: Schema.optional(ForwardCompatibleArray(UsageAccessRequest)),
  /** Content digest of this summary's bucket payload for conditional `ifRevision` re-reads. */
  revision: Schema.optional(TrimmedNonEmptyString),
  /** True when `ifRevision` matched `revision`; `buckets` is empty and the caller reuses cached buckets. */
  notModified: Schema.optional(Schema.Literal(true)),
});
export type UsageSummary = typeof UsageSummary.Type;

export class UsageReadError extends Schema.TaggedError<UsageReadError>()("UsageReadError", {
  reason: Schema.Literals(["scanFailed", "invalidWindow"]),
  detail: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Usage read failed (${this.reason}): ${this.detail}`;
  }
}
