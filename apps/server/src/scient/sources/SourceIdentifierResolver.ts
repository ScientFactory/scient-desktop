// oxlint-disable effecttsgo/node-builtin-import -- The lookup deadline uses an unref'ed native timer.
// oxlint-disable effecttsgo/global-date -- Retrieval evidence records an interoperable timestamp.
import * as NodeTimersPromises from "node:timers/promises";

import {
  arxivIdOfDoi,
  editorialNoticeKind,
  isbn13,
  canonicalConnectorIdentifier,
  isValidIsbn,
  isWellFormedArxivId,
  isWellFormedOpenAlexWorkId,
  isWellFormedSemanticScholarId,
  isWellFormedDoi,
  isWellFormedPmid,
  normalizePersistentIdentifier,
  normalizeScientSourceAbstractDocument,
  plainTextFromMarkup,
  SOURCE_ADD_IDENTIFIER_SCHEMES,
  type SourceAddIdentifierScheme,
  type ScientSourceAbstractSection,
  type ScientSourceCandidate,
  type ScientSourceCreator,
  type ScientSourceEditorialNotice,
  type ScientSourceFieldProvenance,
  type ScientSourceIdentifier,
  type ScientSourceTopic,
  type ScientSourceType,
} from "@scientfactory/scient-sources";
import * as Context from "effect/Context";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { ARXIV_IDS_PER_REQUEST, lookupArxivIds } from "./ArxivIdentifierLookup.ts";
import {
  lookupOpenAlexWork,
  lookupSemanticScholarPaper,
  type FollowIdentifier,
} from "./ConnectorIdentifierLookup.ts";
import { ISBNS_PER_REQUEST, lookupIsbns } from "./IsbnIdentifierLookup.ts";
import { METADATA_USER_AGENT, requestMetadata, type MetadataRequest } from "./metadataHttp.ts";
import { runWithNcbiRequestLimit } from "./NcbiRequestLane.ts";
import { publicationYear } from "./publicationYear.ts";

const LOOKUP_DEADLINE_MS = 6_500;
// Dice over content words: accepts a title with one wrong or missing word but rejects two
// papers that share only their topic words.
const TITLE_MATCH_THRESHOLD = 0.6;

const CslText = Schema.Union([Schema.String, Schema.Number, Schema.Array(Schema.String)]);
const CslCreator = Schema.Struct({
  given: Schema.optionalKey(Schema.String),
  family: Schema.optionalKey(Schema.String),
  literal: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
});
const CslDate = Schema.Struct({
  "date-parts": Schema.optionalKey(
    Schema.Array(Schema.Array(Schema.Union([Schema.String, Schema.Number, Schema.Null]))),
  ),
  raw: Schema.optionalKey(Schema.String),
});
const CslMetadata = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(CslText),
  author: Schema.optionalKey(Schema.Array(CslCreator)),
  issued: Schema.optionalKey(CslDate),
  DOI: Schema.optionalKey(Schema.String),
  ISBN: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  ISSN: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  abstract: Schema.optionalKey(Schema.String),
  "container-title": Schema.optionalKey(CslText),
  publisher: Schema.optionalKey(CslText),
  volume: Schema.optionalKey(CslText),
  issue: Schema.optionalKey(CslText),
  page: Schema.optionalKey(CslText),
  "article-number": Schema.optionalKey(CslText),
  language: Schema.optionalKey(Schema.String),
  URL: Schema.optionalKey(Schema.String),
  // Read leniently: an unexpected shape here must not turn a found DOI into "unavailable".
  "updated-by": Schema.optionalKey(Schema.Unknown),
  relation: Schema.optionalKey(Schema.Unknown),
});
export type CslMetadata = typeof CslMetadata.Type;

const PubmedAuthor = Schema.Struct({ name: Schema.optionalKey(Schema.String) });
const PubmedArticleId = Schema.Struct({
  idtype: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.String),
});
const PubmedSummary = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  authors: Schema.optionalKey(Schema.Array(PubmedAuthor)),
  pubdate: Schema.optionalKey(Schema.String),
  fulljournalname: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String),
  volume: Schema.optionalKey(Schema.String),
  issue: Schema.optionalKey(Schema.String),
  pages: Schema.optionalKey(Schema.String),
  lang: Schema.optionalKey(Schema.Array(Schema.String)),
  articleids: Schema.optionalKey(Schema.Array(PubmedArticleId)),
  pubtype: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Unknown),
});
export type PubmedSummary = typeof PubmedSummary.Type;
const PubmedResponse = Schema.Struct({
  result: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  error: Schema.optionalKey(Schema.Unknown),
});

const decodeCslMetadata = Schema.decodeUnknownSync(Schema.fromJsonString(CslMetadata));
const decodeCrossrefWork = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ message: CslMetadata })),
);
const decodePubmedResponse = Schema.decodeUnknownSync(PubmedResponse);
const decodePubmedSummary = Schema.decodeUnknownSync(PubmedSummary);

