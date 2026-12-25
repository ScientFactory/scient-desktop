import { describe, expect, it } from "vite-plus/test";

import {
  chromiumFingerprintHex,
  makePinnedCertificateStore,
  pinnedCertificateOrigin,
} from "./pinnedCertificateStore.ts";

/** A certificate's fingerprint as a route saves it, and as Chromium reports it. */
const fingerprints = (hex: string) => ({
  hex,
  chromium: `sha256/${Buffer.from(hex, "hex").toString("base64")}`,
});
const server = fingerprints("0123456789abcdef".repeat(4));
const other = fingerprints("fedcba9876543210".repeat(4));

describe("pinned certificate store", () => {
  it("accepts the registered certificate at its address, for requests and sockets alike", () => {
    const store = makePinnedCertificateStore();

    expect(store.trust({ httpBaseUrl: "https://192.0.2.10:3443/", fingerprint: server.hex })).toBe(
      true,
    );

    expect(store.accepts("https://192.0.2.10:3443/api/auth/session", server.chromium)).toBe(true);
    expect(store.accepts("wss://192.0.2.10:3443/ws?wsTicket=x", server.chromium)).toBe(true);
  });

  it("refuses any other certificate at that address", () => {
    const store = makePinnedCertificateStore();
    store.trust({ httpBaseUrl: "https://192.0.2.10:3443/", fingerprint: server.hex });

    expect(store.accepts("https://192.0.2.10:3443/", other.chromium)).toBe(false);
    expect(store.accepts("https://192.0.2.10:3443/", "sha256/not-a-fingerprint")).toBe(false);
  });

  it("refuses the certificate at every other address", () => {
    const store = makePinnedCertificateStore();
    store.trust({ httpBaseUrl: "https://192.0.2.10:3443/", fingerprint: server.hex });

    expect(store.accepts("https://192.0.2.10/", server.chromium)).toBe(false);
    expect(store.accepts("https://192.0.2.10:8443/", server.chromium)).toBe(false);
    expect(store.accepts("https://192.0.2.11:3443/", server.chromium)).toBe(false);
    expect(store.accepts("https://example.com/", server.chromium)).toBe(false);
  });

  it("accepts nothing before a certificate is registered", () => {
    expect(makePinnedCertificateStore().accepts("https://192.0.2.10:3443/", server.chromium)).toBe(
      false,
    );
  });

  it("keeps only the latest certificate for an address", () => {
    const store = makePinnedCertificateStore();
    store.trust({ httpBaseUrl: "https://192.0.2.10:3443/", fingerprint: other.hex });
    store.trust({ httpBaseUrl: "https://192.0.2.10:3443/", fingerprint: server.hex });

    expect(store.accepts("https://192.0.2.10:3443/", other.chromium)).toBe(false);
    expect(store.accepts("https://192.0.2.10:3443/", server.chromium)).toBe(true);
  });

  it("registers nothing for an address without TLS or a value that is not a fingerprint", () => {
    const store = makePinnedCertificateStore();

    expect(store.trust({ httpBaseUrl: "http://192.0.2.10:3443/", fingerprint: server.hex })).toBe(
      false,
    );
    expect(store.trust({ httpBaseUrl: "https://192.0.2.10:3443/", fingerprint: "abc" })).toBe(
      false,
    );
    expect(store.trust({ httpBaseUrl: "not a url", fingerprint: server.hex })).toBe(false);
    expect(store.accepts("https://192.0.2.10:3443/", server.chromium)).toBe(false);
  });
});

describe("pinnedCertificateOrigin", () => {
  it("names the TLS endpoint, whichever scheme reaches it", () => {
    expect(pinnedCertificateOrigin("wss://192.0.2.10:3443/ws")).toBe("https://192.0.2.10:3443");
    expect(pinnedCertificateOrigin("https://192.0.2.10:3443/a?b#c")).toBe(
      "https://192.0.2.10:3443",
    );
    expect(pinnedCertificateOrigin("ws://192.0.2.10:3443/ws")).toBeNull();
  });
});

describe("chromiumFingerprintHex", () => {
  it("reads Chromium's base64 form as hex", () => {
    expect(chromiumFingerprintHex(server.chromium)).toBe(server.hex);
    expect(chromiumFingerprintHex(server.hex)).toBeNull();
    expect(chromiumFingerprintHex("sha1/2jmj7l5rSw0yVb/vlWAYkK/YBwk=")).toBeNull();
  });
});
