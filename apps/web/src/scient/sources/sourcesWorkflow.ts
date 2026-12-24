import {
  scientSourceCategoryBasis,
  scientSourceSummaryFromRecord,
} from "@scientfactory/scient-sources";
import type {
  ScientSourceDetailResult,
  ScientSourceImportOperation,
  ScientSourcesOverviewResult,
  ScientSourcesPreflightResult,
  ScientSourcesReadingStateResult,
  ZoteroCollection,
  ZoteroConnectionStatus,
  ZoteroImportScope,
  ZoteroLibraryPage,
} from "@t3tools/contracts/scientSources";

import {
  completedImportCounts,
  type ScientSourcesImportCounts,
  type ScientSourcesImportOutcome,
} from "./importOutcome";

/**
 * The server owns durable import state. Validate hook-issued synchronous tokens in independent
 * import, overview, and Zotero lanes; a shared counter would let routine refreshes silently discard
 * running-import updates.
 */

export type ImportPreparation =
  | { readonly kind: "local-files"; readonly names: ReadonlyArray<string> }
  | { readonly kind: "zotero"; readonly count: number }
  | { readonly kind: "file"; readonly name: string };

export interface SourcesWorkflowState {
  readonly request: number;
  readonly overviewRequest: number;
  /** The newest overview read that answered or failed; behind `overviewRequest` while one runs. */
  readonly overviewSettled: number;
  readonly zoteroRequest: number;
  readonly zoteroSettled: number;
  readonly overview: ScientSourcesOverviewResult | null;
  /** The environment and folder `overview` was read for. */
  readonly overviewContext: string | null;
  readonly sourceDetails: Readonly<Record<string, ScientSourceDetailResult>>;
  /** Details a newer overview row outdated; an open page shows one until its newer detail comes. */
  readonly outdatedDetails: Readonly<Record<string, ScientSourceDetailResult>>;
  readonly zoteroStatus: ZoteroConnectionStatus | null;
  readonly library: ZoteroLibraryPage | null;
  /** The references "Import all" or "Import collection" brings, whatever the search shows. */
  readonly zoteroScopeTotal: number | null;
  readonly zoteroCollections: ReadonlyArray<ZoteroCollection>;
  readonly zoteroScope: ZoteroImportScope;
  /** The Zotero group being browsed; null for My Library. */
  readonly zoteroGroupId: string | null;
  readonly preflight: ScientSourcesPreflightResult | null;
  readonly preflightAdapter: "zotero" | "local-files" | null;
  readonly operation: ScientSourceImportOperation | null;
  /** An import, its review, cancel or retry runs. Reads never set it. */
  readonly busy: boolean;
  /** Removals under way; counted, so one ending cannot release another. */
  readonly removals: number;
  readonly importPreparation: ImportPreparation | null;
  readonly checkingZotero: boolean;
  readonly zoteroCheckFeedback: string | null;
  readonly cancelling: boolean;
  /** The failure of an action the person took. */
  readonly error: string | null;
  /** Runs the action that failed again, when it can be; always paired with `error`. */
  readonly errorRetry: (() => Promise<unknown>) | null;
  /** The newest overview read's failure; kept apart so a refresh cannot erase an action's error. */
  readonly overviewError: string | null;
  readonly readingOverrides: Readonly<Record<string, ReadingOverride>>;
}

export const initialSourcesWorkflowState: SourcesWorkflowState = {
  request: 0,
  overviewRequest: 0,
  overviewSettled: 0,
  zoteroRequest: 0,
  zoteroSettled: 0,
  overview: null,
  overviewContext: null,
  sourceDetails: {},
  outdatedDetails: {},
  zoteroStatus: null,
  library: null,
  zoteroScopeTotal: null,
  zoteroCollections: [],
  zoteroScope: { kind: "library" },
  zoteroGroupId: null,
  preflight: null,
  preflightAdapter: null,
  operation: null,
  busy: false,
  removals: 0,
  importPreparation: null,
  checkingZotero: false,
  zoteroCheckFeedback: null,
  cancelling: false,
  error: null,
  errorRetry: null,
  overviewError: null,
  readingOverrides: {},
};