function text(value: unknown): string | null {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  const raw = typeof first === "number" ? String(first) : Predicate.isString(first) ? first : "";
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

export function cslIssuedDate(issued: CslMetadata["issued"]): {
  readonly raw: string | null;
  readonly year: number | null;
} {
  const raw = text(issued?.raw);
  const datePart = issued?.["date-parts"]?.[0] ?? [];
  const values = datePart
    .slice(0, 3)
    .map((value) =>
      typeof value === "number"
        ? value
        : typeof value === "string"
          ? Number.parseInt(value, 10)
          : Number.NaN,
    );
  const [issuedYear, month, day] = values;
  const validYear =
    issuedYear !== undefined && issuedYear >= 1500 && issuedYear <= 2199 ? issuedYear : null;
  const validMonth = month !== undefined && month >= 1 && month <= 12 ? month : null;
  const validDay =
    day !== undefined && validMonth !== null
      ? day >= 1 && day <= new Date(Date.UTC(validYear ?? 2000, validMonth, 0)).getUTCDate()
        ? day
        : null
      : null;
  const formatted =
    validYear === null
      ? null
      : [
          String(validYear),
          ...(validMonth === null ? [] : [String(validMonth).padStart(2, "0")]),
          ...(validDay === null ? [] : [String(validDay).padStart(2, "0")]),
        ].join("-");
  return {
    raw: raw ?? formatted,
    year: validYear ?? publicationYear(raw),
  };
}

/** Crossref titles carry inline markup and line breaks from the deposited XML. */
function cslTitle(value: CslMetadata["title"]): string | null {
  return plainTextFromMarkup(text(value));
}

function cslCreators(
  values: ReadonlyArray<typeof CslCreator.Type> | undefined,
): ReadonlyArray<ScientSourceCreator> {
  return (values ?? []).flatMap((value): ReadonlyArray<ScientSourceCreator> => {
    const givenName = text(value.given);
    const familyName = text(value.family);
    const literalName =
      text(value.literal) ?? (!givenName && !familyName ? text(value.name) : null);
    return givenName || familyName || literalName
      ? [{ creatorType: "author", givenName, familyName, literalName }]
      : [];
  });
}

function sourceTypeFromCsl(value: string | undefined): ScientSourceType {
  switch (value) {
    case "article-journal":
    case "journal-article":
    case "article-magazine":
    case "article-newspaper":
      return "article";
    case "proceedings-article":
    case "paper-conference":
      return "conference-paper";
    case "book-chapter":
    case "chapter":
      return "book-chapter";
    case "monograph":
    case "book":
      return "book";
    case "dissertation":
    case "thesis":
      return "thesis";
    case "report":
      return "report";
    case "dataset":
      return "dataset";
    case "webpage":
    case "post-weblog":
      return "web";
    default:
      return "other";
  }
}

function mergeIdentifiers(
  values: ReadonlyArray<ScientSourceIdentifier>,
): ReadonlyArray<ScientSourceIdentifier> {
  const seen = new Set<string>();
  return values.filter((identifier) => {
    const key = normalizePersistentIdentifier(identifier.scheme, identifier.value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A notice the registry links to the work, such as a retraction or correction (Crossref `updated-by`). */
export interface RegistryUpdateNotice {
  readonly type: string;
  readonly doi: string | null;
  readonly date: string | null;
  readonly source: string | null;
}

/** A typed link to another work (Crossref `relation`), such as `is-preprint-of`. */
export interface RegistryRelation {
  readonly type: string;
  readonly idType: string | null;
  readonly id: string;
}

/** Registry metadata in candidate field shapes; null or empty means the registry omitted it. */
export interface ResolvedSourceMetadata {
  readonly type: ScientSourceType | null;
  /** The registry's own name for a type Scient has no type for ("standard"). */
  readonly customType?: string | null;
  readonly title: string | null;
  readonly creators: ReadonlyArray<ScientSourceCreator>;
  readonly issuedRaw: string | null;
  readonly issuedYear: number | null;
  readonly identifiers: ReadonlyArray<ScientSourceIdentifier>;
  readonly abstract: string | null;
  readonly abstractSections: ReadonlyArray<ScientSourceAbstractSection>;
  readonly containerTitle: string | null;
  readonly publisher: string | null;
  readonly volume: string | null;
  readonly issue: string | null;
  readonly pages: string | null;
  /** Direct Works API fields, distinct from the DOI resolver response. */
  readonly crossrefFields?: "all" | ReadonlyArray<RegistryField>;
  readonly pageSource?: "article-number";
  readonly language: string | null;
  readonly url: string | null;
  /** Retractions and corrections the registry reported; absent when it keeps no such data. */
  readonly editorialNotices?: ReadonlyArray<ScientSourceEditorialNotice>;
  readonly updates?: ReadonlyArray<RegistryUpdateNotice>;
  readonly relations?: ReadonlyArray<RegistryRelation>;
  /** arXiv's categories, read from the same response. */
  readonly topics?: ReadonlyArray<ScientSourceTopic>;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function cslUpdates(value: unknown): ReadonlyArray<RegistryUpdateNotice> {
  return (Array.isArray(value) ? value : []).flatMap(
    (entry): ReadonlyArray<RegistryUpdateNotice> => {
      if (!isRecord(entry)) return [];
      const type = text(entry.type)?.toLowerCase();
      if (!type) return [];
      const updated = isRecord(entry.updated) ? entry.updated : null;
      const dateTime = text(updated?.["date-time"]);
      return [
        {
          type,
          doi: text(entry.DOI),
          date: dateTime ? dateTime.slice(0, 10) : null,
          source: text(entry.source),
        },
      ];
    },
  );
}

function cslRelations(value: unknown): ReadonlyArray<RegistryRelation> {
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([type, items]) =>
    (Array.isArray(items) ? items : [items]).flatMap((item): ReadonlyArray<RegistryRelation> => {
      if (!isRecord(item)) return [];
      const id = text(item.id);
      return id ? [{ type, idType: text(item["id-type"])?.toLowerCase() ?? null, id }] : [];
    }),
  );
}

function nonEmpty<K extends string, A>(
  key: K,
  values: ReadonlyArray<A>,
): { readonly [P in K]?: ReadonlyArray<A> } {
  return (values.length > 0 ? { [key]: values } : {}) as { readonly [P in K]?: ReadonlyArray<A> };
}

/** The retraction, withdrawal, concern and correction notices among a work's registry updates. */
function editorialNoticesFromUpdates(
  updates: ReadonlyArray<RegistryUpdateNotice>,
): ReadonlyArray<ScientSourceEditorialNotice> {
  return updates.flatMap((update): ReadonlyArray<ScientSourceEditorialNotice> => {
    const kind = editorialNoticeKind(update.type);
    if (!kind) return [];
    return [
      {
        kind,
        ...(update.doi ? { doi: update.doi.toLowerCase() } : {}),
        ...(update.date ? { date: update.date } : {}),
        ...(update.source ? { source: update.source } : {}),
      },
    ];
  });
}

function metadataFromCsl(csl: CslMetadata, doi: string): ResolvedSourceMetadata {
  const issued = cslIssuedDate(csl.issued);
  const resolvedDoi = text(csl.DOI) ?? doi;
  // arXiv's DOI registry calls a deposit an article; it is a preprint.
  const type = arxivIdOfDoi(resolvedDoi) ? "preprint" : sourceTypeFromCsl(csl.type);
  const issns = typeof csl.ISSN === "string" ? [csl.ISSN] : (csl.ISSN ?? []);
  const isbn = text(csl.ISBN);
  const abstract = normalizeScientSourceAbstractDocument(csl.abstract);
  const updates = cslUpdates(csl["updated-by"]);
  const customType = type === "other" ? text(csl.type) : null;
  return {
    type: type === "other" ? null : type,
    ...(customType ? { customType } : {}),
    title: cslTitle(csl.title),
    creators: cslCreators(csl.author),
    issuedRaw: issued.raw,
    issuedYear: issued.year,
    identifiers: mergeIdentifiers([
      { scheme: "doi", value: resolvedDoi },
      ...(isbn ? [{ scheme: "isbn", value: isbn }] : []),
      ...issns.flatMap((value) => {
        const issn = text(value);
        return issn ? [{ scheme: "issn", value: issn }] : [];
      }),
    ]),
    abstract: abstract?.text ?? null,
    abstractSections: abstract?.sections ?? [],
    containerTitle: text(csl["container-title"]),
    publisher: text(csl.publisher),
    volume: text(csl.volume),
    issue: text(csl.issue),
    pages: text(csl.page) ?? text(csl["article-number"]),
    ...(!text(csl.page) && text(csl["article-number"])
      ? { pageSource: "article-number" as const }
      : {}),
    language: text(csl.language),
    url: text(csl.URL) ?? `https://doi.org/${resolvedDoi}`,
    ...nonEmpty("updates", updates),
    ...nonEmpty("relations", cslRelations(csl.relation)),
    editorialNotices: editorialNoticesFromUpdates(updates),
  };
}

/** PubMed summaries write personal names as "Family INITIALS"; collective names stay literal. */
function pubmedCreator(name: string): ScientSourceCreator {
  const match = /^(.+?) ([A-Z]{1,4})$/u.exec(name);
  return match?.[1] && match[2]
    ? { creatorType: "author", givenName: match[2], familyName: match[1], literalName: null }
    : { creatorType: "author", givenName: null, familyName: null, literalName: name };
}

function metadataFromPubmed(pmid: string, summary: PubmedSummary): ResolvedSourceMetadata {
  const issuedRaw = text(summary.pubdate);
  return {
    type: "article",
    title: text(summary.title),
    creators: (summary.authors ?? []).flatMap((author): ReadonlyArray<ScientSourceCreator> => {
      const name = text(author.name);
      return name ? [pubmedCreator(name)] : [];
    }),
    issuedRaw,
    issuedYear: publicationYear(issuedRaw),
    identifiers: mergeIdentifiers([
      { scheme: "pmid", value: pmid },
      ...(summary.articleids ?? []).flatMap((identifier) => {
        const scheme = text(identifier.idtype)?.toLowerCase();
        const value = text(identifier.value);
        return scheme && value && ["doi", "pmc"].includes(scheme) ? [{ scheme, value }] : [];
      }),
    ]),
    abstract: null,
    abstractSections: [],
    containerTitle: text(summary.fulljournalname) ?? text(summary.source),
    publisher: null,
    volume: text(summary.volume),
    issue: text(summary.issue),
    pages: text(summary.pages),
    language: text(summary.lang?.[0]),
    url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    // PubMed marks the retracted article itself; its notices carry other publication types.
    editorialNotices:
      Array.isArray(summary.pubtype) && summary.pubtype.includes("Retracted Publication")
        ? [{ kind: "retraction", source: "pubmed" }]
        : [],
  };
}

/** The registry whose record supplied resolved metadata, as recorded in field provenance. */
export type RegistryOrigin = Extract<
  ScientSourceFieldProvenance["origin"],
  "doi" | "pubmed" | "arxiv" | "open-library" | "google-books" | "openalex" | "semantic-scholar"
>;

/** What a catalogue (OpenAlex, Semantic Scholar) says of a work, which no registry has checked. */
export interface CatalogueRecord {
  readonly metadata: ResolvedSourceMetadata;
  readonly origin: Extract<RegistryOrigin, "openalex" | "semantic-scholar">;
}

export type SourceIdentifierResolution =
  | {
      readonly status: "found";
      readonly identifier: ScientSourceIdentifier;
      readonly metadata: ResolvedSourceMetadata;
      readonly retrievedAt: string;
      /** Absent for DOI and PMID, whose registry follows from the scheme. */
      readonly origin?: RegistryOrigin;
      /** Only a catalogue has the work: it exists there, but is not registry-verified. */
      readonly catalogueOnly?: true;
    }
  | {
      readonly status: "not-found";
      readonly identifier: ScientSourceIdentifier;
      /** The registry identifier a catalogue named for it, which its registry does not have. */
      readonly named?: ScientSourceIdentifier;
    }
  | {
      readonly status: "unavailable";
      readonly identifier: ScientSourceIdentifier;
      /** The catalogue's record while the registry it names cannot be reached. */
      readonly catalogue?: CatalogueRecord & { readonly retrievedAt: string };
    };

export type IdentifierLookup =
  | {
      readonly status: "found";
      readonly metadata: ResolvedSourceMetadata;
      readonly origin?: RegistryOrigin;
      readonly catalogueOnly?: true;
    }
  | { readonly status: "not-found"; readonly named?: ScientSourceIdentifier }
  | { readonly status: "unavailable"; readonly catalogue?: CatalogueRecord };
type Lookup = IdentifierLookup;

/** Spaces requests to one registry; lookups default to each registry's shared lane. */
export type RequestPace = <A>(run: () => Promise<A>) => Promise<A>;

/** Lets a multi-request lookup keep answers it has at the deadline and start no more requests. */
export interface LookupProgress {
  readonly signal: AbortSignal;
  readonly answer: (value: string, lookup: Lookup) => void;
}

const isSuccess = (status: number) => status >= 200 && status < 300;

async function lookupDoi(
  doi: string,
  request: MetadataRequest,
  _keys: ResearchKeys,
  progress?: LookupProgress,
): Promise<Lookup> {
  const url = new URL(`https://doi.org/${doi.split("/").map(encodeURIComponent).join("/")}`);
  const response = await request(
    url,
    {
      Accept: "application/vnd.citationstyles.csl+json",
      "User-Agent": METADATA_USER_AGENT,
    },
    { deadlineMs: LOOKUP_DEADLINE_MS },
  ).catch(() => undefined);
  // A denial by the send gate is final. Only the resolver can say the DOI is unregistered.
  if (response?.status === 0) return { status: "unavailable" };
  if (response?.status === 404 && response.url.origin === url.origin)
    return { status: "not-found" };
  let primary: ResolvedSourceMetadata | undefined;
  if (response && isSuccess(response.status)) {
    try {
      const csl = decodeCslMetadata(response.body);
      // A different DOI alone is not proof of an alias. Never silently retarget a source.
      if (!csl.DOI || canonicalIdentifier("doi", csl.DOI) === doi)
        primary = metadataFromCsl(csl, doi);
    } catch {
      // A resolver can return an HTML landing page even on a successful request.
    }
  }
  if (
    primary?.title &&
    (primary.type !== "article" || (primary.creators.length && primary.containerTitle))
  )
    return { status: "found", metadata: primary };
  // A slow optional lookup must not cost a usable primary record at the outer deadline.
  if (primary?.title) progress?.answer(doi, { status: "found", metadata: primary, origin: "doi" });
  if (progress?.signal.aborted) return { status: "unavailable" };
  const fallback = await request(
    new URL("https://api.crossref.org/works/" + encodeURIComponent(doi)),
    { Accept: "application/json", "User-Agent": METADATA_USER_AGENT },
    { deadlineMs: 2200 },
  )
    .then((reply) => (isSuccess(reply.status) ? decodeCrossrefWork(reply.body).message : undefined))
    .catch(() => undefined);
  if (fallback?.DOI && canonicalIdentifier("doi", fallback.DOI) === doi) {
    const extra = metadataFromCsl(fallback, doi);
    if (extra.title && !primary?.title)
      return { status: "found", metadata: { ...extra, crossrefFields: "all" } };
    if (primary?.title && extra.title && titlesAgree(primary.title, extra.title)) {
      // Keep the resolver's dates, edition and identifiers together. Fill only missing byline and journal.
      const crossrefFields: RegistryField[] = [];
      if (!primary.creators.length && extra.creators.length) crossrefFields.push("creators");
      if (!primary.containerTitle && extra.containerTitle) crossrefFields.push("containerTitle");
      return {
        status: "found",
        metadata: {
          ...primary,
          crossrefFields,
          creators: primary.creators.length ? primary.creators : extra.creators,
          containerTitle: primary.containerTitle ?? extra.containerTitle,
        },
      };
    }
  }
  return primary?.title ? { status: "found", metadata: primary } : { status: "unavailable" };
}

async function lookupPmid(
  pmid: string,
  request: MetadataRequest,
  keys: ResearchKeys = {},
): Promise<Lookup> {
  const parameters = new URLSearchParams({
    db: "pubmed",
    id: pmid,
    retmode: "json",
    tool: "scient_desktop",
    ...(keys.ncbi ? { api_key: Redacted.value(keys.ncbi) } : {}),
  });
  const response = await runWithNcbiRequestLimit(() =>
    request(new URL(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?${parameters}`), {
      "User-Agent": METADATA_USER_AGENT,
    }),
  );
  if (!isSuccess(response.status)) return { status: "unavailable" };
  const decoded = decodePubmedResponse(JSON.parse(response.body));
  const entry = decoded.result?.[pmid];
  if (entry === undefined) {
    return { status: decoded.result || decoded.error !== undefined ? "not-found" : "unavailable" };
  }
  const summary = decodePubmedSummary(entry);
  if (summary.error !== undefined) return { status: "not-found" };
  return { status: "found", metadata: metadataFromPubmed(pmid, summary) };
}

interface IdentifierScheme {
  readonly wellFormed: (value: string) => boolean;
  /** Identifiers one lookup call answers; DOI and PMID go one at a time. */
  readonly perRequest: number;
  readonly lookup: (
    values: ReadonlyArray<string>,
    request: MetadataRequest,
    pace: RequestPace | undefined,
    keys: ResearchKeys,
    progress?: LookupProgress,
  ) => Promise<ReadonlyMap<string, Lookup>>;
}

const one =
  (
    lookup: (
      value: string,
      request: MetadataRequest,
      keys: ResearchKeys,
      progress?: LookupProgress,
    ) => Promise<Lookup>,
  ) =>
  async (
    values: ReadonlyArray<string>,
    request: MetadataRequest,
    _pace: RequestPace | undefined,
    keys: ResearchKeys,
    progress?: LookupProgress,
  ) =>
    new Map(
      await Promise.all(
        values.map(async (value) => [value, await lookup(value, request, keys, progress)] as const),
      ),
    );

/** Every scheme the resolver checks, in the order a source's identifiers are tried. */
const IDENTIFIER_SCHEMES: Readonly<Record<SourceAddIdentifierScheme, IdentifierScheme>> = {
  doi: { wellFormed: isWellFormedDoi, perRequest: 1, lookup: one(lookupDoi) },
  pmid: { wellFormed: isWellFormedPmid, perRequest: 1, lookup: one(lookupPmid) },
  arxiv: {
    wellFormed: isWellFormedArxivId,
    perRequest: ARXIV_IDS_PER_REQUEST,
    lookup: lookupArxivIds,
  },
  isbn: {
    wellFormed: isValidIsbn,
    perRequest: ISBNS_PER_REQUEST,
    lookup: (values, request, pace, keys, progress) =>
      lookupIsbns(values, request, pace, progress, keys),
  },
  openalex: {
    wellFormed: isWellFormedOpenAlexWorkId,
    perRequest: 1,
    lookup: catalogue(lookupOpenAlexWork),
  },
  s2: {
    wellFormed: isWellFormedSemanticScholarId,
    perRequest: 1,
    lookup: catalogue(lookupSemanticScholarPaper),
  },
};

function catalogue(lookup: typeof lookupOpenAlexWork) {
  return async (
    values: ReadonlyArray<string>,
    request: MetadataRequest,
    pace: RequestPace | undefined,
    keys: ResearchKeys,
    progress?: LookupProgress,
  ) =>
    new Map(
      await Promise.all(
        values.map(
          async (value) =>
            [
              value,
              await lookup(
                value,
                request,
                keys,
                followRegistry(
                  request,
                  keys,
                  pace,
                  progress && {
                    signal: progress.signal,
                    answer: (_, answer) => progress.answer(value, answer),
                  },
                ),
                pace,
              ),
            ] as const,
        ),
      ),
    );
}

/** A catalogue entry's registry record, through the same lookups as any identifier. */
function followRegistry(
  request: MetadataRequest,
  keys: ResearchKeys,
  pace: RequestPace | undefined,
  progress?: LookupProgress,
): FollowIdentifier {
  return async (scheme, value) => {
    const canonical = canonicalIdentifier(scheme, value);
    if (!IDENTIFIER_SCHEMES[scheme].wellFormed(canonical)) return { status: "not-found" };
    if (progress?.signal.aborted) return { status: "unavailable" };
    const answers = await IDENTIFIER_SCHEMES[scheme].lookup(
      [canonical],
      request,
      pace,
      keys,
      progress,
    );
    return answers.get(canonical) ?? { status: "unavailable" };
  };
}

function canonicalIdentifier(scheme: SourceAddIdentifierScheme, value: string): string {
  if (scheme === "openalex" || scheme === "s2")
    return canonicalConnectorIdentifier(scheme, value) ?? value.trim();
  const normalized = normalizePersistentIdentifier(scheme, value).slice(scheme.length + 1);
  return scheme === "isbn" ? (isbn13(normalized) ?? normalized) : normalized;
}

/**
 * The identifier a source is checked against: DOI, then PMID, arXiv ID, ISBN, and last an
 * OpenAlex or Semantic Scholar ID, which is followed to its registry.
 */
export function verifiableSourceIdentifier(
  identifiers: ReadonlyArray<ScientSourceIdentifier>,
): ScientSourceIdentifier | null {
  for (const scheme of SOURCE_ADD_IDENTIFIER_SCHEMES) {
    const found = identifiers.find(
      (identifier) => identifier.scheme.trim().toLowerCase() === scheme && identifier.value.trim(),
    );
    if (found) return { scheme, value: canonicalIdentifier(scheme, found.value) };
  }
  return null;
}

export interface SourceIdentifierResolverOptions {
  readonly request?: MetadataRequest;
  readonly now?: () => Date;
  readonly deadlineMs?: number;
  /** Replaces the per-registry request spacing, so tests do not wait on it. */
  readonly pace?: RequestPace;
  readonly keys?: ResearchKeys;
}

/** The user's keys from Accounts for registries that take one; each is optional. */
export interface ResearchKeys {
  readonly openAlex?: Redacted.Redacted<string>;
  readonly semanticScholar?: Redacted.Redacted<string>;
  readonly ncbi?: Redacted.Redacted<string>;
  readonly googleBooks?: Redacted.Redacted<string>;
  /** Unpaywall takes an email address instead of a key. */
  readonly unpaywallEmail?: Redacted.Redacted<string>;
  /**
   * An agent's keys are checked again as each request carrying one leaves (`gatedRequest`): Off,
   * Remove, a narrower scope or a new value since they were read sends nothing.
   */
  readonly beforeSend?: (url: URL, headers: Readonly<Record<string, string>>) => Promise<boolean>;
}

/** The request as `keys` allow it: one its gate refuses goes nowhere and answers unavailable. */
export const gatedRequest =
  (request: MetadataRequest, keys: ResearchKeys): MetadataRequest =>
  async (url, headers, limits) =>
    keys.beforeSend === undefined || (await keys.beforeSend(url, headers))
      ? request(url, headers, limits)
      : { status: 0, body: "", url };

async function lookupBeforeDeadline(
  scheme: SourceAddIdentifierScheme,
  values: ReadonlyArray<string>,
  options: SourceIdentifierResolverOptions,
): Promise<ReadonlyMap<string, Lookup>> {
  const answered = new Map<string, Lookup>();
  const stop = new AbortController();
  const lookup = IDENTIFIER_SCHEMES[scheme]
    .lookup(
      values,
      gatedRequest(options.request ?? requestMetadata, options.keys ?? {}),
      options.pace,
      options.keys ?? {},
      {
        signal: stop.signal,
        answer: (value, answer) => answered.set(value, answer),
      },
    )
    .catch(() => null);
  const deadline = NodeTimersPromises.setTimeout(options.deadlineMs ?? LOOKUP_DEADLINE_MS, null, {
    ref: false,
    signal: stop.signal,
  }).catch(() => null);
  const result = await Promise.race([lookup, deadline]);
  stop.abort();
  return new Map(
    values.map((value) => [
      value,
      result?.get(value) ?? answered.get(value) ?? { status: "unavailable" },
    ]),
  );
}

function resolutionFrom(
  identifier: ScientSourceIdentifier & { readonly scheme: SourceAddIdentifierScheme },
  outcome: Lookup,
  now: () => Date,
): SourceIdentifierResolution {
  if (outcome.status === "not-found")
    return { status: "not-found", identifier, ...(outcome.named ? { named: outcome.named } : {}) };
  if (outcome.status === "unavailable")
    return {
      status: "unavailable",
      identifier,
      ...(outcome.catalogue
        ? { catalogue: { ...outcome.catalogue, retrievedAt: now().toISOString() } }
        : {}),
    };
  return {
    status: "found",
    identifier,
    metadata: outcome.metadata,
    retrievedAt: now().toISOString(),
    ...(outcome.origin ? { origin: outcome.origin } : {}),
    ...(outcome.catalogueOnly ? { catalogueOnly: true } : {}),
  };
}

export async function resolveSourceIdentifier(
  identifiers: ReadonlyArray<ScientSourceIdentifier>,
  options: SourceIdentifierResolverOptions = {},
): Promise<SourceIdentifierResolution | null> {
  const identifier = verifiableSourceIdentifier(identifiers);
  if (!identifier) return null;
  const [resolution] = await resolveSourceIdentifierBatch([identifier], options);
  return resolution ?? null;
}

/**
 * Resolves each identifier as its own work, grouping lookups per registry so arXiv and
 * Open Library answer many in one request. Results keep the input order; an identifier of
 * a scheme the resolver does not check is not found.
 */
export async function resolveSourceIdentifierBatch(
  identifiers: ReadonlyArray<ScientSourceIdentifier>,
  options: SourceIdentifierResolverOptions = {},
): Promise<ReadonlyArray<SourceIdentifierResolution>> {
  const now = options.now ?? (() => new Date());
  const checked = identifiers.map((input) => {
    const identifier = verifiableSourceIdentifier([input]);
    return identifier && IDENTIFIER_SCHEMES[identifier.scheme as SourceAddIdentifierScheme]
      ? { identifier: identifier as ScientSourceIdentifier & { scheme: SourceAddIdentifierScheme } }
      : { identifier: null, input };
  });
  const pending = new Map<SourceAddIdentifierScheme, Array<string>>();
  for (const entry of checked) {
    const identifier = entry.identifier;
    if (!identifier || !IDENTIFIER_SCHEMES[identifier.scheme].wellFormed(identifier.value))
      continue;
    const values = pending.get(identifier.scheme) ?? [];
    if (!values.includes(identifier.value)) values.push(identifier.value);
    pending.set(identifier.scheme, values);
  }
  const answers = new Map<string, Lookup>();
  await Promise.all(
    [...pending].map(async ([scheme, values]) => {
      const size = IDENTIFIER_SCHEMES[scheme].perRequest;
      // DOI and PMID lookups run a few at a time so no lookup waits out its deadline in a lane.
      const parallel = size === 1 ? 4 : 1;
      const chunks = Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
        values.slice(index * size, (index + 1) * size),
      );
      for (let start = 0; start < chunks.length; start += parallel) {
        const settled = await Promise.all(
          chunks
            .slice(start, start + parallel)
            .map((chunk) => lookupBeforeDeadline(scheme, chunk, options)),
        );
        for (const result of settled) {
          for (const [value, lookup] of result) answers.set(`${scheme}:${value}`, lookup);
        }
      }
    }),
  );
  return checked.map((entry): SourceIdentifierResolution => {
    if (!entry.identifier) {
      return { status: "not-found", identifier: entry.input };
    }
    const lookup = answers.get(`${entry.identifier.scheme}:${entry.identifier.value}`) ?? {
      status: "not-found",
    };
    return resolutionFrom(entry.identifier, lookup, now);
  });
}

export type ResolveSourceIdentifier = (
  identifiers: ReadonlyArray<ScientSourceIdentifier>,
  keys?: ResearchKeys,
) => Promise<SourceIdentifierResolution | null>;

export const SourceIdentifierLookup = Context.Reference<ResolveSourceIdentifier>(
  "scient/sources/SourceIdentifierLookup",
  {
    defaultValue: () => (identifiers, keys) =>
      resolveSourceIdentifier(identifiers, keys ? { keys } : {}),
  },
);

const TITLE_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "of",
  "on",
  "or",
  "the",
  "to",
  "via",
  "with",
]);

function normalizedTitle(value: string, tag: string): string {
  return value
    .replace(/<[^>]*>/gu, tag)
    .replace(/&(?:[a-z]+|#\d+);/giu, " ")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Whether an agent's title plausibly names the work its identifier resolved to. */
export function titlesAgree(claimed: string, resolved: string): boolean {
  // A tag may part two words or stand inside one, as in "CO<sub>2</sub>".
  return (
    normalizedTitlesAgree(normalizedTitle(claimed, " "), normalizedTitle(resolved, " ")) ||
    normalizedTitlesAgree(normalizedTitle(claimed, ""), normalizedTitle(resolved, ""))
  );
}

function normalizedTitlesAgree(left: string, right: string): boolean {
  if (!left || !right) return true;
  const words = (value: string) =>
    new Set(value.split(" ").filter((word) => !TITLE_STOPWORDS.has(word)));
  const leftWords = words(left);
  const rightWords = words(right);
  if (leftWords.size === 0 || rightWords.size === 0) return false;
  // Containment accepts a subtitle-less title, but a one- or two-word claim fits too many works.
  const contained = ` ${right} `.includes(` ${left} `) || ` ${left} `.includes(` ${right} `);
  if (contained && Math.min(leftWords.size, rightWords.size) >= 3) return true;
  const shared = [...leftWords].filter((word) => rightWords.has(word)).length;
  return (2 * shared) / (leftWords.size + rightWords.size) >= TITLE_MATCH_THRESHOLD;
}

const REGISTRY_SOURCE_FIELDS = {
  doi: {
    type: "type",
    title: "title",
    creators: "author",
    issuedRaw: "issued",
    issuedYear: "issued",
    abstract: "abstract",
    containerTitle: "container-title",
    publisher: "publisher",
    volume: "volume",
    issue: "issue",
    pages: "page",
    language: "language",
    url: "URL",
    identifiers: "DOI/ISBN/ISSN",
  },
  pubmed: {
    type: null,
    title: "title",
    creators: "authors",
    issuedRaw: "pubdate",
    issuedYear: "pubdate",
    abstract: null,
    containerTitle: "fulljournalname",
    publisher: null,
    volume: "volume",
    issue: "issue",
    pages: "pages",
    language: "lang",
    url: "pmid",
    identifiers: "articleids",
  },
  arxiv: {
    type: null,
    title: "title",
    creators: "author",
    issuedRaw: "published",
    issuedYear: "published",
    abstract: "summary",
    containerTitle: null,
    publisher: null,
    volume: null,
    issue: null,
    pages: null,
    language: null,
    url: "id",
    identifiers: "arxiv:doi",
  },
  "open-library": {
    type: null,
    title: "title",
    creators: "authors",
    issuedRaw: "publish_date",
    issuedYear: "publish_date",
    abstract: null,
    containerTitle: null,
    publisher: "publishers",
    volume: null,
    issue: null,
    pages: null,
    language: null,
    url: "url",
    identifiers: "identifiers",
  },
  "google-books": {
    type: null,
    title: "title",
    creators: "authors",
    issuedRaw: "publishedDate",
    issuedYear: "publishedDate",
    abstract: null,
    containerTitle: null,
    publisher: "publisher",
    volume: null,
    issue: null,
    pages: null,
    language: "language",
    url: "canonicalVolumeLink",
    identifiers: "industryIdentifiers",
  },
  openalex: {
    type: "type",
    title: "title",
    creators: "authorships",
    issuedRaw: "publication_year",
    issuedYear: "publication_year",
    abstract: null,
    containerTitle: "primary_location.source",
    publisher: null,
    volume: "biblio.volume",
    issue: "biblio.issue",
    pages: "biblio",
    language: "language",
    url: "id",
    identifiers: "id",
  },
  "semantic-scholar": {
    type: null,
    title: "title",
    creators: "authors",
    issuedRaw: "publicationDate",
    issuedYear: "year",
    abstract: null,
    containerTitle: "journal",
    publisher: null,
    volume: "journal.volume",
    issue: null,
    pages: "journal.pages",
    language: null,
    url: "paperId",
    identifiers: "paperId",
  },
} as const satisfies Record<RegistryOrigin, Record<string, string | null>>;
type RegistryField = keyof (typeof REGISTRY_SOURCE_FIELDS)["doi"];

/**
 * Makes registry metadata authoritative for the bibliographic fields it supplies. Fields the
 * registry omits, tags, and a missing-abstract fallback keep the candidate's values.
 */
export function applyResolvedSourceMetadata(
  candidate: ScientSourceCandidate,
  resolution: Extract<SourceIdentifierResolution, { readonly status: "found" }>,
): ScientSourceCandidate {
  const { metadata } = resolution;
  const origin = resolution.origin ?? (resolution.identifier.scheme === "doi" ? "doi" : "pubmed");
  const identifiers = mergeIdentifiers([...candidate.identifiers, ...metadata.identifiers]);
  // Keep fuller pagination only when both descriptions agree on the work and starting page.
  const range = candidate.pages?.match(/^(\d+)\s*[-–—]+\s*(\d+)$/u);
  const cataloguePages = candidate.fieldProvenance.some(
    (entry) => entry.field === "pages" && entry.origin === "openalex",
  );
  const conflictingPages =
    cataloguePages &&
    candidate.title &&
    metadata.title &&
    !titlesAgree(candidate.title, metadata.title);
  const keepRange =
    range &&
    !conflictingPages &&
    metadata.pageSource !== "article-number" &&
    metadata.pages === range[1];
  const supplied: Record<RegistryField, boolean> = {
    type: metadata.type !== null,
    title: metadata.title !== null,
    creators: metadata.creators.length > 0,
    issuedRaw: metadata.issuedRaw !== null,
    issuedYear: metadata.issuedYear !== null,
    abstract: metadata.abstract !== null,
    containerTitle: metadata.containerTitle !== null,
    publisher: metadata.publisher !== null,
    volume: metadata.volume !== null,
    issue: metadata.issue !== null,
    pages: metadata.pages !== null && !keepRange,
    language: metadata.language !== null && candidate.language === null,
    url: metadata.url !== null,
    identifiers: identifiers.length > candidate.identifiers.length,
  };
  const taken = new Set(
    (Object.keys(supplied) as Array<RegistryField>).filter((field) => supplied[field]),
  );
  const replaced = (field: string) =>
    taken.has(field as RegistryField) ||
    (field === "pages" && Boolean(conflictingPages)) ||
    (field === "abstractSections" && taken.has("abstract")) ||
    (field === "customType" && taken.has("type"));
  const { abstractSections: _candidateSections, ...withoutSections } = candidate;
  const abstractSections = supplied.abstract
    ? metadata.abstractSections.length > 0
      ? { abstractSections: [...metadata.abstractSections] }
      : {}
    : candidate.abstractSections
      ? { abstractSections: candidate.abstractSections }
      : {};
  const doi = metadata.identifiers.find((id) => id.scheme === "doi");
  const provenance: ReadonlyArray<ScientSourceFieldProvenance> = [...taken].map((field) => {
    const direct = metadata.crossrefFields === "all" || metadata.crossrefFields?.includes(field);
    const sourceField =
      field === "pages" && metadata.pageSource
        ? metadata.pageSource
        : REGISTRY_SOURCE_FIELDS[origin][field];
    return {
      field,
      origin: direct ? "crossref" : origin,
      sourceField: direct && sourceField ? "works/{doi}/" + sourceField : sourceField,
      sourceIdentifier: direct && doi ? doi : resolution.identifier,
      retrievedAt: resolution.retrievedAt,
    };
  });
  return {
    ...withoutSections,
    ...abstractSections,
    type: metadata.type ?? candidate.type,
    ...(metadata.type
      ? { customType: null }
      : metadata.customType && candidate.type === "other" && !candidate.customType
        ? { customType: metadata.customType }
        : {}),
    title: metadata.title ?? candidate.title,
    creators: supplied.creators ? metadata.creators : candidate.creators,
    // The registry's list is the work's own; the file's "and others" no longer applies.
    ...(supplied.creators ? { incompleteCreatorRoles: [] } : {}),
    issuedRaw: metadata.issuedRaw ?? candidate.issuedRaw,
    issuedYear: metadata.issuedYear ?? candidate.issuedYear,
    identifiers,
    abstract: metadata.abstract ?? candidate.abstract,
    containerTitle: metadata.containerTitle ?? candidate.containerTitle,
    publisher: metadata.publisher ?? candidate.publisher,
    volume: metadata.volume ?? candidate.volume,
    issue: metadata.issue ?? candidate.issue,
    pages: supplied.pages || conflictingPages ? metadata.pages : candidate.pages,
    language: candidate.language ?? metadata.language,
    url: metadata.url ?? candidate.url,
    fieldProvenance: [
      ...candidate.fieldProvenance.filter((entry) => !replaced(entry.field)),
      ...provenance,
    ],
  };
}

export function creatorDisplayName(creator: ScientSourceCreator): string | null {
  return (
    creator.literalName ??
    ([creator.givenName, creator.familyName].filter(Boolean).join(" ") || null)
  );
}
