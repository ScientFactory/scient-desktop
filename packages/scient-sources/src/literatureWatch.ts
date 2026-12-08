// @effect-diagnostics globalDate:off -- Watch files carry interoperable ISO days and timestamps.
import * as Schema from "effect/Schema";

import { ScientSourceActor } from "./model.ts";
import { normalizePersistentIdentifier } from "./normalize.ts";

const NonEmptyString = Schema.String.check(
  Schema.isTrimmed({ toJsonSchema: () => [{}, true] }),
  Schema.isNonEmpty(),
);
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Day = NonEmptyString.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));
/** Publication date keeping whatever precision the source reported: YYYY, YYYY-MM, or YYYY-MM-DD. */
const PublishedDate = NonEmptyString.check(Schema.isPattern(/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/u));
const Line = NonEmptyString.check(Schema.isMaxLength(600));
const Query = NonEmptyString.check(Schema.isMaxLength(4_000));

export const LiteratureWatchService = Schema.Literals(["pubmed", "openalex", "arxiv"]);
export type LiteratureWatchService = typeof LiteratureWatchService.Type;
export const LITERATURE_WATCH_SERVICES: ReadonlyArray<LiteratureWatchService> = [
  "pubmed",
  "openalex",
  "arxiv",
];

/** One query per service, written in that service's own syntax. */
export const LiteratureWatchQueries = Schema.Struct({
  pubmed: Schema.optionalKey(Query),
  openalex: Schema.optionalKey(Query),
  arxiv: Schema.optionalKey(Query),
});
export type LiteratureWatchQueries = typeof LiteratureWatchQueries.Type;

export const LiteratureWatchInstructions = Schema.Struct({
  request: NonEmptyString.check(Schema.isMaxLength(4_000)),
  details: Schema.optionalKey(NonEmptyString.check(Schema.isMaxLength(2_000))),
});
export type LiteratureWatchInstructions = typeof LiteratureWatchInstructions.Type;

export function sameLiteratureWatchSearch(
  left: { readonly request: string; readonly queries: LiteratureWatchQueries },
  right: { readonly request: string; readonly queries: LiteratureWatchQueries },
): boolean {
  return (
    left.request === right.request &&
    LITERATURE_WATCH_SERVICES.every((service) => left.queries[service] === right.queries[service])
  );
}

export const LiteratureWatchIds = Schema.Struct({
  doi: Schema.optionalKey(NonEmptyString),
  pmid: Schema.optionalKey(NonEmptyString),
  pmcid: Schema.optionalKey(NonEmptyString),
  arxiv: Schema.optionalKey(NonEmptyString),
  openalex: Schema.optionalKey(NonEmptyString),
});
export type LiteratureWatchIds = typeof LiteratureWatchIds.Type;

export const LiteratureWatchCandidate = Schema.Struct({
  candidateId: NonEmptyString,
  title: NonEmptyString.check(Schema.isMaxLength(2_000)),
  abstract: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(20_000))),
  /** The stored abstract was cut short by the server's ceiling. */
  abstractCut: Schema.optionalKey(Schema.Literal(true)),
  /** The authors' comment on an arXiv record, which often links code or names the venue. */
  comment: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1_000))),
  authors: Schema.Array(NonEmptyString).check(Schema.isMaxLength(12)),
  authorCount: Count,
  venue: Schema.optionalKey(NonEmptyString),
  published: Schema.optionalKey(PublishedDate),
  ids: LiteratureWatchIds,
  services: Schema.Array(LiteratureWatchService).check(Schema.isMinLength(1)),
  kinds: Schema.optionalKey(Schema.Array(NonEmptyString).check(Schema.isMaxLength(12))),
  /** When this work already exists in the researcher's personal Library. */
  existingSourceId: Schema.optionalKey(NonEmptyString),
});
export type LiteratureWatchCandidate = typeof LiteratureWatchCandidate.Type;
export type LiteratureWatchFound = Omit<LiteratureWatchCandidate, "candidateId">;

/** Days from `from` to `to`, both included, in UTC. */
export const LiteratureWatchDaySpan = Schema.Struct({ from: Day, to: Day });
export type LiteratureWatchDaySpan = typeof LiteratureWatchDaySpan.Type;
const DaySpans = Schema.Array(LiteratureWatchDaySpan);

/**
 * One service in one run: `from`–`to` is its own window, `planned` adds days earlier runs owed.
 * `partial`: some planned days were not read (no room or time) or are `blocked`. `failed`: it
 * stopped answering. In a briefing, `waiting` and `blocked` are what it still owed afterwards.
 */
export const LiteratureWatchServiceRun = Schema.Struct({
  service: LiteratureWatchService,
  from: Day,
  to: Day,
  status: Schema.Literals(["complete", "partial", "failed"]),
  found: Count,
  total: Schema.optionalKey(Count),
  error: Schema.optionalKey(Line),
  planned: Schema.optionalKey(DaySpans),
  read: Schema.optionalKey(DaySpans),
  blocked: Schema.optionalKey(DaySpans),
  waiting: Schema.optionalKey(DaySpans),
  retrySpanDays: Schema.optionalKey(Count),
  /** This run read the days earlier runs left before its own window. */
  retryFirst: Schema.optionalKey(Schema.Literal(true)),
});
export type LiteratureWatchServiceRun = typeof LiteratureWatchServiceRun.Type;

