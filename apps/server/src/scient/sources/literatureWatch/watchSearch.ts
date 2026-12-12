// @effect-diagnostics globalDate:off globalTimers:off -- ISO service windows and bounded Promise-based HTTP.
import {
  isWellFormedDoi,
  LITERATURE_WATCH_SERVICES,
  literatureWatchSpans,
  literatureWatchSpansWithout,
  type LiteratureWatchFound,
  type LiteratureWatchPlannedSpan,
  type LiteratureWatchQueries,
  type LiteratureWatchRunPlan,
  type LiteratureWatchService,
  type LiteratureWatchServiceProbe,
  type LiteratureWatchServiceRun,
} from "@scientfactory/scient-sources";
import * as Redacted from "effect/Redacted";
import { XMLParser } from "fast-xml-parser";

import { parseArxivFeed, runWithArxivRequestLimit } from "../ArxivIdentifierLookup.ts";
import { METADATA_USER_AGENT, type MetadataRequest } from "../metadataHttp.ts";
import { createSerialRequestLane, runWithNcbiRequestLimit } from "../NcbiRequestLane.ts";
import type { RequestPace, ResearchKeys } from "../SourceIdentifierResolver.ts";

/** A multi-day search splits at this count before fetching records. */
const WATCH_SERVICE_CAP = 2_000;
const PUBMED_FETCH_CHUNK = 200;
const OPENALEX_PAGE = 100;
const ARXIV_PAGE = 500;
/** Store full abstracts up to 20k chars in run.json so finalists can be read uncut. */
const MAX_STORED_ABSTRACT = 20_000;
const MAX_COMMENT = 1_000;
const MAX_AUTHORS = 12;
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const RESPONSE_DEADLINE_MS = 90_000;
const PROBE_DEADLINE_MS = 12_000;
const PROBE_SAMPLE_LIMIT = 5;

// OpenAlex limits searches with more than five boolean operators to one a second without a key.
const runWithOpenAlexSearchLimit = createSerialRequestLane({ minimumStartIntervalMs: 1_050 });

export interface WatchSearchOptions {
  readonly request: MetadataRequest;
  readonly keys: ResearchKeys;
  /** Replaces each service's request spacing, so tests do not wait on it. */
  readonly pace?: RequestPace;
  /** Replaces the clock the service's deadline is read from, so tests can run past it. */
  readonly clock?: () => number;
}

interface SearchOptions extends WatchSearchOptions {
  readonly deadline: number;
  readonly clock: () => number;
}

// @effect-diagnostics-next-line extendsNativeError:off - The searches are Promise-based; the service loop catches it.
class WatchDeadlineError extends Error {}

// @effect-diagnostics-next-line extendsNativeError:off -- The searches are Promise-based.
class WatchResponseError extends Error {}

export interface WatchSearchResult {
  readonly run: LiteratureWatchServiceRun;
  readonly found: ReadonlyArray<LiteratureWatchFound>;
}

interface Window {
  readonly from: string;
  readonly to: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const clean = (value: string | null | undefined) => {
  const text = (value ?? "")
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/giu, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (whole, name: string) =>
      name.startsWith("#x") || name.startsWith("#X")
        ? String.fromCodePoint(Number.parseInt(name.slice(2), 16))
        : name.startsWith("#")
          ? String.fromCodePoint(Number.parseInt(name.slice(1), 10))
          : (ENTITIES[name.toLowerCase()] ?? whole),
    )
    .replace(/\s+/gu, " ")
    .trim();
  return text || undefined;
};

const texts = (values: ReadonlyArray<string> | undefined) =>
  (values ?? []).flatMap((value) => clean(value) ?? []);

const PUBLISHED_PATTERN = /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/u;

