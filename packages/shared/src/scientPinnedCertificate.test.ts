import { describe, expect, it } from "vite-plus/test";

import {
  normalizeCertificateFingerprint,
  readPairingCertificateFingerprint,
  withPairingCertificateFingerprint,
} from "./scientPinnedCertificate.ts";

const FINGERPRINT = "0123456789abcdef".repeat(4);

describe("normalizeCertificateFingerprint", () => {
  it("accepts SHA-256 hex in either case, with or without colons", () => {
    const colons = FINGERPRINT.toUpperCase().match(/../g)!.join(":");

    expect(normalizeCertificateFingerprint(FINGERPRINT)).toBe(FINGERPRINT);
    expect(normalizeCertificateFingerprint(` ${colons} `)).toBe(FINGERPRINT);
  });

  it("refuses anything that is not a whole SHA-256 fingerprint", () => {
    expect(normalizeCertificateFingerprint("")).toBeNull();
    expect(normalizeCertificateFingerprint(FINGERPRINT.slice(2))).toBeNull();
    expect(normalizeCertificateFingerprint(`${FINGERPRINT}00`)).toBeNull();
    expect(normalizeCertificateFingerprint(`${FINGERPRINT.slice(0, 62)}zz`)).toBeNull();
    expect(
      normalizeCertificateFingerprint("sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="),
    ).toBeNull();
  });
});

describe("pairing links that name a certificate", () => {
  const link = "https://192.0.2.10:3443/pair#token=PAIRCODE";

  it("carry the fingerprint in the fragment, beside the code", () => {
    const pinned = withPairingCertificateFingerprint(link, FINGERPRINT);

    expect(pinned).toBe(`https://192.0.2.10:3443/pair#token=PAIRCODE&cert=${FINGERPRINT}`);
    expect(readPairingCertificateFingerprint(pinned)).toBe(FINGERPRINT);
  });

  it("replace a fingerprint the link already had", () => {
    const other = "f".repeat(64);

    expect(
      readPairingCertificateFingerprint(
        withPairingCertificateFingerprint(
          withPairingCertificateFingerprint(link, other),
          FINGERPRINT,
        ),
      ),
    ).toBe(FINGERPRINT);
  });

  it("read as unpinned when the link has no usable fingerprint", () => {
    expect(readPairingCertificateFingerprint(link)).toBeNull();
    expect(readPairingCertificateFingerprint(`${link}&cert=abc`)).toBeNull();
    // A query string reaches the server; only the fragment is read.
    expect(
      readPairingCertificateFingerprint(`https://192.0.2.10:3443/pair?cert=${FINGERPRINT}#token=X`),
    ).toBeNull();
    expect(readPairingCertificateFingerprint("not a link")).toBeNull();
  });
});