/** A run between fetching and publishing; kept in `run.json` and removed on publish. */
export const LiteratureWatchRun = Schema.Struct({
  formatVersion: Schema.Literal(1),
  watchId: NonEmptyString,
  runId: NonEmptyString,
  startedAt: NonEmptyString,
  instructions: Schema.optionalKey(LiteratureWatchInstructions),
  queries: Schema.optionalKey(LiteratureWatchQueries),
  services: Schema.Array(LiteratureWatchServiceRun),
  alreadySeen: Count,
  candidates: Schema.Array(LiteratureWatchCandidate),
  /** How many candidates, in order, the agent has been given; only those count as screened. */
  delivered: Count,
  /** Candidate IDs whose abstract the server actually delivered to the agent in this run. */
  abstractReadIds: Schema.optionalKey(Schema.Array(NonEmptyString)),
  /** Candidate IDs whose full text the server actually delivered to the agent in this run. */
  fullTextReadIds: Schema.optionalKey(Schema.Array(NonEmptyString)),
  /** The watch's `revision` the run searched with; a run from before an edit cannot publish. */
  revision: Schema.optionalKey(Count),
  /**
   * The newest briefing when the run was planned. A run planned before another one published
   * owes days that run already settled, so it can neither be resumed nor publish.
   */
  basedOn: Schema.optionalKey(NonEmptyString),
});
export type LiteratureWatchRun = typeof LiteratureWatchRun.Type;

const LITERATURE_WATCH_MAX_ITEMS = 40;

export const LiteratureWatchEvidence = Schema.Literals(["title", "abstract", "full-text"]);
export type LiteratureWatchEvidence = typeof LiteratureWatchEvidence.Type;

export const LiteratureWatchTriage = Schema.Struct({
  action: Schema.Literals(["kept", "dismissed"]),
  at: NonEmptyString,
  by: ScientSourceActor,
  sourceId: Schema.optionalKey(NonEmptyString),
});
export type LiteratureWatchTriage = typeof LiteratureWatchTriage.Type;

export const LiteratureWatchItem = Schema.Struct({
  candidate: LiteratureWatchCandidate,
  why: Line,
  details: Schema.Array(Line).check(Schema.isMaxLength(12)),
  evidence: LiteratureWatchEvidence,
  abstractExcerpt: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1_500))),
  triage: Schema.optionalKey(LiteratureWatchTriage),
  note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_000))),
  noteBy: Schema.optionalKey(ScientSourceActor),
});
export type LiteratureWatchItem = typeof LiteratureWatchItem.Type;

/** What one run showed, frozen on publish; only triage and notes change afterwards. */
export const LiteratureWatchBriefing = Schema.Struct({
  briefingId: NonEmptyString,
  publishedAt: NonEmptyString,
  instructions: Schema.optionalKey(LiteratureWatchInstructions),
  queries: Schema.optionalKey(LiteratureWatchQueries),
  services: Schema.Array(LiteratureWatchServiceRun),
  screened: Count,
  /** Candidates the agent never saw; their services keep their old days. */
  unscreened: Schema.optionalKey(Count),
  summary: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_400))),
  items: Schema.Array(LiteratureWatchItem).check(Schema.isMaxLength(LITERATURE_WATCH_MAX_ITEMS)),
  openedAt: Schema.optionalKey(NonEmptyString),
});
export type LiteratureWatchBriefing = typeof LiteratureWatchBriefing.Type;

/** Lightweight index entry stored in `watch.json` so listing never loads briefing bodies. */
export const LiteratureWatchBriefingSummary = Schema.Struct({
  briefingId: NonEmptyString,
  publishedAt: NonEmptyString,
  itemCount: Count,
  screened: Count,
  unscreened: Schema.optionalKey(Count),
  incomplete: Schema.optionalKey(Schema.Literal(true)),
  openedAt: Schema.optionalKey(NonEmptyString),
  keptCount: Count,
  dismissedCount: Count,
});
export type LiteratureWatchBriefingSummary = typeof LiteratureWatchBriefingSummary.Type;

/** The first this many items are featured in the briefing; the rest show as more matches. */
export const LITERATURE_WATCH_FEATURED_ITEMS = 8;

/** A work a run already judged, by every identity key it had, so no later run shows it again. */
export const LiteratureWatchSeen = Schema.Struct({
  keys: Schema.Array(NonEmptyString).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
  fate: Schema.Literals(["shown", "passed"]),
  runId: NonEmptyString,
});
export type LiteratureWatchSeen = typeof LiteratureWatchSeen.Type;

export const LiteratureWatchSeenFile = Schema.Struct({
  formatVersion: Schema.Literal(1),
  entries: Schema.Array(LiteratureWatchSeen),
});
export type LiteratureWatchSeenFile = typeof LiteratureWatchSeenFile.Type;

export const LiteratureWatchDefinition = Schema.Struct({
  title: NonEmptyString.check(Schema.isMaxLength(200)),
  ...LiteratureWatchInstructions.fields,
  queries: LiteratureWatchQueries,
  everyDays: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 31 })),
});
export type LiteratureWatchDefinition = typeof LiteratureWatchDefinition.Type;

export const LiteratureWatchSettingsPatch = Schema.Struct({
  title: Schema.optionalKey(LiteratureWatchDefinition.fields.title),
  request: Schema.optionalKey(LiteratureWatchDefinition.fields.request),
  details: Schema.optionalKey(Schema.NullOr(LiteratureWatchDefinition.fields.details.schema)),
  queries: Schema.optionalKey(LiteratureWatchQueries),
  everyDays: Schema.optionalKey(LiteratureWatchDefinition.fields.everyDays),
});
export type LiteratureWatchSettingsPatch = typeof LiteratureWatchSettingsPatch.Type;

/** One service's days still owed, as sorted, merged spans. */
export const LiteratureWatchUnread = Schema.Struct({
  /** Days a run planned but could not read: no room, no time, or the service failed. */
  pending: DaySpans,
  /** Days with more papers than one run can read; read again only after the query changes. */
  blocked: DaySpans,
  /** A timed-out span is retried in smaller pieces. */
  retrySpanDays: Schema.optionalKey(Count),
  /** The next run reads pending days before its own window; runs take turns while days wait. */
  retryFirst: Schema.optionalKey(Schema.Literal(true)),
});
export type LiteratureWatchUnread = typeof LiteratureWatchUnread.Type;