function record(
  title: string | undefined,
  rest: Omit<
    LiteratureWatchFound,
    "title" | "authors" | "authorCount" | "abstract" | "abstractCut" | "comment"
  > & {
    readonly authors: ReadonlyArray<string>;
    readonly abstract?: string | undefined;
    readonly comment?: string | null | undefined;
  },
): LiteratureWatchFound {
  const heading = clean(title)?.slice(0, 2_000).trim();
  if (!heading) throw new WatchResponseError("The service returned a record without a title.");
  const authors = texts(rest.authors);
  const fullAbstract = clean(rest.abstract);
  const abstract = fullAbstract?.slice(0, MAX_STORED_ABSTRACT).trim();
  const comment = clean(rest.comment)?.slice(0, MAX_COMMENT).trim();
  const venue = clean(rest.venue);
  const kinds = texts(rest.kinds).slice(0, 12);
  const ids = Object.fromEntries(
    Object.entries(rest.ids).flatMap(([scheme, value]) => {
      const id = clean(value);
      return id ? [[scheme, id]] : [];
    }),
  );
  return {
    title: heading,
    authors: authors.slice(0, MAX_AUTHORS),
    authorCount: authors.length,
    ids,
    services: rest.services,
    ...(abstract ? { abstract } : {}),
    ...(abstract && fullAbstract!.length > MAX_STORED_ABSTRACT
      ? { abstractCut: true as const }
      : {}),
    ...(comment ? { comment } : {}),
    ...(venue ? { venue } : {}),
    ...(rest.published && PUBLISHED_PATTERN.test(rest.published)
      ? { published: rest.published }
      : {}),
    ...(kinds.length ? { kinds } : {}),
  };
}

async function getOk(
  options: SearchOptions,
  lane: RequestPace,
  url: URL,
  accept: string,
): Promise<string> {
  const left = () => {
    const remaining = options.deadline - options.clock();
    if (remaining <= 0) throw new WatchDeadlineError("Out of time.");
    return remaining;
  };
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => timeout.reject(new WatchDeadlineError("Out of time.")),
    Math.ceil(left()),
  );
  timer.unref();
  try {
    const response = await Promise.race([
      timeout.promise,
      (options.pace ?? lane)(() =>
        options.request(
          url,
          { Accept: accept, "User-Agent": METADATA_USER_AGENT },
          {
            maxBytes: MAX_RESPONSE_BYTES,
            deadlineMs: Math.ceil(Math.min(RESPONSE_DEADLINE_MS, left())),
          },
        ),
      ),
    ]);
    left();
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`HTTP ${response.status}`);
    }
    return response.body;
  } finally {
    clearTimeout(timer);
  }
}

const pubmedParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  parseTagValue: false,
  processEntities: true,
  trimValues: true,
  stopNodes: ["*.ArticleTitle", "*.BookTitle", "*.AbstractText"],
  isArray: (name) =>
    [
      "PubmedArticle",
      "PubmedBookArticle",
      "Author",
      "AbstractText",
      "ArticleId",
      "PublicationType",
    ].includes(name),
});

type Node = Record<string, unknown>;
const node = (value: unknown): Node => (value && typeof value === "object" ? (value as Node) : {});
const nodes = (value: unknown): ReadonlyArray<Node> =>
  Array.isArray(value) ? value.map(node) : [];
const text = (value: unknown): string | undefined =>
  typeof value === "string" ? clean(value) : clean(node(value)["#text"] as string | undefined);

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const two = (value: number) => String(value).padStart(2, "0");

/** Keeps whatever precision PubMed actually reported (YYYY, YYYY-MM, or YYYY-MM-DD). */
function pubmedDate(article: Node): string | undefined {
  const electronic = nodes(article["ArticleDate"])[0] ?? node(article["ArticleDate"]);
  const issue = node(node(node(article["Journal"])["JournalIssue"])["PubDate"]);
  const date = text(electronic["Year"]) ? electronic : issue;
  const year = text(date["Year"]);
  if (!year || !/^\d{4}$/u.test(year)) return undefined;
  const rawMonth = text(date["Month"]);
  if (!rawMonth) return year;
  const month = /^\d+$/u.test(rawMonth)
    ? Number(rawMonth)
    : MONTHS.indexOf(rawMonth.slice(0, 3).toLowerCase()) + 1;
  if (month < 1 || month > 12) return year;
  const rawDay = text(date["Day"]);
  if (!rawDay || !/^\d+$/u.test(rawDay)) return `${year}-${two(month)}`;
  const day = Number(rawDay);
  if (day < 1 || day > 31) return `${year}-${two(month)}`;
  return `${year}-${two(month)}-${two(day)}`;
}

