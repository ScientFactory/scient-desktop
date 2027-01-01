import { isPrivateNetworkHost } from "@t3tools/shared/hostClassification";
import { publisherOf } from "@t3tools/shared/scientPaperLinks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import { registryContactEmail } from "../sources/metadataHttp.ts";
import type { ResearchKeys } from "../sources/SourceIdentifierResolver.ts";

const MAX_PDF_BYTES = 200 * 1024 * 1024;
const OPENALEX = "https://api.openalex.org";
const UNPAYWALL = "https://api.unpaywall.org";

const decodeDoi = (doi: string) => {
  try {
    return decodeURIComponent(doi);
  } catch {
    return doi;
  }
};

/** A DOI anywhere in a link or text: `10.1038/s41586-020-2649-2`, minus trailing punctuation. */
export function doiIn(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const url = URL.parse(text);
  const parts =
    url && /^https?:$/u.test(url.protocol)
      ? [url.pathname, ...url.searchParams.values(), url.hash]
      : [text];
  const match = parts.join(" ").match(/\b(10\.\d{4,9}\/[^\s"<>]+)/u)?.[1];
  if (!match) return undefined;
  // Parenthesized suffixes occur in real DOIs. Strip only unmatched citation punctuation.
  let clean = match.replace(/[.,;\]]+$/u, "");
  const excess = clean.split(")").length - clean.split("(").length;
  if (excess > 0)
    clean = clean.slice(0, clean.length - Math.min(excess, clean.match(/\)+$/u)?.[0].length ?? 0));
  return URL.canParse(`https://doi.org/${clean}`) ? decodeDoi(clean).toLowerCase() : undefined;
}

const Biblio = Schema.Struct({
  first_page: Schema.optional(Schema.NullOr(Schema.String)),
  last_page: Schema.optional(Schema.NullOr(Schema.String)),
});
const Location = Schema.Struct({
  is_oa: Schema.optional(Schema.NullOr(Schema.Boolean)),
  pdf_url: Schema.optional(Schema.NullOr(Schema.String)),
  landing_page_url: Schema.optional(Schema.NullOr(Schema.String)),
  version: Schema.optional(Schema.NullOr(Schema.String)),
});
const Work = Schema.Struct({
  doi: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  publication_year: Schema.optional(Schema.NullOr(Schema.Number)),
  authorships: Schema.optional(
    Schema.Array(Schema.Struct({ author: Schema.Struct({ display_name: Schema.String }) })),
  ),
  biblio: Schema.optional(Schema.NullOr(Biblio)),
  primary_location: Schema.optional(Schema.NullOr(Location)),
  locations: Schema.optional(Schema.Array(Location)),
});
const decodeWork = Schema.decodeUnknownOption(Schema.fromJsonString(Work));
const UnpaywallRecord = Schema.Struct({
  oa_locations: Schema.optional(
    Schema.Array(
      Schema.Struct({
        url_for_pdf: Schema.optional(Schema.NullOr(Schema.String)),
        url: Schema.optional(Schema.NullOr(Schema.String)),
        version: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});
const decodeUnpaywall = Schema.decodeUnknownOption(Schema.fromJsonString(UnpaywallRecord));
const Handle = Schema.Struct({
  values: Schema.Array(Schema.Struct({ data: Schema.Struct({ value: Schema.Unknown }) })),
});
const decodeMissingHandle = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ responseCode: Schema.Literal(100), handle: Schema.String }),
  ),
);
const decodeHandle = Schema.decodeUnknownOption(Schema.fromJsonString(Handle));
export type PaperVersion = "published" | "accepted" | "preprint" | "unknown";

const versionOf = (value: string | null | undefined): PaperVersion =>
  value === "publishedVersion"
    ? "published"
    : value === "acceptedVersion"
      ? "accepted"
      : value === "submittedVersion"
        ? "preprint"
        : "unknown";

export interface Paper {
  readonly doi?: string;
  readonly arxiv?: string;
  readonly title?: string;
  readonly year?: number;
  readonly firstAuthor?: string;
  readonly landingUrl: string;
  /** The article at its publisher, once known: a DOI link can't carry a university's sign-in. */
  readonly articleUrl?: string;
  /** Its length in print, which tells a preview from the paper. */
  readonly pages?: number;
  readonly pageRange?: string;
  /** Free legal copies, the published version first. */
  readonly openAccess: ReadonlyArray<{
    readonly pdfUrl?: string;
    /** No direct PDF address is known; the article page names it. */
    readonly pageUrl?: string;
    readonly version: PaperVersion;
  }>;
}

/** A research key's gate, run as the request carrying it leaves; refused, nothing goes. */
type SendGate = ResearchKeys["beforeSend"];

const getText = Effect.fn("Papers.getText")(function* (
  http: HttpClient.HttpClient,
  url: string,
  urlParams: Record<string, string | Redacted.Redacted<string>> = {},
  gate?: SendGate,
) {
  if (gate !== undefined) {
    const address = new URL(url);
    for (const [name, value] of Object.entries(urlParams))
      address.searchParams.set(name, typeof value === "string" ? value : Redacted.value(value));
    if (!(yield* Effect.promise(() => gate(address, {})))) return undefined;
  }
  return yield* http
    .execute(HttpClientRequest.get(url, { headers: { accept: "application/json" }, urlParams }))
    .pipe(
      Effect.flatMap((response) =>
        response.status === 200 ? Effect.asSome(response.text) : Effect.succeedNone,
      ),
      Effect.timeoutOption("15 seconds"),
      Effect.map((text) => Option.getOrUndefined(Option.flatten(text))),
      Effect.orElseSucceed(() => undefined),
    );
});

const publishedFirst = (copies: Paper["openAccess"]) =>
  copies.toSorted(
    (a, b) =>
      Number(b.version === "published") - Number(a.version === "published") ||
      Number("pdfUrl" in b) - Number("pdfUrl" in a),
  );

/** Unpaywall's free copies of a DOI; it asks for the caller's email instead of a key. */
const unpaywallCopies = Effect.fn("Papers.unpaywallCopies")(function* (
  http: HttpClient.HttpClient,
  doi: string,
  email: Redacted.Redacted<string>,
  gate?: SendGate,
) {
  const text = yield* getText(http, `${UNPAYWALL}/v2/${encodeURI(doi)}`, { email }, gate);
  const record = text === undefined ? Option.none() : decodeUnpaywall(text);
  if (Option.isNone(record)) return [];
  return (record.value.oa_locations ?? []).flatMap((location): Paper["openAccess"] => {
    const version = versionOf(location.version);
    if (location.url_for_pdf) return [{ pdfUrl: location.url_for_pdf, version }];
    return location.url ? [{ pageUrl: location.url, version }] : [];
  });
});

function paperFrom(
  work: typeof Work.Type,
  doi: string,
  url: string | undefined,
): Paper | undefined {
  const resolvedDoi = doiIn(work.doi ?? undefined);
  if (work.doi && resolvedDoi !== doi) return undefined;
  const copies = (work.locations ?? []).flatMap((location): Paper["openAccess"] => {
    const version = versionOf(location.version);
    if (!location.is_oa) return [];
    if (location.pdf_url) return [{ pdfUrl: location.pdf_url, version }];
    return location.landing_page_url ? [{ pageUrl: location.landing_page_url, version }] : [];
  });
  const first = Number(work.biblio?.first_page);
  const last = Number(work.biblio?.last_page);
  const pages = last >= first && first > 0 ? last - first + 1 : undefined;
  const numericRange = /^[1-9]\d{0,8}$/u;
  const hasRange =
    resolvedDoi &&
    work.title?.trim() &&
    last > first &&
    numericRange.test(work.biblio?.first_page ?? "") &&
    numericRange.test(work.biblio?.last_page ?? "");
  return {
    doi,
    ...(hasRange ? { pageRange: `${first}-${last}` } : {}),
    ...(pages ? { pages } : {}),
    ...(work.title ? { title: work.title } : {}),
    ...(work.publication_year ? { year: work.publication_year } : {}),
    ...(work.authorships?.[0] ? { firstAuthor: work.authorships[0].author.display_name } : {}),
    landingUrl: url ?? `https://doi.org/${doi}`,
    openAccess: publishedFirst(copies),
  };
}

/** An arXiv id in an abs or pdf link, such as `1706.03762`. */
const arxivIn = (url: string | undefined) =>
  url?.match(/^https:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/([\w./-]+?)(?:v\d+)?(?:\.pdf)?$/u)?.[1];

/** Where a DOI points. Elsevier's address needs its article page, not its redirector. */
export const articleAddress = Effect.fn("Papers.articleAddress")(function* (doi: string) {
  const http = yield* HttpClient.HttpClient;
  const address = `https://doi.org/api/handles/${doi.split("/").map(encodeURIComponent).join("/")}?type=URL`;
  const reply = yield* http.get(address, { headers: { accept: "application/json" } }).pipe(
    Effect.flatMap((response) =>
      response.status === 200 || response.status === 404
        ? Effect.map(response.text, (body) => ({ status: response.status, body }))
        : Effect.undefined,
    ),
    Effect.timeout("15 seconds"),
    Effect.orElseSucceed(() => undefined),
  );
  if (!reply) return undefined;
  // Only a matching HANDLE_NOT_FOUND is conclusive. A generic 404 still permits a browser lookup.
  if (reply.status === 404) {
    const missing = decodeMissingHandle(reply.body);
    return Option.isSome(missing) && missing.value.handle.toLowerCase() === doi.toLowerCase()
      ? null
      : undefined;
  }
  const handle = decodeHandle(reply.body);
  const url = Option.isSome(handle) ? handle.value.values[0]?.data.value : undefined;
  if (typeof url !== "string" || !URL.canParse(url)) return undefined;
  const pii = url.match(/^https?:\/\/linkinghub\.elsevier\.com\/retrieve\/pii\/([^/?#]+)/u)?.[1];
  return pii ? `https://www.sciencedirect.com/science/article/pii/${pii}` : url;
});

const decodeLinks = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      message: Schema.Struct({
        DOI: Schema.String,
        link: Schema.Array(
          Schema.Struct({
            URL: Schema.String,
            "content-type": Schema.optional(Schema.String),
            "content-version": Schema.optional(Schema.String),
          }),
        ),
      }),
    }),
  ),
);

