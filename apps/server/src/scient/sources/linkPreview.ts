// oxlint-disable effecttsgo/node-builtin-import -- Isolated, unauthenticated public HTTPS with a pinned socket address.
// oxlint-disable effecttsgo/global-date -- Bounded preview cache expiry.
import * as NodeDnsPromises from "node:dns/promises";
import * as NodeHttps from "node:https";
import * as NodeTimersPromises from "node:timers/promises";
import {
  detectSourceIdentifier,
  type ScientSourceIdentifier,
  type ScientSourceWebPage,
} from "@scientfactory/scient-sources";
import {
  previewTarget,
  printedPii,
  publicPage,
  publicUrl,
  type PreviewTarget,
} from "@t3tools/shared/scientLinkTarget";
import type { ScientLinkPreview, ScientLinkPreviewRequest } from "@t3tools/contracts/scientSources";
import { isPublicAddress } from "../extensions/connectors/ConnectorOutbound.ts";
import { declaredSize, shrinkJournalCover } from "./JournalCoverImage.ts";
import {
  htmlMetadata,
  pageTags,
  providerMetadata,
  pubmedArticle,
  type LinkMetadata,
} from "./linkMetadata.ts";
import { inCrossrefLane } from "./metadataHttp.ts";
import { runWithNcbiRequestLimit } from "./NcbiRequestLane.ts";

/**
 * Lookups carry no cookies, so a page marked `no-store` is still the public one. Holding every
 * answer for this long, in memory only, spares the site a request per hover.
 */
const minLifetime = 10 * 60_000;
const maxLifetime = 60 * 60_000;
const LIMITS = { html: 192 * 1024, json: 1024 * 1024, image: 1536 * 1024 };
/** Pictures this small go to the app as they are; larger ones take a decoder process to shrink. */
const smallImage = 256 * 1024;
/** Full HD. The app holds a picture decoded at its own size, whatever the card's. */
const smallPixels = 1920 * 1080;
const maxEntries = 64;
/** For the pictures of all entries together. */
const maxPictures = 8 * 1024 * 1024;

type Response = { url: URL; body: Buffer; ttl: number; charset: string };
type Format = "image" | "html" | "json";
/** Finding an article takes two or three questions, each shorter on a connection already open. */
const registryAgent = new NodeHttps.Agent({ keepAlive: true, maxSockets: 2, timeout: 5000 });
const registries: Record<string, true> = {
  "api.crossref.org": true,
  "eutils.ncbi.nlm.nih.gov": true,
};
async function download(
  url: URL,
  format: Format,
  signal: AbortSignal,
  hops = 0,
): Promise<Response | null> {
  if (hops > 3) return null;
  const load = () => requestOnce(url, format, signal);
  // The registries refuse hurried askers; the Library's own lookups wait in the same lanes. A
  // Crossref search has its own allowance, and takes too long to hold up single records.
  const reply = await (url.hostname === "api.crossref.org" && !url.search
    ? inCrossrefLane(load, signal)
    : url.hostname === "eutils.ncbi.nlm.nih.gov"
      ? runWithNcbiRequestLimit(load, signal)
      : load());
  if (reply === "busy") {
    if (hops > 0) return null;
    await NodeTimersPromises.setTimeout(500, undefined, { signal });
    return download(url, format, signal, hops + 1);
  }
  if (!reply || !("location" in reply)) return reply;
  const next = format === "html" ? publicPage(reply.location.href) : reply.location;
  return next && download(next, format, signal, hops + 1);
}

async function requestOnce(
  url: URL,
  format: Format,
  signal: AbortSignal,
): Promise<Response | { location: URL } | "busy" | null> {
  if (!publicUrl(url) || signal.aborted) return null;
  const addresses = await NodeDnsPromises.lookup(url.hostname, { all: true });
  const ip = addresses.find((a) => a.family === 4) ?? addresses[0];
  if (!ip || addresses.some((a) => !isPublicAddress(a.address)) || signal.aborted) return null;
  const limit = LIMITS[format];
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    NodeHttps.get(
      url,
      {
        signal,
        agent: registries[url.hostname] ? registryAgent : false,
        family: ip.family,
        lookup: (_name, _options, cb) => cb(null, ip.address, ip.family),
        headers: {
          "User-Agent": "Scient/1.0 (link preview)",
          Accept:
            format === "image"
              ? "image/jpeg,image/png"
              : format === "json"
                ? "application/json"
                : "text/html",
          "Accept-Encoding": "identity",
        },
      },
      resolve,
    ).on("error", reject);
  });
  try {
    const { headers, statusCode } = response;
    if (statusCode && [301, 302, 303, 307, 308].includes(statusCode) && headers.location)
      return { location: new URL(headers.location, url) };
    if (statusCode === 429 && registries[url.hostname]) return "busy";
    const type = headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (
      statusCode !== 200 ||
      (format === "html"
        ? type !== "text/html"
        : format === "json"
          ? !type?.includes("json")
          : !type?.startsWith("image/"))
    )
      return null;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      const data: Buffer = chunk;
      chunks.push(data.subarray(0, limit - size));
      size += data.length;
      if (size >= limit) {
        if (format !== "html") return null;
        break;
      }
    }
    const maxAge = Number(/\bmax-age=(\d+)/i.exec(headers["cache-control"] ?? "")?.[1] ?? 0);
    const ttl = Math.min(maxLifetime, Math.max(minLifetime, maxAge * 1000));
    const charset = /charset=["']?([a-z0-9_-]+)/i.exec(headers["content-type"] ?? "")?.[1] ?? "";
    return { body: Buffer.concat(chunks), url, ttl, charset };
  } finally {
    response.destroy();
  }
}

