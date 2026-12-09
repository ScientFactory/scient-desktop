/**
 * A browser address's site for analytics: the host name only. Local and private addresses are
 * `local` and every other IP address `ip`, so no address leaves the computer.
 * @module scientBrowserSite
 */

const MAX_HOST_LENGTH = 253;
// URL parsing has already written any IPv4 form as four decimal numbers.
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
// Private, loopback, link-local and carrier-grade NAT (100.64.0.0/10, used by Tailscale and others).
const PRIVATE_IPV4 =
  /^(?:0|10|127)\.|^192\.168\.|^169\.254\.|^172\.(?:1[6-9]|2\d|3[01])\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u;
const PRIVATE_IPV6 = /^\[(?:::1?|f[cd][0-9a-f]{0,2}:|fe[89ab][0-9a-f]?:)/u;
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];

/**
 * `local`, `file` or `internal` for addresses with no public site, `ip` for a public IP address;
 * undefined when unreadable.
 */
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
  // A name with no dot only resolves on the computer's own network.
  if (!host.includes(".") || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return "local";
  return host;
}
