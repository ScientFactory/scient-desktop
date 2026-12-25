// oxlint-disable effecttsgo/node-builtin-import -- Key generation, signing and X.509 parsing are Node's; Effect has no certificate API.
/**
 * The organization network listener's TLS identity: a P-256 key and its self-signed certificate.
 * Clients trust it by SHA-256 fingerprint alone, so it carries no names or extensions.
 * Node signs and parses certificates but cannot issue one, hence the DER below.
 */
import * as NodeCrypto from "node:crypto";

import * as DateTime from "effect/DateTime";

const CERTIFICATE_NAME = "Scient";
// Nothing checks the dates, since trust rests on the fingerprint; they are kept plausible for
// tools that display them. A day of slack covers a client whose clock runs behind.
const VALID_YEARS = 20;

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

/** X.509 writes years before 2050 with two digits and later ones with four. */
function derTime(time: DateTime.Utc): Buffer {
  const digits = DateTime.formatIso(time).replace(/[-:T]/g, "").slice(0, 14);
  return DateTime.toPartsUtc(time).year < 2050
    ? der(TAG_UTC_TIME, Buffer.from(`${digits.slice(2)}Z`, "ascii"))
    : der(TAG_GENERALIZED_TIME, Buffer.from(`${digits}Z`, "ascii"));
}

function toPem(label: string, body: Buffer): string {
  const lines = body.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

export interface TlsIdentity {
  readonly privateKeyPem: string;
  readonly certificatePem: string;
}

/** Makes a new key and its certificate, dated from `nowMs`. Tests choose `serial`. */
export function createTlsIdentity(options: {
  readonly nowMs: number;
  readonly serial?: Buffer;
}): TlsIdentity {
  const now = DateTime.makeUnsafe(options.nowMs);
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
    derPositiveInteger(options.serial ?? NodeCrypto.randomBytes(16)),
    signatureAlgorithm,
    name,
    der(
      TAG_SEQUENCE,
      derTime(DateTime.subtract(now, { days: 1 })),
      derTime(DateTime.add(now, { years: VALID_YEARS })),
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
 * for another key. Its dates are not read: a machine whose clock is wrong for a while must keep
 * the identity its devices paired with.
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