type Entry = { metadata: LinkMetadata; expires: number; thumbnail?: string };

function decodePage(response: Response) {
  const charset =
    response.charset ||
    /<meta[^>]+charset=["']?([a-z0-9_-]+)/i.exec(
      response.body.subarray(0, 2048).toString("latin1"),
    )?.[1];
  try {
    return new TextDecoder(charset).decode(response.body);
  } catch {
    return response.body.toString("utf8");
  }
}

async function readPage(url: URL, signal: AbortSignal): Promise<Entry | null> {
  const response = await download(url, "html", signal);
  if (!response) return null;
  const metadata = htmlMetadata(decodePage(response), response.url);
  if (!metadata) return null;
  // Prices and dates go stale sooner than the rest.
  const brief = metadata.kind === "Product" || metadata.kind === "Event";
  return { metadata, expires: Date.now() + (brief ? minLifetime : response.ttl) };
}

async function readRecord(
  url: URL,
  kind: Parameters<typeof providerMetadata>[0],
  id: string,
  signal: AbortSignal,
): Promise<Entry | null> {
  const response = await download(url, "json", signal);
  const metadata = response && providerMetadata(kind, response.body.toString("utf8"), id);
  return metadata && { metadata, expires: Date.now() + response.ttl };
}

const aborted = (signal: AbortSignal) =>
  new Promise<null>((done) => signal.addEventListener("abort", () => done(null), { once: true }));

/** Crossref registers most papers; DataCite most datasets, software and theses. */
async function readWork(target: PreviewTarget, signal: AbortSignal): Promise<Entry | null> {
  // Publishers often refuse automated readers and seldom show a figure to one, so their page is
  // only read for a work no registry knows.
  return (
    (await readRecord(target.url, "doi", target.id, signal).catch(() => null)) ??
    (await readRecord(
      new URL("https://api.datacite.org/dois/" + encodeURIComponent(target.id)),
      "datacite",
      target.id,
      signal,
    ).catch(() => null)) ??
    (target.page ? await readPage(target.page, signal) : null)
  );
}

/** Finds an article by the number, or the volume and page, its publisher's address gives. */
async function searchPubmed(target: PreviewTarget, signal: AbortSignal): Promise<Entry | null> {
  const search = await download(target.url, "json", signal);
  const found: { esearchresult?: { idlist?: readonly string[] } } =
    search && JSON.parse(search.body.toString("utf8"));
  const ids = found?.esearchresult?.idlist;
  if (!ids?.length) return null;
  const summaries = await download(
    new URL(
      "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&retmode=json&id=" +
        ids.join(","),
    ),
    "json",
    signal,
  );
  const metadata = summaries && pubmedArticle(summaries.body.toString("utf8"), target);
  return metadata && { metadata, expires: Date.now() + summaries.ttl };
}

/**
 * An Elsevier article by its item identifier. PubMed answers at once but knows mostly medicine, and
 * only older DOIs repeat the identifier. Crossref's search knows all of them, but takes 4 to 20
 * seconds in which it may refuse other lookups, so only saving waits for it.
 */
async function readItem(
  target: PreviewTarget,
  signal: AbortSignal,
  patient: boolean,
): Promise<Entry | null> {
  if (!target.id.startsWith("B")) {
    const doi = "10.1016/" + printedPii(target.id);
    const byDoi = () =>
      readRecord(new URL("https://api.crossref.org/works/" + doi), "doi", doi, signal).catch(
        () => null,
      );
    const byNumber = () => searchPubmed(target, signal).catch(() => null);
    const [likely, other] = target.id.startsWith("S") ? [byNumber, byDoi] : [byDoi, byNumber];
    const known = (await likely()) ?? (await other());
    if (known) return known;
  }
  if (!patient) return null;
  const search = new URL(
    `https://api.crossref.org/works?filter=alternative-id:${target.id}&rows=1`,
  );
  return readRecord(search, "pii", target.id, signal);
}

async function load(
  target: PreviewTarget,
  signal: AbortSignal,
  patient: boolean,
): Promise<Entry | null> {
  switch (target.kind) {
    case "html":
      return readPage(target.url, signal);
    case "doi":
      return readWork(target, signal);
    case "pii":
      return readItem(target, signal, patient);
    case "jama":
    case "oup":
      return searchPubmed(target, signal);
    case "semantic-scholar":
      // Its service refuses most anonymous lookups. Saving asks with the person's own key.
      return null;
    default:
      return readRecord(target.url, target.kind, target.id, signal);
  }
}