export type SourcesWorkflowAction =
  | {
      readonly type: "contextReset";
      readonly request: number;
      readonly overviewRequest: number;
      readonly zoteroRequest: number;
    }
  | { readonly type: "requestStarted"; readonly request: number }
  | { readonly type: "overviewRequestStarted"; readonly request: number }
  | { readonly type: "overviewFailed"; readonly request: number; readonly error: string }
  | { readonly type: "zoteroRequestStarted"; readonly request: number }
  | { readonly type: "zoteroRequestSettled"; readonly request: number }
  | {
      readonly type: "overviewArrived";
      readonly request: number;
      readonly overview: ScientSourcesOverviewResult;
      readonly context: string;
    }
  | {
      readonly type: "sourceDetailArrived";
      readonly sourceId: string;
      readonly detail: ScientSourceDetailResult;
      readonly atDetailFetch: number;
    }
  | { readonly type: "sourceRecordAccepted"; readonly record: ScientSourceDetailResult }
  | { readonly type: "sourceRemoved"; readonly sourceId: string }
  | {
      readonly type: "readingStateArrived";
      readonly result: ScientSourcesReadingStateResult;
      readonly atDetailFetch: number;
    }
  | {
      readonly type: "zoteroStatusArrived";
      readonly status: ZoteroConnectionStatus;
      readonly feedback: string | null;
    }
  | {
      readonly type: "zoteroLibraryArrived";
      readonly request: number;
      readonly query: string;
      readonly page: ZoteroLibraryPage;
    }
  | { readonly type: "zoteroLibrarySeeded"; readonly page: ZoteroLibraryPage }
  | { readonly type: "zoteroScopeChanged"; readonly scope: ZoteroImportScope }
  | { readonly type: "zoteroGroupChanged"; readonly groupId: string | null }
  | {
      readonly type: "zoteroCollectionsArrived";
      readonly collections: ReadonlyArray<ZoteroCollection>;
    }
  | { readonly type: "zoteroLibraryClosed" }
  | { readonly type: "zoteroStatusDismissed" }
  | { readonly type: "zoteroCheckFeedbackChanged"; readonly feedback: string | null }
  | { readonly type: "importReviewDismissed" }
  | { readonly type: "operationCleared" }
  | {
      readonly type: "importPreparationChanged";
      readonly preparation: ImportPreparation | null;
      readonly error?: string | null;
    }
  | {
      readonly type: "preflightArrived";
      readonly request: number;
      readonly preflight: ScientSourcesPreflightResult;
      readonly adapter: "zotero" | "local-files";
    }
  | {
      readonly type: "operationArrived";
      readonly request: number;
      readonly operation: ScientSourceImportOperation;
      readonly clearLibrary?: boolean;
      readonly clearPreflight?: boolean;
    }
  | { readonly type: "busyChanged"; readonly busy: boolean }
  | { readonly type: "removalStarted" }
  | { readonly type: "removalSettled" }
  | { readonly type: "cancellingChanged"; readonly cancelling: boolean }
  | { readonly type: "checkingZoteroChanged"; readonly checking: boolean }
  | {
      readonly type: "errorArrived";
      readonly error: string | null;
      readonly retry?: () => Promise<unknown>;
    }
  | { readonly type: "errorCleared" };

/** A response belongs to the present only if its lane token is still current. */
function isCurrent(state: SourcesWorkflowState, request: number): boolean {
  return request === state.request;
}

type OverviewRow = ScientSourcesOverviewResult["records"][number];

/** A library server's row: its keys are this project's pins. */
const isLibraryRow = (row: OverviewRow | undefined): boolean => row?.pinned !== undefined;

/**
 * The row a fresh overview would list for an accepted record: the server's own summary of it, with
 * what the record does not carry kept from the row. Categories live apart from the record and are
 * shown only while the identifiers they were looked up by stay the same.
 */
function acceptRecordIntoOverview(
  overview: ScientSourcesOverviewResult,
  record: ScientSourceDetailResult,
): ScientSourcesOverviewResult {
  const recordIndex = overview.records.findIndex((entry) => entry.sourceId === record.sourceId);
  if (recordIndex === -1) return overview;
  const records = [...overview.records];
  const row = overview.records[recordIndex];
  const { citationKey: _recordKey, ...summary } = scientSourceSummaryFromRecord(record);
  const citationKey = isLibraryRow(row)
    ? row?.citationKey
    : (record.citationKey ?? row?.citationKey);
  const categories =
    row?.categories &&
    scientSourceCategoryBasis(row.identifiers) === scientSourceCategoryBasis(record.identifiers)
      ? row.categories
      : undefined;
  records[recordIndex] = {
    ...summary,
    ...(citationKey ? { citationKey } : {}),
    ...(categories ? { categories } : {}),
    ...libraryFields(record, row),
  };
  return { ...overview, records };
}