/** Explicit server-recorded run status, decoupled from scheduler heuristics. */
export const LiteratureWatchLastRun = Schema.Struct({
  runId: NonEmptyString,
  status: Schema.Literals(["running", "published", "failed"]),
  startedAt: NonEmptyString,
  finishedAt: Schema.optionalKey(NonEmptyString),
  error: Schema.optionalKey(Line),
  briefingId: Schema.optionalKey(NonEmptyString),
});
export type LiteratureWatchLastRun = typeof LiteratureWatchLastRun.Type;

/** Compact watch header stored in `watches/<id>/watch.json` (~2–4 KB). */
export const LiteratureWatchHeader = Schema.Struct({
  formatVersion: Schema.Literal(2),
  watchId: NonEmptyString,
  ...LiteratureWatchDefinition.fields,
  paused: Schema.optionalKey(Schema.Literal(true)),
  /** Raised whenever what the watch searches for changes. */
  revision: Schema.optionalKey(Count),
  /** The thread settings its scheduled runs use, in the server's own contract shape. */
  runner: Schema.optionalKey(Schema.Unknown),
  /** Per service, the newest day a published run set out to search. */
  covered: Schema.Struct({
    pubmed: Schema.optionalKey(Day),
    openalex: Schema.optionalKey(Day),
    arxiv: Schema.optionalKey(Day),
  }),
  /** Per service, the days still owed: waiting for a later run, or blocked until the query changes. */
  unread: Schema.optionalKey(
    Schema.Struct({
      pubmed: Schema.optionalKey(LiteratureWatchUnread),
      openalex: Schema.optionalKey(LiteratureWatchUnread),
      arxiv: Schema.optionalKey(LiteratureWatchUnread),
    }),
  ),
  lastRun: Schema.optionalKey(LiteratureWatchLastRun),
  briefingIndex: Schema.Array(LiteratureWatchBriefingSummary),
  createdAt: NonEmptyString,
  createdBy: ScientSourceActor,
  updatedAt: NonEmptyString,
});
export type LiteratureWatchHeader = typeof LiteratureWatchHeader.Type;

/** Legacy v1 single-file watch format, supported transparently on read/migrate. */
export const LegacyLiteratureWatchV1 = Schema.Struct({
  formatVersion: Schema.Literal(1),
  watchId: NonEmptyString,
  ...LiteratureWatchDefinition.fields,
  paused: Schema.optionalKey(Schema.Literal(true)),
  revision: Schema.optionalKey(Count),
  runner: Schema.optionalKey(Schema.Unknown),
  covered: Schema.Struct({
    pubmed: Schema.optionalKey(Day),
    openalex: Schema.optionalKey(Day),
    arxiv: Schema.optionalKey(Day),
  }),
  unread: Schema.optionalKey(
    Schema.Struct({
      pubmed: Schema.optionalKey(LiteratureWatchUnread),
      openalex: Schema.optionalKey(LiteratureWatchUnread),
      arxiv: Schema.optionalKey(LiteratureWatchUnread),
    }),
  ),
  seen: Schema.Array(LiteratureWatchSeen),
  briefings: Schema.Array(LiteratureWatchBriefing),
  createdAt: NonEmptyString,
  createdBy: ScientSourceActor,
  updatedAt: NonEmptyString,
});
export type LegacyLiteratureWatchV1 = typeof LegacyLiteratureWatchV1.Type;

/** Query dry-run result for one service. */
export const LiteratureWatchServiceProbe = Schema.Struct({
  service: LiteratureWatchService,
  status: Schema.Literals(["ok", "error"]),
  from: Day,
  to: Day,
  count: Schema.optionalKey(Count),
  sampleTitles: Schema.Array(NonEmptyString),
  error: Schema.optionalKey(Line),
});
export type LiteratureWatchServiceProbe = typeof LiteratureWatchServiceProbe.Type;

const SCHEDULED_TASK_PREFIX = "scheduled-task:";

/** One scheduled task per watch, named after it, so a lost task is rebuilt rather than duplicated. */
export const literatureWatchScheduledTaskId = (watchId: string) =>
  `${SCHEDULED_TASK_PREFIX}${watchId}`;

/** The watch a scheduled task runs, or null for any other task. */
export function literatureWatchOfScheduledTask(taskId: string): string | null {
  return taskId.startsWith(`${SCHEDULED_TASK_PREFIX}watch-`)
    ? taskId.slice(SCHEDULED_TASK_PREFIX.length)
    : null;
}

/** A first run looks back this far, so the first briefing doubles as a preview. */
const LITERATURE_WATCH_FIRST_DAYS = 30;
/**
 * OpenAlex filters only by publication date without a paid plan, and papers reach it weeks after
 * that date; every run reads this many days back and the seen ledger drops what was judged.
 */
const LITERATURE_WATCH_OPENALEX_DAYS = 30;
/** PubMed and arXiv records land a little late in their own date fields. */
const OVERLAP_DAYS = 2;
const LITERATURE_WATCH_KEPT_BRIEFINGS = 52;
/** About a year of a busy watch; older entries are past every service's rescan. */
const LITERATURE_WATCH_KEPT_SEEN = 60_000;

function literatureWatchBriefingIncomplete(
  briefing: Pick<LiteratureWatchBriefing, "services" | "unscreened">,
): boolean {
  if ((briefing.unscreened ?? 0) > 0) return true;
  if (briefing.services.length === 0) return true;
  return briefing.services.some(
    (service) =>
      service.status !== "complete" ||
      (service.waiting?.length ?? 0) > 0 ||
      (service.blocked?.length ?? 0) > 0,
  );
}