/** A publisher-deposited version of record is a browser destination, never evidence of open access. */
export const registeredPdf = Effect.fn("Papers.registeredPdf")(function* (
  doi: string,
  article: string,
) {
  const http = yield* HttpClient.HttpClient;
  const contact = registryContactEmail();
  const text = yield* getText(
    http,
    `https://api.crossref.org/works/${encodeURIComponent(doi)}`,
    contact ? { mailto: Redacted.make(contact) } : {},
  );
  const record = text && decodeLinks(text);
  if (
    !record ||
    Option.isNone(record) ||
    record.value.message.DOI.toLowerCase() !== doi.toLowerCase()
  )
    return undefined;
  const publisher = publisherOf(article);
  for (const link of record.value.message.link) {
    if (link["content-version"] !== "vor" || !URL.canParse(link.URL)) continue;
    const url = new URL(link.URL);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      isPrivateNetworkHost(url.hostname)
    )
      continue;
    const host = publisherOf(url.href);
    if (host !== publisher && !(publisher === "doi.apa.org" && host === "psycnet.apa.org"))
      continue;
    const type = link["content-type"];
    if (
      type !== "application/pdf" &&
      !((!type || type === "unspecified") && /\.pdf$/iu.test(url.pathname))
    )
      continue;
    url.hash = "";
    if (url.href !== article) return url.href;
  }
  return undefined;
});