function parsePubmed(
  xml: string,
  asked: ReadonlyArray<string>,
): ReadonlyArray<LiteratureWatchFound> {
  const set = node(node(pubmedParser.parse(xml))["PubmedArticleSet"]);
  const articles = nodes(set["PubmedArticle"]);
  const books = nodes(set["PubmedBookArticle"]);
  const answered = [
    ...articles.map((entry) => text(node(entry["MedlineCitation"])["PMID"])),
    ...books.map((entry) => text(node(entry["BookDocument"])["PMID"])),
  ];
  const wanted = new Set(asked);
  const matched = new Set(answered.filter((pmid) => pmid !== undefined && wanted.has(pmid)));
  if (answered.length !== asked.length || matched.size !== asked.length) {
    throw new WatchResponseError(`PubMed sent ${matched.size} of ${asked.length} records.`);
  }
  return [...articles, ...books].map((entry) => {
    const isBook = "BookDocument" in entry;
    const citation = node(entry[isBook ? "BookDocument" : "MedlineCitation"]);
    const article = isBook ? citation : node(citation["Article"]);
    const book = node(citation["Book"]);
    const data = node(entry[isBook ? "PubmedBookData" : "PubmedData"]);
    const ids = nodes(node(data["ArticleIdList"] ?? citation["ArticleIdList"])["ArticleId"]);
    const id = (type: string) => text(ids.find((item) => item["@_IdType"] === type));
    const doi = id("doi")?.toLowerCase();
    const pmcid = id("pmc");
    const pmid = text(citation["PMID"]);
    const published = isBook ? pubmedDate({ ArticleDate: book["PubDate"] }) : pubmedDate(article);
    const venue = isBook ? text(book["BookTitle"]) : text(node(article["Journal"])["Title"]);
    const authors = nodes(node(article["AuthorList"])["Author"]).flatMap((author) => {
      const last = text(author["LastName"]);
      const name = last
        ? `${last} ${text(author["Initials"]) ?? ""}`.trim()
        : text(author["CollectiveName"]);
      return name ? [name] : [];
    });
    return record(text(article["ArticleTitle"]) ?? text(book["BookTitle"]), {
      abstract: ((node(article["Abstract"])["AbstractText"] as ReadonlyArray<unknown>) ?? [])
        .map((part) => [text(node(part)["@_Label"]), text(part)].filter(Boolean).join(": "))
        .join(" "),
      authors,
      ...(venue ? { venue } : {}),
      ...(published ? { published } : {}),
      ids: {
        ...(pmid ? { pmid } : {}),
        ...(doi && isWellFormedDoi(doi) ? { doi } : {}),
        ...(pmcid ? { pmcid } : {}),
      },
      services: ["pubmed"],
      kinds: nodes(node(article["PublicationTypeList"])["PublicationType"])
        .flatMap((kind) => text(kind) ?? [])
        .slice(0, 12),
    });
  });
}

function pubmedParams(keys: ResearchKeys, values: Record<string, string>) {
  return new URLSearchParams({
    db: "pubmed",
    tool: "scient_desktop",
    ...values,
    ...(keys.ncbi ? { api_key: Redacted.value(keys.ncbi) } : {}),
  });
}

const PUBMED_BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/";