export function summarizeLiteratureWatchBriefing(
  briefing: LiteratureWatchBriefing,
): LiteratureWatchBriefingSummary {
  const incomplete = literatureWatchBriefingIncomplete(briefing);
  let keptCount = 0;
  let dismissedCount = 0;
  for (const item of briefing.items) {
    if (item.triage?.action === "kept") keptCount += 1;
    else if (item.triage?.action === "dismissed") dismissedCount += 1;
  }
  return {
    briefingId: briefing.briefingId,
    publishedAt: briefing.publishedAt,
    itemCount: briefing.items.length,
    screened: briefing.screened,
    ...(briefing.unscreened ? { unscreened: briefing.unscreened } : {}),
    ...(incomplete ? { incomplete: true as const } : {}),
    ...(briefing.openedAt ? { openedAt: briefing.openedAt } : {}),
    keptCount,
    dismissedCount,
  };
}

/** Unread count is unopened briefings (including quiet or incomplete weeks so nothing is hidden). */
export function literatureWatchUnreadCount(
  briefings: ReadonlyArray<Pick<LiteratureWatchBriefingSummary, "openedAt">>,
): number {
  return briefings.reduce((count, entry) => count + (entry.openedAt ? 0 : 1), 0);
}

function literatureWatchDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

function daysBefore(day: string, days: number): string {
  return literatureWatchDay(new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000));
}

const DAY_MS = 86_400_000;
const dayIndex = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

/** Sorted spans with overlapping and touching ones joined. */
export function literatureWatchSpans(
  spans: ReadonlyArray<LiteratureWatchDaySpan>,
): ReadonlyArray<LiteratureWatchDaySpan> {
  const joined: LiteratureWatchDaySpan[] = [];
  for (const span of spans.toSorted((left, right) => left.from.localeCompare(right.from))) {
    const last = joined.at(-1);
    if (last && dayIndex(span.from) <= dayIndex(last.to) + 1) {
      if (span.to > last.to) joined[joined.length - 1] = { from: last.from, to: span.to };
    } else joined.push({ from: span.from, to: span.to });
  }
  return joined;
}

/** The days of `spans` that are in none of `removed`. */
export function literatureWatchSpansWithout(
  spans: ReadonlyArray<LiteratureWatchDaySpan>,
  removed: ReadonlyArray<LiteratureWatchDaySpan>,
): ReadonlyArray<LiteratureWatchDaySpan> {
  let rest = literatureWatchSpans(spans);
  for (const cut of literatureWatchSpans(removed)) {
    rest = rest.flatMap((span) => {
      if (cut.to < span.from || cut.from > span.to) return [span];
      return [
        ...(cut.from > span.from ? [{ from: span.from, to: daysBefore(cut.from, 1) }] : []),
        ...(cut.to < span.to ? [{ from: daysBefore(cut.to, -1), to: span.to }] : []),
      ];
    });
  }
  return rest;
}

export const literatureWatchSpanDays = (spans: ReadonlyArray<LiteratureWatchDaySpan>) =>
  spans.reduce((sum, span) => sum + dayIndex(span.to) - dayIndex(span.from) + 1, 0);

/** A service keeps at most this many spans of owed days in its watch file. */
const KEPT_UNREAD_SPANS = 128;

/**
 * Past the limit, the two spans nearest each other join. That only adds days already read, which a
 * later run reads again, so no owed day is ever dropped. Blocked days are kept exact: joining them
 * would block the days between.
 */
function boundedSpans(spans: ReadonlyArray<LiteratureWatchDaySpan>) {
  const bounded = [...literatureWatchSpans(spans)];
  while (bounded.length > KEPT_UNREAD_SPANS) {
    let nearest = 0;
    for (let index = 1; index < bounded.length - 1; index += 1) {
      const gap = dayIndex(bounded[index + 1]!.from) - dayIndex(bounded[index]!.to);
      if (gap < dayIndex(bounded[nearest + 1]!.from) - dayIndex(bounded[nearest]!.to)) {
        nearest = index;
      }
    }
    bounded.splice(nearest, 2, { from: bounded[nearest]!.from, to: bounded[nearest + 1]!.to });
  }
  return bounded;
}

/** The regular days a run searches one service, inclusive. */
function literatureWatchWindow(
  watch: Pick<LiteratureWatchHeader, "covered" | "createdAt">,
  service: LiteratureWatchService,
  now: Date,
): LiteratureWatchDaySpan {
  const to = literatureWatchDay(now);
  const first = daysBefore(
    [to, watch.createdAt.slice(0, 10)].toSorted()[0]!,
    LITERATURE_WATCH_FIRST_DAYS,
  );
  const covered = watch.covered[service];
  if (!covered) return { from: first, to };
  const back = service === "openalex" ? LITERATURE_WATCH_OPENALEX_DAYS : OVERLAP_DAYS;
  return { from: daysBefore([covered, to].toSorted()[0]!, back), to };
}

/** A span to search and whether it belongs to the run's own window or to days owed from before. */
export interface LiteratureWatchPlannedSpan extends LiteratureWatchDaySpan {
  readonly lane: "regular" | "retry";
}

/** What a run searches for one service. */
export interface LiteratureWatchRunPlan {
  readonly window: LiteratureWatchDaySpan;
  readonly spans: ReadonlyArray<LiteratureWatchPlannedSpan>;
  readonly retryFirst: boolean;
  readonly blocked?: ReadonlyArray<LiteratureWatchDaySpan>;
  readonly retrySpanDays?: number;
}

/**
 * What a run searches for one service: every owed day up to today, oldest first, and its window
 * less those and blocked days. While days wait, runs take turns at which lane goes first, so a
 * watch too busy for one run neither starves its new days nor its old ones.
 */
