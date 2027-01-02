import type { BrowserSearchEngine } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";

import {
  isLocalLoopbackHost,
  isPrivateNetworkHost,
  isWildcardHost,
  normalizeHostname,
} from "./hostClassification.ts";
// SCIENT-FORK:START — typed hosts lose characters no domain can hold.
import { cleanTypedHost } from "./scientAddressInput.ts";
// SCIENT-FORK:END

const TAB_ID_PREFIX = "tab_";
let nextPreviewTabSequence = 0;

export function previewPdfAssetUrl(rawUrl: string, httpBaseUrl: string | null): string | null {
  if (httpBaseUrl === null) return null;
  try {
    const url = new URL(rawUrl);
    const baseUrl = new URL(httpBaseUrl);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      !url.pathname.startsWith("/api/assets/") ||
      !/\.pdf$/i.test(url.pathname)
    ) {
      return null;
    }
    // Any site can serve a page at this path; one the client embedded would run in the user's
    // own browser instead of the preview's. Only this environment's assets are loaded here.
    if (
      url.origin !== baseUrl.origin &&
      !isLocalLoopbackHost(url.hostname) &&
      url.hostname !== "0.0.0.0"
    ) {
      return null;
    }
    // The browser may run on the host's loopback address. Fetch signed bytes
    // through this client's environment connection, including remote routes.
    return new URL(`${url.pathname}${url.search}${url.hash}`, baseUrl).href;
  } catch {
    return null;
  }
}

export function newPreviewTabId(): string {
  nextPreviewTabSequence += 1;
  return `${TAB_ID_PREFIX}${nextPreviewTabSequence.toString(36)}`;
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1"]);

export const LSOF_LOCAL_HOST_TOKENS: ReadonlySet<string> = new Set([
  ...LOOPBACK_HOSTS,
  "*",
  "[::]",
  "[::1]",
]);

const LOOPBACK_PREFIX_PATTERN = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::|\/|$)/i;

export function isLoopbackHost(host: string): boolean {
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (host === "[::1]") return true;
  return false;
}

export class PreviewUrlNormalizationError extends Schema.TaggedError<PreviewUrlNormalizationError>()(
  "PreviewUrlNormalizationError",
  {
    inputLength: Schema.Number,
    reason: Schema.Literals(["empty", "parse", "unsupported-protocol"]),
    protocol: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const protocol = this.protocol === undefined ? "" : `: ${this.protocol}`;
    // SCIENT-FORK:START — only agents read this message, and they open their own pages by path.
    if (this.protocol === "file:")
      return `Invalid preview URL (${this.reason}${protocol}; input length ${this.inputLength}). The browser opens no local files. To look at an HTML file use html_preview, to show the user a file use scient_file_open, or serve its folder and open the http URL.`;
    // SCIENT-FORK:END
    return `Invalid preview URL (${this.reason}${protocol}; input length ${this.inputLength}). Use an http(s) URL or a schemeless host such as localhost:5173. With preview_open, omit url when creating a new tab to open a blank tab.`;
  }
}

export const isPreviewUrlNormalizationError = Schema.is(PreviewUrlNormalizationError);

function previewUrlProtocol(rawUrl: string): string | undefined {
  return /^([A-Za-z][A-Za-z\d+.-]*):/.exec(rawUrl)?.[1]?.toLowerCase().concat(":");
}