async function searchPubmed(query: string, window: Window, limit: number, options: SearchOptions) {
  const search = JSON.parse(
    await getOk(
      options,
      runWithNcbiRequestLimit,
      new URL(
        `${PUBMED_BASE}esearch.fcgi?${pubmedParams(options.keys, {
          term: query,
          datetype: "crdt",
          mindate: window.from.replaceAll("-", "/"),
          maxdate: window.to.replaceAll("-", "/"),
          retmode: "json",
          retmax: String(limit),
        })}`,
      ),
      "application/json",
    ),
  ) as { esearchresult?: { count?: string; idlist?: ReadonlyArray<string>; ERROR?: string } };
  const result = search.esearchresult;
  if (!result || result.ERROR) throw new Error(result?.ERROR ?? "PubMed did not answer.");
  const count = Number(result.count);
  if (!/^\d+$/u.test(result.count ?? "") || !Number.isSafeInteger(count)) {
    throw new WatchResponseError("PubMed sent no count.");
  }
  if (count > limit) return { found: [], total: count, capped: true };
  const pmids = result.idlist ?? [];
  if (!Array.isArray(pmids) || pmids.some((id) => typeof id !== "string" || !/^\d+$/u.test(id))) {
    throw new WatchResponseError("PubMed sent an invalid record ID.");
  }
  const unique = new Set(pmids).size;
  if (pmids.length !== count || unique !== count) {
    throw new WatchResponseError(`PubMed listed ${unique} of ${count} records.`);
  }
  const found: LiteratureWatchFound[] = [];
  for (let start = 0; start < pmids.length; start += PUBMED_FETCH_CHUNK) {
    const chunk = pmids.slice(start, start + PUBMED_FETCH_CHUNK);
    const xml = await getOk(
      options,
      runWithNcbiRequestLimit,
      new URL(
        `${PUBMED_BASE}efetch.fcgi?${pubmedParams(options.keys, { id: chunk.join(","), retmode: "xml" })}`,
      ),
      "application/xml",
    );
    found.push(...parsePubmed(xml, chunk));
  }
  return { found, total: count, capped: false };
}

interface OpenAlexWork {
  readonly id?: string;
  readonly doi?: string | null;
  readonly title?: string | null;
  readonly publication_date?: string | null;
  readonly type?: string | null;
  readonly abstract_inverted_index?: Record<string, ReadonlyArray<number>> | null;
  readonly ids?: { readonly pmid?: string | null } | null;
  readonly authorships?: ReadonlyArray<{ readonly author?: { readonly display_name?: string } }>;
  readonly primary_location?: {
    readonly source?: { readonly display_name?: string } | null;
  } | null;
}

function openAlexAbstract(index: OpenAlexWork["abstract_inverted_index"]): string | undefined {
  if (!index) return undefined;
  const words: Array<[number, string]> = [];
  for (const [word, places] of Object.entries(index))
    for (const at of places) words.push([at, word]);
  return clean(
    words
      .toSorted((left, right) => left[0] - right[0])
      .map(([, word]) => word)
      .join(" "),
  );
}