export function literatureWatchPlan(
  watch: Pick<LiteratureWatchHeader, "covered" | "createdAt" | "unread">,
  service: LiteratureWatchService,
  now: Date,
): LiteratureWatchRunPlan {
  const window = literatureWatchWindow(watch, service, now);
  const unread = watch.unread?.[service];
  const blocked = unread?.blocked ?? [];
  const retry = literatureWatchSpansWithout(unread?.pending ?? [], [
    ...blocked,
    { from: daysBefore(window.to, -1), to: "9999-12-31" },
  ]).map((span) => ({ ...span, lane: "retry" as const }));
  const regular = literatureWatchSpansWithout([window], [...blocked, ...retry]).map((span) => ({
    ...span,
    lane: "regular" as const,
  }));
  // OpenAlex reads its window newest first, so a full month leaves its oldest days owed.
  if (service === "openalex") regular.reverse();
  const retryFirst = unread?.retryFirst === true && retry.length > 0;
  return {
    window,
    spans: retryFirst ? [...retry, ...regular] : [...regular, ...retry],
    retryFirst,
    ...(blocked.length > 0 ? { blocked } : {}),
    ...(unread?.retrySpanDays ? { retrySpanDays: unread.retrySpanDays } : {}),
  };
}

function titleKey(title: string): string | null {
  const words = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return words.length >= 20 ? `title:${words.slice(0, 160).trim()}` : null;
}

/** Every key a work is known by: its identifiers, then its normalized title. */
function literatureWatchKeys(found: Pick<LiteratureWatchFound, "ids" | "title">): string[] {
  const keys: string[] = [];
  const { ids } = found;
  if (ids.doi) keys.push(normalizePersistentIdentifier("doi", ids.doi));
  if (ids.pmid) keys.push(normalizePersistentIdentifier("pmid", ids.pmid));
  if (ids.arxiv) keys.push(normalizePersistentIdentifier("arxiv", ids.arxiv));
  if (ids.openalex) keys.push(`openalex:${ids.openalex.trim().toUpperCase()}`);
  const title = titleKey(found.title);
  if (title) keys.push(title);
  return keys;
}

const isTitleKey = (key: string) => key.startsWith("title:");
const PAPER_SCHEMES = ["doi:", "pmid:", "arxiv:", "openalex:"];

/**
 * Both sides carry an identifier of one scheme and share none of it: two papers with one title,
 * such as an erratum and its article, or two preprints.
 */
function conflicting(left: ReadonlyArray<string>, right: ReadonlyArray<string>) {
  return PAPER_SCHEMES.some((scheme) => {
    const mine = left.filter((key) => key.startsWith(scheme));
    const theirs = right.filter((key) => key.startsWith(scheme));
    return mine.length > 0 && theirs.length > 0 && !mine.some((key) => theirs.includes(key));
  });
}

function mergeFound(into: LiteratureWatchFound, other: LiteratureWatchFound): LiteratureWatchFound {
  const { abstract: _abstract, abstractCut: _abstractCut, ...base } = { ...other, ...into };
  const text = (other.abstract?.length ?? 0) > (into.abstract?.length ?? 0) ? other : into;
  const existingSourceId = into.existingSourceId ?? other.existingSourceId;
  return {
    ...base,
    ids: { ...other.ids, ...into.ids },
    services: [...new Set([...into.services, ...other.services])],
    ...(text.abstract ? { abstract: text.abstract } : {}),
    ...(text.abstractCut ? { abstractCut: true as const } : {}),
    ...(existingSourceId ? { existingSourceId } : {}),
  };
}

/**
 * The run's candidates: the services' records merged by any shared key, without the works an
 * earlier run judged. Optionally tags papers already present in the researcher's personal Library.
 */
export function literatureWatchCandidates(
  found: ReadonlyArray<LiteratureWatchFound>,
  seen: ReadonlyArray<LiteratureWatchSeen>,
  existingByKey?: ReadonlyMap<string, string>,
): { readonly candidates: ReadonlyArray<LiteratureWatchCandidate>; readonly alreadySeen: number } {
  const judged = new Set(seen.flatMap((entry) => entry.keys.filter((key) => !isTitleKey(key))));
  const judgedByTitle = new Map<string, Array<ReadonlyArray<string>>>();
  for (const entry of seen) {
    const title = entry.keys.find(isTitleKey);
    if (!title) continue;
    const entries = judgedByTitle.get(title);
    if (entries) entries.push(entry.keys);
    else judgedByTitle.set(title, [entry.keys]);
  }
  const wasJudged = (record: LiteratureWatchFound) => {
    const keys = literatureWatchKeys(record);
    return keys.some((key) =>
      isTitleKey(key)
        ? (judgedByTitle.get(key) ?? []).some((entry) => !conflicting(keys, entry))
        : judged.has(key),
    );
  };
  const merged: LiteratureWatchFound[] = [];
  const byKey = new Map<string, number>();
  for (const record of found) {
    const keys = literatureWatchKeys(record);
    const index = keys
      .map((key) => ({ key, at: byKey.get(key) }))
      .find(
        ({ key, at }) =>
          at !== undefined &&
          (!isTitleKey(key) || !conflicting(keys, literatureWatchKeys(merged[at]!))),
      )?.at;
    if (index === undefined) {
      merged.push(record);
      for (const key of keys) byKey.set(key, merged.length - 1);
    } else {
      merged[index] = mergeFound(merged[index]!, record);
      for (const key of literatureWatchKeys(merged[index]!)) byKey.set(key, index);
    }
  }
  const fresh = merged.filter((record) => !wasJudged(record));
  return {
    candidates: fresh.map((record, index) => {
      let existingSourceId = record.existingSourceId;
      if (!existingSourceId && existingByKey && existingByKey.size > 0) {
        for (const key of literatureWatchKeys(record)) {
          if (isTitleKey(key)) continue;
          const match = existingByKey.get(key);
          if (match) {
            existingSourceId = match;
            break;
          }
        }
      }
      return {
        ...record,
        ...(existingSourceId ? { existingSourceId } : {}),
        candidateId: `c${index + 1}`,
      };
    }),
    alreadySeen: merged.length - fresh.length,
  };
}