type ReadingChange = Partial<
  Pick<ScientSourcesReadingStateResult["sources"][number], "outcome" | "readingStatus" | "starred">
>;

/** A landed reading change, kept until an overview that started after it, and applied only to reads that started before it. */
type ReadingOverride = ReadingChange & {
  readonly atOverviewRequest: number;
  readonly atDetailFetch: number;
};

type LibraryFields = Pick<
  ScientSourceDetailResult,
  "pinned" | "projectNote" | "fromSnapshot" | "readingStatus" | "starred" | "alsoCitedAs"
>;
const LIBRARY_FIELDS = [
  "pinned",
  "projectNote",
  "fromSnapshot",
  "readingStatus",
  "starred",
] as const;

/** A library server's row fields: from the record where it carries them, its keys from the row. */
function libraryFields(record: LibraryFields, row: LibraryFields | undefined): LibraryFields {
  const alsoCitedAs = row?.alsoCitedAs;
  return {
    ...Object.fromEntries(
      LIBRARY_FIELDS.flatMap((key) =>
        key in record ? [[key, record[key]]] : row && key in row ? [[key, row[key]]] : [],
      ),
    ),
    ...(alsoCitedAs ? { alsoCitedAs } : {}),
  };
}

/**
 * Edit results other than the personal note's own leave the personal note out; the one on screen
 * stays. Reading state changes no revision, so it is kept from the details shown.
 */
function keepPersonalFields(
  record: ScientSourceDetailResult,
  shown: ScientSourceDetailResult | undefined,
): ScientSourceDetailResult {
  if (!shown) return record;
  return {
    ...(shown.readingStatus !== undefined && !("readingStatus" in record)
      ? { readingStatus: shown.readingStatus }
      : {}),
    ...(shown.starred !== undefined && !("starred" in record) ? { starred: shown.starred } : {}),
    ...record,
    ...("personalNote" in shown && !("personalNote" in record)
      ? { personalNote: shown.personalNote ?? null }
      : {}),
  };
}

function withReadingState<
  T extends {
    readonly sourceId: string;
    readonly readingStatus?: unknown;
    readonly starred?: unknown;
  },
>(record: T, changes: ReadonlyMap<string, ReadingChange>): T {
  const change = changes.get(record.sourceId);
  if (!change || change.outcome === "not-found" || record.readingStatus === undefined) {
    return record;
  }
  return {
    ...record,
    ...(change.readingStatus !== undefined ? { readingStatus: change.readingStatus } : {}),
    ...(change.starred !== undefined ? { starred: change.starred } : {}),
  };
}

/**
 * The pin and its project note change without the record's revision, so a detail read before
 * either changed is read again.
 */
export function samePinState(row: OverviewRow, detail: ScientSourceDetailResult): boolean {
  return (
    !isLibraryRow(row) ||
    ((row.pinned !== false) === (detail.pinned !== false) &&
      (row.projectNote ?? null) === (detail.projectNote ?? null))
  );
}

function pruneSourceDetails(
  state: Pick<SourcesWorkflowState, "sourceDetails" | "outdatedDetails">,
  overview: ScientSourcesOverviewResult,
): Pick<SourcesWorkflowState, "sourceDetails" | "outdatedDetails"> {
  const rows = new Map(overview.records.map((entry) => [entry.sourceId, entry]));
  const sourceDetails: Record<string, ScientSourceDetailResult> = {};
  const outdatedDetails: Record<string, ScientSourceDetailResult> = {};
  for (const [sourceId, detail] of Object.entries(state.outdatedDetails)) {
    if (rows.has(sourceId)) outdatedDetails[sourceId] = detail;
  }
  for (const [sourceId, detail] of Object.entries(state.sourceDetails)) {
    const summary = rows.get(sourceId);
    if (!summary) continue;
    if (summary.revision === detail.revision && samePinState(summary, detail)) {
      sourceDetails[sourceId] = withSummaryReadingState(detail, summary);
    } else {
      outdatedDetails[sourceId] = detail;
    }
  }
  return { sourceDetails, outdatedDetails };
}

