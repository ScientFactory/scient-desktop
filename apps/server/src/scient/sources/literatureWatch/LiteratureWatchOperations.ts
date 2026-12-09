// @effect-diagnostics globalDate:off nodeBuiltinImport:off -- Promise-based store code with ISO timestamps and run IDs.
import * as NodeCrypto from "node:crypto";

import {
  LITERATURE_WATCH_SERVICES,
  LiteratureWatchCandidate,
  literatureWatchCandidates,
  literatureWatchPlan,
  normalizePersistentIdentifier,
  publishLiteratureWatchRun,
  type LiteratureWatchBriefing,
  type LiteratureWatchHeader,
  type LiteratureWatchPick,
  type LiteratureWatchRun,
} from "@scientfactory/scient-sources";
import type { ScientLibraryLocation } from "@scientfactory/scient-sources/library-root";
import {
  changeLiteratureWatchRun,
  claimLiteratureWatchRun,
  finishLiteratureWatchRun,
  LiteratureWatchStaleRunError,
  readLiteratureWatchHeader,
  readLiteratureWatchSeen,
  resumableLiteratureWatchRun,
} from "@scientfactory/scient-sources/literature-watch-store";
import { listScientSourceRecords } from "@scientfactory/scient-sources/store";
import * as Schema from "effect/Schema";

import { searchWatchService, type WatchSearchOptions } from "./watchSearch.ts";

/** Smaller title pages keep recall high across both small and frontier models. */
const WATCH_TITLES_PAGE = 250;
/** Concise abstract excerpt during bulk screening; finalists can request `fullAbstract: true`. */
const SCREENING_ABSTRACT_EXCERPT = 3_000;
const isCandidate = Schema.is(LiteratureWatchCandidate);

export function literatureWatchSettingsVersion(
  watch: Pick<LiteratureWatchHeader, "title" | "request" | "details" | "everyDays" | "queries">,
): string {
  return NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([
        watch.title,
        watch.request,
        watch.details,
        watch.everyDays,
        ...LITERATURE_WATCH_SERVICES.map((service) => watch.queries[service]),
      ]),
    )
    .digest("hex");
}

// @effect-diagnostics-next-line extendsNativeError:off - The watch store is Promise-based; handlers catch native errors.
export class LiteratureWatchRunError extends Error {}

async function existingLibraryKeys(library: ScientLibraryLocation): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const records = await listScientSourceRecords(library);
    for (const source of records) {
      for (const id of source.identifiers) {
        const key = normalizePersistentIdentifier(id.scheme, id.value);
        if (!map.has(key)) map.set(key, source.sourceId);
      }
    }
  } catch {
    // Library index mismatch must not block a watch run.
  }
  return map;
}

/**
 * Resumes the watch's open run, or searches every service's planned days into a new one. When
 * another run published while this one searched, its plan is out of date: it plans again, once.
 */
export async function startLiteratureWatchRun(
  library: ScientLibraryLocation,
  watchId: string,
  options: WatchSearchOptions & { readonly now: Date },
): Promise<LiteratureWatchRun> {
  try {
    return await searchLiteratureWatchRun(library, watchId, options);
  } catch (error) {
    if (!(error instanceof LiteratureWatchStaleRunError)) throw error;
    return searchLiteratureWatchRun(library, watchId, options);
  }
}

async function searchLiteratureWatchRun(
  library: ScientLibraryLocation,
  watchId: string,
  options: WatchSearchOptions & { readonly now: Date },
): Promise<LiteratureWatchRun> {
  const open = await resumableLiteratureWatchRun(library, watchId, options.now);
  if (open) return open;
  const watch = await readLiteratureWatchHeader(library, watchId);
  const [seen, existingByKey, results] = await Promise.all([
    readLiteratureWatchSeen(library, watchId),
    existingLibraryKeys(library),
    Promise.all(
      LITERATURE_WATCH_SERVICES.flatMap((service) => {
        const query = watch.queries[service];
        return query
          ? [
              searchWatchService(
                service,
                query,
                literatureWatchPlan(watch, service, options.now),
                options,
              ),
            ]
          : [];
      }),
    ),
  ]);
  const { candidates: merged, alreadySeen } = literatureWatchCandidates(
    results.flatMap((result) => result.found),
    seen,
    existingByKey,
  );
  const candidates = merged.filter(isCandidate);
  const run: LiteratureWatchRun = {
    formatVersion: 1,
    watchId,
    runId: `run-${options.now.toISOString().slice(0, 10)}-${NodeCrypto.randomUUID().slice(0, 8)}`,
    startedAt: options.now.toISOString(),
    instructions: {
      request: watch.request,
      ...(watch.details ? { details: watch.details } : {}),
    },
    queries: watch.queries,
    services: results.map((result) => result.run),
    alreadySeen,
    candidates,
    delivered: 0,
    abstractReadIds: [],
    revision: watch.revision ?? 0,
    ...(watch.briefingIndex[0] ? { basedOn: watch.briefingIndex[0].briefingId } : {}),
  };
  return claimLiteratureWatchRun(library, run, options.now);
}

