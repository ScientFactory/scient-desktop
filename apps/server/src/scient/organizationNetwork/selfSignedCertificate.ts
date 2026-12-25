// oxlint-disable effecttsgo/node-builtin-import -- Key generation, signing and X.509 parsing are Node's; Effect has no certificate API.
/**
 * The organization network listener's TLS identity: a P-256 key and its self-signed certificate.
 * Clients trust it by SHA-256 fingerprint alone, so it carries no names or extensions.
 * Node signs and parses certificates but cannot issue one, hence the DER below.
 */
import * as NodeCrypto from "node:crypto";

const CERTIFICATE_NAME = "Scient";
// Trust rests on the fingerprint, so the certificate has no expiry to manage and its dates never
// depend on this machine's clock: a fixed past start, and the end X.509 defines for "no
// expiration" (RFC 5280 §4.1.2.5).
const NOT_BEFORE_UTC_TIME = "200101000000Z";
const NOT_AFTER_GENERALIZED_TIME = "99991231235959Z";

const TAG_INTEGER = 0x02;
const TAG_BIT_STRING = 0x03;
const TAG_UTF8_STRING = 0x0c;
const TAG_UTC_TIME = 0x17;
const TAG_GENERALIZED_TIME = 0x18;
const TAG_SEQUENCE = 0x30;
const TAG_SET = 0x31;
const TAG_EXPLICIT_VERSION = 0xa0;

const OID_ECDSA_WITH_SHA256 = Buffer.from("06082a8648ce3d040302", "hex");
const OID_COMMON_NAME = Buffer.from("0603550403", "hex");

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: Array<number> = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function der(tag: number, ...contents: ReadonlyArray<Buffer>): Buffer {
  const body = Buffer.concat(contents);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

/** DER integers are signed: a leading zero keeps a value with its top bit set positive. */
function derPositiveInteger(value: Buffer): Buffer {
  let start = 0;
  while (start < value.length - 1 && value[start] === 0) start += 1;
  const trimmed = value.subarray(start);
  return der(
    TAG_INTEGER,
    (trimmed[0]! & 0x80) === 0 ? trimmed : Buffer.concat([Buffer.from([0]), trimmed]),
  );
}

function toPem(label: string, body: Buffer): string {
  const lines = body.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

export interface TlsIdentity {
  readonly privateKeyPem: string;
  readonly certificatePem: string;
}

/** Makes a new key and its certificate. Tests choose `serial`. */
export function createTlsIdentity(options?: { readonly serial?: Buffer }): TlsIdentity {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const name = der(
    TAG_SEQUENCE,
    der(
      TAG_SET,
      der(TAG_SEQUENCE, OID_COMMON_NAME, der(TAG_UTF8_STRING, Buffer.from(CERTIFICATE_NAME))),
    ),
  );
  const signatureAlgorithm = der(TAG_SEQUENCE, OID_ECDSA_WITH_SHA256);
  const toBeSigned = der(
    TAG_SEQUENCE,
    der(TAG_EXPLICIT_VERSION, der(TAG_INTEGER, Buffer.from([2]))),
    derPositiveInteger(options?.serial ?? NodeCrypto.randomBytes(16)),
    signatureAlgorithm,
    name,
    der(
      TAG_SEQUENCE,
      der(TAG_UTC_TIME, Buffer.from(NOT_BEFORE_UTC_TIME, "ascii")),
      der(TAG_GENERALIZED_TIME, Buffer.from(NOT_AFTER_GENERALIZED_TIME, "ascii")),
    ),
    name,
    publicKey.export({ type: "spki", format: "der" }),
  );
  const signature = NodeCrypto.sign("sha256", toBeSigned, privateKey);
  const certificate = der(
    TAG_SEQUENCE,
    toBeSigned,
    signatureAlgorithm,
    // A bit string starts with its count of unused bits.
    der(TAG_BIT_STRING, Buffer.from([0]), signature),
  );
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    certificatePem: toPem("CERTIFICATE", certificate),
  };
}

/**
 * The fingerprint clients pin, or null when the pair cannot serve: unreadable, or a certificate
 * for another key. Its dates are not read: the fingerprint is the identity.
 */
export function readTlsIdentityFingerprint(identity: TlsIdentity): string | null {
  try {
    const certificate = new NodeCrypto.X509Certificate(identity.certificatePem);
    const privateKey = NodeCrypto.createPrivateKey(identity.privateKeyPem);
    if (!certificate.checkPrivateKey(privateKey)) return null;
    return NodeCrypto.createHash("sha256").update(certificate.raw).digest("hex");
  } catch {
    return null;
  }
}
