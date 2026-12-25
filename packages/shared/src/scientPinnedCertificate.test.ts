import { describe, expect, it } from "vite-plus/test";

import {
  normalizeCertificateFingerprint,
  readPairingCertificateFingerprint,
  withPairingCertificateFingerprint,
} from "./scientPinnedCertificate.ts";

const FINGERPRINT = "0123456789abcdef".repeat(4);

describe("normalizeCertificateFingerprint", () => {
  it("accepts a whole SHA-256 fingerprint in hex, either case, with or without colons", () => {
    const colons = FINGERPRINT.toUpperCase().match(/../g)!.join(":");
    const cases: ReadonlyArray<readonly [string, string | null]> = [
      [FINGERPRINT, FINGERPRINT],
      [` ${colons} `, FINGERPRINT],
      ["", null],
      [FINGERPRINT.slice(2), null],
      [`${FINGERPRINT}00`, null],
      [`${FINGERPRINT.slice(0, 62)}zz`, null],
      ["sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", null],
    ];

    for (const [input, expected] of cases) {
      expect(normalizeCertificateFingerprint(input), input).toBe(expected);
    }
  });
});

describe("readPairingCertificateFingerprint", () => {
  it("reads the certificate a link names in its fragment, and nothing else", () => {
    const link = "https://192.0.2.10:3443/pair#token=PAIRCODE";
    const cases: ReadonlyArray<readonly [string, string | null]> = [
      [withPairingCertificateFingerprint(link, FINGERPRINT), FINGERPRINT],
      [link, null],
      [`${link}&cert=abc`, null],
      // A query string reaches the server; only the fragment is read.
      [`https://192.0.2.10:3443/pair?cert=${FINGERPRINT}#token=X`, null],
      ["not a link", null],
    ];

    for (const [input, expected] of cases) {
      expect(readPairingCertificateFingerprint(input), input).toBe(expected);
    }
  });
});