/** Try Unpaywall after the listed published copies fail, without requesting the same link twice. */
export const additionalCopies = Effect.fn("Papers.additionalCopies")(function* (
  paper: Paper,
  keys: ResearchKeys,
) {
  const contact = registryContactEmail();
  const email = keys.unpaywallEmail ?? (contact ? Redacted.make(contact) : undefined);
  if (!paper.doi || !email) return [];
  const more = yield* unpaywallCopies(
    yield* HttpClient.HttpClient,
    paper.doi,
    email,
    keys.beforeSend,
  );
  const address = (copy: Paper["openAccess"][number]) => copy.pdfUrl ?? copy.pageUrl;
  const tried = new Set(paper.openAccess.map(address));
  return publishedFirst(more).filter((copy) => {
    const url = address(copy);
    if (!url || tried.has(url)) return false;
    tried.add(url);
    return true;
  });
});

/** What OpenAlex knows about the paper a DOI or link names. */
export const lookUpPaper = Effect.fn("Papers.lookUp")(function* (
  input: {
    readonly doi?: string | undefined;
    readonly url?: string | undefined;
  },
  keys: ResearchKeys = {},
) {
  const http = yield* HttpClient.HttpClient;
  const doi = doiIn(input.doi) ?? doiIn(input.url);
  // The Library's registry contact email goes to OpenAlex as mailto and stands in for Unpaywall's.
  const contact = registryContactEmail();
  if (doi) {
    const text = yield* getText(
      http,
      `${OPENALEX}/works/doi:${encodeURI(doi)}`,
      {
        ...(keys.openAlex ? { api_key: keys.openAlex } : {}),
        ...(contact ? { mailto: Redacted.make(contact) } : {}),
      },
      keys.beforeSend,
    );
    const work = text === undefined ? Option.none() : decodeWork(text);
    const paper =
      (Option.isSome(work) ? paperFrom(work.value, doi, input.url) : undefined) ??
      ({
        doi,
        landingUrl: input.url ?? `https://doi.org/${doi}`,
        // A resolver link alone is no evidence of an open-access copy.
        openAccess: [],
      } satisfies Paper);
    return paper;
  }
  const arxiv = arxivIn(input.url);
  if (arxiv)
    return {
      arxiv,
      landingUrl: `https://arxiv.org/abs/${arxiv}`,
      openAccess: [{ pdfUrl: `https://arxiv.org/pdf/${arxiv}`, version: "preprint" }],
    } satisfies Paper;
  return input.url
    ? ({
        landingUrl: input.url,
        openAccess: [{ pageUrl: input.url, version: "unknown" }],
      } satisfies Paper)
    : undefined;
});