async function readThumbnail(url: URL, signal: AbortSignal): Promise<string> {
  const response = await download(url, "image", signal).catch(() => null);
  if (!response || response.body.length < 4) return "";
  const { body } = response;
  const type =
    body[0] === 0xff && body[1] === 0xd8
      ? "jpeg"
      : body.readUInt32BE(0) === 0x89504e47
        ? "png"
        : "";
  const size = type && body.length <= smallImage ? declaredSize(body) : null;
  if (size && size.width * size.height <= smallPixels)
    return `data:image/${type};base64,${body.toString("base64")}`;
  const shrunk = await shrinkJournalCover(body, signal);
  return shrunk ? "data:image/jpeg;base64," + shrunk.toString("base64") : "";
}

const cache = new Map<string, Entry>();
function trim() {
  let pictures = 0;
  for (const entry of cache.values()) pictures += entry.thumbnail?.length ?? 0;
  for (const [key, entry] of cache) {
    if (cache.size <= maxEntries && pictures <= maxPictures) return;
    pictures -= entry.thumbnail?.length ?? 0;
    cache.delete(key);
  }
}
const pending = new Map<string, Promise<ScientLinkPreview | null>>();

async function readEntry(
  target: PreviewTarget,
  signal: AbortSignal,
  patient = false,
): Promise<Entry | null> {
  const key = target.original;
  const held = cache.get(key);
  if (held && held.expires > Date.now()) return held;
  cache.delete(key);
  const loaded = await load(target, signal, patient);
  if (!loaded || signal.aborted) return null;
  // A slice of a long text keeps all of it in memory; a copy keeps only the slice.
  const entry = { ...loaded, metadata: structuredClone(loaded.metadata) };
  cache.set(key, entry);
  trim();
  return entry;
}

export interface LinkedWork {
  /** What the address, or the record found for it, says the work is. */
  readonly identifier: ScientSourceIdentifier | null;
  /** What a page without an identifier says about itself. */
  readonly tags: ScientSourceWebPage["meta"];
}

/** What saving a link needs to know. Someone asked for it, so it may take longer than a hover. */
export async function readLinkedWork(address: string): Promise<LinkedWork> {
  const target = previewTarget(address);
  const nothing = { identifier: null, tags: [] };
  if (!target) return nothing;
  const signal = AbortSignal.timeout(25_000);
  try {
    if (target.kind === "doi")
      return { ...nothing, identifier: { scheme: "doi", value: target.id } };
    if (target.kind === "pubmed")
      return { ...nothing, identifier: { scheme: "pmid", value: target.id } };
    if (target.kind === "semantic-scholar")
      return { ...nothing, identifier: { scheme: "s2", value: target.id } };
    if (target.kind === "html") {
      const identifier = detectSourceIdentifier(target.url.href);
      if (identifier) return { ...nothing, identifier };
      const page = await download(target.url, "html", signal);
      return { ...nothing, tags: page ? pageTags(decodePage(page)) : [] };
    }
    if (target.paper) {
      const metadata = (await readEntry(target, signal, true))?.metadata;
      return {
        ...nothing,
        identifier: metadata?.doi
          ? { scheme: "doi", value: metadata.doi }
          : metadata?.pmid
            ? { scheme: "pmid", value: metadata.pmid }
            : null,
      };
    }
    return nothing;
  } catch {
    return nothing;
  }
}

async function resolve(
  target: PreviewTarget,
  thumbnail: boolean,
  signal: AbortSignal,
): Promise<ScientLinkPreview | null> {
  const entry = await readEntry(target, signal);
  if (!entry) return null;
  const { imageUrl, pmid: _, ...fields } = entry.metadata;
  const image = URL.parse(imageUrl);
  const available = image !== null && publicUrl(image);
  if (thumbnail && available && entry.thumbnail === undefined) {
    entry.thumbnail = await readThumbnail(image, signal);
    // A picture that failed is worth another try soon.
    if (!entry.thumbnail) entry.expires = Math.min(entry.expires, Date.now() + 60_000);
    trim();
  }
  return {
    ...fields,
    cacheMs: Math.max(0, entry.expires - Date.now()),
    image: available && entry.thumbnail === undefined,
    thumbnail: entry.thumbnail ?? "",
  };
}

/** Share identical lookups and reject excess background work instead of building a scroll backlog. */
export async function readLinkPreview(
  input: ScientLinkPreviewRequest,
): Promise<ScientLinkPreview | null> {
  try {
    const target = previewTarget(input.url);
    if (!target) return null;
    const key = String(input.thumbnail) + ":" + target.original;
    const active = pending.get(key);
    if (active) return await active;
    if (pending.size >= 6) return null;
    // The card gives up sooner. A slow answer is still ready for the next hover.
    const signal = AbortSignal.timeout(6000);
    const work = Promise.race([resolve(target, input.thumbnail, signal), aborted(signal)]).finally(
      () => pending.delete(key),
    );
    pending.set(key, work);
    return await work;
  } catch {
    return null;
  }
}