const LOCALHOST_NAME = String.raw`(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)*localhost\.?`;
const LOCALHOST_NAME_PATTERN = new RegExp(`^${LOCALHOST_NAME}$`, "i");
const ADDRESS_HOST_PATTERN = new RegExp(
  String.raw`^(?:${LOCALHOST_NAME}|\d{1,3}(?:\.\d{1,3}){3}|\[[\da-f:.]+\])$`,
  "i",
);
// user@domain and nothing else: no password, port, path or backslash, and a last label that starts
// with a letter, so an IPv4 form such as alice@127.1 stays an address.
const BARE_EMAIL_PATTERN = /^[^\s@:/?#\\]+@(?:[^\s@:/?#\\.]+\.)+\p{L}[^\s@:/?#\\.]*\.?$/u;
// name@1.2, name@1.2.3, or name@v1.2.3-beta: URL parsing would read the name as a username and the version as a host.
const BARE_PACKAGE_VERSION_PATTERN =
  /^[a-z\d-][a-z\d._-]*@v?\d+\.\d+(?:\.\d+)?(?:[-+][a-z\d.+-]+)?$/i;
// 3.14, 1.2.3 or 1.2.3-beta and nothing else: URL parsing would expand 1.2.3 to the IPv4 address 1.2.0.3.
// A port, path, query or fragment makes it an address, whose contents must not reach a search engine.
const BARE_VERSION_PATTERN = /^(?:\d+\.){1,2}\d[^\s@:/?#\\.]*\.?$/;
const BARE_HOST_PORT_PATTERN = /^[^/?#:@]+:\d+(?:[/?#]|$)/;
// SCIENT-FORK:START — paper IDs open the paper, and a bare name needs a real domain ending.
const DOI_INPUT = /^(?:doi:\s*)?(10\.\d{4,9}\/\S+)$/iu;
const ARXIV_INPUT = /^(?:arxiv:\s*)?(\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}(?:v\d+)?)$/iu;
const OLD_ARXIV_INPUT = /^arxiv:\s*([a-z-]+(?:\.[a-z]{2})?\/\d{7}(?:v\d+)?)$/iu;
const PMID_INPUT = /^pmid:\s*(\d{1,9})$/iu;
const PMCID_INPUT = /^(pmc\d{4,9})$/iu;
/**
 * A name whose last part is letters, as every real top-level domain is: `10.1056` or `3.14` is a
 * number, never a website, though a browser reads a dotted number as a network address.
 */
const DOMAIN_NAME_PATTERN =
  /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+(?:\p{L}{2,63}|xn--[a-z\d-]{1,59})\.?$/iu;

const pathPart = (id: string) => encodeURI(id).replaceAll("?", "%3F").replaceAll("#", "%23");

/** A paper's DOI, arXiv, PubMed or PubMed Central ID, opened where that kind of ID lives. */
function paperIdAddress(input: string): string | undefined {
  const text = input.trim();
  const doi = DOI_INPUT.exec(text)?.[1];
  if (doi) return `https://doi.org/${pathPart(doi)}`;
  const arxiv = ARXIV_INPUT.exec(text)?.[1] ?? OLD_ARXIV_INPUT.exec(text)?.[1];
  if (arxiv) return `https://arxiv.org/abs/${arxiv}`;
  const pmid = PMID_INPUT.exec(text)?.[1];
  if (pmid) return `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;
  const pmcid = PMCID_INPUT.exec(text)?.[1];
  if (pmcid) return `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid.toUpperCase()}/`;
  return undefined;
}
// SCIENT-FORK:END
const URL_SCHEME_WITH_AUTHORITY_PATTERN = /^(?:[a-z][a-z\d+.-]*:\/\/|https?:\/)/i;
const PROTOCOL_RELATIVE_AUTHORITY_PATTERN = /^\/\/[^/?#\\\s]/;
const KNOWN_NON_WEB_SCHEMES: ReadonlySet<string> = new Set([
  "about:",
  "blob:",
  "chrome:",
  "data:",
  "file:",
  "ftp:",
  "javascript:",
  "mailto:",
  "sms:",
  "ssh:",
  "tel:",
  "view-source:",
  "ws:",
  "wss:",
]);

/** Address bar search URL templates; `%s` is replaced with the encoded query. */
const BROWSER_SEARCH_URL_TEMPLATES = {
  duckduckgo: "https://duckduckgo.com/?q=%s",
  google: "https://www.google.com/search?q=%s",
  bing: "https://www.bing.com/search?q=%s",
  brave: "https://search.brave.com/search?q=%s",
  kagi: "https://kagi.com/search?q=%s",
  ecosia: "https://www.ecosia.org/search?q=%s",
} satisfies Record<Exclude<BrowserSearchEngine, "custom">, string>;

function fillSearchUrlTemplate(template: string, query: string): string {
  return template.replaceAll("%s", encodeURIComponent(query));
}

/**
 * Whether a custom search URL is an http(s) URL with `%s` where the query goes.
 * `%s` in the host or credentials is rejected: the query would never reach a
 * search page, and a query with spaces would make the host unreachable.
 */
export function isValidSearchUrlTemplate(template: string): boolean {
  if (!template.includes("%s")) return false;
  try {
    // Two queries land on different authorities only when `%s` sits before the path.
    const authority = (url: URL) => `${url.username}:${url.password}@${url.host}`;
    const url = new URL(fillSearchUrlTemplate(template, "a"));
    const other = new URL(fillSearchUrlTemplate(template, "b"));
    return (
      (url.protocol === "http:" || url.protocol === "https:") && authority(url) === authority(other)
    );
  } catch {
    return false;
  }
}

/**
 * The search URL template for the chosen engine. An unusable custom template
 * falls back to Google so a query typed in the address bar always searches.
 */
export function resolveSearchUrlTemplate(settings: {
  readonly browserSearchEngine: BrowserSearchEngine;
  readonly browserCustomSearchUrl: string;
}): string {
  if (settings.browserSearchEngine !== "custom") {
    return BROWSER_SEARCH_URL_TEMPLATES[settings.browserSearchEngine];
  }
  const custom = settings.browserCustomSearchUrl.trim();
  // SCIENT-FORK:START — an unusable custom template falls back to Google, Scient's default.
  return isValidSearchUrlTemplate(custom) ? custom : BROWSER_SEARCH_URL_TEMPLATES.google;
  // SCIENT-FORK:END
}

export function resolveAddressBarInput(
  rawInput: string,
  searchUrlTemplate: string = BROWSER_SEARCH_URL_TEMPLATES.duckduckgo,
): string {
  // SCIENT-FORK:START — typed hosts lose characters no domain can hold; searches stay as typed.
  const typed = rawInput.trim();
  const trimmed = cleanTypedHost(typed);
  // SCIENT-FORK:END
  if (URL_SCHEME_WITH_AUTHORITY_PATTERN.test(trimmed) || trimmed.length === 0)
    return normalizePreviewUrl(trimmed);
  // SCIENT-FORK:START — a pasted paper ID opens the paper.
  const paper = paperIdAddress(trimmed);
  if (paper) return paper;
  // SCIENT-FORK:END
  const protocolRelative = PROTOCOL_RELATIVE_AUTHORITY_PATTERN.test(trimmed);
  const address = protocolRelative ? trimmed.slice(2) : trimmed;
  if (/\s/.test(address)) {
    // Text with spaces is a search unless it starts with localhost (or a .localhost subdomain) or
    // an IP address and a port, then a path, query or fragment. The port is optional for localhost
    // names, but a bare IP is not enough ("10.0.0.0/8 vs 172.16.0.0/12"), nor a port ("16:9/4:3 ratio").
    const [, host, port] = /^([^/?#:@]+|\[[^/?#@]+\])(:\d+)?[/?#]/.exec(address) ?? [];
    const hostPattern = port === undefined ? LOCALHOST_NAME_PATTERN : ADDRESS_HOST_PATTERN;
    if (host !== undefined && hostPattern.test(host)) {
      try {
        return normalizePreviewUrl(trimmed);
      } catch {}
    }
  } else {
    // Reject explicit schemes before URL normalization can misread mailto as bare-host credentials.
    const protocol = previewUrlProtocol(trimmed);
    if (
      protocol !== undefined &&
      (KNOWN_NON_WEB_SCHEMES.has(protocol) || !BARE_HOST_PORT_PATTERN.test(trimmed))
    ) {
      if (protocol === "http:" || protocol === "https:") return normalizePreviewUrl(trimmed);
      if (KNOWN_NON_WEB_SCHEMES.has(protocol)) {
        throw new PreviewUrlNormalizationError({
          inputLength: rawInput.length,
          reason: "unsupported-protocol",
          protocol,
        });
      }
      // An unknown prefix such as "std::vector" or "re:invent" is text, not a scheme.
      return fillSearchUrlTemplate(searchUrlTemplate, trimmed);
    }
    const version =
      BARE_VERSION_PATTERN.test(address) || BARE_PACKAGE_VERSION_PATTERN.test(address);
    if (!protocolRelative && (version || BARE_EMAIL_PATTERN.test(address))) {
      let opensDirectly = false;
      try {
        const { hostname } = new URL(`https://${address}`);
        // 10.0.1 or alice@10.0.1 may be a private host, which must not reach a search engine.
        // Nothing is reachable in 0.0.0.0/8 except the wildcard, so 0.x versions still search.
        opensDirectly =
          isLoopbackHostname(hostname) ||
          (version && !hostname.startsWith("0.") && isPrivateNetworkHost(hostname));
      } catch {}
      if (!opensDirectly) return fillSearchUrlTemplate(searchUrlTemplate, trimmed);
    }
    const authority = address.split(/[/?#]/, 1)[0] ?? "";
    const host = authority.replace(/^[^@]*@/, "").replace(/:\d+$/, "");
    const hasPort = host.length < authority.replace(/^[^@]*@/, "").length;
    // SCIENT-FORK:START — keep a bare DOI prefix searchable. Short IPv4 addresses
    // with a path or a private address recognized above still open directly. Any
    // `.localhost` name is loopback, and with credentials (`alice@127.1`) a dotted name is an
    // address. The host ends at a backslash, as browsers read one as a slash.
    const typedHost = (address.split(/[/?#\\]/, 1)[0] ?? "")
      .replace(/^[^@]*@/, "")
      .replace(/:\d+$/, "");
    const named =
      (/^\d+(?:\.\d+){1,2}$/.test(typedHost) && !/^10\.\d{4,9}\/?$/.test(trimmed)) ||
      DOMAIN_NAME_PATTERN.test(typedHost) ||
      normalizeHostname(typedHost).endsWith(".localhost") ||
      (authority.includes("@") && /^[^.]+(?:\.[^.]+)+\.?$/.test(typedHost));
    // SCIENT-FORK:END
    if (hasPort || ADDRESS_HOST_PATTERN.test(host) || named) {
      try {
        return normalizePreviewUrl(trimmed);
      } catch {}
    }
  }
  // SCIENT-FORK: a search uses exactly what was typed.
  return fillSearchUrlTemplate(searchUrlTemplate, typed);
}

// RFC 6761 keeps every *.localhost name on loopback, and Chromium resolves them there.
function isLoopbackHostname(hostname: string): boolean {
  return (
    isLocalLoopbackHost(hostname) ||
    isWildcardHost(hostname) ||
    normalizeHostname(hostname).endsWith(".localhost")
  );
}

// SCIENT-FORK:START
/** A file's path, which URL parsing would read as a host: `/Users/me/a.html` as `https://users`. */
const LOCAL_PATH_PATTERN = /^(?:\/(?!\/)|~[\\/]|\.{1,2}[\\/]|[a-z]:[\\/]|\\\\)/i;
// SCIENT-FORK:END

export function normalizePreviewUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new PreviewUrlNormalizationError({ inputLength: rawUrl.length, reason: "empty" });
  }
  // SCIENT-FORK
  const explicitProtocol = LOCAL_PATH_PATTERN.test(trimmed) ? "file:" : previewUrlProtocol(trimmed);
  if (explicitProtocol !== undefined && KNOWN_NON_WEB_SCHEMES.has(explicitProtocol)) {
    throw new PreviewUrlNormalizationError({
      inputLength: rawUrl.length,
      reason: "unsupported-protocol",
      protocol: explicitProtocol,
    });
  }
  const useHttp = LOOPBACK_PREFIX_PATTERN.test(trimmed);
  const hasExplicitScheme =
    URL_SCHEME_WITH_AUTHORITY_PATTERN.test(trimmed) ||
    ((explicitProtocol === "http:" || explicitProtocol === "https:") &&
      !BARE_HOST_PORT_PATTERN.test(trimmed));
  const candidate = hasExplicitScheme ? trimmed : `${useHttp ? "http" : "https"}://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch (cause) {
    throw new PreviewUrlNormalizationError({
      inputLength: rawUrl.length,
      reason: "parse",
      protocol: previewUrlProtocol(candidate),
      cause,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new PreviewUrlNormalizationError({
      inputLength: rawUrl.length,
      reason: "unsupported-protocol",
      protocol: parsed.protocol,
    });
  }
  const loopback = isLoopbackHostname(parsed.hostname);
  // Re-parse rather than swap the protocol so an explicit :443 survives as a non-default HTTP port.
  if (!hasExplicitScheme && !useHttp && loopback) {
    return new URL(`http://${trimmed}`).href;
  }
  return parsed.href;
}