/** A response's bytes up to the size limit, or nothing when it is larger. */
const readBody = Effect.fn("Papers.readBody")(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  yield* response.stream.pipe(
    Stream.takeWhile((chunk) => {
      size += chunk.byteLength;
      if (size <= MAX_PDF_BYTES) chunks.push(chunk);
      return size <= MAX_PDF_BYTES;
    }),
    Stream.runDrain,
  );
  return size <= MAX_PDF_BYTES ? Buffer.concat(chunks) : undefined;
});

/** A file's bytes when they are a PDF, read up to the size limit. */
const downloadPdf = Effect.fn("Papers.downloadPdf")(
  function* (url: string) {
    const http = yield* HttpClient.HttpClient;
    const response = yield* http.execute(
      HttpClientRequest.get(url, { headers: { accept: "application/pdf,*/*;q=0.5" } }),
    );
    if (response.status !== 200) return undefined;
    const bytes = yield* readBody(response);
    return bytes && isPdf(bytes) ? bytes : undefined;
  },
  Effect.timeoutOption("90 seconds"),
  Effect.map(Option.getOrUndefined),
  Effect.orElseSucceed(() => undefined),
);

const META_PDF =
  /<meta[^>]*name=["']citation_pdf_url["'][^>]*content=["']([^"']+)["'][^>]*>|<meta[^>]*content=["']([^"']+)["'][^>]*name=["']citation_pdf_url["'][^>]*>/iu;

/** The PDF address an article page declares for scholarly indexers. */
export function citationPdfUrl(html: string, pageUrl: string) {
  const match = META_PDF.exec(html);
  const found = (match?.[1] ?? match?.[2])?.replaceAll("&amp;", "&");
  if (!found || !URL.canParse(found, pageUrl)) return undefined;
  const url = new URL(found, pageUrl);
  return url.protocol === "https:" ? url.href : undefined;
}

/** A free copy's PDF, by its direct address, its link or through its article page. */
export const openAccessPdf = Effect.fn("Papers.openAccessPdf")(
  function* (copy: Paper["openAccess"][number]) {
    if (copy.pdfUrl) return yield* downloadPdf(copy.pdfUrl);
    if (!copy.pageUrl) return undefined;
    const http = yield* HttpClient.HttpClient;
    const response = yield* http.execute(
      HttpClientRequest.get(copy.pageUrl, {
        headers: { accept: "text/html,application/pdf;q=0.9" },
      }),
    );
    if (response.status !== 200) return undefined;
    const body = yield* readBody(response);
    if (!body) return undefined;
    // A link can be the PDF itself.
    if (isPdf(body)) return body;
    const pdfUrl = citationPdfUrl(body.toString("utf8"), response.url);
    return pdfUrl ? yield* downloadPdf(pdfUrl) : undefined;
  },
  Effect.timeoutOption("120 seconds"),
  Effect.map(Option.getOrUndefined),
  Effect.orElseSucceed(() => undefined),
);

export const isPdf = (bytes: Uint8Array) =>
  bytes.byteLength > 4 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";

/** `papers/Harris-2020-Array-programming-with-NumPy.pdf`, from what is known. */
export function paperFileName(paper: Paper) {
  const words = (value: string | undefined, max: number) =>
    (value ?? "")
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .split(/\s+/u)
      .filter(Boolean)
      .slice(0, max)
      .join("-");
  const name = [
    words(paper.firstAuthor?.split(/\s+/u).at(-1), 1),
    paper.year?.toString(),
    words(paper.title, 6),
  ]
    .filter(Boolean)
    .join("-");
  return `${(name || paper.doi?.replace(/[^\w.-]+/gu, "_") || "paper").slice(0, 120)}.pdf`;
}