function withoutOutdated(
  details: SourcesWorkflowState["outdatedDetails"],
  sourceId: string,
): SourcesWorkflowState["outdatedDetails"] {
  if (!(sourceId in details)) return details;
  const { [sourceId]: _outdated, ...rest } = details;
  return rest;
}

/** The newest reading change wins over an answer to a read that started before it. */
function withReadingOverride<
  A extends {
    readonly sourceId: string;
    readonly readingStatus?: unknown;
    readonly starred?: unknown;
  },
>(record: A, overrides: Readonly<Record<string, ReadingOverride>>, atDetailFetch?: number): A {
  const override = overrides[record.sourceId];
  if (!override || (atDetailFetch !== undefined && atDetailFetch > override.atDetailFetch)) {
    return record;
  }
  return withReadingState(record, new Map([[record.sourceId, override]]));
}

/** Reading state changes no revision, so a kept detail takes it from the newer overview. */
function withSummaryReadingState(
  detail: ScientSourceDetailResult,
  summary: OverviewRow,
): ScientSourceDetailResult {
  if (
    summary.readingStatus === undefined ||
    (summary.readingStatus === detail.readingStatus && summary.starred === detail.starred)
  ) {
    return detail;
  }
  return {
    ...detail,
    readingStatus: summary.readingStatus,
    ...(summary.starred !== undefined ? { starred: summary.starred } : {}),
  };
}

/**
 * The details shown for a source: the cached detail at the overview row's revision. Pins change
 * without a revision, so this project's keys come from the latest overview row alone, never from a
 * detail answer, which may have been read before the newest pin change. A review record served
 * from the review's snapshot has no row; its detail is shown as read.
 */
export function shownSourceRecord(
  state: Pick<SourcesWorkflowState, "overview" | "sourceDetails">,
  sourceId: string,
): ScientSourceDetailResult | null {
  const row = state.overview?.records.find((record) => record.sourceId === sourceId);
  const detail = state.sourceDetails[sourceId];
  if (!row && detail?.label === "From this review's snapshot") return detail;
  if (!row || !detail || detail.revision !== row.revision || !samePinState(row, detail)) {
    return null;
  }
  if (!isLibraryRow(row)) return detail;
  if (
    row.citationKey === detail.citationKey &&
    (row.alsoCitedAs ?? []).join("\0") === (detail.alsoCitedAs ?? []).join("\0")
  ) {
    return detail;
  }
  const { citationKey: _key, alsoCitedAs: _others, ...rest } = detail;
  return {
    ...rest,
    ...(row.citationKey ? { citationKey: row.citationKey } : {}),
    ...(row.alsoCitedAs ? { alsoCitedAs: row.alsoCitedAs } : {}),
  };
}

/**
 * The details an open page keeps showing while a newer one loads: a detail the latest overview
 * outdated, for a source still listed. Its actions answer "stale" until the newer detail arrives.
 */
export function heldSourceRecord(
  state: Pick<SourcesWorkflowState, "overview" | "outdatedDetails">,
  sourceId: string,
): ScientSourceDetailResult | null {
  const listed = state.overview?.records.some((record) => record.sourceId === sourceId);
  return listed ? (state.outdatedDetails[sourceId] ?? null) : null;
}