/**
 * Extracts every candidate ID cited inside bracket groups like `[c1]`, `[c1, c2]`, or `[c1; c3]`.
 */
export function parseSummaryCitationGroups(text: string): ReadonlyArray<{
  readonly at: number;
  readonly raw: string;
  readonly ids?: ReadonlyArray<string>;
}> {
  const parts: Array<{
    readonly at: number;
    readonly raw: string;
    readonly ids?: ReadonlyArray<string>;
  }> = [];
  let from = 0;
  const groupPattern = /\[(c\d+(?:\s*[,;]\s*c\d+)*)\]/gu;
  for (const match of text.matchAll(groupPattern)) {
    const index = match.index;
    if (index > from) parts.push({ at: from, raw: text.slice(from, index) });
    const ids = match[1]!
      .split(/\s*[,;]\s*/u)
      .map((id) => id.trim())
      .filter(Boolean);
    parts.push({ at: index, raw: match[0], ids });
    from = index + match[0].length;
  }
  if (from < text.length) parts.push({ at: from, raw: text.slice(from) });
  return parts;
}

export interface LiteratureWatchPick {
  readonly candidateId: string;
  readonly why: string;
  readonly details: ReadonlyArray<string>;
  readonly evidence: LiteratureWatchEvidence;
}

// @effect-diagnostics-next-line extendsNativeError:off - The source stores are Promise-based; callers catch native errors.
export class LiteratureWatchPublishError extends Error {}

export interface PublishLiteratureWatchResult {
  readonly header: LiteratureWatchHeader;
  readonly briefing: LiteratureWatchBriefing;
  readonly seen: ReadonlyArray<LiteratureWatchSeen>;
  /** Briefing IDs evicted past `LITERATURE_WATCH_KEPT_BRIEFINGS`, for disk cleanup. */
  readonly evictedBriefingIds: ReadonlyArray<string>;
}

