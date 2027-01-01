// oxlint-disable effecttsgo/node-builtin-import -- The enrichment deadline uses an unref'ed native timer.
// oxlint-disable effecttsgo/global-date -- Retrieval evidence records an interoperable timestamp.
import * as NodeTimersPromises from "node:timers/promises";

import {
  abstractDocumentFromSections,
  normalizePersistentIdentifier,
  normalizeScientSourceAbstractDocument,
  type ScientSourceAbstractSection,
  type ScientSourceCandidate,
  type ScientSourceFieldProvenance,
  type ScientSourceIdentifier,
} from "@scientfactory/scient-sources";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { XMLParser } from "fast-xml-parser";

import {
  METADATA_USER_AGENT as USER_AGENT,
  requestMetadataJson,
  requestMetadataText,
} from "./metadataHttp.ts";
import { runWithNcbiRequestLimit } from "./NcbiRequestLane.ts";
import { runWithOpenAlexLimit } from "./ConnectorIdentifierLookup.ts";

const ENRICHMENT_DEADLINE_MS = 6_500;

const CrossrefResponse = Schema.Struct({
  message: Schema.Struct({
    DOI: Schema.optionalKey(Schema.String),
    abstract: Schema.optionalKey(Schema.String),
  }),
});

const EuropePmcResult = Schema.Struct({
  pmid: Schema.optionalKey(Schema.String),
  doi: Schema.optionalKey(Schema.String),
  abstractText: Schema.optionalKey(Schema.String),
});
const EuropePmcArticleResponse = Schema.Struct({ result: EuropePmcResult });
const EuropePmcSearchResponse = Schema.Struct({
  resultList: Schema.Struct({ result: Schema.Array(EuropePmcResult) }),
});

/** OpenAlex keeps an abstract as each word with its positions. */
const OpenAlexAbstractResponse = Schema.Struct({
  doi: Schema.optional(Schema.NullOr(Schema.String)),
  abstract_inverted_index: Schema.optional(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Array(Schema.Int))),
  ),
});

const decodeCrossrefResponse = Schema.decodeUnknownSync(CrossrefResponse);
const decodeOpenAlexAbstractResponse = Schema.decodeUnknownSync(OpenAlexAbstractResponse);
const decodeEuropePmcArticleResponse = Schema.decodeUnknownSync(EuropePmcArticleResponse);
const decodeEuropePmcSearchResponse = Schema.decodeUnknownSync(EuropePmcSearchResponse);

const pubmedXmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: true,
  preserveOrder: true,
  trimValues: true,
});

type AbstractOrigin = Extract<
  ScientSourceFieldProvenance["origin"],
  "crossref" | "europe-pmc" | "pubmed" | "openalex"
>;

interface AbstractEvidence {
  readonly abstract: string;
  readonly sections: ReadonlyArray<ScientSourceAbstractSection>;
  readonly origin: AbstractOrigin;
  readonly sourceField: string;
  readonly sourceIdentifier: ScientSourceIdentifier;
}

export interface AbstractResolvers {
  readonly pubmed: (pmid: string) => Promise<AbstractEvidence | null>;
  readonly crossref: (doi: string) => Promise<AbstractEvidence | null>;
  readonly europePmc: (identifier: ScientSourceIdentifier) => Promise<AbstractEvidence | null>;
  readonly openAlex: (doi: string) => Promise<AbstractEvidence | null>;
}

export interface EnrichmentOptions {
  readonly resolvers?: AbstractResolvers;
  readonly now?: () => Date;
  readonly deadlineMs?: number;
}

async function resolveBeforeDeadline(
  run: () => Promise<AbstractEvidence | null>,
  deadlineAt: number,
): Promise<AbstractEvidence | null> {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return null;
  return Promise.race([
    run().catch(() => null),
    NodeTimersPromises.setTimeout(remaining, null, { ref: false }),
  ]);
}

function trimmed(value: unknown): string | null {
  if (!Predicate.isString(value)) return null;
  const result = value.trim();
  return result ? result : null;
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

interface OrderedXmlNode {
  readonly content: unknown;
  readonly attributes: Readonly<Record<string, unknown>> | null;
}

function collectNamed(value: unknown, name: string, output: OrderedXmlNode[]): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectNamed(entry, name, output);
    return;
  }
  const object = record(value);
  if (!object) return;
  for (const [key, child] of Object.entries(object)) {
    if (key === name) {
      output.push({ content: child, attributes: record(object[":@"]) });
    }
    if (key === ":@") continue;
    collectNamed(child, name, output);
  }
}