export function sourcesWorkflowReducer(
  state: SourcesWorkflowState,
  action: SourcesWorkflowAction,
): SourcesWorkflowState {
  switch (action.type) {
    case "contextReset": {
      // A new project context invalidates every in-flight request at once.
      return {
        ...initialSourcesWorkflowState,
        request: action.request,
        overviewRequest: action.overviewRequest,
        overviewSettled: action.overviewRequest,
        zoteroRequest: action.zoteroRequest,
        zoteroSettled: action.zoteroRequest,
      };
    }
    case "requestStarted":
      return { ...state, request: action.request };
    case "overviewRequestStarted":
      return { ...state, overviewRequest: action.request };
    case "overviewFailed":
      if (action.request !== state.overviewRequest) return state;
      return { ...state, overviewSettled: action.request, overviewError: action.error };
    case "zoteroRequestStarted":
      return { ...state, zoteroRequest: action.request };
    case "zoteroRequestSettled":
      if (action.request !== state.zoteroRequest) return state;
      return { ...state, zoteroSettled: action.request };
    case "overviewArrived": {
      // Only the newest overview load wins; import progress and Zotero
      // browsing run on their own lanes and are unaffected by this check.
      if (action.request !== state.overviewRequest) return state;
      const pending = new Map(
        Object.entries(state.readingOverrides).filter(
          ([, override]) => override.atOverviewRequest >= action.request,
        ),
      );
      const overview =
        pending.size > 0
          ? {
              ...action.overview,
              records: action.overview.records.map((record) => withReadingState(record, pending)),
            }
          : action.overview;
      return {
        ...state,
        overview,
        overviewContext: action.context,
        overviewSettled: action.request,
        overviewError: null,
        ...pruneSourceDetails(state, overview),
        operation: overview.activeOperation ?? state.operation,
        readingOverrides: Object.fromEntries(
          Object.entries(state.readingOverrides).filter(
            ([, override]) => override.atOverviewRequest >= action.request,
          ),
        ),
      };
    }
    case "sourceDetailArrived": {
      return {
        ...state,
        outdatedDetails: withoutOutdated(state.outdatedDetails, action.sourceId),
        sourceDetails: {
          ...state.sourceDetails,
          [action.sourceId]: withReadingOverride(
            action.detail,
            state.readingOverrides,
            action.atDetailFetch,
          ),
        },
      };
    }
    case "sourceRecordAccepted": {
      // No reading override here: the record was read after this window's own write,
      // so an older override would mask fresher server state.
      const record = action.record;
      return {
        ...state,
        outdatedDetails: withoutOutdated(state.outdatedDetails, record.sourceId),
        sourceDetails: {
          ...state.sourceDetails,
          [record.sourceId]: keepPersonalFields(record, state.sourceDetails[record.sourceId]),
        },
        ...(state.overview ? { overview: acceptRecordIntoOverview(state.overview, record) } : {}),
      };
    }
    case "sourceRemoved": {
      const sourceDetails = { ...state.sourceDetails };
      delete sourceDetails[action.sourceId];
      return {
        ...state,
        sourceDetails,
        outdatedDetails: withoutOutdated(state.outdatedDetails, action.sourceId),
        overview: state.overview
          ? {
              ...state.overview,
              records: state.overview.records.filter(
                (record) => record.sourceId !== action.sourceId,
              ),
              recordDiagnostics: state.overview.recordDiagnostics.filter(
                (entry) => entry.sourceId !== action.sourceId,
              ),
            }
          : state.overview,
      };
    }
    case "readingStateArrived": {
      const changes = new Map(action.result.sources.map((entry) => [entry.sourceId, entry]));
      const readingOverrides = { ...state.readingOverrides };
      for (const entry of action.result.sources) {
        if (entry.outcome === "not-found") continue;
        if (entry.readingStatus === undefined && entry.starred === undefined) continue;
        readingOverrides[entry.sourceId] = {
          ...readingOverrides[entry.sourceId],
          ...(entry.readingStatus !== undefined ? { readingStatus: entry.readingStatus } : {}),
          ...(entry.starred !== undefined ? { starred: entry.starred } : {}),
          atOverviewRequest: state.overviewRequest,
          atDetailFetch: action.atDetailFetch,
        };
      }
      return {
        ...state,
        readingOverrides,
        sourceDetails: Object.fromEntries(
          Object.entries(state.sourceDetails).map(([sourceId, detail]) => [
            sourceId,
            withReadingState(detail, changes),
          ]),
        ),
        overview: state.overview
          ? {
              ...state.overview,
              records: state.overview.records.map((record) => withReadingState(record, changes)),
            }
          : state.overview,
      };
    }
    case "zoteroStatusArrived":
      return {
        ...state,
        zoteroStatus: action.status,
        zoteroCheckFeedback: action.feedback,
      };
    case "zoteroLibraryArrived": {
      // Only the newest Zotero search wins; an overview refresh or import
      // progress cannot invalidate a browse response.
      if (action.request !== state.zoteroRequest) return state;
      const page = action.page;
      const zoteroScopeTotal =
        page.start === 0 && !action.query.trim() ? page.total : state.zoteroScopeTotal;
      if (page.start === 0 || !state.library) return { ...state, library: page, zoteroScopeTotal };
      const items = [...state.library.items];
      const seen = new Set(items.map((item) => item.sourceKey));
      for (const item of page.items) {
        if (!seen.has(item.sourceKey)) items.push(item);
      }
      return { ...state, library: { ...page, items, start: 0 } };
    }
    case "zoteroLibrarySeeded":
      // Local placeholder with no request behind it; never gated.
      return { ...state, library: action.page };
    case "zoteroScopeChanged":
      return { ...state, zoteroScope: action.scope, zoteroScopeTotal: null };
    case "zoteroGroupChanged":
      return {
        ...state,
        zoteroGroupId: action.groupId,
        zoteroCollections: [],
        zoteroScopeTotal: null,
      };
    case "zoteroCollectionsArrived":
      return { ...state, zoteroCollections: action.collections };
    case "zoteroLibraryClosed":
      return { ...state, library: null, zoteroScopeTotal: null };
    case "zoteroStatusDismissed":
      return { ...state, zoteroStatus: null, zoteroCheckFeedback: null };
    case "zoteroCheckFeedbackChanged":
      return { ...state, zoteroCheckFeedback: action.feedback };
    case "importReviewDismissed":
      return { ...state, preflight: null, preflightAdapter: null };
    case "operationCleared":
      // An intake flow is starting; drop any previous operation summary so it
      // cannot render alongside the new preparation banner.
      return { ...state, operation: null };
    case "importPreparationChanged":
      return {
        ...state,
        importPreparation: action.preparation,
        ...(action.error !== undefined ? { error: action.error, errorRetry: null } : {}),
      };
    case "preflightArrived": {
      if (!isCurrent(state, action.request)) return state;
      return {
        ...state,
        preflight: action.preflight,
        preflightAdapter: action.adapter,
        importPreparation: null,
      };
    }
    case "operationArrived": {
      if (!isCurrent(state, action.request)) return state;
      return {
        ...state,
        operation: action.operation,
        importPreparation: null,
        ...(action.clearLibrary ? { library: null } : {}),
        ...(action.clearPreflight ? { preflight: null, preflightAdapter: null } : {}),
      };
    }
    case "busyChanged":
      return { ...state, busy: action.busy };
    case "removalStarted":
      return { ...state, removals: state.removals + 1 };
    case "removalSettled":
      return { ...state, removals: Math.max(0, state.removals - 1) };
    case "cancellingChanged":
      return { ...state, cancelling: action.cancelling };
    case "checkingZoteroChanged":
      return { ...state, checkingZotero: action.checking };
    case "errorArrived":
      return { ...state, error: action.error, errorRetry: action.retry ?? null };
    case "errorCleared":
      return { ...state, error: null, errorRetry: null };
  }
}

export const emptyZoteroPage = (scope: ZoteroImportScope): ZoteroLibraryPage => ({
  scope,
  items: [],
  start: 0,
  nextStart: 0,
  total: 0,
  hasMore: false,
});

function singleImportedSourceId(operation: ScientSourceImportOperation): string | null {
  if (operation.items.length !== 1) return null;
  const item = operation.items[0];
  return item?.state === "imported" ? item.sourceId : null;
}

export function importOutcomeFromOperation(input: {
  readonly operation: ScientSourceImportOperation;
  readonly priorCounts?: ScientSourcesImportCounts;
  readonly revealSingleSource: boolean;
}): ScientSourcesImportOutcome {
  const counts = completedImportCounts(input.operation, input.priorCounts);
  return {
    kind:
      counts.imported > 0
        ? "imported"
        : counts.alreadyPresent > 0 && counts.reviewRequired === 0
          ? "already-present"
          : "review-required",
    operation: input.operation,
    sourceId: input.revealSingleSource ? singleImportedSourceId(input.operation) : null,
    existingSourceId: null,
    counts,
  };
}

export { preflightImportCounts as workflowPreflightImportCounts } from "./importOutcome";
export { reviewedImportCounts as workflowReviewedImportCounts } from "./importOutcome";
