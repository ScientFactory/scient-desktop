// @effect-diagnostics globalDate:off globalTimers:off -- ISO service windows and bounded Promise-based HTTP.
import {
  isWellFormedDoi,
  literatureWatchSpans,
  literatureWatchSpansWithout,
  type LiteratureWatchFound,
  type LiteratureWatchPlannedSpan,
  type LiteratureWatchRunPlan,
  type LiteratureWatchService,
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
// What the agent is shown of an abstract: long enough for most structured abstracts, short enough
// that 30 fit one answer. A longer one is cut and marked, so a detail it lacks is not "not stated".
const MAX_ABSTRACT = 3_000;
const MAX_COMMENT = 1_000;
const MAX_AUTHORS = 12;
// A page of 200 PubMed records with abstracts runs to several megabytes.
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const RESPONSE_DEADLINE_MS = 90_000;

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
  /** When the service must stop, in the clock's milliseconds. */
  readonly deadline: number;
  readonly clock: () => number;
}

/** The service ran out of time; the days it did not reach wait for the next run. */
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

// Raw XML text (PubMed's titles and abstracts keep their inline markup) loses tags and entities.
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

/**
 * One record as the watch stores it. Services send names and venues with stray spaces and dates
 * of every shape; the stored schema takes neither, so every field is cleaned here.
 */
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
  const abstract = fullAbstract?.slice(0, MAX_ABSTRACT).trim();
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
    ...(abstract && fullAbstract!.length > MAX_ABSTRACT ? { abstractCut: true as const } : {}),
    ...(comment ? { comment } : {}),
    ...(venue ? { venue } : {}),
    ...(rest.published && /^\d{4}-\d{2}-\d{2}$/u.test(rest.published)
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
  stopNodes: ["*.ArticleTitle", "*.AbstractText"],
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

/** The electronic date when PubMed has one, else the issue's; a missing day or month is the 1st. */
function pubmedDate(article: Node): string | undefined {
  const electronic = nodes(article["ArticleDate"])[0] ?? node(article["ArticleDate"]);
  const issue = node(node(node(article["Journal"])["JournalIssue"])["PubDate"]);
  const date = text(electronic["Year"]) ? electronic : issue;
  const year = text(date["Year"]);
  if (!year || !/^\d{4}$/u.test(year)) return undefined;
  const rawMonth = text(date["Month"]) ?? "1";
  const month = /^\d+$/u.test(rawMonth)
    ? Number(rawMonth)
    : MONTHS.indexOf(rawMonth.slice(0, 3).toLowerCase()) + 1;
  const day = Number(text(date["Day"]) ?? "1");
  return `${year}-${two(month || 1)}-${two(day || 1)}`;
}

/**
 * Exactly the PMIDs asked for must come back, once each; books count but a watch does not show
 * them. Any other answer fails the service, so those days are searched again.
 */
function parsePubmed(
  xml: string,
  asked: ReadonlyArray<string>,
): ReadonlyArray<LiteratureWatchFound> {
  const set = node(node(pubmedParser.parse(xml))["PubmedArticleSet"]);
  const articles = nodes(set["PubmedArticle"]);
  const answered = [
    ...articles.map((entry) => text(node(entry["MedlineCitation"])["PMID"])),
    ...nodes(set["PubmedBookArticle"]).map((entry) => text(node(entry["BookDocument"])["PMID"])),
  ];
  const wanted = new Set(asked);
  const matched = new Set(answered.filter((pmid) => pmid !== undefined && wanted.has(pmid)));
  if (answered.length !== asked.length || matched.size !== asked.length) {
    throw new WatchResponseError(`PubMed sent ${matched.size} of ${asked.length} records.`);
  }
  return articles.map((entry) => {
    const citation = node(entry["MedlineCitation"]);
    const article = node(citation["Article"]);
    const ids = nodes(node(node(entry["PubmedData"])["ArticleIdList"])["ArticleId"]);
    const id = (type: string) => text(ids.find((item) => item["@_IdType"] === type));
    const doi = id("doi")?.toLowerCase();
    const pmcid = id("pmc");
    const pmid = text(citation["PMID"]);
    const year = pubmedDate(article);
    const authors = nodes(node(article["AuthorList"])["Author"]).flatMap((author) => {
      const last = text(author["LastName"]);
      const name = last
        ? `${last} ${text(author["Initials"]) ?? ""}`.trim()
        : text(author["CollectiveName"]);
      return name ? [name] : [];
    });
    return record(text(article["ArticleTitle"]), {
      abstract: ((node(article["Abstract"])["AbstractText"] as ReadonlyArray<unknown>) ?? [])
        .map((part) => [text(node(part)["@_Label"]), text(part)].filter(Boolean).join(": "))
        .join(" "),
      authors,
      ...(text(node(article["Journal"])["Title"])
        ? { venue: text(node(article["Journal"])["Title"])! }
        : {}),
      ...(year ? { published: year } : {}),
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

async function searchPubmed(query: string, window: Window, limit: number, options: SearchOptions) {
  const base = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/";
  const parameters = (values: Record<string, string>) =>
    new URLSearchParams({
      db: "pubmed",
      tool: "scient_desktop",
      ...values,
      ...(options.keys.ncbi ? { api_key: Redacted.value(options.keys.ncbi) } : {}),
    });
  const search = JSON.parse(
    await getOk(
      options,
      runWithNcbiRequestLimit,
      new URL(
        `${base}esearch.fcgi?${parameters({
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
      new URL(`${base}efetch.fcgi?${parameters({ id: chunk.join(","), retmode: "xml" })}`),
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

async function searchOpenAlex(
  query: string,
  window: Window,
  limit: number,
  options: SearchOptions,
) {
  const found: LiteratureWatchFound[] = [];
  const ids = new Set<string>();
  let total: number | undefined;
  // Without a key OpenAlex refuses cursor paging; page numbers reach the first 10,000 results.
  for (let page = 1; ; page += 1) {
    const url = new URL("https://api.openalex.org/works");
    url.searchParams.set(
      "filter",
      // `search` also matches full text, far too loosely for a watch; a comma would end the filter.
      `title_and_abstract.search:${query.replaceAll(",", " ")},from_publication_date:${window.from},to_publication_date:${window.to}`,
    );
    url.searchParams.set("per-page", String(OPENALEX_PAGE));
    url.searchParams.set("page", String(page));
    url.searchParams.set(
      "select",
      "id,doi,title,publication_date,type,abstract_inverted_index,ids,authorships,primary_location",
    );
    if (options.keys.openAlex)
      url.searchParams.set("api_key", Redacted.value(options.keys.openAlex));
    const body = JSON.parse(
      await getOk(options, runWithOpenAlexSearchLimit, url, "application/json"),
    ) as { meta?: { count?: number }; results?: ReadonlyArray<OpenAlexWork> };
    const count = body.meta?.count;
    if (
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      !Array.isArray(body.results)
    ) {
      throw new WatchResponseError("OpenAlex sent an unexpected answer.");
    }
    // A count or record moving between pages could push a record off them unseen.
    if (total !== undefined && count !== total) {
      throw new WatchResponseError("OpenAlex's results changed while reading.");
    }
    total = count;
    if (total > limit) return { found: [], total, capped: true };
    const results = body.results;
    const expected = Math.min(OPENALEX_PAGE, total - (page - 1) * OPENALEX_PAGE);
    if (results.length !== expected) {
      throw new WatchResponseError(
        `OpenAlex sent ${results.length} of ${expected} records on a page.`,
      );
    }
    for (const work of results) {
      if (
        typeof work?.id !== "string" ||
        !/^https?:\/\/openalex\.org\/W\d+$/u.test(work.id) ||
        ids.has(work.id)
      )
        throw new WatchResponseError("OpenAlex's results changed while reading.");
      ids.add(work.id);
    }
    try {
      found.push(...results.map(openAlexRecord));
    } catch (cause) {
      if (cause instanceof WatchResponseError) throw cause;
      throw new WatchResponseError("OpenAlex returned a malformed record.", { cause });
    }
    if (page * OPENALEX_PAGE >= total) break;
  }
  return { found, total, capped: false };
}

async function searchArxiv(query: string, window: Window, limit: number, options: SearchOptions) {
  // arXiv's bounds are minutes, and a paper submitted within the last one falls outside a 23:59
  // bound; the next midnight takes it, and a paper submitted exactly then is left to its own day.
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
    // arXiv answers a bad query with HTTP 200 and a single entry describing the error.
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
/**
 * And at most this many bytes of them, so three services' long abstracts in Chinese or Japanese
 * still fit the store's 64 MiB run file; the days left over wait for the next run.
 */
const RUN_SERVICE_BYTES = 18 * 1024 * 1024;
/** A service slower than this leaves the days it has not reached for the next run. */
const RUN_SERVICE_DEADLINE_MS = 3 * 60_000;
const DAY_MS = 86_400_000;
const dayOffset = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * One service's planned days, never thrown. A span holding more than one search returns is split
 * by days; one day may hold up to a whole run's records. Days read in full go in `read`; a day
 * holding more than an empty run can read goes in `blocked`; whatever the run had no room or time
 * for, or did not reach before the service failed, is neither, and waits for the next run.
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
  // Room is counted in the service's own records, which may be more than the titles kept.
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
        (sum, item) => sum + Buffer.byteLength(JSON.stringify(item, null, 2)),
        0,
      );
      if (result.capped || bytes + resultBytes > RUN_SERVICE_BYTES) {
        if (!oneDay) {
          split(span, halfDays, newestFirst);
          continue;
        }
        // Days that only exceed the remaining room can fit a later run.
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
      // Only a service that read every planned day knows how many records they held.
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
