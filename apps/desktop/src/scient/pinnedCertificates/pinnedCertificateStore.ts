/**
 * Which self-signed server certificates the app's own windows accept. An organization network
 * listener signs its own certificate, and a saved route names its SHA-256 fingerprint; the
 * window registers that pair before it connects, and only that certificate is accepted at that
 * address. Kept in memory: a window registers again each time it connects.
 */
import { normalizeCertificateFingerprint } from "@t3tools/shared/scientPinnedCertificate";

// A parsed URL writes an IPv4 host as four decimal numbers and an IPv6 host in brackets.
const isAddress = (hostname: string): boolean =>
  /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.startsWith("[");

/**
 * The TLS endpoint a URL reaches: a `wss:` socket and `https:` requests to one host and port
 * share it. Only an address can be pinned. A listener is dialed by address, and a link must never
 * make the app accept a certificate for a named host it calls for anything else.
 */
function pinnedCertificateOrigin(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" && url.protocol !== "wss:") return null;
    return isAddress(url.hostname) ? `https://${url.host}` : null;
  } catch {
    return null;
  }
}

/** Chromium writes a fingerprint as `sha256/<base64>`; routes keep 64 hex digits. */
function chromiumFingerprintHex(fingerprint: string): string | null {
  const base64 = /^sha256\/([A-Za-z0-9+/]{43}=)$/.exec(fingerprint)?.[1];
  return base64 === undefined ? null : Buffer.from(base64, "base64").toString("hex");
}

export interface PinnedCertificateStore {
  /** False when the URL is not HTTPS to an address or the fingerprint is not one. */
  readonly trust: (input: {
    readonly httpBaseUrl: string;
    readonly fingerprint: string;
  }) => boolean;
  /** Whether the certificate Chromium refused at `url` is the one registered for that address. */
  readonly accepts: (url: string, chromiumFingerprint: string) => boolean;
}

export function makePinnedCertificateStore(): PinnedCertificateStore {
  // One server answers at an origin, so a newer registration replaces the last.
  const pins = new Map<string, string>();
  return {
    trust: ({ httpBaseUrl, fingerprint }) => {
      const origin = pinnedCertificateOrigin(httpBaseUrl);
      const normalized = normalizeCertificateFingerprint(fingerprint);
      if (origin === null || normalized === null) return false;
      pins.set(origin, normalized);
      return true;
    },
    accepts: (url, chromiumFingerprint) => {
      const origin = pinnedCertificateOrigin(url);
      const pinned = origin === null ? undefined : pins.get(origin);
      return pinned !== undefined && pinned === chromiumFingerprintHex(chromiumFingerprint);
    },
  };
}
