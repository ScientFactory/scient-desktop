// oxlint-disable effecttsgo/node-builtin-import -- Reads the certificate back with Node's own X.509 parser.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "vite-plus/test";

import { createTlsIdentity, readTlsIdentityFingerprint } from "./selfSignedCertificate.ts";

const NOON = Date.UTC(2026, 5, 1, 12);
const iso = (certificateDate: string) => new NodeCrypto.X509Certificate(certificateDate);

describe("createTlsIdentity", () => {
  it("makes a certificate OpenSSL reads, signed by its own key and valid for twenty years", () => {
    const identity = createTlsIdentity({ nowMs: NOON });
    const certificate = iso(identity.certificatePem);

    expect(certificate.subject).toBe("CN=Scient");
    expect(certificate.issuer).toBe("CN=Scient");
    expect(certificate.verify(certificate.publicKey)).toBe(true);
    expect(certificate.checkPrivateKey(NodeCrypto.createPrivateKey(identity.privateKeyPem))).toBe(
      true,
    );
    // A day of slack covers a device whose clock runs behind.
    expect(Date.parse(certificate.validFrom)).toBe(Date.UTC(2026, 4, 31, 12));
    expect(Date.parse(certificate.validTo)).toBe(Date.UTC(2046, 5, 1, 12));
  });

  it("writes dates from 2050 on in the form X.509 requires for them", () => {
    const identity = createTlsIdentity({ nowMs: Date.UTC(2040, 0, 1) });

    expect(Date.parse(iso(identity.certificatePem).validTo)).toBe(Date.UTC(2060, 0, 1));
  });

  it("keeps a serial number positive when its first bit is set", () => {
    const identity = createTlsIdentity({ nowMs: NOON, serial: Buffer.from("ff00aa", "hex") });

    expect(iso(identity.certificatePem).serialNumber).toBe("FF00AA");
  });

  it("gives every identity its own key and fingerprint", () => {
    const first = createTlsIdentity({ nowMs: NOON });
    const second = createTlsIdentity({ nowMs: NOON });

    expect(readTlsIdentityFingerprint(first)).not.toBe(readTlsIdentityFingerprint(second));
  });
});

describe("readTlsIdentityFingerprint", () => {
  const identity = createTlsIdentity({ nowMs: NOON });

  it("is the SHA-256 of the certificate, as a browser reports it", () => {
    expect(readTlsIdentityFingerprint(identity)).toBe(
      NodeCrypto.createHash("sha256").update(iso(identity.certificatePem).raw).digest("hex"),
    );
    expect(readTlsIdentityFingerprint(identity)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses a certificate that is not the key's, or does not parse", () => {
    const other = createTlsIdentity({ nowMs: NOON });

    expect(
      readTlsIdentityFingerprint({
        privateKeyPem: other.privateKeyPem,
        certificatePem: identity.certificatePem,
      }),
    ).toBeNull();
    expect(
      readTlsIdentityFingerprint({ privateKeyPem: "not a key", certificatePem: "not one" }),
    ).toBeNull();
  });

  it("keeps an identity whatever the clock says, so a wrong clock does not unpair devices", () => {
    // Made on a machine whose clock had not been set: its dates ended decades ago.
    const old = createTlsIdentity({ nowMs: 0 });

    expect(Date.parse(iso(old.certificatePem).validTo)).toBe(Date.UTC(1990, 0, 1));
    expect(readTlsIdentityFingerprint(old)).toMatch(/^[0-9a-f]{64}$/);
  });
});
