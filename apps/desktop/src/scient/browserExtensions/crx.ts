// oxlint-disable effecttsgo/node-builtin-import -- Signature checks on a downloaded file.
import * as NodeCrypto from "node:crypto";

const unreadable = () => new Error("Not a Chrome extension package");

/** The length-delimited fields of a protobuf message, the only kind a package header uses. */
function* fields(message: Buffer): Generator<{ readonly number: number; readonly bytes: Buffer }> {
  let at = 0;
  const varint = () => {
    for (let value = 0, shift = 0; shift < 49; shift += 7) {
      const byte = message[at++];
      if (byte === undefined) break;
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
    throw unreadable();
  };
  while (at < message.length) {
    const tag = varint();
    const kind = tag % 8;
    if (kind === 0) varint();
    else if (kind === 1) at += 8;
    else if (kind === 5) at += 4;
    else if (kind === 2) {
      const length = varint();
      const end = at + length;
      if (end > message.length) throw unreadable();
      yield { number: Math.floor(tag / 8), bytes: message.subarray(at, end) };
      at = end;
    } else throw unreadable();
    if (at > message.length) throw unreadable();
  }
}
const field = (message: Buffer, number: number) =>
  [...fields(message)].find((each) => each.number === number)?.bytes;

/** A public key's Chrome extension id: half its SHA-256, in the letters a to p. */
const idOf = (hash: Buffer) =>
  [...hash.subarray(0, 16)]
    .map((byte) => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15)))
    .join("");

export interface OpenedCrx {
  /** The id its own key gives it: nobody without that key can make a package with this id. */
  readonly id: string;
  /** That key, as a manifest's `key` gives an unpacked extension the same id. */
  readonly key: string;
  readonly archive: Buffer;
}

/**
 * The zip inside a Chrome Web Store package (CRX3), once every signature on it holds and one of
 * them is by the key the package is named after.
 */
export function openCrx(file: Buffer): OpenedCrx {
  if (file.length < 12 || file.toString("latin1", 0, 4) !== "Cr24" || file.readUInt32LE(4) !== 3)
    throw unreadable();
  const headerEnd = 12 + file.readUInt32LE(8);
  if (headerEnd > file.length) throw unreadable();
  const header = file.subarray(12, headerEnd);
  const archive = file.subarray(headerEnd);
  const signedData = field(header, 10_000);
  const named = signedData && field(signedData, 1);
  if (!signedData || named?.length !== 16) throw unreadable();

  const size = Buffer.alloc(4);
  size.writeUInt32LE(signedData.length);
  let key: Buffer | undefined;
  // 2: RSA proofs, 3: ECDSA proofs; each a public key (1) and its signature (2).
  for (const { number, bytes } of fields(header)) {
    if (number !== 2 && number !== 3) continue;
    const publicKey = field(bytes, 1);
    const signature = field(bytes, 2);
    if (!publicKey || !signature) throw unreadable();
    const verify = NodeCrypto.createVerify("sha256");
    for (const part of [Buffer.from("CRX3 SignedData\0"), size, signedData, archive])
      verify.update(part);
    const signer = NodeCrypto.createPublicKey({ key: publicKey, format: "der", type: "spki" });
    const holds =
      signer.asymmetricKeyType === (number === 2 ? "rsa" : "ec") &&
      verify.verify(signer, signature);
    if (!holds) throw new Error("The package's signature does not hold");
    const hash = NodeCrypto.createHash("sha256").update(publicKey).digest();
    if (hash.subarray(0, 16).equals(named)) key = publicKey;
  }
  if (!key) throw new Error("The package is not signed by the key it is named after");
  return { id: idOf(named), key: key.toString("base64"), archive };
}