/** A compact line per candidate, for title screening. */
function titleLine(candidate: LiteratureWatchCandidate) {
  return {
    id: candidate.candidateId,
    title: candidate.title,
    ...(candidate.venue ? { venue: candidate.venue } : {}),
    ...(candidate.published ? { published: candidate.published } : {}),
    ...(candidate.kinds?.length ? { kinds: candidate.kinds.slice(0, 3) } : {}),
    ...(candidate.abstract ? {} : { noAbstract: true as const }),
    ...(candidate.existingSourceId ? { inLibrary: true as const } : {}),
  };
}

/** Titles from `offset`; what is handed out counts as screened when the run is published. */
export async function literatureWatchTitles(
  library: ScientLibraryLocation,
  run: LiteratureWatchRun,
  offset: number,
) {
  if (offset > run.delivered) {
    throw new LiteratureWatchRunError(`Read the titles from offset ${run.delivered} first.`);
  }
  const page = run.candidates.slice(offset, offset + WATCH_TITLES_PAGE);
  const end = offset + page.length;
  if (end > run.delivered) {
    await changeLiteratureWatchRun(library, run.watchId, run.runId, (current) => ({
      ...current,
      delivered: Math.max(current.delivered, end),
    }));
  }
  return {
    titles: page.map(titleLine),
    allTitlesRead: end >= run.candidates.length,
    ...(end < run.candidates.length ? { nextOffset: end } : {}),
  };
}

/**
 * Returns records for candidates already handed out, and records `abstractReadIds` on the server
 * so `publish` can enforce that `evidence: "abstract"` was actually earned.
 * When `fullAbstract` is false (default), long abstracts are trimmed to 3,000 chars with `abstractCut: true`;
 * when `fullAbstract` is true (for finalists), the full stored abstract (up to 20,000 chars) is returned.
 */
export async function literatureWatchAbstracts(
  library: ScientLibraryLocation,
  run: LiteratureWatchRun,
  candidateIds: ReadonlyArray<string>,
  fullAbstract = false,
): Promise<ReadonlyArray<LiteratureWatchCandidate>> {
  const wanted = new Set(candidateIds);
  const matched = run.candidates
    .slice(0, run.delivered)
    .filter((candidate) => wanted.has(candidate.candidateId));
  const newlyRead = matched
    .filter((candidate) => Boolean(candidate.abstract))
    .map((candidate) => candidate.candidateId);
  if (newlyRead.length > 0) {
    await changeLiteratureWatchRun(library, run.watchId, run.runId, (current) => {
      const existing = new Set(current.abstractReadIds ?? []);
      let added = false;
      for (const id of newlyRead) {
        if (!existing.has(id)) {
          existing.add(id);
          added = true;
        }
      }
      return added ? { ...current, abstractReadIds: [...existing] } : current;
    });
  }
  if (fullAbstract) return matched;
  return matched.map((candidate) => {
    if (!candidate.abstract || candidate.abstract.length <= SCREENING_ABSTRACT_EXCERPT) {
      return candidate;
    }
    return {
      ...candidate,
      abstract: candidate.abstract.slice(0, SCREENING_ABSTRACT_EXCERPT).trimEnd(),
      abstractCut: true as const,
    };
  });
}

export function publishLiteratureWatch(
  library: ScientLibraryLocation,
  input: {
    readonly watchId: string;
    readonly runId: string;
    readonly picks: ReadonlyArray<LiteratureWatchPick>;
    readonly summary?: string;
    readonly now: Date;
  },
): Promise<{ readonly header: LiteratureWatchHeader; readonly briefing: LiteratureWatchBriefing }> {
  return finishLiteratureWatchRun(library, input.watchId, input.runId, (header, seen, run) =>
    publishLiteratureWatchRun(
      header,
      seen,
      run,
      { picks: input.picks, ...(input.summary ? { summary: input.summary } : {}) },
      input.now,
    ),
  );
}

/** What to add a briefing item to the Library by, as the identifier intake reads it. */
export function literatureWatchItemEntry(candidate: LiteratureWatchCandidate): string | null {
  const { ids } = candidate;
  if (ids.doi) return ids.doi;
  if (ids.pmid) return `pmid:${ids.pmid}`;
  if (ids.arxiv) return `arxiv:${ids.arxiv}`;
  if (ids.openalex) return `openalex:${ids.openalex}`;
  return null;
}
