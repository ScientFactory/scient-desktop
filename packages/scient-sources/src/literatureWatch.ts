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
  /** The abstract was cut short; a detail missing from it may be in the part left out. */
  abstractCut: Schema.optionalKey(Schema.Literal(true)),
  /** The authors' comment on an arXiv record, which often links code or names the venue. */
  comment: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1_000))),
  authors: Schema.Array(NonEmptyString).check(Schema.isMaxLength(12)),
  authorCount: Count,
  venue: Schema.optionalKey(NonEmptyString),
  published: Schema.optionalKey(Day),
  ids: LiteratureWatchIds,
  services: Schema.Array(LiteratureWatchService).check(Schema.isMinLength(1)),
  kinds: Schema.optionalKey(Schema.Array(NonEmptyString).check(Schema.isMaxLength(12))),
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

/** A run between fetching and publishing; kept in its own file and removed on publish. */
export const LiteratureWatchRun = Schema.Struct({
  formatVersion: Schema.Literal(1),
  watchId: NonEmptyString,
  runId: NonEmptyString,
  startedAt: NonEmptyString,
  services: Schema.Array(LiteratureWatchServiceRun),
  alreadySeen: Count,
  candidates: Schema.Array(LiteratureWatchCandidate),
  /** How many candidates, in order, the agent has been given; only those count as screened. */
  delivered: Count,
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
  triage: Schema.optionalKey(LiteratureWatchTriage),
  note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_000))),
});
export type LiteratureWatchItem = typeof LiteratureWatchItem.Type;

/** What one run showed, frozen on publish; only triage and notes change afterwards. */
export const LiteratureWatchBriefing = Schema.Struct({
  briefingId: NonEmptyString,
  publishedAt: NonEmptyString,
  services: Schema.Array(LiteratureWatchServiceRun),
  screened: Count,
  /** Candidates the agent never saw; their services keep their old days. */
  unscreened: Schema.optionalKey(Count),
  summary: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
  items: Schema.Array(LiteratureWatchItem).check(Schema.isMaxLength(LITERATURE_WATCH_MAX_ITEMS)),
  openedAt: Schema.optionalKey(NonEmptyString),
});
export type LiteratureWatchBriefing = typeof LiteratureWatchBriefing.Type;

/** The first this many items are the briefing; the rest show as more matches. */
export const LITERATURE_WATCH_FEATURED_ITEMS = 8;

/** A work a run already judged, by every identity key it had, so no later run shows it again. */
export const LiteratureWatchSeen = Schema.Struct({
  keys: Schema.Array(NonEmptyString).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
  fate: Schema.Literals(["shown", "passed"]),
  runId: NonEmptyString,
});
export type LiteratureWatchSeen = typeof LiteratureWatchSeen.Type;

export const LiteratureWatchDefinition = Schema.Struct({
  title: NonEmptyString.check(Schema.isMaxLength(200)),
  /** The researcher's words: what to watch for and what to leave out. */
  request: NonEmptyString.check(Schema.isMaxLength(4_000)),
  /** What to say about each paper, such as methods or sample size. */
  details: Schema.optionalKey(NonEmptyString.check(Schema.isMaxLength(2_000))),
  queries: LiteratureWatchQueries,
  everyDays: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 31 })),
});
export type LiteratureWatchDefinition = typeof LiteratureWatchDefinition.Type;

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

export const LiteratureWatch = Schema.Struct({
  formatVersion: Schema.Literal(1),
  watchId: NonEmptyString,
  ...LiteratureWatchDefinition.fields,
  paused: Schema.optionalKey(Schema.Literal(true)),
  /** Raised whenever what the watch searches for changes. */
  revision: Schema.optionalKey(Count),
  /** The thread settings its scheduled runs use, in the server's own contract shape. */
  runner: Schema.optionalKey(Schema.Unknown),
  /**
   * Per service, the newest day a published run set out to search. Days it did not read are in
   * `unread`, so the next run starts here (less the overlap) without losing any.
   */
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
  seen: Schema.Array(LiteratureWatchSeen),
  briefings: Schema.Array(LiteratureWatchBriefing),
  createdAt: NonEmptyString,
  createdBy: ScientSourceActor,
  updatedAt: NonEmptyString,
});
export type LiteratureWatch = typeof LiteratureWatch.Type;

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
const KEPT_BRIEFINGS = 52;
/** About a year of a busy watch; older entries are past every service's rescan. */
const KEPT_SEEN = 60_000;
/**
 * The store refuses a watch file over 64 MiB. Long details in Chinese or Japanese reach that before
 * the counts above do, so a publish drops the oldest briefings, then the oldest seen entries, to
 * stay under this, leaving room for the notes the person adds later.
 */
const LITERATURE_WATCH_FILE_BYTES = 56 * 1024 * 1024;

const storedBytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value, null, 2)).length;