/** Freezes a run into an immutable briefing with server-enforced evidence and citation checks. */
export function publishLiteratureWatchRun(
  watch: LiteratureWatchHeader,
  seenBefore: ReadonlyArray<LiteratureWatchSeen>,
  run: LiteratureWatchRun,
  input: { readonly picks: ReadonlyArray<LiteratureWatchPick>; readonly summary?: string },
  now: Date,
): PublishLiteratureWatchResult {
  if (run.watchId !== watch.watchId) {
    throw new LiteratureWatchPublishError("This run belongs to another watch.");
  }
  if ((run.revision ?? 0) !== (watch.revision ?? 0)) {
    throw new LiteratureWatchPublishError(
      "The watch changed since this run began; start a new run.",
    );
  }
  if (run.basedOn !== watch.briefingIndex[0]?.briefingId) {
    throw new LiteratureWatchPublishError(
      "Another run published while this one searched; start a new run.",
    );
  }
  const today = literatureWatchDay(now);
  if (run.startedAt.slice(0, 10) > today || run.services.some(({ to }) => to > today)) {
    throw new LiteratureWatchPublishError(
      "This run was planned for a later date; start a new run.",
    );
  }
  if (input.picks.length > LITERATURE_WATCH_MAX_ITEMS) {
    throw new LiteratureWatchPublishError(
      `A briefing holds at most ${LITERATURE_WATCH_MAX_ITEMS} papers.`,
    );
  }
  const byId = new Map(run.candidates.map((candidate) => [candidate.candidateId, candidate]));
  const abstractRead = new Set(run.abstractReadIds ?? []);
  const fullTextRead = new Set(run.fullTextReadIds ?? []);
  const picked = new Set<string>();
  const items = input.picks.map((pick): LiteratureWatchItem => {
    const candidate = byId.get(pick.candidateId);
    if (!candidate || run.candidates.indexOf(candidate) >= run.delivered) {
      throw new LiteratureWatchPublishError(`${pick.candidateId} is not a candidate of this run.`);
    }
    if (picked.has(pick.candidateId)) {
      throw new LiteratureWatchPublishError(`${pick.candidateId} is picked twice.`);
    }
    if (pick.evidence === "full-text" && !fullTextRead.has(pick.candidateId)) {
      throw new LiteratureWatchPublishError(
        `${pick.candidateId} cannot claim full-text evidence because full text was not read in this run.`,
      );
    }
    if (pick.evidence === "abstract") {
      if (!candidate.abstract) {
        throw new LiteratureWatchPublishError(
          `${pick.candidateId} has no abstract; use evidence "title".`,
        );
      }
      if (!abstractRead.has(pick.candidateId)) {
        throw new LiteratureWatchPublishError(
          `${pick.candidateId} cannot claim abstract evidence before reading its abstract via scient_watch_run(abstractsFor).`,
        );
      }
    }
    picked.add(pick.candidateId);
    const { abstract, abstractCut: _abstractCut, comment: _comment, ...shown } = candidate;
    const abstractExcerpt =
      pick.evidence === "title" ? undefined : abstract?.trim().slice(0, 1_500).trimEnd();
    return {
      candidate: shown,
      why: pick.why,
      details: pick.details,
      evidence: pick.evidence,
      ...(abstractExcerpt ? { abstractExcerpt } : {}),
    };
  });

  const summary = input.summary?.trim();
  if (summary) {
    for (const part of parseSummaryCitationGroups(summary)) {
      for (const id of part.ids ?? []) {
        if (!picked.has(id)) {
          throw new LiteratureWatchPublishError(
            `Summary cites [${id}], which is not among the picked candidates.`,
          );
        }
      }
    }
  }

  const screened = run.candidates.slice(0, run.delivered);
  const unscreened = run.candidates.length - screened.length;
  const covered = { ...watch.covered };
  const unread = { ...watch.unread };
  const services = run.services.map((outcome): LiteratureWatchServiceRun => {
    const { service, to, planned } = outcome;
    if (!planned)
      throw new LiteratureWatchPublishError("This run is out of date; start a new run.");
    const read = unscreened > 0 ? [] : (outcome.read ?? []);
    const before = unread[service];
    const blocked = literatureWatchSpans([
      ...(before?.blocked ?? []),
      ...(unscreened > 0 ? [] : (outcome.blocked ?? [])),
    ]);
    const pending = boundedSpans(
      literatureWatchSpansWithout([...(before?.pending ?? []), ...planned], [...read, ...blocked]),
    );
    const previousDay = covered[service];
    covered[service] = previousDay && previousDay <= today && previousDay > to ? previousDay : to;
    const retrySpanDays = outcome.retrySpanDays ?? before?.retrySpanDays;
    if (pending.length === 0 && blocked.length === 0) delete unread[service];
    else
      unread[service] = {
        pending,
        blocked,
        ...(pending.length > 0 && retrySpanDays ? { retrySpanDays } : {}),
        ...(pending.length > 0 && outcome.retryFirst !== true ? { retryFirst: true as const } : {}),
      };
    const { blocked: _found, waiting: _waiting, retrySpanDays: _retrySpanDays, ...rest } = outcome;
    const waiting = literatureWatchSpansWithout(pending, blocked);
    return {
      ...rest,
      ...(waiting.length > 0 ? { waiting } : {}),
      ...(blocked.length > 0 ? { blocked } : {}),
    };
  });

  const publishedAt = now.toISOString();
  const briefing: LiteratureWatchBriefing = {
    briefingId: run.runId,
    publishedAt,
    ...(run.instructions ? { instructions: run.instructions } : {}),
    ...(run.queries ? { queries: run.queries } : {}),
    services,
    screened: screened.length,
    ...(unscreened > 0 ? { unscreened } : {}),
    ...(summary ? { summary } : {}),
    items,
  };
  const nextIndex = [summarizeLiteratureWatchBriefing(briefing), ...watch.briefingIndex];
  const keptIndex = nextIndex.slice(0, LITERATURE_WATCH_KEPT_BRIEFINGS);
  const evictedBriefingIds = nextIndex
    .slice(LITERATURE_WATCH_KEPT_BRIEFINGS)
    .map((entry) => entry.briefingId);
  const nextSeen = [
    ...seenBefore,
    ...screened.map((candidate): LiteratureWatchSeen => ({
      keys: literatureWatchKeys(candidate).slice(0, 6),
      fate: picked.has(candidate.candidateId) ? "shown" : "passed",
      runId: run.runId,
    })),
  ].slice(-LITERATURE_WATCH_KEPT_SEEN);

  const { unread: _unread, ...rest } = watch;
  const header: LiteratureWatchHeader = {
    ...rest,
    covered,
    ...(Object.keys(unread).length > 0 ? { unread } : {}),
    lastRun: {
      runId: run.runId,
      status: "published",
      startedAt: run.startedAt,
      finishedAt: publishedAt,
      briefingId: briefing.briefingId,
    },
    briefingIndex: keptIndex,
    updatedAt: publishedAt,
  };
  return { header, briefing, seen: nextSeen, evictedBriefingIds };
}

/**
 * After the topic or a query changes, the last month is read again and papers earlier runs passed
 * over are judged anew; papers already shown, and what the person did with them, stay. Days too
 * full to read are tried again under the new query; a service left out forgets its days.
 */
function retuneLiteratureWatchHeader(
  watch: LiteratureWatchHeader,
  now: Date,
): LiteratureWatchHeader {
  const today = literatureWatchDay(now);
  const back = daysBefore(today, LITERATURE_WATCH_FIRST_DAYS - OVERLAP_DAYS);
  const covered: Partial<Record<LiteratureWatchService, string>> = {};
  const unread: Partial<Record<LiteratureWatchService, LiteratureWatchUnread>> = {};
  for (const service of LITERATURE_WATCH_SERVICES) {
    if (!watch.queries[service]) continue;
    const day = watch.covered[service];
    if (day) covered[service] = day > back ? back : day;
    const owed = watch.unread?.[service];
    if (owed && (owed.pending.length > 0 || owed.blocked.length > 0)) {
      unread[service] = {
        pending: boundedSpans([...owed.pending, ...owed.blocked]),
        blocked: [],
        ...(owed.retryFirst ? { retryFirst: true as const } : {}),
      };
    }
  }
  const { unread: _unread, ...rest } = watch;
  return {
    ...rest,
    covered,
    ...(Object.keys(unread).length > 0 ? { unread } : {}),
  };
}

export function updateLiteratureWatchDefinition(
  watch: LiteratureWatchHeader,
  definition: LiteratureWatchDefinition,
  now: Date,
): { readonly header: LiteratureWatchHeader; readonly retuned: boolean } {
  const { details: _details, ...rest } = watch;
  const next: LiteratureWatchHeader = { ...rest, ...definition, updatedAt: now.toISOString() };
  if (sameLiteratureWatchSearch(watch, definition)) {
    return { header: next, retuned: false };
  }
  return {
    header: retuneLiteratureWatchHeader({ ...next, revision: (watch.revision ?? 0) + 1 }, now),
    retuned: true,
  };
}

