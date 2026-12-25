// oxlint-disable effecttsgo/node-builtin-import -- Reads the certificate back with Node's own X.509 parser.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "vite-plus/test";

import { createTlsIdentity, readTlsIdentityFingerprint } from "./selfSignedCertificate.ts";

const read = (certificatePem: string) => new NodeCrypto.X509Certificate(certificatePem);

describe("createTlsIdentity", () => {
  it("makes a certificate OpenSSL reads, signed by its own key, that does not expire", () => {
    const identity = createTlsIdentity();
    const certificate = read(identity.certificatePem);

    expect(certificate.subject).toBe("CN=Scient");
    expect(certificate.issuer).toBe("CN=Scient");
    expect(certificate.verify(certificate.publicKey)).toBe(true);
    expect(certificate.checkPrivateKey(NodeCrypto.createPrivateKey(identity.privateKeyPem))).toBe(
      true,
    );
    expect(Date.parse(certificate.validFrom)).toBe(Date.UTC(2020, 0, 1));
    expect(Date.parse(certificate.validTo)).toBe(Date.UTC(9999, 11, 31, 23, 59, 59));
    expect(readTlsIdentityFingerprint(identity)).toBe(
      NodeCrypto.createHash("sha256").update(certificate.raw).digest("hex"),
    );
  });

  it("keeps a serial number positive when its first bit is set", () => {
    const identity = createTlsIdentity({ serial: Buffer.from("ff00aa", "hex") });

    expect(read(identity.certificatePem).serialNumber).toBe("FF00AA");
  });
});

describe("readTlsIdentityFingerprint", () => {
  it("refuses a certificate that is not the key's, or does not parse", () => {
    const identity = createTlsIdentity();

    expect(
      readTlsIdentityFingerprint({
        privateKeyPem: createTlsIdentity().privateKeyPem,
        certificatePem: identity.certificatePem,
      }),
    ).toBeNull();
    expect(
      readTlsIdentityFingerprint({ privateKeyPem: "not a key", certificatePem: "not one" }),
    ).toBeNull();
  });
});