function xmlText(value: unknown): string {
  if (Predicate.isString(value)) return value;
  if (Array.isArray(value)) {
    return value
      .map(xmlText)
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/gu, " ")
      .replace(/\s+([,.;:!?])/gu, "$1")
      .trim();
  }
  const object = record(value);
  if (!object) return "";
  return Object.entries(object)
    .filter(([key]) => !key.startsWith("@_"))
    .map(([, child]) => xmlText(child))
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/gu, " ")
    .replace(/\s+([,.;:!?])/gu, "$1")
    .trim();
}

function parsePubmedAbstract(xml: string): {
  readonly text: string;
  readonly sections: ReadonlyArray<ScientSourceAbstractSection>;
} | null {
  const parsed: unknown = pubmedXmlParser.parse(xml);
  const nodes: OrderedXmlNode[] = [];
  collectNamed(parsed, "AbstractText", nodes);
  const sections = nodes.flatMap((node): ReadonlyArray<ScientSourceAbstractSection> => {
    const text = xmlText(node.content);
    if (!text) return [];
    const rawLabel = trimmed(node.attributes?.["@_Label"] ?? node.attributes?.["@_NlmCategory"]);
    const title = rawLabel && !/^abstract$/iu.test(rawLabel) ? rawLabel : null;
    return [{ title, paragraphs: [text] }];
  });
  return abstractDocumentFromSections(sections);
}

