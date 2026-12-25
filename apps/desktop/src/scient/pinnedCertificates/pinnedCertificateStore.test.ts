import { describe, expect, it } from "vite-plus/test";

import { makePinnedCertificateStore } from "./pinnedCertificateStore.ts";

/** A certificate's fingerprint as a route saves it, and as Chromium reports it. */
const fingerprints = (hex: string) => ({
  hex,
  chromium: `sha256/${Buffer.from(hex, "hex").toString("base64")}`,
});
const server = fingerprints("0123456789abcdef".repeat(4));
const other = fingerprints("fedcba9876543210".repeat(4));

describe("pinned certificate store", () => {
  it("accepts only the registered certificate, and only at its address", () => {
    const store = makePinnedCertificateStore();
    expect(store.accepts("https://192.0.2.10:3443/", server.chromium)).toBe(false);
    expect(store.trust({ httpBaseUrl: "https://192.0.2.10:3443/", fingerprint: server.hex })).toBe(
      true,
    );

    // A named host is never pinned, nor an address reached without TLS.
    for (const httpBaseUrl of ["https://desk.example.com/", "http://192.0.2.12:3443/"]) {
      expect(store.trust({ httpBaseUrl, fingerprint: server.hex }), httpBaseUrl).toBe(false);
    }

    const cases: ReadonlyArray<readonly [url: string, fingerprint: string, accepted: boolean]> = [
      ["https://192.0.2.10:3443/api/auth/session", server.chromium, true],
      ["wss://192.0.2.10:3443/ws?wsTicket=x", server.chromium, true],
      ["https://192.0.2.10:3443/", other.chromium, false],
      ["https://192.0.2.10:3443/", "sha256/not-a-fingerprint", false],
      ["https://192.0.2.10:3443/", server.hex, false],
      ["https://192.0.2.10/", server.chromium, false],
      ["https://192.0.2.10:8443/", server.chromium, false],
      ["https://192.0.2.11:3443/", server.chromium, false],
      ["https://desk.example.com/", server.chromium, false],
      ["https://192.0.2.12:3443/", server.chromium, false],
    ];
    for (const [url, fingerprint, accepted] of cases) {
      expect(store.accepts(url, fingerprint), `${url} ${fingerprint}`).toBe(accepted);
    }
  });

  it("keeps only the latest certificate for an address", () => {
    const store = makePinnedCertificateStore();
    store.trust({ httpBaseUrl: "https://192.0.2.10:3443/", fingerprint: other.hex });
    store.trust({ httpBaseUrl: "https://192.0.2.10:3443/", fingerprint: server.hex });

    expect(store.accepts("https://192.0.2.10:3443/", other.chromium)).toBe(false);
    expect(store.accepts("https://192.0.2.10:3443/", server.chromium)).toBe(true);
  });
});
