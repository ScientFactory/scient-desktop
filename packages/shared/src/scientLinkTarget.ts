export function publicUrl(url: URL) {
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    url.hostname.includes(".") &&
    !/^[0-9.]+$/.test(url.hostname) &&
    !url.hostname.includes(":") &&
    !/(?:^|\.)(?:localhost|local|internal|lan|home|onion|test|invalid|example)\.?$/i.test(
      url.hostname,
    )
  );
}

const decodedPath = (url: URL) => {
  try {
    return decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
};

const TRACKING = /^(?:utm_\w+|fbclid|gclid|msclkid|igsh|mc_[ce]id|si|ref|ref_src)$/iu;
const ACTION_WORDS =
  /\/(?:verify|reset|unsubscribe|login|logout|signin|invite|activate|auth|password|confirm)[-_](?:link|token|email|account|password|code|user|session)/iu;
const ACTION_SEGMENT =
  /(?:^|\/)(?:auth|oauth\d*|login|log[-_]?out|signin|signout|account|reset|confirm|unsubscribe|invite|token|verify|callback|activate|password|magic-link|join|delete|accept|private|session|settings)(?:[/.]|$)/iu;
/** Long opaque strings and email addresses. An `@name` handle or `package@1.2` is neither. */
const PERSONAL = /[a-z0-9]{40,}|[^/@\s]@[^/@\s]+\.[a-z]{2,}/iu;

/**
 * The address a hover may request from the site itself, or null. The fragment and tracking keys
 * are dropped. Any other query, and paths that look like sign-ins, invitations or secrets, keep
 * the whole address on this computer.
 */
export function publicPage(raw: string): URL | null {
  const url = URL.parse(raw);
  if (!url || !publicUrl(url)) return null;
  const path = decodedPath(url);
  if (
    path === null ||
    ACTION_WORDS.test(path) ||
    ACTION_SEGMENT.test(path) ||
    PERSONAL.test(path) ||
    [...url.searchParams.keys()].some((key) => !TRACKING.test(key))
  )
    return null;
  url.hash = "";
  url.search = "";
  return url;
}

export type PreviewTargetKind =
  | "doi"
  | "hackernews"
  | "html"
  | "jama"
  | "npm"
  | "oup"
  | "pii"
  | "pmc"
  | "pubmed"
  | "semantic-scholar"
  | "wikipedia"
  | "youtube";

export interface PreviewTarget {
  /** The clicked address without its fragment or tracking keys; the cache and Library identity. */
  readonly original: string;
  /** What the lookup requests: the page, or a registry's record of the same thing. */
  readonly url: URL;
  readonly kind: PreviewTargetKind;
  readonly id: string;
  /** The publisher's own page, for works no registry knows. */
  readonly page?: URL;
  /** The address alone names a paper, which can be saved even when its details did not arrive. */
  readonly paper?: true;
}

const DOI = /^10\.\d{4,9}\/\S+$/u;
/** Some journals name the article only in the query. */
const queryDoi = (url: URL) =>
  ["id", "doi"].find((key) => DOI.test(url.searchParams.get(key) ?? ""));
/**
 * A DOI without the punctuation a sentence leaves after it, as the Library reads one. A closing
 * bracket stays when the DOI opened it.
 */
function withoutPunctuation(value: string): string {
  const doi = value.replace(/[.,;:'"\]}>]+$/u, "");
  return doi.endsWith(")") && doi.split(")").length > doi.split("(").length
    ? withoutPunctuation(doi.slice(0, -1))
    : doi;
}
/** Zenodo, figshare, Dryad, OSF and Dataverse hold mostly data and software. */
const DATA_DOI = /^10\.(?:5281|6084|5061|17605|7910)\//u;
/** Sites whose own pages describe their papers in full; a slow one is still known by its address. */
const PAPER_PAGE =
  /^(?:(?:proceedings\.neurips\.cc|papers\.nips\.cc)\/paper(?:_files\/paper)?\/\d{4}\/hash\/|proceedings\.mlr\.press\/v\d+\/[\w-]+\.html$|aclanthology\.org\/[A-Z\d][\w.-]*\d\/?$|openaccess\.thecvf\.com\/content\w*\/.+\.html$|jmlr\.org\/papers\/v\d+\/[\w-]+\.html$|mdpi\.com\/\d{4}-\d{3}[\dX]\/\d+\/\w+\/\d+(?:\/htm)?\/?$|eprint\.iacr\.org\/\d{4}\/\d+\/?$)/iu;
/** Views of one article that publishers append to its DOI. */
const DOI_VIEW =
  /(?:\/(?:full|fulltext|full-text|abstract|summary|pdf|epdf|html|meta|figures|tables|references|citations|metrics)|\.(?:pdf|full|full-text|abstract|short|long))\/?$/iu;

function articleDoi(host: string, path: string, url: URL): string | null {
  if (host === "nature.com") {
    const id = /^\/articles\/([a-z0-9-]*\d[a-z0-9-]*)(?:[./_].*)?$/iu.exec(path)?.[1];
    return id ? "10.1038/" + id : null;
  }
  if (host === "bmj.com") {
    const id = /^\/content\/\d+\/(bmj[.-][\w-]+(?:\.\d[\w-]*)*)/iu.exec(path)?.[1];
    return id ? "10.1136/" + id : null;
  }
  if (host === "elifesciences.org") {
    const id = /^\/articles\/(\d+)/u.exec(path)?.[1];
    return id ? "10.7554/eLife." + id : null;
  }
  // Both give their DOIs the number in the address.
  if (host === "jstor.org") {
    const id = /^\/stable\/(\d{3,12})\/?$/u.exec(path)?.[1];
    return id ? "10.2307/" + id : null;
  }
  if (host === "papers.ssrn.com") {
    const id = url.searchParams.get("abstract_id") ?? "";
    return /^\d{3,9}$/u.test(id) ? "10.2139/ssrn." + id : null;
  }
  const query = queryDoi(url);
  const text = (query && url.searchParams.get(query)) || path;
  let doi = withoutPunctuation(/(?:^|\/)(10\.\d{4,9}\/\S+)$/u.exec(text)?.[1] ?? "");
  if (!query) doi = doi.replace(/\/$/u, "");
  if (!DOI.test(doi)) return null;
  if (query || host === "doi.org" || host === "dx.doi.org") return doi;
  while (DOI_VIEW.test(doi)) doi = doi.replace(DOI_VIEW, "");
  // bioRxiv and medRxiv number their versions; Oxford Academic adds its own article number.
  if (/^(?:bio|med)rxiv\.org$/u.test(host)) doi = doi.replace(/v\d+$/u, "");
  if (host === "academic.oup.com") doi = doi.replace(/(?<=\/.*)\/\d+$/u, "");
  return DOI.test(doi) ? doi : null;
}

const pubmedSearch = (term: string) =>
  new URL(
    "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&retmode=json&term=" +
      encodeURIComponent(term),
  );

/** Elsevier's item identifier as it is printed: S0140673620301835 is S0140-6736(20)30183-5. */
export const printedPii = (id: string) =>
  id.replace(/^(S?)(.{4})(.{4})(..)(.{5})(.)$/u, "$1$2-$3($4)$5-$6");

/** Works a public registry describes, whose own pages often refuse automated readers. */
function article(host: string, path: string, url: URL): PreviewTarget | null {
  const original = url.origin + url.pathname;
  const ncbi = host === "ncbi.nlm.nih.gov" || host === "europepmc.org";
  const pmc =
    (ncbi || host === "pmc.ncbi.nlm.nih.gov") &&
    /\/(?:articles|article\/PMC)\/PMC(\d{1,9})(?:\/|$)/iu.exec(path)?.[1];
  const pmid =
    (host === "pubmed.ncbi.nlm.nih.gov" && /^\/(\d{1,9})(?:\/|$)/u.exec(path)?.[1]) ||
    (ncbi && /^\/(?:pubmed|article\/MED)\/(\d{1,9})(?:\/|$)/iu.exec(path)?.[1]);
  if (pmc || pmid) {
    const id = pmc || pmid || "";
    return {
      original,
      paper: true,
      kind: pmc ? "pmc" : "pubmed",
      id,
      url: new URL(
        `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=${pmc ? "pmc" : "pubmed"}&retmode=json&id=${id}`,
      ),
    };
  }
  // Elsevier addresses name an article by its publisher item identifier.
  if (/(?:^|\.)(?:sciencedirect|cell|thelancet)\.com$/u.test(host)) {
    // An article's starts with S (since the 1990s) or its ISSN, a book chapter's with B and an ISBN.
    const id = /\/(?:pii\/|PII)?([SB]?\d[\dX().-]{15,24})(?:\/|\.pdf|$)/iu
      .exec(path)?.[1]
      ?.replace(/[().-]/gu, "")
      .toUpperCase();
    if (id && /^(?:S?\d{7}[\dX]\d{7}[\dX]|B97[89]\d{15}[\dX])$/u.test(id))
      return {
        original,
        paper: true,
        kind: "pii",
        id,
        url: id.startsWith("B")
          ? new URL(`https://api.crossref.org/works?filter=alternative-id:${id}&rows=1`)
          : pubmedSearch(`"${printedPii(id)}"[aid]`),
      };
  }
  const jama =
    host === "jamanetwork.com" &&
    /^\/journals\/[\w-]+\/(?:fullarticle|article-abstract)\/(\d{4,9})(?:\/|$)/u.exec(path)?.[1];
  if (jama)
    return {
      original,
      paper: true,
      kind: "jama",
      id: jama,
      url: pubmedSearch(`${jama}[aid]`),
    };
  const oup =
    host === "academic.oup.com" &&
    /^\/([\w-]+)\/article(?:-abstract)?\/(\w+)\/(\w+)\/(\w+)\/\d+(?:\/|$)/u.exec(path);
  if (oup) {
    const [, journal, volume, issue, page] = oup;
    return {
      original,
      paper: true,
      kind: "oup",
      id: `${journal}/${volume}/${issue}/${page}`,
      url: pubmedSearch(`${volume}[vi] AND "${issue?.replaceAll("_", " ")}"[ip] AND ${page}[pg]`),
    };
  }
  const paperId =
    host === "semanticscholar.org" &&
    /^\/paper\/(?:[^/]+\/)?([0-9a-f]{40})(?:\/|$)/iu.exec(path)?.[1];
  if (paperId)
    return {
      original,
      paper: true,
      kind: "semantic-scholar",
      id: paperId.toLowerCase(),
      url: new URL(original),
    };
  const doi = articleDoi(host, path, url);
  if (!doi) return null;
  const ssrn = host === "papers.ssrn.com" && url.searchParams.get("abstract_id");
  const query = queryDoi(url);
  const named = ssrn
    ? `${original}?abstract_id=${ssrn}`
    : query
      ? `${original}?${query}=${encodeURIComponent(doi).replaceAll("%2F", "/")}`
      : original;
  const arxiv = /^10\.48550\/arxiv\.(.+)$/iu.exec(doi)?.[1];
  if (arxiv)
    return {
      original: named,
      paper: true,
      kind: "html",
      id: "",
      url: new URL("https://arxiv.org/abs/" + arxiv),
    };
  const page = /\.pdf$/iu.test(path) || /\/e?pdf\//iu.test(path) ? null : publicPage(url.href);
  return {
    original: named,
    // Until its registry says what it is, a data repository's DOI is not taken for a paper.
    ...(DATA_DOI.test(doi) ? {} : { paper: true }),
    kind: "doi",
    id: doi,
    url: new URL(
      "https://api.crossref.org/works/" + doi.split("/").map(encodeURIComponent).join("/"),
    ),
    ...(page ? { page } : {}),
  };
}

/** Which lookup describes a link, or null when the address stays on this computer. */
export function previewTarget(raw: string): PreviewTarget | null {
  const url = URL.parse(raw);
  if (!url || !publicUrl(url)) return null;
  const path = decodedPath(url);
  if (path === null) return null;
  url.hash = "";
  const host = url.hostname.replace(/^www\./u, "");

  const video =
    host === "youtu.be"
      ? path.slice(1)
      : /^(?:m\.|music\.)?youtube\.com$/u.test(host)
        ? path === "/watch"
          ? url.searchParams.get("v")
          : /^\/(?:shorts|live|embed)\/([^/]+)/u.exec(path)?.[1]
        : null;
  if (video && /^[\w-]{11}$/u.test(video)) {
    const original = "https://www.youtube.com/watch?v=" + video;
    return {
      original,
      kind: "youtube",
      id: video,
      url: new URL(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(original)}&format=json`,
      ),
    };
  }
  const story = url.searchParams.get("id") ?? "";
  if (host === "news.ycombinator.com" && path === "/item" && /^\d{1,12}$/u.test(story))
    return {
      original: `${url.origin}/item?id=${story}`,
      kind: "hackernews",
      id: story,
      url: new URL(`https://hacker-news.firebaseio.com/v0/item/${story}.json`),
    };
  const wiki = /^([a-z-]+)(?:\.m)?\.wikipedia\.org$/u.exec(host)?.[1];
  const title = /^\/wiki\/(.+)$/u.exec(path)?.[1];
  if (wiki && title && !/^(?:special|user)(?:_talk)?:/iu.test(title))
    return {
      original: url.origin + url.pathname,
      kind: "wikipedia",
      id: title,
      url: new URL(
        `https://${wiki}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`,
      ),
    };
  const pkg =
    host === "npmjs.com" && /^\/package\/((?:@[\w.-]+\/)?[\w.-]+)(?:\/|$)/u.exec(path)?.[1];
  if (pkg)
    return {
      original: "https://www.npmjs.com/package/" + pkg,
      kind: "npm",
      id: pkg,
      url: new URL(`https://registry.npmjs.org/${pkg.replace("/", "%2f")}/latest`),
    };
  const work = article(host, path, url);
  if (work) return work;

  const page = publicPage(raw);
  if (!page) return null;
  const original = page.href;
  // Read the abstract instead of downloading a PDF for a hover.
  const arxiv =
    host === "arxiv.org" &&
    /^\/(?:abs|pdf|html)\/((?:[a-z-]+\/)?\d{4,7}(?:\.\d{4,5})?(?:v\d+)?)(?:\.pdf)?\/?$/iu.exec(
      path,
    )?.[1];
  if (arxiv) page.pathname = "/abs/" + arxiv;
  else if (/\.pdf$/iu.test(path)) return null;
  const paper = arxiv || PAPER_PAGE.test(host + path);
  return { original, kind: "html", id: "", url: page, ...(paper ? { paper: true } : {}) };
}