function withinWatchFileLimit(watch: LiteratureWatch): LiteratureWatch {
  let excess = storedBytes(watch) - LITERATURE_WATCH_FILE_BYTES;
  if (excess <= 0) return watch;
  // Each part measured on its own is a little smaller than it is nested, so this drops enough.
  const briefings = [...watch.briefings];
  while (excess > 0 && briefings.length > 1) excess -= storedBytes(briefings.pop());
  let dropped = 0;
  while (excess > 0 && dropped < watch.seen.length) excess -= storedBytes(watch.seen[dropped++]);
  if (briefings.length === watch.briefings.length && dropped === 0) return watch;
  return withinWatchFileLimit({ ...watch, briefings, seen: watch.seen.slice(dropped) });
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
export function literatureWatchWindow(
  watch: Pick<LiteratureWatch, "covered" | "createdAt">,
  service: LiteratureWatchService,
  now: Date,
): LiteratureWatchDaySpan {
  const to = literatureWatchDay(now);
  // A new service reaches back to the month before the watch began.
  const first = daysBefore(
    [to, watch.createdAt.slice(0, 10)].toSorted()[0]!,
    LITERATURE_WATCH_FIRST_DAYS,
  );
  const covered = watch.covered[service];
  if (!covered) return { from: first, to };
  // OpenAlex dates are publication dates, which late indexing fills in behind, so it rescans a
  // month back from the last published run's day: a run that never published moves nothing.
  const back = service === "openalex" ? LITERATURE_WATCH_OPENALEX_DAYS : OVERLAP_DAYS;
  return { from: daysBefore([covered, to].toSorted()[0]!, back), to };
}

/** A span to search and whether it belongs to the run's own window or to days owed from before. */
export interface LiteratureWatchPlannedSpan extends LiteratureWatchDaySpan {
  readonly lane: "regular" | "retry";
}

/** What a run searches for one service. */
export interface LiteratureWatchRunPlan {
  /** The run's own window, as its briefing names it. */
  readonly window: LiteratureWatchDaySpan;
  /** Every span to search, in order. */
  readonly spans: ReadonlyArray<LiteratureWatchPlannedSpan>;
  /** Days owed from earlier runs go before the window this time. */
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
  watch: Pick<LiteratureWatch, "covered" | "createdAt" | "unread">,
  service: LiteratureWatchService,
  now: Date,
): LiteratureWatchRunPlan {
  const window = literatureWatchWindow(watch, service, now);
  const unread = watch.unread?.[service];
  const blocked = unread?.blocked ?? [];
  // Days owed after today (a clock set back) wait until today reaches them.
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
function literatureWatchKeys(found: Pick<LiteratureWatchFound, "ids" | "title">) {
  const keys: string[] = [];
  const { ids } = found;
  if (ids.doi) keys.push(`doi:${normalizePersistentIdentifier("doi", ids.doi)}`);
  if (ids.pmid) keys.push(`pmid:${ids.pmid.trim()}`);
  if (ids.arxiv) keys.push(`arxiv:${ids.arxiv.trim().toLowerCase().replace(/v\d+$/u, "")}`);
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
  return {
    ...base,
    ids: { ...other.ids, ...into.ids },
    services: [...new Set([...into.services, ...other.services])],
    ...(text.abstract ? { abstract: text.abstract } : {}),
    ...(text.abstractCut ? { abstractCut: true as const } : {}),
  };
}

/**
 * The run's candidates: the services' records merged by any shared key, without the works an
 * earlier run judged. Order follows the services' answers.
 */
export function literatureWatchCandidates(
  found: ReadonlyArray<LiteratureWatchFound>,
  seen: ReadonlyArray<LiteratureWatchSeen>,
): { readonly candidates: ReadonlyArray<LiteratureWatchCandidate>; readonly alreadySeen: number } {
  const judged = new Set(seen.flatMap((entry) => entry.keys.filter((key) => !isTitleKey(key))));
  // A title alone marks a work judged only when no identifier on either side says it is another.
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
    candidates: fresh.map((record, index) => ({ ...record, candidateId: `c${index + 1}` })),
    alreadySeen: merged.length - fresh.length,
  };
}

export interface LiteratureWatchPick {
  readonly candidateId: string;
  readonly why: string;
  readonly details: ReadonlyArray<string>;
  readonly evidence: LiteratureWatchEvidence;
}

// @effect-diagnostics-next-line extendsNativeError:off - The source stores are Promise-based; callers catch native errors.
export class LiteratureWatchPublishError extends Error {}

/**
 * Freezes a run into a briefing: the picks in order, every handed-out candidate recorded as
 * judged, and each service's owed days settled. A service moves on to the end of its window
 * whatever happened; every planned day it did not read stays owed, so no day is lost. Days count
 * as read only once every title was handed out.
 */
export function publishLiteratureWatchRun(
  watch: LiteratureWatch,
  run: LiteratureWatchRun,
  input: { readonly picks: ReadonlyArray<LiteratureWatchPick>; readonly summary?: string },
  now: Date,
): LiteratureWatch {
  if (run.watchId !== watch.watchId) {
    throw new LiteratureWatchPublishError("This run belongs to another watch.");
  }
  if ((run.revision ?? 0) !== (watch.revision ?? 0)) {
    throw new LiteratureWatchPublishError(
      "The watch changed since this run began; start a new run.",
    );
  }
  if (run.basedOn !== watch.briefings[0]?.briefingId) {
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
  const picked = new Set<string>();
  const items = input.picks.map((pick): LiteratureWatchItem => {
    const candidate = byId.get(pick.candidateId);
    if (!candidate || run.candidates.indexOf(candidate) >= run.delivered) {
      throw new LiteratureWatchPublishError(`${pick.candidateId} is not a candidate of this run.`);
    }
    if (picked.has(pick.candidateId)) {
      throw new LiteratureWatchPublishError(`${pick.candidateId} is picked twice.`);
    }
    picked.add(pick.candidateId);
    // Briefings never show abstracts; keeping them would outgrow the watch file within a year.
    const {
      abstract: _abstract,
      abstractCut: _abstractCut,
      comment: _comment,
      ...shown
    } = candidate;
    return { candidate: shown, why: pick.why, details: pick.details, evidence: pick.evidence };
  });
  const screened = run.candidates.slice(0, run.delivered);
  const unscreened = run.candidates.length - screened.length;
  const covered = { ...watch.covered };
  const unread = { ...watch.unread };
  const services = run.services.map((outcome): LiteratureWatchServiceRun => {
    const { service, to, planned } = outcome;
    // A run from before owed days were kept read with other bounds; it starts over instead.
    if (!planned)
      throw new LiteratureWatchPublishError("This run is out of date; start a new run.");
    // Days count as read, and as too full to read, only once every title was handed out.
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
        // While days wait, the next run lets the other lane go first.
        ...(pending.length > 0 && outcome.retryFirst !== true ? { retryFirst: true as const } : {}),
      };
    // The briefing names what the service still owes now, not what this run alone found.
    const { blocked: _found, waiting: _waiting, retrySpanDays: _retrySpanDays, ...rest } = outcome;
    const waiting = literatureWatchSpansWithout(pending, blocked);
    return {
      ...rest,
      ...(waiting.length > 0 ? { waiting } : {}),
      ...(blocked.length > 0 ? { blocked } : {}),
    };
  });
  const summary = input.summary?.trim();
  const briefing: LiteratureWatchBriefing = {
    briefingId: run.runId,
    publishedAt: now.toISOString(),
    services,
    screened: screened.length,
    ...(unscreened > 0 ? { unscreened } : {}),
    ...(summary ? { summary } : {}),
    items,
  };
  const { unread: _unread, ...rest } = watch;
  return withinWatchFileLimit({
    ...rest,
    covered,
    ...(Object.keys(unread).length > 0 ? { unread } : {}),
    seen: [
      ...watch.seen,
      ...screened.map((candidate): LiteratureWatchSeen => ({
        keys: literatureWatchKeys(candidate).slice(0, 6),
        fate: picked.has(candidate.candidateId) ? "shown" : "passed",
        runId: run.runId,
      })),
    ].slice(-KEPT_SEEN),
    briefings: [briefing, ...watch.briefings].slice(0, KEPT_BRIEFINGS),
    updatedAt: now.toISOString(),
  });
}

/**
 * After the topic or a query changes, the last month is read again and papers earlier runs passed
 * over are judged anew; papers already shown, and what the person did with them, stay. Days too
 * full to read are tried again under the new query; a service left out forgets its days.
 */
export function retuneLiteratureWatch(watch: LiteratureWatch, now: Date): LiteratureWatch {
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
    seen: watch.seen.filter((entry) => entry.fate === "shown"),
  };
}

