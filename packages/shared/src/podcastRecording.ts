import * as Schema from "effect/Schema";

const Identifier = Schema.String.check(Schema.isPattern(/^[\w][\w./-]{0,95}$/u));
const Recording = Schema.Struct({
  engine: Identifier,
  model: Schema.optionalKey(Identifier),
  voices: Schema.Array(Identifier).check(Schema.isMinLength(1), Schema.isMaxLength(2)),
});
export type PodcastRecording = typeof Recording.Type;
const decodeRecording = Schema.decodeUnknownOption(Recording);

export const PODCAST_RECORDING_PROBE_BYTES = 1024;
const headerBytes = 10;
const privateFrame = Uint8Array.of(0x50, 0x52, 0x49, 0x56); // PRIV
const tagHeader = Uint8Array.of(0x49, 0x44, 0x33, 4, 0, 0); // ID3v2.4, no flags
const owner = new TextEncoder().encode("scientfactory.com/podcast-recording/v1\0");

function writeSize(bytes: Uint8Array, offset: number, size: number) {
  for (let index = 0; index < 4; index++) {
    bytes[offset + index] = (size >>> (7 * (3 - index))) & 127;
  }
}

function readSize(bytes: Uint8Array, offset: number) {
  let size = 0;
  for (const byte of bytes.subarray(offset, offset + 4)) {
    if (byte > 127) return -1;
    size = (size << 7) | byte;
  }
  return size;
}

/** Attach to freshly encoded MP3 frames, before hashing or staging the recording. */
export function tagPodcastRecording(mp3: Uint8Array, recording: PodcastRecording): Uint8Array {
  // Serialize only the recording fields, even if the caller has extra fields at runtime.
  const { engine, model, voices } = recording;
  const payload = new TextEncoder().encode(JSON.stringify({ engine, model, voices }));
  const frameSize = owner.length + payload.length;
  const tagSize = headerBytes + frameSize;
  const audioOffset = headerBytes + tagSize;
  const output = new Uint8Array(audioOffset + mp3.byteLength);
  output.set(tagHeader);
  writeSize(output, 6, tagSize);
  output.set(privateFrame, headerBytes);
  writeSize(output, headerBytes + 4, frameSize);
  output.set(owner, 2 * headerBytes);
  output.set(payload, 2 * headerBytes + owner.length);
  output.set(mp3, audioOffset);
  return output;
}

/** Only recognize the compact, single-frame tag Scient writes. */
export function readPodcastRecording(bytes: Uint8Array) {
  const payloadOffset = 2 * headerBytes + owner.length;
  if (
    bytes.length <= payloadOffset ||
    !tagHeader.every((byte, index) => bytes[index] === byte) ||
    !privateFrame.every((byte, index) => bytes[headerBytes + index] === byte) ||
    bytes[18] !== 0 ||
    bytes[19] !== 0 ||
    !owner.every((byte, index) => bytes[2 * headerBytes + index] === byte)
  )
    return;
  const tagSize = readSize(bytes, 6);
  const audioOffset = headerBytes + tagSize;
  if (
    audioOffset <= payloadOffset ||
    audioOffset > Math.min(bytes.length, PODCAST_RECORDING_PROBE_BYTES) ||
    readSize(bytes, headerBytes + 4) !== tagSize - headerBytes
  )
    return;
  try {
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(payloadOffset, audioOffset)),
    );
    const decoded = decodeRecording(value);
    if (decoded._tag === "Some") return { recording: decoded.value, audioOffset };
  } catch {
    // Malformed metadata must not affect playback.
  }
}
