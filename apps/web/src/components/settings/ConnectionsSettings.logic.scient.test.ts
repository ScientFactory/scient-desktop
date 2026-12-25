import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { parsePairingUrlFields, parseRemotePairingFields } from "./ConnectionsSettings.logic";

const FINGERPRINT = "ab".repeat(32);
const LINK = `https://192.0.2.10:3443/pair#token=PAIRCODE&cert=${FINGERPRINT}`;

describe("pasting an organization network link", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { origin: "http://localhost:3773" } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the certificate the link names, beside the host and code", () => {
    expect(parsePairingUrlFields(LINK)).toEqual({
      host: "https://192.0.2.10:3443",
      pairingCode: "PAIRCODE",
      certificateFingerprint: FINGERPRINT,
    });
    expect(parseRemotePairingFields({ host: LINK, pairingCode: "" })).toEqual({
      host: "https://192.0.2.10:3443",
      pairingCode: "PAIRCODE",
      certificateFingerprint: FINGERPRINT,
    });
  });

  it("adds nothing to a link that names no certificate", () => {
    expect(parsePairingUrlFields("https://desk.example.com/pair#token=PAIRCODE")).toEqual({
      host: "https://desk.example.com",
      pairingCode: "PAIRCODE",
    });
    expect(parsePairingUrlFields("https://192.0.2.10:3443/pair#token=PAIRCODE&cert=nope")).toEqual({
      host: "https://192.0.2.10:3443",
      pairingCode: "PAIRCODE",
    });
  });
});
