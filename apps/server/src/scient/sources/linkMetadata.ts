import { parse, type DefaultTreeAdapterMap } from "parse5";
import type { ScientLinkPreview } from "@t3tools/contracts/scientSources";
import type { ScientSourceWebPage } from "@scientfactory/scient-sources";
import type { PreviewTarget, PreviewTargetKind } from "@t3tools/shared/scientLinkTarget";

type Json = Record<string, unknown>;
const object = (x: unknown): Json =>
  typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Json) : {};
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : [x]);
const clean = (x: unknown) =>
  typeof x === "string" || typeof x === "number"
    ? String(x)
        .replace(/[\u202a-\u202e\u2066-\u2069]/gu, "")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 400)
    : "";
const first = (...values: unknown[]) => values.map(clean).find(Boolean) ?? "";
const duration = (x: unknown) => {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(clean(x));
  return m
    ? [m[1] && m[1] + " h", m[2] && m[2] + " min", m[3] && m[3] + " s"].filter(Boolean).join(" ")
    : "";
};
const byline = (names: string[]) => (names[0] ?? "") + (names.length > 1 ? " et al." : "");
/** The family name of "Vaswani, Ashish" or NCBI's "Page MJ". Old records shout: "WATSON". */
const familyName = (name: string) => {
  const family = name.replace(/,.*$/u, "").replace(/\s\p{Lu}{1,3}$/u, "");
  return /^\p{Lu}[\p{Lu}'’-]{3,}$/u.test(family)
    ? family.toLowerCase().replace(/(?<!\p{L})\p{L}/gu, (letter) => letter.toUpperCase())
    : family;
};
const comparable = (x: string) => x.toLowerCase().replace(/[.\s]+$/u, "");
const year = (x: unknown) => clean(x).match(/\b(?:19|20)\d{2}\b/u)?.[0] ?? "";

export type LinkMetadata = Omit<ScientLinkPreview, "thumbnail" | "image" | "cacheMs"> & {
  imageUrl: string;
  /** Names a PubMed Central article that has no DOI. */
  pmid?: string;
};

/** Crossref's names for works a person cites; the rest are datasets, whole journals and parts. */
const crossrefWorks: Record<string, string> = {
  "journal-article": "Article",
  "posted-content": "Posted work",
  "proceedings-article": "Conference paper",
  book: "Book",
  monograph: "Book",
  "edited-book": "Book",
  "reference-book": "Book",
  "book-chapter": "Chapter",
  "book-section": "Chapter",
  "book-part": "Chapter",
  "reference-entry": "Chapter",
  dissertation: "Thesis",
  report: "Report",
};
const dataciteWorks: Record<string, true> = {
  JournalArticle: true,
  Preprint: true,
  ConferencePaper: true,
  Book: true,
  BookChapter: true,
  Dissertation: true,
  Report: true,
};

/**
 * PubMed's record of the article a publisher's address names, among the ones a search found. The
 * search terms alone can also fit another journal's article, and two short pieces can share a first
 * page: of several that fit, none is taken.
 */
export function pubmedArticle(text: string, target: PreviewTarget): LinkMetadata | null {
  const result = object(object(JSON.parse(text)).result);
  const [journal = "", volume, issue, page] = target.id.split("/");
  const fitting = list(result.uids)
    .map(clean)
    .filter((uid) => {
      const work = object(result[uid]);
      const ids = list(work.articleids).map(object);
      const doi = clean(ids.find((x) => x.idtype === "doi")?.value).toLowerCase();
      const numbered = ids.some(
        (x) => x.idtype === "pii" && clean(x.value).replace(/[().-]/gu, "") === target.id,
      );
      return target.kind === "oup"
        ? doi.startsWith(`10.1093/${journal.toLowerCase()}/`) &&
            clean(work.volume) === volume &&
            clean(work.issue).replaceAll(" ", "_").toLowerCase() === issue?.toLowerCase() &&
            clean(work.pages).split("-")[0] === page
        : numbered && (target.kind !== "jama" || doi.startsWith("10.1001/"));
    });
  return fitting.length === 1 ? providerMetadata("pubmed", text, fitting[0]!) : null;
}

const markup = (x: unknown) =>
  clean(x)
    .replace(/<\/?[a-z][^>]*>/giu, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** A registry's record, or null when it describes something other than the requested item. */
export function providerMetadata(
  kind: Exclude<PreviewTargetKind, "html" | "jama" | "oup" | "semantic-scholar"> | "datacite",
  text: string,
  id: string,
): LinkMetadata | null {
  const data = object(JSON.parse(text));
  switch (kind) {
    case "youtube":
      return card({
        kind: "Video",
        title: data.title,
        details: [data.author_name],
        imageUrl: data.thumbnail_url,
      });
    case "wikipedia":
      return card({
        title: data.title,
        description: data.extract,
        imageUrl: object(data.thumbnail).source,
      });
    case "hackernews": {
      const comments = Number(data.descendants);
      return card({
        title: data.title,
        details: [
          data.score && `${clean(data.score)} points`,
          Number.isFinite(comments) && `${comments} comments`,
        ],
      });
    }
    case "npm":
      return data.name === id
        ? card({
            kind: "Package",
            title: data.name,
            description: data.description,
            details: [data.version],
          })
        : null;
    case "pmc":
    case "pubmed": {
      const work = object(object(data.result)[id]);
      if (clean(work.uid) !== id) return null;
      // "Science (New York, N.Y.)" is the catalogue's way to tell namesakes apart.
      const venue = first(work.fulljournalname, work.source).replace(/\s+\([^)]*\)$/u, "");
      const authors = list(work.authors)
        .map(object)
        .map((x) => (x.authtype === "CollectiveName" ? clean(x.name) : familyName(clean(x.name))))
        .filter(Boolean);
      const ids = list(work.articleids).map(object);
      const doi = ids.find((x) => x.idtype === "doi");
      const pmid = ids.find((x) => x.idtype === "pmid" && x.value !== "0");
      return card({
        kind: "Article",
        publication: { venue },
        // NCBI ends every title with a full stop.
        title: markup(work.title).replace(/(?<!\.)\.$/u, ""),
        details: [byline(authors), venue, year(first(work.pubdate, work.epubdate))],
        doi: doi?.value,
        pmid: pmid?.value,
      });
    }
    case "datacite": {
      const work = object(object(data.data).attributes);
      if (clean(work.doi).toLowerCase() !== id.toLowerCase()) return null;
      const type = clean(object(work.types).resourceTypeGeneral);
      const venue = first(
        object(work.container).title,
        object(work.publisher).name,
        work.publisher,
      );
      const authors = list(work.creators)
        .map((x) => first(object(x).familyName, object(x).name))
        .filter(Boolean);
      return card({
        ...(dataciteWorks[type] ? { publication: { venue } } : {}),
        kind: type === "JournalArticle" ? "Article" : type.replace(/(?<=[a-z])(?=[A-Z])/gu, " "),
        title: markup(object(list(work.titles)[0]).title),
        details: [byline(authors), venue, clean(work.publicationYear)],
        doi: id,
      });
    }
    case "doi":
    case "pii": {
      const message = object(data.message);
      const work = kind === "pii" ? object(list(message.items)[0]) : message;
      const known =
        kind === "pii"
          ? list(work["alternative-id"]).some((x) => clean(x) === id)
          : clean(work.DOI).toLowerCase() === id.toLowerCase();
      if (!known) return null;
      const type = clean(work.type);
      const preprint = type === "posted-content" && work.subtype === "preprint";
      const containers = list(work["container-title"]);
      const venue = first(
        // A chapter names its series before its book.
        containers.at(crossrefWorks[type] === "Chapter" ? -1 : 0),
        preprint && object(list(work.institution)[0]).name,
      );
      const authors = list(work.author)
        .map((x) => familyName(clean(object(x).family)) || clean(object(x).name))
        .filter(Boolean);
      const date = list(list(object(work.published)["date-parts"])[0])[0];
      return card({
        ...(crossrefWorks[type] ? { publication: { venue } } : {}),
        kind: preprint
          ? "Preprint"
          : (crossrefWorks[type] ?? (type === "dataset" ? "Dataset" : "Publication")),
        title: markup(list(work.title)[0]),
        details: [byline(authors), venue, year(date)],
        doi: work.DOI,
      });
    }
  }
}

function card(x: {
  readonly kind?: string;
  readonly publication?: { readonly venue: string };
  readonly title: unknown;
  readonly description?: unknown;
  readonly details?: readonly unknown[];
  readonly doi?: unknown;
  readonly pmid?: unknown;
  readonly imageUrl?: unknown;
}): LinkMetadata | null {
  const title = clean(x.title);
  const pmid = clean(x.pmid);
  if (!title) return null;
  return {
    ...(pmid ? { pmid } : {}),
    kind: x.kind ?? "",
    ...(x.publication ? { publication: x.publication } : {}),
    title,
    description: clean(x.description),
    details: (x.details ?? []).map(clean).filter(Boolean),
    doi: clean(x.doi),
    imageUrl: clean(x.imageUrl),
  };
}

/** The tags a page describes itself with, for saving it. */
export function pageTags(html: string): ScientSourceWebPage["meta"] {
  const tags: { name: string; content: string }[] = [];
  const nodes: DefaultTreeAdapterMap["node"][] = [parse(html)];
  for (let i = 0; i < nodes.length && tags.length < 400; i++) {
    const node = nodes[i]!;
    if ("childNodes" in node) for (const child of node.childNodes) nodes.push(child);
    if (!("tagName" in node) || node.tagName !== "meta") continue;
    const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value ?? "";
    const name = attr("name") || attr("property");
    const content = clean(attr("content"));
    if (content && /^(?:citation_|dc\.|prism\.|og:|article:)/iu.test(name) && name.length <= 200)
      tags.push({ name, content });
  }
  return tags;
}

const types = new Set([
  "Recipe",
  "Event",
  "MusicEvent",
  "Product",
  "Book",
  "Article",
  "NewsArticle",
  "BlogPosting",
  "ScholarlyArticle",
  "VideoObject",
  "PodcastEpisode",
  "MusicRecording",
  "Dataset",
  "Course",
  "SoftwareApplication",
  "Place",
  "Restaurant",
  "Hotel",
]);
export function htmlMetadata(html: string, url: URL): LinkMetadata | null {
  const meta = new Map<string, string[]>();
  const items: Json[] = [];
  const nodes: DefaultTreeAdapterMap["node"][] = [parse(html)];
  let documentTitle = "";
  let figure = "";
  // Parse inert markup. Only inspect head metadata and structured data, never run scripts.
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if ("childNodes" in node) for (const child of node.childNodes) nodes.push(child);
    if (!("tagName" in node)) continue;
    const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value ?? "";
    const content = () =>
      node.childNodes.map((child) => ("value" in child ? child.value : "")).join("");
    if (
      node.tagName === "title" &&
      String(node.namespaceURI) === "http://www.w3.org/1999/xhtml" &&
      !documentTitle
    )
      documentTitle = clean(content());
    if (!figure && node.tagName === "img" && attr("aria-hidden") !== "true") {
      // A paper's first figure can be linked or wrapped in a picture element.
      let parent = node.parentNode;
      for (let depth = 0; parent && depth < 5 && "tagName" in parent; depth++) {
        if (parent.tagName === "figure") {
          figure = first(attr("data-src"), attr("src"));
          break;
        }
        parent = parent.parentNode;
      }
    }
    if (node.tagName === "meta") {
      const key = (attr("property") || attr("name")).toLowerCase();
      const value = clean(attr("content"));
      if (key && value) {
        const values = meta.get(key) ?? [];
        values.push(value);
        meta.set(key, values);
      }
    }
    if (node.tagName === "script" && attr("type").toLowerCase() === "application/ld+json") {
      try {
        for (const raw of list(JSON.parse(content()))) {
          const item = object(raw);
          items.push(item, ...list(item["@graph"]).map(object));
        }
      } catch {
        /* A truncated script must not hide usable tags. */
      }
    }
  }
  const tag = (key: string) => meta.get(key)?.[0] ?? "";
  const itemType = (x: Json) =>
    list(x["@type"])
      .map(clean)
      .find((t) => types.has(t));
  const item = items.find((x) => itemType(x) && (x.name || x.headline)) ?? {};
  const type = itemType(item) ?? "";
  const doi = first(tag("citation_doi"), tag("prism.doi"));
  const named = tag("og:title");
  const title = first(
    tag("citation_title"),
    // "Home" says nothing about whose.
    /^home(?:\s?page)?$/iu.test(named) ? first(tag("og:site_name"), documentTitle) : named,
    tag("twitter:title"),
    item.headline,
    item.name,
    documentTitle,
  );
  if (
    !title ||
    // A page inside the site that gives only the site's name (x.com's "X") was not described.
    (url.pathname !== "/" &&
      title.toLowerCase() ===
        url.hostname
          .replace(/^www\./u, "")
          .split(".")
          .at(-2)) ||
    /^(?:just a moment|access denied|sign in|log in|attention required|checking your browser|verifying your browser|making sure you.re not a bot|client challenge|captcha|verify you are human)/iu.test(
      title,
    )
  )
    return null;
  const journal = first(tag("citation_journal_title"), tag("citation_conference_title"));
  // A blog or news story can also be an "Article". Require citation evidence
  // before offering Library actions or treating a social image as a paper cover.
  const preprint =
    /^(?:www\.)?(?:arxiv|medrxiv|biorxiv)\.org$/iu.test(url.hostname) &&
    /^\/(?:abs|content)\//u.test(url.pathname);
  const paper = Boolean(
    journal ||
    preprint ||
    type === "ScholarlyArticle" ||
    (tag("citation_title") && (tag("citation_author") || doi || tag("citation_pmid"))),
  );
  const kind = paper
    ? preprint
      ? "Preprint"
      : "Article"
    : ((
        {
          VideoObject: "Video",
          MusicRecording: "Music",
          PodcastEpisode: "Podcast",
          MusicEvent: "Event",
          NewsArticle: "News",
          BlogPosting: "Article",
          SoftwareApplication: "Software",
        } as Record<string, string>
      )[type] ??
      (type || (tag("og:type") === "article" ? "Article" : "")));
  const authors =
    meta.get("citation_author") ??
    list(item.author)
      .map((x) => first(object(x).name, x))
      .filter(Boolean);
  const details: string[] = [];
  if (paper)
    details.push(
      byline(authors.map((name) => (name.includes(",") ? familyName(name) : name))),
      journal,
      year(first(tag("citation_publication_date"), tag("citation_date"), item.datePublished)),
    );
  else if (kind === "Recipe")
    // A bare "48" does not say of what.
    details.push(
      duration(item.totalTime),
      list(item.recipeYield)
        .map(clean)
        .find((made) => /\D/u.test(made)) ?? "",
    );
  else if (kind === "Event")
    details.push(clean(item.startDate).replace("T", " "), clean(object(item.location).name));
  else if (kind === "Product") {
    const offer = object(list(item.offers)[0]);
    details.push(
      clean(object(item.brand).name),
      clean(item.model),
      offer.priceCurrency && offer.price != null
        ? clean(offer.price) + " " + clean(offer.priceCurrency)
        : "",
    );
  } else
    details.push(
      first(byline(authors), tag("author")),
      duration(item.duration),
      first(item.datePublished, tag("article:published_time")).split("T")[0] ?? "",
    );
  const image = list(item.image)[0];
  const socialImage = first(
    tag("og:image:secure_url"),
    tag("og:image"),
    tag("twitter:image"),
    object(image).url,
    image,
    list(item.thumbnailUrl)[0],
  );
  // Scholarly portals frequently use one social banner for every paper.
  // Prefer a figure or structured article art already in the bounded HTML.
  const suffix = doi.split("/").at(-1) ?? "";
  const path = paper
    ? [
        tag("citation_graphical_abstract"),
        figure,
        ...(type === "ScholarlyArticle"
          ? [object(image).url, object(image).contentUrl, image, list(item.thumbnailUrl)[0]]
          : []),
        /(?:fig(?:ure)?[-_./]?\d|graphical[-_]?abstract|[-_]fig[-_.])/iu.test(socialImage) ||
        (suffix.length >= 6 && socialImage.includes(suffix))
          ? socialImage
          : "",
      ]
        .map(clean)
        .find(
          (value) =>
            value &&
            !/^(?:data|blob):|\.svg(?:$|[?#])|(?:logo|placeholder|pmc-card-share|promo[.])/iu.test(
              value,
            ),
        )
    : socialImage;
  const description = first(
    tag("og:description"),
    tag("description"),
    tag("twitter:description"),
    item.description,
  );
  if (
    url.hostname === "github.com" &&
    /^\/[^/]+\/[^/]+\/?$/u.test(url.pathname) &&
    title.startsWith("GitHub - ")
  ) {
    const name = url.pathname.slice(1).replace(/\/$/u, "");
    return {
      kind: "Repository",
      title: name,
      description:
        title.split(": ").slice(1).join(": ") || description.split(". Contribute")[0] || "",
      details: [],
      doi: "",
      imageUrl: "",
    };
  }
  return {
    kind,
    title,
    ...(paper ? { publication: { venue: journal } } : {}),
    description: paper || comparable(title).includes(comparable(description)) ? "" : description,
    details: details
      .filter((detail) => detail && comparable(detail) !== comparable(title))
      .slice(0, 3),
    doi,
    // GitHub draws its picture from the same words.
    imageUrl: path && url.hostname !== "github.com" ? (URL.parse(path, url.href)?.href ?? "") : "",
  };
}
