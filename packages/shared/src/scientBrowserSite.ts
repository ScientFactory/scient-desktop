/**
 * The site an address belongs to, as analytics reports it: the host only. Local, private and
 * non-public names are `local`, other numeric addresses `ip`, so neither a machine nor a network
 * name leaves the computer. The server and the desktop renderer both use it.
 */
import { parse } from "tldts";

const MAX_HOST_LENGTH = 253;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
// Unspecified, loopback, private, link-local and carrier-grade NAT (100.64.0.0/10).
const PRIVATE_IPV4 =
  /^(?:0|10|127)\.|^192\.168\.|^169\.254\.|^172\.(?:1[6-9]|2\d|3[01])\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u;
const PRIVATE_IPV6 = /^\[(?:::1?|f[cd][0-9a-f]{0,2}:|fe[89ab][0-9a-f]?:)/u;
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/u;
const HOST_AND_PORT = /^[^/:]+:\d+(?:\/|$)/u;

/** `local`, `file`, `internal` or `ip` for addresses with no public site; undefined when unreadable. */
export function browserSite(address: unknown): string | undefined {
  if (typeof address !== "string" || address === "" || address.length > 8_192) return undefined;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol === "file:") return "file";
  if (url.protocol !== "http:" && url.protocol !== "https:") return "internal";
  const host = url.hostname.toLowerCase().replace(/\.$/u, "");
  if (host === "" || host.length > MAX_HOST_LENGTH) return undefined;
  if (host.startsWith("[")) return PRIVATE_IPV6.test(host) ? "local" : "ip";
  if (IPV4.test(host)) return PRIVATE_IPV4.test(host) ? "local" : "ip";
  // A name with no dot, or with no public suffix (`server.corp`, `john.smith`), only resolves on
  // the computer's own network.
  if (
    !host.includes(".") ||
    LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    parse(host).isIcann !== true
  )
    return "local";
  return host;
}

/**
 * The site an account or sign-in concerns, named as `browserSite` names it: from an address, or
 * from a bare host such as an account's saved site.
 */
export function accountSite(siteOrAddress: unknown): string | undefined {
  if (typeof siteOrAddress !== "string") return undefined;
  const trimmed = siteOrAddress.trim();
  return browserSite(
    SCHEME.test(trimmed) && !HOST_AND_PORT.test(trimmed) ? trimmed : `https://${trimmed}`,
  );
}