function openAlexRecord(work: OpenAlexWork): LiteratureWatchFound {
  const doi = work.doi?.replace(/^https?:\/\/doi\.org\//iu, "").toLowerCase();
  const pmid = work.ids?.pmid?.replace(/^.*\//u, "");
  const openalex = work.id?.replace(/^.*\//u, "");
  const venue = work.primary_location?.source?.display_name;
  return record(clean(work.title), {
    abstract: openAlexAbstract(work.abstract_inverted_index),
    authors: (work.authorships ?? []).flatMap((entry) => entry.author?.display_name ?? []),
    ...(venue ? { venue } : {}),
    ...(work.publication_date ? { published: work.publication_date.slice(0, 10) } : {}),
    ids: {
      ...(doi && isWellFormedDoi(doi) ? { doi } : {}),
      ...(pmid ? { pmid } : {}),
      ...(openalex ? { openalex } : {}),
    },
    services: ["openalex"],
    ...(work.type ? { kinds: [work.type] } : {}),
  });
}

function openAlexFilter(query: string, window: Window): string {
  // Commas and pipes separate OpenAlex filter expressions; neutralize them in the search clause.
  const safeQuery = query.replaceAll(",", " ").replaceAll("|", " ").replace(/\s+/gu, " ").trim();
  return `title_and_abstract.search:${safeQuery},from_publication_date:${window.from},to_publication_date:${window.to}`;
}

async function searchOpenAlex(
  query: string,
  window: Window,
  limit: number,
  options: SearchOptions,
) {
  const found: LiteratureWatchFound[] = [];
  const ids = new Set<string>();
  const useCursor = Boolean(options.keys.openAlex);
  let cursor: string | null = useCursor ? "*" : null;
  let total: number | undefined;

  for (let page = 1; ; page += 1) {
    const url = new URL("https://api.openalex.org/works");
    url.searchParams.set("filter", openAlexFilter(query, window));
    url.searchParams.set("per-page", String(OPENALEX_PAGE));
    url.searchParams.set("sort", "publication_date:desc,id:asc");
    if (useCursor && cursor) url.searchParams.set("cursor", cursor);
    else url.searchParams.set("page", String(page));
    url.searchParams.set(
      "select",
      "id,doi,title,publication_date,type,abstract_inverted_index,ids,authorships,primary_location",
    );
    if (options.keys.openAlex) {
      url.searchParams.set("api_key", Redacted.value(options.keys.openAlex));
    }
    const body = JSON.parse(
      await getOk(options, runWithOpenAlexSearchLimit, url, "application/json"),
    ) as {
      meta?: { count?: number; next_cursor?: string | null };
      results?: ReadonlyArray<OpenAlexWork>;
    };
    const count = body.meta?.count;
    if (
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      !Array.isArray(body.results)
    ) {
      throw new WatchResponseError("OpenAlex sent an unexpected answer.");
    }
    total ??= count;
    if (count > limit) return { found: [], total: count, capped: true };
    const results = body.results;
    for (const work of results) {
      if (typeof work?.id !== "string" || !/^https?:\/\/openalex\.org\/W\d+$/u.test(work.id)) {
        throw new WatchResponseError("OpenAlex returned a malformed record.");
      }
      if (ids.has(work.id)) continue;
      ids.add(work.id);
      try {
        found.push(openAlexRecord(work));
      } catch (cause) {
        if (cause instanceof WatchResponseError) throw cause;
        throw new WatchResponseError("OpenAlex returned a malformed record.", { cause });
      }
    }
    if (found.length > limit) return { found: [], total: found.length, capped: true };
    if (useCursor) {
      cursor = body.meta?.next_cursor ?? null;
      if (!cursor || results.length === 0) break;
    } else {
      if (results.length < OPENALEX_PAGE || page * OPENALEX_PAGE >= count) break;
    }
  }
  if (found.length !== total) {
    throw new WatchResponseError(`OpenAlex sent ${found.length} of ${total} records.`);
  }
  return { found, total, capped: false };
}

async function searchArxiv(query: string, window: Window, limit: number, options: SearchOptions) {
  const end = dayOffset(window.to, 1);
  const range = `submittedDate:[${window.from.replaceAll("-", "")}0000 TO ${end.replaceAll("-", "")}0000]`;
  const found: LiteratureWatchFound[] = [];
  const ids = new Set<string>();
  let total: number | undefined;
  const startOfSpan = Date.parse(`${window.from}T00:00:00Z`);
  const endOfSpan = Date.parse(`${end}T00:00:00Z`);
  for (let start = 0; ; start += ARXIV_PAGE) {
    const parameters = new URLSearchParams({
      search_query: `(${query}) AND ${range}`,
      start: String(start),
      max_results: String(ARXIV_PAGE),
    });
    const xml = await getOk(
      options,
      runWithArxivRequestLimit,
      new URL(`https://export.arxiv.org/api/query?${parameters}`),
      "application/atom+xml",
    );
    const error =
      /<id>\s*https?:\/\/arxiv\.org\/api\/errors[^<]*<\/id>[\s\S]*?<summary>([^<]*)</u.exec(xml);
    if (error) throw new Error(`arXiv: ${error[1]!.trim() || "the query was refused."}`);
    const count = Number(/<opensearch:totalResults[^>]*>\s*(\d+)\s*</u.exec(xml)?.[1]);
    if (!Number.isSafeInteger(count))
      throw new WatchResponseError("arXiv sent an unexpected answer.");
    if (total !== undefined && count !== total) {
      throw new WatchResponseError("arXiv's results changed while reading.");
    }
    total = count;
    if (total > limit && window.from !== window.to) return { found: [], total, capped: true };
    const entries = parseArxivFeed(xml);
    const expected = Math.min(ARXIV_PAGE, total - start);
    if (entries.length !== expected) {
      throw new WatchResponseError(`arXiv sent ${start + entries.length} of ${total} records.`);
    }
    for (const entry of entries) {
      if (ids.has(entry.id)) throw new WatchResponseError("arXiv's results changed while reading.");
      ids.add(entry.id);
      const submitted = entry.published ? Date.parse(entry.published) : Number.NaN;
      if (submitted === endOfSpan) continue;
      if (!(submitted >= startOfSpan && submitted < endOfSpan)) {
        throw new WatchResponseError("arXiv returned a record outside the search dates.");
      }
      found.push(
        record(entry.title ?? undefined, {
          abstract: entry.summary ?? undefined,
          comment: entry.comment,
          authors: entry.authors,
          venue: "arXiv",
          published: new Date(submitted).toISOString().slice(0, 10),
          ids: { arxiv: entry.id, ...(entry.doi ? { doi: entry.doi.toLowerCase() } : {}) },
          services: ["arxiv"],
          kinds: entry.categories.map((category) => category.id).slice(0, 12),
        }),
      );
    }
    if (found.length > limit) return { found: [], total: found.length, capped: true };
    if (start + ARXIV_PAGE >= total) break;
  }
  return { found, total: found.length, capped: false };
}

const SEARCHES = { pubmed: searchPubmed, openalex: searchOpenAlex, arxiv: searchArxiv };

/** A run reads at most this many records from one service, and up to this many from one day. */
const RUN_SERVICE_CAP = 4_000;
const RUN_SERVICE_BYTES = 18 * 1024 * 1024;
const RUN_SERVICE_DEADLINE_MS = 3 * 60_000;
const DAY_MS = 86_400_000;
const dayOffset = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * One service's planned days, never throwing. Multi-day spans exceeding the cap split by days;
 * days read in full go in `read`; overloaded single days go in `blocked`; remaining days wait.
 */
export async function searchWatchService(
  service: LiteratureWatchService,
  query: string,
  plan: LiteratureWatchRunPlan,
  options: WatchSearchOptions,
): Promise<WatchSearchResult> {
  const clock = options.clock ?? (() => performance.now());
  const search = { ...options, clock, deadline: clock() + RUN_SERVICE_DEADLINE_MS };
  const found: LiteratureWatchFound[] = [];
  const read: Window[] = [];
  const blocked: Window[] = [...(plan.blocked ?? [])];
  let records = 0;
  let bytes = 0;
  let error: string | undefined;
  let retrySpanDays: number | undefined;
  const queue = [...plan.spans];
  const split = (span: LiteratureWatchPlannedSpan, firstDays: number, newestFirst: boolean) => {
    const secondStart = dayOffset(span.from, firstDays);
    const earlier = { ...span, to: dayOffset(secondStart, -1) };
    const later = { ...span, from: secondStart };
    queue.unshift(...(newestFirst ? [later, earlier] : [earlier, later]));
  };
  while (queue.length > 0 && records < RUN_SERVICE_CAP && clock() < search.deadline) {
    const span = queue.shift()!;
    const dayCount = (Date.parse(span.to) - Date.parse(span.from)) / DAY_MS + 1;
    if (span.lane === "retry" && plan.retrySpanDays && dayCount > plan.retrySpanDays) {
      split(span, plan.retrySpanDays, false);
      continue;
    }
    const halfDays = Math.ceil(dayCount / 2);
    const newestFirst = service === "openalex" && span.lane === "regular";
    const oneDay = span.from === span.to;
    try {
      const result = await SEARCHES[service](
        query,
        span,
        Math.min(oneDay ? RUN_SERVICE_CAP : WATCH_SERVICE_CAP, RUN_SERVICE_CAP - records),
        search,
      );
      const resultBytes = result.found.reduce(
        (sum, item) => sum + Buffer.byteLength(JSON.stringify(item)),
        0,
      );
      if (result.capped || bytes + resultBytes > RUN_SERVICE_BYTES) {
        if (!oneDay) {
          split(span, halfDays, newestFirst);
          continue;
        }
        if ((result.capped && result.total > RUN_SERVICE_CAP) || resultBytes > RUN_SERVICE_BYTES) {
          blocked.push(span);
          continue;
        }
        break;
      }
      found.push(...result.found);
      read.push(span);
      records += result.total;
      bytes += resultBytes;
    } catch (cause) {
      if (cause instanceof WatchDeadlineError || clock() >= search.deadline) {
        if (!oneDay) retrySpanDays = halfDays;
        break;
      }
      if (cause instanceof WatchResponseError && !oneDay) {
        split(span, halfDays, newestFirst);
        continue;
      }
      error ??=
        (cause instanceof Error ? cause.message.trim() : "").slice(0, 300).trimEnd() ||
        "The service did not answer.";
      if (!(cause instanceof WatchResponseError)) break;
    }
  }
  const planned = literatureWatchSpans(plan.spans);
  const left = literatureWatchSpansWithout(planned, [...read, ...blocked]);
  const complete = !error && left.length === 0 && blocked.length === 0;
  return {
    run: {
      service,
      ...plan.window,
      status: error ? "failed" : complete ? "complete" : "partial",
      found: found.length,
      ...(complete ? { total: records } : {}),
      ...(error ? { error } : {}),
      ...(retrySpanDays === undefined ? {} : { retrySpanDays }),
      planned,
      read: literatureWatchSpans(read),
      ...(blocked.length > 0 ? { blocked: literatureWatchSpans(blocked) } : {}),
      ...(plan.retryFirst ? { retryFirst: true as const } : {}),
    },
    found,
  };
}

/** Fast count + 5-sample-title dry-run for one service, for calibrating queries before saving. */
async function probeWatchService(
  service: LiteratureWatchService,
  query: string,
  window: Window,
  options: WatchSearchOptions,
): Promise<LiteratureWatchServiceProbe> {
  const clock = options.clock ?? (() => performance.now());
  const search: SearchOptions = { ...options, clock, deadline: clock() + PROBE_DEADLINE_MS };
  try {
    if (service === "pubmed") {
      const res = JSON.parse(
        await getOk(
          search,
          runWithNcbiRequestLimit,
          new URL(
            `${PUBMED_BASE}esearch.fcgi?${pubmedParams(options.keys, {
              term: query,
              datetype: "crdt",
              mindate: window.from.replaceAll("-", "/"),
              maxdate: window.to.replaceAll("-", "/"),
              retmode: "json",
              retmax: String(PROBE_SAMPLE_LIMIT),
            })}`,
          ),
          "application/json",
        ),
      ) as { esearchresult?: { count?: string; idlist?: ReadonlyArray<string>; ERROR?: string } };
      const r = res.esearchresult;
      if (!r || r.ERROR) throw new Error(r?.ERROR ?? "PubMed did not answer.");
      const count = Number(r.count);
      if (!/^\d+$/u.test(r.count ?? "") || !Number.isSafeInteger(count)) {
        throw new Error("PubMed sent no count.");
      }
      const pmids = (r.idlist ?? []).slice(0, PROBE_SAMPLE_LIMIT);
      let sampleTitles: string[] = [];
      if (pmids.length > 0) {
        const sum = JSON.parse(
          await getOk(
            search,
            runWithNcbiRequestLimit,
            new URL(
              `${PUBMED_BASE}esummary.fcgi?${pubmedParams(options.keys, {
                id: pmids.join(","),
                retmode: "json",
              })}`,
            ),
            "application/json",
          ),
        ) as { result?: Record<string, { title?: string }> };
        sampleTitles = pmids
          .map((id) => clean(sum.result?.[id]?.title))
          .filter((t): t is string => Boolean(t));
      }
      return { service, status: "ok", ...window, count, sampleTitles };
    }

    if (service === "openalex") {
      const url = new URL("https://api.openalex.org/works");
      url.searchParams.set("filter", openAlexFilter(query, window));
      url.searchParams.set("per-page", String(PROBE_SAMPLE_LIMIT));
      url.searchParams.set("page", "1");
      url.searchParams.set("sort", "publication_date:desc");
      url.searchParams.set("select", "id,title");
      if (options.keys.openAlex) {
        url.searchParams.set("api_key", Redacted.value(options.keys.openAlex));
      }
      const body = JSON.parse(
        await getOk(search, runWithOpenAlexSearchLimit, url, "application/json"),
      ) as { meta?: { count?: number }; results?: ReadonlyArray<{ title?: string | null }> };
      const count = body.meta?.count;
      if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
        throw new Error("OpenAlex sent an unexpected answer.");
      }
      const sampleTitles = (body.results ?? [])
        .map((w) => clean(w.title))
        .filter((t): t is string => Boolean(t))
        .slice(0, PROBE_SAMPLE_LIMIT);
      return { service, status: "ok", ...window, count, sampleTitles };
    }

    // arXiv
    const end = dayOffset(window.to, 1);
    const range = `submittedDate:[${window.from.replaceAll("-", "")}0000 TO ${end.replaceAll("-", "")}0000]`;
    const parameters = new URLSearchParams({
      search_query: `(${query}) AND ${range}`,
      start: "0",
      max_results: String(PROBE_SAMPLE_LIMIT),
    });
    const xml = await getOk(
      search,
      runWithArxivRequestLimit,
      new URL(`https://export.arxiv.org/api/query?${parameters}`),
      "application/atom+xml",
    );
    const error =
      /<id>\s*https?:\/\/arxiv\.org\/api\/errors[^<]*<\/id>[\s\S]*?<summary>([^<]*)</u.exec(xml);
    if (error) throw new Error(`arXiv: ${error[1]!.trim() || "the query was refused."}`);
    const count = Number(/<opensearch:totalResults[^>]*>\s*(\d+)\s*</u.exec(xml)?.[1]);
    if (!Number.isSafeInteger(count)) throw new Error("arXiv sent an unexpected answer.");
    const entries = parseArxivFeed(xml);
    const sampleTitles = entries
      .map((entry) => clean(entry.title))
      .filter((t): t is string => Boolean(t))
      .slice(0, PROBE_SAMPLE_LIMIT);
    return { service, status: "ok", ...window, count, sampleTitles };
  } catch (cause) {
    const error =
      (cause instanceof Error ? cause.message.trim() : "").slice(0, 300).trimEnd() ||
      "The service did not answer.";
    return { service, status: "error", ...window, sampleTitles: [], error };
  }
}

/** Runs live dry-run probes in parallel for all supplied service queries over the last `days`. */
export async function probeWatchQueries(
  queries: LiteratureWatchQueries,
  options: WatchSearchOptions & { readonly now: Date; readonly days?: number },
): Promise<ReadonlyArray<LiteratureWatchServiceProbe>> {
  const days = Math.max(1, Math.min(90, Math.round(options.days ?? 30)));
  const to = options.now.toISOString().slice(0, 10);
  const from = dayOffset(to, 1 - days);
  const window: Window = { from, to };
  return Promise.all(
    LITERATURE_WATCH_SERVICES.flatMap((service) => {
      const query = queries[service]?.trim();
      return query ? [probeWatchService(service, query, window, options)] : [];
    }),
  );
}
