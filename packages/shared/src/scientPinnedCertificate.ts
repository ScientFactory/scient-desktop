/**
 * A server certificate trusted by its SHA-256 fingerprint and nothing else: the organization
 * network listener signs its own, and its pairing link carries the fingerprint beside the code.
 */
import { parseUrl } from "./url.ts";

const PAIRING_CERTIFICATE_PARAM = "cert";
const HEX_FINGERPRINT = /^[0-9a-f]{64}$/;

/**
 * The fingerprint as 64 lowercase hex digits, or null when `value` is not one. Accepts hex in
 * either case, with or without colons.
 */
export function normalizeCertificateFingerprint(value: string): string | null {
  const hex = value.trim().replaceAll(":", "").toLowerCase();
  return HEX_FINGERPRINT.test(hex) ? hex : null;
}

const hashParams = (url: URL) =>
  new URLSearchParams(url.hash.startsWith("#") ? url.hash.slice(1) : url.hash);

/** The certificate fingerprint a pairing URL carries in its fragment, or null. */
export function readPairingCertificateFingerprint(pairingUrl: string): string | null {
  const url = parseUrl(pairingUrl.trim());
  const value = url === null ? null : hashParams(url).get(PAIRING_CERTIFICATE_PARAM);
  return value === null ? null : normalizeCertificateFingerprint(value);
}

/**
 * Adds the fingerprint to a pairing URL's fragment, beside its code. A fragment never reaches a
 * server, so neither travels in a request.
 */
export function withPairingCertificateFingerprint(pairingUrl: string, fingerprint: string): string {
  const url = new URL(pairingUrl);
  const params = hashParams(url);
  params.set(PAIRING_CERTIFICATE_PARAM, fingerprint);
  url.hash = params.toString();
  return url.toString();
}