/** Sets or clears what the person did with one item; the briefing itself does not change. */
export function triageLiteratureWatchBriefingItem(
  briefing: LiteratureWatchBriefing,
  candidateId: string,
  change: {
    readonly triage?: LiteratureWatchTriage | null;
    readonly note?: string | null;
    readonly noteBy?: ScientSourceActor;
  },
): LiteratureWatchBriefing {
  let found = false;
  const items = briefing.items.map((item) => {
    if (item.candidate.candidateId !== candidateId) return item;
    found = true;
    const { triage: _triage, note: _note, noteBy: _noteBy, ...rest } = item;
    const triage = change.triage === undefined ? item.triage : change.triage;
    const note = change.note === undefined ? item.note : change.note?.trim();
    const noteBy = change.note === undefined ? item.noteBy : change.noteBy;
    return {
      ...rest,
      ...(triage ? { triage } : {}),
      ...(note ? { note, ...(noteBy ? { noteBy } : {}) } : {}),
    };
  });
  if (!found) throw new LiteratureWatchPublishError("That paper is not in this briefing.");
  return { ...briefing, items };
}

/** What the person kept, dismissed, or noted lately across recent briefings. */
export function literatureWatchRecentTriage(
  briefings: ReadonlyArray<LiteratureWatchBriefing>,
  limit = 40,
) {
  return briefings
    .flatMap((briefing) => briefing.items)
    .filter((item) => item.triage || item.note)
    .toSorted((left, right) => (right.triage?.at ?? "").localeCompare(left.triage?.at ?? ""))
    .slice(0, limit)
    .map((item) => ({
      title: item.candidate.title,
      ...(item.triage ? { action: item.triage.action } : {}),
      ...(item.note ? { note: item.note, ...(item.noteBy ? { noteBy: item.noteBy } : {}) } : {}),
    }));
}

export function literatureWatchItemUrl(
  candidate: Pick<LiteratureWatchCandidate, "ids">,
): string | null {
  const { ids } = candidate;
  if (ids.doi) return `https://doi.org/${ids.doi}`;
  if (ids.arxiv) return `https://arxiv.org/abs/${ids.arxiv}`;
  if (ids.pmid) return `https://pubmed.ncbi.nlm.nih.gov/${ids.pmid}/`;
  if (ids.openalex) return `https://openalex.org/${ids.openalex}`;
  return null;
}

const SERVICE_LABEL: Record<LiteratureWatchService, string> = {
  pubmed: "PubMed",
  openalex: "OpenAlex",
  arxiv: "arXiv",
};

/** Standalone Markdown report for copying or exporting a briefing outside Scient. */
export function formatLiteratureWatchBriefingMarkdown(
  watch: Pick<LiteratureWatchHeader, "title" | "everyDays">,
  briefing: LiteratureWatchBriefing,
): string {
  const lines: string[] = [];
  const publishedDay = briefing.publishedAt.slice(0, 10);
  lines.push(`# ${watch.title}`);
  lines.push("");
  const coverage = briefing.services
    .map(
      (service) =>
        `${SERVICE_LABEL[service.service]} (${service.from} to ${service.to}, ${service.status})`,
    )
    .join(" · ");
  lines.push(
    `**Briefing date:** ${publishedDay}  |  **Screened:** ${briefing.screened}  |  **Selected:** ${briefing.items.length}`,
  );
  if (coverage) lines.push(`**Coverage:** ${coverage}`);
  if (briefing.unscreened) {
    lines.push(`**Note:** ${briefing.unscreened} candidate titles were not screened in this run.`);
  }
  lines.push("");

  if (briefing.summary) {
    lines.push("## What we learned");
    lines.push("");
    const idToNum = new Map(
      briefing.items.map((item, idx) => [item.candidate.candidateId, idx + 1]),
    );
    const renderedSummary = parseSummaryCitationGroups(briefing.summary)
      .map((part) => {
        if (!part.ids) return part.raw;
        const nums = part.ids
          .map((id) => idToNum.get(id))
          .filter((n): n is number => n !== undefined);
        return nums.length === part.ids.length ? `[${nums.join(", ")}]` : part.raw;
      })
      .join("");
    lines.push(renderedSummary);
    lines.push("");
  }

  lines.push("## Papers");
  lines.push("");
  if (briefing.items.length === 0) {
    lines.push("_No papers selected in this briefing._");
    lines.push("");
  } else {
    briefing.items.forEach((item, index) => {
      const { candidate } = item;
      const url = literatureWatchItemUrl(candidate);
      const titleHeading = url ? `[${candidate.title}](${url})` : candidate.title;
      lines.push(`### ${index + 1}. ${titleHeading}`);
      const firstAuthor = candidate.authors[0];
      const who = firstAuthor
        ? candidate.authorCount > 1
          ? `${firstAuthor} et al.`
          : firstAuthor
        : null;
      const meta = [who, candidate.venue, candidate.published, `Evidence: ${item.evidence}`]
        .filter(Boolean)
        .join(" · ");
      if (meta) lines.push(`*${meta}*`);
      lines.push("");
      lines.push(`**Why it matters:** ${item.why}`);
      if (item.details.length > 0) {
        lines.push("");
        for (const detail of item.details) lines.push(`- ${detail}`);
      }
      if (item.note) {
        lines.push("");
        lines.push(`> **Note:** ${item.note}`);
      }
      if (item.abstractExcerpt) {
        lines.push("");
        lines.push(
          `<details><summary>Abstract excerpt</summary>\n\n${item.abstractExcerpt}\n\n</details>`,
        );
      }
      lines.push("");
    });
  }

  if (briefing.instructions) {
    lines.push("---");
    lines.push("");
    lines.push("## Watch scope");
    lines.push("");
    lines.push(`- **What to look for:** ${briefing.instructions.request}`);
    if (briefing.instructions.details) {
      lines.push(`- **Requested details:** ${briefing.instructions.details}`);
    }
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}