async function resolvePubmedAbstract(pmid: string): Promise<AbstractEvidence | null> {
  try {
    const parameters = new URLSearchParams({
      db: "pubmed",
      id: pmid,
      retmode: "xml",
      tool: "scient_desktop",
    });
    const xml = await runWithNcbiRequestLimit(() =>
      requestMetadataText(
        new URL(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?${parameters}`),
        { "User-Agent": USER_AGENT },
      ),
    );
    const abstract = parsePubmedAbstract(xml);
    return abstract
      ? {
          abstract: abstract.text,
          sections: abstract.sections,
          origin: "pubmed",
          sourceField: "efetch/AbstractText",
          sourceIdentifier: { scheme: "pmid", value: pmid },
        }
      : null;
  } catch {
    return null;
  }
}

async function resolveCrossrefAbstract(doi: string): Promise<AbstractEvidence | null> {
  try {
    const encodedDoi = doi.split("/").map(encodeURIComponent).join("/");
    const value = await requestMetadataJson(
      new URL(`https://api.crossref.org/works/${encodedDoi}`),
      { Accept: "application/json", "User-Agent": USER_AGENT },
    );
    const response = decodeCrossrefResponse(value);
    if (
      normalizePersistentIdentifier("doi", response.message.DOI ?? doi) !==
      normalizePersistentIdentifier("doi", doi)
    ) {
      return null;
    }
    const abstract = normalizeScientSourceAbstractDocument(response.message.abstract);
    return abstract
      ? {
          abstract: abstract.text,
          sections: abstract.sections,
          origin: "crossref",
          sourceField: "works/{doi}/abstract",
          sourceIdentifier: { scheme: "doi", value: doi },
        }
      : null;
  } catch {
    return null;
  }
}

function evidenceFromEuropePmc(
  result: typeof EuropePmcResult.Type,
  identifier: ScientSourceIdentifier,
): AbstractEvidence | null {
  const expected = normalizePersistentIdentifier(identifier.scheme, identifier.value);
  const actual =
    identifier.scheme === "pmid"
      ? normalizePersistentIdentifier("pmid", result.pmid ?? "")
      : normalizePersistentIdentifier("doi", result.doi ?? "");
  if (expected !== actual) return null;
  const abstract = normalizeScientSourceAbstractDocument(result.abstractText);
  return abstract
    ? {
        abstract: abstract.text,
        sections: abstract.sections,
        origin: "europe-pmc",
        sourceField: "core/abstractText",
        sourceIdentifier: identifier,
      }
    : null;
}

async function resolveEuropePmcAbstract(
  identifier: ScientSourceIdentifier,
): Promise<AbstractEvidence | null> {
  try {
    if (identifier.scheme === "pmid") {
      const value = await requestMetadataJson(
        new URL(
          `https://www.ebi.ac.uk/europepmc/webservices/rest/article/MED/${encodeURIComponent(identifier.value)}?resultType=core&format=json`,
        ),
        { Accept: "application/json", "User-Agent": USER_AGENT },
      );
      return evidenceFromEuropePmc(decodeEuropePmcArticleResponse(value).result, identifier);
    }
    const parameters = new URLSearchParams({
      query: `DOI:"${identifier.value}"`,
      resultType: "core",
      format: "json",
      pageSize: "2",
    });
    const value = await requestMetadataJson(
      new URL(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?${parameters}`),
      { Accept: "application/json", "User-Agent": USER_AGENT },
    );
    const results = decodeEuropePmcSearchResponse(value).resultList.result;
    return (
      results
        .map((result) => evidenceFromEuropePmc(result, identifier))
        .find((evidence) => evidence !== null) ?? null
    );
  } catch {
    return null;
  }
}

function evidenceFromOpenAlex(
  work: typeof OpenAlexAbstractResponse.Type,
  doi: string,
): AbstractEvidence | null {
  const found = work.doi?.replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, "") ?? "";
  const index = work.abstract_inverted_index;
  if (
    !index ||
    normalizePersistentIdentifier("doi", found) !== normalizePersistentIdentifier("doi", doi)
  )
    return null;
  const words: string[] = [];
  for (const [word, positions] of Object.entries(index))
    for (const position of positions) words[position] = word;
  const abstract = normalizeScientSourceAbstractDocument(
    words.filter((word) => word !== undefined).join(" "),
  );
  return abstract
    ? {
        abstract: abstract.text,
        sections: abstract.sections,
        origin: "openalex",
        sourceField: "works/{doi}/abstract_inverted_index",
        sourceIdentifier: { scheme: "doi", value: doi },
      }
    : null;
}

async function resolveOpenAlexAbstract(doi: string): Promise<AbstractEvidence | null> {
  try {
    const url = new URL(`https://api.openalex.org/works/doi:${encodeURI(doi)}`);
    url.searchParams.set("select", "doi,abstract_inverted_index");
    const value = await runWithOpenAlexLimit(() =>
      requestMetadataJson(url, { Accept: "application/json", "User-Agent": USER_AGENT }),
    );
    return evidenceFromOpenAlex(decodeOpenAlexAbstractResponse(value), doi);
  } catch {
    return null;
  }
}

const defaultResolvers: AbstractResolvers = {
  pubmed: resolvePubmedAbstract,
  crossref: resolveCrossrefAbstract,
  europePmc: resolveEuropePmcAbstract,
  openAlex: resolveOpenAlexAbstract,
};

function identifier(
  candidate: ScientSourceCandidate,
  scheme: "doi" | "pmid",
): ScientSourceIdentifier | null {
  const found = candidate.identifiers.find(
    (value) => value.scheme.trim().toLowerCase() === scheme && value.value.trim(),
  );
  return found ? { scheme, value: found.value.trim() } : null;
}

/**
 * Fills only a missing abstract using exact public identifiers. Adapter- or
 * user-supplied abstracts always win, and lookup failure never blocks import.
 */
export async function enrichScientSourceCandidate(
  candidate: ScientSourceCandidate,
  options: EnrichmentOptions = {},
): Promise<ScientSourceCandidate> {
  if (normalizeScientSourceAbstractDocument(candidate.abstract)) return candidate;
  const pmid = identifier(candidate, "pmid");
  const doi = identifier(candidate, "doi");
  if (!pmid && !doi) return candidate;

  const resolvers = options.resolvers ?? defaultResolvers;
  const attempts: Array<() => Promise<AbstractEvidence | null>> = [];
  if (pmid) {
    attempts.push(() => resolvers.pubmed(pmid.value));
    attempts.push(() => resolvers.europePmc(pmid));
  }
  if (doi) {
    attempts.push(() => resolvers.crossref(doi.value));
    if (!pmid) attempts.push(() => resolvers.europePmc(doi));
    attempts.push(() => resolvers.openAlex(doi.value));
  }
  const deadlineAt = Date.now() + (options.deadlineMs ?? ENRICHMENT_DEADLINE_MS);
  let evidence: AbstractEvidence | null = null;
  for (const attempt of attempts) {
    evidence = await resolveBeforeDeadline(attempt, deadlineAt);
    if (evidence) break;
  }
  if (!evidence) return candidate;

  const now = options.now ?? (() => new Date());
  return {
    ...candidate,
    abstract: evidence.abstract,
    abstractSections: [...evidence.sections],
    fieldProvenance: [
      ...candidate.fieldProvenance.filter((entry) => entry.field !== "abstract"),
      {
        field: "abstract",
        origin: evidence.origin,
        sourceField: evidence.sourceField,
        sourceIdentifier: evidence.sourceIdentifier,
        retrievedAt: now().toISOString(),
      },
    ],
  };
}

export const sourceMetadataEnricherInternals = {
  evidenceFromEuropePmc,
  parsePubmedAbstract,
  evidenceFromOpenAlex,
  resolveCrossrefAbstract,
};