/** Sets or clears what the person did with one item; the briefing itself does not change. */
export function triageLiteratureWatchItem(
  watch: LiteratureWatch,
  target: { readonly briefingId: string; readonly candidateId: string },
  change: { readonly triage?: LiteratureWatchTriage | null; readonly note?: string | null },
  now: Date,
): LiteratureWatch {
  let found = false;
  const briefings = watch.briefings.map((briefing) => {
    if (briefing.briefingId !== target.briefingId) return briefing;
    return {
      ...briefing,
      items: briefing.items.map((item) => {
        if (item.candidate.candidateId !== target.candidateId) return item;
        found = true;
        const { triage: _triage, note: _note, ...rest } = item;
        const triage = change.triage === undefined ? item.triage : change.triage;
        const note = change.note === undefined ? item.note : change.note?.trim();
        return { ...rest, ...(triage ? { triage } : {}), ...(note ? { note } : {}) };
      }),
    };
  });
  if (!found) throw new LiteratureWatchPublishError("That paper is not in this briefing.");
  return { ...watch, briefings, updatedAt: now.toISOString() };
}

/** What the person kept and dismissed lately, newest first, for the next run to learn from. */
export function literatureWatchRecentTriage(watch: LiteratureWatch, limit = 40) {
  return watch.briefings
    .flatMap((briefing) => briefing.items)
    .filter((item) => item.triage || item.note)
    .toSorted((left, right) => (right.triage?.at ?? "").localeCompare(left.triage?.at ?? ""))
    .slice(0, limit)
    .map((item) => ({
      title: item.candidate.title,
      ...(item.triage ? { action: item.triage.action } : {}),
      ...(item.note ? { note: item.note } : {}),
    }));
}
